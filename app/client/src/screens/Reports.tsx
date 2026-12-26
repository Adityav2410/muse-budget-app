import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { useData, useMonth } from "../data";
import { useNav } from "../nav";
import { csvCell, downloadText } from "../ui";
import { CatTile, GroupTile, OutlineButton, ViewBySwitch, YEAR_GROUPS, categoryColor, trendColorMap } from "../design";
import { groupIdOf, groupsOf, useViewBy } from "../groups";
import { formatMoney, isOver, summarizeMonth, toCents, type Kind } from "../money";
import {
  allTxns, annualFigures, annualInfoOf, kindOf, monthCategories, monthFlow,
  netWorthForMonth, netWorthHistory, spentByMonthCents,
} from "../adapter";
import { annualYearStats, monthNameOf } from "../annual";
import { addMonths, monthLabel, monthName } from "../say";
import { ChartFrame, ChartReadoutBox, changeText, nearestIndex, readoutText, type Readout } from "../chart-readout";
import { NetWorthReport } from "./NetWorthReport";

type Report = "spending" | "cashflow" | "trends" | "year" | "networth";

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthShort = (m: string) => MONTH_SHORT[Number(m.slice(5, 7)) - 1] ?? "";

export function Reports({ initialTab }: { initialTab?: Report } = {}) {
  const data = useData();
  const { month, today } = useMonth();
  const nav = useNav();
  const [report, setReport] = useState<Report>(initialTab ?? "spending");
  const year = month.slice(0, 4);
  const byId = useMemo(() => new Map(data.categories.map((c) => [c.categoryId, c])), [data]);

  const nameOf = (id: string) => (id ? byId.get(id)?.name ?? "No category" : "No category");
  const kindOfId = (id: string): Kind => {
    const c = id ? byId.get(id) : undefined;
    return c ? kindOf(c) : "everyday";
  };
  const spending = useMemo(
    () => [...monthFlow(data, month).byCategory.entries()].map(([id, cents]) => ({ id, name: nameOf(id), kind: kindOfId(id), cents })).sort((a, b) => b.cents - a.cents),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, month, byId],
  );
  const spendingTotal = spending.reduce((s, x) => s + Math.max(0, x.cents), 0);

  // C141: the Spending report starts on Group — the ring has one
  // slice per group (fewer, larger), in the group's own colour, and
  // tapping a group opens its categories. The Type view is the ring
  // as it always was, one slice per category. The totals are the
  // same rows summed two ways, so they agree to the cent.
  const [spendingView, setSpendingView] = useViewBy("spending");
  const [drillGroup, setDrillGroup] = useState<string | null>(null);
  const groupOfId = (id: string): string => {
    const c = id ? byId.get(id) : undefined;
    return c ? groupIdOf(data, c) : "other";
  };
  const spendingByGroup = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of spending) map.set(groupOfId(s.id), (map.get(groupOfId(s.id)) ?? 0) + s.cents);
    const groups = groupsOf(data);
    return [...map.entries()]
      .map(([gid, cents]) => ({
        id: gid,
        name: groups.find((g) => g.id === gid)?.name ?? "Other",
        kind: "everyday" as Kind,
        cents,
        color: groups.find((g) => g.id === gid)?.color ?? "#73736E",
      }))
      .sort((a, b) => b.cents - a.cents);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spending, data, byId]);
  const drillRows = drillGroup ? spending.filter((s) => groupOfId(s.id) === drillGroup) : [];
  const drillName = drillGroup ? (groupsOf(data).find((g) => g.id === drillGroup)?.name ?? "Other") : "";

  const monthsBack = useMemo(() => {
    const out: string[] = [];
    for (let i = 11; i >= 0; i--) out.push(addMonths(month, -i));
    return out;
  }, [month]);

  const flows = useMemo(() => monthsBack.map((m) => ({ month: m, ...monthFlow(data, m) })), [data, monthsBack]);
  const flow = flows.map((f) => ({ month: f.month, inn: f.cameIn, out: f.wentOut, net: f.cameIn - f.wentOut }));

  const yearRows = useMemo(() => {
    const map = new Map<string, number[]>();
    for (let i = 0; i < 12; i++) {
      for (const [id, cents] of monthFlow(data, `${year}-${String(i + 1).padStart(2, "0")}`).byCategory) {
        const months = map.get(id) ?? (Array(12).fill(0) as number[]);
        months[i] = cents;
        map.set(id, months);
      }
    }
    return [...map.entries()].map(([id, months]) => ({ id, name: nameOf(id), kind: kindOfId(id), months, total: months.reduce((t, v) => t + v, 0) })).sort((a, b) => b.total - a.total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, year, byId]);

  const nw = useMemo(() => netWorthForMonth(data, month), [data, month]);

  // The merged Non-Monthly/Annual group (phase 3, merged in C78): its
  // year-planned categories' saved and spent are separate totals and
  // are never added together — set-aside money is not spending. The
  // figures come from the one shared annualFigures (C75), so a
  // month-entered category shows the sum of its months here too.
  const annualRows = useMemo(() => {
    const txns = allTxns(data);
    return data.categories
      .filter((c) => c.active && annualInfoOf(c))
      .map((c) => {
        const fig = annualFigures(data, c, year, txns)!;
        const stats = annualYearStats(fig.info, spentByMonthCents(data, c.categoryId, year, txns), Number(month.slice(5, 7)));
        return { cat: c, info: fig.info, stats };
      });
  }, [data, month, year]);
  const annualSavedTotal = annualRows.filter((r) => r.info.annualType === "once").reduce((s, r) => s + r.stats.saved, 0);
  const annualSpentTotal = annualRows.reduce((s, r) => s + r.stats.spentYtd, 0);

  const download = () => {
    if (report === "spending") {
      downloadText(`spending-${month}.csv`, ["Category,Spent", ...spending.map((s) => `${csvCell(s.name)},${(s.cents / 100).toFixed(2)}`)].join("\n"));
    } else if (report === "cashflow") {
      downloadText(`cash-flow.csv`, ["Month,In,Out,Difference", ...flow.map((f) => `${f.month},${(f.inn / 100).toFixed(2)},${(f.out / 100).toFixed(2)},${(f.net / 100).toFixed(2)}`)].join("\n"));
    } else if (report === "year") {
      downloadText(`year-${year}.csv`, [`Category,${MONTH_SHORT.join(",")},Total`, ...yearRows.map((r) => `${csvCell(r.name)},${r.months.map((v) => (v / 100).toFixed(2)).join(",")},${(r.total / 100).toFixed(2)}`)].join("\n"));
    } else if (report === "networth") {
      // Amounts in each account's own currency are never mixed into
      // this export: the year table is in the main currency, like the
      // screen (C133 point 8 — every export uses the right currency).
      const hist = netWorthHistory(data, month);
      const byYear = new Map<string, (typeof hist)[number]>();
      for (const p of hist) byYear.set(p.month.slice(0, 4), p);
      const rows = [...byYear.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      downloadText(`net-worth-by-year.csv`, [
        "Year,Assets,Debts,Net worth,Change,Percent",
        ...rows.map(([y, p], i) => {
          const prev = i > 0 ? rows[i - 1]![1] : undefined;
          const change = prev ? p.totalCents - prev.totalCents : 0;
          const pct = prev && prev.totalCents !== 0 ? ((change / Math.abs(prev.totalCents)) * 100).toFixed(1) : "";
          return `${y},${(p.assetsCents / 100).toFixed(2)},${(p.debtsCents / 100).toFixed(2)},${(p.totalCents / 100).toFixed(2)},${prev ? (change / 100).toFixed(2) : ""},${pct}`;
        }),
      ].join("\n"));
    }
  };

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3 min-[900px]:gap-5">
          <button type="button" onClick={nav.back} aria-label="Back" className="flex h-9 w-9 items-center justify-center rounded-control text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface min-[900px]:hidden">
            <ChevronLeft size={20} aria-hidden />
          </button>
          <h1 className="t-headline-lg text-on-surface">Reports</h1>
          {/* C133 point 5: five tabs now — the strip scrolls sideways
              inside itself on a phone, the page never scrolls. */}
          <div className="min-w-0 max-w-full overflow-x-auto">
            <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5 whitespace-nowrap" role="tablist" aria-label="Choose a report">
              {([["spending", "Spending"], ["cashflow", "Cash flow"], ["trends", "Trends"], ["year", "Year"], ["networth", "Net worth"]] as [Report, string][]).map(([r, label]) => (
                <button
                  key={r} type="button" role="tab" aria-selected={report === r} onClick={() => setReport(r)}
                  className={`rounded-sm px-3 py-1.5 ${report === r ? "t-label bg-surface text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "t-body-sm text-on-surface-muted transition-colors hover:text-on-surface"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {report !== "trends" && (
          <OutlineButton onClick={download}>
            <Download size={18} aria-hidden className="text-on-surface-muted" /> Export CSV
          </OutlineButton>
        )}
      </header>

      {report === "spending" && (
        <>
          <section className="card mt-4 flex flex-col gap-5 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label={`Spending in ${monthName(month)}`}>
            <header className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="t-title text-on-surface">
                {spendingView === "group"
                  ? drillGroup ? `${monthName(month)} · ${drillName}` : `${monthName(month)} by group`
                  : `${monthName(month)} by category`}
              </h2>
              <span className="flex items-center gap-3">
                <ViewBySwitch value={spendingView} onChange={(v) => { setSpendingView(v); setDrillGroup(null); }} />
                <span className="t-body-sm num text-on-surface-muted">{formatMoney(spendingTotal)} total</span>
              </span>
            </header>
            {spending.length === 0 ? (
              <p className="t-body text-on-surface-muted">Nothing spent this month.</p>
            ) : spendingView === "group" && !drillGroup ? (
              <>
                {/* C141 point 2: one slice per group, in the group's
                    colour — fewer, larger slices. A tap on a group
                    opens its categories below. */}
                <div className="flex items-center justify-center py-1">
                  <Donut rows={spendingByGroup} total={spendingTotal} monthLabel={monthLabel(month)} />
                </div>
                <div className="divide-y divide-outline-variant">
                  {spendingByGroup.map((s) => {
                    const pct = spendingTotal > 0 ? Math.round((Math.max(0, s.cents) / spendingTotal) * 100) : 0;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setDrillGroup(s.id)}
                        aria-label={`${s.name}, ${formatMoney(s.cents)} — see its categories`}
                        className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span aria-hidden className="size-4 shrink-0 rounded-sm" style={{ background: s.color }} />
                          <span className="t-body truncate text-on-surface">{s.name}</span>
                        </span>
                        <span className="t-body num flex shrink-0 items-center gap-1 text-on-surface">
                          {formatMoney(s.cents)} <span className="text-on-surface-subtle">· {pct}%</span>
                          <ChevronRight size={16} aria-hidden className="text-on-surface-muted" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-center py-1">
                  <Donut rows={spendingView === "group" ? drillRows : spending} total={spendingView === "group" ? drillRows.reduce((s, x) => s + Math.max(0, x.cents), 0) : spendingTotal} monthLabel={monthLabel(month)} />
                </div>
                {spendingView === "group" && drillGroup && (
                  <button
                    type="button"
                    onClick={() => setDrillGroup(null)}
                    className="t-label inline-flex min-h-9 items-center gap-1 self-start text-primary hover:underline"
                  >
                    <ChevronLeft size={16} aria-hidden /> All groups
                  </button>
                )}
                <div className="divide-y divide-outline-variant">
                  {(spendingView === "group" ? drillRows : spending).map((s) => {
                    const pct = spendingTotal > 0 ? Math.round((Math.max(0, s.cents) / spendingTotal) * 100) : 0;
                    return (
                      <div key={s.id || "none"} className="flex min-h-11 items-center justify-between gap-3 py-2">
                        <span className="flex min-w-0 items-center gap-2.5">
                          {spendingView === "group"
                            ? <GroupTile name={s.name} kind={kindOfId(s.id)} color={groupsOf(data).find((g) => g.id === groupOfId(s.id))?.color ?? "#73736E"} shadeIndex={drillRows.findIndex((d) => d.id === s.id)} size={28} iconSize={16} />
                            : <CatTile name={s.name} kind={kindOfId(s.id)} size={28} iconSize={16} />}
                          <span className="t-body truncate text-on-surface">{s.name}</span>
                        </span>
                        <span className="t-body num shrink-0 text-on-surface">{formatMoney(s.cents)} <span className="text-on-surface-subtle">· {pct}%</span></span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            <p className="t-body-sm text-on-surface-muted">
              Net worth today: <span className="num font-bold text-on-surface">{formatMoney(toCents(nw.total))}</span> — worked out the same way as on the Accounts screen.
            </p>
          </section>

          {annualRows.length > 0 && (
            <section className="card mt-4 flex flex-col gap-3 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="Non-Monthly/Annual">
              <h2 className="t-title text-on-surface">Non-Monthly/Annual</h2>
              <div className="divide-y divide-outline-variant">
                {annualRows.map(({ cat, info, stats }) => (
                  <div key={cat.categoryId} className="py-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <CatTile name={cat.name} kind="annual" size={28} iconSize={16} />
                        <span className="t-body-strong truncate text-on-surface">{cat.name}</span>
                      </span>
                      <span className="t-body num shrink-0 text-on-surface">{formatMoney(info.yearlyCents)} / yr</span>
                    </div>
                    <p className="t-body-sm num mt-1 text-on-surface-muted">
                      {info.annualType === "once"
                        ? <>{formatMoney(stats.saved)} of {formatMoney(info.yearlyCents)} saved · {formatMoney(stats.toGo)} to go · due {monthNameOf(info.dueMonth ?? 1)} · {formatMoney(stats.spentYtd)} paid this year</>
                        : <>{formatMoney(stats.spentYtd)} spent this year · {formatMoney(Math.max(0, stats.leftForYear))} left for the year</>}
                    </p>
                  </div>
                ))}
              </div>
              <p className="t-body-sm num text-on-surface-muted">
                Saved so far: <span className="font-bold text-on-surface">{formatMoney(annualSavedTotal)}</span>
                {" "}· Spent this year: <span className="font-bold text-on-surface">{formatMoney(annualSpentTotal)}</span>
                {" "}— saved money is set aside, not spent, so the two are never added together.
              </p>
            </section>
          )}
        </>
      )}

      {report === "cashflow" && (
        <section className="card mt-4 flex flex-col gap-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="Cash flow, last 12 months">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="t-title text-on-surface">Cash flow, last 12 months</h2>
            <span className="flex items-center gap-4">
              <span className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-muted"><span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Money in</span>
              <span className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-muted"><span className="h-2.5 w-2.5 rounded-sm bg-on-surface-subtle" /> Money out</span>
            </span>
          </header>
          <CashFlowChart flow={flow} currentMonth={today.slice(0, 7)} />
          <div className="divide-y divide-outline-variant">
            {flow.map((f) => (
              <div key={f.month} className="flex min-h-10 items-center gap-3 py-1.5">
                <span className="t-body min-w-0 flex-1 whitespace-nowrap text-on-surface">{monthName(f.month)}</span>
                <span className="t-body-sm num w-[4.5rem] shrink-0 text-right text-on-surface-muted">In {formatMoney(f.inn)}</span>
                <span className="t-body-sm num w-[4.5rem] shrink-0 text-right text-on-surface-muted">Out {formatMoney(f.out)}</span>
                <span className={`t-body num w-16 shrink-0 text-right font-bold ${f.net < 0 ? "text-error" : "text-on-surface"}`}>{formatMoney(f.net, { plus: true })}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {report === "trends" && <TrendsReport />}

      {report === "year" && (
        <YearReport
          year={year}
          yearRows={yearRows}
          flows={flows}
          kindOfId={kindOfId}
          groupOfId={groupOfId}
          onOpenCategory={(id, m) => nav.go({ page: "category", id, month: m })}
          viewedMonth={month}
        />
      )}

      {report === "networth" && <NetWorthReport />}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Trends (C61 + C74): the person chooses what to see — every category */
/* or every shop, picked from a searchable checkbox list (Top 5 /      */
/* Clear), over 3, 6 or 12 months. One line chart, up to 8 lines, each */
/* with its own fixed color. Below, one line per choice: this month,   */
/* the monthly average, and the change against the average. A month    */
/* that is not over is "so far", never a drop; red is used only when   */
/* a category is over its budget. Choices are remembered on the        */
/* device. Clicking a line, a point or a name opens that category or   */
/* shop for that month.                                                */
/* ------------------------------------------------------------------ */

const TRENDS_KEY = "reports-trends-v1";
const MAX_TREND_LINES = 8;

interface TrendPick { mode: "categories" | "shops"; selected: string[]; range: 3 | 6 | 12 }

function loadTrendPick(): TrendPick | null {
  try {
    const raw = localStorage.getItem(TRENDS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as TrendPick;
    if ((p.mode === "categories" || p.mode === "shops") && Array.isArray(p.selected) && [3, 6, 12].includes(p.range)) return p;
  } catch { /* fall through */ }
  return null;
}

function TrendsReport() {
  const data = useData();
  const { month, today } = useMonth();
  const nav = useNav();
  const [saved] = useState<TrendPick | null>(() => loadTrendPick());
  const [mode, setMode] = useState<"categories" | "shops">(saved?.mode ?? "categories");
  const [range, setRange] = useState<3 | 6 | 12>(saved?.range ?? 12);
  const [picked, setPicked] = useState<string[] | null>(null); // null = the remembered/default set for this mode
  const [query, setQuery] = useState("");
  // C141: the category list is headed by Type or by Group.
  const [trendsView, setTrendsView] = useViewBy("trends");
  const trendGroupOf = (key: string): string => {
    const c = data.categories.find((x) => x.categoryId === key);
    return c ? groupIdOf(data, c) : "other";
  };

  const persist = (next: Partial<TrendPick>, current: { mode: "categories" | "shops"; selected: string[]; range: 3 | 6 | 12 }) => {
    try { localStorage.setItem(TRENDS_KEY, JSON.stringify({ ...current, ...next })); } catch { /* applies for this visit */ }
  };

  // Every month in the widest window, computed once per mode.
  const months12 = useMemo(() => {
    const out: string[] = [];
    for (let i = 11; i >= 0; i--) out.push(addMonths(month, -i));
    return out;
  }, [month]);

  const catSeries = useMemo(() => {
    const flows = months12.map((m) => monthFlow(data, m).byCategory);
    return data.categories
      .filter((c) => c.active)
      .map((c) => ({
        key: c.categoryId,
        name: c.name,
        kind: kindOf(c),
        series: flows.map((f) => f.get(c.categoryId) ?? 0),
      }))
      .sort((a, b) => b.series.reduce((s, v) => s + v, 0) - a.series.reduce((s, v) => s + v, 0));
  }, [data, months12]);

  const shopSeries = useMemo(() => {
    const txns = allTxns(data);
    const byId = new Map(txns.map((t) => [t.id, t]));
    const map = new Map<string, number[]>();
    for (const t of data.transactions) {
      if (t.deletedAt || !t.merchant) continue;
      const tx = byId.get(t.txnId);
      if (!tx || tx.hidden || tx.splitParent || tx.paidFromGoalId || tx.amount <= 0) continue;
      const idx = months12.indexOf(t.date.slice(0, 7));
      if (idx === -1) continue;
      const arr = map.get(t.merchant) ?? (Array(12).fill(0) as number[]);
      arr[idx] = (arr[idx] ?? 0) + tx.amount;
      map.set(t.merchant, arr);
    }
    return [...map.entries()]
      .map(([name, series]) => ({ key: name, name, kind: "everyday" as Kind, series }))
      .sort((a, b) => b.series.reduce((s, v) => s + v, 0) - a.series.reduce((s, v) => s + v, 0));
  }, [data, months12]);

  const all = mode === "categories" ? catSeries : shopSeries;
  const colors = useMemo(
    () => trendColorMap([...catSeries.map((c) => c.name), ...shopSeries.map((s) => s.name)]),
    [catSeries, shopSeries],
  );

  const defaultSelection = useMemo(() => {
    const remembered = saved && saved.mode === mode ? saved.selected.filter((k) => all.some((a) => a.key === k)) : [];
    return remembered.length > 0 ? remembered : all.slice(0, 5).map((a) => a.key);
  }, [saved, mode, all]);
  const selected = picked ?? defaultSelection;
  const selectedRows = all.filter((a) => selected.includes(a.key)).slice(0, MAX_TREND_LINES);

  const choose = (next: string[]) => {
    setPicked(next);
    persist({ selected: next }, { mode, selected: next, range });
  };
  const toggle = (key: string) => {
    if (selected.includes(key)) choose(selected.filter((k) => k !== key));
    else if (selected.length < MAX_TREND_LINES) choose([...selected, key]);
  };
  const switchMode = (m: "categories" | "shops") => {
    setMode(m);
    setPicked(null);
    persist({ mode: m }, { mode: m, selected, range });
  };
  const switchRange = (r: 3 | 6 | 12) => {
    setRange(r);
    persist({ range: r }, { mode, selected, range: r });
  };

  const shownMonths = months12.slice(12 - range);
  const offset = 12 - range;
  const currentMonthInView = shownMonths[shownMonths.length - 1] === today.slice(0, 7);

  // Over budget is a budget question: this month's line, from the same
  // summarizeMonth the Budget screen uses. Red is for this only (C74).
  const overBudgetIds = useMemo(() => {
    const txns = allTxns(data);
    const cats = monthCategories(data, today.slice(0, 7), txns);
    const s = summarizeMonth(cats, txns, 0, today.slice(0, 7), today);
    return new Set(s.lines.filter((l) => isOver(l.left)).map((l) => l.id));
  }, [data, today]);

  const open = (row: { key: string; name: string }, forMonth: string) => {
    if (mode === "categories") nav.go({ page: "category", id: row.key, month: forMonth });
    else nav.go({ page: "merchant", name: row.name, month: forMonth });
  };

  const needle = query.trim().toLowerCase();
  const listRows = all.filter((a) => !needle || a.name.toLowerCase().includes(needle));

  const segCls = (active: boolean) =>
    `t-label-sm rounded-sm px-2.5 py-1.5 transition-colors ${active ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`;

  return (
    <div className="mt-4 grid items-start gap-4 min-[900px]:mt-5 min-[900px]:grid-cols-12 min-[900px]:gap-5">
      {/* The picker: every category (or shop), with search. */}
      <section className="card flex flex-col gap-3 p-4 min-[900px]:col-span-4 min-[900px]:p-5" aria-label="Choose what to see">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Trends show">
            <button type="button" aria-pressed={mode === "categories"} onClick={() => switchMode("categories")} className={segCls(mode === "categories")}>Categories</button>
            <button type="button" aria-pressed={mode === "shops"} onClick={() => switchMode("shops")} className={segCls(mode === "shops")}>Shops</button>
          </div>
          <span className="flex gap-1.5">
            <button type="button" onClick={() => choose(all.slice(0, 5).map((a) => a.key))} className="t-label-sm min-h-8 rounded-control border border-outline-variant px-2.5 text-on-surface transition-colors hover:bg-surface-subtle">Top 5</button>
            <button type="button" onClick={() => choose([])} className="t-label-sm min-h-8 rounded-control border border-outline-variant px-2.5 text-on-surface transition-colors hover:bg-surface-subtle">Clear</button>
          </span>
        </div>
        <label className="relative flex items-center">
          <span className="sr-only">Search {mode === "categories" ? "categories" : "shops"}</span>
          <Search size={16} aria-hidden className="pointer-events-none absolute left-2.5 text-on-surface-subtle" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={mode === "categories" ? "Search categories" : "Search shops"}
            className="t-body min-h-10 w-full rounded-control border border-outline-variant bg-surface py-1.5 pr-3 pl-8 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
          />
        </label>
        {mode === "categories" && (
          <div className="flex justify-end">
            <ViewBySwitch value={trendsView} onChange={setTrendsView} />
          </div>
        )}
        <p className="t-body-sm text-on-surface-muted">{selected.length} of {MAX_TREND_LINES} lines chosen. The amount is the last 12 months.</p>
        <div className="flex max-h-80 flex-col overflow-y-auto pr-1">
          {(() => {
            const renderRow = (a: (typeof listRows)[number]) => {
              const total = a.series.reduce((s, v) => s + v, 0);
              const checked = selected.includes(a.key);
              const blocked = !checked && selected.length >= MAX_TREND_LINES;
              return (
                <label key={a.key} className={`flex min-h-10 items-center gap-2.5 border-b border-outline-variant py-1.5 last:border-b-0 ${blocked ? "opacity-45" : ""}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={blocked}
                    onChange={() => toggle(a.key)}
                    className="size-4.5 shrink-0 accent-[var(--primary)]"
                    aria-label={`Show ${a.name}`}
                  />
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colors.get(a.name) }} />
                  <span className="t-body min-w-0 flex-1 leading-snug text-on-surface">{a.name}</span>
                  <span className="t-body-sm num shrink-0 text-on-surface-muted">{formatMoney(total)}</span>
                </label>
              );
            };
            // C141: in the Group view the categories sit under their
            // group headings (the shops list has no groups to show).
            if (mode === "categories" && trendsView === "group") {
              return groupsOf(data).map((g) => {
                const rows = listRows.filter((a) => trendGroupOf(a.key) === g.id);
                if (rows.length === 0) return null;
                return (
                  <Fragment key={g.id}>
                    <p className="flex items-center gap-2 pt-2 pb-1 text-sm font-semibold text-on-surface-muted">
                      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: g.color }} />{g.name}
                    </p>
                    {rows.map(renderRow)}
                  </Fragment>
                );
              });
            }
            return listRows.map(renderRow);
          })()}
          {listRows.length === 0 && <p className="t-body py-2 text-on-surface-muted">Nothing matches that search.</p>}
        </div>
      </section>

      {/* The chart and the lines under it. */}
      <section className="card flex flex-col gap-3 p-4 min-[900px]:col-span-8 min-[900px]:p-5" aria-label="Trends">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-title text-on-surface">Trends</h2>
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="How many months">
            {([3, 6, 12] as const).map((r) => (
              <button key={r} type="button" aria-pressed={range === r} onClick={() => switchRange(r)} className={segCls(range === r)}>{r}M</button>
            ))}
          </div>
        </div>
        {selectedRows.length === 0 ? (
          <p className="t-body py-4 text-on-surface-muted">Pick a {mode === "categories" ? "category" : "shop"} on the left and its line shows here.</p>
        ) : (
          <>
            <TrendLines
              rows={selectedRows.map((r) => ({ key: r.key, name: r.name, color: colors.get(r.name) ?? "#0F6B4F", series: r.series.slice(offset) }))}
              months={shownMonths}
              onPoint={(row, m) => open(row, m)}
              currentMonth={today.slice(0, 7)}
            />
            <div className="divide-y divide-outline-variant">
              {selectedRows.map((r) => {
                const series = r.series.slice(offset);
                const thisMonth = series[series.length - 1] ?? 0;
                const avg = series.length > 0 ? series.reduce((s, v) => s + v, 0) / series.length : 0;
                const change = avg > 0 ? ((thisMonth - avg) / avg) * 100 : null;
                const overBudget = mode === "categories" && overBudgetIds.has(r.key);
                const lastMonth = shownMonths[shownMonths.length - 1]!;
                return (
                  <div key={r.key} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <button
                      type="button"
                      onClick={() => open(r, lastMonth)}
                      className="t-body-strong inline-flex min-w-0 items-center gap-2 text-left text-on-surface hover:underline"
                      aria-label={`${r.name}, open for ${monthLabel(lastMonth)}`}
                    >
                      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: colors.get(r.name) }} />
                      <span className="truncate">{r.name}</span>
                    </button>
                    <span className="t-body-sm num ml-auto flex shrink-0 items-center gap-3 text-on-surface-muted">
                      <span>This month <span className="font-bold text-on-surface">{formatMoney(thisMonth)}</span></span>
                      <span>Avg <span className="font-bold text-on-surface">{formatMoney(Math.round(avg))}</span></span>
                      {change !== null && (
                        Math.abs(change) < 0.05 ? (
                          <span className="font-bold text-on-surface">same as average{currentMonthInView ? " so far" : ""}</span>
                        ) : (
                          <span className="inline-flex items-center gap-0.5 font-bold text-on-surface">
                            {change >= 0 ? <ArrowUpRight size={14} aria-hidden /> : <ArrowDownRight size={14} aria-hidden />}
                            {Math.abs(change).toFixed(1)}% {change >= 0 ? "above" : "below"} average{currentMonthInView ? " so far" : ""}
                          </span>
                        )
                      )}
                      {overBudget && <span className="font-bold text-error">Over budget</span>}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="t-body-sm text-on-surface-muted">
              {currentMonthInView
                ? `${monthLabel(today.slice(0, 7))} is not over yet, so its line is what has been spent so far.`
                : "Each line is one choice, in its own color. Tap a point, a line or a name to open it for that month."}
            </p>
          </>
        )}
      </section>
    </div>
  );
}


/** The multi-line trend chart: one polyline per chosen row, in its
 *  fixed color, with a clickable point for every month. */
function TrendLines({ rows, months, onPoint, currentMonth }: {
  rows: { key: string; name: string; color: string; series: number[] }[];
  months: string[];
  onPoint: (row: { key: string; name: string }, month: string) => void;
  /** The month still running, for the readout's "so far". */
  currentMonth: string;
}) {
  const W = 620, H = 216, PL = 44, PR = 16, PT = 10, PB = 22;
  const maxRaw = Math.max(1, ...rows.flatMap((r) => r.series));
  const max = Math.ceil(maxRaw / 10000) * 10000 || 10000; // round up to a $100 step (values are cents)
  const x = (i: number) => PL + (months.length > 1 ? (i / (months.length - 1)) * (W - PL - PR) : (W - PL - PR) / 2);
  const y = (v: number) => PT + (1 - v / max) * (H - PT - PB);
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f));
  // C130: the shared readout — every chosen line at the nearest month,
  // largest first, each with its change from the month before; the
  // line nearest the pointer reads bold. Same series the lines draw.
  const [active, setActive] = useState<number | null>(null);
  const [nearKey, setNearKey] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const n = months.length;
  const readoutFor = (i: number): Readout => {
    const sorted = [...rows].sort((a, b) => (b.series[i] ?? 0) - (a.series[i] ?? 0));
    return {
      title: monthLabel(months[i]!),
      lines: sorted.map((r) => ({
        color: r.color,
        label: r.name,
        value: formatMoney(r.series[i] ?? 0),
        sub: changeText(r.series[i] ?? 0, i > 0 ? (r.series[i - 1] ?? 0) : null, formatMoney, i > 0 ? monthShort(months[i - 1]!) : undefined),
        bold: r.key === (nearKey ?? sorted[0]?.key),
      })),
      note: months[i] === currentMonth ? "so far" : undefined,
    };
  };
  const fromPointer = (clientX: number, clientY: number) => {
    const el = wrapRef.current;
    if (!el || n === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const vx = ((clientX - rect.left) / rect.width) * W;
    const idx = nearestIndex((vx - PL) / (W - PL - PR), n);
    setActive(idx);
    const vy = ((clientY - rect.top) / rect.height) * H;
    const vAtPointer = max * (1 - (vy - PT) / (H - PT - PB));
    let best: string | null = null;
    let bestDist = Infinity;
    for (const r of rows) {
      const d = Math.abs((r.series[idx] ?? 0) - vAtPointer);
      if (d < bestDist) { bestDist = d; best = r.key; }
    }
    setNearKey(best);
  };
  useEffect(() => {
    if (active === null) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [active]);
  const current = active !== null && months[active] ? readoutFor(active) : null;
  return (
    <div
      ref={wrapRef}
      className="relative"
      role="figure"
      aria-label="Spending trends by month"
      tabIndex={0}
      onPointerMove={(e) => { if (e.pointerType !== "touch") fromPointer(e.clientX, e.clientY); }}
      onPointerDown={(e) => fromPointer(e.clientX, e.clientY)}
      onPointerLeave={(e) => { if (e.pointerType !== "touch") setActive(null); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { setActive(null); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          setNearKey(null);
          setActive((a) => Math.min(n - 1, Math.max(0, (a ?? (e.key === "ArrowRight" ? -1 : n)) + (e.key === "ArrowRight" ? 1 : -1))));
        }
      }}
    >
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full"
      role="img"
      aria-label={`Spending by month: ${rows.map((r) => `${r.name}, ${months.map((m, i) => `${monthShort(m)} ${formatMoney(r.series[i] ?? 0)}`).join(", ")}`).join("; ")}`}
    >
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PL} y1={y(t)} x2={W - PR} y2={y(t)} stroke="#E6E6E2" strokeWidth="1" />
          <text x={PL - 6} y={y(t) + 4} textAnchor="end" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{formatMoney(t)}</text>
        </g>
      ))}
      {months.map((m, i) => (
        <text
          key={m}
          x={i === months.length - 1 ? W - 2 : i === 0 ? PL : x(i)}
          y={H - 6}
          textAnchor={i === months.length - 1 ? "end" : i === 0 ? "start" : "middle"}
          fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif"
        >{monthShort(m)}</text>
      ))}
      {active !== null && (
        <line x1={x(active)} y1={PT} x2={x(active)} y2={H - PB} stroke="#181817" strokeWidth="1" opacity="0.35" />
      )}
      {rows.map((r) => (
        <g key={r.key}>
          <polyline
            points={r.series.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
            fill="none"
            stroke={r.color}
            strokeWidth={active !== null && nearKey === r.key ? 3 : 2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {r.series.map((v, i) => (
            <g key={i}>
              <circle cx={x(i)} cy={y(v)} r={active === i ? 4.5 : 3} fill={r.color} />
              <circle
                cx={x(i)} cy={y(v)} r="11" fill="transparent"
                className="cursor-pointer"
                onClick={() => onPoint(r, months[i]!)}
              >
                <title>{`${r.name}, ${monthLabel(months[i]!)}: ${formatMoney(v)} — open`}</title>
              </circle>
            </g>
          ))}
        </g>
      ))}
    </svg>
    {current && active !== null && <ChartReadoutBox readout={current} xPct={(x(active) / W) * 100} />}
    <span aria-live="polite" className="sr-only">{current ? readoutText(current) : ""}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Year (C62): three figures, a stacked bar per month by group, and a */
/* ranked list with a mini chart, share, monthly average and total.   */
/* A Chart / Table switch keeps the full month table, grouped like    */
/* Budget Year, with light shading on high months.                    */
/* ------------------------------------------------------------------ */

/** The Year report's groups. Annual and Non-monthly are one group
 *  (C78): the merged entry's kind is "annual" and both kinds' spending
 *  folds into it (see groupKeyOf in YearReport). C140: the colours
 *  are the ONE shared YEAR_GROUPS palette in design.tsx (Okabe–Ito,
 *  colour-blind-safe) — the same list colours the stacked bars, the
 *  legend, the readout dots and the table's group rows, so the
 *  three groups in use are the same three colours everywhere.
 *  Monthly bills is blue and Non-Monthly/Annual is orange now, not
 *  two purples that looked the same. */
const GROUP_COLORS = YEAR_GROUPS;

/** A category kind's Year-report group: irregular folds into the
 *  merged group with annual. */
const groupKeyOf = (kind: Kind): Kind => (kind === "irregular" ? "annual" : kind);

function YearReport({ year, yearRows, flows, kindOfId, groupOfId, onOpenCategory, viewedMonth }: {
  year: string;
  yearRows: { id: string; name: string; kind: Kind; months: number[]; total: number }[];
  flows: { month: string; cameIn: number; wentOut: number; byCategory: Map<string, number> }[];
  kindOfId: (id: string) => Kind;
  groupOfId: (id: string) => string;
  onOpenCategory: (id: string, month: string) => void;
  viewedMonth: string;
}) {
  const data = useData();
  const [view, setView] = useState<"chart" | "table">("chart");
  // C141: the Year report stacks and groups by Type (as always) or
  // by Group — the same months' money folded the other way, with the
  // groups' own colours. One stack list drives the bars, the legend,
  // the readouts and the table's group rows in both views.
  const [viewBy, setViewBy] = useViewBy("year-report");
  const stackGroups: { key: string; title: string; color: string }[] = viewBy === "group"
    ? groupsOf(data).map((g) => ({ key: g.id, title: g.name, color: g.color }))
    : GROUP_COLORS.map((g) => ({ key: g.kind, title: g.title, color: g.color }));
  const stackKeyOf = (r: { id: string; kind: Kind }): string =>
    viewBy === "group" ? groupOfId(r.id) : groupKeyOf(r.kind);
  const [miniHover, setMiniHover] = useState<{ id: string; idx: number } | null>(null);
  const yearFlows = flows.filter((f) => f.month.startsWith(year));
  const totalSpent = yearFlows.reduce((s, f) => s + f.wentOut, 0);
  const monthlyAvg = Math.round(totalSpent / 12);
  const highest = yearFlows.reduce<{ month: string; out: number } | null>(
    (best, f) => (f.wentOut > (best?.out ?? -1) ? { month: f.month, out: f.wentOut } : best),
    null,
  );
  // Spending per month per group, for the stacked bars.
  const byGroupMonth = useMemo(() => {
    const out = new Map<string, Map<string, number>>();
    for (const f of yearFlows) {
      const per = new Map<string, number>();
      for (const [id, cents] of f.byCategory) {
        const key = viewBy === "group" ? groupOfId(id) : id === "" ? "everyday" : groupKeyOf(kindOfId(id));
        per.set(key, (per.get(key) ?? 0) + Math.max(0, cents));
      }
      out.set(f.month, per);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yearFlows]);
  const stackMax = Math.max(1, ...yearFlows.map((f) => f.wentOut));
  const groupsInUse = stackGroups.filter((g) => yearRows.some((r) => stackKeyOf(r) === g.key) || [...byGroupMonth.values()].some((per) => (per.get(g.key) ?? 0) > 0));
  const grandTotal = yearRows.reduce((s, r) => s + Math.max(0, r.total), 0);

  const segCls = (active: boolean) =>
    `t-label-sm rounded-sm px-2.5 py-1.5 transition-colors ${active ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`;

  return (
    <section className="card mt-4 flex flex-col gap-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label={`The year ${year}`}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="t-title text-on-surface">The year {year}</h2>
        <span className="flex flex-wrap items-center gap-3">
          <ViewBySwitch value={viewBy} onChange={setViewBy} />
          <span className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Year view">
            <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")} className={segCls(view === "chart")}>Chart</button>
            <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")} className={segCls(view === "table")}>Table</button>
          </span>
        </span>
      </header>

      {yearRows.length === 0 ? (
        <p className="t-body text-on-surface-muted">Nothing recorded for {year} yet.</p>
      ) : view === "chart" ? (
        <>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <p className="t-label-sm text-on-surface-muted">Spent</p>
              <p className="t-headline-md num text-on-surface">{formatMoney(totalSpent)}</p>
            </div>
            <div>
              <p className="t-label-sm text-on-surface-muted">Monthly average</p>
              <p className="t-headline-md num text-on-surface">{formatMoney(monthlyAvg)}</p>
            </div>
            <div>
              <p className="t-label-sm text-on-surface-muted">Highest month</p>
              <p className="t-headline-md num text-on-surface">
                {highest ? <>{monthName(highest.month)} · {formatMoney(highest.out)}</> : "—"}
              </p>
            </div>
          </div>

          <div>
            {/* C130: the shared readout on the stacked bars — each
                group and the total, with its share of that month, from
                the same byGroupMonth figures the table view lists. */}
            <ChartFrame
              readouts={yearFlows.map((f) => {
                const per = byGroupMonth.get(f.month);
                const share = (v: number) => (f.wentOut > 0 ? `${Math.round((v / f.wentOut) * 100)}%` : undefined);
                return {
                  title: monthLabel(f.month),
                  lines: [
                    ...groupsInUse.map((g) => ({
                      color: g.color, label: g.title,
                      value: formatMoney(per?.get(g.key) ?? 0),
                      sub: share(per?.get(g.key) ?? 0),
                    })),
                    { label: "Total", value: formatMoney(f.wentOut), sub: share(f.wentOut), bold: true },
                  ],
                  note: f.month === viewedMonth ? "so far" : undefined,
                };
              })}
              label={`Spending by month in ${year}`}
            >
              {(active) => (
            <div className="flex h-36 gap-1.5" role="img" aria-label={`Spending by month in ${year}: ${yearFlows.map((f) => `${monthName(f.month)} ${formatMoney(f.wentOut)}`).join(", ")}`}>
              {yearFlows.map((f, fi) => {
                const per = byGroupMonth.get(f.month);
                const totalH = Math.max(1.5, (f.wentOut / stackMax) * 100);
                return (
                  <div key={f.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                    <div className="flex w-full flex-1 items-end">
                      <div
                        className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm"
                        style={{ height: `${totalH}%`, minHeight: 2, outline: active === fi ? "2px solid var(--primary)" : undefined, outlineOffset: 2 }}
                        title={`${monthName(f.month)}: ${formatMoney(f.wentOut)}`}
                      >
                        {groupsInUse.map((g) => {
                          const v = per?.get(g.key) ?? 0;
                          if (v <= 0 || f.wentOut <= 0) return null;
                          return <span key={g.key} className="block w-full" style={{ height: `${(v / f.wentOut) * 100}%`, background: g.color }} />;
                        })}
                      </div>
                    </div>
                    <span className="t-label-sm text-on-surface-subtle">{monthShort(f.month)}</span>
                  </div>
                );
              })}
            </div>
              )}
            </ChartFrame>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {groupsInUse.map((g) => (
                <span key={g.key} className="t-label-sm inline-flex items-center gap-1.5 text-on-surface-muted">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: g.color }} /> {g.title}
                </span>
              ))}
            </div>
          </div>

          <div className="divide-y divide-outline-variant">
            {yearRows.map((r) => {
              const share = grandTotal > 0 ? Math.round((Math.max(0, r.total) / grandTotal) * 100) : 0;
              const avg = Math.round(r.total / 12);
              const max = Math.max(1, ...r.months);
              // C140: the mini bars take their GROUP's colour from the
              // same YEAR_GROUPS list as the stacked bars — a category
              // shows its group's colour here, not its own tile colour,
              // so the three group colours are the same everywhere in Year.
              const groupColor = stackGroups.find((g) => g.key === stackKeyOf(r))?.color ?? categoryColor(r.name, r.kind);
              return (
                <button
                  key={r.id || "none"}
                  type="button"
                  onClick={() => r.id && onOpenCategory(r.id, viewedMonth)}
                  className="flex min-h-12 w-full items-center gap-3 py-2 text-left"
                  aria-label={`${r.name}, ${formatMoney(r.total)} in ${year} — open the category`}
                >
                  <CatTile name={r.name} kind={r.kind} size={28} iconSize={16} />
                  <span className="t-body min-w-0 flex-1 truncate text-on-surface">{r.name}</span>
                  {/* C130: the small month bars read out too — the
                      month under the pointer, what was spent, and
                      its share of the category's year. */}
                  <span
                    className="relative flex h-4 items-end gap-px"
                    onPointerMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0) return;
                      const idx = Math.min(11, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * 12)));
                      setMiniHover({ id: r.id, idx });
                    }}
                    onPointerLeave={() => setMiniHover(null)}
                  >
                    {r.months.map((v, i) => (
                      <span key={i} className="w-1.5 rounded-none" style={{ height: `${Math.max(8, (Math.max(0, v) / max) * 100)}%`, background: groupColor, opacity: miniHover?.id === r.id && miniHover.idx === i ? 1 : i === 11 ? 1 : 0.7, outline: miniHover?.id === r.id && miniHover.idx === i ? "1.5px solid var(--primary)" : undefined }} />
                    ))}
                    {miniHover?.id === r.id && (
                      <ChartReadoutBox
                        readout={{
                          title: monthLabel(`${year}-${String(miniHover.idx + 1).padStart(2, "0")}`),
                          lines: [{
                            label: r.name,
                            value: formatMoney(Math.max(0, r.months[miniHover.idx] ?? 0)),
                            sub: r.total > 0 ? `${Math.round((Math.max(0, r.months[miniHover.idx] ?? 0) / r.total) * 100)}% of its year` : undefined,
                          }],
                        }}
                        xPct={(miniHover.idx / 11) * 100}
                      />
                    )}
                  </span>
                  <span className="t-body-sm num w-10 shrink-0 text-right text-on-surface-muted">{share}%</span>
                  <span className="t-body-sm num hidden w-16 shrink-0 text-right text-on-surface-muted min-[500px]:block">{formatMoney(avg)} avg</span>
                  <span className="t-body num w-20 shrink-0 text-right font-bold text-on-surface">{formatMoney(r.total)}</span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <div className="-mx-4 overflow-x-auto px-4 min-[900px]:-mx-5 min-[900px]:px-5">
          <table className="w-full min-w-[880px] border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-variant">
                <th scope="col" className="t-label sticky left-0 bg-surface py-2 pr-3 text-on-surface-muted">Category</th>
                {MONTH_SHORT.map((m) => (
                  <th key={m} scope="col" className="t-label num px-2 py-2 text-right text-on-surface-muted">{m}</th>
                ))}
                <th scope="col" className="t-label num py-2 pl-2 text-right text-on-surface-muted">Total</th>
              </tr>
            </thead>
            <tbody>
              {stackGroups.map((g) => {
                const rows = yearRows.filter((r) => stackKeyOf(r) === g.key);
                if (rows.length === 0) return null;
                const totals = MONTH_SHORT.map((_, i) => rows.reduce((s, r) => s + (r.months[i] ?? 0), 0));
                const groupTotal = rows.reduce((s, r) => s + r.total, 0);
                return [
                  <tr key={`g-${g.key}`} className="bg-surface-subtle">
                    <th scope="row" className="t-body-strong sticky left-0 bg-surface-subtle py-2 pr-3 text-on-surface"><span aria-hidden className="mr-2 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: g.color }} />{g.title}</th>
                    {totals.map((v, i) => (
                      <td key={i} className={`t-body-sm num px-2 py-2 text-right font-semibold ${v === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{v === 0 ? "—" : formatMoney(v)}</td>
                    ))}
                    <td className="t-body num py-2 pl-2 text-right font-bold text-on-surface">{formatMoney(groupTotal)}</td>
                  </tr>,
                  ...rows.map((r) => {
                    const avg = r.total / 12;
                    return (
                      <tr key={r.id || "none"} className="border-b border-outline-variant">
                        <th scope="row" className="t-body sticky left-0 max-w-40 truncate bg-surface py-2 pr-3 font-normal text-on-surface">{r.name}</th>
                        {r.months.map((v, i) => (
                          <td key={i} className={`t-body-sm num px-2 py-2 text-right ${v === 0 ? "text-on-surface-subtle" : v > avg * 1.25 ? "bg-warning-container/60 font-semibold text-on-surface" : "text-on-surface"}`}>
                            {v === 0 ? "—" : formatMoney(v)}
                          </td>
                        ))}
                        <td className="t-body num py-2 pl-2 text-right font-bold text-on-surface">{formatMoney(r.total)}</td>
                      </tr>
                    );
                  }),
                ];
              })}
            </tbody>
          </table>
          <p className="t-body-sm mt-2 text-on-surface-muted">A shaded month is well above that category&apos;s own monthly average.</p>
        </div>
      )}
    </section>
  );
}

/** The design's donut: one ring segment per category in the category's
 *  own color, the month's total in the middle. Segments under 1% are
 *  left to the legend rows below — too thin to draw honestly. */
function Donut({ rows, total, monthLabel: label }: { rows: { id: string; name: string; kind: Kind; cents: number; color?: string }[]; total: number; monthLabel: string }) {
  const R = 68;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const segments = rows
    .filter((r) => r.cents > 0 && total > 0)
    .map((r) => {
      const frac = r.cents / total;
      const seg = {
        name: r.name, cents: r.cents, frac, start: offset,
        color: r.color ?? categoryColor(r.name, r.kind), dash: Math.max(0, frac * C - 1.5), offset: -offset * C,
      };
      offset += frac;
      return seg;
    });
  // C130: the shared readout for the ring — the slice under the
  // pointer stays full, the others fade a little, and the middle of
  // the ring shows that slice: its name, its dollars, its percent of
  // the total — the same figures the legend rows under the ring show.
  const [active, setActive] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const seg = active !== null ? segments[active] : undefined;
  const readout: Readout | null = seg
    ? { title: label, lines: [{ color: seg.color, label: seg.name, value: formatMoney(seg.cents), sub: `${Math.round(seg.frac * 100)}%` }] }
    : null;
  const fromPointer = (clientX: number, clientY: number, touch: boolean) => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const vx = ((clientX - rect.left) / rect.width) * 180;
    const vy = ((clientY - rect.top) / rect.height) * 180;
    const dx = vx - 90, dy = vy - 90;
    const dist = Math.hypot(dx, dy);
    if (dist < R - 26 || dist > R + 26) { if (!touch) setActive(null); return; }
    const frac = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360 / 360;
    const idx = segments.findIndex((sg) => frac >= sg.start && frac < sg.start + sg.frac);
    if (idx >= 0) setActive(idx);
  };
  useEffect(() => {
    if (active === null) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [active]);
  return (
    <div
      ref={wrapRef}
      className="relative"
      role="figure"
      aria-label={`${label} spending ring`}
      tabIndex={0}
      onPointerMove={(e) => { if (e.pointerType !== "touch") fromPointer(e.clientX, e.clientY, false); }}
      onPointerDown={(e) => fromPointer(e.clientX, e.clientY, true)}
      onPointerLeave={(e) => { if (e.pointerType !== "touch") setActive(null); }}
      onKeyDown={(e) => {
        if (segments.length === 0) return;
        if (e.key === "Escape") { setActive(null); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          setActive((a) => {
            const next = a === null ? (e.key === "ArrowRight" ? 0 : segments.length - 1) : a + (e.key === "ArrowRight" ? 1 : -1);
            return Math.min(segments.length - 1, Math.max(0, next));
          });
        }
      }}
    >
    <svg viewBox="0 0 180 180" className="h-44 w-44" role="img" aria-label={`${label} spending: ${rows.slice(0, 3).map((r) => `${r.name} ${formatMoney(r.cents)}`).join(", ")}${rows.length > 3 ? ", and more below" : ""}`}>
      <circle cx="90" cy="90" r={R} fill="none" stroke="#ECECE8" strokeWidth="22" />
      {segments.map((s, i) => (
        <circle
          key={s.name}
          cx="90" cy="90" r={R} fill="none"
          stroke={s.color}
          strokeWidth="22"
          strokeDasharray={`${s.dash} ${C}`}
          strokeDashoffset={s.offset}
          transform="rotate(-90 90 90)"
          opacity={active === null || active === i ? 1 : 0.35}
        />
      ))}
      {seg ? (
        <>
          <text x="90" y="80" textAnchor="middle" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{seg.name}</text>
          <text x="90" y="100" textAnchor="middle" fill="#181817" fontSize="18" fontWeight="600" fontFamily="Albert Sans, sans-serif">{formatMoney(seg.cents)}</text>
          <text x="90" y="116" textAnchor="middle" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{Math.round(seg.frac * 100)}% of spending</text>
        </>
      ) : (
        <>
          <text x="90" y="86" textAnchor="middle" fill="#181817" fontSize="18" fontWeight="600" fontFamily="Albert Sans, sans-serif">{formatMoney(total)}</text>
          <text x="90" y="104" textAnchor="middle" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">Spent</text>
        </>
      )}
    </svg>
    <span aria-live="polite" className="sr-only">{readout ? readoutText(readout) : ""}</span>
    </div>
  );
}

/** Money in and out by month: paired bars, green in, gray out, on the
 *  design's hairline grid with month labels underneath. */
function CashFlowChart({ flow, currentMonth }: { flow: { month: string; inn: number; out: number; net: number }[]; currentMonth: string }) {
  const W = 540, H = 196, base = 168, top = 8;
  const max = Math.max(1, ...flow.map((f) => Math.max(f.inn, f.out)));
  const slot = W / Math.max(1, flow.length);
  const bw = Math.min(16, slot / 2 - 3);
  const h = (v: number) => Math.max(0, ((base - top) * v) / max);
  // C130: the shared readout — Money in, Money out and what was kept,
  // in dollars and as a percent of money in: the same figures the
  // table under the chart lists.
  const pctOfIn = (v: number, inn: number) => (inn > 0 ? `${Math.round((v / inn) * 100)}% of money in` : undefined);
  const readouts: Readout[] = flow.map((f) => ({
    title: monthLabel(f.month),
    lines: [
      { color: "#0F6B4F", label: "Money in", value: formatMoney(f.inn) },
      { color: "#8A8A84", label: "Money out", value: formatMoney(f.out), sub: pctOfIn(f.out, f.inn) },
      { label: "Kept", value: formatMoney(f.net), sub: pctOfIn(f.net, f.inn) },
    ],
    note: f.month === currentMonth ? "so far" : undefined,
  }));
  return (
    <ChartFrame readouts={readouts} label="Money in and out by month" xPctFor={(i) => ((i + 0.5) / Math.max(1, flow.length)) * 100}>
      {(active) => (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-48 w-full overflow-visible" role="img" aria-label={`Money in and out by month: ${flow.map((f) => `${monthName(f.month)} in ${formatMoney(f.inn)}, out ${formatMoney(f.out)}`).join("; ")}`}>
      {[top + 4, top + (base - top) / 2, base].map((yy) => (
        <line key={yy} x1="0" y1={yy} x2={W} y2={yy} stroke="#E6E6E2" strokeWidth="1" />
      ))}
      {active !== null && flow[active] && (
        <line x1={slot * active + slot / 2} y1={top} x2={slot * active + slot / 2} y2={base} stroke="#181817" strokeWidth="1" opacity="0.35" />
      )}
      {flow.map((f, i) => {
        const cx = slot * i + slot / 2;
        const dim = active !== null && active !== i;
        return (
          <g key={f.month} opacity={dim ? 0.45 : 1}>
            <rect x={cx - bw - 1.5} y={base - h(f.inn)} width={bw} height={h(f.inn)} rx="2" fill="#0F6B4F" />
            <rect x={cx + 1.5} y={base - h(f.out)} width={bw} height={h(f.out)} rx="2" fill="#8A8A84" />
            <text x={cx} y={base + 18} textAnchor="middle" fill={i === flow.length - 1 ? "#181817" : "#73736E"} fontSize="11" fontWeight={i === flow.length - 1 ? 700 : 400} fontFamily="Lato, sans-serif">
              {MONTH_SHORT[Number(f.month.slice(5, 7)) - 1]}
            </text>
          </g>
        );
      })}
    </svg>
      )}
    </ChartFrame>
  );
}
