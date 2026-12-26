import { useMemo, useState } from "react";
import { ClipboardCheck, Plus, TriangleAlert } from "lucide-react";
import { useData, useMonth, useAct, useSync } from "../data";
import { useNav } from "../nav";
import { Button, Sheet, useElementWidth } from "../ui";
import { CatTile, OutlineButton, Pill, PrimaryButton, ShopCircle } from "../design";
import { formatMoney, formatMoneyCcy, goalPlan, goalProgress, goalSaved, isOver, summarizeMonth, toCents, type CategoryLine, type Kind, type MonthSummary } from "../money";
import { accountBalancesMain, allTxns, annualPlanFor, billViews, convertBetweenCents, goalEntriesMain, goalLinks, goalMonthlyCents, goalObjects, goalTargetMainCents, incomeSources, itemsForTotals, kindOf, mainCurrencyOf, monthCategories, netWorthForMonth, netWorthLikeForLikeChangeCents, netWorthSeries, plannedIncomeCents, secondCurrencyOf, type AppData } from "../adapter";
import { ChartFrame, type Readout } from "../chart-readout";
import { promisedHoldback } from "../items";
import { monthLabel, monthName, shortDate, whenText } from "../say";
import { countedVsArrived, isEvenedOut, nextExtraPaycheck } from "../paychecks";
import { patchMoves } from "../optimistic";
import { homeGoalsStack, useMeasuredWidth } from "../layout";
import { api } from "../api";

interface Attention {
  id: string;
  text: string;
  amount: number;
  action: string;
  cover?: { from: CategoryLine; to: CategoryLine };
  open?: { page: "budget" } | { page: "category"; id: string } | { page: "review" } | { page: "goals" } | { page: "transactions" } | { page: "bills" };
}

function needsAttention(data: AppData, s: MonthSummary, today: string): Attention[] {
  const out: Attention[] = [];
  // No bills-due alert here: the Upcoming bills card below already shows
  // what is due and when, and the alert only repeated it.
  for (const line of s.lines.filter((l) => l.status === "over" && l.kind !== "irregular")) {
    const from = s.lines
      .filter((l) => l.kind === "everyday" && l.id !== line.id && l.status === "ok" && l.left >= -line.left)
      .sort((a, b) => b.left - a.left)[0];
    out.push({
      id: `over-${line.id}`,
      text: `${line.name} is ${formatMoney(-line.left)} over.`,
      amount: -line.left,
      action: from ? `Cover from ${from.name}` : "See category",
      cover: from ? { from, to: line } : undefined,
      open: { page: "category", id: line.id },
    });
  }
  for (const line of s.lines.filter((l) => l.status === "fast")) {
    out.push({
      id: `fast-${line.id}`,
      text: `${line.name} is going fast.`,
      amount: line.spent, action: "See category", open: { page: "category", id: line.id },
    });
  }
  for (const line of s.lines.filter((l) => l.kind === "irregular" && l.status === "over")) {
    out.push({
      id: `irr-${line.id}`,
      text: `${line.name} cost more than planned this month.`,
      amount: -line.left, action: "See category", open: { page: "category", id: line.id },
    });
  }
  for (const g of data.goals.filter((g) => g.status === "active")) {
    const plan = goalStatus(data, g, today);
    if (plan?.status === "behind" && plan.short > 0) {
      out.push({
        id: `goal-${g.goalId}`,
        text: `${g.name} needs ${formatMoney(plan.short)} more a month to stay on track.`,
        amount: plan.short, action: "See goal", open: { page: "goals" },
      });
    }
  }
  if (s.leftToAssign > 0) {
    out.push({
      id: "assign",
      text: `${formatMoney(s.leftToAssign)} doesn't have a place yet.`,
      amount: s.leftToAssign, action: "Give it a place", open: { page: "budget" },
    });
  }
  // Only unusual spending earns a place here (Part 4): a purchase at or
  // over the household's large-purchase line, transfers and excluded rows
  // never count.
  const largeThreshold = Number(data.settings.large_transaction_alert_usd ?? "1000") || 1000;
  for (const t of data.transactions) {
    if (!t.deletedAt && t.date.slice(0, 7) === today.slice(0, 7) && t.amount >= largeThreshold && !t.isTransfer && !t.excludeFromReports) {
      out.push({
        id: `large-${t.txnId}`,
        text: `${t.merchant || "A purchase"} was ${formatMoney(toCents(t.amount))} — over the ${formatMoney(toCents(largeThreshold))} line you set for large purchases.`,
        amount: toCents(t.amount), action: "See transactions", open: { page: "transactions" },
      });
    }
  }
  const reviewOpen = data.reviewItems.filter((r) => r.status === "open").length;
  if (reviewOpen > 0) {
    out.push({
      id: "review",
      text: reviewOpen === 1 ? "One purchase is waiting for a category." : `${reviewOpen} purchases are waiting for a category.`,
      amount: 0, action: "Review", open: { page: "review" },
    });
  }
  return out;
}

export function goalStatus(data: AppData, g: AppData["goals"][number], today: string) {
  const goal = goalObjects(data).get(g.goalId);
  if (!goal) return null;
  const entries = goalEntriesMain(data);
  const saved = goalSaved(g.goalId, entries, goalLinks(data), accountBalancesMain(data, today.slice(0, 7)));
  const progress = goalProgress(goal, saved, entries);
  return goalPlan(goal, progress, goalMonthlyCents(data, g, today.slice(0, 7)), today);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** Cumulative everyday spending by day, for this month and for a usual
 *  month: the average cumulative spending by day of month over the
 *  earlier months. A month only counts toward "usual" when it has real
 *  day-by-day history — everyday spending spread over at least five
 *  different days. A month whose spending sits on one or two days (a
 *  monthly summary row, say) would make the average jump in one step and
 *  then run flat, which says nothing about a usual pace; and with fewer
 *  than two such months there is not enough history, so no usual line is
 *  drawn at all. */
function paceSeries(data: AppData, month: string, today: string) {
  const txns = allTxns(data);
  const kindById = new Map(data.categories.map((c) => [c.categoryId, kindOf(c)]));
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const todayDay = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : daysInMonth;
  const dailyFor = (mo: string) => {
    const daily = new Array<number>(daysInMonth + 1).fill(0);
    const daysUsed = new Set<number>();
    for (const t of txns) {
      if (t.date.slice(0, 7) !== mo || t.hidden || t.splitParent || t.paidFromGoalId) continue;
      if (!t.categoryId || kindById.get(t.categoryId) !== "everyday") continue;
      const d = Number(t.date.slice(8, 10));
      if (d >= 1 && d <= daysInMonth) { daily[d] = (daily[d] ?? 0) + t.amount; if (t.amount !== 0) daysUsed.add(d); }
    }
    return { daily, daysUsed: daysUsed.size };
  };
  const cumulate = (daily: number[]) => {
    const out = [0];
    let run = 0;
    for (let d = 1; d <= daysInMonth; d++) { run += daily[d] ?? 0; out.push(run); }
    return out;
  };
  const thisMonth = cumulate(dailyFor(month).daily);
  const earlier = [...new Set(txns.map((t) => t.date.slice(0, 7)))]
    .filter((mo) => mo < month)
    .filter((mo) => dailyFor(mo).daysUsed >= 5);
  let usual: number[] | null = null;
  if (earlier.length >= 2) {
    const sums = new Array<number>(daysInMonth + 1).fill(0);
    for (const mo of earlier) {
      const c = cumulate(dailyFor(mo).daily);
      for (let d = 0; d <= daysInMonth; d++) sums[d] = (sums[d] ?? 0) + (c[d] ?? 0);
    }
    usual = sums.map((v) => Math.round(v / earlier.length));
  }
  return { thisMonth, usual, todayDay, daysInMonth };
}

function PaceChart({ pace, month, budget }: { pace: ReturnType<typeof paceSeries>; month: string; budget: number }) {
  const { thisMonth, usual, todayDay, daysInMonth } = pace;
  // Drawn for the width it gets (C52): the viewBox matches the rendered
  // width, so the 11px labels are 11px on a phone too, not a desktop
  // chart shrunk down. The plot's headroom (20px) keeps the dashed
  // budget line clear of its label (C54): the label sits above the
  // line with the line's top at y=20 at the highest.
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(540);
  const W = width, H = 128, base = 108;
  const max = Math.max(1, ...thisMonth, ...(usual ?? []), budget);
  const x = (d: number) => (d / daysInMonth) * W;
  const yv = (v: number) => base - (v / max) * (base - 20);
  const path = (series: number[], upto: number) =>
    series.slice(0, upto + 1).map((v, d) => `${d === 0 ? "M" : "L"} ${x(d).toFixed(1)} ${yv(v).toFixed(1)}`).join(" ");
  const midDay = Math.round(daysInMonth / 2);
  const short = monthName(month).slice(0, 3);
  const spentNow = thisMonth[todayDay] ?? 0;
  // C130: the shared readout — spent by that day, and the budget, from
  // the same cumulative series the line draws.
  const readouts: Readout[] = [];
  for (let d = 0; d <= todayDay; d++) {
    const lines: Readout["lines"] = [
      { label: "Spent by then", value: formatMoney(thisMonth[d] ?? 0) },
    ];
    if (budget > 0) lines.push({ label: "Budget", value: formatMoney(budget) });
    if (usual) lines.push({ label: "Usual by then", value: formatMoney(usual[d] ?? 0) });
    readouts.push({ title: `${monthName(month)} ${d === 0 ? 1 : d}, ${month.slice(0, 4)}`, lines, note: d === todayDay ? "so far" : undefined });
  }
  return (
    <div ref={wrapRef}>
    <ChartFrame readouts={readouts} label="Everyday spending by day" xPctFor={(d) => (d / daysInMonth) * 100}>
      {(active) => (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full overflow-visible" role="img" aria-label={`Spent so far this month: ${formatMoney(spentNow)}${budget > 0 ? `, against a budget of ${formatMoney(budget)} shown as a reference line` : ""}, compared to a usual month`}>
      {[24, 64, 108].map((yy) => <line key={yy} x1="0" y1={yy} x2={W} y2={yy} stroke="#E6E6E2" strokeWidth="1" />)}
      {budget > 0 && (
        <>
          <line x1="0" y1={yv(budget)} x2={W} y2={yv(budget)} stroke="#8A8A84" strokeWidth="1.5" strokeDasharray="6 4" />
          <text x={W} y={yv(budget) - 6} textAnchor="end" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">Budget {formatMoney(budget)}</text>
        </>
      )}
      {usual && <path d={path(usual, daysInMonth)} fill="none" stroke="#8A8A84" strokeWidth="1.75" strokeDasharray="4 4" strokeLinecap="round" />}
      <path d={path(thisMonth, todayDay)} fill="none" stroke="#0F6B4F" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
      {active !== null && active <= todayDay && (
        <>
          <line x1={x(active)} y1="14" x2={x(active)} y2={base} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
          <circle cx={x(active)} cy={yv(thisMonth[active] ?? 0)} r="6" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
        </>
      )}
      <circle cx={x(todayDay)} cy={yv(spentNow)} r="4.5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
      <text x={Math.max(0, x(todayDay) - 10)} y={Math.max(12, yv(spentNow) - 10)} textAnchor="end" fill="#0F6B4F" fontSize="11" fontWeight="700" fontFamily="Lato, sans-serif">Spent so far</text>
      <text x="0" y="124" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{short} 1</text>
      <text x={x(midDay) - 14} y="124" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{short} {midDay}</text>
      <text x={x(todayDay) - 12} y="124" fill="#0F6B4F" fontSize="11" fontWeight="700" fontFamily="Lato, sans-serif">Today</text>
      <text x={W - 30} y="124" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{short} {daysInMonth}</text>
    </svg>
      )}
    </ChartFrame>
    </div>
  );
}

/** The design's net-worth trend line for the Home card, plotted from the
 *  same shared series the Accounts chart uses (netWorthSeries — counted
 *  accounts, month by month), so the line always ends at the headline
 *  figure beside it. */
function NetWorthChart({ data, month }: { data: AppData; month: string }) {
  const points = useMemo(() => netWorthSeries(data, month).slice(-6), [data, month]);
  // Drawn for the width it gets (C52), like the pace chart: viewBox
  // width = rendered width, so the month labels stay 11px on a phone.
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(380);
  if (points.length < 2) return null;
  const W = width, H = 92, base = 76;
  const values = points.map((p) => p.cents);
  const min = Math.min(...values), max = Math.max(...values);
  const span = Math.max(1, max - min);
  const x = (i: number) => (i / (points.length - 1)) * W;
  const yv = (v: number) => 8 + (1 - (v - min) / span) * (base - 14);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${yv(p.cents).toFixed(1)}`).join(" ");
  const monthShort = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short" });
  // C130: the shared readout — the amount at that month, and the
  // change from the point before, in the currency being shown.
  const mainCcy = mainCurrencyOf(data);
  const readouts: Readout[] = points.map((p, i) => {
    const prev = i > 0 ? points[i - 1] : undefined;
    const lines: Readout["lines"] = [{ label: "Net worth", value: formatMoneyCcy(p.cents, mainCcy) }];
    if (prev) {
      const diff = p.cents - prev.cents;
      lines[0]!.sub = diff === 0 ? "no change" : `${diff > 0 ? "+" : "−"}${formatMoneyCcy(Math.abs(diff), mainCcy)}`;
    }
    return { title: monthLabel(p.date.slice(0, 7)), lines, note: i === points.length - 1 && p.date.slice(0, 7) === month ? "so far" : undefined };
  });
  return (
    <div ref={wrapRef}>
    <ChartFrame readouts={readouts} label="Net worth by month">
      {(active) => (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full overflow-visible" role="img" aria-label="Net worth over the past months">
      <path d={`${line} L ${W} ${base} L 0 ${base} Z`} fill="#E6F2ED" stroke="none" />
      <path d={line} fill="none" stroke="#0F6B4F" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {active !== null && points[active] && (
        <>
          <line x1={x(active)} y1="6" x2={x(active)} y2={base} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
          <circle cx={x(active)} cy={yv(points[active]!.cents)} r="5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="1.5" />
        </>
      )}
      <circle cx={W} cy={yv(values[values.length - 1] ?? 0)} r="3.5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="1.5" />
      <text x="0" y="90" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{monthShort(points[0]!.date)}</text>
      <text x={W / 2 - 10} y="90" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{monthShort(points[Math.floor(points.length / 2)]!.date)}</text>
      <text x={W - 24} y="90" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{monthShort(points[points.length - 1]!.date)}</text>
    </svg>
      )}
    </ChartFrame>
    </div>
  );
}

export function Home() {
  const data = useData();
  const sync = useSync();
  const checkStale = data.lastCheckAt ? Date.now() - Date.parse(data.lastCheckAt) > 3_600_000 : false;
  const { month, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [coverFor, setCoverFor] = useState<Attention | null>(null);
  // C127 points 4+6: tight-or-not is decided by this page's measured
  // grid width (the app's width where it lands), not the screen —
  // when it is tight, a goal's amount goes on its own second line.
  const { ref: homeGridRef, width: homeGridW } = useMeasuredWidth<HTMLDivElement>();
  const goalStack = homeGoalsStack(homeGridW);

  const txns = useMemo(() => allTxns(data), [data]);
  const cats = useMemo(() => monthCategories(data, month, txns), [data, month, txns]);
  const summary = useMemo(
    () => summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today),
    [data, cats, txns, month, today],
  );
  const attention = useMemo(() => needsAttention(data, summary, today), [data, summary, today]);

  // The one alert: sync trouble first, then the sheet's sharing, then the
  // first thing that needs the household — never more than one.
  const alert: { text: string; action: string; run: () => void } | null =
    sync.failed > 0 || checkStale
      ? {
          text: "We haven't been able to check the sheet for over an hour, so this is the last copy we saved. Your changes are kept in the app and will go to the sheet when it answers again.",
          action: "See what's waiting",
          run: () => nav.go({ page: "sheet" }),
        }
      : data.settings.sheet_anyone_link === "Yes"
        ? {
            text: "Anyone with the link can open your sheet — including everything in it. If that is more open than you meant, change it in the sheet's Share settings.",
            action: "Open the sheet page",
            run: () => nav.go({ page: "sheet" }),
          }
        : attention[0]
          ? {
              text: attention[0].text,
              action: attention[0].action,
              run: () => {
                if (attention[0]!.cover) setCoverFor(attention[0]!);
                else if (attention[0]!.open) nav.go(attention[0]!.open as never);
              },
            }
          : null;

  const pace = useMemo(() => paceSeries(data, month, today), [data, month, today]);

  const groups = useMemo(() => {
    // Annual and Non-monthly are one group (C78): one row, titled
    // "Non-Monthly/Annual", carrying both kinds' lines. Its monthly
    // total is the two old groups' totals added — $133 + $260 = $393
    // in the made-up household — because the lines themselves never
    // changed, only the grouping did.
    const defs: { label: string; kind: Kind; kinds: Kind[]; tileName: string }[] = [
      { label: "Everyday", kind: "everyday", kinds: ["everyday"], tileName: "Groceries" },
      { label: "Monthly bills", kind: "bill", kinds: ["bill"], tileName: "Bills" },
      { label: "Non-Monthly/Annual", kind: "annual", kinds: ["annual", "irregular"], tileName: "Car costs" },
      { label: "Saving", kind: "saving", kinds: ["saving"], tileName: "Saving" },
    ];
    return defs.map((d) => {
      const lines = summary.lines.filter((l) => d.kinds.includes(l.kind));
      // The Annual part is planned by the year, so a monthly "spent of
      // available" figure misleads (it read "$0 of $600"). The merged
      // row shows this month's set-aside instead — the month's planned
      // total across the group — and its bar tracks how much of the
      // Annual part's year has been allocated through this month.
      let aside: number | null = null;
      let asidePct = 0;
      const annualLines = lines.filter((l) => l.kind === "annual");
      if (annualLines.length > 0) {
        aside = lines.reduce((s, l) => s + l.planned, 0);
        let allocated = 0;
        let yearly = 0;
        const monthIdx = Number(month.slice(5, 7)) - 1;
        for (const l of annualLines) {
          const cat = data.categories.find((c) => c.categoryId === l.id);
          if (!cat) continue;
          const plan = annualPlanFor(data, cat, month.slice(0, 4), txns);
          allocated += plan.allocations.slice(0, monthIdx + 1).reduce((s, v) => s + v, 0);
          yearly += l.yearlyCents ?? 0;
        }
        asidePct = yearly > 0 ? Math.min(100, Math.max(0, (allocated / yearly) * 100)) : 0;
      }
      return {
        ...d,
        // Everyday spending includes the money with no category yet —
        // the same figure the Budget screen's Everyday total shows
        // (its lines plus the "Not sorted yet" row). Without it Home
        // read $1,193 where Budget read $1,245 for the same month.
        spent: lines.reduce((s, l) => s + l.spent, 0) + (d.kind === "everyday" ? summary.uncategorized : 0),
        available: lines.reduce((s, l) => s + l.available, 0),
        over: lines.reduce((s, l) => s + l.spent, 0) + (d.kind === "everyday" ? summary.uncategorized : 0) > lines.reduce((s, l) => s + l.available, 0),
        aside, asidePct,
      };
    }).filter((g) => g.available > 0 || g.spent > 0 || (g.aside ?? 0) > 0);
  }, [summary, data, month, txns]);

  const [y = 1970, m = 1] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const todayDay = month === today.slice(0, 7) ? Number(today.slice(8, 10)) : month < today.slice(0, 7) ? daysInMonth : 0;
  const elapsed = daysInMonth > 0 ? todayDay / daysInMonth : 0;

  const everydayStatus = summary.lines.filter((l) => l.kind === "everyday");
  /** The everyday budget for the pace chart's reference line: the
   *  everyday lines' available (budget + carried in), the same total
   *  the Budget card's Everyday row shows as "of $X". */
  const everydayBudget = everydayStatus.reduce((s, l) => s + l.available, 0);
  // The pill judges the everyday total only (everydayLeft — bill and
  // non-monthly overspend never nets into it): "Over" only when the
  // everyday total itself is over by a real dollar. A fast pace warns.
  const pacePill = isOver(summary.everydayLeft)
    ? { tone: "error" as const, text: "Over" }
    : everydayStatus.some((l) => l.status === "fast")
      ? { tone: "warning" as const, text: "Spending fast" }
      : { tone: "primary" as const, text: "On pace" };

  const reviewOpen = data.reviewItems.filter((r) => r.status === "open");
  const nw = useMemo(() => netWorthForMonth(data, month), [data, month]);
  // C104: the same net worth in the second currency, when one is set.
  const secondCcy = secondCurrencyOf(data);
  const nwSecond = secondCcy !== ""
    ? convertBetweenCents(data, Math.round(nw.total * 100), mainCurrencyOf(data), secondCcy, month)
    : null;
  // The change pill reads the same shared series the chart draws: this
  // month's point against the previous month's, like-for-like (C45) —
  // only accounts present at both points are compared, so an account
  // added this month does not read as a gain.
  const nwChange = useMemo(() => {
    const series = netWorthSeries(data, month);
    const last = series[series.length - 1];
    const prev = series[series.length - 2];
    return last && prev ? netWorthLikeForLikeChangeCents(data, month, prev, last) : null;
  }, [data, month]);

  const goals = useMemo(() => {
    const entries = goalEntriesMain(data);
    const links = goalLinks(data);
    const balances = accountBalancesMain(data, month);
    return data.goals.filter((g) => g.status === "active").map((g) => {
      const saved = goalSaved(g.goalId, entries, links, balances);
      const target = goalTargetMainCents(data, g);
      return { id: g.goalId, name: g.name, saved, target, pct: target > 0 ? Math.min(100, Math.round((saved / target) * 100)) : 0 };
    });
  }, [data]);
  const goalsSavedTotal = goals.reduce((s, g) => s + g.saved, 0);

  const upcoming = useMemo(
    () => billViews(data, today).filter((b) => !b.paid && b.due >= today && b.due <= addDays(today, 14)).slice(0, 3),
    [data, today],
  );
  const upcomingTotal = upcoming.reduce((s, b) => s + b.amount, 0);

  const splitParents = useMemo(() => {
    const s = new Set<string>();
    for (const t of data.transactions) if (t.splitParentId && !t.deletedAt) s.add(t.splitParentId);
    return s;
  }, [data]);
  const catById = useMemo(() => new Map(data.categories.map((c) => [c.categoryId, c])), [data]);
  const recent = useMemo(
    () => data.transactions.filter((t) => !t.deletedAt && !t.isTransfer && !splitParents.has(t.txnId)).slice(0, 4),
    [data, splitParents],
  );

  const dateLine = new Date(`${today}T12:00:00`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  // The everyday card's number is the everyday-only left; a bill or
  // non-monthly category that is over is named separately, underneath.
  // C131: money promised to a switched-on item inside an everyday
  // category (Yoga, due on the 28th) is not free to spend — it is held
  // back from this card's figure and from the amount a day, while the
  // category's own row on Budget still shows its full left.
  const holdback = useMemo(() => {
    const kindById = new Map(data.categories.map((c) => [c.categoryId, kindOf(c)]));
    const txnsByCategory = new Map<string, { merchant: string; amount: number; date: string }[]>();
    for (const t of data.transactions) {
      if (t.deletedAt || t.isTransfer || t.isSplitChild || !t.date.startsWith(month)) continue;
      const list = txnsByCategory.get(t.categoryId) ?? [];
      list.push({ merchant: t.merchant, amount: toCents(t.amount), date: t.date });
      txnsByCategory.set(t.categoryId, list);
    }
    const leftByCategory = new Map(summary.lines.map((l) => [l.id, l.left]));
    return promisedHoldback({
      items: itemsForTotals(data, month, mainCurrencyOf(data)),
      kindById, txnsByCategory, leftByCategory,
      recurring: data.recurring, month,
    });
  }, [data, month, summary]);
  const left = summary.everydayLeft - holdback.total;
  const perDay = summary.daysLeft > 0 ? Math.max(0, Math.floor(Math.max(0, left) / summary.daysLeft)) : 0;
  const overFirst = summary.overLines[0];
  const overNote = overFirst ? `${overFirst.name} is ${formatMoney(overFirst.over)} over.` : "";

  const doCover = async (moves: { from: CategoryLine; cents: number }[], to: CategoryLine) => {
    const total = moves.reduce((s, mm) => s + mm.cents, 0);
    const label = moves.length === 1
      ? `Moved ${formatMoney(total)} from ${moves[0]!.from.name} to ${to.name}.`
      : `Moved ${formatMoney(total)} from ${moves.length} categories to ${to.name}.`;
    await act(() => api.moveBudget({
      month,
      moves: moves.map((mm) => ({ from: mm.from.id, to: to.id, cents: mm.cents })),
    }), {
      undoToast: label,
      optimistic: (d) => patchMoves(d, month, moves.map((mm) => ({ from: mm.from.id, to: to.id, cents: mm.cents }))),
    });
    setCoverFor(null);
  };

  return (
    <>
      {/* Header — desktop row, phone stacked (the shell draws the bars). */}
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-baseline gap-3">
          <h1 className="t-headline-lg text-on-surface">Home</h1>
          <span className="t-body-sm hidden text-on-surface-muted min-[900px]:inline">{dateLine}</span>
          <span className="t-body-sm text-on-surface-muted min-[900px]:hidden">{new Date(`${month}-02T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" })}</span>
        </div>
        <div className="hidden items-center gap-2.5 min-[900px]:flex">
          <OutlineButton onClick={() => nav.go({ page: "budget" })}>{monthName(month)} budget</OutlineButton>
          <PrimaryButton onClick={() => nav.go({ page: "transactions" })}>
            <Plus size={18} aria-hidden /> Add transaction
          </PrimaryButton>
        </div>
      </header>

      {(() => {
        // C99: an extra paycheck coming within two weeks is named on
        // Home, with its real date — never hidden in the budget.
        const extra = nextExtraPaycheck(incomeSources(data), today, 14);
        if (!extra) return null;
        return (
          <section aria-label="Extra paycheck coming" className="card mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 min-[900px]:mt-5 min-[900px]:px-5">
            <p className="t-body min-w-0 text-on-surface">
              Extra paycheck coming {shortDate(extra.date)} — {formatMoney(extra.amountCents)} from {extra.sourceName}.
            </p>
            <button type="button" onClick={() => nav.go({ page: "income" })} className="t-label shrink-0 text-primary hover:underline">
              Give it a place
            </button>
          </section>
        );
      })()}

      {(() => {
        // C139: an evened-out paycheck gets no "extra paycheck coming"
        // notice (nextExtraPaycheck skips it) — instead Home says how
        // the budget's counting stands against the real paydays.
        const evened = incomeSources(data).filter((s) => isEvenedOut(s));
        if (evened.length === 0) return null;
        return (
          <section aria-label="Pay evened out" className="card mt-4 px-4 py-3 min-[900px]:mt-5 min-[900px]:px-5">
            {evened.map((s) => {
              const diff = countedVsArrived(s, today);
              return (
                <p key={s.id} className="t-body text-on-surface">
                  {s.name}&apos;s pay is evened out over the year — so far the budget is {diff === 0 ? "exactly even with the real paydays" : `${formatMoney(Math.abs(diff))} ${diff > 0 ? "ahead of" : "behind"} the real paydays`}.
                </p>
              );
            })}
          </section>
        );
      })()}

      {alert && (
        <section aria-label="Needs attention" className="card mt-4 flex items-start gap-3 px-4 py-3 min-[900px]:mt-5 min-[900px]:px-5 min-[900px]:py-3.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-warning-container text-on-warning-container">
            <TriangleAlert size={20} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="t-body text-on-surface">{alert.text}</p>
            <button type="button" onClick={alert.run} className="t-label mt-1 text-primary hover:underline">
              {alert.action}
            </button>
          </div>
        </section>
      )}

      <div ref={homeGridRef} className="mt-3 flex flex-col gap-3 min-[900px]:mt-5 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
        {/* Left column */}
        <div className="contents min-[900px]:col-span-7 min-[900px]:flex min-[900px]:flex-col min-[900px]:gap-5">
          {/* Everyday spending */}
          <article className="card order-1 flex flex-col gap-4 p-4 min-[900px]:p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <p className="t-body text-on-surface-muted">
                  <span className="hidden min-[900px]:inline">Left for everyday spending</span>
                  <span className="min-[900px]:hidden">Everyday spending</span>
                </p>
                <div className="flex items-baseline gap-2.5">
                  <span className={`t-display num ${left === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                    {isOver(summary.everydayLeft) ? `${formatMoney(-summary.everydayLeft)} over` : <>{formatMoney(Math.max(0, left))}<span className="min-[900px]:hidden"> left</span></>}
                  </span>
                  <span className="t-body hidden text-on-surface-muted min-[900px]:inline">
                    {left > 0 ? `about ${formatMoney(perDay)} a day` : isOver(summary.everydayLeft) ? "covered from another part of the budget" : ""}
                    {overNote && !isOver(summary.everydayLeft) ? ` ${overNote}` : ""}
                  </span>
                </div>
                <p className="t-body-sm text-on-surface-muted min-[900px]:hidden">
                  {left > 0 ? `About ${formatMoney(perDay)} a day for ${summary.daysLeft} ${summary.daysLeft === 1 ? "day" : "days"}` : isOver(summary.everydayLeft) ? "Some other part of the budget can cover it." : "Everyday money is used up."}
                  {overNote && !isOver(summary.everydayLeft) ? ` ${overNote}` : ""}
                </p>
                {holdback.entries.map((e) => (
                  <p key={e.itemId} className="t-body-sm text-on-surface-muted">
                    {formatMoney(e.cents)} kept for {e.name}, due {shortDate(e.due)}
                  </p>
                ))}
              </div>
              <span className="min-[900px]:hidden"><Pill tone={pacePill.tone}>{pacePill.text}</Pill></span>
              <div className="hidden items-center gap-4 pt-1 min-[900px]:flex">
                <span className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-muted">
                  <span className="h-0.5 w-3 rounded-full bg-primary" /> Spent so far
                </span>
                <span className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-muted">
                  <span className="h-0.5 w-3 border-t border-dashed border-on-surface-subtle" /> Budget
                </span>
                {pace.usual && (
                  <span className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-subtle">
                    <span className="h-0.5 w-3 border-t border-dashed border-on-surface-subtle" /> Usual
                  </span>
                )}
              </div>
            </div>
            <div className="w-full pt-1">
              <PaceChart pace={pace} month={month} budget={everydayBudget} />
            </div>
            {summary.uncategorized > 0 && (
              <p className="t-body-sm text-on-surface-muted">
                {formatMoney(summary.uncategorized)} of that spending has no category yet. It counts until you file it.{" "}
                <button type="button" onClick={() => nav.go({ page: "review" })} className="t-label text-primary hover:underline">Sort it now</button>
              </p>
            )}
          </article>

          {/* Budget groups */}
          <article className="card order-3 flex flex-col gap-4 p-4 min-[900px]:p-5">
            <header className="flex items-center justify-between">
              <h2 className="t-title text-on-surface">Budget</h2>
              <button type="button" onClick={() => nav.go({ page: "budget" })} className="t-label min-h-8 text-primary hover:underline">
                <span className="hidden min-[900px]:inline">Open budget</span>
                <span className="min-[900px]:hidden">See all</span>
              </button>
            </header>
            <div className="flex flex-col gap-3.5">
              {groups.map((g) => {
                const pct = g.aside !== null
                  ? g.asidePct
                  : g.available > 0 ? Math.min(100, Math.max(0, (g.spent / g.available) * 100)) : g.spent > 0 ? 100 : 0;
                return (
                  <div key={g.kind} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <CatTile name={g.tileName} kind={g.kind} />
                        <span className="t-body-strong text-on-surface">{g.label}</span>
                      </div>
                      {g.aside !== null ? (
                        <div className="num flex items-baseline gap-2">
                          <span className={`t-body ${g.aside === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(g.aside)}</span>
                          <span className="t-body-sm text-on-surface-subtle">set aside this month</span>
                        </div>
                      ) : (
                        <div className="num flex items-center gap-2">
                          <span className={`t-body ${g.spent === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(g.spent)}</span>
                          <span className="t-body-sm text-on-surface-subtle">of {formatMoney(g.available)}</span>
                        </div>
                      )}
                    </div>
                    <div className="relative h-2 w-full overflow-visible rounded-full bg-surface-muted">
                      <div className={`h-full rounded-full ${g.aside === null && g.over ? "bg-error" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                      {todayDay > 0 && (
                        <span aria-hidden className="absolute -top-0.5 h-3 w-0.5 bg-on-surface-muted" style={{ left: `${elapsed * 100}%` }} title="Today" />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </article>

          {/* Recent transactions — the rows run the card's full width,
              edge to edge, like the account rows on Accounts. */}
          <article className="card order-6 flex flex-col gap-1 overflow-hidden py-4 min-[900px]:order-3 min-[900px]:py-5">
            <header className="flex items-center justify-between px-4 min-[900px]:px-5">
              <h2 className="t-title text-on-surface">Recent transactions</h2>
              <button type="button" onClick={() => nav.go({ page: "transactions" })} className="t-label min-h-8 text-primary hover:underline">
                <span className="hidden min-[900px]:inline">See all</span>
                <span className="min-[900px]:hidden">All</span>
              </button>
            </header>
            {recent.length === 0 ? (
              <p className="t-body px-4 text-on-surface-muted min-[900px]:px-5">No purchases yet this month.</p>
            ) : (
              <div className="divide-y divide-outline-variant">
                {recent.map((t) => {
                  const cat = t.categoryId ? catById.get(t.categoryId) : undefined;
                  const cents = toCents(t.amount);
                  return (
                    <div
                      key={t.txnId}
                      role="button"
                      tabIndex={0}
                      aria-label={`${t.merchant || "Purchase"}, ${formatMoney(-cents, { plus: true, cents: true })} — see the purchase`}
                      onClick={() => nav.go({ page: "transaction", id: t.txnId })}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); nav.go({ page: "transaction", id: t.txnId }); }
                      }}
                      className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-subtle min-[900px]:px-5"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <ShopCircle name={t.merchant || "Purchase"} />
                        <span className="min-w-0">
                          {t.merchant ? (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); nav.go({ page: "merchant", name: t.merchant }); }}
                              aria-label={`See everything from ${t.merchant}`}
                              className="t-body-strong block max-w-full truncate text-left text-on-surface hover:underline"
                            >
                              {t.merchant}
                            </button>
                          ) : (
                            <span className="t-body-strong block truncate text-on-surface">Purchase</span>
                          )}
                          <span className="t-label-sm block truncate text-on-surface-subtle">{cap(whenText(t.date, today))} · {t.accountName}</span>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-4">
                        {cat ? (
                          <span className="t-body-sm hidden items-center gap-1.5 text-on-surface-muted min-[500px]:inline-flex">
                            <CatTile name={cat.name} kind={kindOf(cat)} size={20} iconSize={13} />
                            {cat.name}
                          </span>
                        ) : (
                          <span className="t-body-sm hidden text-on-surface-subtle min-[500px]:inline">No category yet</span>
                        )}
                        <span className={`t-body-strong num w-16 text-right ${cents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                          {formatMoney(-cents, { plus: true, cents: true })}
                        </span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </article>
        </div>

        {/* Right column */}
        <div className="contents min-[900px]:col-span-5 min-[900px]:flex min-[900px]:flex-col min-[900px]:gap-5">
          {/* Purchases to check */}
          {reviewOpen.length > 0 && (
            <article className="card order-2 flex items-center justify-between gap-4 p-4 min-[900px]:order-1 min-[900px]:p-5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control bg-warning-container text-on-warning-container min-[900px]:bg-primary-container min-[900px]:text-primary">
                  <ClipboardCheck size={20} aria-hidden />
                </span>
                <div className="min-w-0">
                  {/* C127 point 4: these lines wrap — they are never
                      cut off with "…" ("1 purchase t…", "Confirm
                      catego…") however narrow the card gets. */}
                  <h2 className="t-title break-words text-on-surface">
                    {reviewOpen.length} {reviewOpen.length === 1 ? "purchase" : "purchases"} to check
                  </h2>
                  <p className="t-body-sm break-words text-on-surface-muted">
                    <span className="hidden min-[900px]:inline">Confirm categories and splits</span>
                    <span className="min-[900px]:hidden">
                      {reviewOpen[0]?.merchant || "A purchase"}{reviewOpen.length > 1 ? ` & ${reviewOpen.length - 1} others` : ""}
                    </span>
                  </p>
                </div>
              </div>
              <PrimaryButton className="shrink-0" onClick={() => nav.go({ page: "review" })}>Review</PrimaryButton>
            </article>
          )}

          {/* Net worth */}
          <article className="card order-4 flex flex-col gap-3 p-4 min-[900px]:order-2 min-[900px]:p-5">
            <header className="flex items-start justify-between gap-3">
              <div>
                <p className="t-body text-on-surface-muted">Net worth</p>
                <div className="mt-0.5 flex items-baseline gap-2.5">
                  <span className="t-display num text-on-surface">{formatMoney(Math.round(nw.total * 100))}</span>
                  {nwChange != null && nwChange !== 0 && (
                    <Pill tone={nwChange > 0 ? "primary" : "error"}>{formatMoney(nwChange, { plus: true })}</Pill>
                  )}
                </div>
                {secondCcy !== "" && nwSecond != null && (
                  <p className="t-body-sm text-on-surface-muted">{formatMoneyCcy(nwSecond, secondCcy)} in {secondCcy}</p>
                )}
                {nw.unpriced.map((u) => (
                  <p key={u.currency} className="t-body-sm text-on-surface-muted">
                    {formatMoneyCcy(u.cents, u.currency)} in {u.currency} is not in this total — no exchange rate for {u.currency}.
                  </p>
                ))}
              </div>
              <button type="button" onClick={() => nav.go({ page: "reports", tab: "networth" })} className="t-label min-h-8 text-primary hover:underline">Net worth report</button>
            </header>
            <div className="w-full pt-1">
              <NetWorthChart data={data} month={month} />
            </div>
          </article>

          {/* Goals + Upcoming bills: one card on phones, two on desktop. */}
          <div className="card order-5 flex flex-col gap-3 p-4 min-[900px]:contents">
            <article className="flex flex-col gap-3.5 min-[900px]:order-3 min-[900px]:rounded-card min-[900px]:border min-[900px]:border-outline-variant min-[900px]:bg-surface min-[900px]:p-5 min-[900px]:shadow-[0_1px_2px_rgba(24,24,23,0.04)]">
              <header className="flex items-center justify-between">
                <h2 className="t-title text-on-surface">Goals</h2>
                <span className="t-body-sm num text-on-surface-muted">{formatMoney(goalsSavedTotal)} saved</span>
              </header>
              {goals.length === 0 ? (
                <p className="t-body text-on-surface-muted">No goals yet.</p>
              ) : (
                <div className="flex flex-col gap-3.5">
                  {goals.slice(0, 3).map((g) => (
                    <button key={g.id} type="button" onClick={() => nav.go({ page: "goal", id: g.id })} className="flex flex-col gap-1.5 text-left">
                      {/* C127 point 4: when the page is tight (measured,
                          above), the amount drops to its own second
                          line — the goal's name never touches it. */}
                      <span className={goalStack ? "flex flex-col items-start gap-1" : "flex items-center justify-between"}>
                        <span className="flex items-center gap-2.5">
                          <CatTile name={g.name} kind="saving" />
                          <span className="t-body-strong text-on-surface">{g.name}</span>
                        </span>
                        <span className={`num flex items-center gap-2 ${goalStack ? "pl-[42px]" : ""}`}>
                          <span className="t-body-sm text-on-surface-muted">
                            {formatMoney(g.saved)}{g.target > 0 ? ` / ${formatMoney(g.target)}` : ""}
                          </span>
                          {g.target > 0 && <span className="t-label text-primary">{g.pct}%</span>}
                        </span>
                      </span>
                      {g.target > 0 && (
                        <span className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                          <span className="block h-full rounded-full bg-primary" style={{ width: `${g.pct}%` }} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => nav.go({ page: "goals" })} className="t-label min-h-8 self-start text-primary hover:underline">See all goals</button>
            </article>

            <article className="flex flex-col gap-3 border-t border-outline-variant pt-3 min-[900px]:order-4 min-[900px]:rounded-card min-[900px]:border min-[900px]:border-outline-variant min-[900px]:bg-surface min-[900px]:p-5 min-[900px]:shadow-[0_1px_2px_rgba(24,24,23,0.04)]">
              <header className="flex items-center justify-between">
                <h2 className="t-title text-on-surface">Coming up</h2>
                {upcoming.length > 0 && <span className="t-body-sm num text-on-surface-muted">{formatMoney(upcomingTotal)} due</span>}
              </header>
              {upcoming.length === 0 ? (
                <p className="t-body text-on-surface-muted">No recurring charges due in the next two weeks.</p>
              ) : (
                <div className="divide-y divide-outline-variant">
                  {upcoming.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="flex items-center gap-2.5">
                        <CatTile name={b.name} kind="bill" size={28} iconSize={16} />
                        <span>
                          <span className="t-body-strong block text-on-surface">{b.name}</span>
                          <span className="t-label-sm block text-on-surface-subtle">{cap(whenText(b.due, today))}{b.isItem && b.categoryName ? ` · ${b.categoryName}` : ""}</span>
                        </span>
                      </span>
                      <span className={`t-body-strong num ${b.amount === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(b.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" onClick={() => nav.go({ page: "bills" })} className="t-label min-h-8 self-start text-primary hover:underline">See Recurring</button>
            </article>
          </div>
        </div>
      </div>

      <Sheet title={coverFor ? `Cover ${coverFor.cover?.to.name ?? ""}` : "Cover"} open={coverFor !== null} onClose={() => setCoverFor(null)}>
        {coverFor?.cover && (
          <CoverSheet
            key={coverFor.id}
            to={coverFor.cover.to}
            lines={summary.lines}
            onSave={(moves) => void doCover(moves, coverFor.cover!.to)}
            onClose={() => setCoverFor(null)}
          />
        )}
      </Sheet>
    </>
  );
}

/** Part 5.3 + guide 4.10: cover from one category or a bit from each. The
 *  everyday category with the most left is suggested first; bills and
 *  saving categories sit under "More choices", with what it costs them
 *  said out loud. Everything saves as one action with one Undo. */
function CoverSheet({ to, lines, onSave, onClose }: {
  to: CategoryLine;
  lines: CategoryLine[];
  onSave: (moves: { from: CategoryLine; cents: number }[]) => void;
  onClose: () => void;
}) {
  const need = -to.left;
  const everyday = lines
    .filter((l) => l.id !== to.id && l.kind === "everyday" && l.left > 0)
    .sort((a, b) => b.left - a.left);
  const others = lines
    .filter((l) => l.id !== to.id && l.kind !== "everyday" && l.kind !== "income" && l.kind !== "transfer" && l.left > 0)
    .sort((a, b) => b.left - a.left);
  const splitAcross = (pool: CategoryLine[]) => {
    let left = need;
    const next: Record<string, string> = {};
    for (const l of pool) {
      const take = Math.min(l.left, left);
      if (take > 0) { next[l.id] = String(take / 100); left -= take; }
    }
    return next;
  };
  const [amounts, setAmounts] = useState<Record<string, string>>(() => splitAcross(everyday));
  const [showMore, setShowMore] = useState(false);
  const chosen = [...everyday, ...(showMore ? others : [])]
    .map((l) => ({ from: l, cents: Math.round((Number(amounts[l.id] ?? "") || 0) * 100) }))
    .filter((mm) => mm.cents > 0);
  const total = chosen.reduce((s, mm) => s + mm.cents, 0);
  const overSource = chosen.find((mm) => mm.cents > mm.from.left);

  return (
    <div>
      <p>
        {to.name} went <span className="num font-semibold">{formatMoney(need)}</span> over. Where should it come from?
        Moving money changes this month's plan. It doesn't move money in the bank.
      </p>
      <ul className="mt-3">
        {everyday.map((l) => (
          <li key={l.id} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
            <span>{l.name} <span className="num text-sm text-[var(--ink-2)]">{formatMoney(l.left)} left</span></span>
            <input
              aria-label={`Amount from ${l.name}`}
              inputMode="decimal"
              className="num w-24 rounded-lg bg-[var(--wash)] px-3 py-2 text-right"
              value={amounts[l.id] ?? ""}
              onChange={(e) => setAmounts((a) => ({ ...a, [l.id]: e.target.value }))}
            />
          </li>
        ))}
      </ul>
      {everyday.length > 1 && (
        <div className="mt-3">
          <button type="button" className="t-label min-h-8 text-primary hover:underline" onClick={() => setAmounts(splitAcross(everyday))}>A bit from each</button>
        </div>
      )}
      {others.length > 0 && !showMore && (
        <div className="mt-3">
          <button type="button" className="t-label min-h-8 text-primary hover:underline" onClick={() => setShowMore(true)}>More choices</button>
        </div>
      )}
      {showMore && (
        <ul className="mt-1">
          {others.map((l) => (
            <li key={l.id} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
              <span>
                {l.name} <span className="num text-sm text-[var(--ink-2)]">{formatMoney(l.left)} left</span>
                <span className="block text-sm text-[var(--ink-2)]">This lowers {l.name} this month.</span>
              </span>
              <input
                aria-label={`Amount from ${l.name}`}
                inputMode="decimal"
                className="num w-24 rounded-lg bg-[var(--wash)] px-3 py-2 text-right"
                value={amounts[l.id] ?? ""}
                onChange={(e) => setAmounts((a) => ({ ...a, [l.id]: e.target.value }))}
              />
            </li>
          ))}
        </ul>
      )}
      {overSource && (
        <p role="alert" className="mt-2 text-[var(--over)]">{overSource.from.name} only has {formatMoney(overSource.from.left)} left.</p>
      )}
      {!overSource && total !== need && (
        <p className="mt-2 text-[var(--ink-2)]">
          {total < need ? `${formatMoney(need - total)} still to find.` : `${formatMoney(total - need)} more than needed — trim one.`}
        </p>
      )}
      <div className="mt-5 flex gap-3">
        <Button look="main" disabled={!!overSource || total !== need} onClick={() => onSave(chosen)}>
          Move {formatMoney(need)}
        </Button>
        <Button onClick={onClose}>Not now</Button>
      </div>
    </div>
  );
}
