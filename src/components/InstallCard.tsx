"use client";

import { useCallback, useEffect, useState } from "react";
import {
  detectInstallability,
  isIosDevice,
  isStandalone,
  IOS_INSTALL_STEPS,
  type BeforeInstallPromptEvent,
  type Installability,
} from "@/lib/installPrompt";

// InstallCard — let the user put Reflect on their home screen.
//
// Installability is the mechanism this product's return visit rests on: a
// journal that is one tap from the home screen gets opened; a journal buried
// in a browser tab does not. So this is a real feature, not a novelty — but
// it is also the kind of thing that turns into clutter if it is pushed on
// everyone, so it lives in Settings and only appears when the browser can
// actually do it.
//
//   - Chromium  → a one-click Install button (the install prompt is captured
//                 and re-fired on click, which is the only way to keep the
//                 browser's own "install?" bubble from appearing unbidden).
//   - iOS Safari→ the three manual steps. The app cannot trigger Add to Home
//                 Screen, so pretending otherwise would be dishonest.
//   - Installed  → nothing at all. There is nothing left to offer.
//   - Otherwise  → nothing at all.

export default function InstallCard() {
  const [state, setState] = useState<Installability | null>(null);
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const evaluate = (hasPrompt: boolean) => {
      setState(
        detectInstallability({
          standalone: isStandalone(window),
          ios: isIosDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0),
          hasPrompt,
        }),
      );
    };

    const onBeforeInstallPrompt = (event: Event) => {
      // Suppress the browser's own mini-infobar: the app offers a better,
      // explained install instead.
      event.preventDefault();
      setPrompt(event as BeforeInstallPromptEvent);
      evaluate(true);
    };

    const onInstalled = () => {
      setPrompt(null);
      evaluate(false);
    };

    evaluate(false);
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!prompt) return;
    setBusy(true);
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      setResult(
        choice.outcome === "accepted"
          ? "Reflect was added to your home screen."
          : "Not installed — you can do it later from here.",
      );
      if (choice.outcome === "accepted") {
        setPrompt(null);
        setState("installed");
      }
    } catch {
      setResult("The browser could not start the install. You can add Reflect to your home screen from the browser menu.");
    } finally {
      setBusy(false);
    }
  }, [prompt]);

  if (state === null || state === "installed" || state === "unavailable") return null;

  return (
    <section className="rounded-2xl border border-border bg-card p-4" aria-labelledby="install-title" data-testid="install-card">
      <h2 id="install-title" className="text-sm font-semibold">Install Reflect</h2>
      {state === "installable" ? (
        <>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
            Put Reflect on your home screen. It opens like an app, launches without a
            connection, and your journal stays where it already is — on this device.
          </p>
          <button
            type="button"
            onClick={() => void install()}
            disabled={busy}
            className="mt-3 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-onaccent hover:bg-accent-hover disabled:opacity-60"
          >
            {busy ? "Installing…" : "Install Reflect"}
          </button>
          {result && <p className="mt-2 text-xs text-muted" role="status">{result}</p>}
        </>
      ) : (
        <>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted">
            On iPhone and iPad, Safari can add Reflect to your home screen. It then
            opens like an app and works without a connection.
          </p>
          <ol className="mt-2 flex list-decimal flex-col gap-1 pl-4">
            {IOS_INSTALL_STEPS.map((step) => (
              <li key={step} className="text-xs leading-relaxed text-muted">{step}</li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
