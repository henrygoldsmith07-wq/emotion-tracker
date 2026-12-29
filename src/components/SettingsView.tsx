"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { Entry } from "@/lib/types";
import { isSuppressingCorrection, type Correction } from "@/lib/corrections";
import ApiKeyBar from "./ApiKeyBar";
import type { ApiKeyStorageMode } from "@/lib/apiKey";
import PrivacyBar from "./PrivacyBar";
import ReminderSettings from "./ReminderSettings";
import StorageProtectionPanel from "./StorageProtectionPanel";
import DataBoundaryPanel from "./DataBoundaryPanel";
import {
  clearOutcomeStudyEvents,
  getOutcomeStudyEvents,
  isOutcomeStudyOptIn,
  outcomeStudySummary,
  setOutcomeStudyOptIn,
} from "@/lib/outcomeStudy";
import { applyRetentionWithCorrections, getRetentionDays, RETENTION_CHOICES, setRetentionDays } from "@/lib/retention";
import { downloadText } from "@/lib/download";
import { localIsoDate } from "@/lib/localDate";
import { applyThemeToRoot, DARK_QUERY, readStoredThemeChoice, resolveTheme, storeThemeChoice, type ThemeChoice } from "@/lib/theme";
import { CLOSED_LOOP_RATE_DEFINITION, computeProductMetrics } from "@/lib/productMetrics";
import EmotionMappings from "./EmotionMappings";
import InstallCard from "./InstallCard";

async function downloadStudyData(events: import("@/lib/outcomeStudy").OutcomeStudyEvent[]): Promise<void> {
  downloadText(
    `reflect-outcome-study-${localIsoDate(new Date())}.json`,
    JSON.stringify(events, null, 2),
  );
}

export default function SettingsView({
  entries,
  setEntries,
  corrections,
  setCorrections,
  apiKey,
  setApiKey,
  storageMode,
  onRememberChange,
  onForgetKey,
  localOnly,
  setLocalOnly,
}: {
  entries: Entry[];
  setEntries: Dispatch<SetStateAction<Entry[]>>;
  corrections: Correction[];
  setCorrections: Dispatch<SetStateAction<Correction[]>>;
  apiKey: string;
  setApiKey: (value: string) => void;
  storageMode: ApiKeyStorageMode;
  onRememberChange: (remember: boolean) => void;
  onForgetKey: () => void;
  localOnly: boolean;
  setLocalOnly: (value: boolean) => void;
}) {
  const [studyOn, setStudyOn] = useState(false);
  const [, refreshMetrics] = useState(0);
  const [retentionDays, setRetentionDaysState] = useState(0);
  const [studyEvents, setStudyEvents] = useState<import("@/lib/outcomeStudy").OutcomeStudyEvent[]>([]);
  const [themeChoice, setThemeChoiceState] = useState<ThemeChoice>("system");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setStudyOn(isOutcomeStudyOptIn());
      setRetentionDaysState(getRetentionDays());
      setThemeChoiceState(readStoredThemeChoice(window.localStorage));
      void getOutcomeStudyEvents().then((e) => setStudyEvents(e));
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  function chooseTheme(choice: ThemeChoice): void {
    setThemeChoiceState(choice);
    storeThemeChoice(window.localStorage, choice);
    applyThemeToRoot(document.documentElement, resolveTheme(choice, window.matchMedia(DARK_QUERY).matches));
  }
  const metrics = outcomeStudySummary(studyEvents);

  function toggleStudy(value: boolean): void {
    setOutcomeStudyOptIn(value);
    setStudyOn(value);
    refreshMetrics((current) => current + 1);
  }

  function chooseRetention(days: number): void {
    setRetentionDays(days);
    setRetentionDaysState(days);
  }

  function applyRetentionNow(): void {
    if (retentionDays <= 0) return;
    const { kept, purged, keptCorrections, purgedCorrections } = applyRetentionWithCorrections(entries, corrections, new Date(), retentionDays);
    if (purged.length === 0) return;
    const correctionNote = purgedCorrections.length > 0
      ? ` This also removes ${purgedCorrections.length} correction${purgedCorrections.length === 1 ? "" : "s"} that quoted those reflections.`
      : "";
    if (!window.confirm(`Delete ${purged.length} reflection${purged.length === 1 ? "" : "s"} older than ${retentionDays} days?${correctionNote} This cannot be undone — export first if needed.`)) return;
    setEntries(kept);
    if (purgedCorrections.length > 0) setCorrections(keptCorrections);
  }

  return (
    <div className="mx-auto max-w-3xl p-5 sm:p-8 animate-fade-in">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-1 text-sm text-muted">Privacy, connection and optional measurement controls.</p>
      </div>

      <div className="mt-8 flex flex-col gap-5">
        <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="appearance-title">
          <h2 id="appearance-title" className="text-sm font-semibold">Appearance</h2>
          <div role="group" aria-label="Appearance" className="mt-3 grid grid-cols-3 gap-1 rounded-xl border border-border bg-background p-1">
            {([
              ["system", "System"],
              ["light", "Light"],
              ["dark", "Dark"],
            ] as const).map(([value, label]) => {
              const active = themeChoice === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => chooseTheme(value)}
                  className={`rounded-lg px-2 py-2 text-xs font-medium transition-colors ${active ? "bg-accent text-onaccent" : "text-muted hover:text-foreground"}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="connection-title">
          <h2 id="connection-title" className="text-sm font-semibold">AI connection</h2>
          <p className="mt-1 text-xs text-muted">Your key is stored only in this browser. When you send a guided AI step, it is sent to the Reflect server for that request and forwarded to the selected provider; Reflect does not persist it server-side.</p>
          <div className="mt-3"><ApiKeyBar apiKey={apiKey} onChange={setApiKey} storageMode={storageMode} onRememberChange={onRememberChange} onForget={onForgetKey} /></div>
        </section>

        <PrivacyBar entries={entries} setEntries={setEntries} corrections={corrections} setCorrections={setCorrections} localOnly={localOnly} setLocalOnly={setLocalOnly} />

        <ReminderSettings entries={entries} />

        <StorageProtectionPanel />

        {/* Install Reflect onto the home screen. Renders nothing when the
            browser cannot install the app, or when it already is. */}
        <InstallCard />

        <DataBoundaryPanel
          localOnly={localOnly}
          hasApiKey={storageMode === "device"}
          hasCorrections={corrections.some(isSuppressingCorrection)}
          latestEntry={entries[entries.length - 1]}
        />

        <EmotionMappings entries={entries} />

        {/* Local product measurement: the closed-loop rate and friction
            numbers the validation plan reads. Computed from the entries
            already on this device — nothing is uploaded. */}
        <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="reflection-data-title">
          <h2 id="reflection-data-title" className="text-sm font-semibold">Your reflection data</h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
            {CLOSED_LOOP_RATE_DEFINITION} All numbers are computed on this device from your own reflections.
          </p>
          {(() => {
            const m = computeProductMetrics(entries, corrections.length);
            const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
            const secs = (v: number | null) => (v == null ? "—" : `${Math.round(v)}s`);
            return (
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: "Closed-loop rate", value: pct(m.closedLoopRate), hint: `${m.closedLoops} of ${m.eligibleReflections} eligible` },
                  { label: "Quick completed", value: pct(m.quickCompletionRate), hint: `${m.quickCompleted} of ${m.quickStarted} started` },
                  { label: "Quick median time", value: secs(m.quickMedianSeconds), hint: "continuous sessions" },
                  { label: "Reality Check median", value: secs(m.realityCheckMedianSeconds), hint: "submitted checks" },
                  { label: "Predictions resolved", value: pct(m.predictionResolutionRate), hint: `${m.predictionsResolved} of ${m.predictionsLocked} locked` },
                  { label: "Patterns corrected", value: String(m.patternCorrections), hint: "you rejected these" },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-border bg-background px-3 py-2">
                    <p className="text-[11px] text-muted">{stat.label}</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">{stat.value}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{stat.hint}</p>
                  </div>
                ))}
              </div>
            );
          })()}
          <button
            type="button"
            onClick={() => {
              const m = computeProductMetrics(entries, corrections.length);
              downloadText(
                `reflect-metrics-${localIsoDate(new Date())}.json`,
                JSON.stringify({ definition: CLOSED_LOOP_RATE_DEFINITION, ...m }, null, 2),
              );
            }}
            className="mt-3 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover"
          >
            Export metrics JSON
          </button>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="retention-title">
          <h2 id="retention-title" className="text-sm font-semibold">Data retention</h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">Automatically clear reflections older than the chosen window. Nothing is removed until you apply it here — deletion is explicit and confirmed.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs font-medium text-muted" htmlFor="retention-select">
              Keep reflections for
            </label>
            <select
              id="retention-select"
              value={retentionDays}
              onChange={(event) => chooseRetention(Number(event.target.value))}
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            >
              {RETENTION_CHOICES.map((days) => (
                <option key={days} value={days}>{days === 0 ? "Forever (default)" : `${days} days`}</option>
              ))}
            </select>
            {retentionDays > 0 && (
              <button
                type="button"
                onClick={applyRetentionNow}
                className="rounded-lg border border-danger/30 bg-dangersoft px-3 py-1.5 text-xs font-medium text-danger hover:brightness-95"
              >
                Apply now — delete older entries
              </button>
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="study-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="study-title" className="text-sm font-semibold">Real user outcome study (optional)</h2>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">If you are taking part in a study, opt in to record timestamps and counts for starts, completions, follow-ups and outcome reviews. Reflection text never enters this log and nothing is uploaded.</p>
            </div>
            <label className="flex shrink-0 items-center gap-2 text-xs font-medium">
              <input type="checkbox" checked={studyOn} onChange={(event) => toggleStudy(event.target.checked)} />
              Record study events
            </label>
          </div>
          {studyOn && <>
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[["Started", metrics.started], ["Completed", metrics.completed], ["Follow-ups", metrics.followUpsScheduled], ["Outcomes reviewed", metrics.outcomesReviewed]].map(([label, value]) => (
                <div key={String(label)} className="rounded-xl border border-border bg-background px-3 py-2"><p className="text-[11px] text-muted">{label}</p><p className="mt-1 text-lg font-semibold tabular-nums">{value}</p></div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => void downloadStudyData(studyEvents)} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Export study events</button>
              <button type="button" onClick={() => { void clearOutcomeStudyEvents().then(() => setStudyEvents([])); refreshMetrics((current) => current + 1); }} className="rounded-lg border border-danger/30 bg-dangersoft px-3 py-1.5 text-xs font-medium text-danger hover:brightness-95">Clear study events</button>
            </div>
          </>}
        </section>
      </div>
    </div>
  );
}
