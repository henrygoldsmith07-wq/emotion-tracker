// askEvidence.ts — "Ask your evidence": local, grounded answers about the
// user's own stored reflections.
//
// The question is matched against what is actually IN the journal: Reality
// Check verdicts, predictions and outcomes, assumptions, contexts and
// recorded actions. Answers are retrieved evidence + counts + examples +
// explicit uncertainty. When the data cannot answer the question, the answer
// says so — the system never invents a pattern because someone asked for one.
//
// Everything here runs in the browser over the local entry list. No provider
// call, no upload, no generation.

import type { Entry } from "./types";
import { norm, tokens, jaccard } from "./tokens";
import { detectRecurringAssumptions } from "./longitudinal";
import { isGroupDismissed, type Correction } from "./corrections";
import { contextValueLabel, type ContextDimension } from "./contextTags";

export interface EvidenceExample {
  entryId: string;
  label: string;
  /** ISO date of the reflection. */
  date: string;
  /** What reality said, when checked. */
  outcome: string | null;
}

export interface EvidenceAnswer {
  /** Direct answer sentence(s), grounded in the data. */
  answer: string;
  /** Counts behind the answer. */
  counts: { checked: number; contradicted: number; supported: number; unresolved: number };
  /** Supporting reflections, most relevant first. */
  examples: EvidenceExample[];
  /** Explicit uncertainty / evidence-strength line. */
  uncertainty: string;
  /** True when there was not enough evidence to answer. */
  insufficient: boolean;
}

type Intent = "assumption" | "misread" | "action" | "prediction" | "context" | "emotion" | "general";

function detectIntent(query: string): Intent {
  const q = ` ${norm(query)} `;
  const has = (s: string) => q.includes(norm(s));
  // Ordered rules: a question about predictions names them first, so it wins
  // over the looser "misread" family even when both appear ("wrong about").
  if (has("predict") || has("forecast") || has("probability") || has("confidence")) return "prediction";
  if (has("misread") || has("misjudge") || has("mistaken") || has("wrong about") || has("wrong most")) return "misread";
  if (has("assume") || has("assumed") || has("assumption") || has("mind-read") || has("thought they")) return "assumption";
  if (has("when i") || has("when you") || has("delay") || has("respond") || has("reply") || has("action") || has("behaviour") || has("behavior") || has("do next")) return "action";
  if (has("school") || has("work") || has("family") || has("social") || has("online") || has("text") || has("call") || has("sport") || has("situation") || has("context") || has("where")) return "context";
  if (has("emotion") || has("feeling") || has("felt") || has("anxious") || has("angry") || has("sad") || has("hurt") || has("worried")) return "emotion";
  return "general";
}

function reviewedEntries(entries: readonly Entry[]): Entry[] {
  return entries.filter((e) => e.longitudinalReview?.assumptionVerdict);
}

function exampleFor(entry: Entry): EvidenceExample {
  const review = entry.longitudinalReview;
  const verdict = review?.assumptionVerdict ?? null;
  return {
    entryId: entry.id,
    label: entry.summary?.trace.assumptions[0] ?? entry.title,
    date: entry.createdAt,
    outcome: review?.actualOutcome?.trim() || (verdict ? `verdict: ${verdict}` : null),
  };
}

function verdictCounts(list: readonly Entry[]): EvidenceAnswer["counts"] {
  const counts = { checked: 0, contradicted: 0, supported: 0, unresolved: 0 };
  for (const e of list) {
    const v = e.longitudinalReview?.assumptionVerdict ?? null;
    if (!v) {
      counts.unresolved += 1;
      continue;
    }
    counts.checked += 1;
    if (v === "supported") counts.supported += 1;
    else if (v === "unsupported" || v === "partial") counts.contradicted += 1;
  }
  return counts;
}

function uncertaintyLine(counts: EvidenceAnswer["counts"], threshold = 3): string {
  const n = counts.checked;
  if (n === 0) return "No cases checked yet — this is what exists, not a finding.";
  if (n < threshold) return `Only ${n} checked case${n === 1 ? "" : "s"} — treat this as raw material, not a settled pattern.`;
  return `Based on ${n} checked case${n === 1 ? "" : "s"}. Association only, never a diagnosis.`;
}

function insufficientAnswer(counts: EvidenceAnswer["counts"], hint: string): EvidenceAnswer {
  return {
    answer: `There is not enough evidence to answer that yet. ${hint}`,
    counts,
    examples: [],
    uncertainty: uncertaintyLine(counts),
    insufficient: true,
  };
}

// ── intent handlers ───────────────────────────────────────────────────

function answerAssumption(entries: readonly Entry[], query: string, corrections: readonly Correction[]): EvidenceAnswer {
  // Find the assumption groups whose wording matches the query.
  const groups = detectRecurringAssumptions(entries, 0.35).filter((g) => !isGroupDismissed(g.representative, corrections));
  const queryTokens = tokens(query);
  const matched = groups
    .map((g) => ({ group: g, sim: jaccard(query, g.representative) + overlap(queryTokens, g.representative) }))
    .filter((m) => m.sim > 0.12)
    .sort((a, b) => b.sim - a.sim);

  if (matched.length === 0) {
    // Fall back to the most-repeated assumption when the query names none.
    const top = groups[0];
    if (!top) {
      return insufficientAnswer({ checked: 0, contradicted: 0, supported: 0, unresolved: 0 }, "No assumptions are recorded yet.");
    }
    const ids = new Set(top.members.map((m) => m.entryId));
    const counts = verdictCounts(entries.filter((e) => ids.has(e.id)));
    return {
      answer: `Nothing matches those words exactly. Your most repeated assumption is “${top.representative.trim()}”, written ${top.count} times.`,
      counts,
      examples: [...ids].slice(0, 5).map((id) => exampleFor(entries.find((e) => e.id === id)!)),
      uncertainty: uncertaintyLine(counts),
      insufficient: counts.checked === 0,
    };
  }

  const best = matched[0].group;
  const ids = new Set(best.members.map((m) => m.entryId));
  const rel = entries.filter((e) => ids.has(e.id));
  const counts = verdictCounts(rel);
  const examples = rel
    .filter((e) => e.longitudinalReview?.assumptionVerdict)
    .map(exampleFor)
    .slice(0, 5);

  const answer =
    counts.checked > 0
      ? `“${best.representative.trim()}” appears ${best.count} time${best.count === 1 ? "" : "s"}. Of the ${counts.checked} you checked, ${counts.contradicted} came back contradicted and ${counts.supported} supported${counts.unresolved ? `, with ${counts.unresolved} still open` : ""}.`
      : `“${best.representative.trim()}” appears ${best.count} time${best.count === 1 ? "" : "s"}, but none has a Reality Check yet — so what happens when you assume it is still unknown.`;

  return { answer, counts, examples, uncertainty: uncertaintyLine(counts), insufficient: counts.checked === 0 };
}

function overlap(queryTokens: Iterable<string>, text: string): number {
  const t = tokens(text);
  let hits = 0;
  let size = 0;
  for (const q of queryTokens) {
    size++;
    if (t.has(q)) hits++;
  }
  return size ? hits / size : 0;
}

function answerMisread(entries: readonly Entry[], corrections: readonly Correction[]): EvidenceAnswer {
  // "What do I misread most?" = assumption groups with the most contradictions.
  const groups = detectRecurringAssumptions(entries, 0.4).filter((g) => !isGroupDismissed(g.representative, corrections));
  const ranked = groups
    .map((g) => {
      const ids = new Set(g.members.map((m) => m.entryId));
      const rel = entries.filter((e) => ids.has(e.id));
      const counts = verdictCounts(rel);
      return { group: g, counts, ids: [...ids] };
    })
    .filter((x) => x.counts.contradicted >= 1)
    .sort((a, b) => b.counts.contradicted - a.counts.contradicted);

  if (ranked.length === 0) {
    return insufficientAnswer(
      verdictCounts(entries),
      "Nothing you have written has been contradicted by a Reality Check yet — either your reads held, or nothing has been checked.",
    );
  }

  const top = ranked[0];
  const totalContradicted = verdictCounts(entries).contradicted;
  const contradicted = entries.filter((e) => {
    const v = e.longitudinalReview?.assumptionVerdict;
    return v === "unsupported" || v === "partial";
  });
  const contradictedIds = new Set(contradicted.map((e) => e.id));
  return {
    answer: `Your most-often-contradicted reading is “${top.group.representative.trim()}” — ${top.counts.contradicted} of its ${top.counts.checked} checked case${top.counts.checked === 1 ? "" : "s"} came back unsupported or partly unsupported. Across everything you checked, this reading accounts for ${top.counts.contradicted} of ${totalContradicted} contradiction${totalContradicted === 1 ? "" : "s"}.`,
    counts: top.counts,
    examples: top.ids
      .filter((id) => contradictedIds.has(id))
      .slice(0, 5)
      .map((id) => exampleFor(entries.find((e) => e.id === id)!)),
    uncertainty: uncertaintyLine(top.counts),
    insufficient: false,
  };
}

function answerAction(entries: readonly Entry[], query: string): EvidenceAnswer {
  // Match query verbs against recorded actions and report what followed.
  const queryTokens = tokens(query);
  const actions = new Map<string, Entry[]>();
  for (const e of reviewedEntries(entries)) {
    const verb = (e.longitudinalReview?.actualActionTaken || e.summary?.trace.intendedAction || "").trim();
    if (!verb) continue;
    const bucket = actions.get(verb) ?? [];
    bucket.push(e);
    actions.set(verb, bucket);
  }

  const matched = [...actions.entries()]
    .map(([verb, list]) => ({ verb, list, sim: jaccard(query, verb) + overlap(queryTokens, verb) }))
    .filter((m) => m.sim > 0.15)
    .sort((a, b) => b.sim - a.sim);

  if (matched.length === 0) {
    return insufficientAnswer(
      verdictCounts(entries),
      "None of your recorded actions match that wording. Try naming the behaviour — what you did or avoided.",
    );
  }

  const best = matched[0];
  const counts = verdictCounts(best.list);
  return {
    answer: `You recorded “${best.verb}” in ${best.list.length} checked case${best.list.length === 1 ? "" : "s"}: the assumption held in ${counts.supported} and was contradicted in ${counts.contradicted}${counts.unresolved ? `, and ${counts.unresolved} is still open` : ""}. Association only — this is what happened alongside the action, not proof it caused anything.`,
    counts,
    examples: best.list.slice(0, 5).map(exampleFor),
    uncertainty: uncertaintyLine(counts),
    insufficient: false,
  };
}

function answerPrediction(entries: readonly Entry[]): EvidenceAnswer {
  const resolved = entries.filter((e) => e.prediction && !e.prediction.withdrawnAt && e.prediction.outcome != null);
  const open = entries.filter((e) => e.prediction && !e.prediction.withdrawnAt && e.prediction.outcome == null);
  const wrong = resolved.filter((e) => e.prediction!.outcome === "not_happened");
  const counts = { checked: resolved.length, contradicted: wrong.length, supported: resolved.filter((e) => e.prediction!.outcome === "happened").length, unresolved: open.length };

  if (resolved.length === 0) {
    return insufficientAnswer(counts, "No prediction has been resolved yet — lock one and check it after its date.");
  }

  const worst = wrong.slice().sort((a, b) => (b.prediction!.confidence ?? 0) - (a.prediction!.confidence ?? 0));
  const answer =
    worst.length > 0
      ? `Of ${resolved.length} resolved prediction${resolved.length === 1 ? "" : "s"}, ${worst.length} missed. The one you were most confident about and got wrong was “${worst[0].prediction!.statement.trim()}” at ${Math.round((worst[0].prediction!.confidence ?? 0) * 100)}%.`
      : `Of ${resolved.length} resolved prediction${resolved.length === 1 ? "" : "s"}, none missed outright.`;

  return {
    answer,
    counts,
    examples: (worst.length > 0 ? worst : resolved).slice(0, 5).map(exampleFor),
    uncertainty: uncertaintyLine(counts),
    insufficient: false,
  };
}

function answerContext(entries: readonly Entry[], query: string): EvidenceAnswer {
  const dims: { dim: ContextDimension; label: string }[] = [
    { dim: "situation", label: "situation" },
    { dim: "interaction", label: "interaction" },
    { dim: "people", label: "people" },
    { dim: "state", label: "state" },
  ];

  for (const { dim } of dims) {
    const tagged = entries.filter((e) => e.context?.[dim]);
    for (const e of tagged) {
      const value = e.context![dim]!;
      const label = contextValueLabel(dim, value) ?? value;
      if (!norm(query).includes(norm(label)) && !norm(query).includes(norm(value))) continue;

      const rel = tagged.filter((x) => x.context![dim] === value);
      const counts = verdictCounts(rel);
      const answered = counts.checked;
      return {
        answer:
          answered > 0
            ? `${rel.length} reflection${rel.length === 1 ? "" : "s"} happened in “${label}”. Of the ${answered} you checked, ${counts.contradicted} came back contradicted and ${counts.supported} supported${counts.unresolved ? `, with ${counts.unresolved} still open` : ""}.`
            : `${rel.length} reflection${rel.length === 1 ? "" : "s"} happened in “${label}”, but none has a Reality Check yet — so there is nothing to learn from it yet.`,
        counts,
        examples: rel.slice(0, 5).map(exampleFor),
        uncertainty: answered < 3 ? uncertaintyLine(counts) : uncertaintyLine(counts, 5),
        insufficient: answered === 0,
      };
    }
  }
  return insufficientAnswer(
    verdictCounts(entries),
    "No reflection is tagged with a context matching that question yet. Context chips are optional, so evidence accumulates as you tag.",
  );
}

function answerEmotion(entries: readonly Entry[], query: string): EvidenceAnswer {
  const q = norm(query);
  const withEmotion = entries.filter((e) => e.summary?.coreEmotion.trim());
  const matched = withEmotion.filter((e) => q.includes(norm(e.summary!.coreEmotion)));
  const rel = matched.length > 0 ? matched : withEmotion;
  if (rel.length === 0) {
    return insufficientAnswer({ checked: 0, contradicted: 0, supported: 0, unresolved: 0 }, "No emotion labels are recorded — Quick reflections skip them on purpose.");
  }
  const counts = verdictCounts(rel);
  return {
    answer: matched.length > 0
      ? `${matched.length} reflection${matched.length === 1 ? "" : "s"} name that feeling. Of the ${counts.checked} you checked, ${counts.contradicted} came back contradicted and ${counts.supported} supported. Emotion labels describe what you wrote — they are not a diagnosis.`
      : `${rel.length} reflections carry an emotion label; none matches those words exactly.`,
    counts,
    examples: rel.slice(0, 5).map(exampleFor),
    uncertainty: uncertaintyLine(counts),
    insufficient: counts.checked === 0,
  };
}

function answerGeneral(entries: readonly Entry[], query: string): EvidenceAnswer {
  // Free-text retrieval: rank entries by token overlap with the query.
  const ranked = entries
    .map((e) => {
      const haystack = [
        e.title,
        e.summary?.trace.event ?? "",
        ...(e.summary?.trace.assumptions ?? []),
        e.longitudinalReview?.actualOutcome ?? "",
        e.longitudinalReview?.calibrationNote ?? "",
      ].join(" ");
      return { entry: e, sim: jaccard(query, haystack) };
    })
    .filter((x) => x.sim > 0.05)
    .sort((a, b) => b.sim - a.sim);

  const rel = ranked.slice(0, 6).map((x) => x.entry);
  if (rel.length === 0) {
    return insufficientAnswer(
      { checked: 0, contradicted: 0, supported: 0, unresolved: 0 },
      "Nothing in your journal matches those words. Try naming a situation, a person, or what you assumed.",
    );
  }
  const counts = verdictCounts(rel);
  return {
    answer: `The closest reflections to that question are below — ${counts.checked} of them have a Reality Check${counts.contradicted ? `, and ${counts.contradicted} came back contradicted` : ""}. Read the evidence rather than trusting any summary of it.`,
    counts,
    examples: rel.map(exampleFor),
    uncertainty: uncertaintyLine(counts),
    insufficient: counts.checked === 0,
  };
}

/** Answer a question about the user's stored evidence. Pure and local.
 *  `corrections` keeps user-rejected interpretations out of the answers. */
export function askEvidence(entries: readonly Entry[], query: string, corrections: readonly Correction[] = []): EvidenceAnswer {
  const trimmed = query.trim();
  if (!trimmed) {
    return {
      answer: "Ask something about your own record — a situation, an assumption, or a behaviour you want checked against what actually happened.",
      counts: { checked: 0, contradicted: 0, supported: 0, unresolved: 0 },
      examples: [],
      uncertainty: "",
      insufficient: true,
    };
  }

  switch (detectIntent(trimmed)) {
    case "assumption":
      return answerAssumption(entries, trimmed, corrections);
    case "misread":
      return answerMisread(entries, corrections);
    case "action":
      return answerAction(entries, trimmed);
    case "prediction":
      return answerPrediction(entries);
    case "context":
      return answerContext(entries, trimmed);
    case "emotion":
      return answerEmotion(entries, trimmed);
    default:
      return answerGeneral(entries, trimmed);
  }
}

/** Suggested starter questions shown before the user types anything. */
export const ASK_SUGGESTIONS = [
  "When have I assumed people were annoyed with me?",
  "What situations do I misread most?",
  "What happens when I delay replying?",
  "Which predictions have I been most wrong about?",
  "What have I learned about school stress?",
] as const;
