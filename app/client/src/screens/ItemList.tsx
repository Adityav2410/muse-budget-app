// The item list inside a budget category (C33–C39), laid out from the
// Stitch screens "Budget with item lists" (desktop and phone): the
// category opens in place, its items sit under its name with a Paid
// tick when the bank shows the charge, "Everything else" carries the
// unlisted part of the total, and one quick-add line — "Type a line,
// like Hulu 12" — takes the next item. Amounts here are the item rules
// in items.ts; the category's total itself never lives in this panel.
import { useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { useData, useAct } from "../data";
import { api } from "../api";
import { AmountField, Button, Sheet, Switch, parseAmountInput } from "../ui";
import { formatMoney, formatMoneyCcy, toCents, type CategoryLine } from "../money";
import { itemsForTotals, mainCurrencyOf } from "../adapter";
import { CURRENCY_CODES, currencyName } from "../currency";
import { MONTH_NAMES } from "../annual";
import {
  everythingElseCents, itemCaption, itemExpectedCents, itemMonthlyCents, itemPayment, itemRhythm,
  itemsForMonth, itemsTotalCents, itemsYearlyTotalCents, linkedRecurring, parseItemLine, toItem,
  type Item, type ItemValues,
} from "../items";
import { monthlyNextDate, rhythmLabel, serializeRhythmFull, type Rhythm } from "../rhythm";
import { RhythmFields } from "../rhythm-ui";
import { patchItemChange } from "../optimistic";

type Scope = "month" | "onwards";

function ScopeSwitch({ scope, setScope, label }: { scope: Scope; setScope: (s: Scope) => void; label: string }) {
  const segCls = (active: boolean) =>
    `t-label-sm rounded-sm px-2.5 py-1.5 transition-colors ${active ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`;
  return (
    <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label={label}>
      <button type="button" aria-pressed={scope === "month"} onClick={() => setScope("month")} className={segCls(scope === "month")}>This month</button>
      <button type="button" aria-pressed={scope === "onwards"} onClick={() => setScope("onwards")} className={segCls(scope === "onwards")}>This + future</button>
    </div>
  );
}

export function ItemListPanel({ line, month, today, variant = "panel", cols }: {
  line: CategoryLine; month: string; today: string;
  /** "panel" is the block used on the phone card; "rows" renders the
   *  list as rows of the Budget table itself, so each item's amount
   *  sits in the Budget column (C50) instead of at the far right under
   *  Left, where it read as money left over. */
  variant?: "panel" | "rows";
  /** C127: which of the Budget table's flexible columns are currently
   *  shown (Progress drops first at narrow app widths, then Spent), so
   *  the item rows span and align with the columns that exist. */
  cols?: { progress: boolean; spent: boolean };
}) {
  const data = useData();
  const act = useAct();
  const [scope, setScope] = useState<Scope>("onwards");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ item: Item; prefillCents?: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const allItems = useMemo(() => (data.items ?? []).map(toItem), [data]);
  // Totals are reckoned in the main currency (C104): an item typed in
  // another currency keeps its stored amount — the copies here carry
  // the converted cents for the totals only. Paid matching below uses
  // the stored (native) items, against the bank's own amounts.
  const totalsItems = useMemo(() => itemsForTotals(data, month, mainCurrencyOf(data)), [data, month]);
  const items = useMemo(() => itemsForMonth(allItems, line.id, month), [allItems, line.id, month]);
  // The items' basis follows the category's total: the year for a
  // year-entered Annual category, the month for everything else —
  // including an Annual category entered by month (C75), whose total
  // lives in its months like any monthly category's.
  const isAnnual = line.kind === "annual" && line.entryBasis !== "month";
  const year = month.slice(0, 4);
  // The total the items break down: the month's amount, or — in the
  // Annual group, whose total is the yearly amount — the year's.
  const totalCents = isAnnual ? (line.yearlyCents ?? 0) : line.planned;
  const itemsCents = isAnnual
    ? itemsYearlyTotalCents(totalsItems, line.id, year)
    : itemsTotalCents(totalsItems, line.id, month);
  const elseCents = everythingElseCents(totalCents, itemsCents);
  const editable = month >= today.slice(0, 7);
  const monthTxns = useMemo(
    () => data.transactions
      .filter((t) => t.categoryId === line.id && t.date.slice(0, 7) === month && !t.deletedAt)
      .map((t) => ({ merchant: t.merchant, amount: toCents(t.amount), date: t.date })),
    [data, line.id, month],
  );

  const amountOf = (item: Item): number => {
    // The amount in the totals' currency: the converted copy of this
    // item, falling back to the item itself when there is no rate.
    const conv = totalsItems.find((i) => i.itemId === item.itemId) ?? item;
    return isAnnual
      ? itemsYearlyTotalCents([conv], line.id, year)
      : itemMonthlyCents(conv, month);
  };
  const itemCcy = (item: Item): string => item.currency || line.currency || mainCurrencyOf(data);
  const captionOf = (item: Item): string => {
    // C131/C135: a switched-on item says when it comes back — on its
    // own rhythm when it has one.
    const autoNote = item.autoCharge && item.chargeDay != null
      ? item.rhythm
        ? `Comes back ${rhythmLabel(itemRhythm(item))}`
        : item.period === "yearly"
          ? `Comes back on ${MONTH_NAMES[(item.chargeMonth ?? item.dueMonth ?? 1) - 1]} ${item.chargeDay}`
          : `Comes back on the ${item.chargeDay}${item.chargeDay === 1 ? "st" : item.chargeDay === 2 ? "nd" : item.chargeDay === 3 ? "rd" : "th"}`
      : "";
    // An item typed in another currency says so, in its own currency —
    // its row amount above is the converted figure in the totals.
    const ownCcy = itemCcy(item);
    const ownNote = ownCcy !== mainCurrencyOf(data)
      ? `${formatMoneyCcy(item.amountCents, ownCcy)} ${item.period === "yearly" ? "a year" : "a month"} in ${ownCcy}`
      : "";
    const base = isAnnual
      ? (item.period === "yearly" ? itemCaption(item) : (ownNote || `${formatMoney(item.amountCents)} a month`))
      : (item.period === "yearly" ? itemCaption(item) : ownNote);
    return [base, autoNote].filter(Boolean).join(" · ");
  };

  const add = async () => {
    const parsed = parseItemLine(text);
    if (!parsed) {
      setError("Type a name and an amount, like Hulu 12.");
      return;
    }
    setError("");
    const r = await act(
      () => api.saveItem({
        itemId: "", categoryId: line.id, name: parsed.name, cents: parsed.amountCents,
        period: parsed.period, dueMonth: parsed.dueMonth, month, scope,
        autoCharge: parsed.autoCharge ?? false, chargeDay: parsed.chargeDay ?? null, chargeMonth: parsed.chargeMonth ?? null,
      }),
      {
        undoToast: `Added ${parsed.name} to ${line.name}.`,
        optimistic: (d) => patchItemChange(d, { change: "save", itemId: "", categoryId: line.id, values: parsed, month, scope }),
        failText: `Adding ${parsed.name}`,
      },
    );
    if (r) {
      setText("");
      // The cursor stays in the line, so several items can be typed in a row.
      inputRef.current?.focus();
    }
  };

  const remove = async (item: Item) => {
    await act(
      () => api.removeItem({ itemId: item.itemId, month, scope }),
      {
        undoToast: `Removed ${item.name} from ${line.name}.`,
        optimistic: (d) => patchItemChange(d, { change: "remove", itemId: item.itemId, categoryId: line.id, month, scope }),
        failText: `Removing ${item.name}`,
      },
    );
  };

  /** One item's name block: name, its caption, the price-change note
   *  and the Paid tick — shared by the panel and the table rows. */
  const itemLabel = (item: Item) => {
    const payment = itemPayment(item, monthTxns);
    const expected = payment ? itemExpectedCents(item, month, payment.paidCents) : 0;
    const priceChanged = payment != null && payment.paidCents !== expected;
    const caption = captionOf(item);
    return { payment, expected, priceChanged, caption };
  };

  const quickAdd = editable ? (
    <div className="mt-1.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          ref={inputRef}
          aria-label={`Add an item to ${line.name}`}
          placeholder="Type a line, like Hulu 12"
          value={text}
          onChange={(e) => { setText(e.target.value); setError(""); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); void add(); }
          }}
          className="t-body min-h-11 w-full max-w-xs rounded-control border border-outline-variant bg-surface px-2.5 py-1.5 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
        />
        <ScopeSwitch scope={scope} setScope={setScope} label="How long a change lasts" />
      </div>
      <p className="t-label-sm mt-1.5 text-on-surface-subtle">
        Enter adds. A yearly item reads like “Car insurance 1200 a year, due June”.
      </p>
      {error && <p role="alert" className="t-body-sm mt-1 text-error">{error}</p>}
    </div>
  ) : (
    <p className="t-label-sm mt-1.5 text-on-surface-subtle">Past months don&apos;t change — this is the list as it stood.</p>
  );

  const editSheet = editing && (
    <ItemEditSheet
      line={line}
      item={editing.item}
      month={month}
      today={today}
      linkedName={linkedRecurring(editing.item, data.recurring)?.merchant ?? null}
      initialScope={editing.item.lastMonth === "" ? "onwards" : scope}
      prefillCents={editing.prefillCents}
      onClose={() => setEditing(null)}
    />
  );

  if (variant === "rows") {
    // Rows of the Budget table: name under the category name, amount
    // in the Budget column, the remove button over by Left. The
    // quick-add line spans the table under the items.
    const rowCls = "border-b border-outline-variant bg-surface-subtle/50";
    const nameSpan = 1 + (cols?.progress === false ? 0 : 1);
    const totalSpan = 3 + (cols?.progress === false ? 0 : 1) + (cols?.spent === false ? 0 : 1);
    const showSpentCol = cols?.spent !== false;
    return (
      <>
        {items.length === 0 && (
          <tr className={rowCls}>
            <td colSpan={totalSpan} className="py-1.5 pr-5 pl-[5.9rem]">
              <p className="t-body-sm text-on-surface-subtle">No items yet — the whole amount is unlisted.</p>
            </td>
          </tr>
        )}
        {items.map((item) => {
          const { payment, expected, priceChanged, caption } = itemLabel(item);
          return (
            <tr key={item.itemId} className={rowCls}>
              <td colSpan={nameSpan} className="py-0.5 pr-3 pl-[5.9rem] align-middle">
                <span className="flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() => setEditing({ item })}
                    aria-label={editable ? `Change ${item.name}` : item.name}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2 py-0.5 text-left"
                  >
                    <span className="min-w-0">
                      <span className="t-body block truncate text-on-surface">{item.name}</span>
                      {caption && <span className="t-label-sm num block text-on-surface-subtle">{caption}</span>}
                      {priceChanged && payment && (
                        <span className="t-label-sm block text-on-surface-muted">
                          {item.name} went from {formatMoney(expected)} to {formatMoney(payment.paidCents)}
                        </span>
                      )}
                    </span>
                    {payment && (
                      <span className="t-label-sm inline-flex shrink-0 items-center gap-1 font-bold text-primary">
                        <Check size={14} aria-hidden /> Paid
                      </span>
                    )}
                  </button>
                  {priceChanged && payment && editable && (
                    <button
                      type="button"
                      onClick={() => setEditing({ item, prefillCents: payment.paidCents })}
                      className="t-label-sm min-h-9 shrink-0 px-1 font-bold text-primary hover:underline"
                    >
                      Use {formatMoney(payment.paidCents)}
                    </button>
                  )}
                </span>
              </td>
              <td className={`t-body num px-3 py-0.5 text-right align-middle ${amountOf(item) === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                {formatMoney(amountOf(item))}
              </td>
              {showSpentCol && <td aria-hidden />}
              <td className="py-0.5 pr-5 pl-3 align-middle">
                {editable && (
                  <span className="flex justify-end">
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => void remove(item)}
                      className="flex size-9 shrink-0 items-center justify-center rounded-full text-on-surface-muted transition-colors hover:bg-surface-muted hover:text-error"
                    >
                      <X size={18} aria-hidden />
                    </button>
                  </span>
                )}
              </td>
            </tr>
          );
        })}
        {elseCents > 0 && (
          <tr className={rowCls}>
            <td colSpan={nameSpan} className="py-0.5 pr-3 pl-[5.9rem] align-middle">
              <span className="t-body text-on-surface-muted">Everything else</span>
            </td>
            <td className="t-body num px-3 py-0.5 text-right align-middle text-on-surface-muted">{formatMoney(elseCents)}</td>
            {showSpentCol && <td aria-hidden />}
            <td aria-hidden />
          </tr>
        )}
        <tr className={rowCls}>
          <td colSpan={totalSpan} className="pr-5 pb-3 pl-[5.9rem]">{quickAdd}</td>
        </tr>
        {editSheet}
      </>
    );
  }

  return (
    <div>
      {items.length === 0 && (
        <p className="t-body-sm py-1 text-on-surface-subtle">No items yet — the whole amount is unlisted.</p>
      )}
      <ul>
        {items.map((item) => {
          const payment = itemPayment(item, monthTxns);
          const expected = payment ? itemExpectedCents(item, month, payment.paidCents) : 0;
          const priceChanged = payment != null && payment.paidCents !== expected;
          const caption = captionOf(item);
          return (
            <li key={item.itemId} className="flex min-h-11 items-center gap-1 py-0.5">
              <button
                type="button"
                disabled={!editable}
                onClick={() => setEditing({ item })}
                aria-label={editable ? `Change ${item.name}` : item.name}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1 text-left"
              >
                <span className="min-w-0">
                  <span className="t-body block truncate text-on-surface">{item.name}</span>
                  {caption && <span className="t-label-sm num block text-on-surface-subtle">{caption}</span>}
                  {priceChanged && (
                    <span className="t-label-sm block text-on-surface-muted">
                      {item.name} went from {formatMoney(expected)} to {formatMoney(payment.paidCents)}
                    </span>
                  )}
                </span>
                {payment && (
                  <span className="t-label-sm inline-flex shrink-0 items-center gap-1 font-bold text-primary">
                    <Check size={14} aria-hidden /> Paid
                  </span>
                )}
              </button>
              {priceChanged && editable && (
                <button
                  type="button"
                  onClick={() => setEditing({ item, prefillCents: payment.paidCents })}
                  className="t-label-sm min-h-11 shrink-0 px-1 font-bold text-primary hover:underline"
                >
                  Use {formatMoney(payment.paidCents)}
                </button>
              )}
              <span className={`t-body num w-16 shrink-0 text-right ${amountOf(item) === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                {formatMoney(amountOf(item))}
              </span>
              {editable && (
                <button
                  type="button"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => void remove(item)}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full text-on-surface-muted transition-colors hover:bg-surface-muted hover:text-error"
                >
                  <X size={18} aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {elseCents > 0 && (
        <div className="flex min-h-11 items-center gap-1 py-0.5">
          <span className="t-body min-w-0 flex-1 text-on-surface-muted">Everything else</span>
          <span className="t-body num w-16 shrink-0 text-right text-on-surface-muted">{formatMoney(elseCents)}</span>
          {editable && <span aria-hidden className="size-11 shrink-0" />}
        </div>
      )}

      {quickAdd}
      {editSheet}
    </div>
  );
}

/** The item list as rows of the Budget table (desktop): amounts in
 *  the Budget column. Same component, rows variant. */
export function ItemListRows({ line, month, today, cols }: { line: CategoryLine; month: string; today: string; cols?: { progress: boolean; spent: boolean } }) {
  return <ItemListPanel line={line} month={month} today={today} variant="rows" cols={cols} />;
}

/** Tapping an item opens this sheet: name, amount, monthly or yearly,
 *  an optional due month for a yearly item, and the same "how long"
 *  choice the budget amounts use. Remove lives here too, as well as on
 *  the row itself. */
function ItemEditSheet({ line, item, month, today, initialScope, prefillCents, linkedName, onClose }: {
  line: CategoryLine;
  item: Item;
  month: string;
  today: string;
  initialScope: Scope;
  prefillCents?: number;
  /** C131: the tracked recurring charge this item is already linked
   *  to, when there is one — the switch then simply shows on. */
  linkedName?: string | null;
  onClose: () => void;
}) {
  const act = useAct();
  const [name, setName] = useState(item.name);
  const [amountText, setAmountText] = useState(() => String(((prefillCents ?? item.amountCents) / 100)));
  const [period, setPeriod] = useState<"monthly" | "yearly">(item.period);
  const [dueMonth, setDueMonth] = useState<string>(item.dueMonth != null ? String(item.dueMonth) : "");
  const [itemCurrency, setItemCurrency] = useState<string>(item.currency ?? "");
  const [scope, setScope] = useState<Scope>(initialScope);
  // C131: charged automatically — off by default; on when the item
  // already carries it, or when it is a tracked recurring charge.
  // C135: when it is on, the SAME "How often" choices as the
  // recurring-charge form decide the rhythm; the item's period and
  // charge day/month follow from it (yearly rhythm → yearly item).
  const [autoOn, setAutoOn] = useState<boolean>(item.autoCharge === true || linkedName != null);
  const [rhythm, setRhythm] = useState<Rhythm>(() => {
    const r = itemRhythm(item);
    if (r.anchor) return r;
    // A plain monthly item's next landing is its day, this month or
    // next — the day and the anchor are derived from the SAME value.
    const day = r.day ?? (Number(today.slice(8, 10)) || null);
    return { ...r, day, anchor: monthlyNextDate(day, today) };
  });
  const [error, setError] = useState("");
  const cents = parseAmountInput(amountText);
  const effPeriod: "monthly" | "yearly" = autoOn ? (rhythm.kind === "yearly" ? "yearly" : "monthly") : period;
  const anchorDay = rhythm.anchor ? Number(rhythm.anchor.slice(8, 10)) || null : null;
  const anchorMonth = rhythm.anchor ? Number(rhythm.anchor.slice(5, 7)) || null : null;
  const effChargeDay = rhythm.day ?? anchorDay;
  const rhythmOk = !autoOn || (
    rhythm.kind === "semimonthly" ? (rhythm.day != null && rhythm.day2 != null)
    : rhythm.kind === "monthly" ? (rhythm.day != null || rhythm.anchor !== "")
    : rhythm.anchor !== ""
  );
  // Items have no separate next-date column, so a rhythm whose anchor
  // matters (weekly, twice a month, last-day, an end date…) stores its
  // full spec; a plain monthly item stores nothing, as before.
  const serialized = autoOn ? serializeRhythmFull(rhythm) : "";
  const values: ItemValues | null = cents != null && cents > 0 && name.trim() !== "" && rhythmOk
    ? {
        name: name.trim(), amountCents: cents, period: effPeriod,
        dueMonth: effPeriod === "yearly" ? (anchorMonth ?? (dueMonth !== "" ? Number(dueMonth) : null)) : null,
        currency: itemCurrency,
        autoCharge: autoOn,
        chargeDay: autoOn ? effChargeDay : null,
        chargeMonth: autoOn && effPeriod === "yearly" ? anchorMonth : null,
        rhythm: autoOn && !(rhythm.kind === "monthly" && rhythm.day != null && !rhythm.endsOn) && rhythm.kind !== "yearly" ? serialized : "",
      }
    : null;

  const save = async () => {
    if (!values) { setError(autoOn && !rhythmOk ? "Say when the charge lands — pick its next date or its day." : "An item needs a name and an amount."); return; }
    const r = await act(
      () => api.saveItem({
        itemId: item.itemId, categoryId: line.id, name: values.name, cents: values.amountCents,
        period: values.period, dueMonth: values.dueMonth, month, scope, currency: values.currency ?? "",
        autoCharge: values.autoCharge ?? false, chargeDay: values.chargeDay ?? null, chargeMonth: values.chargeMonth ?? null,
        rhythm: values.rhythm ?? "",
      }),
      {
        undoToast: `${values.name} is now ${formatMoney(values.amountCents)} ${values.period === "yearly" ? "a year" : "a month"} in ${line.name}.`,
        optimistic: (d) => patchItemChange(d, { change: "save", itemId: item.itemId, categoryId: line.id, values, month, scope }),
        failText: `Saving ${values.name}`,
      },
    );
    if (r) onClose();
  };

  const remove = async () => {
    const r = await act(
      () => api.removeItem({ itemId: item.itemId, month, scope }),
      {
        undoToast: `Removed ${item.name} from ${line.name}.`,
        optimistic: (d) => patchItemChange(d, { change: "remove", itemId: item.itemId, categoryId: line.id, month, scope }),
        failText: `Removing ${item.name}`,
      },
    );
    if (r) onClose();
  };

  const periodCls = (active: boolean) =>
    `min-h-11 rounded-lg border px-3 text-left ${active ? "border-[var(--acc)] bg-[var(--mark)] font-semibold" : "border-[var(--rule)]"}`;

  return (
    <Sheet title={`Change ${item.name}`} open onClose={onClose}>
      <label className="block">
        <span className="t-label text-on-surface">Name</span>
        <input
          aria-label="Item name"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(""); }}
          className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-3 text-on-surface outline-none focus:border-primary"
        />
      </label>
      <div className="mt-4">
        <AmountField
          id={`item-amount-${item.itemId}`}
          label={period === "yearly" ? "Amount per year" : "Amount per month"}
          value={amountText}
          onChange={(v) => { setAmountText(v); setError(""); }}
          autoFocus
          onEnter={() => void save()}
          currency={itemCurrency || line.currency || undefined}
        />
      </div>
      <label className="mt-4 block">
        <span className="t-label text-on-surface">Amount is in</span>
        <select
          aria-label="Currency the item's amount is in"
          value={itemCurrency}
          onChange={(e) => { setItemCurrency(e.target.value); setError(""); }}
          className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-2 text-on-surface"
        >
          <option value="">The category&apos;s currency{line.currency ? ` (${line.currency})` : ""}</option>
          {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
        </select>
        <span className="t-body-sm mt-1 block text-on-surface-muted">
          The amount is stored exactly as typed, in that currency; the category&apos;s totals convert it at each month&apos;s rate.
        </span>
      </label>
      {!autoOn && (
      <fieldset className="mt-5">
        <legend className="t-label text-on-surface">How often</legend>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button type="button" aria-pressed={period === "monthly"} onClick={() => setPeriod("monthly")} className={periodCls(period === "monthly")}>Monthly</button>
          <button type="button" aria-pressed={period === "yearly"} onClick={() => setPeriod("yearly")} className={periodCls(period === "yearly")}>Yearly</button>
        </div>
      </fieldset>
      )}
      {!autoOn && period === "yearly" && (
        <label className="mt-4 block">
          <span className="t-label text-on-surface">Due month (if there is one)</span>
          <select
            aria-label="Due month"
            value={dueMonth}
            onChange={(e) => setDueMonth(e.target.value)}
            className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-2 text-on-surface"
          >
            <option value="">No due month</option>
            {MONTH_NAMES.map((n, i) => (
              <option key={n} value={i + 1}>{n}</option>
            ))}
          </select>
          <span className="t-body-sm mt-1 block text-on-surface-muted">
            With a due month, the forecast takes the whole bill in that month, and the payment comes from the money set aside.
          </span>
        </label>
      )}
      <div className="mt-5 flex items-start justify-between gap-4">
        <div>
          <p className="t-label text-on-surface">Charged automatically</p>
          <p className="t-body-sm mt-0.5 text-on-surface-muted">It comes back by itself, like a membership</p>
          {linkedName != null && (
            <p className="t-body-sm mt-0.5 text-on-surface-muted">Already a recurring charge — {linkedName} on the Recurring page.</p>
          )}
        </div>
        <Switch checked={autoOn} onChange={(v) => { if (linkedName == null) { setAutoOn(v); setError(""); } }} label="Charged automatically" />
      </div>
      {autoOn && (
        <div className="mt-4">
          <RhythmFields rhythm={rhythm} onChange={(r) => { setRhythm(r); setError(""); }} cents={cents ?? 0} />
          <p className="t-body-sm mt-2 text-on-surface-muted">
            {rhythm.kind === "yearly"
              ? "It stands in “Once a year” on the Recurring page, and the forecast takes the whole amount that month."
              : "It joins the Recurring page and the forecast on its dates, and its money is held back from everyday spending until it is paid."}
          </p>
        </div>
      )}
      <div className="mt-5">
        <p className="t-label mb-2 text-on-surface">How long the change lasts</p>
        <ScopeSwitch scope={scope} setScope={setScope} label="How long the change lasts" />
      </div>
      {error && <p role="alert" className="t-body-sm mt-2 text-error">{error}</p>}
      <div className="mt-5 flex gap-3">
        <Button look="main" className="flex-1" onClick={() => void save()}>Save</Button>
        <Button onClick={onClose}>Not now</Button>
      </div>
      <div className="mt-3">
        <Button look="danger" onClick={() => void remove()}>Remove {item.name}</Button>
      </div>
    </Sheet>
  );
}
