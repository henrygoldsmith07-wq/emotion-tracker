import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FIRST_RUN_COPY,
  HANDWRITTEN_THRESHOLD,
  MAX_SYNTHESIZED_INSIGHTS,
  MIN_EVIDENCE_FOR_ANY_CLAIM,
  MIN_EVIDENCE_FOR_STRONG_CLAIM,
  MODE_DESCRIPTIONS,
  NOTIFICATION_POLICY,
  ONBOARDING_CAPABILITIES,
  QUICK_CORE_QUESTION_COUNT,
  QUICK_QUESTION_ORDER,
  REFLECT_JOB_PIPELINE_LABEL,
} from "./productContract";
import { QUICK_QUESTIONS } from "./quickReflection";
import { REFLECT_JOB_BOXES } from "./reflectJob";

// productContract is the single source of truth for product-level facts.
// These tests pin the values AND the fact that the rest of the repository
// agrees with them — the README claims "3 hand-written entries" while the
// code said 1 once; this suite is what makes that drift fail CI next time.

const repoRoot = path.resolve(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|md)$/.test(entry.name)) out.push(full);
    }
  };
  walk(dir);
  return out;
}

describe("product contract values", () => {
  it("unlocks guided AI after one hand-written reflection", () => {
    expect(HANDWRITTEN_THRESHOLD).toBe(1);
  });

  it("Quick is exactly the three contracted questions in order", () => {
    expect(QUICK_CORE_QUESTION_COUNT).toBe(3);
    expect(QUICK_QUESTIONS.map((q) => q.key)).toEqual([...QUICK_QUESTION_ORDER]);
  });

  it("the five-box pipeline label matches the boxes the UI presents", () => {
    expect(REFLECT_JOB_PIPELINE_LABEL).toBe(REFLECT_JOB_BOXES.join(" → "));
  });

  it("evidence tiers are ordered and meaningful", () => {
    expect(MIN_EVIDENCE_FOR_ANY_CLAIM).toBeGreaterThanOrEqual(2);
    expect(MIN_EVIDENCE_FOR_STRONG_CLAIM).toBeGreaterThan(MIN_EVIDENCE_FOR_ANY_CLAIM);
    expect(MAX_SYNTHESIZED_INSIGHTS).toBeGreaterThanOrEqual(3);
  });

  it("the only allowed notification is a follow-up reminder", () => {
    expect(NOTIFICATION_POLICY).toBe("follow-up-only");
  });

  it("mode copy names the real question counts", () => {
    expect(MODE_DESCRIPTIONS.quick.detail).toContain(`${QUICK_CORE_QUESTION_COUNT} questions`);
    expect(MODE_DESCRIPTIONS.quick.detail).toContain("optional prediction");
    expect(FIRST_RUN_COPY).toBe("this is a notebook, not a clinician.");
  });

  it("the installable capability the first-run panel claims is actually built", () => {
    // The panel tells the user they can add Reflect to their home screen.
    // If the PWA files are ever removed, that sentence becomes a lie and has
    // to fail here rather than in a user's browser.
    expect(ONBOARDING_CAPABILITIES.length).toBeGreaterThan(0);
    expect(() => readFileSync(path.join(repoRoot, "public", "manifest.webmanifest"))).not.toThrow();
    expect(() => readFileSync(path.join(repoRoot, "public", "sw.js"))).not.toThrow();
    const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
    expect(readme.toLowerCase()).toContain("home screen");
  });
});

describe("repository agrees with the contract", () => {
  const files = [
    path.join(repoRoot, "README.md"),
    ...sourceFiles(path.join(repoRoot, "src")).filter((f) => !f.includes("productContract.test")),
  ];

  it("nothing claims the old three-entry AI unlock rule", () => {
    const offenders = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return /3 hand-written|three hand-written|three completed hand-written|until 3/.test(text);
    });
    expect(offenders).toEqual([]);
  });

  it("nothing describes Quick as four questions", () => {
    const offenders = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return /four questions|4 questions/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
