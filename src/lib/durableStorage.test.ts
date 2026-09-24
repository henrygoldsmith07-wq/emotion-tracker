import { describe, expect, it } from "vitest";
import { redisRestShape } from "./durableStorage";

describe("Upstash REST request shape", () => {
  it("uses a one-dimensional body on the base endpoint for one command", () => {
    expect(redisRestShape([["GET", "reflectModelQuality.v1"]])).toEqual({
      suffix: "",
      body: ["GET", "reflectModelQuality.v1"],
    });
  });

  it("uses /pipeline with a two-dimensional body for non-atomic batches", () => {
    const commands = [["GET", "a"], ["GET", "b"]];
    expect(redisRestShape(commands)).toEqual({
      suffix: "/pipeline",
      body: commands,
    });
  });

  it("uses /multi-exec for atomic multi-command updates", () => {
    const commands = [["INCR", "counter"], ["PEXPIRE", "counter", 60000]];
    expect(redisRestShape(commands, true)).toEqual({
      suffix: "/multi-exec",
      body: commands,
    });
  });

  it("rejects an empty command batch", () => {
    expect(() => redisRestShape([])).toThrow(/at least one/i);
  });
});
