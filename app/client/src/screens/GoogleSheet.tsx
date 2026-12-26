import { PageHeader } from "../design";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useData, useSync } from "../data";
import { useNav } from "../nav";
import { Button, Section } from "../ui";

/** How long ago, in the prototype's plain words. */
export function agoText(iso: string | null | undefined, now: number): string {
  if (!iso) return "not yet";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "not yet";
  const mins = Math.max(0, Math.round((now - then) / 60_000));
  if (mins < 1) return "just now";
  if (mins === 1) return "1 minute ago";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
}

/** The Google Sheet screen (design Part 3.4): what is waiting, what failed
 *  with Retry and Discard, past batches with their times and results, when
 *  the sheet was last checked, and what is in the workbook. */
export function GoogleSheet() {
  const data = useData();
  const sync = useSync();
  const nav = useNav();
  const qc = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const now = Date.now();
  const failed = sync.items.filter((w) => w.status === "failed");
  const waiting = sync.items.filter((w) => w.status !== "failed");
  const checkedIso = data.lastCheckAt || data.savedAt;

  const fullCheck = async () => {
    setChecking(true);
    setCheckError("");
    try {
      await api.refreshData({});
      await qc.invalidateQueries({ queryKey: ["data"] });
    } catch (e) {
      setCheckError(e instanceof Error ? e.message : "The check didn't go through.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <PageHeader onBack={nav.back}>Google Sheet</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        Everything in this app lives in one Google Sheet{data.workbookTitle ? <>, “{data.workbookTitle}”</> : ""}. This page says what has reached it and what has not.
      </p>
      <p className="mt-3">
        Checked {agoText(checkedIso, now)}.{" "}
        <button type="button" className="font-semibold underline" onClick={() => void fullCheck()} disabled={checking}>
          {checking ? "Checking…" : "Check for changes"}
        </button>
      </p>
      <p className="mt-1 text-[var(--ink-2)]">Edits made in the sheet can take a few minutes to show here.</p>
      {checkError && <p role="alert" className="mt-2 text-[var(--over)]">{checkError}</p>}

      <Section title="Waiting to save">
        {waiting.length === 0 && failed.length === 0 && <p className="mt-3">Nothing is waiting. Every change has reached the sheet.</p>}
        {waiting.map((w) => (
          <div key={w.writeId} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
            <span>{w.label}</span>
            <span className="text-sm text-[var(--ink-2)]">Waiting</span>
          </div>
        ))}
        {waiting.length > 0 && (
          <Button className="mt-3" onClick={() => { void api.drainWrites({}).then(() => qc.invalidateQueries({ queryKey: ["data"] })); }}>
            Send now
          </Button>
        )}
      </Section>

      {failed.length > 0 && (
        <Section title="Didn't save">
          {failed.map((w) => (
            <div key={w.writeId} className="border-b border-[var(--rule)] py-3">
              <p>{w.label}</p>
              <p className="text-sm text-[var(--ink-2)]">{w.error}</p>
              <div className="mt-2 flex gap-2">
                <Button onClick={() => { void api.retryWrite({ writeId: w.writeId }).then(() => qc.invalidateQueries({ queryKey: ["data"] })); }}>Retry</Button>
                <Button look="danger" onClick={() => { void api.discardWrite({ writeId: w.writeId }).then(() => qc.invalidateQueries({ queryKey: ["data"] })); }}>Discard</Button>
              </div>
            </div>
          ))}
        </Section>
      )}

      <Section title="Past batches">
        {data.batches.length === 0 && <p className="mt-3 text-[var(--ink-2)]">No batches yet. When you change something, its batch will be listed here.</p>}
        {data.batches.map((b) => (
          <div key={b.batchId} className="border-b border-[var(--rule)] py-3">
            <p>{b.label || "A change"}</p>
            <p className="text-sm text-[var(--ink-2)]">
              {new Date(b.at).toLocaleString("en-US", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })} — {b.result}
              {b.tabs ? ` — ${b.tabs}` : ""}
            </p>
          </div>
        ))}
      </Section>

      <Section title="What's in it">
        <p className="mt-3 text-[var(--ink-2)]">The tabs you can see in the sheet:</p>
        <ul className="mt-2 grid gap-x-8 min-[900px]:grid-cols-2">
          {data.visibleTabs.map((t) => (
            <li key={t} className="border-b border-[var(--rule)] py-2">{t}</li>
          ))}
        </ul>
        <p className="mt-3 text-[var(--ink-2)]">
          The hidden tabs hold the working parts — categories, the review list, recurring charges, and the record of every change.
        </p>
      </Section>

      <Section title="Sync versions">
        {data.syncVersions.length === 0 && <p className="mt-3 text-[var(--ink-2)]">No versions yet. Each app and each bank sync has its own rows, and only ever changes its own.</p>}
        {data.syncVersions.map((v) => (
          <div key={`${v.writer}|${v.tab}`} className="flex min-h-11 items-center justify-between gap-3 border-b border-[var(--rule)]">
            <span>{v.tab} <span className="text-[var(--ink-2)]">— {v.writer}</span></span>
            <span className="text-sm text-[var(--ink-2)]">version {v.version}</span>
          </div>
        ))}
        <p className="mt-3 text-[var(--ink-2)]">You are saving as {data.writerId}.</p>
      </Section>
    </>
  );
}
