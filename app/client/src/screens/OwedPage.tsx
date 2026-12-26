import { PageHeader } from "../design";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();
import { useMemo, useState } from "react";
import { api } from "../api";
import { useData, useAct, useMonth } from "../data";
import { useNav } from "../nav";
import { Button, EmptyState, Section, Sheet, AmountField, parseAmountInput } from "../ui";
import { formatMoneyCcy, toCents } from "../money";
import { mainCurrencyOf } from "../adapter";
import { CURRENCY_CODES, currencyName } from "../currency";
import { whenText } from "../say";

/** Owed to you (design Part 4.5): a split share or an expected refund. The
 *  amount is out of the budget and not in net worth while it is open. When
 *  a matching deposit arrives, the app suggests crossing it off — and that
 *  deposit is not income. */
export function OwedPage() {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState("");
  const [what, setWhat] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<"person" | "refund">("person");
  const [due, setDue] = useState("");
  const [owedCurrency, setOwedCurrency] = useState<string>(() => mainCurrencyOf(data));

  const open = data.owed.filter((o) => o.status === "open");
  const done = data.owed.filter((o) => o.status !== "open");

  // A deposit that could be the repayment: money in, same amount, on or
  // after the day the owed row was created (its due date minus two weeks).
  const suggestionFor = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of open) {
      const match = data.transactions.find((t) =>
        !t.deletedAt && t.amount < 0 && Math.abs(toCents(t.amount) - toCents(o.amount)) < 1 &&
        (!o.due || t.date >= o.due.slice(0, 8) + "01") &&
        !data.owed.some((x) => x.arrivedTxnId === t.txnId),
      );
      if (match) map.set(o.owedId, match.txnId);
    }
    return map;
  }, [data, open]);

  const [error, setError] = useState("");
  const add = async () => {
    const cents = parseAmountInput(amount);
    if (!name.trim()) { setError(kind === "person" ? "Say who will pay you back." : "Say which shop the refund is from."); return; }
    if (cents == null || cents <= 0) { setError("Enter the amount."); return; }
    setError("");
    const r = await act(
      () => api.addOwed({ kind, name: name.trim(), what: what.trim(), cents, currency: owedCurrency, due, txnId: "" }),
      { undoToast: `${name.trim()} will pay back ${formatMoneyCcy(cents, owedCurrency)}.` },
    );
    if (r) { setAddOpen(false); setName(""); setWhat(""); setAmount(""); setDue(""); }
  };

  return (
    <>
      <PageHeader onBack={nav.back}>Owed to you</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        Money other people will pay back, and refunds on their way. While it is open it is not counted in your net worth, and when it arrives it is not income.
      </p>
      <Button look="main" className="mt-4" onClick={() => setAddOpen(true)}>Someone will pay you back</Button>

      <Section title="Still to come">
        {open.length === 0 && <EmptyState title="Nothing is owed to you" body="When you split a purchase and someone's share is coming back, or a refund is on its way, it will be listed here." />}
        {open.map((o) => {
          const suggestion = suggestionFor.get(o.owedId);
          const late = o.due && o.due < today;
          return (
            <div key={o.owedId} className="border-b border-[var(--rule)] py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">{o.name}</span>
                <span className="font-semibold">{formatMoneyCcy(toCents(o.amount), o.currency)}</span>
              </div>
              <p className="text-sm text-[var(--ink-2)]">
                {o.what || (o.kind === "refund" ? "A refund" : "Will pay you back")}
                {o.due ? ` · due ${whenText(o.due, today)}` : ""}
                {late ? " · late" : ""}
              </p>
              {suggestion && (
                <p className="mt-1 text-sm">A deposit of {formatMoneyCcy(toCents(o.amount), o.currency)} has arrived. It looks like this one.</p>
              )}
              <div className="mt-2 flex gap-2">
                <Button onClick={() => void act(
                  () => api.setOwedStatus({ owedId: o.owedId, status: "arrived", arrivedTxnId: suggestion ?? "" }),
                  { undoToast: "Crossed off. The deposit is not counted as income." },
                )}>
                  {suggestion ? "Yes, that's it — cross it off" : "It arrived — cross it off"}
                </Button>
                <Button look="danger" onClick={() => void act(
                  () => api.setOwedStatus({ owedId: o.owedId, status: "dropped", arrivedTxnId: "" }),
                  { undoToast: "Dropped from the list." },
                )}>
                  Drop it
                </Button>
              </div>
            </div>
          );
        })}
      </Section>

      {done.length > 0 && (
        <Section title="Finished">
          {done.map((o) => (
            <div key={o.owedId} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
              <span>
                <span className="font-semibold">{o.name}</span>
                <span className="block text-sm text-[var(--ink-2)]">{o.what} · {o.status === "arrived" ? "arrived" : "dropped"}</span>
              </span>
              <span>{formatMoneyCcy(toCents(o.amount), o.currency)}</span>
            </div>
          ))}
        </Section>
      )}

      <Sheet title="Someone will pay you back" open={addOpen} onClose={() => setAddOpen(false)}>
        <div className="flex gap-2" role="group" aria-label="Kind">
          <Button look={kind === "person" ? "main" : "plain"} onClick={() => setKind("person")}>A person</Button>
          <Button look={kind === "refund" ? "main" : "plain"} onClick={() => setKind("refund")}>A refund</Button>
        </div>
        <label className="mt-4 block">
          <span className="font-semibold">{kind === "person" ? "Who" : "Which shop"}</span>
          <input {...FIELDS.addOwed.name} aria-label="Who will pay you back" value={name} onChange={(e) => setName(e.target.value)} className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none" />
        </label>
        <label className="mt-4 block">
          <span className="font-semibold">What for</span>
          <input {...FIELDS.addOwed.what} aria-label="What it is for" value={what} onChange={(e) => setWhat(e.target.value)} className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none" />
        </label>
        <div className="mt-4">
          <AmountField id="owed-amount" label="Amount" value={amount} onChange={setAmount} currency={owedCurrency} />
        </div>
        <label className="mt-4 block">
          <span className="font-semibold">Currency</span>
          <span className="block text-sm font-normal text-[var(--ink-2)]">The currency the money will come back in. It is stored with the amount, exactly as typed.</span>
          <select
            aria-label="Currency the money will come back in"
            value={owedCurrency}
            onChange={(e) => setOwedCurrency(e.target.value)}
            className="mt-1 min-h-12 w-full rounded-lg bg-[var(--wash)] px-2"
          >
            {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
          </select>
        </label>
        <label className="mt-4 block">
          <span className="font-semibold">Due by (if you know)</span>
          <input aria-label="Due by" type="date" value={due} onChange={(e) => setDue(e.target.value)} className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none" />
        </label>
        {error && <p role="alert" className="mt-3 text-[var(--over)]">{error}</p>}
        <Button look="main" className="mt-5 w-full" onClick={() => void add()}>Add it</Button>
      </Sheet>
    </>
  );
}
