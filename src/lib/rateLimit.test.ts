import { describe, it, expect } from "vitest";
import { rateLimit, getClientIp, checkRateLimit } from "./rateLimit";

describe("rateLimit", () => {
  it("allows up to limit then denies", () => {
    const key = `test-${Date.now()}-allow`;
    expect(rateLimit(key, 2, 60_000).ok).toBe(true);
    expect(rateLimit(key, 2, 60_000).ok).toBe(true);
    expect(rateLimit(key, 2, 60_000).ok).toBe(false);
  });

  it("getClientIp honours x-forwarded-for only behind a trusted proxy", () => {
    const req = {
      headers: {
        get: (k: string) => (k === "x-forwarded-for" ? "1.2.3.4, 5.6.7.8" : null),
      },
    } as unknown as Request;

    // Without TRUST_PROXY the client-controlled header is ignored (spoof-proof)
    delete process.env.TRUST_PROXY;
    expect(getClientIp(req)).toBe("unknown");

    // Behind a trusted proxy it names the real client
    process.env.TRUST_PROXY = "1";
    try {
      expect(getClientIp(req)).toBe("1.2.3.4");
    } finally {
      delete process.env.TRUST_PROXY;
    }
  });

  it("getClientIp ignores a spoofed x-real-ip when there is no trusted proxy", () => {
    // x-real-ip is set by the client just as x-forwarded-for is. Honouring
    // it unconditionally let a caller mint a fresh rate-limit bucket on every
    // request, so the limit on the paid route never fired for the one client
    // it exists to stop.
    const req = {
      headers: {
        get: (k: string) => (k === "x-real-ip" ? "203.0.113.9" : null),
      },
    } as unknown as Request;

    delete process.env.TRUST_PROXY;
    expect(getClientIp(req)).toBe("unknown");

    // Behind a trusted proxy it is a real address and is worth using.
    process.env.TRUST_PROXY = "1";
    try {
      expect(getClientIp(req)).toBe("203.0.113.9");
    } finally {
      delete process.env.TRUST_PROXY;
    }
  });
});

describe("the paid route cannot be sprayed by rotating a header", () => {
  it("counts spoofed requests against one bucket and eventually refuses", async () => {
    // The property that matters, stated as behaviour rather than as a
    // comment: no matter what the caller puts in a header it controls, the
    // limiter still runs out. Before the fix each spoofed value got its own
    // bucket, so this loop ran forever without a single 429.
    delete process.env.TRUST_PROXY;
    const name = `reflect-spoof-${Date.now()}`;
    const limit = 5;

    let refusals = 0;
    for (let i = 0; i < limit * 3; i++) {
      const request = {
        headers: {
          get: (k: string) =>
            k === "x-real-ip" ? `198.51.100.${i}` : k === "x-forwarded-for" ? `203.0.113.${i}` : null,
        },
      } as unknown as Request;
      const limited = await checkRateLimit(request, { name, limit, windowMs: 60_000 });
      if (limited) refusals += 1;
    }

    expect(refusals).toBeGreaterThan(0);
  });

  it("still separates clients when a trusted proxy is in front", async () => {
    process.env.TRUST_PROXY = "1";
    try {
      const name = `reflect-trusted-${Date.now()}`;
      const make = (ip: string) =>
        ({
          headers: { get: (k: string) => (k === "x-forwarded-for" ? ip : null) },
        }) as unknown as Request;

      // One client exhausts its own budget...
      for (let i = 0; i < 3; i++) {
        expect(await checkRateLimit(make("1.1.1.1"), { name, limit: 3, windowMs: 60_000 })).toBeNull();
      }
      expect(await checkRateLimit(make("1.1.1.1"), { name, limit: 3, windowMs: 60_000 })).not.toBeNull();
      // ...and a different client is unaffected.
      expect(await checkRateLimit(make("2.2.2.2"), { name, limit: 3, windowMs: 60_000 })).toBeNull();
    } finally {
      delete process.env.TRUST_PROXY;
    }
  });
});
