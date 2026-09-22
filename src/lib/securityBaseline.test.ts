import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type LockEntry = {
  version?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

function versionTuple(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) throw new Error(`Invalid semver: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function atLeast(version: string, minimum: string): boolean {
  const a = versionTuple(version);
  const b = versionTuple(minimum);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

const packageJson = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { dependencies: Record<string, string> };

const lock = JSON.parse(
  readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"),
) as { packages: Record<string, LockEntry> };

describe("framework security baseline", () => {
  it("keeps Next.js at or above the August 2026 patched line", () => {
    const declared = packageJson.dependencies.next;
    expect(atLeast(declared, "16.3.3")).toBe(true);
    expect(lock.packages["node_modules/next"]?.version).toBe(declared);
  });

  it("keeps Next runtime companions on the exact same patch", () => {
    const declared = packageJson.dependencies.next;
    expect(lock.packages["node_modules/@next/env"]?.version).toBe(declared);
    for (const name of [
      "@next/swc-darwin-arm64",
      "@next/swc-darwin-x64",
      "@next/swc-linux-arm64-gnu",
      "@next/swc-linux-arm64-musl",
      "@next/swc-linux-x64-gnu",
      "@next/swc-linux-x64-musl",
      "@next/swc-win32-arm64-msvc",
      "@next/swc-win32-x64-msvc",
    ]) {
      expect(lock.packages[`node_modules/${name}`]?.version).toBe(declared);
    }
  });

  it("keeps Next's patched Sharp separate from Transformers' older compatible copy", () => {
    const next = lock.packages["node_modules/next"];
    expect(next?.optionalDependencies?.sharp).toBe("^0.35.4");
    expect(lock.packages["node_modules/next/node_modules/sharp"]?.version).toBe("0.35.4");
    // Transformers 4.2 currently requires ^0.34.5, so npm must not flatten
    // Next's newer Sharp over the package used by the local embedding stack.
    expect(lock.packages["node_modules/sharp"]?.version).toBe("0.34.5");
  });
});
