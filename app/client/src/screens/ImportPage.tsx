import { PageHeader } from "../design";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useData, useAct } from "../data";
import { useNav } from "../nav";
import { AmountField, Button, Section, TextButton, parseAmountInput, useToast } from "../ui";
import { AccountPicker } from "../pickers";
import { formatMoney } from "../money";
import { shortDate } from "../say";
import { api } from "../api";

type Preview = Awaited<ReturnType<typeof api.previewImport>>;

export function ImportPage() {
  const data = useData();
  const nav = useNav();
  const act = useAct();
  const qc = useQueryClient();
  const toast = useToast();
  const [accountId, setAccountId] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileText, setFileText] = useState("");
  const [flip, setFlip] = useState<boolean | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ importId: string; committed: number; needsReview: number } | null>(null);
  const [openingText, setOpeningText] = useState("");
  const [closingText, setClosingText] = useState("");
  const [blocked, setBlocked] = useState<{ importId: string; edited: number } | null>(null);
  const account = data.accounts.find((a) => a.accountId === (accountId || data.accounts.find((x) => x.active)?.accountId));
  const acct = account?.accountId ?? "";
  const flipSigns = flip ?? account?.flipSigns ?? false;

  const pastImports = useMemo(
    () => data.imports.filter((i) => i.status === "committed").slice(0, 5),
    [data],
  );

  const runPreview = async (text: string, name: string, flipValue: boolean) => {
    setBusy(true);
    setError("");
    try {
      const r = await api.previewImport({ accountId: acct, fileName: name, text, flipSigns: flipValue });
      setPreview(r);
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : "That file couldn't be read. Try downloading it again from the bank.");
    } finally {
      setBusy(false);
    }
  };

  const readFile = async (file: File) => {
    setDone(null);
    setBlocked(null);
    setPreview(null);
    setFileName(file.name);
    if (!acct) { setError("Pick the account this statement belongs to first."); return; }
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (isPdf) {
      setError("That statement could not be read clearly, so nothing was imported. The CSV export from your bank reads exactly — try that instead.");
      return;
    }
    const text = await file.text();
    setFileText(text);
    await runPreview(text, file.name, flipSigns);
  };

  const flipSignsNow = async () => {
    if (!account) return;
    const next = !flipSigns;
    setFlip(next);
    await act(() => api.setFlipSigns({ accountId: acct, flip: next }), {
      toast: next ? "Signs flipped for this account from now on." : "Signs back to normal for this account.",
    });
    if (fileText) await runPreview(fileText, fileName, next);
  };

  const commit = async () => {
    if (!preview) return;
    const dates = preview.rows.map((r) => r.date).sort();
    const openingCents = openingText.trim() === "" ? null : parseAmountInput(openingText);
    const closingCents = closingText.trim() === "" ? null : parseAmountInput(closingText);
    const r = await act(() => api.commitImport({
      accountId: acct,
      fileName,
      periodStart: dates[0] ?? "",
      periodEnd: dates[dates.length - 1] ?? "",
      closingBalanceCents: closingCents,
      closingDate: dates[dates.length - 1] ?? "",
      openingBalanceCents: openingCents ?? undefined,
      rows: preview.rows.map((row) => ({
        date: row.date, description: row.description, amountCents: row.amountCents, skip: row.duplicate,
      })),
    }), {});
    if (r) {
      setDone({ importId: r.importId, committed: r.committed, needsReview: r.needsReview });
      setPreview(null);
    }
  };

  const undoImport = async (importId: string, force = false) => {
    try {
      const r = await api.undoImport({ importId, force });
      if (r.blocked) {
        setBlocked({ importId, edited: r.editedTxnIds.length });
        return;
      }
      setBlocked(null);
      setDone(null);
      void qc.invalidateQueries({ queryKey: ["data"] });
      toast(`Import undone — ${r.count} ${r.count === 1 ? "purchase" : "purchases"} taken back out.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "That import couldn't be undone.");
    }
  };

  return (
    <>
      <PageHeader onBack={nav.back}>Bring in a statement</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        Four steps: pick the account, choose the file, check what was read, then bring it in. Nothing is added until the last step, and the whole thing can be undone.
      </p>

      <Section title="1 · Account">
        <AccountPicker value={acct} onPick={(id) => { setAccountId(id); setPreview(null); setFlip(null); }} />
        {account && (
          <p className="mt-2 text-sm text-[var(--ink-2)]">
            {flipSigns
              ? "This bank shows purchases as negative numbers, so we flip them when reading — money out becomes a plain amount, money in gets the minus."
              : "This bank shows money out as a plain amount already, so the signs are read as printed."}
          </p>
        )}
      </Section>

      <Section title="2 · File">
        <label className="inline-block">
          <span className="sr-only">Choose a statement file</span>
          <input
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void readFile(f);
            }}
          />
          <span className="inline-flex min-h-11 items-center rounded-lg bg-[var(--ink)] px-5 font-semibold text-[var(--page)]">Choose a CSV file</span>
        </label>
        {fileName && <p className="mt-2">{fileName}</p>}
        {busy && <p className="mt-2 text-[var(--ink-2)]">Reading it…</p>}
        {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
      </Section>

      {preview && (
        <Section title="3 · Check what was read">
          <p>
            {preview.rows.length} rows read. {preview.newCount} are new; {preview.duplicateCount} {preview.duplicateCount === 1 ? "matches" : "match"} purchases already here from the bank feed and won't be added twice.
            Rows that are identical but separate purchases are kept as separate purchases.
          </p>
          <ul className="mt-3">
            {preview.rows.slice(0, 25).map((row) => (
              <li key={row.index} className="flex min-h-11 items-center justify-between gap-3 border-b border-[var(--rule)]">
                <span className="min-w-0 truncate">
                  {row.description} <span className="text-sm text-[var(--ink-2)]">· {shortDate(row.date)}{row.duplicate ? " · already here" : ""}</span>
                </span>
                <span className="num shrink-0 font-semibold">{formatMoney(row.amountCents, { cents: true })}</span>
              </li>
            ))}
            {preview.rows.length > 25 && <li className="py-2 text-[var(--ink-2)]">…and {preview.rows.length - 25} more rows.</li>}
          </ul>
          <p className="mt-3 text-[var(--ink-2)]">
            Money out should show as a plain amount, money in with a minus. If they look backwards:
          </p>
          <TextButton onClick={() => void flipSignsNow()}>Flip the signs for this account</TextButton>

          <div className="mt-5 border-t border-[var(--rule)] pt-4">
            <p className="font-semibold">Check it against the statement</p>
            <p className="mt-1 text-sm text-[var(--ink-2)]">
              Type the balances printed on the statement and we'll do the sum. If it doesn't add up, the import is
              still recorded — marked as not tying out, so you can find it later.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-4">
              <AmountField id="imp-opening" label="Opening balance" value={openingText} onChange={setOpeningText} />
              <AmountField id="imp-closing" label="Closing balance" value={closingText} onChange={setClosingText} />
            </div>
            {(() => {
              const opening = openingText.trim() === "" ? null : parseAmountInput(openingText);
              const closing = closingText.trim() === "" ? null : parseAmountInput(closingText);
              if (opening === null || closing === null) return null;
              const total = preview.rows.filter((row) => !row.duplicate).reduce((s, row) => s + row.amountCents, 0);
              const isCredit = /credit/i.test(account?.acctType ?? "");
              const computed = isCredit ? opening + total : opening - total;
              const diff = computed - closing;
              return (
                <p className="num mt-3" role="status">
                  {diff === 0
                    ? `Adds up: the rows take the balance to ${formatMoney(computed)}, exactly what the statement says.`
                    : `Off by ${formatMoney(Math.abs(diff))}: the rows take the balance to ${formatMoney(computed)}, the statement says ${formatMoney(closing)}.`}
                </p>
              );
            })()}
          </div>
          <div className="mt-4">
            <Button look="main" onClick={() => void commit()}>4 · Bring in {preview.newCount} new rows</Button>
          </div>
        </Section>
      )}

      {done && (
        <Section title="Done">
          <p>
            Brought in {done.committed} rows.
            {done.needsReview > 0 ? ` ${done.needsReview} of them have no category yet and are waiting in Review.` : ""}
          </p>
          <div className="mt-3 flex gap-3">
            <Button onClick={() => nav.go({ page: "review" })}>Review them</Button>
            <Button look="danger" onClick={() => void undoImport(done.importId)}>Undo this import</Button>
          </div>
        </Section>
      )}

      {blocked && (
        <Section title="Some of those purchases changed">
          <p>
            {blocked.edited} of the purchases from that import have been edited since — filed, noted or split. Undoing takes them out anyway only if you say so.
          </p>
          <div className="mt-3 flex gap-3">
            <Button look="danger" onClick={() => void undoImport(blocked.importId, true)}>Undo anyway</Button>
            <Button onClick={() => setBlocked(null)}>Leave the import as is</Button>
          </div>
        </Section>
      )}

      {pastImports.length > 0 && (
        <Section title="Earlier statements">
          <ul>
            {pastImports.map((i) => (
              <li key={i.importId} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
                <span className="min-w-0 truncate">
                  {i.fileName}
                  <span className="block text-sm text-[var(--ink-2)]">{i.rowCount} rows · brought in {shortDate(i.createdAt.slice(0, 10))}</span>
                </span>
                <Button look="danger" onClick={() => void undoImport(i.importId)}>Undo</Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
