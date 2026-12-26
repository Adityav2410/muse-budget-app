import { useMemo, useState } from "react";
import { Upload } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Sheet, AmountField, parseAmountInput } from "../ui";
import { OutlineButton, PrimaryButton } from "../design";
import { CurrencySelect } from "../pickers";
import { formatMoneyCcy, toCents } from "../money";
import { accountGroupOf, balanceAsOfDate, isHandKept, mainCurrencyOf, type ServerAccount } from "../adapter";
import { ACCOUNT_COUNTRIES, currencyGuessForCountry } from "../account-countries";
import { patchAddAccount, patchBulkValues, patchUpdateValue } from "../optimistic";
import { currencySymbol } from "../currency";
import { whenText } from "../say";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";

const FIELDS = actionFields<typeof Actions>();

// ---------------------------------------------------------------------------
// C133 point 1: adding by hand, in the app — an account, a thing you
// own, or money you owe. One form family, three doors. In the demo
// every save lands through its optimistic patch only (C151): the
// change stays in this tab and is gone after a reload.
// ---------------------------------------------------------------------------

export type AddMode = "account" | "thing" | "loan";

const ACCOUNT_KINDS = [
  { value: "bank", label: "Bank account", kind: "bank", acctType: "bank" },
  { value: "card", label: "Card", kind: "debt", acctType: "credit card" },
  { value: "investment", label: "Investment", kind: "investment", acctType: "investment" },
  { value: "retirement", label: "Retirement", kind: "investment", acctType: "retirement" },
  { value: "loan", label: "Loan", kind: "debt", acctType: "loan" },
  { value: "other", label: "Other", kind: "other", acctType: "other" },
] as const;

const THING_KINDS = [
  { value: "property", label: "Property", kind: "property", acctType: "property" },
  { value: "vehicle", label: "Vehicle", kind: "vehicle", acctType: "vehicle" },
  { value: "gold", label: "Gold and jewelry", kind: "gold", acctType: "gold" },
  { value: "valuables", label: "Other valuables", kind: "valuables", acctType: "valuables" },
] as const;

const inputCls = "t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary";
const labelCls = "t-label text-on-surface";

/** The next free name like the person's: "Car" with a Car there
 *  becomes "Car 2", then "Car 3" — so adding Car 1, Car 2 and Car 3
 *  takes a minute. */
export function suggestNextName(existing: string[], base: string): string {
  const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.trim().toLowerCase())) return base;
  const m = /^(.*?)(\d+)$/.exec(base.trim());
  let stem = base.trim();
  let n = 2;
  if (m) { stem = m[1]!.trim(); n = Number(m[2]) + 1; }
  while (taken.has(`${stem} ${n}`.toLowerCase())) n++;
  return `${stem} ${n}`;
}

export function AddByHandSheet({ mode, open, onClose }: { mode: AddMode; open: boolean; onClose: () => void }) {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const isThing = mode === "thing";
  const kindOptions = isThing ? THING_KINDS : ACCOUNT_KINDS;
  const [kindValue, setKindValue] = useState<string>(mode === "loan" ? "loan" : kindOptions[0]!.value);
  const [name, setName] = useState("");
  const [country, setCountry] = useState("");
  const [currency, setCurrency] = useState(mainCurrencyOf(data));
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const [amount, setAmount] = useState("");
  const [asOf, setAsOf] = useState(today);
  const [owner, setOwner] = useState("");
  const [share, setShare] = useState("100");
  const [paidAmount, setPaidAmount] = useState("");
  const [paidDate, setPaidDate] = useState("");
  const [note, setNote] = useState("");
  const [loanLinkId, setLoanLinkId] = useState("");
  const [inBudget, setInBudget] = useState(false);
  const [error, setError] = useState("");
  const [savedName, setSavedName] = useState<string | null>(null);

  const kindDef = kindOptions.find((k) => k.value === kindValue) ?? kindOptions[0]!;
  const isDebt = !isThing && kindDef.kind === "debt";
  const loans = useMemo(
    () => data.accounts.filter((a) => a.active && (a.kind === "debt" || /loan|mortgage/i.test(a.acctType))),
    [data],
  );
  const owners = useMemo(
    () => [...new Set(data.accounts.map((a) => a.owner).filter(Boolean))],
    [data],
  );
  const groupKeyOfNew = isThing
    ? kindDef.value
    : kindDef.value === "card" ? "cards" : kindDef.value === "loan" ? "loans" : kindDef.value;
  const sameKindNames = useMemo(
    () => data.accounts.filter((a) => a.active && accountGroupOf(a) === groupKeyOfNew).map((a) => a.name),
    [data, groupKeyOfNew],
  );

  const pickCountry = (c: string) => {
    setCountry(c);
    if (!currencyTouched) {
      const guess = currencyGuessForCountry(c);
      if (guess) setCurrency(guess);
    }
  };

  const resetForAnother = (saved: string) => {
    setName(suggestNextName([...sameKindNames, saved], saved.replace(/\s+\d+$/, "") || saved));
    setAmount("");
    setPaidAmount("");
    setPaidDate("");
    setNote("");
    setLoanLinkId("");
    setError("");
    setSavedName(null);
  };

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) { setError("Give it a name."); return; }
    if (sameKindNames.some((n) => n.trim().toLowerCase() === trimmed.toLowerCase())) {
      setError(`There is already a ${trimmed} of this kind. Try “${suggestNextName(sameKindNames, trimmed)}”.`);
      return;
    }
    const cents = parseAmountInput(amount);
    if (cents === null || cents < 0) { setError(isThing ? "Enter what it is worth today." : "Enter the balance."); return; }
    if (!asOf) { setError("Pick the date this is as of."); return; }
    if (asOf > today) { setError("The date can't be in the future."); return; }
    const sharePct = isThing ? Number(share) : null;
    if (isThing && (!Number.isFinite(sharePct) || sharePct! <= 0 || sharePct! > 100)) {
      setError("Your share is a percent between 1 and 100.");
      return;
    }
    const paidCents = paidAmount ? parseAmountInput(paidAmount) : null;
    if (paidAmount && paidCents === null) { setError("What you paid doesn't read as a number."); return; }
    if (paidCents != null && !paidDate) { setError("Add the date you paid it, or clear what you paid."); return; }
    setError("");
    const args = {
      name: trimmed,
      kind: kindDef.kind,
      acctType: kindDef.acctType,
      country,
      currency,
      cents,
      asOf,
      owner: owner.trim(),
      sharePct: isThing ? sharePct : null,
      loanLinkId: isThing ? loanLinkId : "",
      paidCents: paidCents ?? null,
      paidDate: paidCents != null ? paidDate : "",
      note: note.trim(),
      showInBudget: !isThing && inBudget,
      isDebt,
    };
    const r = await act(() => api.createManualAccount(args), {
      optimistic: (d) => patchAddAccount(d, args),
      undoToast: `${trimmed} added.`,
    });
    if (r) setSavedName(trimmed);
  };

  const title = mode === "thing" ? "Add something you own" : mode === "loan" ? "Add money you owe" : "Add an account by hand";

  if (!open) return null;
  return (
    <Sheet title={title} open={open} onClose={onClose}>
      {savedName ? (
        <div className="flex flex-col gap-3">
          <p className="t-body text-on-surface">{savedName} is in your accounts now.</p>
          <PrimaryButton onClick={() => resetForAnother(savedName)}>Add another</PrimaryButton>
          <OutlineButton onClick={onClose}>Done</OutlineButton>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <label className="block">
            <span className={labelCls}>{isThing ? "Kind" : "Kind"}</span>
            <select aria-label="Kind" value={kindValue} onChange={(e) => setKindValue(e.target.value)} className={inputCls}>
              {kindOptions.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Name</span>
            <input {...FIELDS.createManualAccount.name} aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} className={inputCls} placeholder={isThing && kindValue === "vehicle" ? "Car 1" : ""} />
            {name.trim() && sameKindNames.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase()) && (
              <span className="t-body-sm mt-1 block text-on-surface-muted">
                That name is taken for this kind — “{suggestNextName(sameKindNames, name.trim())}” is free.
              </span>
            )}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className={labelCls}>Where it is</span>
              <select aria-label="Where it is (country)" value={country} onChange={(e) => pickCountry(e.target.value)} className={inputCls}>
                <option value="">Not set</option>
                {ACCOUNT_COUNTRIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                {country && !ACCOUNT_COUNTRIES.some((c) => c.name === country) && <option value={country}>{country}</option>}
              </select>
            </label>
            <label className="block">
              <span className={labelCls}>Currency</span>
              <span className="mt-1 block">
                <CurrencySelect ariaLabel="Currency" value={currency} onChange={(code) => { setCurrency(code); setCurrencyTouched(true); }} className="min-h-11 w-full rounded-control border border-outline-variant bg-surface px-2" />
              </span>
            </label>
          </div>
          <div>
            <AmountField id="add-hand-amount" label={isThing ? "Value today" : isDebt ? "Amount owed" : "Balance"} value={amount} onChange={setAmount} currency={currency} />
            {!isThing && (
              <p className="t-body-sm mt-1 text-on-surface-muted">Only the balance is needed. No purchases, no statement, no account number.</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className={labelCls}>As of</span>
              <input aria-label="As of date" type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} className={inputCls} />
            </label>
            <label className="block">
              <span className={labelCls}>Whose it is</span>
              <input {...FIELDS.createManualAccount.owner} aria-label="Whose it is" value={owner} onChange={(e) => setOwner(e.target.value)} className={inputCls} list="account-owners" />
              <datalist id="account-owners">
                {owners.map((o) => <option key={o} value={o} />)}
              </datalist>
            </label>
          </div>
          {isThing && (
            <label className="block">
              <span className={labelCls}>Your share (%)</span>
              <input {...FIELDS.createManualAccount.sharePct} aria-label="Your share, percent" value={share} onChange={(e) => setShare(e.target.value)} className={inputCls} />
            </label>
          )}
          {!isThing && (
            <label className="flex min-h-11 items-center justify-between gap-3">
              <span className="t-body text-on-surface">
                Count in the budget
                <span className="t-body-sm block font-normal text-on-surface-muted">It counts in net worth either way. Left off, its purchases stay out of the budget.</span>
              </span>
              <input type="checkbox" checked={inBudget} onChange={(e) => setInBudget(e.target.checked)} className="size-6 shrink-0" aria-label="Count in the budget" />
            </label>
          )}
          {isThing && (
            <details className="rounded-card border border-outline-variant p-3">
              <summary className="t-label cursor-pointer text-on-surface">More details</summary>
              <div className="mt-3 flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <AmountField id="add-thing-paid" label="What you paid" value={paidAmount} onChange={setPaidAmount} currency={currency} />
                  </div>
                  <label className="block">
                    <span className={labelCls}>When you paid it</span>
                    <input aria-label="When you paid it" type="date" max={today} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} className={inputCls} />
                  </label>
                </div>
                <label className="block">
                  <span className={labelCls}>Note</span>
                  <input {...FIELDS.createManualAccount.note} aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
                </label>
                <label className="block">
                  <span className={labelCls}>Loan on it</span>
                  <select aria-label="Loan on it" value={loanLinkId} onChange={(e) => setLoanLinkId(e.target.value)} className={inputCls}>
                    <option value="">No loan</option>
                    {loans.map((l) => <option key={l.accountId} value={l.accountId}>{l.name}</option>)}
                  </select>
                </label>
              </div>
            </details>
          )}
          {error && <p role="alert" className="t-body text-error">{error}</p>}
          <PrimaryButton className="w-full" onClick={() => void save()}>Save</PrimaryButton>
          {!isThing && (
            <button type="button" onClick={() => { onClose(); nav.go({ page: "import" }); }} className="t-label inline-flex min-h-9 items-center gap-1.5 self-start text-primary hover:underline">
              <Upload size={16} aria-hidden /> Bring in a statement instead
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// C133 point 3: one dated value — amount, as of, optional note.
// ---------------------------------------------------------------------------

export function UpdateValueSheet({ account, open, onClose, preset }: {
  account: ServerAccount | null;
  open: boolean;
  onClose: () => void;
  /** Correcting an existing dated line: the form opens on that line's
   *  date and amount, and saving replaces that same-date line. */
  preset?: { date: string; cents: number; note: string } | null;
}) {
  const data = useData();
  const { today } = useMonth();
  const act = useAct();
  const [amount, setAmount] = useState("");
  const [asOf, setAsOf] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [openedFor, setOpenedFor] = useState<string>("");
  const openKey = account ? `${account.accountId}|${preset ? preset.date : "new"}` : "";
  if (open && account && openedFor !== openKey) {
    setOpenedFor(openKey);
    setAmount(preset ? String(Math.abs(preset.cents) / 100) : account.currentBalance != null ? String(Math.abs(account.currentBalance)) : "");
    setAsOf(preset ? preset.date : today);
    setNote(preset ? preset.note : "");
    setError("");
  }
  if (!open || !account) return null;
  const isThing = ["property", "vehicle", "gold", "valuables"].includes(account.kind) || ["property", "vehicle", "gold", "valuables"].includes(account.acctType);
  const save = async () => {
    const cents = parseAmountInput(amount);
    if (cents === null) { setError("Enter the amount as a number."); return; }
    if (!asOf) { setError("Pick the date this is as of."); return; }
    if (asOf > today) { setError("The date can't be in the future."); return; }
    setError("");
    const signed = account.kind === "debt" || /loan|mortgage|card/i.test(account.acctType) ? -Math.abs(cents) : cents;
    const r = await act(() => api.updateAccountBalance({ accountId: account.accountId, cents: signed, asOf, note: note.trim() }), {
      optimistic: (d) => patchUpdateValue(d, { accountId: account.accountId, cents: signed, date: asOf, note: note.trim() }),
      undoToast: `${account.name} updated as of ${whenText(asOf, today)}.`,
    });
    if (r) onClose();
  };
  return (
    <Sheet title={isThing ? `Update value — ${account.name}` : `Update balance — ${account.name}`} open={open} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <div>
          <AmountField id="update-value-amount" label={isThing ? "Value" : "Balance"} value={amount} onChange={setAmount} currency={account.currency || mainCurrencyOf(data)} />
        </div>
        <label className="block">
          <span className={labelCls}>As of</span>
          <input aria-label="As of date" type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} className={inputCls} />
        </label>
        <label className="block">
          <span className={labelCls}>Note (optional)</span>
          <input {...FIELDS.updateAccountBalance.note} aria-label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </label>
        {error && <p role="alert" className="t-body text-error">{error}</p>}
        <PrimaryButton className="w-full" onClick={() => void save()}>Save</PrimaryButton>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// C133 point 4: update everything at once — one list, one date, one
// save, one Undo. Empty boxes are left alone.
// ---------------------------------------------------------------------------

export function BulkValuesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const data = useData();
  const { today } = useMonth();
  const act = useAct();
  const [date, setDate] = useState(today);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const rows = useMemo(
    () => data.accounts.filter((a) => a.active && a.currentBalance != null && !a.endedOn && (isHandKept(a) || a.sentBy === "by hand")),
    [data],
  );
  if (!open) return null;
  const save = async () => {
    if (!date) { setError("Pick the date these values are as of."); return; }
    if (date > today) { setError("The date can't be in the future."); return; }
    const entries: { accountId: string; cents: number }[] = [];
    for (const a of rows) {
      const raw = (values[a.accountId] ?? "").trim();
      if (!raw) continue;
      const cents = parseAmountInput(raw);
      if (cents === null) { setError(`The value for ${a.name} doesn't read as a number.`); return; }
      const debt = a.kind === "debt" || /loan|mortgage|card/i.test(a.acctType);
      entries.push({ accountId: a.accountId, cents: debt ? -Math.abs(cents) : cents });
    }
    if (entries.length === 0) { setError("Type at least one new value — empty boxes are left alone."); return; }
    setError("");
    const r = await act(() => api.bulkUpdateBalances({ asOf: date, entries }), {
      optimistic: (d) => patchBulkValues(d, entries, date),
      undoToast: `${entries.length} value${entries.length === 1 ? "" : "s"} updated as of ${whenText(date, today)}.`,
    });
    if (r) { setValues({}); onClose(); }
  };
  return (
    <Sheet title="Update values" open={open} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <label className="block">
          <span className={labelCls}>As of</span>
          <input aria-label="As of date for all values" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </label>
        <div className="flex flex-col divide-y divide-outline-variant">
          {rows.map((a) => {
            const ccy = a.currency || mainCurrencyOf(data);
            const asOf = balanceAsOfDate(a);
            return (
              <div key={a.accountId} className="flex min-h-14 items-center justify-between gap-3 py-2">
                <span className="min-w-0">
                  <span className="t-body-strong block truncate text-on-surface">{a.name}</span>
                  <span className="t-label-sm block text-on-surface-subtle">
                    {a.currentBalance != null ? formatMoneyCcy(toCents(a.currentBalance), ccy) : ""}{asOf ? ` · ${whenText(asOf, today)}` : ""}
                  </span>
                </span>
                <span className="flex shrink-0 items-baseline gap-1">
                  <span className="t-body text-on-surface-muted">{currencySymbol(ccy)}</span>
                  <input
                    aria-label={`New value for ${a.name}`}
                    inputMode="decimal"
                    value={values[a.accountId] ?? ""}
                    onChange={(e) => setValues((v) => ({ ...v, [a.accountId]: e.target.value }))}
                    className="t-body num min-h-11 w-28 rounded-control border border-outline-variant bg-surface px-2 text-right text-on-surface outline-none focus:border-primary"
                  />
                </span>
              </div>
            );
          })}
          {rows.length === 0 && <p className="t-body py-2 text-on-surface-muted">Nothing here is kept by hand.</p>}
        </div>
        {error && <p role="alert" className="t-body text-error">{error}</p>}
        <PrimaryButton className="w-full" onClick={() => void save()}>Save all</PrimaryButton>
      </div>
    </Sheet>
  );
}
