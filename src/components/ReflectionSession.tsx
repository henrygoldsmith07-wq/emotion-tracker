"use client";

import { useEffect, useRef, useState } from "react";
import type { BiasFlag, Entry, Message, PredictionRecord, ReflectionSummary } from "@/lib/types";
import { isSuppressingCorrection, patternKey, violatesCorrection, type Correction } from "@/lib/corrections";
import { logOutcomeStudyEvent } from "@/lib/outcomeStudy";
import { buildProviderContext } from "@/lib/memory";
import { containsSensitiveData } from "@/lib/adversarial";
import { isLocalOnlyEnabled } from "@/lib/localOnly";
import { aiUnlocked } from "@/lib/reflectJob";
import { warmup, getLearnedEmbeddingFn } from "@/lib/localEmbedder";
import { setSemanticEmbedder } from "@/lib/semantic";
import SummaryView from "./SummaryView";

interface Props {
  entry: Entry;
  entries?: Entry[];
  corrections?: Correction[];
  apiKey: string;
  onContinueByHand: (id: string) => void;
  onAppendMessage: (id: string, message: Message) => void;
  onCompleteEntry: (id: string, summary: ReflectionSummary, generation?: import("@/lib/types").GenerationMetadata) => void;
  onUpdateFollowUp?: (id: string, at: string | null, note: string | null) => void;
  onSavePrediction?: (id: string, patch: Partial<Pick<PredictionRecord, "statement" | "confidence" | "direction" | "contextTag" | "targetOutcome" | "windowEndsAt" | "resolutionRule" | "studyArm">>) => void;
  /** Arm-B study participants: outcomes recorded, personal feedback hidden. */
  calibrationFeedbackDisabled?: boolean;
  /** Opens the dedicated Reality Check flow for this entry. */
  onOpenRealityCheck?: (id: string) => void;
  onDismissPattern?: (bias: BiasFlag) => void;
  onError: (message: string) => void;
}

// Client-side ceiling for one provider turn — the server already bounds its
// upstream call; this stops the spinner if the network itself stalls.
const REQUEST_TIMEOUT_MS = 60_000;

export default function ReflectionSession({
  entry,
  entries,
  corrections,
  apiKey,
  onContinueByHand,
  onAppendMessage,
  onCompleteEntry,
  onUpdateFollowUp,
  onSavePrediction,
  calibrationFeedbackDisabled = false,
  onOpenRealityCheck,
  onDismissPattern,
  onError,
}: Props) {
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [quietFocus, setQuietFocus] = useState(false);
  // Request lifecycle: a failed step surfaces an inline Try-again button —
  // failures never auto-retry (a transient error must not loop against the
  // paid API), and switching away aborts the in-flight request.
  const [failed, setFailed] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const requestedForRef = useRef<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Warm the local embedder during reflection so correction enforcement
  // (semantic blocking) works from the first turn, not just after Patterns.
  useEffect(() => {
    void (async () => {
      try {
        const texts = [...new Set((entries ?? []).flatMap((e) => e.summary?.trace.assumptions ?? []))];
        if (texts.length) await warmup(texts);
        const fn = await getLearnedEmbeddingFn();
        if (fn) setSemanticEmbedder(fn);
      } catch { /* hash fallback continues */ }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lastMessage = entry.messages[entry.messages.length - 1];
  const awaitingAi =
    entry.status === "in_progress" && lastMessage?.role === "user";

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [entry.messages.length, loading]);

  function retryRequest() {
    setFailed(false);
    requestedForRef.current = null;
    // Re-run the request effect without duplicating the user's message.
    setRetryNonce((n) => n + 1);
  }

  useEffect(() => {
    if (!awaitingAi) return;
    const requestKey = `${entry.id}:${entry.messages.length}`;
    if (requestedForRef.current === requestKey) return;
    requestedForRef.current = requestKey;

    // Local-only mode: skip the API entirely
    if (isLocalOnlyEnabled()) {
      requestedForRef.current = null;
      onContinueByHand(entry.id);
      onError("Local-only mode is on — this reflection has switched to the hand-written five-box flow.");
      return;
    }
    // ReflectJob guardrail: guided AI stays off until HANDWRITTEN_THRESHOLD
    // hand-written entries (productContract.ts).
    // The entry form routes locked users to the offline flow; this stops a
    // stale/cached AI session from calling the API before the threshold.
    if (!aiUnlocked(entries ?? [])) {
      requestedForRef.current = null;
      onContinueByHand(entry.id);
      onError("AI is still locked — this reflection has switched to the hand-written five-box flow.");
      return;
    }
    // This effect owns the request lifecycle; the loading state mirrors the
    // external fetch rather than an input event.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setFailed(false);

    const controller = new AbortController();
    let cancelled = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    const query = entry.messages[entry.messages.length - 1]?.content ?? "";
    const providerContext = buildProviderContext(entries ?? [], corrections ?? [], entry.messages, query);
    // Preventive correction enforcement: the model is told up front which
    // interpretations the user rejected, instead of only being caught after
    // it repeats one and forcing the user through a retry loop. Suppressing
    // corrections only — an accepted row is the opposite verdict — and the
    // route re-validates every field (sanitizeCorrectionHints).
    const correctionHints = (corrections ?? [])
      .filter((c) => isSuppressingCorrection(c) && !c.key.endsWith(":not-similar"))
      .slice(-6)
      .map((c) => ({
        key: c.key,
        kind: c.kind,
        rejectedAt: c.rejectedAt,
        rejectedInterpretation: c.rejectedInterpretation,
        reason: c.reason,
        replacementUnderstanding: c.replacementUnderstanding ?? undefined,
        affectedPatterns: c.affectedPatterns,
        affectedFacts: c.affectedFacts,
      }));
    fetch("/api/reflect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: entry.messages,
        apiKey: apiKey || undefined,
        mode: entry.mode ?? "full",
        entries: providerContext.entryHints,
        corrections: correctionHints.length ? correctionHints : undefined,
      }),
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Something went wrong");
        if (data.step === "question") {
          const correctionHit = violatesCorrection(data.question, corrections ?? []);
          if (correctionHit) {
            throw new Error("That AI question repeated an interpretation you previously rejected. Try again for a different question.");
          }
          onAppendMessage(entry.id, {
            role: "assistant",
            content: data.question,
          });
        } else {
          const summary = data.summary as ReflectionSummary;
          for (const assumption of summary.trace?.assumptions ?? []) {
            const correctionHit = violatesCorrection(assumption, corrections ?? []);
            if (correctionHit) {
              throw new Error("That AI summary repeated an interpretation you previously rejected. Try again without reintroducing it.");
            }
          }
          const repeatedBias = (summary.possibleBiases ?? []).find((bias) =>
            (corrections ?? []).some((correction) => correction.key === patternKey({ kind: "bias", label: bias.type })),
          );
          if (repeatedBias) {
            throw new Error("That AI summary repeated a pattern you previously hid. Try again for a corrected summary.");
          }
          onCompleteEntry(entry.id, summary, data.generation);
        }
      })
      .catch((err) => {
        if (cancelled) return; // unmounted — nothing left to update
        setFailed(true);
        if (timedOut) {
          onError("The reflection service took too long to respond — try again.");
          return;
        }
        onError(err instanceof Error ? err.message : "Something went wrong");
      })
      .finally(() => {
        clearTimeout(timeout);
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingAi, entry.id, entry.messages.length, retryNonce]);

  function submitAnswer() {
    if (!answer.trim()) return;
    // Local-only mode never transmits, so no provider-warning is needed there.
    const localOnly = isLocalOnlyEnabled();
    if (!localOnly && containsSensitiveData(answer)) {
      const proceed = window.confirm(
        "This answer looks like it contains personal data (an email, phone number or credential).\n" +
        "It would be sent to the AI provider with your next reflection step.\n\n" +
        "Send anyway, or edit it out first?",
      );
      if (!proceed) return;
    }
    onAppendMessage(entry.id, { role: "user", content: answer.trim() });
    setAnswer("");
  }

  const mode = entry.mode ?? "full";
  const maxQuestions = mode === "quick" ? 2 : 5;
  const questionsAsked = entry.messages.filter((message) => message.role === "assistant").length;
  const currentStep = Math.min(questionsAsked + 1, maxQuestions);
  const visibleMessages = quietFocus && entry.status === "in_progress" ? entry.messages.slice(-1) : entry.messages;

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">{mode === "quick" ? "Quick reflection" : "Full reflection"}</p>
              {entry.status === "in_progress" ? <p className="mt-1 text-xs text-muted">One question at a time · step {currentStep} of up to {maxQuestions}</p> : <p className="mt-1 text-xs text-muted">Reflection complete · prediction ready for follow-up</p>}
            </div>
            {entry.status === "in_progress" && <button type="button" aria-pressed={quietFocus} onClick={() => { setQuietFocus((value) => !value); if (!quietFocus) logOutcomeStudyEvent({ type: "focus_mode_used", mode }); }} className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${quietFocus ? "border-accent bg-accent/10 text-accent" : "border-border bg-card text-muted hover:bg-card-hover"}`}>{quietFocus ? "Exit quiet focus" : "Quiet focus"}</button>}
          </div>
          {quietFocus && entry.status === "in_progress" && <p className="rounded-lg border border-accent/20 bg-accent/5 px-3 py-2 text-xs text-muted">Earlier answers are tucked away while you focus on this step.</p>}

          {visibleMessages.map((m, i) => (
            <div
              // Stable per message: appending never changes earlier keys (no
              // full-transcript remount), and turns strictly alternate roles
              // so role+index is unique within the rendered list.
              key={`${m.role}-${i}`}
              className={`${quietFocus && m.role === "assistant" ? "max-w-full px-5 py-5 text-base sm:text-lg" : "max-w-[85%] px-4 py-2.5 text-sm"} rounded-2xl leading-relaxed whitespace-pre-wrap animate-fade-in ${
                m.role === "user"
                  ? "self-end bg-accent text-onaccent shadow-sm"
                  : "self-start border border-border bg-card text-foreground"
              }`}
            >
              {m.content}
            </div>
          ))}

          {loading && (
            <div
              role="status"
              aria-live="polite"
              className="self-start flex items-center gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-sm text-muted"
            >
              <span aria-hidden="true" className="flex gap-1">
                <span className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-accent" />
                <span
                  className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-accent"
                  style={{ animationDelay: "0.2s" }}
                />
                <span
                  className="h-1.5 w-1.5 animate-pulse-soft rounded-full bg-accent"
                  style={{ animationDelay: "0.4s" }}
                />
              </span>
              Thinking…
            </div>
          )}

          {failed && !loading && awaitingAi && (
            <div
              role="alert"
              className="self-start flex items-center gap-3 rounded-2xl border border-danger/30 bg-dangersoft px-4 py-3 text-sm text-danger"
            >
              <span>The last reflection step didn&apos;t complete.</span>
              <button
                type="button"
                onClick={retryRequest}
                className="rounded-lg border border-danger/40 px-3 py-1.5 text-xs font-medium hover:bg-danger/10"
              >
                Try again
              </button>
            </div>
          )}

          {entry.status === "complete" && entry.summary && (
            <div className="mt-6 rounded-2xl border border-border bg-card p-6 shadow-sm animate-fade-in">
              <SummaryView
                summary={entry.summary}
                entry={entry}
                longitudinalReview={entry.longitudinalReview ?? null}
                prediction={entry.prediction ?? null}
                corrections={corrections}
                allEntries={entries}
                withdrawnCount={entry.predictionHistory?.length ?? 0}
                calibrationFeedbackDisabled={calibrationFeedbackDisabled}
                onFollowUp={
                  onUpdateFollowUp
                    ? (at, note) => onUpdateFollowUp(entry.id, at, note)
                    : undefined
                }
                onSavePrediction={onSavePrediction ? (patch) => onSavePrediction(entry.id, patch) : undefined}
                onOpenRealityCheck={onOpenRealityCheck ? () => onOpenRealityCheck(entry.id) : undefined}
                onDismissPattern={onDismissPattern}
              />
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {entry.status === "in_progress" && !awaitingAi && (
        <div className="border-t border-border bg-card/50 p-4 backdrop-blur-sm">
          <div className="mx-auto flex max-w-2xl gap-3">
            <textarea
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submitAnswer();
                }
              }}
              rows={2}
              placeholder="Answer one question honestly — this is just for you."
              className="flex-1 resize-none rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none transition-colors focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
            <button
              onClick={submitAnswer}
              disabled={!answer.trim()}
              className="self-end rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-onaccent shadow-sm transition-colors hover:bg-accent-hover disabled:opacity-40"
            >
              Send
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
