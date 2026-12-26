import { BackButton, OutlineButton, PageHeader, ShopCircle } from "../design";
import { useMemo, useState } from "react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Section, Sheet, TextButton, AmountField, parseAmountInput } from "../ui";
import { CategoryPicker } from "../pickers";
import { formatMoney, formatMoneyCcy, isOver, summarizeMonth, toCents } from "../money";
import { allTxns, annualFigures, basePlannedCents, kindOf, mainCurrencyOf, monthCategories, netMovesCents, plannedIncomeCents, spentByMonthCents, storedCurrencyOf } from "../adapter";
import { CURRENCY_CODES, currencyName } from "../currency";
import { annualAutomaticSetAside, annualCatchUpNote, annualSchedule, annualSetAsideWarning, annualYearStats, monthNameOf } from "../annual";
import { ChartFrame } from "../chart-readout";
import { addMonths, monthLabel, monthName, whenText } from "../say";
import { patchMoves } from "../optimistic";
import { api } from "../api";

const STORED_KINDS = ["bill", "everyday", "irregular", "saving", "income", "transfer"] as const;
const storedKindOf = (kind: string): (typeof STORED_KINDS)[number] =>
  STORED_KINDS.find((k) => k === kind) ?? "irregular";

export function CategoryPage({ id, month: monthProp }: { id: string; month?: string }) {
  const data = useData();
  const { month: currentMonth, today } = useMonth();
  const month = monthProp ?? currentMonth;
  const nav = useNav();
  const act = useAct();
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveText, setMoveText] = useState("");
  const [moveError, setMoveError] = useState("");
  const [resetOpen, setResetOpen] = useState(false);
  // "How do you plan for this?" (C78): two choices — Every month, or
  // Non-Monthly/Annual. Inside the merged group the amount is entered
  // by the year or by the month (C75), chosen per category.
  const [planMode, setPlanMode] = useState<"monthly" | "nonmonthly" | null>(null);
  const [annualYearlyText, setAnnualYearlyText] = useState("");
  const [planBasis, setPlanBasis] = useState<"year" | "month">("year");
  const [annualType, setAnnualType] = useState<"once" | "through">("once");
  const [annualDueMonth, setAnnualDueMonth] = useState(6);
  const [planError, setPlanError] = useState("");

  const txns = useMemo(() => allTxns(data), [data]);
  const cats = useMemo(() => monthCategories(data, month, txns), [data, month, txns]);
  const summary = useMemo(
    () => summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today),
    [data, cats, txns, month, today],
  );
  const line = summary.lines.find((l) => l.id === id);
  const cat = data.categories.find((c) => c.categoryId === id);
  // Q12: the list must add up to the total, so it uses the same rules as
  // the totals: split parts are in, split originals and hidden rows out.
  const counted = new Set(
    txns.filter((t) => !t.hidden && !t.splitParent && !t.paidFromGoalId).map((t) => t.id),
  );
  // The shop-page layout (C63): the purchases below belong to the
  // selected month — a bar in the 12-month chart selects it — and
  // "Show all months" shows everything.
  const [selMonth, setSelMonth] = useState(month);
  const [showAllMonths, setShowAllMonths] = useState(false);
  const purchases = data.transactions
    .filter((t) => t.categoryId === id && (showAllMonths || t.date.slice(0, 7) === selMonth) && counted.has(t.txnId))
    .sort((a, b) => b.date.localeCompare(a.date));
  // Spending per month over the 12 months ending at the viewed month,
  // by the same counting rules (spentByMonthCents per year, combined).
  const months12 = useMemo(() => {
    const out: string[] = [];
    for (let i = 11; i >= 0; i--) out.push(addMonths(month, -i));
    return out;
  }, [month]);
  const spent12 = useMemo(() => {
    const years = new Map<string, number[]>();
    for (const m of months12) {
      const yr = m.slice(0, 4);
      if (!years.has(yr)) years.set(yr, spentByMonthCents(data, id, yr, txns));
    }
    return months12.map((m) => years.get(m.slice(0, 4))?.[Number(m.slice(5, 7)) - 1] ?? 0);
  }, [data, id, months12, txns]);
  const windowTotal12 = spent12.reduce((s, v) => s + v, 0);
  const monthlyAvg12 = Math.round(windowTotal12 / 12);
  const yearTotalCat = spentByMonthCents(data, id, month.slice(0, 4), txns).reduce((s, v) => s + v, 0);
  const selSpent = spent12[months12.indexOf(selMonth)] ?? 0;
  // The budget for each of the 12 months, drawn as a line over the
  // bars (C69): the month's planned amount (for an Annual category,
  // the derived monthly share of the year).
  const budget12 = useMemo(
    () => months12.map((m) => {
      // A category typed in another currency: the budget line is the
      // converted figure, on the same basis as the spending bars.
      const catRow = data.categories.find((c) => c.categoryId === id);
      if (catRow?.currency && catRow.currency.toUpperCase() !== mainCurrencyOf(data)) {
        return monthCategories(data, m, txns).find((c) => c.id === id)?.planned ?? 0;
      }
      return basePlannedCents(data, id, m);
    }),
    [data, id, months12, txns],
  );
  // Purchases converted to the main currency (for shop totals), and
  // each account's currency (for showing a purchase as it was charged).
  const txnById = useMemo(() => new Map(txns.map((t) => [t.id, t])), [txns]);
  const acctCcyOf = (accountId: string): string =>
    data.accounts.find((a) => a.accountId === accountId)?.currency || mainCurrencyOf(data);
  const maxBar12 = Math.max(1, ...spent12, ...budget12);
  // Top shops among the purchases shown below (C69): grouped by shop,
  // biggest first, money out only.
  const topShops = useMemo(() => {
    const byShop = new Map<string, { name: string; cents: number; count: number }>();
    for (const t of purchases) {
      const name = t.merchant || "";
      if (!name) continue;
      const cur = byShop.get(name.toLowerCase()) ?? { name, cents: 0, count: 0 };
      if (t.amount > 0) cur.cents += txnById.get(t.txnId)?.amount ?? Math.round(t.amount * 100);
      cur.count += 1;
      byShop.set(name.toLowerCase(), cur);
    }
    return [...byShop.values()].filter((s) => s.cents > 0).sort((a, b) => b.cents - a.cents).slice(0, 4);
  }, [purchases, txnById]);
  const [planOpen, setPlanOpen] = useState(false);
  const moves = netMovesCents(data, id, month);
  const moveCents = parseAmountInput(moveText);

  if (!line || !cat) {
    return (
      <>
        <BackButton onClick={nav.back} />
        <p className="mt-6">That category isn't in this month's budget.</p>
      </>
    );
  }

  const kind = kindOf(cat);
  const rollover = cat.rollover;
  // Standing in the merged Non-Monthly/Annual group for the viewed
  // month's year (phase 3, merged in C78). The figures come from the
  // one shared annualFigures (C75): for a month-entered category the
  // yearly figure is the sum of its months, for a year-entered one the
  // months are worked out from the year.
  const annualFig = annualFigures(data, cat, month.slice(0, 4), txns);
  const annualInfo = annualFig?.info ?? null;
  // C104: this category's amounts may be typed in another currency.
  // Editors always work in the TYPED (stored) amounts — the figures
  // above are converted for the totals, and the stored amounts are
  // never overwritten by a converted one.
  // C119b: a category with no stored code is an old row — its
  // amounts are in the currency the household had when it was saved
  // (USD for existing rows), never today's main currency.
  const catCcy = storedCurrencyOf(cat.currency);
  const foreign = catCcy !== mainCurrencyOf(data);
  const nativeYearlyCents = toCents(cat.yearlyAmount ?? 0);
  const seedAnnualCents = (basis: "year" | "month"): number => {
    if (!annualInfo) return line.planned;
    if (foreign) return basis === "month" ? basePlannedCents(data, id, month) : nativeYearlyCents;
    return basis === "month"
      ? (annualFig?.plan.allocations[Number(month.slice(5, 7)) - 1] ?? line.planned)
      : annualInfo.yearlyCents;
  };
  const annualSpentByMonth = annualInfo ? spentByMonthCents(data, id, month.slice(0, 4), txns) : [];
  const annualStats = annualInfo ? annualYearStats(annualInfo, annualSpentByMonth, Number(month.slice(5, 7))) : null;
  const annualCatchUp = annualInfo
    ? annualCatchUpNote(annualInfo, annualSpentByMonth, Number(month.slice(5, 7)), (c) => formatMoney(c))
    : null;
  const annualWarning = annualInfo
    ? annualSetAsideWarning(annualInfo, annualSpentByMonth, (c) => formatMoney(c))
    : null;
  const currentPlanMode: "monthly" | "nonmonthly" = annualInfo
    ? "nonmonthly"
    : cat.budgetType === "non_monthly" || kind === "irregular" ? "nonmonthly" : "monthly";
  const shownPlanMode = planMode ?? currentPlanMode;

  const doPlanSwitch = async () => {
    const mode = shownPlanMode;
    if (mode === "nonmonthly" && planBasis === "year") {
      const cents = parseAmountInput(annualYearlyText || String((foreign ? (annualInfo ? nativeYearlyCents : basePlannedCents(data, id, month) * 12) : (annualInfo?.yearlyCents ?? line.planned * 12)) / 100));
      if (cents === null || cents <= 0) { setPlanError("Enter the amount for the whole year."); return; }
      const r = await act(() => api.saveCategory({
        id, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
        yearlyCents: cents, annualType, dueMonth: annualType === "once" ? annualDueMonth : null,
        entryBasis: "year",
      }), { undoToast: `${cat.name} is now planned by the year.` });
      if (r) { setPlanMode(null); setPlanOpen(false); }
      return;
    }
    if (mode === "nonmonthly" && annualInfo) {
      // By the month inside the merged group: the months become the
      // truth (C75). The stored yearly becomes 12 × the typed month, so
      // every month without a plan line of its own still reads the
      // same amount — switching the basis never changes the money.
      const cents = parseAmountInput(annualYearlyText || String((foreign ? basePlannedCents(data, id, month) : (annualFig?.plan.allocations[Number(month.slice(5, 7)) - 1] ?? line.planned)) / 100));
      if (cents === null || cents <= 0) { setPlanError("Enter the amount for the month."); return; }
      const r = await act(() => api.saveCategory({
        id, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
        yearlyCents: cents * 12, annualType: "through", dueMonth: null,
        entryBasis: "month", setAsideAuto: true,
      }), { undoToast: `${cat.name} is now planned by the month, in Non-Monthly/Annual.` });
      if (r) { setPlanMode(null); setPlanOpen(false); }
      return;
    }
    if (mode === currentPlanMode) return;
    const targetKind = mode === "nonmonthly" ? "irregular" as const
      : kind === "irregular" || kind === "annual" ? "everyday" as const
      : storedKindOf(cat.kind);
    const r = await act(() => api.saveCategory({
      id, name: cat.name, kind: targetKind, group: cat.grp, annualType: "",
    }), { undoToast: `${cat.name} is now planned ${mode === "nonmonthly" ? "in Non-Monthly/Annual" : "month by month"}.` });
    if (r) { setPlanMode(null); setPlanOpen(false); }
  };

  const doUpdateNextYear = async () => {
    if (!annualInfo || !annualStats) return;
    const r = await act(() => api.saveCategory({
      id, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
      yearlyCents: annualStats.spentYtd, annualType: annualInfo.annualType, dueMonth: annualInfo.dueMonth,
      entryBasis: "year",
    }), { undoToast: `${cat.name} is now ${formatMoney(annualStats.spentYtd)} a year.` });
    return r;
  };
  const paceNote = (() => {
    if (kind !== "everyday" || month !== today.slice(0, 7)) return null;
    const [y = 1970, m = 1] = month.split("-").map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const day = Number(today.slice(8, 10));
    if (day < 7 || line.available <= 0) return null;
    const projected = Math.round((line.spent / day) * daysInMonth);
    return projected > line.available
      ? `At this pace it reaches ${formatMoney(projected)} by the end of ${monthName(month)}.`
      : `At this pace it ends the month at ${formatMoney(projected)}.`;
  })();

  const doMove = async (toId: string) => {
    if (moveCents === null || moveCents <= 0) { setMoveError("Enter an amount."); return; }
    if (moveCents > line.left) {
      setMoveError(`${line.name} only has ${formatMoney(line.left)} left. Move that much, or less.`);
      return;
    }
    const r = await act(() => api.moveBudget({ month, moves: [{ from: id, to: toId, cents: moveCents }] }), {
      undoToast: `Moved ${formatMoney(moveCents)} out of ${line.name}.`,
      optimistic: (d) => patchMoves(d, month, [{ from: id, to: toId, cents: moveCents }]),
    });
    if (r) setMoveOpen(false);
  };

  const doReset = async () => {
    // Q13: the reset takes hold from this month, with this month's
    // carried-in as the opening — so this month keeps exactly what it
    // carried in (nothing about this month changes), and next month
    // begins with whatever is left at this month's end.
    const r = await act(() => api.saveCategory({
      id, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
      rollover: true, rolloverStartMonth: month, rolloverOpeningCents: line.carried,
    }), { undoToast: `${line.name} starts again from ${monthName(month)}; this month keeps its ${formatMoney(line.carried)} carried in.` });
    if (r) setResetOpen(false);
  };

  return (
    <>
      <PageHeader onBack={nav.back} backLabel={monthLabel(month)}>{line.name}</PageHeader>
      <p className="num mt-3 text-2xl">
        {!isOver(line.left) ? (
          <><span className="mark font-bold">{formatMoney(Math.max(0, line.left))}</span> left</>
        ) : (
          <><span className="mark font-bold">{formatMoney(-line.left)}</span> over</>
        )}
      </p>
      <p className="mt-1 text-[var(--ink-2)]">
        {formatMoney(line.spent)} {kind === "saving" ? "saved" : "spent"} of {formatMoney(line.available)}.
        {line.carried > 0 ? ` That includes ${formatMoney(line.carried)} carried over from earlier months.` : ""}
        {moves !== 0 ? ` ${formatMoney(Math.abs(moves))} was moved ${moves > 0 ? "in" : "out"} this month.` : ""}
      </p>
      {paceNote && <p className="mt-1 text-[var(--ink-2)]">{paceNote}</p>}

      {/* The shop-page figures and chart (C63): the selected month,
          the monthly average and this year, then a 12-month bar
          chart — clicking a bar selects that month below. */}
      <section className="card mt-5 p-4 min-[900px]:p-5" aria-label={`${line.name} by month`}>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <p className="t-label-sm text-on-surface-muted">{selMonth === today.slice(0, 7) ? "This month" : monthLabel(selMonth)}</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(selSpent)}</p>
          </div>
          <div>
            <p className="t-label-sm text-on-surface-muted">Monthly average</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(monthlyAvg12)}</p>
            <p className="t-body-sm text-on-surface-subtle">last 12 months</p>
          </div>
          <div>
            <p className="t-label-sm text-on-surface-muted">This year</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(yearTotalCat)}</p>
            <p className="t-body-sm text-on-surface-subtle">{month.slice(0, 4)}</p>
          </div>
        </div>
        <div className="mt-4">
          <div className="flex items-baseline justify-between gap-2">
            <p className="t-label-sm flex flex-wrap items-center gap-x-3 text-on-surface-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 rounded-full bg-primary" /> Spent
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-on-surface" /> Budget
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 border-t border-dashed border-on-surface-subtle" /> Average
              </span>
            </p>
            <span className="t-body-sm num text-on-surface-muted">Budget {formatMoney(budget12[months12.indexOf(selMonth)] ?? 0)} in {monthLabel(selMonth)}</span>
          </div>
          <div className="relative mt-2">
            {/* C130: the shared readout over the same bars — spent,
                budget, and left or over for the month under the
                pointer, from the spent12/budget12 figures the chart
                and the month figures below both use. */}
            <ChartFrame
              readouts={months12.map((mm, i) => {
                const spent = spent12[i] ?? 0;
                const budget = budget12[i] ?? 0;
                const left = budget - spent;
                return {
                  title: monthLabel(mm),
                  lines: [
                    { label: "Spent", value: formatMoney(spent) },
                    { label: "Budget", value: formatMoney(budget) },
                    { label: left < 0 ? "Over" : "Left", value: formatMoney(Math.abs(left)), bold: true },
                  ],
                  note: mm === today.slice(0, 7) ? "so far" : undefined,
                };
              })}
              label={`${line.name} spending by month`}
              xPctFor={(i) => ((i + 0.5) / 12) * 100}
            >
              {(active) => (
              <>
            {/* The budget line and the average line, drawn over the
                bars: one SVG spanning exactly the plot's 76px, with a
                point at each column's centre so the line sits on its
                bar. Non-scaling stroke keeps the lines 2px at any
                width. */}
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 h-[76px] w-full"
              viewBox="0 0 1200 76"
              preserveAspectRatio="none"
            >
              <line
                x1="0" x2="1200"
                y1={76 - (monthlyAvg12 / maxBar12) * 72}
                y2={76 - (monthlyAvg12 / maxBar12) * 72}
                stroke="var(--on-surface-subtle)" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke"
              />
              <polyline
                points={budget12.map((b, i) => `${(i + 0.5) * 100},${76 - (b / maxBar12) * 72}`).join(" ")}
                fill="none" stroke="var(--on-surface)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"
              />
              {budget12.map((b, i) => (
                <circle key={months12[i]} cx={(i + 0.5) * 100} cy={76 - (b / maxBar12) * 72} r={active === i ? 4.5 : 3} fill="var(--on-surface)" />
              ))}
              {active !== null && (
                <line x1={(active + 0.5) * 100} x2={(active + 0.5) * 100} y1="0" y2="76" stroke="var(--primary)" strokeWidth="2" opacity="0.5" vectorEffect="non-scaling-stroke" />
              )}
            </svg>
            <div className="flex" role="group" aria-label={`${line.name} spending by month`}>
              {months12.map((mm, i) => {
                const v = spent12[i] ?? 0;
                const isSel = mm === selMonth;
                return (
                  <button
                    key={mm}
                    type="button"
                    onClick={() => { setSelMonth(mm); setShowAllMonths(false); }}
                    aria-pressed={isSel}
                    aria-label={`${monthLabel(mm)}: ${formatMoney(v)} spent, ${formatMoney(budget12[i] ?? 0)} budgeted${isSel ? ", selected" : ""}`}
                    className="flex min-w-0 flex-1 flex-col items-center gap-1 px-0.5"
                  >
                    <span className="flex h-[76px] w-full items-end">
                      <span
                        className={`block w-full rounded-t-sm ${isSel ? "bg-primary" : "bg-primary/45 hover:bg-primary/70"}`}
                        style={{ height: `${Math.max(2, (v / maxBar12) * 72)}px` }}
                      />
                    </span>
                    <span className={`t-label-sm ${isSel ? "font-bold text-on-surface" : "text-on-surface-subtle"}`}>
                      {["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(mm.slice(5, 7)) - 1]}
                    </span>
                  </button>
                );
              })}
            </div>
              </>
              )}
            </ChartFrame>
          </div>
        </div>
      </section>

      {foreign && (
        <p className="mt-3 text-sm text-[var(--ink-2)]">
          This category&apos;s amounts are typed in {catCcy} ({currencyName(catCcy)}); the figures here are converted into {mainCurrencyOf(data)} at each month&apos;s rate.
        </p>
      )}
      {line.unpriced && (
        <p className="mt-3 text-sm font-semibold text-[var(--soon)]">
          There is no exchange rate for {catCcy} yet, so this category is left out of the totals. Add a rate in Settings, under Country and money.
        </p>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        <Button onClick={() => setMoveOpen(true)}>Move money</Button>
        <OutlineButton onClick={() => {
          setPlanError("");
          // Seed the sheet from how the category stands, so the amount
          // box opens holding its real figure, not blank.
          if (annualInfo) {
            const basis = annualInfo.entryBasis ?? "year";
            setPlanBasis(basis);
            // By the month, the seed is THIS month's real amount (the
            // months are the truth and may differ) — never a twelfth
            // derived from the year. In another currency the seed is
            // the typed (stored) amount, never a converted figure.
            const cents = seedAnnualCents(basis);
            setAnnualYearlyText(String((cents / 100) || ""));
            setAnnualType(annualInfo.annualType);
            setAnnualDueMonth(annualInfo.dueMonth ?? 6);
          } else {
            setPlanBasis("month");
            setAnnualYearlyText(String(((foreign ? basePlannedCents(data, id, month) : line.planned) / 100) || ""));
          }
          setPlanOpen(true);
        }}>Edit plan</OutlineButton>
        {rollover && <Button onClick={() => setResetOpen(true)}>Reset</Button>}
      </div>

      {annualInfo && annualStats && (
        <Section title="Non-Monthly/Annual">
          {(annualInfo.entryBasis ?? "year") === "month" ? (
            <p className="num mt-3 text-lg">
              <span className="font-bold">{formatMoney(annualFig?.plan.allocations[Number(month.slice(5, 7)) - 1] ?? 0)}</span> a month
              <span className="text-[var(--ink-2)]"> · {formatMoney(annualInfo.yearlyCents)} a year — the months added up</span>
            </p>
          ) : (
            <p className="num mt-3 text-lg">
              <span className="font-bold">{formatMoney(annualInfo.yearlyCents)}</span> a year
              <span className="text-[var(--ink-2)]"> · {formatMoney(annualSchedule(annualInfo.yearlyCents)[Number(month.slice(5, 7)) - 1] ?? 0)} a month, worked out from the year</span>
            </p>
          )}
          {annualInfo.annualType === "once" ? (
            <>
              <p className="num mt-1">
                <span className="mark font-bold">{formatMoney(annualStats.saved)} of {formatMoney(annualInfo.yearlyCents)} saved</span>
                {" "}· {formatMoney(annualStats.toGo)} to go · due {monthNameOf(annualInfo.dueMonth ?? 1)}
              </p>
              <p className="num mt-1 text-[var(--ink-2)]">
                Set aside {formatMoney(annualInfo.setAsideCents ?? annualAutomaticSetAside(annualInfo.yearlyCents))} a month
                {annualInfo.setAsideCents != null ? " — your amount" : " — Automatic"}
              </p>
              {annualWarning && <p className="mt-1 font-semibold">{annualWarning}</p>}
              <p className="mt-1 text-[var(--ink-2)]">
                Money set aside is not spent — {formatMoney(annualStats.spentYtd)} has actually been paid this year.
                Paying the charge uses the set-aside, so the month it lands in does not look overspent.
              </p>
            </>
          ) : (
            <p className="num mt-1">
              <span className="mark font-bold">{formatMoney(Math.max(0, annualStats.leftForYear))} left</span> for the year
              <span className="text-[var(--ink-2)]"> · {formatMoney(annualStats.spentYtd)} spent this year</span>
            </p>
          )}
          {annualCatchUp && <p className="mt-1 font-semibold">{annualCatchUp}.</p>}
          {annualStats.paidOver > 0 && (annualInfo.entryBasis ?? "year") === "year" && (
            <div className="mt-3 rounded-lg bg-[var(--wash)] px-4 py-3">
              <p>
                This year came in <span className="num font-bold">{formatMoney(annualStats.paidOver)} more</span> than the{" "}
                {formatMoney(annualInfo.yearlyCents)} planned — {formatMoney(annualStats.spentYtd)} was paid.
              </p>
              <Button look="main" className="mt-3" onClick={() => void doUpdateNextYear()}>
                Plan {formatMoney(annualStats.spentYtd)} a year from now on
              </Button>
            </div>
          )}
        </Section>
      )}

      {/* "How do you plan for this?" lives in this small Edit sheet
          (C69): as a full section it filled half the page, though it
          is a setting, not the page's content. */}
      {kind !== "income" && kind !== "transfer" && (
        <Sheet title="How do you plan for this?" open={planOpen} onClose={() => setPlanOpen(false)}>
          <div className="grid gap-2" role="radiogroup" aria-label="How do you plan for this?">
            {([
              ["monthly", "Every month", "A monthly amount, typed in directly."],
              ["nonmonthly", "Non-Monthly/Annual", "Planned by the year or by the month — for costs that don't land evenly every month."],
            ] as const).map(([mode, label, hint]) => (
              <label key={mode} className={`flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2 ${shownPlanMode === mode ? "border-[var(--acc)] bg-[var(--mark)]" : "border-[var(--rule)]"}`}>
                <input
                  type="radio"
                  name="plan-mode"
                  aria-label={label}
                  checked={shownPlanMode === mode}
                  onChange={() => {
                    setPlanMode(mode);
                    setPlanError("");
                    if (mode === "nonmonthly") {
                      const basis = annualInfo?.entryBasis ?? (annualInfo ? "year" : "month");
                      setPlanBasis(basis);
                      const cents = annualInfo ? seedAnnualCents(basis) : line.planned;
                      setAnnualYearlyText(String((cents / 100) || ""));
                      setAnnualType(annualInfo?.annualType ?? "once");
                      setAnnualDueMonth(annualInfo?.dueMonth ?? 6);
                    }
                  }}
                  className="size-5"
                />
                <span>
                  <span className="block font-semibold">{label}</span>
                  <span className="block text-sm text-[var(--ink-2)]">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          {shownPlanMode === "nonmonthly" && (
            <div className="mt-3">
              <div className="flex items-center gap-2" role="group" aria-label="Enter the amount by">
                <span className="text-sm text-[var(--ink-2)]">Enter it</span>
                {(["year", "month"] as const).map((b) => (
                  <button
                    key={b}
                    type="button"
                    aria-pressed={planBasis === b}
                    onClick={() => {
                      if (planBasis === b) return;
                      // Switching the basis converts the typed figure —
                      // the money itself never changes (C75).
                      const cents = parseAmountInput(annualYearlyText);
                      if (cents !== null && cents > 0) {
                        setAnnualYearlyText(String(((b === "month" ? Math.round(cents / 12) : cents * 12) / 100) || ""));
                      }
                      setPlanBasis(b);
                      setPlanError("");
                    }}
                    className={`min-h-9 rounded-full px-3 text-sm ${planBasis === b ? "bg-[var(--acc)] font-semibold text-white" : "border border-[var(--rule)]"}`}
                  >
                    {b === "year" ? "a year" : "a month"}
                  </button>
                ))}
              </div>
              <div className="mt-3">
                <AmountField
                  id="cat-annual-yearly"
                  label={planBasis === "year" ? "Amount per year" : "Amount per month"}
                  value={annualYearlyText}
                  onChange={(v) => { setAnnualYearlyText(v); setPlanError(""); }}
                  currency={foreign ? catCcy : undefined}
                />
              </div>
              {(() => {
                const cents = parseAmountInput(annualYearlyText);
                if (cents === null || cents <= 0) return null;
                return (
                  <p className="num mt-1 text-sm text-[var(--ink-2)]">
                    {planBasis === "year"
                      ? `That's ${formatMoney(Math.round(cents / 12))} a month.`
                      : `That's ${formatMoney(cents * 12)} a year.`}
                  </p>
                );
              })()}
              {planBasis === "year" && (
                <>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button type="button" aria-pressed={annualType === "once"} onClick={() => setAnnualType("once")} className={`min-h-11 rounded-lg border px-3 text-left ${annualType === "once" ? "border-[var(--acc)] bg-[var(--mark)] font-semibold" : "border-[var(--rule)]"}`}>Paid once a year</button>
                    <button type="button" aria-pressed={annualType === "through"} onClick={() => setAnnualType("through")} className={`min-h-11 rounded-lg border px-3 text-left ${annualType === "through" ? "border-[var(--acc)] bg-[var(--mark)] font-semibold" : "border-[var(--rule)]"}`}>Spent through the year</button>
                  </div>
                  {annualType === "once" && (
                    <label className="mt-3 block">
                      <span className="font-semibold">Due month</span>
                      <select aria-label="Due month" value={annualDueMonth} onChange={(e) => setAnnualDueMonth(Number(e.target.value))} className="mt-1 min-h-12 w-full rounded-lg bg-[var(--wash)] px-2">
                        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                          <option key={m} value={m}>{monthNameOf(m)}</option>
                        ))}
                      </select>
                    </label>
                  )}
                </>
              )}
              {planBasis === "month" && (
                <p className="mt-2 text-sm text-[var(--ink-2)]">
                  Each month can be changed on its own in the Budget. The year is the sum of the 12 months, and money not used carries forward.
                </p>
              )}
            </div>
          )}
          <div className="mt-4 border-t border-[var(--rule)] pt-3">
            <label className="block">
              <span className="font-semibold">Amounts are in</span>
              <span className="block text-sm font-normal text-[var(--ink-2)]">
                The currency this category&apos;s amounts are typed in — for example, money sent to parents in rupees.
                The typed amounts stay stored in that currency; the totals convert them at each month&apos;s rate.
              </span>
              <select
                aria-label="Currency this category's amounts are in"
                className="mt-1 min-h-12 w-full rounded-lg bg-[var(--wash)] px-2"
                value={catCcy}
                onChange={(e) => {
                  const code = e.target.value;
                  void act(() => api.saveCategory({
                    id, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
                    // C119b: the code is stored as chosen, the main
                    // currency included — a blank code would read as
                    // an old USD row, not as today's main currency.
                    currency: code,
                  }), { toast: code === mainCurrencyOf(data) ? `${cat.name} is planned in ${code} now.` : `${cat.name}'s amounts are in ${code} (${currencyName(code)}) now — the totals convert them.` });
                }}
              >
                {CURRENCY_CODES.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
              </select>
            </label>
          </div>
          {planError && <p role="alert" className="mt-2 text-[var(--over)]">{planError}</p>}
          <Button look="main" className="mt-4 w-full" onClick={() => void doPlanSwitch()}>
            {shownPlanMode === currentPlanMode && shownPlanMode === "monthly" ? "That's how it's planned now" : "Save how it's planned"}
          </Button>
          <p className="mt-2 text-sm text-[var(--ink-2)]">
            Switching never touches past purchases or past months' amounts — it only changes how this category is planned from here.
          </p>
        </Sheet>
      )}

      <Section title={showAllMonths ? "Purchases, all months" : `Purchases, ${monthLabel(selMonth)}`}>
        <div className="pt-2">
          <TextButton onClick={() => setShowAllMonths((v) => !v)}>{showAllMonths ? "Show one month" : "Show all months"}</TextButton>
        </div>
        {topShops.length > 0 && (
          <div>
            <h3 className="t-label text-on-surface">Top shops</h3>
            <ul className="mt-1">
              {topShops.map((s) => (
                <li key={s.name}>
                  <button
                    type="button"
                    onClick={() => nav.go({ page: "merchant", name: s.name, month: selMonth })}
                    aria-label={`See everything from ${s.name}`}
                    className="flex min-h-11 w-full items-center gap-3 border-b border-[var(--rule)] text-left"
                  >
                    <ShopCircle name={s.name} size={28} />
                    <span className="min-w-0 flex-1 truncate font-semibold">{s.name}</span>
                    <span className="t-body-sm shrink-0 text-on-surface-muted">{s.count} {s.count === 1 ? "purchase" : "purchases"}</span>
                    <span className="num shrink-0 font-semibold">{formatMoney(s.cents)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {purchases.length === 0 && <p className="py-3 text-[var(--ink-2)]">Nothing here {showAllMonths ? "yet" : "this month"}.</p>}
        <ul>
          {purchases.map((t) => (
            <li key={t.txnId}>
              <button
                type="button"
                onClick={() => nav.go({ page: "transaction", id: t.txnId })}
                className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-[var(--rule)] text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{t.merchant || "Purchase"}</span>
                  <span className="block text-sm text-[var(--ink-2)]">
                    {whenText(t.date, today)} on the {t.accountName}
                    {t.splitParentId ? " · part of a split" : ""}
                  </span>
                </span>
                <span className="num shrink-0 font-semibold">{formatMoneyCcy(Math.round(t.amount * 100), acctCcyOf(t.accountId), { cents: true })}</span>
              </button>
            </li>
          ))}
        </ul>
        {purchases.length > 0 && (
          <p className="num mt-2 text-sm text-[var(--ink-2)]">
            These add up to {formatMoney(purchases.reduce((s, t) => s + (txnById.get(t.txnId)?.amount ?? Math.round(t.amount * 100)), 0))}{showAllMonths ? " in all." : " — the month's total above."}
          </p>
        )}
        <TextButton onClick={() => nav.go({ page: "transactions" })}>See all in Transactions</TextButton>
      </Section>

      <Sheet title="Move money" open={moveOpen} onClose={() => setMoveOpen(false)}>
        <p>Out of {line.name} ({formatMoney(line.left)} left), into:</p>
        <div className="mt-3">
          <AmountField id="move-amount" label="Amount" value={moveText} onChange={(v) => { setMoveText(v); setMoveError(""); }} />
        </div>
        {moveError && <p role="alert" className="mt-1 text-[var(--over)]">{moveError}</p>}
        <div className="mt-3">
          <CategoryPicker value={null} autoFocus={false} onPick={(c) => void doMove(c.categoryId)} />
        </div>
      </Sheet>

      <Sheet title={`Reset ${line.name}`} open={resetOpen} onClose={() => setResetOpen(false)}>
        <p>
          Starting again means the months before {monthName(month)} stop counting. This month keeps the{" "}
          {formatMoney(line.carried)} it carried in — nothing about this month changes — and {monthName(addMonths(month, 1))}{" "}
          begins with whatever is left when this month ends ({formatMoney(Math.max(0, line.left))} if nothing more is spent).
        </p>
        <div className="mt-5 flex gap-3">
          <Button look="main" onClick={() => void doReset()}>Start again</Button>
          <Button onClick={() => setResetOpen(false)}>Keep as is</Button>
        </div>
      </Sheet>
    </>
  );
}
