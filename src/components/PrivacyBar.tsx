"use client";

import { useEffect, useMemo, useState } from "react";
import type { Entry } from "@/lib/types";
import type { Correction } from "@/lib/corrections";
import { encryptJson, decryptJson, passphraseStrength, type EncryptedBlob } from "@/lib/crypto";
import { isPulseOptIn, setPulseOptIn, emitPulseGuarded } from "@/lib/pulse";
import { requestPulseOptInWithConfirm } from "@/lib/reflectJob";
import { clearOutcomeStudyEvents } from "@/lib/outcomeStudy";
import { isEncryptedBlob, MAX_IMPORT_BYTES, mergeImportedEntries, parseImport } from "@/lib/importExport";
import { buildVaultPayload, mergeVaultData, parseVaultPayload } from "@/lib/vaultPayload";
import { verifyDeletion, verifyExport, verifyEncryptedBackup, vaultOverwriteDecision } from "@/lib/privacy";
import { clearContentStores, clearStores, getAll } from "@/lib/db";
import { downloadJson } from "@/lib/download";
import { localIsoDate } from "@/lib/localDate";

const VAULT_KEY = "reflectVault";
const ENTRIES_KEY = "reflectEntries";

// downloadJson comes from lib/download (shared with the study/evidence exports)

export default function PrivacyBar({
  entries,
  setEntries,
  corrections,
  setCorrections,
  localOnly,
  setLocalOnly,
}: {
  entries: Entry[];
  setEntries: (v: Entry[] | ((c: Entry[]) => Entry[])) => void;
  corrections: Correction[];
  setCorrections: (v: Correction[] | ((c: Correction[]) => Correction[])) => void;
  localOnly: boolean;
  setLocalOnly: (value: boolean) => void;
}) {
  const [passphrase, setPassphrase] = useState("");
  // Storage-backed flags start neutral and sync after mount — reading
  // localStorage during the initial render causes hydration mismatches.
  // Deferred like SettingsView does, so state isn't set synchronously in the effect.
  const [pulseOn, setPulseOn] = useState(false);
  const [hasVault, setHasVault] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        setPulseOn(isPulseOptIn());
        setHasVault(!!window.localStorage.getItem(VAULT_KEY));
      } catch { /* blocked storage */ }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const strength = useMemo(() => passphraseStrength(passphrase), [passphrase]);

  async function saveVault(): Promise<boolean> {
    if (passphrase.length < 8) {
      alert("Enter a passphrase of at least 8 characters first.");
      return false;
    }
    // Never let "Save vault" destroy an existing vault by accident. After
    // "Encrypt & clear plaintext" the loaded data is empty by design, so
    // pressing this button again would overwrite months of reflections with an
    // empty vault — irreversibly. Refuse that outright; confirm a deliberate
    // overwrite of non-empty data.
    const decision = vaultOverwriteDecision({
      existingVault: hasVault || Boolean(window.localStorage.getItem(VAULT_KEY)),
      entryCount: entries.length,
      correctionCount: corrections.length,
    });
    if (decision.action === "refuse") {
      alert(decision.reason);
      return false;
    }
    if (decision.action === "confirm" && !window.confirm(decision.message)) return false;
    try {
      const blob = await encryptJson(passphrase, buildVaultPayload(entries, corrections));
      const serialized = JSON.stringify(blob);
      window.localStorage.setItem(VAULT_KEY, serialized);
      // Read-after-write verification: a quota/storage failure must never be
      // mistaken for a safe vault when "Encrypt & clear" is used next.
      const persisted = window.localStorage.getItem(VAULT_KEY);
      if (persisted !== serialized) throw new Error("Vault could not be verified after saving.");
      setHasVault(true);
      return true;
    } catch (e) {
      alert(`Could not save vault: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  function handleEncrypt(): void {
    void saveVault();
  }

  async function handleDecrypt() {
    const raw = window.localStorage.getItem(VAULT_KEY);
    if (!raw) return;
    if (passphrase.length < 8) {
      alert("Enter the vault passphrase first.");
      return;
    }
    try {
      const blob = JSON.parse(raw) as EncryptedBlob;
      const data = await decryptJson<unknown>(passphrase, blob);
      const parsed = parseVaultPayload(data);
      if (!parsed.ok) {
        alert(`Vault decrypted but its contents were invalid: ${parsed.error}`);
        return;
      }
      const merged = mergeVaultData(entries, corrections, parsed.entries, parsed.corrections);
      setEntries(merged.entries);
      setCorrections(merged.corrections);
      const notes = [
        parsed.legacy ? "Legacy entry-only vault restored." : null,
        merged.entriesKept > 0 ? `Kept ${merged.entriesKept} current reflection${merged.entriesKept === 1 ? "" : "s"} with matching IDs.` : null,
        merged.correctionsKept > 0 ? `Kept ${merged.correctionsKept} current correction${merged.correctionsKept === 1 ? "" : "s"} with matching keys.` : null,
        ...parsed.warnings,
      ].filter(Boolean).join(" ");
      alert(`Restored ${merged.entriesAdded} reflection${merged.entriesAdded === 1 ? "" : "s"} and ${merged.correctionsAdded} correction${merged.correctionsAdded === 1 ? "" : "s"} without overwriting current data.${notes ? ` ${notes}` : ""}`);
    } catch {
      alert("Wrong passphrase or corrupted vault.");
    }
  }

  function handleExport() {
    // Corrections travel with the plaintext export too. "Delete reflection
    // data" removes corrections, and a plaintext export that omitted them meant
    // export → delete → import silently lost the user's correction history —
    // the record of which readings they told Reflect to stop making. The
    // encrypted path always carried both; the plaintext one now matches.
    const payload = buildVaultPayload(entries, corrections);
    downloadJson(`reflect-export-${localIsoDate(new Date())}.json`, payload);
    // Trust but verify: confirm what just left the device matches what's on it,
    // corrections included — checking entries alone would report "all N
    // reflections included" for a file that silently dropped the corrections.
    const check = verifyExport(JSON.stringify(payload), entries, corrections);
    if (check.ok) {
      alert(`Export verified: all ${check.foundCount} reflection${check.foundCount === 1 ? "" : "s"} and ${corrections.length} correction${corrections.length === 1 ? "" : "s"} included.`);
    } else {
      const detail = check.error
        ?? (check.missingIds.length > 0
          ? `${check.missingIds.length} entr${check.missingIds.length === 1 ? "y" : "ies"} missing`
          : `${check.missingCorrectionKeys.length} correction${check.missingCorrectionKeys.length === 1 ? "" : "s"} missing`);
      alert(`Export incomplete — ${detail}. Please re-export before deleting anything.`);
    }
  }

  async function handleExportEncrypted() {
    if (passphrase.length < 8) { alert("Enter a passphrase first."); return; }
    try {
      const blob = await encryptJson(passphrase, buildVaultPayload(entries, corrections));
      const serialized = JSON.stringify(blob);
      downloadJson(`reflect-backup-encrypted-${localIsoDate(new Date())}.json`, blob);
      // Trust but verify, the same rule the plaintext export follows. An
      // encrypted backup that downloads corrupt is the one you will not have
      // when you need it, so the file's own bytes are round-tripped: decrypt
      // them back and confirm every entry id survived.
      const check = await verifyEncryptedBackup(serialized, passphrase, entries, corrections);
      if (check.ok) {
        alert(`Encrypted backup verified: all ${check.foundCount} reflection${check.foundCount === 1 ? "" : "s"} and ${corrections.length} correction${corrections.length === 1 ? "" : "s"} decrypt out of the saved file.`);
      } else {
        const detail = check.error
          ?? (check.missingIds.length > 0
            ? `${check.missingIds.length} entr${check.missingIds.length === 1 ? "y" : "ies"} missing from the decrypted file`
            : `${check.missingCorrectionKeys.length} correction${check.missingCorrectionKeys.length === 1 ? "" : "s"} missing from the decrypted file`);
        alert(`Encrypted backup could not be verified (${detail}). Please re-export before relying on it or deleting anything.`);
      }
    } catch (error) {
      alert(`Encrypted export failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function handleImport(file: File) {
    if (file.size > MAX_IMPORT_BYTES) {
      alert(`Import failed: file is larger than ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      void (async () => {
        const text = String(reader.result ?? "");
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          alert("Import failed: not valid JSON.");
          return;
        }

        if (isEncryptedBlob(raw)) {
          if (passphrase.length < 8) {
            alert("This is an encrypted Reflect backup. Enter its passphrase above, then import it again.");
            return;
          }
          try {
            const decrypted = await decryptJson<unknown>(passphrase, raw as EncryptedBlob);
            const parsedVault = parseVaultPayload(decrypted);
            if (!parsedVault.ok) {
              alert(`Encrypted backup was decrypted but invalid: ${parsedVault.error}`);
              return;
            }
            const merged = mergeVaultData(entries, corrections, parsedVault.entries, parsedVault.corrections);
            setEntries(merged.entries);
            setCorrections(merged.corrections);
            const notes = [
              parsedVault.legacy ? "Legacy entry-only backup restored." : null,
              merged.entriesKept ? `Kept ${merged.entriesKept} current reflection${merged.entriesKept === 1 ? "" : "s"}.` : null,
              merged.correctionsKept ? `Kept ${merged.correctionsKept} current correction${merged.correctionsKept === 1 ? "" : "s"}.` : null,
              ...parsedVault.warnings,
            ].filter(Boolean).join(" ");
            alert(`Imported encrypted backup: ${merged.entriesAdded} reflection${merged.entriesAdded === 1 ? "" : "s"} and ${merged.correctionsAdded} correction${merged.correctionsAdded === 1 ? "" : "s"} added.${notes ? ` ${notes}` : ""}`);
          } catch {
            alert("Encrypted backup could not be opened — check the passphrase and file.");
          }
          return;
        }

        // A plaintext export is now a vault payload (entries + corrections), so
        // route it through the same parser the encrypted path uses. A bare
        // Entry[] array — what older versions wrote — still imports through
        // parseImport, so those files stay restorable.
        if (!Array.isArray(raw)) {
          const parsedVault = parseVaultPayload(raw);
          if (parsedVault.ok) {
            const merged = mergeVaultData(entries, corrections, parsedVault.entries, parsedVault.corrections);
            setEntries(merged.entries);
            setCorrections(merged.corrections);
            const notes = [
              merged.entriesKept ? `Kept ${merged.entriesKept} current reflection${merged.entriesKept === 1 ? "" : "s"}.` : null,
              merged.correctionsKept ? `Kept ${merged.correctionsKept} current correction${merged.correctionsKept === 1 ? "" : "s"}.` : null,
              ...parsedVault.warnings,
            ].filter(Boolean).join(" ");
            alert(`Imported ${merged.entriesAdded} reflection${merged.entriesAdded === 1 ? "" : "s"} and ${merged.correctionsAdded} correction${merged.correctionsAdded === 1 ? "" : "s"}.${notes ? ` ${notes}` : ""}`);
            return;
          }
        }

        const result = parseImport(text);
        if (!result.ok) {
          alert(`Import failed: ${result.error}`);
          return;
        }
        const merged = mergeImportedEntries(entries, result.entries);
        setEntries(merged.entries);
        const warning = result.warnings.length > 0 ? ` ${result.warnings.join(" ")}` : "";
        const duplicateNote = merged.keptExisting > 0 ? ` Kept ${merged.keptExisting} current entr${merged.keptExisting === 1 ? "y" : "ies"} instead of overwriting matching IDs.` : "";
        alert(`Imported ${merged.added} new reflection${merged.added === 1 ? "" : "s"}.${duplicateNote}${warning}`);
      })();
    };
    reader.onerror = () => alert("Import failed: the file could not be read.");
    reader.readAsText(file);
  }

  async function handleDeleteAll() {
    if (!confirm("Delete all reflection data from this browser? This removes reflections, correction history, review records, study events and the saved vault. Connection/settings choices stay in place.")) return;

    const entrySnapshot = entries;
    const correctionSnapshot = corrections;
    setEntries([]);
    setCorrections([]);

    const legacyDataKeys = [
      ENTRIES_KEY,
      "reflectCorrections",
      VAULT_KEY,
      "reflectHumanReviewCorpus",
      "reflectOutcomeStudyEvents",
    ];

    try {
      await clearContentStores();
      // Any fire-and-forget study write that started before deletion is queued
      // ahead of this clear, so it cannot repopulate the store afterwards.
      await clearOutcomeStudyEvents();
      const [remainingEntries, remainingCorrections, remainingReviews, remainingStudy] = await Promise.all([
        getAll<Entry>("entries"),
        getAll<Correction>("corrections"),
        getAll<unknown>("reviewRecords"),
        getAll<unknown>("studyEvents"),
      ]);
      const remainingCount =
        remainingEntries.length +
        remainingCorrections.length +
        remainingReviews.length +
        remainingStudy.length;
      if (remainingCount > 0) {
        throw new Error(`${remainingCount} IndexedDB record${remainingCount === 1 ? "" : "s"} remained after deletion.`);
      }

      for (const key of legacyDataKeys) {
        try { window.localStorage.removeItem(key); } catch {}
      }
      // Migration flags are deliberately kept/set complete. Clearing them
      // could let a surviving legacy key repopulate the freshly-cleared DB.
      try {
        window.localStorage.setItem("reflectIdbMigrated.v1", "1");
        window.localStorage.setItem("reflectIdbMigrated.v2", "1");
      } catch {}

      const localCheck = verifyDeletion(legacyDataKeys);
      if (!localCheck.ok) {
        // IndexedDB deletion already committed atomically. Do NOT restore the
        // React snapshots here or the collection sync would resurrect them.
        alert(`Reflection data was removed from IndexedDB, but legacy browser keys could not all be cleared: ${localCheck.keysStillPresent.join(", ")}. Keep this tab open and retry after browser storage access is restored.`);
        return;
      }
      setHasVault(false);
      alert("Reflection data deleted and verified. Connection/settings choices were left unchanged.");
    } catch (error) {
      // clearContentStores is atomic, so a failure means the canonical stores
      // were not committed as cleared. Restore visible state to match.
      setEntries(entrySnapshot);
      setCorrections(correctionSnapshot);
      alert(`Deletion could not be completed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function handleEncryptAndClear() {
    const saved = await saveVault();
    if (!saved) return;
    if (!confirm("Vault saved and verified. Clear plaintext reflections from this browser now? You can restore with the same passphrase.")) return;

    const entrySnapshot = entries;
    const correctionSnapshot = corrections;
    setEntries([]);
    setCorrections([]);
    try {
      await clearStores(["entries", "corrections"]);
      const [remainingEntries, remainingCorrections] = await Promise.all([
        getAll<Entry>("entries"),
        getAll<Correction>("corrections"),
      ]);
      if (remainingEntries.length > 0 || remainingCorrections.length > 0) {
        throw new Error(`${remainingEntries.length} reflection(s) and ${remainingCorrections.length} correction(s) remained in IndexedDB.`);
      }
      try {
        window.localStorage.removeItem(ENTRIES_KEY);
        window.localStorage.removeItem("reflectCorrections");
      } catch {}
    } catch (error) {
      // Prefer an obvious failed clear over a UI that looks empty while
      // plaintext still survives underneath.
      setEntries(entrySnapshot);
      setCorrections(correctionSnapshot);
      alert(`Vault is safe, but plaintext could not be fully cleared: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Privacy · Export · Encryption</h3>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        Journal data is stored in this browser. Guided AI sends the current reflection (plus lightweight label hints and the interpretations you told it to stop making) through Reflect to the selected provider. <span className="font-medium text-foreground">Local-only mode</span> skips that API path entirely. Vault uses WebCrypto AES-GCM + PBKDF2 — all client-side — and includes both reflections and correction history.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={localOnly} onChange={(e) => setLocalOnly(e.target.checked)} />
          Local-only mode
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={pulseOn}
            onChange={(e) => {
              if (!e.target.checked) {
                // Leaving is a single action — no confirm needed to stop sharing.
                setPulseOn(false);
                setPulseOptIn(false);
                return;
              }
              // Pulse needs a second, explicit yes — checking the box is only
              // the first. No bulk connect: enabling emits one counts-only
              // snapshot of the current state, never history or verbatim text.
              const ok = requestPulseOptInWithConfirm(pulseOn, (msg) => window.confirm(msg), setPulseOptIn);
              setPulseOn(ok);
              if (ok) emitPulseGuarded(entries);
            }}
          />
          Pulse (counts only) — needs a second yes · no bulk connect
        </label>
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Vault passphrase</span>
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="at least 8 characters"
            className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-sm outline-none focus:border-accent focus:ring-1 focus:ring-accent/20"
          />
          <span className={`text-xs ${strength.score >= 2 ? "text-emerald-600" : strength.score === 1 ? "text-amber-600" : "text-muted"}`}>
            {passphrase ? strength.label : " "}
          </span>
        </label>
        <button onClick={handleEncrypt} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Save vault</button>
        {hasVault && <button onClick={handleDecrypt} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Restore vault</button>}
        <button onClick={handleEncryptAndClear} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Encrypt & clear plaintext</button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={handleExport} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-onaccent hover:bg-accent-hover">Export JSON (readable)</button>
        <button onClick={handleExportEncrypted} className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">Export encrypted backup</button>
        <label className="cursor-pointer rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-card-hover">
          Import backup
          <input type="file" accept=".json,application/json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImport(f); e.currentTarget.value = ""; }} />
        </label>
        <button onClick={() => void handleDeleteAll()} className="rounded-lg border border-danger/30 bg-dangersoft px-3 py-1.5 text-xs font-medium text-danger hover:brightness-95">Delete reflection data</button>
      </div>
      {localOnly && <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700">Local-only is on — new reflections won&apos;t call the AI. You can still use the structured trace and fill summaries manually; rerunning via API requires turning this off.</p>}
    </div>
  );
}
