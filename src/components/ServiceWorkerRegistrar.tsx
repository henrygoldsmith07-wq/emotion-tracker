"use client";

import { useEffect } from "react";

// Registers the offline shell service worker in production builds only.
// Registration is deferred past first paint so it never competes with
// hydration, and every failure path is silent — offline support must never
// degrade the online experience.

export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return; // keep HMR clean in dev
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const timer = window.setTimeout(() => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        /* unsupported, blocked, or insecure origin — app still works fully */
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, []);

  return null;
}
