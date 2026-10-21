"use client";

import { useEffect, useState } from "react";

// OfflineBanner — say what is still true when the connection drops.
//
// Reflect is local-first: the journal is in this browser and the app keeps
// working without a network. That is invisible when it works, which is
// exactly when a user does not need telling — but when the connection DOES
// drop, the difference matters, and the honest thing is to say what still
// works rather than let a failed AI request look like data loss.
//
// Only the guided-AI path actually needs the network, so the banner says so
// specifically: writing, reading and checking all continue to work.

export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;

  return (
    <div role="status" data-testid="offline-banner" className="border-b border-border bg-card px-4 py-2 text-xs text-muted">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">You are offline.</span>
        <span>Your journal is still here and everything you write is saved on this device. Guided AI needs a connection.</span>
      </div>
    </div>
  );
}
