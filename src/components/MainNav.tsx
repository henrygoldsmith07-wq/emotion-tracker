"use client";

export type MainView = "reflect" | "check" | "learn" | "history" | "settings";

// The primary mental model: Reflect → Check → Learn → History → Settings.
// "Check" is the Reality Check queue and gets a live due-count badge so the
// daily loop never hides in an analytics tab.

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
    <nav aria-label="Main navigation" className="flex items-center gap-1 overflow-x-auto rounded-xl border border-border bg-card/70 p-1">
      {items.map((item) => {
        const active = item.id === view;
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`nav-${item.id}`}
            aria-current={active ? "page" : undefined}
            onClick={() => onChange(item.id)}
            className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${active ? "bg-accent text-white shadow-sm" : "text-muted hover:bg-card-hover hover:text-foreground"}`}
          >
            <span aria-hidden="true">{item.icon}</span>
            {item.label}
            {item.id === "check" && dueCount > 0 && (
              <span
                aria-label={`${dueCount} reality checks due`}
                className={`ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${active ? "bg-white text-accent" : "bg-amber-500 text-white"}`}
              >
                {dueCount}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
