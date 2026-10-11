import { describe, expect, it } from "vitest";
import { __test } from "./gemini";

const { buildSystemPrompt, ASK_TOOL, CONCLUDE_TOOL, resolveProviderKey } = __test;

describe("reflection modes", () => {
  it("keeps one-question steps explicit", () => {
    expect(buildSystemPrompt(0, { mode: "full" })).toMatch(/exactly one question per turn/i);
  });

  it("gives quick reflections a shorter question budget", () => {
    const prompt = buildSystemPrompt(0, { mode: "quick" });
    expect(prompt).toMatch(/quick reflection/i);
    expect(prompt).toMatch(/no more than two questions/i);
  });
});

describe("Reflect prompts — regression", () => {
  it("buildSystemPrompt encodes the structured pipeline", () => {
    const p = buildSystemPrompt(0);
    expect(p).toMatch(/event .* observations .* assumptions .* emotion/i);
    expect(p).toMatch(/alternative interpretations/i);
    expect(p).toMatch(/intended outcome/i);
    expect(p).toMatch(/follow-up/i);
  });

  it("does not assert 'you have bias' as fact outside quoted examples", () => {
    const p = buildSystemPrompt(2);
    // The prompt must never unhedged-assert the pattern; it quotes it only to forbid it
    const withoutForbiddenExamples = p.replace(/NEVER write "[^"]+"/gi, "");
    expect(withoutForbiddenExamples).not.toMatch(/you have .* bias/i);
  });

  it("requires hedged bias language (may/might + evidence for/against + confidence)", () => {
    const p = buildSystemPrompt(0);
    expect(p).toMatch(/This interpretation may involve/i);
    expect(p).toMatch(/evidenceFor.*evidenceAgainst/i);
    expect(p).toMatch(/confidence/i);
    expect(p).toMatch(/0\.45/);
  });

  it("directs ask_followup to advance the pipeline step-wise", () => {
    expect(ASK_TOOL.description).toMatch(/pipeline/i);
    expect(ASK_TOOL.input_schema.properties.question.description).toMatch(/pipeline|observations|assumptions|alternatives|outcome|action/i);
  });

  it("enforces min questions before conclude", () => {
    expect(buildSystemPrompt(0)).toMatch(/at least 3 more/i);
    expect(buildSystemPrompt(3)).not.toMatch(/at least .* more/i);
  });

  it("caps at MAX questions", () => {
    expect(buildSystemPrompt(0)).toMatch(/Never more than 5/i);
  });

  it("conclude_reflection trace requires observations/assumptions/alternatives/outcome/action/followUpAt", () => {
    const props = CONCLUDE_TOOL.input_schema.properties.trace.properties;
    expect(props.observations).toBeDefined();
    expect(props.assumptions).toBeDefined();
    expect(props.alternativeInterpretations).toBeDefined();
    expect(props.intendedOutcome).toBeDefined();
    expect(props.intendedAction).toBeDefined();
    expect(props.followUpAt).toBeDefined();
  });

  it("bias items require hedged description + evidenceFor/evidenceAgainst + confidence", () => {
    const bias = CONCLUDE_TOOL.input_schema.properties.possibleBiases.items;
    const props = (bias as unknown as { properties: Record<string, unknown> }).properties;
    expect(props.description).toBeDefined();
    expect((props.description as { description: string }).description).toMatch(/HEDGED/i);
    expect(props.evidenceFor).toBeDefined();
    expect(props.evidenceAgainst).toBeDefined();
    expect(props.confidence).toBeDefined();
  });

  it("requires hedgedDisclaimer when biases are flagged", () => {
    expect(CONCLUDE_TOOL.input_schema.properties.hedgedDisclaimer).toBeDefined();
  });

  it("demands calibrated confidence and falsification checks on conclude", () => {
    expect(CONCLUDE_TOOL.input_schema.properties.overallConfidence).toBeDefined();
    const traceProps = CONCLUDE_TOOL.input_schema.properties.trace.properties as Record<string, { description?: string }>;
    expect(traceProps.assumptionChecks).toBeDefined();
    expect(traceProps.assumptionChecks.description).toMatch(/falsif|count against|observable/i);
    const p = buildSystemPrompt(0);
    expect(p).toMatch(/overallConfidence/i);
    expect(p).toMatch(/assumptionChecks/i);
  });

  // Preventive correction enforcement: with corrections supplied, the prompt
  // must name what the user rejected. Without this wiring the only enforcement
  // was the client throwing away an already-generated summary and making the
  // user retry.
  it("tells the model which interpretations the user previously rejected", () => {
    const p = buildSystemPrompt(0, {
      corrections: [
        {
          key: "assumption:they think I am incompetent",
          kind: "assumption",
          rejectedAt: "2026-02-01T00:00:00.000Z",
          rejectedInterpretation: "They think I am incompetent",
          reason: "not evidenced",
        },
      ],
    });
    expect(p).toMatch(/USER CORRECTIONS/);
    expect(p).toMatch(/They think I am incompetent/);
    expect(p).toMatch(/do not reintroduce/i);
  });

  it("omits the corrections section entirely when none are supplied", () => {
    expect(buildSystemPrompt(0)).not.toMatch(/USER CORRECTIONS/);
  });
});

describe("provider selection by key shape", () => {
  it("routes nvapi-* keys to NVIDIA and sk-or-* keys to OpenRouter", () => {
    expect(resolveProviderKey("nvapi-abc").provider.name).toBe("nvidia");
    expect(resolveProviderKey("sk-or-v1-abc").provider.name).toBe("openrouter");
  });

  it("rejects unrecognised key shapes with guidance", () => {
    expect(() => resolveProviderKey("sk-ant-api03-xyz")).toThrow(/nvapi-/);
    expect(() => resolveProviderKey("random-string")).toThrow(/nvapi-/);
  });

  it("falls back to server env keys, NVIDIA first", () => {
    const prevN = process.env.NVIDIA_API_KEY;
    const prevO = process.env.OPENROUTER_API_KEY;
    process.env.NVIDIA_API_KEY = "nvapi-server";
    delete process.env.OPENROUTER_API_KEY;
    try {
      expect(resolveProviderKey(undefined).provider.name).toBe("nvidia");
      delete process.env.NVIDIA_API_KEY;
      process.env.OPENROUTER_API_KEY = "sk-or-server";
      expect(resolveProviderKey(undefined).provider.name).toBe("openrouter");
    } finally {
      if (prevN === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = prevN;
      if (prevO === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevO;
    }
  });

  it("fails clearly when no provider key exists anywhere", () => {
    const prevN = process.env.NVIDIA_API_KEY;
    const prevO = process.env.OPENROUTER_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    try {
      expect(() => resolveProviderKey(undefined)).toThrow(/No AI provider key/);
    } finally {
      if (prevN !== undefined) process.env.NVIDIA_API_KEY = prevN;
      if (prevO !== undefined) process.env.OPENROUTER_API_KEY = prevO;
    }
  });
});
