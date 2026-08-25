// durableStorage.ts — metadata-only server-side persistence for the model
// router. Uses Upstash Redis REST (plain fetch, no SDK) when configured;
// degrades to an in-process map otherwise (with a one-time warning).
//
// Only ModelStats-shaped metadata passes through here — attempts/successes/
// latencies. Journal content has no code path into this module.

import type { StorageLike } from "./modelRouter";

const KEY = "reflectModelQuality.v1";
let warned = false;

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

async function rest(command: string, value?: string): Promise<string | null> {
  const url = env("UPSTASH_REDIS_REST_URL")!;
  const token = env("UPSTASH_REDIS_REST_TOKEN")!;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify([command, KEY, ...(value !== undefined ? [value] : [])]),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`upstash ${res.status}`);
  const data = (await res.json()) as { result?: string | null };
  return data.result ?? null;
}

/** Pull the shared store into the process cache once. Fire-and-forget safe:
 *  until it completes, reads fall back to whatever this instance has seen. */
export function ensureHydrated(): Promise<void> {
  if (hydrated || !configured()) return Promise.resolve();
  hydrated = true;
  return rest("GET")
    .then((raw) => {
      if (!raw) return;
      try {
        const entries = Object.entries(JSON.parse(raw) as Record<string, string>);
        for (const [k, v] of entries) memory.set(k, v);
      } catch {
        /* corrupt remote — keep local view */
      }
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
      void rest("SET", value).catch(() => {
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
