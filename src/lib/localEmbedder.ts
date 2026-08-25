// localEmbedder.ts — real learned embeddings, 100% in-browser.
// Uses transformers.js with the quantised MiniLM-L6-v2 ONNX weights
// (~23 MB, downloaded once by the browser, cached by the service worker/HTTP
// cache afterwards). No journal text ever leaves the device.

import type { EmbeddingFn } from "./semantic";

type Pipeline = (text: string, opts?: Record<string, unknown>) => Promise<{ data: Float32Array }>;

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

/** Pre-compute embeddings for the given texts (async, batched one-by-one). */
export async function warmup(texts: string[]): Promise<void> {
  const pipe = await loadPipeline();
  if (!pipe) return;
  for (const t of texts) {
    if (cache.has(t)) continue;
    const out = await pipe(t, { pooling: "mean", normalize: true });
    cache.set(t, new Float32Array(out.data));
  }
}

export function warmupCacheSize(): number {
  return cache.size;
}
