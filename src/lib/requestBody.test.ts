import { describe, expect, it } from "vitest";
import { readRequestTextLimited, RequestBodyTooLargeError } from "./requestBody";

describe("readRequestTextLimited", () => {
  it("reads a normal request body", async () => {
    const request = new Request("https://reflect.test/api", {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    });
    await expect(readRequestTextLimited(request, 1024)).resolves.toBe('{"ok":true}');
  });

  it("enforces the byte limit independently of Content-Length", async () => {
    const request = new Request("https://reflect.test/api", {
      method: "POST",
      body: "x".repeat(200),
      headers: { "content-length": "1" },
    });
    await expect(readRequestTextLimited(request, 100)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });

  it("counts UTF-8 bytes rather than JavaScript characters", async () => {
    const body = "🙂".repeat(20); // 80 UTF-8 bytes
    const request = new Request("https://reflect.test/api", { method: "POST", body });
    await expect(readRequestTextLimited(request, 60)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
  });
});
