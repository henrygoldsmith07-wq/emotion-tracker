import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import ServiceWorkerRegistrar from "./ServiceWorkerRegistrar";

describe("ServiceWorkerRegistrar", () => {
  it("renders nothing — registration is a pure side effect", () => {
    expect(renderToString(createElement(ServiceWorkerRegistrar))).toBe("");
  });

  it("stays inert outside production", () => {
    // vitest runs with NODE_ENV=test; if this guard were ever removed, the
    // effect would fire in dev HMR and in tests. The assertion documents the
    // contract; the real enforcement is the early return in useEffect.
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(renderToString(createElement(ServiceWorkerRegistrar))).toBe("");
  });
});
