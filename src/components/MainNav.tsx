"use client";

export type MainView = "reflect" | "check" | "learn" | "history" | "settings";

// The primary mental model: Reflect → Check → Learn → History → Settings.
// "Check" is the Reality Check queue and gets a live due-count badge so the
// daily loop never hides in an analytics tab.
//
// On a phone the five tabs sit in a bottom bar — the row used to scroll
// sideways under the brand and cut its own first tab in half. From `sm` up
// the same buttons sit inline next to the wordmark.

const items: { id: MainView; label: string; icon: string }[] = [
  { id: "reflect", label: "Reflect", icon: "✦" },
  { id: "check", label: "Check", icon: "✓" },
  { id: "learn", label: "Learn", icon: "⌁" },
  { id: "history", label: "History", icon: "↺" },
  { id: "settings", label: "Settings", icon: "⚙" },
];

export default function MainNav({ view, dueCount = 0, onChange }: {
  view: MainView;
  dueCount?: number;
  onChange: (view: MainView) => void;
}) {
  return (
    <nav
      aria-label="Main navigation"
      className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-1 border-t border-border bg-card/95 px-2 pt-1.5 backdrop-blur-md sm:static sm:flex sm:items-center sm:rounded-xl sm:border sm:bg-card/70 sm:p-1"
      style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
    >
      {items.map((item) => {
        const active = item.id === view;
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`nav-${item.id}`}
            aria-current={active ? "page" : undefined}
            onClick={() => onChange(item.id)}
            className={`relative flex flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-[10px] font-medium transition-colors sm:flex-row sm:gap-1.5 sm:px-3 sm:py-1.5 sm:text-xs ${
              active ? "text-speak" : "text-muted hover:text-foreground"
            }`}
          >
            <span
              aria-hidden="true"
              className={`flex h-7 w-11 items-center justify-center rounded-full text-[15px] leading-none transition-colors sm:h-auto sm:w-auto sm:text-[13px] ${
                active ? "bg-speaksoft" : ""
              }`}
            >
              {item.icon}
              {item.id === "check" && dueCount > 0 && (
                <span
                  aria-label={`${dueCount} reality checks due`}
                  className="absolute right-1 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-review px-1 text-[10px] font-semibold text-white sm:static sm:ml-1"
                >
                  {dueCount}
                </span>
              )}
            </span>
            {item.label}
          </button>
        );
      })}
    </nav>
  );
}
