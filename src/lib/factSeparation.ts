// factSeparation.ts — tell an OBSERVATION from an INFERENCE wearing its clothes.
//
// WHY THIS EXISTS
// The loop's first promise is "separate what happened from the story your mind
// added". The only automated guard on that promise used to be a three-phrase
// regex ("they think|they believe|they want to make me"), which catches the
// rarest leak and misses the dominant one. In practice the leak is an
// INFERENCE FRAME: a sentence that is grammatically a statement about events
// but whose content is a reading of another person or of the future —
//
//   "she was being dismissive"      (motive, not behaviour)
//   "he felt like he was testing me" (frame + motive)
//   "it came across as fake"         (frame + character claim)
//   "they'll definitely pull out"    (a prediction, sitting in a fact box)
//
// These pass every existing gate, then get rendered with observation styling,
// get linked as "evidence" for an assumption (longitudinal.evidenceLinksFor),
// and get counted as support for a pattern. One leak like that silently
// converts the entire calibration story into measuring your own inferences.
//
// DESIGN RULES (deliberate, and load-bearing)
// - Deterministic and local. No model, no network, no corpus.
// - Conservative: a marker is a *flag with a reason*, never an accusation.
//   The user decides what their own sentence means.
// - Never fabricates a rewrite. `observableCandidate` is only offered when the
//   text left after stripping the frame RE-VALIDATES as clean; otherwise null.
//   A confident-sounding automatic rewrite would be exactly the failure mode
//   this module exists to catch.
// - Word-bounded matching so "noted"/"another"/"classic" never trip "not"/
//   "always"/"clear".

export type InferenceMarkerKind =
  | "mind_reading" // attributes thought, intent or motive to someone
  | "inference_frame" // "felt like", "seemed", "came across as"
  | "assumption_marker" // "I assumed", "presumably", "I guess they"
  | "prediction_in_fact" // future tense asserted inside an observation
  | "overclaim" // "obviously", "definitely", "always", "must have"
  | "subjective_frame"; // reports an experience, not an external event

export type MarkerSeverity = "high" | "moderate";

export interface InferenceMarker {
  kind: InferenceMarkerKind;
  /** Stable id for this marker type, for tests and UI keys. */
  id: string;
  /** The phrase as written, for showing the user exactly what tripped. */
  match: string;
  severity: MarkerSeverity;
  /** Plain-language instruction on where this sentence belongs instead. */
  fix: string;
  /** 0-based character offset within the source text. */
  at: number;
}

/** Human label per marker kind — used by the UI and by validateTrace messages. */
export const MARKER_LABEL: Record<InferenceMarkerKind, string> = {
  mind_reading: "reads another person's mind",
  inference_frame: "frames an inference as something that happened",
  assumption_marker: "states an assumption",
  prediction_in_fact: "predicts inside the fact box",
  overclaim: "claims more than the evidence can carry",
  subjective_frame: "reports an experience rather than an event",
};

/** Word-bounded phrase lists. Order matters: earlier entries win an overlap. */
const MARKER_TABLE: { id: InferenceMarkerKind; phrases: string[]; severity: MarkerSeverity; fix: string }[] = [
  {
    id: "mind_reading",
    severity: "high",
    fix: 'Record only what they said or did ("she said the deadline was unrealistic"), and move the reading into assumptions.',
    phrases: [
      "they think", "she thinks", "he thinks", "they believe", "she believes", "he believes",
      "they know", "she knows", "he knows",
      "they want to make me", "she wants", "he wants", "they want",
      "they are testing me", "she is testing me", "he is testing me",
      "they were trying", "she was trying", "he was trying",
      "they are trying", "she is trying", "he is trying",
      "she did not care", "he did not care", "they did not care",
      "she doesnt care", "he doesnt care", "they dont care",
      "did not listen", "was being", "were being",
      "is being passive", "was being passive",
      "meant by that", "meant it", "on purpose",
      "is judging", "was judging", "judges me",
    ],
  },
  {
    id: "inference_frame",
    severity: "high",
    fix: 'Drop the frame and keep the observable core ("she cut me off twice"), or keep the frame and move the sentence to assumptions.',
    phrases: [
      "felt like", "feels like", "feeling like",
      "seemed like", "seems like", "seemed to", "seems to",
      "looked like", "looks like",
      "sounded like", "sounds like",
      "came across as", "comes across as",
      "gave off", "gives off",
      "gave me the impression", "gives me the impression",
      "the vibe was", "vibe was",
      "made me feel like", "makes me feel like",
      "acted like", "acting like",
      "got the impression", "my read was",
    ],
  },
  {
    id: "assumption_marker",
    severity: "high",
    fix: "This is an assumption — move it to the assumptions box where it can be tested.",
    phrases: [
      "i assumed", "i assume", "im assuming",
      "i guess", "i suppose", "presumably", "apparently",
      "i bet", "i imagine", "i expect",
      "must have", "must be",
      "has to have", "have to be",
    ],
  },
  {
    id: "prediction_in_fact",
    severity: "moderate",
    fix: "A prediction belongs in the prediction box, where it can be scored later.",
    phrases: [
      "they will", "she will", "he will",
      "they'll", "she'll", "he'll",
      "they are going to", "she is going to", "he is going to",
      "is going to happen", "will happen", "won't happen",
    ],
  },
  {
    id: "overclaim",
    severity: "moderate",
    fix: "Softer wording — say what you saw, not what it must have meant.",
    phrases: [
      "obviously", "clearly", "definitely", "certainly", "undoubtedly",
      "without a doubt", "for sure", "totally", "completely rejected",
    ],
  },
  {
    id: "subjective_frame",
    severity: "moderate",
    fix: "True as an experience, but it is not evidence about what happened — keep it as a feeling, and cite the observable separately.",
    phrases: [
      "i felt weird", "i felt bad", "i felt worse", "i felt better",
      "felt off", "felt weird about", "felt dismissed", "ignored me",
      "the room felt", "it felt wrong",
    ],
  },
];

/** Always/never only count as overclaims when they qualify another word. */
const UNIVERSAL_RE = /\b(always|never)\s+\w/i;

function findPhrase(haystack: string, phrase: string): number {
  const idx = haystack.indexOf(phrase);
  if (idx === -1) return -1;
  // word-boundary check on both ends
  const before = idx === 0 ? " " : haystack[idx - 1];
  const afterIdx = idx + phrase.length;
  const after = afterIdx >= haystack.length ? " " : haystack[afterIdx];
  if (!/[\s,.;:!?'"—)\]]/.test(before) || !/[\s,.;:!?'"—)\]]/.test(after)) return -1;
  return idx;
}

/**
 * Every inference marker in `text`, de-overlapped (earliest match wins, so
 * "felt like she was being rude" reports the frame, not both).
 */
export function findInferenceMarkers(text: string): InferenceMarker[] {
  const src = String(text ?? "");
  if (!src.trim()) return [];
  const lower = src.toLowerCase();
  const found: InferenceMarker[] = [];
  const taken: [number, number][] = [];

  const overlaps = (a: number, b: number) => taken.some(([s, e]) => a < e && b > s);

  for (const row of MARKER_TABLE) {
    for (const phrase of row.phrases) {
      let from = 0;
      for (;;) {
        const at = findPhrase(lower.slice(from), phrase);
        if (at === -1) break;
        const abs = from + at;
        const end = abs + phrase.length;
        if (!overlaps(abs, end)) {
          taken.push([abs, end]);
          found.push({
            kind: row.id,
            id: `${row.id}:${phrase}`,
            match: src.slice(abs, end),
            severity: row.severity,
            fix: row.fix,
            at: abs,
          });
        }
        from = end;
      }
    }
  }

  const uni = UNIVERSAL_RE.exec(lower);
  if (uni && !overlaps(uni.index, uni.index + uni[0].length)) {
    found.push({
      kind: "overclaim",
      id: "overclaim:universal",
      match: src.slice(uni.index, uni.index + uni[0].length),
      severity: "moderate",
      fix: "Always and never are unfalsifiable as stated — say how many times, or bound it to this situation.",
      at: uni.index,
    });
  }

  return found.sort((a, b) => a.at - b.at);
}

export type ClaimTier = "observable" | "inference_risk" | "mixed";

export interface ClaimSeparation {
  tier: ClaimTier;
  markers: InferenceMarker[];
  /**
   * When the ONLY thing wrong is a removable inference frame, this is the
   * remaining text with the frame stripped — offered as a suggestion the user
   * accepts or ignores. Null whenever stripping would leave an inference
   * behind, because we will not guess at a rewrite we cannot verify.
   */
  observableCandidate: string | null;
  /** One-line, non-accusatory explanation for the UI. */
  reason: string;
}

/**
 * Removable inference frames. Keys are the marker phrases exactly (a marker's
 * `id` is `${kind}:${phrase}`), so this list and MARKER_TABLE cannot drift
 * apart into a stripper that never matches.
 */
const FRAME_STRIPPERS: { phrase: string; lead: RegExp }[] = [
  { phrase: "felt like", lead: /^(?:it\s+|i\s+)?(?:felt|feels)\s+like\s+/i },
  { phrase: "seemed like", lead: /^(?:it\s+|i\s+)?(?:seemed|seems)\s+like\s+/i },
  { phrase: "looked like", lead: /^(?:it\s+|i\s+)?(?:looked|looks)\s+like\s+/i },
  { phrase: "sounded like", lead: /^(?:it\s+|i\s+)?(?:sounded|sounds)\s+like\s+/i },
  { phrase: "came across as", lead: /^(?:it\s+)?(?:came|comes)\s+across\s+as\s+/i },
  { phrase: "gave me the impression", lead: /^(?:it\s+)?(?:gave|gives)\s+me\s+the\s+impression\s+(?:that\s+)?/i },
];

/**
 * Classify a single sentence as something an observer could have recorded, or
 * as an inference that has been written into the observation box.
 */
export function separateClaim(text: string): ClaimSeparation {
  const src = String(text ?? "").trim();
  const markers = findInferenceMarkers(src);
  if (markers.length === 0) {
    return { tier: "observable", markers, observableCandidate: null, reason: "Reads as an observable event." };
  }

  const high = markers.filter((m) => m.severity === "high");
  // Can we honestly offer a de-framed alternative? Only when exactly one marker
  // fires, it is a strippable frame, and what remains re-validates as clean.
  let observableCandidate: string | null = null;
  if (markers.length === 1 && markers[0].kind === "inference_frame") {
    const stripper = FRAME_STRIPPERS.find((s) => markers[0].id === `inference_frame:${s.phrase}`);
    if (stripper) {
      const rest = src.replace(stripper.lead, "").trim();
      if (rest.length >= 8 && findInferenceMarkers(rest).length === 0) observableCandidate = rest;
    }
  }

  const reason = high.length
    ? `Reads as an interpretation: ${high.map((m) => MARKER_LABEL[m.kind]).join("; ")}.`
    : `Soft spot in an observation: ${markers.map((m) => MARKER_LABEL[m.kind]).join("; ")}.`;

  // Only high-severity markers change the tier outright; moderate ones (a
  // prediction, "obviously") make a mostly-observable sentence "mixed".
  return {
    tier: high.length > 0 ? "inference_risk" : "mixed",
    markers,
    observableCandidate,
    reason,
  };
}

// ── trace-level audit ───────────────────────────────────────────────────

export interface ObservationFinding {
  text: string;
  index: number;
  separation: ClaimSeparation;
}

export interface FactSeparationAudit {
  /** Observations that carry at least one inference marker. */
  observations: ObservationFinding[];
  /** Assumptions with no falsification check attached. */
  uncheckableAssumptions: string[];
  /** Does every listed assumption have a matching falsifier? */
  everyAssumptionHasAFalsifier: boolean;
  /** Assumptions that are verbatim duplicates of an observation (leakage). */
  leakedAssumptions: string[];
  /** One-line, honest summary for the UI. */
  note: string;
  /** True only when nothing at all was found. */
  clean: boolean;
}

function norm(s: string): string {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Audit a whole trace for fact/interpretation leakage. Read-only: nothing here
 * rewrites the user's words.
 */
export function auditFactSeparation(trace: {
  observations?: string[];
  assumptions?: string[];
  assumptionChecks?: { assumption: string; falsifier: string }[];
}): FactSeparationAudit {
  const observations = Array.isArray(trace.observations) ? trace.observations : [];
  const assumptions = Array.isArray(trace.assumptions) ? trace.assumptions : [];
  const checks = Array.isArray(trace.assumptionChecks) ? trace.assumptionChecks : [];

  const findings: ObservationFinding[] = [];
  observations.forEach((text, index) => {
    const sep = separateClaim(text);
    if (sep.markers.length > 0) findings.push({ text, index, separation: sep });
  });

  const checkTargets = checks.map((c) => norm(c?.assumption ?? ""));
  const uncheckableAssumptions = assumptions
    .filter((a) => a && a.trim())
    .filter((a) => {
      const n = norm(a);
      return !checkTargets.some((t) => t && (n.includes(t.slice(0, 24)) || t.includes(n.slice(0, 24))));
    });

  const obsSet = new Set(observations.map(norm));
  const leakedAssumptions = assumptions.filter((a) => obsSet.has(norm(a)));

  const clean =
    findings.length === 0 && uncheckableAssumptions.length === 0 && leakedAssumptions.length === 0;

  let note: string;
  if (clean) {
    note = assumptions.length === 0
      ? "Everything recorded here is an observable — nothing to separate."
      : `Every observation reads as an event, and all ${assumptions.length} assumption${assumptions.length === 1 ? "" : "s"} came with a way to disprove ${assumptions.length === 1 ? "it" : "them"}.`;
  } else {
    const parts: string[] = [];
    if (findings.length) parts.push(`${findings.length} observation${findings.length === 1 ? "" : "s"} phrased as ${findings.length === 1 ? "an interpretation" : "interpretations"}`);
    if (leakedAssumptions.length) parts.push(`${leakedAssumptions.length} assumption${leakedAssumptions.length === 1 ? "" : "s"} repeat${leakedAssumptions.length === 1 ? "s" : ""} an observation verbatim`);
    if (uncheckableAssumptions.length) parts.push(`${uncheckableAssumptions.length} assumption${uncheckableAssumptions.length === 1 ? "" : "s"} with no way to disprove`);
    note = `${parts.join(" · ")}.`;
  }

  return {
    observations: findings,
    uncheckableAssumptions,
    everyAssumptionHasAFalsifier: assumptions.filter((a) => a && a.trim()).length > 0 && uncheckableAssumptions.length === 0,
    leakedAssumptions,
    note,
    clean,
  };
}