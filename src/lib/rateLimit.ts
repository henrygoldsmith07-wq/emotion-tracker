import { NextResponse } from "next/server";
import { durableConfigured, durableRateLimit } from "./durableStorage";

// Lightweight, dependency-free per-client rate limiter (fixed window).
//
// It guards the paid API routes so a single visitor can't spam an endpoint and
// run up the account owner's bill. State lives in the server process, so on a
// single long-lived server this is enforced globally.
//
// NOTE: on multi-instance or serverless deployments each instance keeps its own
// counters, so the effective limit is (limit × instances) unless the shared
// Upstash limiter is configured below.

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Keep the Map from growing without bound by pruning expired buckets whenever
// it gets large. Cheap and only runs occasionally.
function pruneIfNeeded(now: number) {
  if (buckets.size < 5000) return;
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(key);
  }
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  pruneIfNeeded(now);

  const existing = buckets.get(key);
  if (!existing || now >= existing.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfterSeconds: 0 };
  }

  if (existing.count >= limit) {
    return {
      ok: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { ok: true, remaining: limit - existing.count, retryAfterSeconds: 0 };
}

// Best-effort client identifier.
//
// Security note: BOTH x-forwarded-for and x-real-ip are client-controlled
// unless a trusted proxy overwrites them. Honour either only when
// TRUST_PROXY=1 is set. Otherwise return the "unknown" sentinel — all such
// callers share one bucket, so rotating spoofed headers cannot mint unlimited
// fresh quota against the paid-API route.
export function getClientIp(request: Request): string {
  if (process.env.TRUST_PROXY !== "1") return "unknown";
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface RateLimitOptions {
  // Distinguishes buckets per endpoint so limits don't bleed across routes.
  name: string;
  // Max requests allowed per window, per client.
  limit: number;
  // Window length in milliseconds.
  windowMs: number;
}

// Returns a 429 NextResponse when the client is over the limit, or null when
// the request may proceed. Call at the top of a route handler:
//
//   const limited = await checkRateLimit(request, { name: "generate", limit: 10, windowMs: 60_000 });
//   if (limited) return limited;
//
// Global shared counter (Upstash) when configured — counters survive serverless
// instances/cold starts; otherwise falls back to the in-process limiter.
export async function checkRateLimit(
  request: Request,
  options: RateLimitOptions,
): Promise<NextResponse | null> {
  const ip = getClientIp(request);
  const key = `${options.name}:${ip}`;

  if (durableConfigured()) {
    try {
      const result = await durableRateLimit(key, options.limit, options.windowMs);
      if (!result.ok) {
        return NextResponse.json(
          { error: "Too many requests. Please wait a moment and try again." },
          { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds), "Cache-Control": "no-store" } },
        );
      }
      return null;
    } catch {
      // shared store unreachable — fall through to in-process limiting below
    }
  }

  const result = rateLimit(key, options.limit, options.windowMs);
  if (!result.ok) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds), "Cache-Control": "no-store" } },
    );
  }
  return null;
}
