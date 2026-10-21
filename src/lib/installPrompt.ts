// installPrompt.ts — can this browser install Reflect, and how?
//
// Installability is the difference between a journal that lives in a browser
// tab and one that lives on the user's home screen. For a product whose
// entire loop depends on the user coming back tomorrow, that is not a
// convenience — it is the mechanism the retention strategy rests on.
//
// Not every browser can install an app, and the two that matter behave
// differently:
//
//   - Chromium (Chrome, Edge, Brave, Arc) fires `beforeinstallprompt`, which
//     can be captured and turned into a real button with one click.
//   - iOS Safari has no such event. The only route is Share → Add to Home
//     Screen, which the app cannot trigger, so all it can honestly do is
//     explain the steps.
//
// Everything here is a pure function over plain values so the rules can be
// tested without a browser.

export type Installability =
  /** Already running as an installed app. */
  | "installed"
  /** A one-click install is available right now. */
  | "installable"
  /** iOS Safari: install is possible, but only by hand. */
  | "ios-manual"
  /** This browser cannot install the app at all. */
  | "unavailable";

export interface InstallEnvironment {
  /** Running in an installed app window rather than a browser tab. */
  standalone: boolean;
  /** An iOS device. */
  ios: boolean;
  /** A `beforeinstallprompt` event has been captured. */
  hasPrompt: boolean;
}

/**
 * iOS reports as an iPhone/iPod, and iPadOS 13+ reports as a desktop Mac.
 * The Mac case is told apart by the presence of touch points — a real Mac
 * has none (or one, on some trackpads), an iPad has several.
 */
export function isIosDevice(userAgent: string, maxTouchPoints = 0): boolean {
  const ua = userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return true;
  return /macintosh/.test(ua) && maxTouchPoints > 1;
}

/**
 * The bits of the host page this module needs. `navigator` is `unknown`
 * because the iOS-only `navigator.standalone` is not in the DOM typings, and
 * a `Window` must still be assignable to this shape.
 */
export interface StandaloneHost {
  matchMedia?: (query: string) => { matches: boolean };
  navigator?: unknown;
}

/** Whether the page is running as an installed app rather than a tab. */
export function isStandalone(win: StandaloneHost | null | undefined): boolean {
  if (!win) return false;
  try {
    if (win.matchMedia?.("(display-mode: standalone)").matches) return true;
    if (win.matchMedia?.("(display-mode: fullscreen)").matches) return true;
    if (win.matchMedia?.("(display-mode: minimal-ui)").matches) return true;
  } catch {
    // An old browser without the query API still gets the iOS fallback below.
  }
  // iOS Safari sets `navigator.standalone` for home-screen web apps.
  const navigator = win.navigator as { standalone?: boolean } | undefined;
  return navigator?.standalone === true;
}

/** Work out what to offer, and what to say about it. */
export function detectInstallability(env: InstallEnvironment): Installability {
  if (env.standalone) return "installed";
  if (env.hasPrompt) return "installable";
  if (env.ios) return "ios-manual";
  return "unavailable";
}

export const IOS_INSTALL_STEPS: readonly string[] = [
  "Tap the Share button in Safari.",
  "Choose “Add to Home Screen”.",
  "Open Reflect from your home screen — it opens without a connection.",
];

/** The browser event that offers a one-click install. */
export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}
