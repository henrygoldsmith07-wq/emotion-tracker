"use client";

import { describeApiKeyStorage, type ApiKeyStorageMode } from "@/lib/apiKey";

// ApiKeyBar — where a provider key lives, stated accurately and revocable.
//
// This bar used to claim the key was "stored at rest in this browser", which
// is false by default: apiKey.ts is memory-first, so the usual case is a key
// that disappears on reload. It also had no way to erase a key the user *had*
// saved, because forgetApiKey() existed and nothing called it. A privacy
// control that cannot revoke is not a control, so both are here now.

interface Props {
  apiKey: string;
  onChange: (value: string) => void;
  storageMode: ApiKeyStorageMode;
  onRememberChange: (remember: boolean) => void;
  onForget: () => void;
}

export default function ApiKeyBar({
  apiKey,
  onChange,
  storageMode,
  onRememberChange,
  onForget,
}: Props) {
  const hasKey = apiKey.length > 0;

  return (
    <div className="border-b border-border bg-card/60 px-4 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <label htmlFor="api-key-input" className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-muted">
          API key
        </label>
        <input
          id="api-key-input"
          value={apiKey}
          onChange={(e) => onChange(e.target.value)}
          type="password"
          placeholder="nvapi-… or sk-or-… (optional if server key is set)"
          autoComplete="off"
          className="w-full max-w-md rounded-lg border border-border bg-background px-2.5 py-1 text-sm outline-none transition-colors placeholder:text-muted/50 focus:border-accent focus:ring-1 focus:ring-accent/20"
        />
        {hasKey && (
          <button
            type="button"
            onClick={onForget}
            className="shrink-0 rounded-lg border border-border px-2 py-1 text-[11px] text-muted hover:bg-card-hover hover:text-foreground"
          >
            Forget key
          </button>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={storageMode === "device"}
            onChange={(e) => onRememberChange(e.target.checked)}
            className="accent-foreground"
          />
          Remember on this device
        </label>
        <span>{describeApiKeyStorage(storageMode)}</span>
        <span className="hidden sm:inline">NVIDIA (nvapi-) or OpenRouter (sk-or-).</span>
        <span className="hidden sm:inline">Whichever you choose, the key is sent to the Reflect server with each provider request and not stored there.</span>
      </div>
    </div>
  );
}