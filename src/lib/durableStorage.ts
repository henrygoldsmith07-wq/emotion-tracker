// durableStorage.ts — metadata-only server-side persistence for the model
// router. Uses Upstash Redis REST (plain fetch, no SDK) when configured;
// degrades to an in-process map otherwise (with a one-time warning).
//
// Only ModelStats-shaped metadata passes through here — attempts/successes/
// latencies. Journal content has no code path into this module.

import type { StorageLike } from "./modelRouter";

const KEY = "reflectModelQuality.v1";
let warned = false;
let latencySeq = 0;

function env(name: string): string | undefined {
  try {
    return process.env[name];
  } catch {
    return undefined;
  }
}

function configured(): boolean {
  return Boolean(env("UPSTASH_REDIS_REST_URL") && env("UPSTASH_REDIS_REST_TOKEN"));
}

const memory = new Map<string, string>();
let hydrated = false;

export function redisRestShape(
  commands: (string | number)[][],
  atomic = false,
): { suffix: "" | "/pipeline" | "/multi-exec"; body: (string | number)[] | (string | number)[][] } {
  if (commands.length === 0) throw new Error("at least one Redis command is required");
  if (commands.length === 1) return { suffix: "", body: commands[0]! };
  return {
    suffix: atomic ? "/multi-exec" : "/pipeline",
    body: commands,
  };
}

/** Execute Redis REST command(s). Single commands use the base endpoint with
 * a 1-D command body; batches use pipeline or atomic multi-exec explicitly. */
async function exec(commands: (string | number)[][], opts: { atomic?: boolean } = {}): Promise<unknown[]> {
  const shape = redisRestShape(commands, opts.atomic ?? false);
  const url = `${env("UPSTASH_REDIS_REST_URL")!.replace(/\/$/, "")}${shape.suffix}`;
  const token = env("UPSTASH_REDIS_REST_TOKEN")!;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(shape.body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`upstash ${res.status}`);
  const data = (await res.json()) as { result?: unknown } | { result?: unknown }[];
  if (commands.length > 1) {
    if (!Array.isArray(data)) throw new Error("upstash batch returned non-array");
    return data.map((d) => (d as { result?: unknown })?.result ?? null);
  }
  if (Array.isArray(data)) throw new Error("upstash single command returned array");
  return [(data as { result?: unknown })?.result ?? null];
}

export function durableConfigured(): boolean {
  return configured();
}

/** Atomic per-model attempt counters — Redis does the concurrency work, so
 *  concurrent serverless instances can never lose each other's updates. */
export async function durableRecordAttempt(provider: string, model: string, attempt: { ok: boolean; structuredOk?: boolean; failureClass?: string; latencyMs?: number }): Promise<void> {
  if (!configured()) return;
  const base = `quality:${provider}:${model}`;
  const cmds: (string | number)[][] = [["SADD", "quality:index", `${provider}/${model}`], ["INCR", `${base}:attempts`]];
  if (attempt.ok) cmds.push(["INCR", `${base}:successes`]);
  if (attempt.structuredOk === false && !attempt.failureClass) cmds.push(["INCR", `${base}:parseFailures`]);
  switch (attempt.failureClass) {
    case "transport": cmds.push(["INCR", `${base}:transportFailures`]); break;
    case "http": cmds.push(["INCR", `${base}:httpFailures`]); break;
    case "timeout": cmds.push(["INCR", `${base}:timeouts`]); break;
    case "empty": cmds.push(["INCR", `${base}:emptyResponses`]); break;
    case "parse": cmds.push(["INCR", `${base}:parseFailures`]); break;
    case "validation": cmds.push(["INCR", `${base}:validationFailures`]); break;
    case "rate_limit": cmds.push(["INCR", `${base}:rateLimitFailures`]); break;
    case "auth": cmds.push(["INCR", `${base}:authFailures`]); break;
    case "invalid_json": cmds.push(["INCR", `${base}:invalidJsonFailures`]); break;
    case "schema": cmds.push(["INCR", `${base}:schemaFailures`]); break;
    case "network": cmds.push(["INCR", `${base}:networkFailures`]); break;
    case "safety": cmds.push(["INCR", `${base}:safetyRejections`]); break;
    case "unknown": cmds.push(["INCR", `${base}:unknownFailures`]); break;
  }
  if (typeof attempt.latencyMs === "number" && Number.isFinite(attempt.latencyMs)) {
    const at = Date.now();
    const member = `${at}:${latencySeq++}:${Math.round(attempt.latencyMs)}`;
    cmds.push(["ZADD", `${base}:lat`, at, member]);
    // Keep only the newest 100 samples by timestamp. Older deployments stored
    // raw latency values as members; the reader below remains compatible.
    cmds.push(["ZREMRANGEBYRANK", `${base}:lat`, 0, -101]);
  }
  await exec(cmds, { atomic: true });
}

/** Atomic validation-failure counter (post-parse contract rejects). */
export function durableRecordValidation(provider: string, model: string): Promise<void> {
  return durableRecordAttempt(provider, model, { ok: false, failureClass: "validation" });
}

function p50(sorted: number[]): number | null {
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
}

/** Read every known provider:model with its durable counters + median latency. */
export async function durableReadAllModels(): Promise<{ model: string; attempts: number; successes: number; failures: Record<string, number>; p50LatencyMs: number | null }[]> {
  if (!configured()) return [];
  await ensureHydrated();
  const [indexRaw] = await exec([["SMEMBERS", "quality:index"]]);
  const ids = Array.isArray(indexRaw) ? indexRaw.filter((id): id is string => typeof id === "string") : [];
  const out: { model: string; attempts: number; successes: number; failures: Record<string, number>; p50LatencyMs: number | null }[] = [];
  for (const id of ids) {
    const base = `quality:${id}`;
    const res = (await exec([
      ["GET", `${base}:attempts`], ["GET", `${base}:successes`],
      ["GET", `${base}:transportFailures`], ["GET", `${base}:httpFailures`],
      ["GET", `${base}:timeouts`], ["GET", `${base}:emptyResponses`],
      ["GET", `${base}:parseFailures`], ["GET", `${base}:validationFailures`],
      ["GET", `${base}:rateLimitFailures`], ["GET", `${base}:authFailures`],
      ["GET", `${base}:invalidJsonFailures`], ["GET", `${base}:schemaFailures`],
      ["GET", `${base}:networkFailures`], ["GET", `${base}:safetyRejections`],
      ["GET", `${base}:unknownFailures`],
      ["ZRANGE", `${base}:lat`, "0", "-1"],
    ])) as unknown[] | null;
    if (!res) continue;
    const num = (i: number) => Number(res[i] ?? 0) || 0;
    const latRaw = Array.isArray(res[15]) ? (res[15] as unknown[]) : [];
    const lat = latRaw
      .flatMap((value) => {
        if (typeof value !== "string" && typeof value !== "number") return [];
        const text = String(value);
        const encoded = Number(text.split(":").at(-1));
        return Number.isFinite(encoded) ? [encoded] : [];
      })
      .sort((a, b) => a - b);
    out.push({
      model: id,
      attempts: num(0),
      successes: num(1),
      failures: {
        transport: num(2), http: num(3), timeouts: num(4), emptyResponses: num(5),
        parse: num(6), validation: num(7), rateLimit: num(8), auth: num(9),
        invalidJson: num(10), schema: num(11), network: num(12), safety: num(13), unknown: num(14),
      },
      p50LatencyMs: p50(lat),
    });
  }
  return out.sort((a, b) => a.model.localeCompare(b.model));
}

/** Atomic fixed-window counter in the shared store. */
export async function durableRateLimit(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; remaining: number; retryAfterSeconds: number }> {
  const bucket = Math.floor(Date.now() / windowMs);
  const k = `rl:${key}:${bucket}`;
  const res = await exec([["INCR", k], ["PEXPIRE", k, windowMs]], { atomic: true }) as unknown[] | null;
  const count = Number(Array.isArray(res) ? res[0] : res ?? 1);
  return { ok: count <= limit, remaining: Math.max(0, limit - count), retryAfterSeconds: count > limit ? Math.ceil((windowMs - (Date.now() % windowMs)) / 1000) : 0 };
}

/** Pull the shared store into the process cache once. Fire-and-forget safe:
 *  until it completes, reads fall back to whatever this instance has seen. */
export function ensureHydrated(): Promise<void> {
  if (hydrated || !configured()) return Promise.resolve();
  hydrated = true;
  return exec([["GET", KEY]])
    .then((results) => {
      const raw = results[0];
      if (!raw || typeof raw !== "string") return;
      // StorageLike expects the whole serialized QualityStore under KEY.
      // Earlier code incorrectly exploded its JSON fields into memory keys
      // ("version", "providers"), so loadQualityStore could never see it.
      memory.set(KEY, raw);
    })
    .catch(() => {
      hydrated = false; // retry next attempt
    });
}

export const serverStorage: StorageLike = {
  getItem(key) {
    return memory.get(key) ?? null;
  },
  setItem(key, value) {
    memory.set(key, value);
    if (configured()) {
      void exec([["SET", key, value]]).catch(() => {
        if (!warned) {
          warned = true;
          console.warn("[provider-metrics] durable write failed — stats stay instance-local");
        }
      });
    } else if (!warned) {
      warned = true;
      console.warn("[provider-metrics] no UPSTASH_REDIS_REST_* configured — provider stats are instance-local only");
    }
  },
};

/** Called before sync reads on the server so long-lived instances pick up
 *  cross-instance data. Safe to call repeatedly. */
export async function ensureServerStoreReady(): Promise<void> {
  await ensureHydrated();
}
