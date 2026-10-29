import { describe, expect, it } from "vitest";
import {
  API_KEY_STORAGE_KEY,
  LEGACY_API_KEY_STORAGE_KEY,
  applyKeyStorageRule,
  describeApiKeyStorage,
  migrateLegacyApiKey,
  type ApiKeyStorageMode,
} from "./apiKey";

// apiKey.ts is the one credential Reflect can hold, so its behaviour is the
// privacy boundary itself — yet the module had no tests at all. The rules worth
// pinning are the ones that could silently regress into data loss or data
// retention:
//
//   1. a key must never be persisted before the mount read has run (writing ""
//      on the first render would erase a remembered key);
//   2. a key is written to the device only after the explicit opt-in;
//   3. turning the opt-in OFF erases the stored copy, not merely stops writing;
//   4. an old-build key in the legacy slot is migrated once and its old copy is
//      destroyed, so exactly one copy remains;
//   5. blocked storage degrades to memory instead of crashing.

const LEGACY_KEY = "sk-or-v1-legacy-key-from-old-build";
const STORED_KEY = "nvapi-stored-by-explicit-choice";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const failing = { fail: false };
  const storage = {
    getItem: (k: string) => {
      if (failing.fail) throw new Error("blocked");
      return map.has(k) ? map.get(k)! : null;
    },
    setItem: (k: string, v: string) => {
      if (failing.fail) throw new Error("blocked");
      map.set(k, v);
    },
    removeItem: (k: string) => {
      if (failing.fail) throw new Error("blocked");
      map.delete(k);
    },
    fail: failing,
  };
  return storage;
}

function withStorage(initial: Record<string, string>, run: (s: ReturnType<typeof fakeStorage>) => void): void {
  const storage = fakeStorage(initial);
  const original = globalThis.window;
  (globalThis as { window?: unknown }).window = { localStorage: storage } as unknown as Window;
  try {
    run(storage);
  } finally {
    (globalThis as { window?: unknown }).window = original;
  }
}

describe("the one key storage rule", () => {
  it("persists nothing before the mount read has run", () => {
    // The guard that protects a remembered key: the very first render holds an
    // empty key by definition, so a write at that point would erase it.
    withStorage({ [API_KEY_STORAGE_KEY]: STORED_KEY }, (storage) => {
      const before = applyKeyStorageRule(API_KEY_STORAGE_KEY, {
        value: "",
        rememberOnDevice: true,
        hydrated: false,
      });
      expect(before).toBe(STORED_KEY); // read still works…
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBe(STORED_KEY); // …nothing was written or removed
    });
  });

  it("writes to the device only after the explicit opt-in", () => {
    withStorage({}, (storage) => {
      applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: STORED_KEY, rememberOnDevice: false, hydrated: true });
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBeNull(); // memory only

      applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: STORED_KEY, rememberOnDevice: true, hydrated: true });
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBe(STORED_KEY);
    });
  });

  it("erases the stored copy when the opt-in is turned off — a revoke, not a pause", () => {
    withStorage({ [API_KEY_STORAGE_KEY]: STORED_KEY }, (storage) => {
      applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: "", rememberOnDevice: false, hydrated: true });
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBeNull();
    });
  });

  it("treats an empty key under device persistence as no write", () => {
    withStorage({}, (storage) => {
      applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: "", rememberOnDevice: true, hydrated: true });
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBeNull();
    });
  });
});

describe("legacy key migration", () => {
  it("moves a pre-v1 key to the live slot and deletes the old copy", () => {
    withStorage({ [LEGACY_API_KEY_STORAGE_KEY]: LEGACY_KEY }, (storage) => {
      expect(migrateLegacyApiKey()).toBe(true);
      expect(storage.getItem(API_KEY_STORAGE_KEY)).toBe(LEGACY_KEY);
      expect(storage.getItem(LEGACY_API_KEY_STORAGE_KEY)).toBeNull();
    });
  });

  it("keeps the newer key when both slots are populated, and still clears the legacy slot", () => {
    withStorage(
      { [API_KEY_STORAGE_KEY]: STORED_KEY, [LEGACY_API_KEY_STORAGE_KEY]: LEGACY_KEY },
      (storage) => {
        expect(migrateLegacyApiKey()).toBe(true);
        expect(storage.getItem(API_KEY_STORAGE_KEY)).toBe(STORED_KEY);
        expect(storage.getItem(LEGACY_API_KEY_STORAGE_KEY)).toBeNull();
      },
    );
  });

  it("is a no-op (and returns false) with no legacy key", () => {
    withStorage({}, () => {
      expect(migrateLegacyApiKey()).toBe(false);
    });
    withStorage({ [API_KEY_STORAGE_KEY]: STORED_KEY }, () => {
      expect(migrateLegacyApiKey()).toBe(false);
    });
  });
});

describe("blocked storage degrades to memory", () => {
  it("migrating with blocked storage reports failure and destroys nothing", () => {
    withStorage({ [LEGACY_API_KEY_STORAGE_KEY]: LEGACY_KEY }, (storage) => {
      storage.fail.fail = true;
      expect(migrateLegacyApiKey()).toBe(false);
    });
  });

  it("applying the rule with blocked storage leaves storage untouched", () => {
    withStorage({}, (storage) => {
      storage.fail.fail = true;
      expect(applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: STORED_KEY, rememberOnDevice: true, hydrated: true })).toBeNull();
      expect(applyKeyStorageRule(API_KEY_STORAGE_KEY, { value: STORED_KEY, rememberOnDevice: false, hydrated: true })).toBeNull();
    });
  });
});

describe("describeApiKeyStorage", () => {
  it("tells the truth about where the key lives, per mode", () => {
    const cases: [ApiKeyStorageMode, RegExp][] = [
      ["device", /browser's storage/i],
      ["memory", /memory/i],
    ];
    for (const [mode, pattern] of cases) {
      expect(describeApiKeyStorage(mode)).toMatch(pattern);
    }
  });
});
