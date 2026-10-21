"use client";

import { useEffect } from "react";

// ServiceWorkerRegistrar — installs the offline shell.
//
// Reflect promises that your journal lives on your device. That promise is
// only believable if the app itself is reachable without a network, so the
// worker is registered on every production load.
//
// Notes:
//   - Development only: a service worker caching the dev build makes hot
//     reload lie to you, so it is skipped outside production.
//   - A failure to register is never fatal. Everything the app does —
//     writing, reading, checking, learning — works without it; only the
//     offline shell is lost. The error is swallowed deliberately.
//   - The scope is "./" so the worker controls the app root whether the app
//     is served from the domain root or from a path prefix.

export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;

    let cancelled = false;
    const register = () => {
      if (cancelled) return;
      navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(() => {
        // No offline support on this browser or origin. Not worth a notice:
        // the user did not ask for it and loses nothing but the offline
        // convenience.
      });
    };

    // Registering during load keeps the worker off the critical path.
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });

    return () => {
      cancelled = true;
      window.removeEventListener("load", register);
    };
  }, []);

  return null;
}
