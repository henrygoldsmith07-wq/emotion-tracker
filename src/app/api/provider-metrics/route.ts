import { NextResponse } from "next/server";
import { loadQualityStore } from "@/lib/modelRouter";
import { ensureServerStoreReady } from "@/lib/durableStorage";

export const dynamic = "force-dynamic";

// Metadata-only observability readout: per provider:model aggregates —
// attempts, success rate, median latency, contract failures. Journal content
// never enters the quality store by construction (enums + numbers only).

export async function GET() {
  try {
    await ensureServerStoreReady(); // read the shared durable view, not just this instance
    const store = loadQualityStore();
    const models: { model: string; attempts: number; successRate: number | null; p50LatencyMs: number | null; contractFailures: number }[] = [];
    for (const [providerName, bucket] of Object.entries(store.providers)) {
      for (const [model, stats] of Object.entries(bucket)) {
        const s = stats as unknown as { attempts?: number; successes?: number; structuredOk?: number; latenciesMs?: number[] };
        const attempts = Number(s.attempts ?? 0);
        const successes = Number(s.successes ?? 0);
        const structuredOk = Number(s.structuredOk ?? 0);
        const lat = [...(s.latenciesMs ?? [])].sort((a, b) => a - b);
        models.push({
          model: `${providerName}/${model}`,
          attempts,
          successRate: attempts ? Math.round((successes / attempts) * 1000) / 10 : null,
          p50LatencyMs: lat.length ? lat[Math.floor((lat.length - 1) / 2)] : null,
          contractFailures: Math.max(0, attempts - successes - structuredOk),
        });
      }
    }
    models.sort((a, b) => (b.successRate ?? 0) - (a.successRate ?? 0));
    return NextResponse.json({ generatedAt: new Date().toISOString(), models });
  } catch {
    return NextResponse.json({ error: "metrics unavailable" }, { status: 500 });
  }
}
