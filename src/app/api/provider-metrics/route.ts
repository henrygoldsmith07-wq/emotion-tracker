import { NextResponse } from "next/server";
import { loadQualityStore, dimensionProvenance } from "@/lib/modelRouter";
import { ensureServerStoreReady } from "@/lib/durableStorage";

export const dynamic = "force-dynamic";

// Metadata-only observability readout: per provider:model aggregates —
// attempts, success rate, median latency, contract failures. Journal content
// never enters the quality store by construction (enums + numbers only).

export async function GET() {
  try {
    await ensureServerStoreReady(); // read the shared durable view, not just this instance
    const store = loadQualityStore();
    const models: {
      model: string; attempts: number; successRate: number | null; p50LatencyMs: number | null;
      failures: {
        transport: number; http: number; timeouts: number; emptyResponses: number;
        parse: number; validation: number; rateLimit: number; auth: number;
        invalidJson: number; schema: number; network: number; safety: number; unknown: number;
      };
    }[] = [];
    for (const [providerName, bucket] of Object.entries(store.providers)) {
      for (const [model, stats] of Object.entries(bucket)) {
        const s = stats as unknown as {
          attempts?: number; successes?: number; structuredOk?: number; latenciesMs?: number[];
          transportFailures?: number; httpFailures?: number; timeouts?: number;
          emptyResponses?: number; parseFailures?: number; validationFailures?: number;
          rateLimitFailures?: number; authFailures?: number; invalidJsonFailures?: number;
          schemaFailures?: number; networkFailures?: number; safetyRejections?: number; unknownFailures?: number;
        };
        const attempts = Number(s.attempts ?? 0);
        const successes = Number(s.successes ?? 0);
        const lat = [...(s.latenciesMs ?? [])].sort((a, b) => a - b);
        models.push({
          model: `${providerName}/${model}`,
          attempts,
          successRate: attempts ? Math.round((successes / attempts) * 1000) / 10 : null,
          p50LatencyMs: lat.length ? lat[Math.floor((lat.length - 1) / 2)] : null,
          failures: {
            transport: s.transportFailures ?? 0,
            http: s.httpFailures ?? 0,
            timeouts: s.timeouts ?? 0,
            emptyResponses: s.emptyResponses ?? 0,
            parse: s.parseFailures ?? 0,
            validation: s.validationFailures ?? 0,
            rateLimit: s.rateLimitFailures ?? 0,
            auth: s.authFailures ?? 0,
            invalidJson: s.invalidJsonFailures ?? 0,
            schema: s.schemaFailures ?? 0,
            network: s.networkFailures ?? 0,
            safety: s.safetyRejections ?? 0,
            unknown: s.unknownFailures ?? 0,
          },
        });
      }
    }
    models.sort((a, b) => (b.successRate ?? 0) - (a.successRate ?? 0));
    const withSources = models.map((m) => {
      const slash = m.model.indexOf("/");
      const providerName = slash > 0 ? m.model.slice(0, slash) : m.model;
      const modelName = slash > 0 ? m.model.slice(slash + 1) : m.model;
      return { ...m, dimensionSources: dimensionProvenance(providerName, modelName) };
    });
    return NextResponse.json({ generatedAt: new Date().toISOString(), models: withSources });
  } catch {
    return NextResponse.json({ error: "metrics unavailable" }, { status: 500 });
  }
}
