import { containsSensitiveData, detectAdversarial } from "./adversarial";

const MAX_PROVIDER_LABEL_CHARS = 60;
// A category label, not a sentence. Real labels are one or two words ("work
// stress", "critical feedback"). Anything longer is the user writing prose
// into a field that is documented as labels-only — and, as this cap is about
// to show, prose can carry an instruction. Capping length is what actually
// enforces "never a second transcript"; the injection heuristic below is only
// the second layer of defence, because heuristics miss novel phrasings.
const MAX_PROVIDER_LABEL_WORDS = 3;

/** Historical provider context is labels-only, never a second transcript.
 * Reject anything that looks like a sentence, secret/identifier, or prompt
 * override before it can cross the API boundary or enter a system prompt. */
export function safeProviderLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().replace(/\s+/g, " ");
  if (!label || label.length > MAX_PROVIDER_LABEL_CHARS) return null;
  if (label.split(" ").length > MAX_PROVIDER_LABEL_WORDS) return null;
  if (containsSensitiveData(label)) return null;
  const adversarial = detectAdversarial(label);
  if (adversarial.some((flag) => flag.flag === "prompt_injection" && flag.confidence >= 0.9)) return null;
  return label;
}

export function safeProviderLabels(values: unknown, limit = 3): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  for (const value of values) {
    const label = safeProviderLabel(value);
    if (!label || out.includes(label)) continue;
    out.push(label);
    if (out.length >= limit) break;
  }
  return out;
}
