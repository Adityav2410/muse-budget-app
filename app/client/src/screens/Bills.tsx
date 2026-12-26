import { useMemo, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Info, Plus } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { EmptyState, Sheet, AmountField, parseAmountInput } from "../ui";
import { CatTile, OutlineButton, PrimaryButton } from "../design";
import { CategoryPicker } from "../pickers";
import { formatMoney } from "../money";
import { annualInfoOf, billViews, dueDateFor, incomeSources, kindOf, yearlyAutoItems, type BillView } from "../adapter";
import { paydaysBetween } from "../paychecks";
import { monthNameOf } from "../annual";
import { checkingForecast, forecast12Months, paycheckPaysWhat } from "../forecast";
import { addMonths, monthName } from "../say";
import { monthLabel, whenText } from "../say";
import {
  BILL_ASK_DISMISSED_KEY, cadenceLabel, detectRepeatingCharges, dismissedBillAsks,
} from "../groupa";
import { patchCategorize, patchDetectedBill, patchItemChange, patchMarkBillPaid, patchRecurringCharge, patchSetting } from "../optimistic";
import {
  defaultRhythm, monthlyNextDate, occurrencesInMonth, rhythmDueDay, rhythmLabel, rhythmOfRow, serializeRhythm,
  suggestedKindLabel, type Rhythm,
} from "../rhythm";
import { RhythmFields } from "../rhythm-ui";
import { billsTwoColumns, useMeasuredWidth } from "../layout";
import { ChartFrame, type Readout } from "../chart-readout";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
/** "Dec 30" — the short date the forecast answer and calendar use. */
const shortDate = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function Bills() {
  const data = useData();
  const { month, setMonth, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [editBill, setEditBill] = useState<BillView | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // C58: Paid this month and Once a year start closed; the phone
  // calendar starts closed behind its button.
  const [paidOpen, setPaidOpen] = useState(false);
  const [annualOpen, setAnnualOpen] = useState(false);
  const [calOpen, setCalOpen] = useState(false);
  const [calDay, setCalDay] = useState<string | null>(null);
  // C129: the "What counts?" explainer beside the recurring-charge ask.
  const [whatCountsOpen, setWhatCountsOpen] = useState(false);
  // C127 points 3+6: the two-column layout is decided by this grid's
  // measured width (the app's width where it lands), not the screen —
  // below billsTwoColumns the columns stack at full width, so the
  // checking-forecast card is never squeezed by the calendar column.
  const { ref: gridRef, width: gridW } = useMeasuredWidth<HTMLDivElement>();
  const twoCols = billsTwoColumns(gridW);

  const bills = useMemo(() => billViews(data, today), [data, today]);
  // Paid-once Annual categories are bills too (g): they appear here with
  // their due month, at their full yearly amount.
  const annualBills = useMemo(() => data.categories
    .filter((c) => c.active && annualInfoOf(c)?.annualType === "once")
    .map((c) => ({ cat: c, info: annualInfoOf(c)! }))
    .sort((a, b) => (a.info.dueMonth ?? 99) - (b.info.dueMonth ?? 99)), [data]);
  // C131/C132: switched-on yearly items (Car insurance, Registration)
  // stand in Once a year beside the paid-once categories.
  const yearlyItems = useMemo(() => yearlyAutoItems(data, today), [data, today]);
  const upcoming = bills.filter((b) => !b.paid);
  const paid = bills.filter((b) => b.paid);
  const paidTotal = paid.reduce((s, b) => s + b.amount, 0);
  const annualTotal = annualBills.reduce((s, a) => s + a.info.yearlyCents, 0)
    + yearlyItems.reduce((s, a) => s + a.amountCents, 0);
  // Part 5.4: the detector's finds wait here for a yes or a no — they are
  // not bills, and not in the paycheck plan, until confirmed.
  const detected = useMemo(
    () => data.recurring.filter((r) => r.status === "to_review" && !r.isIncome),
    [data],
  );
  const decideBill = async (recurringId: string, name: string, decision: "confirm" | "ignore") => {
    await act(() => api.setBillStatus({ billId: recurringId, decision }), {
      toast: decision === "confirm" ? `${name} is a recurring charge now.` : `Okay — ${name} isn't a recurring charge.`,
    });
  };
  // C84: charges the household's own history shows repeating, found on
  // the client so the ask can appear without waiting for a refresh.
  // They are only ever candidates — nothing becomes a bill without a
  // yes, here or anywhere.
  const foundCharges = useMemo(
    () => detectRepeatingCharges(data, dismissedBillAsks(data.settings)),
    [data],
  );
  const [changeCatFor, setChangeCatFor] = useState<{
    merchant: string; txnIds: string[]; settle: () => Promise<void>;
  } | null>(null);
  const dismissFound = async (merchant: string) => {
    const next = [...dismissedBillAsks(data.settings), merchant.toLowerCase()];
    const value = JSON.stringify(next);
    await act(() => api.saveSetting({ key: BILL_ASK_DISMISSED_KEY, value }), {
      toast: `Okay — ${merchant} isn't a recurring charge.`,
      optimistic: (d) => patchSetting(d, BILL_ASK_DISMISSED_KEY, value),
    });
  };
  const confirmFound = async (c: (typeof foundCharges)[number]) => {
    // C135: the found charge keeps the rhythm the finder found —
    // weekly, 2-week, 3-month, 6-month, yearly, or month-end.
    const rhythm: Rhythm = {
      kind: c.cadence === "other" ? "monthly" : c.cadence,
      everyN: 3, unit: "months",
      day: c.monthEnd ? null : (Number(c.nextDate.slice(8, 10)) || null),
      day2: null, anchor: c.nextDate, endsOn: "",
    };
    const cadence = serializeRhythm(rhythm);
    const dueDay = rhythmDueDay(rhythm);
    await act(() => api.saveBill({
      id: "", name: c.merchant, cents: c.typicalCents, dueDay, categoryId: c.categoryId, accountId: "",
      cadence, nextDate: c.nextDate,
    }), {
      toast: `${c.merchant} is a recurring charge now.`,
      optimistic: (d) => patchDetectedBill(d, {
        merchant: c.merchant, cents: c.typicalCents, dueDay: dueDay ?? 1, categoryId: c.categoryId, accountId: "", nextDate: c.nextDate,
        cadence,
      }),
    });
  };
  // C131 point 5: "Yes, inside a category" — when the charge's
  // category is not a Monthly bills category, the repeating charge
  // can live as a switched-on item inside its own category instead of
  // becoming a bill. Nothing is added without this yes: the item is
  // created (or, when a matching item already exists, switched on)
  // and the ask is settled.
  const insideCategoryOf = (categoryId: string) => {
    const cat = data.categories.find((c) => c.categoryId === categoryId);
    return cat && kindOf(cat) !== "bill" ? cat : null;
  };
  const confirmInsideCategory = async (args: {
    merchant: string; cents: number; categoryId: string; nextDate: string; settle: () => Promise<void> | void;
  }) => {
    const cat = data.categories.find((c) => c.categoryId === args.categoryId);
    if (!cat) return;
    const chargeDay = Number(args.nextDate.slice(8, 10)) || 1;
    const existing = (data.items ?? []).map((i) => ({ ...i }))
      .find((i) => i.categoryId === args.categoryId && i.name.toLowerCase() === args.merchant.toLowerCase());
    const values = {
      name: existing?.name ?? args.merchant,
      amountCents: existing ? Math.round(existing.amount * 100) : args.cents,
      period: (existing?.period ?? "monthly") as "monthly" | "yearly",
      dueMonth: existing?.dueMonth ?? null,
      currency: existing?.currency ?? "",
      autoCharge: true,
      chargeDay,
      chargeMonth: existing?.chargeMonth ?? null,
    };
    const r = await act(
      () => api.saveItem({
        itemId: existing?.itemId ?? "", categoryId: args.categoryId, name: values.name, cents: values.amountCents,
        period: values.period, dueMonth: values.dueMonth, month: today.slice(0, 7), scope: "onwards",
        currency: values.currency, autoCharge: true, chargeDay, chargeMonth: values.chargeMonth,
      }),
      {
        toast: `${args.merchant} now repeats inside ${cat.name}.`,
        optimistic: (d) => patchItemChange(d, {
          change: "save", itemId: existing?.itemId ?? "", categoryId: args.categoryId,
          values, month: today.slice(0, 7), scope: "onwards",
        }),
        failText: `Adding ${args.merchant} to ${cat.name}`,
      },
    );
    if (r) await args.settle();
  };
  const uncategorizedOf = (txnIds: string[]) =>
    data.transactions.filter((t) => txnIds.includes(t.txnId) && !t.categoryId && !t.deletedAt).map((t) => t.txnId);
  const uncategorizedOfMerchant = (merchant: string) =>
    data.transactions.filter((t) => t.merchant === merchant && !t.categoryId && !t.deletedAt).map((t) => t.txnId);
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const firstDow = new Date(y, m - 1, 1).getDay();
  const byDay = useMemo(() => {
    const map = new Map<number, BillView[]>();
    for (const b of bills) {
      // C135: a charge appears on every date its rhythm lands this
      // month — a weekly charge four or five times, not once.
      const dates = b.rhythm && b.rhythm.kind !== "monthly"
        ? occurrencesInMonth(b.rhythm, month)
        : b.due.slice(0, 7) === month ? [b.due] : [];
      for (const date of dates) {
        const d = Number(date.slice(8, 10));
        map.set(d, [...(map.get(d) ?? []), date === b.due ? b : { ...b, due: date }]);
      }
    }
    // Switched-on yearly items land on the calendar in their month too.
    for (const yi of yearlyItems) {
      if (yi.due.slice(0, 7) !== month) continue;
      const d = Number(yi.due.slice(8, 10));
      const view: BillView = {
        id: `item-year:${yi.itemId}`, name: yi.name, due: yi.due, amount: yi.amountCents,
        paid: yi.paid, categoryId: yi.categoryId, accountId: "", dueDay: null,
        cadence: "yearly", isItem: true, itemId: yi.itemId, categoryName: yi.categoryName,
      };
      map.set(d, [...(map.get(d) ?? []), view]);
    }
    return map;
  }, [bills, month, yearlyItems]);
  const shownDay = calDay && calDay.slice(0, 7) === month ? calDay : month === today.slice(0, 7) ? today : null;
  const shownDayBills = shownDay ? byDay.get(Number(shownDay.slice(8, 10))) ?? [] : [];

  const markPaid = async (b: BillView) => {
    await act(() => api.markBillPaid({ billId: b.id }), {
      undoToast: `${b.name} marked as paid.`,
      optimistic: (d) => patchMarkBillPaid(d, b.id, today),
    });
  };

  const billRow = (b: BillView, withPaidButton: boolean) => {
    const cat = data.categories.find((c) => c.categoryId === b.categoryId);
    // C131: an item bill is the item itself — its small text names its
    // category, and tapping it opens that category (the item is
    // edited in its list, not in the bill form). It has no Mark paid:
    // a matching purchase marks it paid on its own.
    // C135: every row says how often the charge comes back.
    const freq = b.rhythm ? rhythmLabel(b.rhythm) : "";
    const sub = b.isItem
      ? `${withPaidButton ? `Due ${whenText(b.due, today)} · ` : ""}${formatMoney(b.amount)}${freq ? ` · ${freq}` : ""} · in ${b.categoryName ?? cat?.name ?? ""}`
      : withPaidButton ? `Due ${whenText(b.due, today)} · ${formatMoney(b.amount)}${freq ? ` · ${freq}` : ""}` : `${formatMoney(b.amount)}${freq ? ` · ${freq}` : ""}`;
    return (
      <div key={b.id} className="flex min-h-11 items-center gap-2.5 py-1.5">
        <CatTile name={cat?.name ?? b.name} kind={cat ? kindOf(cat) : "bill"} size={30} iconSize={17} />
        {withPaidButton ? (
          <button
            type="button"
            className="min-w-0 flex-1 text-left"
            onClick={() => (b.isItem ? nav.go({ page: "category", id: b.categoryId, month }) : setEditBill(b))}
          >
            <span className="t-body-strong block truncate text-on-surface">{b.name}</span>
            <span className="t-body-sm block text-on-surface-muted">{sub}</span>
          </button>
        ) : (
          <span className="min-w-0 flex-1">
            <span className="t-body block truncate text-on-surface">{b.name}</span>
            <span className="t-body-sm block text-on-surface-muted">{sub}</span>
          </span>
        )}
        {withPaidButton && !b.isItem && <OutlineButton onClick={() => void markPaid(b)}>Mark paid</OutlineButton>}
      </div>
    );
  };

  const closedRow = (
    label: string, count: number, total: number, open: boolean, onToggle: () => void, unit: string,
  ) => (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2.5 text-left min-[900px]:px-5"
    >
      <span className="t-title flex items-center gap-1.5 text-on-surface">
        {open ? <ChevronDown size={18} aria-hidden className="text-on-surface-muted" /> : <ChevronRight size={18} aria-hidden className="text-on-surface-muted" />}
        {label}, {count} {count === 1 ? unit : `${unit}s`}
      </span>
      <span className="t-body-strong num text-on-surface">{formatMoney(total)}</span>
    </button>
  );

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={nav.back} aria-label="Back" className="flex h-9 w-9 items-center justify-center rounded-control text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
            <ChevronLeft size={20} aria-hidden />
          </button>
          <h1 className="t-headline-lg text-on-surface">Recurring</h1>
        </div>
        <PrimaryButton onClick={() => setNewOpen(true)}>
          <Plus size={18} aria-hidden /> Add a recurring charge
        </PrimaryButton>
      </header>
      <p className="t-body mt-2 text-on-surface-muted">Charges that come back on a schedule, like rent, phone or Netflix.</p>

      {bills.length === 0 && annualBills.length === 0 && (
        <div className="card mt-4 px-5">
          <EmptyState title="No recurring charges tracked." body="Add the ones that come out on their own — rent, utilities, subscriptions — and they'll show up here and in the paycheck plan." />
        </div>
      )}

      {(detected.length > 0 || foundCharges.length > 0) && (
        <section className="card mt-4 flex flex-col gap-3 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="Found in your spending">
          <h2 className="t-title text-on-surface">Found in your spending</h2>
          <p className="t-body text-on-surface-muted">
            These charges look like they come back on a schedule. Say yes and they join the plan; say no and we stop asking. Nothing becomes a recurring charge without a yes.
          </p>
          <div>
            <button
              type="button"
              aria-expanded={whatCountsOpen}
              onClick={() => setWhatCountsOpen((v) => !v)}
              className="t-label-sm min-h-7 text-primary hover:underline"
            >
              What counts?
            </button>
            {whatCountsOpen && (
              <div className="mt-1.5 flex flex-col gap-2">
                <p className="t-body-sm text-on-surface-muted">
                  Yes: it comes back on a schedule at about the same amount, even if you do nothing. Rent, internet, insurance, subscriptions, loan payments. No: things you choose to buy each time, like groceries, gas or eating out, even at the same shop.
                </p>
                <p className="t-body-sm text-on-surface-muted">
                  Saying yes adds it to the calendar, the paycheck plan and the checking forecast. It does not pay anything.
                </p>
              </div>
            )}
          </div>
          <div className="divide-y divide-outline-variant">
            {detected.map((r) => {
              const detRhythm = rhythmOfRow(r);
              const cadenceText = r.cadence.startsWith("{") ? rhythmLabel(detRhythm)
                : r.cadence === "monthly" ? cadenceLabel("monthly", 30)
                : r.cadence === "yearly" || r.cadence === "annual" ? cadenceLabel("yearly", 365)
                : r.cadence === "weekly" ? cadenceLabel("weekly", 7)
                : r.cadence === "biweekly" ? cadenceLabel("biweekly", 14)
                : r.cadence === "quarterly" ? cadenceLabel("quarterly", 91)
                : r.cadence === "semiannual" ? cadenceLabel("semiannual", 182)
                : r.cadence ? cadenceLabel("other", 0) : "regularly";
              const freq = cadenceText === "regularly" || cadenceText === "now and then" ? "on a regular schedule" : cadenceText;
              return (
                <div key={r.recurringId} className="py-3">
                  <p className="t-body-strong text-on-surface">
                    {r.merchant}, about {formatMoney(Math.round(Math.abs(r.typicalAmount) * 100))} {freq}. Is this a recurring charge?
                  </p>
                  {r.nextExpectedDate && (
                    <p className="t-body-sm num text-on-surface-muted">Next around {whenText(r.nextExpectedDate, today)}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2.5">
                    <PrimaryButton onClick={() => void decideBill(r.recurringId, r.merchant, "confirm")}>Yes, it repeats</PrimaryButton>
                    {insideCategoryOf(r.categoryId) && (
                      <OutlineButton onClick={() => void confirmInsideCategory({
                        merchant: r.merchant, cents: Math.round(Math.abs(r.typicalAmount) * 100),
                        categoryId: r.categoryId, nextDate: r.nextExpectedDate || today,
                        settle: () => decideBill(r.recurringId, r.merchant, "ignore"),
                      })}>Yes, inside a category</OutlineButton>
                    )}
                    <OutlineButton onClick={() => void decideBill(r.recurringId, r.merchant, "ignore")}>No</OutlineButton>
                    <OutlineButton onClick={() => setChangeCatFor({
                      merchant: r.merchant,
                      txnIds: uncategorizedOfMerchant(r.merchant),
                      settle: () => decideBill(r.recurringId, r.merchant, "ignore"),
                    })}>Change category</OutlineButton>
                  </div>
                </div>
              );
            })}
            {foundCharges.map((c) => {
              const freq = c.cadenceLabel === "now and then" ? "on a regular schedule" : c.cadenceLabel;
              return (
                <div key={`found-${c.merchant}`} className="py-3">
                  <p className="t-body-strong text-on-surface">
                    {c.merchant}, about {formatMoney(c.typicalCents)} {freq}. Is this a recurring charge?
                  </p>
                  <p className="t-body-sm num text-on-surface-muted">
                    {`Next around ${whenText(c.nextDate, today)}`}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2.5">
                    <PrimaryButton onClick={() => void confirmFound(c)}>Yes, it repeats</PrimaryButton>
                    {insideCategoryOf(c.categoryId) && (
                      <OutlineButton onClick={() => void confirmInsideCategory({
                        merchant: c.merchant, cents: c.typicalCents,
                        categoryId: c.categoryId, nextDate: c.nextDate,
                        settle: () => dismissFound(c.merchant),
                      })}>Yes, inside a category</OutlineButton>
                    )}
                    <OutlineButton onClick={() => void dismissFound(c.merchant)}>No</OutlineButton>
                    <OutlineButton onClick={() => setChangeCatFor({
                      merchant: c.merchant,
                      txnIds: uncategorizedOf(c.txnIds),
                      settle: () => dismissFound(c.merchant),
                    })}>Change category</OutlineButton>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* C84: "Change category" — file the charge's uncategorized
          purchases under the right category, then the ask is settled
          (as not-a-bill; it never becomes a bill from here). */}
      <Sheet title={changeCatFor ? `File ${changeCatFor.merchant} under…` : "Change category"} open={changeCatFor !== null} onClose={() => setChangeCatFor(null)}>
        {changeCatFor && (
          <>
            <p className="t-body mb-3 text-on-surface-muted">
              {changeCatFor.txnIds.length > 0
                ? `Its ${changeCatFor.txnIds.length} purchase${changeCatFor.txnIds.length === 1 ? "" : "s"} with no category get the one you pick, and we stop asking about it as a recurring charge.`
                : "Its purchases already have categories — picking one still settles the question, and we stop asking about it as a recurring charge."}
            </p>
            <CategoryPicker
              value={null}
              onPick={(cat) => {
                const target = changeCatFor;
                setChangeCatFor(null);
                void (async () => {
                  if (target.txnIds.length > 0) {
                    await act(() => api.categorize({ txnIds: target.txnIds, categoryId: cat.categoryId }), {
                      toast: `Filed under ${cat.name}.`,
                      optimistic: (d) => patchCategorize(d, target.txnIds, cat.categoryId),
                    });
                  }
                  await target.settle();
                })();
              }}
            />
          </>
        )}
      </Sheet>

      {/* C58: two columns on desktop that fit one screen — bills on the
          left, a small calendar and the checking card on the right. On
          the phone everything stacks and the calendar starts closed. */}
      <div ref={gridRef} className={`mt-4 grid items-start gap-4 min-[900px]:mt-5 ${twoCols ? "min-[900px]:grid-cols-12 min-[900px]:gap-5" : ""}`}>
        <div className={`flex min-w-0 flex-col gap-4 ${twoCols ? "min-[900px]:col-span-7" : ""}`}>
          {upcoming.length > 0 && (
            <section className="card flex flex-col gap-1 px-4 py-3 min-[900px]:px-5 min-[900px]:py-4" aria-label="Coming up">
              <h2 className="t-title text-on-surface">Coming up</h2>
              <div className="divide-y divide-outline-variant">
                {upcoming.map((b) => billRow(b, true))}
              </div>
            </section>
          )}

          {paid.length > 0 && (
            <section className="card overflow-hidden" aria-label="Paid this month">
              {closedRow("Paid this month", paid.length, paidTotal, paidOpen, () => setPaidOpen((v) => !v), "charge")}
              {paidOpen && (
                <div className="divide-y divide-outline-variant border-t border-outline-variant px-4 min-[900px]:px-5">
                  {paid.map((b) => billRow(b, false))}
                </div>
              )}
            </section>
          )}

          {(annualBills.length > 0 || yearlyItems.length > 0) && (
            <section className="card overflow-hidden" aria-label="Once a year">
              {closedRow("Once a year", annualBills.length + yearlyItems.length, annualTotal, annualOpen, () => setAnnualOpen((v) => !v), "charge")}
              {annualOpen && (
                <div className="border-t border-outline-variant px-4 min-[900px]:px-5">
                  <p className="t-body-sm pt-3 text-on-surface-muted">
                    Paid once a year, planned by the year. Money is set aside each month so the full amount is ready in the due month.
                  </p>
                  <div className="divide-y divide-outline-variant">
                    {annualBills.map(({ cat, info }) => (
                      <button
                        key={cat.categoryId}
                        type="button"
                        className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left"
                        onClick={() => nav.go({ page: "category", id: cat.categoryId, month })}
                        aria-label={`${cat.name}, ${formatMoney(info.yearlyCents)} a year, due ${monthNameOf(info.dueMonth ?? 1)}`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <CatTile name={cat.name} kind="annual" size={30} iconSize={17} />
                          <span className="min-w-0">
                            <span className="t-body-strong block truncate text-on-surface">{cat.name}</span>
                            <span className="t-body-sm block text-on-surface-muted">Due {monthNameOf(info.dueMonth ?? 1)} · paid once a year</span>
                          </span>
                        </span>
                        <span className="t-body-strong num shrink-0 text-on-surface">{formatMoney(info.yearlyCents)} <span className="font-normal text-on-surface-muted">/ yr</span></span>
                      </button>
                    ))}
                    {yearlyItems.map((yi) => (
                      <button
                        key={yi.itemId}
                        type="button"
                        className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left"
                        onClick={() => nav.go({ page: "category", id: yi.categoryId, month })}
                        aria-label={`${yi.name}, ${formatMoney(yi.amountCents)} a year, in ${yi.categoryName}, due ${shortDate(yi.due)}`}
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <CatTile name={yi.categoryName} kind="annual" size={30} iconSize={17} />
                          <span className="min-w-0">
                            <span className="t-body-strong block truncate text-on-surface">{yi.name}</span>
                            <span className="t-body-sm block text-on-surface-muted">Due {shortDate(yi.due)} · in {yi.categoryName} · charged automatically</span>
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          {yi.paid && <span className="t-label-sm font-bold text-primary">Paid ✓</span>}
                          <span className="t-body-strong num text-on-surface">{formatMoney(yi.amountCents)} <span className="font-normal text-on-surface-muted">/ yr</span></span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          <PaycheckPlan />
        </div>

        <div className={`flex min-w-0 flex-col gap-4 ${twoCols ? "min-[900px]:col-span-5" : ""}`}>
          <button
            type="button"
            aria-expanded={calOpen}
            onClick={() => setCalOpen((v) => !v)}
            className="t-label inline-flex min-h-9 items-center gap-1.5 self-start rounded-control border border-outline-variant bg-surface px-3.5 py-2 text-on-surface min-[900px]:hidden"
          >
            <CalendarDays size={18} aria-hidden className="text-on-surface-muted" />
            {calOpen ? "Hide the calendar" : "Show the calendar"}
          </button>
          <section
            className={`card flex-col gap-2 px-4 py-3 ${calOpen ? "flex" : "hidden"} min-[900px]:flex`}
            aria-label={`Recurring charges in ${monthLabel(month)}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="t-title text-on-surface">{monthLabel(month)}</h2>
              <span className="flex items-center gap-1">
                <button type="button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
                  <ChevronLeft size={16} aria-hidden />
                </button>
                <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
                  <ChevronRight size={16} aria-hidden />
                </button>
              </span>
            </div>
            {/* The small calendar (C58): about 220px tall. Hovering or
                tapping a day shows its bills underneath. */}
            <div className="grid grid-cols-7 gap-0.5 text-center" role="grid" aria-label={`Recurring charges in ${monthLabel(month)}`}>
              {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
                <span key={i} className="t-label-sm py-0.5 text-on-surface-subtle">{d}</span>
              ))}
              {Array.from({ length: firstDow }, (_, i) => <span key={`x${i}`} />)}
              {Array.from({ length: daysInMonth }, (_, i) => {
                const day = i + 1;
                const dayBills = byDay.get(day) ?? [];
                const date = `${month}-${String(day).padStart(2, "0")}`;
                const selected = shownDay === date;
                return (
                  <button
                    key={day}
                    type="button"
                    onMouseEnter={() => setCalDay(date)}
                    onClick={() => setCalDay(date)}
                    aria-pressed={selected}
                    aria-label={dayBills.length ? `${shortDate(date)}: ${dayBills.map((b) => `${b.name} ${formatMoney(b.amount)}${b.paid ? ", paid" : ""}`).join("; ")}` : shortDate(date)}
                    className={`t-body-sm flex h-6 flex-col items-center justify-start rounded-sm pt-0.5 ${selected ? "bg-primary-container font-bold text-on-primary-container" : date === today ? "font-bold text-primary" : "text-on-surface hover:bg-surface-subtle"}`}
                  >
                    {day}
                    {dayBills.length > 0 && (
                      <span aria-hidden className="flex gap-0.5">
                        {dayBills.slice(0, 3).map((b) => (
                          <span key={b.id} className={`size-1 rounded-full ${b.paid ? "bg-outline" : "bg-primary"}`} />
                        ))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {shownDay && (
              <div className="border-t border-outline-variant pt-2" aria-live="polite">
                {shownDayBills.length === 0 ? (
                  <p className="t-body-sm text-on-surface-muted">No recurring charges due on {shortDate(shownDay)}.</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {shownDayBills.map((b) => (
                      <p key={b.id} className="t-body-sm flex items-center justify-between gap-3 text-on-surface">
                        <span className="min-w-0 truncate">{b.name}{b.isItem && b.categoryName ? <span className="text-on-surface-muted"> · in {b.categoryName}</span> : null}{b.paid ? <span className="text-on-surface-muted"> · paid</span> : null}</span>
                        <span className="num shrink-0 font-semibold">{formatMoney(b.amount)}</span>
                      </p>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          <ForecastCard />
        </div>
      </div>

      <BillForm open={newOpen} onClose={() => setNewOpen(false)} />
      {editBill && <BillForm open onClose={() => setEditBill(null)} bill={editBill} />}
    </>
  );
}

function BillForm({ open, onClose, bill }: { open: boolean; onClose: () => void; bill?: BillView }) {
  const data = useData();
  const { today } = useMonth();
  const act = useAct();
  const existing = bill ? data.recurring.find((r) => r.recurringId === bill.id) : undefined;
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(bill ? String(bill.amount / 100) : "");
  // C135: how often comes before the day questions, and Monthly is
  // chosen at first. An existing charge reads its rhythm back from
  // what is stored; an old charge with only a day reads as monthly.
  const [rhythm, setRhythm] = useState<Rhythm>(() => {
    if (bill?.rhythm) return bill.rhythm;
    if (existing) return rhythmOfRow(existing);
    const r = defaultRhythm(today);
    return { ...r, day: Number(today.slice(8, 10)) || 1, anchor: today };
  });
  const [categoryId, setCategoryId] = useState<string | null>(bill?.categoryId || existing?.categoryId || null);
  const [catOpen, setCatOpen] = useState(false);
  const [error, setError] = useState("");
  const cents = parseAmountInput(amount) ?? 0;
  const category = categoryId ? data.categories.find((c) => c.categoryId === categoryId) : undefined;
  const catKind = category ? kindOf(category) : null;
  const suggested = suggestedKindLabel(rhythm);
  const kindMismatch = category != null && (
    (rhythm.kind === "yearly" && catKind !== "annual" && catKind !== "irregular")
    || (rhythm.kind !== "yearly" && catKind !== "bill")
  );

  const save = async () => {
    if (!name.trim()) { setError("Give the charge a name."); return; }
    if (cents <= 0) { setError("Enter what it usually costs."); return; }
    if (rhythm.kind === "semimonthly" && (rhythm.day == null || rhythm.day2 == null)) {
      setError("Pick both days for a twice-a-month charge."); return;
    }
    const needsAnchor = rhythm.kind !== "monthly" && rhythm.kind !== "semimonthly";
    if (needsAnchor && !rhythm.anchor) { setError("Pick the next date it lands."); return; }
    if (rhythm.kind === "monthly" && rhythm.day == null && !rhythm.anchor) {
      // Last-day monthly: the anchor is this month's last day.
    }
    // A monthly charge's next date follows its day, not the anchor
    // the form happened to start with.
    const anchor = rhythm.kind === "monthly"
      ? monthlyNextDate(rhythm.day, today)
      : rhythm.anchor || today;
    const finalRhythm: Rhythm = { ...rhythm, anchor };
    const r = await act(() => api.saveBill({
      id: bill?.id ?? "",
      name: name.trim(),
      cents,
      dueDay: rhythmDueDay(finalRhythm),
      categoryId: categoryId ?? "",
      accountId: bill?.accountId ?? "",
      cadence: serializeRhythm(finalRhythm),
      nextDate: anchor,
    }), {
      // C151: in the demo the charge lands in this tab's data at
      // once — Recurring, the calendar and the forecast all read
      // the same rows — and is gone after a reload.
      optimistic: (d) => patchRecurringCharge(d, {
        id: bill?.id ?? "",
        name: name.trim(),
        cents,
        dueDay: rhythmDueDay(finalRhythm),
        categoryId: categoryId ?? "",
        accountId: bill?.accountId ?? "",
        cadence: serializeRhythm(finalRhythm),
        nextDate: anchor,
      }),
      undoToast: bill ? "Recurring charge updated." : `Recurring charge added: ${name.trim()}.`,
    });
    if (r) onClose();
  };

  const inputCls = "t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary";

  return (
    <Sheet title={bill ? `Change ${bill.name}` : "Add a recurring charge"} open={open} onClose={onClose}>
      <label className="block">
        <span className="t-label text-on-surface">Name</span>
        <input {...FIELDS.saveBill.name} value={name} onChange={(e) => setName(e.target.value)} className={inputCls} />
      </label>
      <div className="mt-4">
        <AmountField id="bill-amount" label="Usual amount" value={amount} onChange={setAmount} />
      </div>
      <div className="mt-4">
        <RhythmFields
          rhythm={rhythm.kind === "monthly" ? { ...rhythm, anchor: monthlyNextDate(rhythm.day, today) } : rhythm}
          onChange={setRhythm}
          cents={cents}
        />
      </div>
      {/* Category last (point 4): one line that opens the list, never
          the whole list in the form. The suggested kind follows how
          often; the choice itself is always the person's. */}
      <div className="mt-5">
        <span className="t-label text-on-surface">Category</span>
        <button
          type="button"
          aria-expanded={catOpen}
          onClick={() => setCatOpen((v) => !v)}
          className="t-body mt-1 flex min-h-11 w-full items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface px-3 py-2 text-left text-on-surface"
        >
          <span className={category ? "" : "text-on-surface-subtle"}>{category ? category.name : "Pick a category…"}</span>
          <ChevronDown size={16} aria-hidden className="shrink-0 text-on-surface-muted" />
        </button>
        <p className="t-body-sm mt-1 text-on-surface-muted">
          {rhythm.kind === "yearly"
            ? "Yearly charges usually sit in Non-Monthly/Annual."
            : "Charges like this usually sit in Monthly bills."}
          {kindMismatch && category ? ` ${category.name} isn't in ${suggested} — it can stay where it is if you like.` : ""}
        </p>
        {catOpen && (
          <div className="mt-2">
            <CategoryPicker
              value={categoryId}
              autoFocus={false}
              onPick={(c) => { setCategoryId(c.categoryId); setCatOpen(false); }}
            />
          </div>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-error">{error}</p>}
      <PrimaryButton className="mt-5 w-full" onClick={() => void save()}>{bill ? "Save" : "Add the recurring charge"}</PrimaryButton>
    </Sheet>
  );
}

/** The paycheck plan as a table (C60): one line per payday — Payday,
 *  Pay, Bills it covers, Left after bills — and opening a line lists
 *  the bills. No paragraph. It reads paycheckPaysWhat, the same
 *  grouping the plan has always used, across this month and next. */
/** C99: when income sources are set up, the paycheck table is built
 *  from their real paydays — all of them, the third paycheck in a
 *  month included — with each bill going to the last payday on or
 *  before its due day. Without sources it keeps the older grouping. */
function sourcePaycheckGroups(data: Parameters<typeof paycheckPaysWhat>[0], month: string, today: string) {
  const sources = incomeSources(data);
  const start = `${month}-01`;
  const endMonth = month.slice(5, 7) === "12"
    ? `${Number(month.slice(0, 4)) + 1}-01`
    : `${month.slice(0, 4)}-${String(Number(month.slice(5, 7)) + 1).padStart(2, "0")}`;
  const end = `${endMonth}-31`;
  const checks = sources
    .flatMap((s) => paydaysBetween(s, start, end))
    .sort((a, b) => a.date.localeCompare(b.date));
  const bills: { name: string; amount: number; due: string; categoryName?: string }[] = [];
  for (const b of billViews(data, today)) {
    // C135: step on the charge's own rhythm, so a weekly charge is
    // covered by several paychecks, not one.
    let due = b.due;
    let guard = 0;
    while (due <= end && guard++ < 12) {
      if (due >= start) bills.push({ name: b.name, amount: b.amount, due, categoryName: b.isItem ? b.categoryName : undefined });
      if (b.rhythm) {
        const next = occurrencesInMonth(b.rhythm, due.slice(0, 7)).find((d) => d > due)
          ?? occurrencesInMonth(b.rhythm, addMonths(due.slice(0, 7), 1))[0];
        if (!next || next <= due) break;
        due = next;
      } else {
        if (!b.dueDay) break;
        const [y = 1970, m = 1] = due.split("-").map(Number);
        const nm = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
        due = dueDateFor(`${nm}-01`, b.dueDay);
      }
    }
  }
  const groups: { date: string; name: string; amount: number; bills: { name: string; amount: number; due: string; categoryName?: string }[]; billsTotal: number }[] =
    checks.map((c) => ({ date: c.date, name: c.sourceName, amount: c.takeHomeCents, bills: [], billsTotal: 0 }));
  for (const bill of bills.sort((a, b) => a.due.localeCompare(b.due))) {
    let group = groups.filter((g) => g.date <= bill.due).at(-1) ?? groups[0];
    if (!group) {
      group = { date: bill.due, name: "Before the first paycheck", amount: 0, bills: [], billsTotal: 0 };
      groups.unshift(group);
    }
    if (group.bills.some((x) => x.name === bill.name && x.due === bill.due)) continue;
    group.bills.push(bill);
    group.billsTotal += bill.amount;
  }
  return groups;
}

function PaycheckPlan() {
  const data = useData();
  const { month, today } = useMonth();
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const groups = useMemo(
    () => (incomeSources(data).length > 0 ? sourcePaycheckGroups(data, month, today) : paycheckPaysWhat(data, month, today)),
    [data, month, today],
  );
  return (
    <section className="card flex flex-col gap-2 px-4 py-3 min-[900px]:px-5 min-[900px]:py-4" aria-label="Paycheck plan">
      <h2 className="t-title text-on-surface">Paycheck plan</h2>
      {groups.length === 0 ? (
        <p className="t-body text-on-surface">No paychecks are recorded for {monthLabel(month)} yet.</p>
      ) : (
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-outline-variant">
              <th scope="col" className="t-label-sm py-1.5 pr-2 text-on-surface-muted">Payday</th>
              <th scope="col" className="t-label-sm num py-1.5 px-2 text-right text-on-surface-muted">Pay</th>
              <th scope="col" className="t-label-sm py-1.5 px-2 text-on-surface-muted">Recurring charges it covers</th>
              <th scope="col" className="t-label-sm num py-1.5 pl-2 text-right text-on-surface-muted">Left after recurring charges</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant">
            {groups.map((g, gi) => {
              const open = openIdx === gi;
              const left = g.amount - g.billsTotal;
              const names = g.bills.length === 0
                ? "none"
                : g.bills.map((b) => b.name).join(" and ");
              return [
                <tr key={`${g.date}-${g.name}`} className="align-top">
                  <td className="py-2 pr-2">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${shortDate(g.date)} paycheck, ${g.bills.length} ${g.bills.length === 1 ? "recurring charge" : "recurring charges"}${open ? ", hide the charges" : ", show the charges"}`}
                      onClick={() => setOpenIdx(open ? null : gi)}
                      className="t-body-strong inline-flex items-center gap-1 whitespace-nowrap text-on-surface"
                    >
                      {open ? <ChevronDown size={15} aria-hidden className="text-on-surface-muted" /> : <ChevronRight size={15} aria-hidden className="text-on-surface-muted" />}
                      {shortDate(g.date)}
                    </button>
                    {g.name && <span className="t-body-sm block pl-5 text-on-surface-subtle">{cap(g.name)}</span>}
                  </td>
                  <td className="t-body num px-2 py-2 text-right text-on-surface">{g.amount > 0 ? formatMoney(g.amount) : "—"}</td>
                  <td className="t-body-sm px-2 py-2 text-on-surface">
                    {names}
                    {g.bills.length > 0 && <span className="num text-on-surface-muted"> · {formatMoney(g.billsTotal)}</span>}
                  </td>
                  <td className={`t-body num py-2 pl-2 text-right font-semibold ${g.amount > 0 && left < 0 ? "text-error" : "text-on-surface"}`}>
                    {g.amount > 0 ? formatMoney(left) : "—"}
                  </td>
                </tr>,
                ...(open ? [
                  <tr key={`${g.date}-bills`}>
                    <td colSpan={4} className="pb-2 pl-5">
                      {g.bills.length === 0 ? (
                        <p className="t-body-sm text-on-surface-muted">No recurring charges fall to this paycheck.</p>
                      ) : (
                        <div className="flex flex-col">
                          {g.bills.map((b, i) => (
                            <div key={i} className="flex min-h-7 items-center justify-between gap-3">
                              <span className="t-body-sm text-on-surface">{b.name} <span className="text-on-surface-subtle">due {whenText(b.due, today)}{b.categoryName ? ` · in ${b.categoryName}` : ""}</span></span>
                              <span className="t-body-sm num text-on-surface">{formatMoney(b.amount)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>,
                ] : []),
              ];
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** "Will Checking cover it?" as a small card (C59): one plain answer,
 *  the lowest balance and its date, and a thin line chart. A switch
 *  changes This month to 12 months — the same forecast run longer —
 *  so there is no separate 12-month list. The long explanation sits
 *  behind the info icon, and "What if we spend…" stays a small link
 *  that opens its controls. Both ranges read the ONE shared forecast
 *  (checkingForecast / forecast12Months in forecast.ts). */
function ForecastCard() {
  const data = useData();
  const { month, today } = useMonth();
  const [range, setRange] = useState<"month" | "12">("month");
  const [infoOpen, setInfoOpen] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  const [whatIfAmount, setWhatIfAmount] = useState("");
  const [whatIfMonth, setWhatIfMonth] = useState(month);
  const forecast = useMemo(() => checkingForecast(data, today), [data, today]);
  const whatIfCents = parseAmountInput(whatIfAmount) ?? 0;
  const months12 = useMemo(
    () => forecast12Months(data, today, whatIfCents > 0 ? { month: whatIfMonth, cents: whatIfCents } : undefined),
    [data, today, whatIfCents, whatIfMonth],
  );
  if (!forecast) return null;

  const isYear = range === "12" && months12.length > 0;
  // The 12-month line runs through each month's own lowest point —
  // the dip the answer names is the dip drawn — and ends at the last
  // month's closing balance.
  const points: { date: string; balance: number }[] = isYear
    ? [
        { date: today, balance: forecast.startBalance },
        ...months12.map((mf) => ({ date: mf.lowestDate, balance: mf.lowest })),
        { date: `${months12[months12.length - 1]!.month}-${String(new Date(Number(months12[months12.length - 1]!.month.slice(0, 4)), Number(months12[months12.length - 1]!.month.slice(5, 7)), 0).getDate()).padStart(2, "0")}`, balance: months12[months12.length - 1]!.endBalance },
      ]
    : forecast.days;
  const lowest = isYear ? Math.min(...months12.map((mf) => mf.lowest)) : forecast.lowest;
  const lowestDate = isYear
    ? months12.find((mf) => mf.lowest === lowest)?.lowestDate ?? forecast.lowestDate
    : forecast.lowestDate;
  const answer = lowest >= 0
    ? isYear ? "Enough to cover the next 12 months" : "Enough to cover the month"
    : `Short by ${formatMoney(-lowest)} on ${shortDate(lowestDate)}`;

  const W = 300, H = 56, PAD = 4;
  const max = Math.max(...points.map((p) => p.balance), 0);
  const min = Math.min(...points.map((p) => p.balance), 0);
  const span = Math.max(1, max - min);
  const x = (i: number) => (points.length > 1 ? PAD + (i / (points.length - 1)) * (W - PAD * 2) : W / 2);
  const yv = (v: number) => PAD + (1 - (v - min) / span) * (H - PAD * 2);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${yv(p.balance).toFixed(1)}`).join(" ");
  const lowestIdx = Math.max(0, points.findIndex((p) => p.date === lowestDate));
  const zeroY = min < 0 ? yv(0) : null;

  return (
    <section className="card flex flex-col gap-2.5 px-4 py-3 min-[900px]:px-5 min-[900px]:py-4" aria-label={`Will ${forecast.accountName} cover it?`}>
      {/* C127 point 3: the This month / 12 months switch sits on its
          OWN line under the title — beside the title it pushed
          outside the card at the app's narrower widths. */}
      <div className="flex flex-col gap-2">
        <h2 className="t-title flex items-center gap-1.5 text-on-surface">
          Will {forecast.accountName} cover it?
          <button
            type="button"
            aria-expanded={infoOpen}
            aria-label="How this is worked out"
            onClick={() => setInfoOpen((v) => !v)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface"
          >
            <Info size={16} aria-hidden />
          </button>
        </h2>
        <div className="inline-flex shrink-0 items-center self-start rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Forecast range">
          <button type="button" aria-pressed={range === "month"} onClick={() => setRange("month")} className={`t-label-sm rounded-sm px-2 py-1 ${range === "month" ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted"}`}>This month</button>
          <button type="button" aria-pressed={range === "12"} onClick={() => setRange("12")} className={`t-label-sm rounded-sm px-2 py-1 ${range === "12" ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted"}`}>12 months</button>
        </div>
      </div>

      <p className={`t-headline-md ${lowest < 0 ? "text-error" : "text-primary"}`}>{answer}</p>
      <p className="t-body-sm num text-on-surface-muted">
        Lowest: {formatMoney(lowest)} on {shortDate(lowestDate)}
      </p>

      {/* C130: the shared readout — the balance on the day under the
          pointer, from the same forecast points the line draws. */}
      <ChartFrame
        readouts={points.map((pt): Readout => ({
          title: `${shortDate(pt.date)}, ${pt.date.slice(0, 4)}`,
          lines: [{
            label: "Balance",
            value: formatMoney(pt.balance),
            sub: pt.date === lowestDate ? "the lowest point" : undefined,
            bold: pt.date === lowestDate,
          }],
        }))}
        label={`${forecast.accountName} forecast balance by day`}
        xPctFor={(i) => (W > 0 ? (x(i) / W) * 100 : 0)}
      >
        {(active) => (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-14 w-full"
        role="img"
        aria-label={`${forecast.accountName} balance, ${isYear ? "the next 12 months" : "the rest of this month"}. Lowest ${formatMoney(lowest)} on ${shortDate(lowestDate)}.`}
      >
        {zeroY !== null && <line x1={PAD} y1={zeroY} x2={W - PAD} y2={zeroY} stroke="#C53030" strokeWidth="0.75" strokeDasharray="3 3" />}
        <path d={`${line} L${x(points.length - 1).toFixed(1)},${H - 1} L${x(0).toFixed(1)},${H - 1} Z`} fill="#0F6B4F" opacity="0.08" stroke="none" />
        <path d={line} fill="none" stroke="#0F6B4F" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
        {active !== null && points[active] && (
          <>
            <line x1={x(active)} y1={PAD} x2={x(active)} y2={H - PAD} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
            <circle cx={x(active)} cy={yv(points[active]!.balance)} r="4" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="1.5" />
          </>
        )}
        <circle cx={x(lowestIdx)} cy={yv(lowest)} r="3" fill={lowest < 0 ? "#C53030" : "#B45309"} />
      </svg>
        )}
      </ChartFrame>
      <div className="flex items-center justify-between" aria-hidden>
        <span className="t-label-sm text-on-surface-subtle">{shortDate(points[0]!.date)}</span>
        <span className="t-label-sm font-bold text-on-surface">{shortDate(lowestDate)}</span>
        <span className="t-label-sm text-on-surface-subtle">{shortDate(points[points.length - 1]!.date)}</span>
      </div>

      {infoOpen && (
        <p className="t-body-sm border-t border-outline-variant pt-2 text-on-surface-muted">
          Starting from {formatMoney(forecast.startBalance)} today, after the recurring charges on their due days, the card bill on its due day,
          what&apos;s left of the everyday budget spread over the month, and goal money that is set aside but not moved.
          {isYear && " Past this month, each month's plan runs forward the same way: recurring charges, everyday spending, non-monthly in its month, and saving."}
        </p>
      )}

      <button
        type="button"
        aria-expanded={whatIfOpen}
        onClick={() => setWhatIfOpen((v) => !v)}
        className="t-label-sm min-h-7 self-start text-primary hover:underline"
      >
        What if we spend…
      </button>
      {whatIfOpen && (
        <div className="grid gap-3 border-t border-outline-variant pt-2">
          <AmountField id="whatif-amount" label="What if we spend…" value={whatIfAmount} onChange={setWhatIfAmount} />
          <label className="block">
            <span className="t-label text-on-surface">…in this month, and it stays spent</span>
            <select aria-label="What-if month" value={whatIfMonth} onChange={(e) => setWhatIfMonth(e.target.value)} className="t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-2.5 py-2 text-on-surface">
              {Array.from({ length: 12 }, (_, i) => addMonths(today.slice(0, 7), i)).map((mm) => (
                <option key={mm} value={mm}>{monthLabel(mm)}</option>
              ))}
            </select>
          </label>
          {whatIfCents > 0 && (
            <p className="t-body-sm text-on-surface-muted">
              The 12-month view already takes {formatMoney(whatIfCents)} off from {monthName(whatIfMonth)} on.
              {range === "month" && " Switch to 12 months to see it."}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
