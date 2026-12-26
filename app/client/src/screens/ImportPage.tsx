// Bring in a statement: choose or drop files, see what was read, check it
// against the balances printed on it, then bring it in. The file is read on
// this device; only its rows, dates and balances ever leave the page.
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { PageHeader } from "../design";
import { useAct, useData } from "../data";
import { useNav } from "../nav";
import { AmountField, Button, Section, parseAmountInput, useToast } from "../ui";
import { FileDrop } from "../file-drop";
import { formatMoneyCcy } from "../money";
import { shortDate } from "../say";
import { api } from "../api";
import type { ServerAccount } from "../adapter";
import { checkBalance, matchBooked, readStatementFile, type ReadStatement, type StatementRow } from "../statement";

const ACCEPT = ".csv,.txt,.tsv,.xlsx,.xls,.ofx,.qfx,.pdf,text/csv,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const isCardAccount = (a: ServerAccount): boolean => /credit/i.test(a.acctType);

/** Statements from one bank are named alike: "stmt-2026-11.pdf" and
 *  "stmt-2026-12.pdf". Last month's account is offered for this month. */
const nameKey = (name: string): string => name.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[0-9]+|jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*/g, "").replace(/[^a-z]+/g, " ").trim();

interface Pending { id: number; file: File; accountId: string }

export function ImportPage() {
  const data = useData();
  const nav = useNav();
  const qc = useQueryClient();
  const toast = useToast();
  const [files, setFiles] = useState<Pending[]>([]);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState<{ importId: string; edited: number } | null>(null);
  const pastImports = useMemo(() => data.imports.filter((i) => i.status === "committed").slice(0, 5), [data]);

  const add = (list: File[]): void => {
    setError("");
    setFiles((now) => [...now, ...list.map((file, i) => {
      const key = nameKey(file.name);
      const before = key.length > 2 ? data.imports.find((x) => x.status === "committed" && nameKey(x.fileName) === key) : undefined;
      const known = data.accounts.find((a) => a.active && a.accountId === before?.accountId);
      return { id: Date.now() + i, file, accountId: known?.accountId ?? "" };
    })]);
  };

  const undoImport = async (importId: string, force = false): Promise<boolean> => {
    try {
      const r = await api.undoImport({ importId, force });
      if (r.blocked) { setBlocked({ importId, edited: r.editedTxnIds.length }); return false; }
      setBlocked(null);
      void qc.invalidateQueries({ queryKey: ["data"] });
      toast(`Import undone. ${r.count} ${r.count === 1 ? "purchase" : "purchases"} taken back out.`);
      return true;
    } catch (e) {
      toast(e instanceof Error ? e.message : "That import couldn't be undone.");
      return false;
    }
  };

  return (
    <>
      <PageHeader onBack={nav.back}>Bring in a statement</PageHeader>
      <div className="mt-4">
        <FileDrop label="Drop your statements here, or choose files" accept={ACCEPT} multiple
          hint="PDF, Excel, CSV, OFX or QFX, up to 15 MB each. Files are read on this device and not kept."
          onFiles={add} onError={setError} />
      </div>
      {error && <p role="alert" className="t-body mt-3 text-error">{error}</p>}

      {files.map((p) => (
        <FileCard key={p.id} pending={p} onUndo={undoImport}
          onAccount={(accountId) => setFiles((now) => now.map((x) => (x.id === p.id ? { ...x, accountId } : x)))}
          onRemove={() => setFiles((now) => now.filter((x) => x.id !== p.id))} />
      ))}

      {blocked && (
        <Section title="Some of those purchases changed">
          <p className="t-body text-on-surface">
            {blocked.edited} of the purchases from that import {blocked.edited === 1 ? "has" : "have"} been edited since. Undoing takes {blocked.edited === 1 ? "it" : "them"} out too.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button look="danger" onClick={() => void undoImport(blocked.importId, true)}>Undo anyway</Button>
            <Button onClick={() => setBlocked(null)}>Keep the import</Button>
          </div>
        </Section>
      )}

      {pastImports.length > 0 && (
        <Section title="Earlier statements">
          <ul className="flex flex-col divide-y divide-outline-variant">
            {pastImports.map((i) => (
              <li key={i.importId} className="flex min-h-12 items-center justify-between gap-3 py-2">
                <span className="t-body min-w-0 text-on-surface">
                  <span className="block truncate">{i.fileName}</span>
                  <span className="t-body-sm block text-on-surface-muted">
                    {data.accounts.find((a) => a.accountId === i.accountId)?.name ?? "Account"} · {i.rowCount} rows · {shortDate(i.createdAt.slice(0, 10))}
                  </span>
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

interface Row extends StatementRow { bookedId: string; take: boolean }

function FileCard({ pending, onAccount, onRemove, onUndo }: {
  pending: Pending; onAccount: (id: string) => void; onRemove: () => void;
  onUndo: (importId: string) => Promise<boolean>;
}) {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const { file, accountId } = pending;
  const account = data.accounts.find((a) => a.accountId === accountId);
  const [read, setRead] = useState<ReadStatement | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState("");
  const [openingText, setOpeningText] = useState("");
  const [closingText, setClosingText] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [editBalances, setEditBalances] = useState(false);
  const [done, setDone] = useState<{ importId: string; committed: number; needsReview: number } | { balance: true } | null>(null);

  const isCard = account ? isCardAccount(account) : false;
  const country = account?.country || data.settings.country || "";
  const dayFirst = country !== "" && !/^(us|usa|united states)$/i.test(country);
  const currency = account?.currency ?? "";
  const show = (cents: number): string => `${cents < 0 ? "\u2212" : ""}${formatMoneyCcy(Math.abs(cents), currency, { cents: true })}`;

  useEffect(() => {
    if (!account) return;
    let stop = false;
    setBusy(true);
    setError("");
    setDone(null);
    void (async () => {
      try {
        const got = await readStatementFile(new Uint8Array(await file.arrayBuffer()), { today: data.today, isCard, dayFirst, password: tried || undefined });
        if (stop) return;
        const flip = got.signsOpen && account.flipSigns;
        const list = got.rows.map((r) => (flip ? { ...r, amountCents: -r.amountCents } : r));
        const booked = matchBooked(list, data.transactions
          .filter((t) => t.accountId === account.accountId && !t.isSplitChild && !t.deletedAt)
          .map((t) => ({ txnId: t.txnId, date: t.date, amountCents: Math.round(t.amount * 100), text: `${t.merchant}\n${t.description}` })));
        setRead(got);
        setRows(list.map((r, i) => ({ ...r, bookedId: booked[i]!, take: !booked[i] })));
        setOpeningText(got.openingCents === null ? "" : (got.openingCents / 100).toFixed(2));
        setClosingText(got.closingCents === null ? "" : (got.closingCents / 100).toFixed(2));
      } catch (e) {
        if (!stop) { setRead(null); setError(e instanceof Error ? e.message : "That file couldn't be read. Try downloading it again from the bank."); }
      } finally {
        if (!stop) setBusy(false);
      }
    })();
    return () => { stop = true; };
    // Read again only for another file, account or password: a refresh of the
    // data must not throw away what the person has ticked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, account?.accountId, tried]);

  const opening = openingText.trim() === "" ? null : parseAmountInput(openingText);
  const closing = closingText.trim() === "" ? null : parseAmountInput(closingText);
  const check = checkBalance(rows, opening, closing, isCard);
  const taking = rows.filter((r) => r.take);
  const here = rows.filter((r) => r.bookedId !== "").length;
  const unsure = rows.filter((r) => r.unsure).length;
  const out = taking.filter((r) => r.amountCents > 0).reduce((s, r) => s + r.amountCents, 0);
  const into = -taking.filter((r) => r.amountCents < 0).reduce((s, r) => s + r.amountCents, 0);
  const periodEnd = read?.periodEnd ?? "";
  const change = (i: number, patch: Partial<Row>): void => setRows((now) => now.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const flipAll = async (): Promise<void> => {
    if (!account) return;
    setRows((now) => now.map((r) => ({ ...r, amountCents: -r.amountCents })));
    if (read?.signsOpen) {
      const next = !account.flipSigns;
      await act(() => api.setFlipSigns({ accountId: account.accountId, flip: next }), {
        toast: "Turned around, and remembered for this account.",
        optimistic: (d) => ({ ...d, accounts: d.accounts.map((a) => (a.accountId === account.accountId ? { ...a, flipSigns: next } : a)) }),
      });
    }
  };

  const commit = async (): Promise<void> => {
    if (!account || !read) return;
    const r = await act(() => api.commitImport({
      accountId: account.accountId, fileName: file.name,
      periodStart: read.periodStart, periodEnd: read.periodEnd,
      openingBalanceCents: opening, closingBalanceCents: closing,
      closingDate: closing === null ? "" : read.periodEnd > data.today ? data.today : read.periodEnd,
      rows: rows.map((x) => ({ date: x.date, description: x.description, amountCents: x.amountCents, skip: !x.take })),
    }));
    if (r) setDone({ importId: r.importId, committed: r.committed, needsReview: r.needsReview });
  };
  const balanceOnly = async (): Promise<void> => {
    if (!account || closing === null) return;
    const r = await act(() => api.updateAccountBalance({
      accountId: account.accountId, cents: closing, asOf: periodEnd && periodEnd <= data.today ? periodEnd : data.today, note: "From a statement",
    }), { toast: "Balance saved. No purchases were added." });
    if (r) setDone({ balance: true });
  };

  const ordered = rows.map((r, i) => ({ r, i })).sort((a, b) => Number(b.r.unsure) - Number(a.r.unsure));
  const problem = read ? PROBLEMS[read.problem] : undefined;

  return (
    <Section title={file.name} action={
      <button type="button" onClick={onRemove} aria-label={`Close ${file.name}`} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-on-surface-muted hover:bg-surface-subtle"><X size={18} aria-hidden /></button>
    }>
      {!done && (
        <label className="flex max-w-sm flex-col gap-1">
          <span className="t-label text-on-surface">Which account is this?</span>
          <select value={accountId} onChange={(e) => onAccount(e.target.value)} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
            <option value="">Choose the account</option>
            {data.accounts.filter((a) => a.active).map((a) => <option key={a.accountId} value={a.accountId}>{a.name}{a.last4 ? ` (${a.last4})` : ""}</option>)}
          </select>
        </label>
      )}
      {busy && <p role="status" className="t-body text-on-surface-muted">Reading it…</p>}
      {error && <p role="alert" className="t-body text-error">{error}</p>}

      {account && read && !busy && !done && (read.problem === "password" || read.problem === "wrong-password") && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); setTried(password); setPassword(""); }}>
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">{read.problem === "password" ? "This PDF needs its password" : "That password didn't open it"}</span>
            <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
          </label>
          <Button look="main" type="submit" disabled={!password}>Open it</Button>
          <p className="t-body-sm w-full text-on-surface-muted">Used once on this device. It is never saved.</p>
        </form>
      )}
      {account && read && !busy && !done && problem && <p role="alert" className="t-body rounded-control bg-warning-container px-3 py-2 text-on-warning-container">{problem}</p>}

      {account && read && !busy && !done && read.rows.length > 0 && (
        <>
          <p className="t-body text-on-surface">
            {rows.length} rows{read.periodStart ? `, ${shortDate(read.periodStart)} to ${shortDate(read.periodEnd)}` : ""}. {taking.length} to bring in{here > 0 ? `, ${here} already here` : ""}{unsure > 0 ? `, ${unsure} to look at` : ""}.
            {" "}<span className="num text-on-surface-muted">{show(out)} out, {show(into)} in.</span>
          </p>
          <div className={`flex items-start gap-2 rounded-control px-3 py-2 ${check.result === "match" ? "bg-primary-container text-on-primary-container" : "bg-warning-container text-on-warning-container"}`} role="status">
            {check.result === "match" ? <CircleCheck size={18} aria-hidden className="mt-0.5 shrink-0" /> : <CircleAlert size={18} aria-hidden className="mt-0.5 shrink-0" />}
            <p className="t-body-sm num">
              {check.result === "match" ? `The balance matches: ${show(opening!)} plus and minus every row is ${show(closing!)}, as printed.`
                : check.result === "off" ? `Off by ${show(Math.abs(check.offCents))}. The rows lead to ${show(check.computedCents!)}, but the statement says ${show(closing!)}. A row may be missing or the wrong way round.`
                : "No opening and closing balance to check against. Look through the rows before you bring them in."}
              {read.skipped > 0 ? ` ${read.skipped} ${read.skipped === 1 ? "line" : "lines"} could not be read.` : ""}
            </p>
          </div>
          {(editBalances || check.result === "off") ? (
            <div className="grid max-w-md grid-cols-2 gap-3">
              <AmountField id={`open-${pending.id}`} label={isCard ? "Owed at the start" : "Balance at the start"} value={openingText} onChange={setOpeningText} currency={currency} />
              <AmountField id={`close-${pending.id}`} label={isCard ? "Owed at the end" : "Balance at the end"} value={closingText} onChange={setClosingText} currency={currency} />
            </div>
          ) : (
            <button type="button" onClick={() => setEditBalances(true)} className="t-label self-start text-primary hover:underline">{check.result === "none" ? "Type the balances from the statement" : "Change the balances"}</button>
          )}

          <ul className="flex flex-col divide-y divide-outline-variant">
            {(showAll ? ordered : ordered.slice(0, 8)).map(({ r, i }) => (
              <li key={i} className={`flex items-center gap-3 py-2 ${r.take ? "" : "opacity-60"}`}>
                <input type="checkbox" checked={r.take} onChange={(e) => change(i, { take: e.target.checked })} aria-label={`Bring in ${r.description}`} className="h-5 w-5 shrink-0 accent-[var(--color-primary)]" />
                <span className="min-w-0 flex-1">
                  <span className="t-body block truncate text-on-surface" title={r.description}>{r.description}</span>
                  <span className="t-body-sm block text-on-surface-muted">{shortDate(r.date)}{r.bookedId ? " · already here" : ""}{r.unsure ? " · please check" : ""}</span>
                </span>
                <button type="button" onClick={() => change(i, { amountCents: -r.amountCents, unsure: false })} title="Switch between money out and money in"
                  aria-label={`${r.amountCents > 0 ? "Money out" : "Money in"}, ${show(Math.abs(r.amountCents))}. Switch it.`}
                  className="shrink-0 rounded-control px-2 py-1 text-right hover:bg-surface-subtle">
                  <span className={`num t-body block font-semibold ${r.amountCents < 0 ? "text-primary" : "text-on-surface"}`}>{r.amountCents < 0 ? "+" : ""}{show(Math.abs(r.amountCents))}</span>
                  <span className="t-body-sm block text-on-surface-muted">{r.amountCents < 0 ? "in" : "out"}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {rows.length > 8 && <button type="button" onClick={() => setShowAll(!showAll)} className="t-label text-primary hover:underline">{showAll ? "Show fewer rows" : `Show all ${rows.length} rows`}</button>}
            {check.result !== "match" && <button type="button" onClick={() => void flipAll()} className="t-label text-primary hover:underline">In and out are the wrong way round</button>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button look="main" disabled={taking.length === 0 || rows.length > 2000} onClick={() => void commit()}>
              Bring in {taking.length} {taking.length === 1 ? "row" : "rows"}{check.result === "off" ? " anyway" : ""}
            </Button>
            {closing !== null && <Button onClick={() => void balanceOnly()}>Use only the closing balance</Button>}
          </div>
          {rows.length > 2000 && <p className="t-body-sm text-error">That is more than 2,000 rows. Download the statement in shorter periods.</p>}
        </>
      )}
      {account && read && !busy && !done && read.rows.length === 0 && closing !== null && (
        <Button onClick={() => void balanceOnly()}>Use the closing balance, {show(closing)}</Button>
      )}

      {done && "balance" in done && <p className="t-body text-on-surface">The closing balance is saved for {account?.name}.</p>}
      {done && "importId" in done && (
        <>
          <p className="t-body text-on-surface">
            Brought in {done.committed} {done.committed === 1 ? "row" : "rows"}.
            {done.needsReview > 0 ? ` ${done.needsReview} still ${done.needsReview === 1 ? "needs" : "need"} a category.` : ""}
          </p>
          <div className="flex flex-wrap gap-3">
            {done.needsReview > 0 && <Button look="main" onClick={() => nav.go({ page: "review" })}>Review them</Button>}
            <Button look="danger" onClick={() => void onUndo(done.importId).then((ok) => { if (ok) setDone(null); })}>Undo this import</Button>
          </div>
        </>
      )}
    </Section>
  );
}

const PROBLEMS: Partial<Record<ReadStatement["problem"], string>> = {
  scanned: "This one is a picture, with no text to read. Attach the same file in the Muse chat and say which account it belongs to.",
  "old-excel": "This is the old Excel format. Open it and save it as .xlsx, or download the CSV or PDF from the bank.",
  "no-rows": "No purchases were found in this file. If the statement has some, attach it in the Muse chat instead.",
  "not-a-statement": "This doesn't look like a statement: no column with dates and amounts was found.",
};
