// bench-embedder.mjs — measures MiniLM local-embedding costs against budgets:
//   cold start (model download + first inference)  < 2000 ms after model cached
//   warm interactive batch (100 assumptions)       < 500 ms
// Run: node scripts/bench-embedder.mjs [N]
import { pipeline, env } from "@huggingface/transformers";

const N = Number(process.argv[2] ?? 100);
const BUDGET_COLD_MS = 2000;
const BUDGET_WARM_100_MS = 500;
env.cacheDir = ".embedcache";

const t = (ms) => `${Math.round(ms)}ms`;

console.log("— downloading/loading quantised MiniLM (cold) —");
let t0 = performance.now();
const extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });
const coldMs = performance.now() - t0;

t0 = performance.now();
await extractor("warmup sentence", { pooling: "mean", normalize: true });
const firstInferMs = performance.now() - t0;
console.log(`cold load ${t(coldMs)} · first inference ${t(firstInferMs)} · total cold path ${t(coldMs + firstInferMs)} (budget ${t(BUDGET_COLD_MS)})`);

const mk = (i) => `They don't value me at all, variation ${i} of the same underlying interpretation about worth`;
for (const n of [100, 500, 1000].filter((x) => x <= Math.max(N, 100))) {
  const texts = Array.from({ length: n }, (_, i) => mk(i % 40));
  t0 = performance.now();
  const out = await extractor(texts, { pooling: "mean", normalize: true });
  const ms = performance.now() - t0;
  const dims = out.dims ? out.dims[out.dims.length - 1] : "?";
  console.log(`${String(n).padStart(4)} texts: batched ${t(ms)} (${(n / (ms / 1000)).toFixed(0)}/s), dim ${dims}`);
}

// warm single-shot latency (the per-call path the app uses from cache)
const warmTexts = Array.from({ length: 100 }, (_, i) => mk((i + 7) % 40));
t0 = performance.now();
for (const s of warmTexts.slice(0, 25)) await extractor(s, { pooling: "mean", normalize: true });
const warm25 = (performance.now() - t0) / 25;
console.log(`warm single latency ≈ ${t(warm25)} ×25 sampled (budget for 100-text interactive batch ${t(BUDGET_WARM_100_MS)})`);
if (coldMs + firstInferMs > BUDGET_COLD_MS) console.log("⚠ COLD BUDGET EXCEEDED");
