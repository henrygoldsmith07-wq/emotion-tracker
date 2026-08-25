// localEmbedder.ts — real learned embeddings, 100% in-browser.
// Uses transformers.js with the quantised MiniLM-L6-v2 ONNX weights
// (~23 MB, downloaded once by the browser, cached by the service worker/HTTP
// cache afterwards). No journal text ever leaves the device.

import type { EmbeddingFn } from "./semantic";

type Pipeline = (texts: string | string[], opts?: Record<string, unknown>) => Promise<{ data: Float32Array; dims: number[] }>;

let pipelinePromise: Promise<Pipeline | null> | null = null;
const cache = new Map<string, Float32Array>();

async function loadPipeline(): Promise<Pipeline | null> {
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      try {
        const mod = await import("@huggingface/transformers");
        const extractor = await mod.pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });
        return ((text: string) => extractor(text, { pooling: "mean", normalize: true })) as Pipeline;
      } catch (error) {
        console.warn("[localEmbedder] model unavailable — falling back to hash embedder:", error instanceof Error ? error.message : error);
        return null;
      }
    })();
  }
  return pipelinePromise;
}

/** Cached embedding function backed by MiniLM; returns null until loaded. */
export async function getLearnedEmbeddingFn(): Promise<EmbeddingFn | null> {
  const pipe = await loadPipeline();
  if (!pipe) return null;
  const fn: EmbeddingFn = (text) => {
    // Sync signature required by the pipeline; served from cache because
    // callers pre-warm texts via warmup() before running detection.
    const hit = cache.get(text);
    if (!hit) throw new Error("[localEmbedder] embedding not warmed — call warmup() first");
    return hit;
  };
  return fn;
}

/** Pre-compute embeddings in BATCHES (transformers.js supports array input —
 *  far faster than per-string inference). Never blocks the app: callers
 *  invoke this fire-and-forget; detection uses whatever is cached. */
export async function warmup(texts: string[], opts: { batchSize?: number } = {}): Promise<void> {
  const pipe = await loadPipeline();
  if (!pipe) return;
  const batch = opts.batchSize ?? 16;
  const pending = texts.filter((t) => !cache.has(t));
  for (let i = 0; i < pending.length; i += batch) {
    const slice = pending.slice(i, i + batch);
    const out = await pipe(slice, { pooling: "mean", normalize: true });
    for (let k = 0; k < slice.length; k++) {
      // transformers.js returns stacked tensor data; each row is dims long
      const rows = out.data as Float32Array;
      const dim = rows.length / slice.length;
      cache.set(slice[k]!, new Float32Array(rows.buffer, k * dim * 4, dim));
    }
  }
}

export function warmupCacheSize(): number {
  return cache.size;
}
