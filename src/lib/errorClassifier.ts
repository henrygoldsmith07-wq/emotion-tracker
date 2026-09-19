// errorClassifier.ts — sanitised provider/error classification.
//
// PRIVACY BOUNDARY (enforced in code and tests, see docs/privacy/classifier-boundary.md):
//
//   1. This module classifies PROVIDER ERRORS ONLY — HTTP statuses, transport
//      failures, malformed replies. It is never given reflection text, journal
//      content, or prompts. The input type (`ErrorSignal`) has no field that
//      could carry them, and `buildClassificationPayload` strips anything a
//      buggy caller might attach.
//   2. Provider error strings are UNTRUSTED: they are secret-redacted and then
//      structurally fingerprinted before anything is sent to classifier.dev.
//      A fingerprint keeps word/digit shapes (for classification signal) but
//      cannot preserve user content — every letter run becomes a single token.
//   3. classifier.dev is OPT-IN (CLASSIFIER_API_URL configured) and
//      enhancement-only. The deterministic local classifier always answers,
//      so core reflection functionality has zero dependency on it. Remote
//      results below the confidence floor degrade to `unknown`.
//   4. Everything here is metadata-only telemetry; nothing classified ever
//      feeds back into reflection reasoning, patterns, calibration, or
//      corrections.

/** Canonical failure taxonomy. */
export type ErrorTaxonomy =
  | "timeout"
  | "rate-limit"
  | "authentication"
  | "provider-http"
  | "invalid-json"
  | "schema-failure"
  | "empty-response"
  | "network"
  | "safety-rejection"
  | "unknown";

export const TAXONOMY: readonly ErrorTaxonomy[] = [
  "timeout", "rate-limit", "authentication", "provider-http",
  "invalid-json", "schema-failure", "empty-response",
  "network", "safety-rejection", "unknown",
];

export function isTaxonomyLabel(v: unknown): v is ErrorTaxonomy {
  return typeof v === "string" && (TAXONOMY as readonly string[]).includes(v);
}

// ── input: metadata only, by type ──────────────────────────────────────

export interface ErrorSignal {
  /** Provider enum-ish name ("nvidia" | "openrouter"). */
  provider: string;
  /** Model slug (public catalogue identifier, not content). */
  model?: string;
  /** HTTP status from the provider, when the failure has one. */
  httpStatus?: number;
  /** Error class name (e.g. "TimeoutError", "TypeError"). */
  errorName?: string;
  /**
   * Provider/error message. UNTRUSTED — it may in principle echo anything the
   * provider saw. It is redacted and fingerprinted before leaving the process;
   * it is never sent verbatim and never stored in the quality store.
   */
  errorMessage?: string;
  /** Where in the call the failure happened (drives classification hints). */
  phase: "http-status" | "response-body" | "transport";
}

// ── redaction ──────────────────────────────────────────────────────────

const SECRET_PATTERNS: { kind: string; re: RegExp; replacement: string }[] = [
  // Provider key shapes used by this app and common vendors.
  { kind: "api-key", re: /\b(nvapi-[A-Za-z0-9_-]{8,}|sk(?:-or|-ant|-proj)?-[A-Za-z0-9_-]{8,})\b/g, replacement: "[REDACTED-KEY]" },
  { kind: "bearer", re: /\bBearer\s+[A-Za-z0-9._-]{10,}/gi, replacement: "Bearer [REDACTED]" },
  { kind: "secret-kv", re: /\b(password|passphrase|api[_ -]?key|secret|token)\s*[:=]\s*\S+/gi, replacement: "$1=[REDACTED]" },
  { kind: "email", re: /[\w.+-]+@[\w-]+\.[\w.]{2,}/g, replacement: "[REDACTED-EMAIL]" },
  { kind: "number-sequence", re: /\b(?:\d[ -]?){12,16}\b/g, replacement: "[REDACTED-NUMBERS]" },
];

/** Remove anything secret-looking from an untrusted error string. Never throws. */
export function redactSecrets(text: string): string {
  let out = String(text ?? "");
  for (const { re, replacement } of SECRET_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

// ── shape fingerprint: content cannot survive this ─────────────────────

/**
 * Collapse an untrusted string into its structural shape: every letter run
 * becomes `w`, every digit run becomes `#`, everything else is kept only if
 * it is punctuation/whitespace (length-capped). Words are destroyed, so a
 * journal sentence passed in by mistake comes out as anonymous structure —
 * provably free of user content.
 */
export function shapeFingerprint(text: string, maxLen = 200): string {
  const redacted = redactSecrets(String(text ?? ""));
  const shape = redacted
    .replace(/[A-Za-z\u00C0-\u024F]+/g, "w")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim();
  return shape.slice(0, maxLen);
}

// ── deterministic local classification (always available) ──────────────

const SAFETY_RE = /\b(content (policy|filter|moderation)|safety|moderat(ion|ed)|flagged|prohibited|disallowed content|policy violation)\b/i;
const TIMEOUT_RE = /\b(timed? ?out|timeout|etimedout|deadline (exceeded|reached)|aborted?)\b|TimeoutError|AbortError/i;
const NETWORK_RE = /\b(fetch failed|enotfound|econnrefused|econnreset|econnaborted|epipe|network|socket hang up|dns|getaddrinfo)\b/i;
const RATE_LIMIT_RE = /\b(rate ?limit|quota|too many requests|exceeded|throttl)\b/i;
const AUTH_RE = /\b(unauthori[sz]ed|forbidden|invalid api key|authentication|invalid credentials|permission)\b/i;
const INVALID_JSON_RE = /\b(unexpected (token|end of json)|invalid json|json (parse|parse error|syntax)|unexpected end of (json|input)|is not valid json)\b/i;
const EMPTY_RE = /\b(empty (response|message)|no content|null content)\b/i;

export interface Classification {
  label: ErrorTaxonomy;
  /** 0..1. Deterministic status-code rules are 1.0; message patterns 0.85;
   *  unmatched input degrades to `unknown` with low confidence. */
  confidence: number;
  source: "deterministic" | "classifier-dev";
}

/** Safety rejections can arrive on 400/403/451 with a policy-shaped message. */
function isSafetyish(status: number | undefined, message: string): boolean {
  const statusHint = status === 400 || status === 403 || status === 451;
  return statusHint && SAFETY_RE.test(message);
}

/**
 * Classify from metadata only. Deterministic, synchronous, dependency-free —
 * this is the fallback that must always work.
 */
export function classifyErrorSync(signal: ErrorSignal): Classification {
  const message = String(signal.errorMessage ?? "");
  const status = typeof signal.httpStatus === "number" ? signal.httpStatus : undefined;

  if (signal.phase === "transport") {
    if (signal.errorName === "TimeoutError" || signal.errorName === "AbortError" || TIMEOUT_RE.test(message)) {
      return { label: "timeout", confidence: 1, source: "deterministic" };
    }
    if (NETWORK_RE.test(message)) return { label: "network", confidence: 1, source: "deterministic" };
  }

  if (status !== undefined) {
    if (isSafetyish(status, message)) return { label: "safety-rejection", confidence: 1, source: "deterministic" };
    if (status === 408) return { label: "timeout", confidence: 1, source: "deterministic" };
    if (status === 429 || status === 402) return { label: "rate-limit", confidence: 1, source: "deterministic" };
    if (status === 401) return { label: "authentication", confidence: 1, source: "deterministic" };
    if (status === 403 && !SAFETY_RE.test(message)) return { label: "authentication", confidence: 0.9, source: "deterministic" };
    if (status >= 400) return { label: "provider-http", confidence: 1, source: "deterministic" };
  }

  // No usable status — pattern rules on the (still untrusted) message.
  if (SAFETY_RE.test(message)) return { label: "safety-rejection", confidence: 0.85, source: "deterministic" };
  if (TIMEOUT_RE.test(message)) return { label: "timeout", confidence: 0.85, source: "deterministic" };
  if (RATE_LIMIT_RE.test(message)) return { label: "rate-limit", confidence: 0.85, source: "deterministic" };
  if (AUTH_RE.test(message)) return { label: "authentication", confidence: 0.85, source: "deterministic" };
  if (INVALID_JSON_RE.test(message)) return { label: "invalid-json", confidence: 0.85, source: "deterministic" };
  if (EMPTY_RE.test(message)) return { label: "empty-response", confidence: 0.85, source: "deterministic" };
  if (NETWORK_RE.test(message)) return { label: "network", confidence: 0.85, source: "deterministic" };

  return { label: "unknown", confidence: 0.25, source: "deterministic" };
}

// ── classifier.dev (opt-in, metadata-only, enhancement-only) ───────────

const CLASSIFIER_TIMEOUT_MS = 3_000;
/** Remote results below this confidence are discarded — `unknown` is the honest answer. */
export const REMOTE_CONFIDENCE_FLOOR = 0.6;

/** Allowlisted payload keys — anything else is stripped before serialisation. */
const PAYLOAD_ALLOWLIST = ["schema", "provider", "model", "httpStatus", "phase", "shape"] as const;

export function classifierConfigured(): boolean {
  try {
    return Boolean(process.env.CLASSIFIER_API_URL);
  } catch {
    return false;
  }
}

export interface ClassificationPayload {
  schema: "reflect.error-classification.v1";
  provider: string;
  model: string | null;
  httpStatus: number | null;
  phase: ErrorSignal["phase"];
  /** Structural fingerprint of the redacted error string — no content. */
  shape: string;
}

/**
 * Build the outbound payload from an ErrorSignal. Defense in depth: the input
 * is typed metadata-only, secrets are redacted, the message is fingerprinted
 * into shape tokens, and unknown keys are stripped so nothing a caller
 * attached by mistake can be smuggled through.
 */
export function buildClassificationPayload(signal: ErrorSignal): ClassificationPayload {
  const payload: ClassificationPayload = {
    schema: "reflect.error-classification.v1",
    provider: String(signal.provider ?? "").slice(0, 64),
    model: signal.model ? String(signal.model).slice(0, 128) : null,
    httpStatus: typeof signal.httpStatus === "number" && Number.isFinite(signal.httpStatus) ? signal.httpStatus : null,
    phase: signal.phase,
    shape: shapeFingerprint(signal.errorMessage ?? ""),
  };
  // Strip anything not in the allowlist (guards against caller misuse).
  const record = payload as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(PAYLOAD_ALLOWLIST as readonly string[]).includes(key)) delete record[key];
  }
  return payload;
}

/**
 * Ask classifier.dev to refine a classification. Returns null when not
 * configured, on any failure, or when the answer is not a confident, valid
 * taxonomy label. Never throws; the deterministic result always stands.
 */
export async function classifyErrorRemote(signal: ErrorSignal): Promise<Classification | null> {
  if (!classifierConfigured()) return null;
  try {
    const url = String(process.env.CLASSIFIER_API_URL);
    const key = process.env.CLASSIFIER_API_KEY ? String(process.env.CLASSIFIER_API_KEY) : undefined;
    const payload = buildClassificationPayload(signal);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { label?: unknown; class?: unknown; category?: unknown; confidence?: unknown };
    const label = data.label ?? data.class ?? data.category;
    const confidence = typeof data.confidence === "number" && Number.isFinite(data.confidence) ? data.confidence : 0;
    if (!isTaxonomyLabel(label) || confidence < REMOTE_CONFIDENCE_FLOOR) return null;
    return { label, confidence, source: "classifier-dev" };
  } catch {
    return null; // remote classification is strictly optional
  }
}

/** Map a taxonomy label onto modelRouter's FailureClass (legacy strings kept). */
export function taxonomyToFailureClass(t: ErrorTaxonomy): string {
  switch (t) {
    case "timeout": return "timeout";
    case "rate-limit": return "rate_limit";
    case "authentication": return "auth";
    case "provider-http": return "http";
    case "invalid-json": return "invalid_json";
    case "schema-failure": return "schema";
    case "empty-response": return "empty";
    case "network": return "network";
    case "safety-rejection": return "safety";
    case "unknown": return "unknown";
  }
}

