import { describe, it, expect, afterEach, vi } from "vitest";
import {
  persistenceStatus,
  requestPersistence,
  describePersistence,
  formatBytes,
  type PersistenceStatus,
} from "./storagePersistence";

function stubStorageManager(sm: unknown): void {
  vi.stubGlobal("navigator", { storage: sm });
}

describe("persistenceStatus", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports unsupported when the API is absent", async () => {
    stubStorageManager(undefined);
    const status = await persistenceStatus();
    expect(status.state).toBe("unsupported");
    expect(status.granted).toBe(false);
  });

  it("reports persistent when the browser says so", async () => {
    stubStorageManager({
      persisted: async () => true,
      estimate: async () => ({ usage: 2048, quota: 1048576 }),
    });
    const status = await persistenceStatus();
    expect(status.state).toBe("persistent");
    expect(status.granted).toBe(true);
    expect(status.usageBytes).toBe(2048);
    expect(status.quotaBytes).toBe(1048576);
  });

  it("reports best-effort when not persisted", async () => {
    stubStorageManager({ persisted: async () => false, estimate: async () => ({}) });
    const status = await persistenceStatus();
    expect(status.state).toBe("best-effort");
    expect(status.granted).toBe(false);
    expect(status.usageBytes).toBeNull();
  });

  it("survives a throwing estimate", async () => {
    stubStorageManager({
      persisted: async () => true,
      estimate: async () => { throw new Error("nope"); },
    });
    const status = await persistenceStatus();
    expect(status.state).toBe("persistent");
    expect(status.usageBytes).toBeNull();
  });

  it("never throws when the manager itself throws", async () => {
    stubStorageManager({
      persisted: async () => { throw new Error("blocked"); },
    });
    await expect(persistenceStatus()).resolves.toMatchObject({ state: "unsupported" });
  });
});

describe("requestPersistence", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not re-request when already persistent", async () => {
    const persist = vi.fn(async () => true);
    stubStorageManager({ persisted: async () => true, persist, estimate: async () => ({}) });
    const status = await requestPersistence();
    expect(status.state).toBe("persistent");
    expect(persist).not.toHaveBeenCalled();
  });

  it("asks once and reports a grant", async () => {
    let persisted = false;
    const persist = vi.fn(async () => { persisted = true; return true; });
    stubStorageManager({
      persisted: async () => persisted,
      persist,
      estimate: async () => ({}),
    });
    const status = await requestPersistence();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(status.state).toBe("persistent");
    expect(status.granted).toBe(true);
  });

  it("does not claim protection when the browser refuses", async () => {
    stubStorageManager({ persisted: async () => false, persist: async () => false, estimate: async () => ({}) });
    const status = await requestPersistence();
    expect(status.state).toBe("best-effort");
    expect(status.granted).toBe(false);
  });

  // Some engines resolve true without actually flipping the flag. Trusting the
  // return value over the reported state would show "protected" when it is not.
  it("trusts the reported state over an over-optimistic return value", async () => {
    stubStorageManager({ persisted: async () => false, persist: async () => true, estimate: async () => ({}) });
    const status = await requestPersistence();
    expect(status.state).toBe("best-effort");
    expect(status.granted).toBe(false);
  });

  it("never throws when persist rejects", async () => {
    stubStorageManager({
      persisted: async () => false,
      persist: async () => { throw new Error("denied"); },
      estimate: async () => ({}),
    });
    await expect(requestPersistence()).resolves.toBeDefined();
  });

  it("reports unsupported without a persist method", async () => {
    stubStorageManager({ persisted: async () => false });
    const status = await requestPersistence();
    expect(status.state).toBe("unsupported");
  });
});

describe("describePersistence", () => {
  const base: PersistenceStatus = { state: "best-effort", usageBytes: null, quotaBytes: null, granted: false };

  // A private journal must never be told it is protected when it is not.
  it("says best-effort storage may be cleared, and points at the backup", () => {
    const text = describePersistence(base);
    expect(text).toMatch(/may clear it/i);
    expect(text).toMatch(/export a backup/i);
    expect(text).not.toMatch(/will not clear/i);
  });

  it("confirms protection only when persistent", () => {
    const text = describePersistence({ ...base, state: "persistent", granted: true });
    expect(text).toMatch(/will not clear it/i);
  });

  it("admits when the browser cannot report the state", () => {
    expect(describePersistence({ ...base, state: "unsupported" })).toMatch(/cannot tell/i);
  });
});

describe("formatBytes", () => {
  it("formats across magnitudes", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("rejects nonsense input rather than printing NaN", () => {
    expect(formatBytes(Number.NaN)).toBe("—");
    expect(formatBytes(-1)).toBe("—");
  });
});
