import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Set by the one-origin shell (apps/ecosystem-shell) to serve this app under
  // a path prefix. Unset means "serve at the root", which is exactly how this
  // app deploys on its own today, so leaving the variable alone changes nothing.
  basePath: process.env.APP_BASE_PATH || "",
  async headers() {
    // Security headers. Reflect is a local-first journal: the journal itself
    // never leaves the device, but the page still loads remote code paths
    // (Next.js chunks, the MiniLM model from huggingface.co for the in-browser
    // embedder) and talks to /api/reflect plus the provider relay. Locking the
    // document down limits what an injected script could do with that trust.
    // React's development runtime uses eval() to reconstruct component
    // callstacks. The strict CSP blocks it and logs an error on every dev load;
    // React never uses eval() in production, so this relaxation is dev-only.
    const scriptSrc = process.env.NODE_ENV === "production"
      ? "script-src 'self' 'unsafe-inline'"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
    const csp = [
      "default-src 'self'",
      // Next.js injects inline bootstrap scripts; 'unsafe-inline' on script-src
      // is required unless nonces are wired through the framework. Everything
      // else is locked to same-origin.
      scriptSrc,
      // Tailwind emits inline styles; transformers.js needs wasm-unsafe-eval to
      // instantiate its ONNX runtime, and 'unsafe-eval' because onnxruntime-web
      // builds method callers with new Function().
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      "img-src 'self' data: blob:",
      "connect-src 'self' https://huggingface.co https://hf.co",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          // The journal is local-first; if the site is ever served over TLS,
          // force it everywhere including subdomains for two years.
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // Never let this app be framed: clickjacking a reflection prompt
          // could trick a user into typing their private text into a fake
          // context. DENY is stronger than SAMEORIGIN here for zero cost.
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // No need to hand the URL bar a lever it does not need.
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), interest-cohort=()" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
  turbopack: {
    root: path.join(__dirname),
  },
};

export default nextConfig;
