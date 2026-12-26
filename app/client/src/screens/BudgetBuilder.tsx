import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, X } from "lucide-react";
import { api } from "../api";
import { useData, useAct, useMonth } from "../data";
import { useNav } from "../nav";
import { Sheet, parseBudgetInput } from "../ui";
import { loadBudgetUnit, saveBudgetUnit, type BudgetUnit } from "./Budget";
import { CatTile, GroupTile, OutlineButton, PrimaryButton, ViewBySwitch } from "../design";
import { groupIdOf, groupsOf, useViewBy } from "../groups";
import {
  allTxns, annualGroupYearCents, annualInfoOf, basePlannedCents, incomeSources, itemsForTotals, kindOf, mainCurrencyOf, monthCategories, netMovesCents,
  plannedIncomeCents,
} from "../adapter";
import { extraMonthsInYear } from "../paychecks";
import type { AnnualInfo } from "../annual";
import { formatMoney, getMainCurrency, isOver, summarizeMonth, type Kind } from "../money";
import { currencySymbol } from "../currency";
import { monthLabel, monthName } from "../say";
import { ChartFrame } from "../chart-readout";
import { patchSetPlan } from "../optimistic";
import { YEAR_FIRST_COLUMN_PX, YEAR_TABLE_MIN_PX, budgetYearShowsTable, useMeasuredWidth } from "../layout";
import { itemsTotalCents, totalGuardError } from "../items";

const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_INITIAL = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

type Mode = "plan" | "spent" | "left";

/** One number per cell, the design's way: no currency sign in the
 *  grid (the popover and the phone cards use full money), negatives
 *  with the app's minus sign. The sign stripped is the main
 *  currency's own, from the shared formatter — never a literal. */
const fmtNum = (cents: number): string => formatMoney(cents).replace(currencySymbol(getMainCurrency()), "");

interface Cell { plan: number; spent: number; left: number }
interface RowData {
  id: string; name: string; kind: Kind; annual: AnnualInfo | null; cells: Cell[]; planRange: string;
  /** C118.1: for a row of the merged Non-Monthly/Annual group, the
   *  category's YEAR total from the one shared function — the yearly
   *  amount, not the sum of the monthly allocations (a paid-once
   *  category's post-payment twelfths are next year's plan). The
   *  Plan-mode Year column shows this, so it matches the
   *  Non-Monthly/Annual page's "Total per year" to the cent. */
  yearPlanCents?: number;
}
interface GroupData {
  key: string; title: string; rows: RowData[]; totals: Cell[];
  /** C141: the group's colour, in the Group view only. */
  color?: string;
  /** C118.1: the merged group's shared year total (Plan mode). */
  yearPlanTotal?: number;
}

const valueOf = (cell: Cell, mode: Mode): number => (mode === "plan" ? cell.plan : mode === "spent" ? cell.spent : cell.left);
const sumCells = (cells: Cell[], mode: Mode): number => cells.reduce((s, c) => s + valueOf(c, mode), 0);
/** A row's Year-column value: the shared yearly amount in Plan mode
 *  for merged-group rows, the sum of the months otherwise. */
const yearValueOf = (row: RowData, mode: Mode): number =>
  mode === "plan" && row.yearPlanCents != null ? row.yearPlanCents : sumCells(row.cells, mode);
const groupYearValueOf = (group: GroupData, mode: Mode): number =>
  mode === "plan" && group.yearPlanTotal != null ? group.yearPlanTotal : sumCells(group.totals, mode);

/** "$750 a month" when flat, "$750 to $800 a month" across the year —
 *  from the plan, the category's usual monthly amount. The currency
 *  sign is always there (C124), and the ends are compared as SHOWN:
 *  amounts that round to the same figure read as one amount, never
 *  "128 to 128 a month". */
function planRangeText(cells: Cell[]): string {
  const plans = cells.map((c) => c.plan);
  const lo = Math.min(...plans);
  const hi = Math.max(...plans);
  if (hi <= 0) return "Nothing planned";
  if (formatMoney(lo) === formatMoney(hi)) return `${formatMoney(lo)} a month`;
  return `${formatMoney(Math.max(0, lo))} to ${formatMoney(hi)} a month`;
}

const OPEN_KEY = "budget-year-open-groups";
const MODE_KEY = "budget-year-mode";

interface EditTarget {
  row: RowData;
  monthIdx: number;
  month: string;
  /** The clicked cell's position, for the desktop popover. Null when
   *  the editor opens as a phone sheet instead. */
  rect: { top: number; bottom: number; right: number } | null;
}

/** The budget builder — Budget's Year view (C56/C57, from the Stitch
 *  "Budget year" and "Budget year (Phone)" screens): ONE table for the
 *  whole year on desktop — one header row, one line per category, one
 *  number per cell, with a Plan / Spent / Left switch choosing what the
 *  number shows. Groups open and close (remembered on this device) and
 *  Income is the first group. The last row, "Left to assign", is fixed
 *  at the bottom and comes from the same summarizeMonth the Month view
 *  uses, so the two always agree. When a paid-once bill's monthly
 *  amounts keep saving toward NEXT year's bill after this year's is
 *  paid, a "Saved for next year's bills" row sits above Left to
 *  assign (C121.1): the Year column shows the group's yearly total,
 *  Left to assign is worked out from the monthly amounts, and that
 *  row is the difference — so income minus the group totals minus
 *  that row equals Left to assign, to the cent. Tapping a cell opens a small editor
 *  beside it; Annual cells explain their yearly amount instead. On a
 *  phone there is no 12-column table: a Left-to-assign card with 12
 *  bars (a month below zero hangs below the line), then group cards
 *  whose categories open into a 3-column grid of months. All numbers
 *  are the app's own, from the shared calculations. */
export function BudgetBuilder() {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const thisYear = Number(today.slice(0, 4));
  const currentMonth = today.slice(0, 7);
  const [year, setYear] = useState(thisYear);
  const [mode, setModeState] = useState<Mode>(() => {
    try {
      const m = localStorage.getItem(MODE_KEY);
      return m === "spent" || m === "left" ? m : "plan";
    } catch { return "plan"; }
  });
  // C141: Type sections (as always) or Group sections — remembered.
  const [viewBy, setViewBy] = useViewBy("year");
  const setMode = (m: Mode) => {
    setModeState(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* applies for this visit */ }
  };
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(OPEN_KEY);
      if (raw) return JSON.parse(raw) as Record<string, boolean>;
    } catch { /* fall through to the design's default */ }
    return { everyday: true };
  });
  const toggleGroup = (key: string) => setOpenGroups((prev) => {
    const next = { ...prev, [key]: !prev[key] };
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* applies for this visit */ }
    return next;
  });
  const [openCatId, setOpenCatId] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [editText, setEditText] = useState("");
  const [scope, setScope] = useState<"month" | "onwards">("month");
  const [editError, setEditError] = useState("");
  const [confirmStart, setConfirmStart] = useState(false);
  const [yearBusy, setYearBusy] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // C127 points 5+6: the table-vs-cards choice is decided by this
  // wrapper's measured width (the app's width where it lands), not
  // the screen — below the table's own minimum width the card layout
  // is used, and at table widths the first column (216px) leaves
  // "Non-Monthly/Annual" clear of the column line.
  const { ref: yearWrapRef, width: yearWrapW } = useMeasuredWidth<HTMLDivElement>();
  const showTable = budgetYearShowsTable(yearWrapW);

  const currentMonthIdx = year === thisYear ? Number(today.slice(5, 7)) - 1 : -1;

  /** The whole year from the shared calculations: for each month, the
   *  same monthCategories + summarizeMonth the Month view renders, so
   *  every figure here — Left to assign above all — agrees with it. */
  const yearData = useMemo(() => {
    const txns = allTxns(data);
    const summaries = MONTHS.map((mm) => {
      const month = `${year}-${mm}`;
      const cats = monthCategories(data, month, txns);
      return summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today);
    });
    const catById = new Map(data.categories.map((c) => [c.categoryId, c]));
    const rowById = new Map<string, RowData>();
    summaries.forEach((s, i) => {
      for (const line of s.lines) {
        let row = rowById.get(line.id);
        if (!row) {
          const cat = catById.get(line.id);
          const info = cat ? annualInfoOf(cat) : null;
          row = {
            id: line.id, name: line.name, kind: line.kind,
            // A month-entered Annual category's cells are typed like
            // any month's (C75) — only a year-entered one is read-only
            // here, explained from its yearly total.
            annual: info && info.entryBasis !== "month" ? info : null,
            cells: MONTHS.map(() => ({ plan: 0, spent: 0, left: 0 })),
            planRange: "",
          };
          rowById.set(line.id, row);
        }
        row.cells[i] = { plan: line.planned, spent: line.spent, left: line.left };
      }
    });
    for (const row of rowById.values()) row.planRange = planRangeText(row.cells);

    // Income: the plan lines by name, with what actually arrived (the
    // income categories' money in) as the "spent" side.
    const incomeCatIds = new Map<string, string>();
    for (const c of data.categories) if (kindOf(c) === "income") incomeCatIds.set(c.name, c.categoryId);
    const received = new Map<string, number>();
    for (const t of txns) {
      if (!t.categoryId || t.hidden || t.splitParent || t.paidFromGoalId) continue;
      if (![...incomeCatIds.values()].includes(t.categoryId)) continue;
      const key = `${t.categoryId}|${t.date.slice(0, 7)}`;
      received.set(key, (received.get(key) ?? 0) - t.amount);
    }
    const incomeNames = [...new Set(data.incomeLines.map((l) => l.line))];
    const incomeRows: RowData[] = incomeNames.map((name) => {
      const catId = incomeCatIds.get(name);
      const cells = MONTHS.map((mm) => {
        const month = `${year}-${mm}`;
        const plan = data.incomeLines.filter((l) => l.line === name && l.month === month).reduce((s, l) => s + Math.round(l.planned * 100), 0);
        const got = catId ? received.get(`${catId}|${month}`) ?? 0 : 0;
        return { plan, spent: got, left: plan - got };
      });
      return { id: `income:${name}`, name, kind: "income" as Kind, annual: null, cells, planRange: planRangeText(cells) };
    });
    // C124: the group's total (plannedIncomeCents) counts paycheck
    // saving on top of the take-home lines, so the rows used to add
    // to $72,000 under a $77,760 total. The difference is a row of
    // its own — "Saved from paychecks" — and the rows add up again.
    const savingCells: Cell[] = MONTHS.map((mm, i) => {
      const month = `${year}-${mm}`;
      const linesPlan = incomeRows.reduce((s, r) => s + r.cells[i]!.plan, 0);
      const plan = plannedIncomeCents(data, month) - linesPlan;
      return { plan, spent: 0, left: plan };
    });
    if (savingCells.some((c) => c.plan > 0)) {
      incomeRows.push({
        id: "income:__paycheck-saving", name: "Saved from paychecks", kind: "income" as Kind,
        annual: null, cells: savingCells, planRange: planRangeText(savingCells),
      });
    }
    const incomeTotals: Cell[] = MONTHS.map((mm, i) => {
      const month = `${year}-${mm}`;
      const plan = plannedIncomeCents(data, month);
      const spent = incomeRows.reduce((s, r) => s + r.cells[i]!.spent, 0);
      return { plan, spent, left: plan - spent };
    });

    const sectionTitle = (kind: string, fallback: string) => data.settings[`section_${kind}`] || fallback;
    const mergedTitle = data.settings["section_nonmonthly"] || data.settings["section_annual"] || data.settings["section_irregular"] || "Non-Monthly/Annual";
    // Annual and Non-monthly are one group (C78): the merged def
    // carries both kinds' rows, in the Annual group's old place.
    const defs: { key: string; kind: Kind; kinds: Kind[]; title: string }[] = [
      { key: "income", kind: "income", kinds: ["income"], title: sectionTitle("income", "Income") },
      { key: "everyday", kind: "everyday", kinds: ["everyday"], title: sectionTitle("everyday", "Everyday") },
      { key: "bill", kind: "bill", kinds: ["bill"], title: sectionTitle("bill", "Monthly bills") },
      { key: "nonmonthly", kind: "annual", kinds: ["annual", "irregular"], title: mergedTitle },
      { key: "saving", kind: "saving", kinds: ["saving"], title: sectionTitle("saving", "Saving") },
    ];
    // C118.1: the merged group's year figures come from the ONE
    // shared function the Non-Monthly/Annual page uses, so the two
    // pages show the same year total for the group.
    const groupYear = annualGroupYearCents(data, String(year), txns);
    const typeGroups: GroupData[] = defs.map((def) => {
      const rows = def.kind === "income" ? incomeRows : [...rowById.values()].filter((r) => def.kinds.includes(r.kind));
      const totals: Cell[] = MONTHS.map((_, i) => {
        if (def.kind === "income") return incomeTotals[i]!;
        const t = { plan: 0, spent: 0, left: 0 };
        for (const r of rows) { t.plan += r.cells[i]!.plan; t.spent += r.cells[i]!.spent; t.left += r.cells[i]!.left; }
        // Spending with no category yet counts against Everyday, as
        // the Month view's totals do, so the two screens agree.
        if (def.kind === "everyday") {
          t.spent += summaries[i]!.uncategorized;
          t.left -= summaries[i]!.uncategorized;
        }
        return t;
      });
      if (def.key !== "nonmonthly") return { key: def.key, title: def.title, rows, totals };
      for (const r of rows) {
        const y = groupYear.byCategory.get(r.id);
        if (y != null) r.yearPlanCents = y;
      }
      return { key: def.key, title: def.title, rows, totals, yearPlanTotal: groupYear.total };
    }).filter((g) => g.rows.length > 0 || g.key === "income");
    // C141: the same rows folded by GROUP (what a category is about).
    // Every row lands in exactly one group, and each group's totals
    // are the sums of its rows' cells — so the year adds up the same
    // both ways, to the cent. Income stays the sources list on top
    // (its rows are pay sources, not categories); unsorted spending
    // rides in Other, as it rides in Everyday in the Type view.
    let groups = typeGroups;
    if (viewBy === "group") {
      const incomeGroup = typeGroups.find((g) => g.key === "income");
      const byGroup: GroupData[] = [];
      for (const g of groupsOf(data)) {
        if (g.id === "income") continue;
        const rows = [...rowById.values()].filter((r) => {
          if (r.kind === "income") return false;
          const cat = catById.get(r.id);
          const gid = cat ? groupIdOf(data, cat) : r.kind === "saving" ? "saving" : r.kind === "transfer" ? "outside" : "other";
          return gid === g.id;
        });
        const totals: Cell[] = MONTHS.map((_, i) => {
          const t = { plan: 0, spent: 0, left: 0 };
          for (const r of rows) { t.plan += r.cells[i]!.plan; t.spent += r.cells[i]!.spent; t.left += r.cells[i]!.left; }
          if (g.id === "other") { t.spent += summaries[i]!.uncategorized; t.left -= summaries[i]!.uncategorized; }
          return t;
        });
        const hasUnsorted = g.id === "other" && summaries.some((s) => s.uncategorized > 0);
        if (rows.length === 0 && !hasUnsorted) continue;
        const yearPlanTotal = rows.reduce((s, r) => s + (r.yearPlanCents ?? r.cells.reduce((a, c) => a + c.plan, 0)), 0);
        byGroup.push({ key: `group:${g.id}`, title: g.name, rows, totals, yearPlanTotal, color: g.color });
      }
      groups = [...(incomeGroup ? [incomeGroup] : []), ...byGroup];
    }

    const leftToAssign = summaries.map((s) => s.leftToAssign);
    // C65: each month's planned income — the % view divides by it.
    const incomes = MONTHS.map((mm) => plannedIncomeCents(data, `${year}-${mm}`));
    return {
      groups, leftToAssign, leftYear: leftToAssign.reduce((s, v) => s + v, 0), incomes, incomeYear: incomes.reduce((s, v) => s + v, 0),
      // C121.1: money this year's monthly amounts set aside toward
      // NEXT year's paid-once bills. The year column shows the
      // group's yearly total ($4,770), while Left to assign is
      // worked out from the monthly allocations ($5,270) — this
      // line is the difference, shown on its own so the year adds
      // up: income − group totals − this = Left to assign.
      savedNextYear: groupYear.nextYearSavingTotal,
      savedNextYearByMonth: groupYear.nextYearSavingByMonth,
    };
  }, [data, year, today, viewBy]);

  const { groups, leftToAssign, leftYear, incomes, incomeYear, savedNextYear, savedNextYearByMonth } = yearData;
  const canStart = year === thisYear && !data.planYears.includes(year + 1);
  // C65: the same $ / % switch as the Month view (shared storage).
  const [unit, setUnitState] = useState<BudgetUnit>(() => loadBudgetUnit());
  const setUnit = (u: BudgetUnit) => { setUnitState(u); saveBudgetUnit(u); };
  /** A cell's number in the current unit: dollars, or the share of
   *  that month's planned income ("—" when the month has no income —
   *  a percentage needs income first). */
  const fmtVal = (v: number, monthIdx: number): string => {
    if (unit !== "%") return fmtNum(v);
    const inc = incomes[monthIdx] ?? 0;
    return inc > 0 ? `${Math.round((v / inc) * 100)}%` : "—";
  };
  const fmtYearVal = (v: number): string => {
    if (unit !== "%") return fmtNum(v);
    return incomeYear > 0 ? `${Math.round((v / incomeYear) * 100)}%` : "—";
  };

  // ---- Cell editor ---------------------------------------------------
  const openEditor = (row: RowData, monthIdx: number, rect: EditTarget["rect"]) => {
    const month = `${year}-${MONTHS[monthIdx]}`;
    setEdit({ row, monthIdx, month, rect });
    setEditText(String(basePlannedCents(data, row.id, month) / 100));
    setScope("month");
    setEditError("");
  };
  const openEditorFromCell = (e: ReactMouseEvent<HTMLButtonElement>, row: RowData, monthIdx: number) => {
    const r = e.currentTarget.getBoundingClientRect();
    openEditor(row, monthIdx, { top: r.top, bottom: r.bottom, right: r.right });
  };

  useEffect(() => {
    if (!edit) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setEdit(null); };
    const onDown = (e: PointerEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setEdit(null);
    };
    const onScroll = () => setEdit(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [edit]);

  useEffect(() => {
    if (edit && !edit.row.annual && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [edit]);

  const saveEdit = async () => {
    if (!edit || edit.row.annual) return;
    // C65: a percentage here means that share of THIS month's planned
    // income; it is worked out to dollars and only dollars are saved.
    const monthIncome = plannedIncomeCents(data, edit.month);
    const parsedEdit = parseBudgetInput(editText, monthIncome);
    if (parsedEdit?.pct != null && monthIncome <= 0) {
      setEditError("Add income first — a percentage needs this month's planned income.");
      return;
    }
    const cents = parsedEdit?.cents ?? null;
    if (cents === null || cents < 0) { setEditError("Enter an amount, like 450 or 450+25 — or a share of income, like 5%."); return; }
    // The same items guard as the Month view's editor (C35): a typed
    // total can never drop below the month's item list.
    const itemsHere = itemsTotalCents(itemsForTotals(data, edit.month, data.categories.find((c) => c.categoryId === edit.row.id)?.currency ?? mainCurrencyOf(data)), edit.row.id, edit.month);
    if (itemsHere > 0) {
      const guard = totalGuardError(cents + netMovesCents(data, edit.row.id, edit.month), itemsHere);
      if (guard) { setEditError(guard); return; }
    }
    const r = await act(
      () => api.setPlan({ categoryId: edit.row.id, month: edit.month, cents, scope }),
      {
        undoToast: `${edit.row.name} is now ${formatMoney(cents)}${scope === "onwards" ? " from that month on" : " for that month"}.`,
        optimistic: (d) => patchSetPlan(d, { categoryId: edit.row.id, month: edit.month, cents, scope }),
        failText: `${edit.row.name}'s amount for ${monthLabel(edit.month)}`,
      },
    );
    if (r) setEdit(null);
  };

  const editorBody = (withHeader: boolean) => {
    if (!edit) return null;
    const cell = edit.row.cells[edit.monthIdx]!;
    const annual = edit.row.annual;
    const diff = cell.left;
    return (
      <>
        {withHeader && (
          <div className="flex items-center justify-between gap-2 border-b border-outline-variant pb-2.5">
            <span className="t-label text-on-surface">{edit.row.name} · {MONTH_SHORT[edit.monthIdx]}</span>
            <button type="button" aria-label="Close" onClick={() => setEdit(null)} className="flex h-5 w-5 items-center justify-center text-on-surface-subtle hover:text-on-surface">
              <X size={16} aria-hidden />
            </button>
          </div>
        )}
        <div className="flex flex-col gap-2 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="t-body text-on-surface-muted">Plan</span>
            {annual ? (
              <span className="t-body num text-on-surface">{formatMoney(cell.plan)}</span>
            ) : (
              <label className="no-ring inline-flex w-24 items-center gap-1 rounded-control border border-primary bg-surface-subtle px-2 py-1">
                <span className="sr-only">Plan for {edit.row.name} in {monthName(edit.month)}</span>
                <span className="t-body-sm text-on-surface-subtle">{currencySymbol(data.categories.find((c) => c.categoryId === edit.row.id)?.currency || mainCurrencyOf(data))}</span>
                <input
                  ref={inputRef}
                  aria-label={`Plan for ${edit.row.name} in ${monthName(edit.month)}`}
                  inputMode="decimal"
                  value={editText}
                  onChange={(e) => { setEditText(e.target.value); setEditError(""); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); void saveEdit(); }
                    if (e.key === "Escape") { e.preventDefault(); setEdit(null); }
                  }}
                  className="num no-ring t-body-sm min-w-0 flex-1 bg-transparent text-right text-on-surface"
                />
              </label>
            )}
          </div>
          {!annual && (() => {
            const inc = plannedIncomeCents(data, edit.month);
            const p = parseBudgetInput(editText, inc);
            if (!p || p.pct === null) return null;
            return (
              <p className="t-body-sm num font-semibold text-primary">
                {inc > 0 ? `${p.pct}% of ${formatMoney(inc)} planned income = ${formatMoney(p.cents)}` : "Add income first — a percentage needs planned income."}
              </p>
            );
          })()}
          <div className="flex items-center justify-between gap-2">
            <span className="t-body text-on-surface-muted">Spent</span>
            <span className="t-body num text-on-surface">{formatMoney(cell.spent)}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="t-body text-on-surface-muted">{diff < 0 ? "Over" : "Left"}</span>
            <span className={`num ${diff < 0 ? "t-label-sm text-error" : "t-body text-on-surface"}`}>{formatMoney(Math.abs(diff))}</span>
          </div>
        </div>
        {annual ? (
          <div className="border-t border-outline-variant pt-2.5">
            <p className="t-body-sm text-on-surface-muted">
              This amount comes from the yearly total — {formatMoney(annual.yearlyCents)} a year. The monthly
              amounts are worked out from it, so they can&apos;t be typed here.
            </p>
            <PrimaryButton
              className="mt-3 w-full"
              onClick={() => { setEdit(null); nav.go({ page: "annual" }); }}
            >
              Change it in Non-Monthly/Annual
            </PrimaryButton>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1.5 border-t border-outline-variant pt-2">
              <label className="t-body flex min-h-8 cursor-pointer items-center gap-2 text-on-surface">
                <input type="radio" name="year-cell-scope" value="month" checked={scope === "month"} onChange={() => setScope("month")} className="size-4 shrink-0 accent-[var(--primary)]" />
                This month
              </label>
              <label className="t-body flex min-h-8 cursor-pointer items-center gap-2 text-on-surface">
                <input type="radio" name="year-cell-scope" value="onwards" checked={scope === "onwards"} onChange={() => setScope("onwards")} className="size-4 shrink-0 accent-[var(--primary)]" />
                This and later months
              </label>
            </div>
            {editError && <p role="alert" className="t-body-sm mt-2 text-error">{editError}</p>}
            <PrimaryButton className="mt-3 w-full" onClick={() => void saveEdit()}>Save</PrimaryButton>
          </>
        )}
      </>
    );
  };

  const startYear = async () => {
    setYearBusy(true);
    const r = await act(() => api.startNextYear({ year }), { toast: `${year + 1} is set up with this year's amounts.` });
    setYearBusy(false);
    setConfirmStart(false);
    if (r) setYear(year + 1);
  };

  const overIn = (row: RowData, monthIdx: number): boolean => {
    // Income rows never "go over" — receiving more than planned is not
    // overspending, so the dot belongs to spending rows only.
    if (row.kind === "income") return false;
    const month = `${year}-${MONTHS[monthIdx]}`;
    return month < currentMonth && isOver(row.cells[monthIdx]!.left);
  };
  const cellDetail = (row: RowData, monthIdx: number): string => {
    const cell = row.cells[monthIdx]!;
    const parts = [
      `${row.name}, ${monthLabel(`${year}-${MONTHS[monthIdx]}`)}: planned ${formatMoney(cell.plan)}, spent ${formatMoney(cell.spent)},`,
      cell.left < 0 ? `${formatMoney(-cell.left)} over` : `${formatMoney(cell.left)} left`,
    ];
    if (row.annual) parts.push(`— worked out from ${formatMoney(row.annual.yearlyCents)} a year`);
    return parts.join(" ");
  };

  const modeSwitch = (
    <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="tablist" aria-label="Year view shows">
      {(["plan", "spent", "left"] as Mode[]).map((m) => (
        <button
          key={m}
          type="button"
          role="tab"
          aria-selected={mode === m}
          onClick={() => setMode(m)}
          className={`rounded-sm px-2.5 py-1 capitalize transition-colors ${mode === m ? "t-label-sm bg-surface text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "t-body-sm text-on-surface-muted hover:text-on-surface"}`}
        >
          {m}
        </button>
      ))}
    </div>
  );

  return (
    <>
      {/* The same header as Budget's Month view, with the year switcher
          where the month switcher sits, Year selected, the Plan /
          Spent / Left switch, and Start next year as a quiet button. */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-[900px]:gap-4">
          <h1 className="t-headline-lg text-on-surface">Budget</h1>
          <div className="inline-flex items-center gap-1 rounded-control border border-outline-variant bg-surface px-1.5 py-1 shadow-[0_1px_2px_rgba(24,24,23,0.04)]">
            <button type="button" aria-label="Previous year" onClick={() => setYear(year - 1)} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
              <ChevronLeft size={18} aria-hidden />
            </button>
            <span className="t-label num px-2 text-on-surface">{year}</span>
            <button type="button" aria-label="Next year" onClick={() => setYear(year + 1)} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
              <ChevronRight size={18} aria-hidden />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="tablist" aria-label="Budget period">
            <button type="button" role="tab" aria-selected="false" onClick={() => nav.go({ page: "budget" })} className="t-body-sm rounded-sm px-3 py-1 text-on-surface-muted transition-colors hover:text-on-surface">Month</button>
            <button type="button" role="tab" aria-selected="true" className="t-label rounded-sm bg-surface px-3 py-1 text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]">Year</button>
          </div>
          {/* C134: the Planner — the whole year like a spreadsheet. */}
          <button type="button" onClick={() => nav.go({ page: "planner", tab: "budget", year })}
            className="t-label inline-flex min-h-9 items-center gap-1.5 rounded-control border border-outline-variant bg-surface px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-subtle">
            <LayoutGrid size={16} aria-hidden /> Planner
          </button>
          {modeSwitch}
          {/* C65: the $ / % switch, shared with the Month view. */}
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Show amounts as money or percentages">
            {(["$", "%"] as BudgetUnit[]).map((u) => (
              <button
                key={u}
                type="button"
                aria-pressed={unit === u}
                onClick={() => setUnit(u)}
                className={`t-label-sm rounded-sm px-2.5 py-1 ${unit === u ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`}
              >
                {u === "$" ? currencySymbol(mainCurrencyOf(data)) : u}
              </button>
            ))}
          </div>
          <ViewBySwitch value={viewBy} onChange={setViewBy} />
          {unit === "%" && incomeYear <= 0 && (
            <span className="t-body-sm text-on-surface-muted">Add income first — percentages need planned income.</span>
          )}
          {canStart && (
            <button
              type="button"
              onClick={() => setConfirmStart(true)}
              className="t-label rounded-control border border-outline-variant bg-surface px-3 py-1.5 text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface"
            >
              Start {year + 1}
            </button>
          )}
        </div>
      </header>

      <div ref={yearWrapRef}>
      {/* Desktop: ONE table for the whole year. The category column,
          the month header and the Left-to-assign row stay in place
          while the grid scrolls inside its card. Shown only when the
          measured container holds it (C127 point 6). */}
      <div className={`card relative mt-4 overflow-hidden min-[900px]:mt-5 ${showTable ? "block" : "hidden"}`}>
        <div className="max-h-[calc(100dvh-190px)] overflow-auto">
          <table className="w-full border-collapse text-left [&_td]:align-middle [&_th]:align-middle" style={{ tableLayout: "fixed", minWidth: YEAR_TABLE_MIN_PX }} aria-label={`Budget for ${year} by month`}>
            <colgroup>
              <col style={{ width: YEAR_FIRST_COLUMN_PX }} />
              {MONTHS.map((m) => <col key={m} />)}
              <col style={{ width: 84 }} />
            </colgroup>
            <thead>
              <tr className="h-9 border-b border-outline-variant bg-surface-subtle">
                <th scope="col" className="t-label sticky top-0 left-0 z-30 border-r border-outline-variant bg-surface-subtle pr-2 pl-4 text-on-surface-muted">Category</th>
                {MONTHS.map((m, i) => {
                  // C99: a small mark on a month with an extra paycheck.
                  const extraSrc = incomeSources(data).find((s) => extraMonthsInYear(s, year).includes(`${year}-${m}`));
                  return (
                    <th
                      key={m}
                      scope="col"
                      aria-current={i === currentMonthIdx ? "date" : undefined}
                      aria-label={extraSrc ? `${MONTH_SHORT[i]} — extra paycheck from ${extraSrc.name}` : undefined}
                      title={extraSrc ? `Extra paycheck from ${extraSrc.name} this month` : undefined}
                      className={`t-label-sm num sticky top-0 z-20 px-1.5 text-right ${i === currentMonthIdx ? "bg-primary-container/40 text-primary" : "bg-surface-subtle text-on-surface-muted"}`}
                    >
                      {MONTH_SHORT[i]}
                      {extraSrc && <span aria-hidden className="ml-0.5 inline-block size-1.5 rounded-full bg-warning align-middle" />}
                    </th>
                  );
                })}
                <th scope="col" className="t-label-sm num sticky top-0 z-20 bg-surface-subtle pr-4 pl-2 text-right text-on-surface-muted">Year</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant">
              {groups.map((group) => {
                const open = openGroups[group.key] ?? (viewBy === "group");
                return [
                  <tr key={`g-${group.key}`} className="h-9 bg-surface-subtle">
                    <td className="sticky left-0 z-10 border-r border-outline-variant bg-surface-subtle pr-2 pl-4 whitespace-nowrap">
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`${group.title} group`}
                        onClick={() => toggleGroup(group.key)}
                        className="inline-flex min-h-8 items-center gap-1"
                      >
                        {open ? <ChevronDown size={16} aria-hidden className="text-on-surface-muted" /> : <ChevronRight size={16} aria-hidden className="text-on-surface-muted" />}
                        {group.color && <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />}<span className="t-body-strong text-on-surface">{group.title}</span>
                      </button>
                    </td>
                    {group.totals.map((cell, i) => (
                      <td key={i} className={`t-body-sm num px-1.5 text-right font-bold text-on-surface ${i === currentMonthIdx ? "bg-primary-container/25" : ""}`}>
                        {fmtVal(valueOf(cell, mode), i)}
                      </td>
                    ))}
                    <td className="t-body-sm num pr-4 pl-2 text-right font-bold text-on-surface">
                      {fmtYearVal(groupYearValueOf(group, mode))}
                    </td>
                  </tr>,
                  ...(open ? group.rows.map((row, rowIdx) => (
                    <tr key={row.id} className="h-9 transition-colors hover:bg-surface-subtle">
                      <td className="sticky left-0 z-10 border-r border-outline-variant bg-surface pr-2 pl-4 whitespace-nowrap">
                        <div className="flex items-center gap-2 pl-2">
                          {group.color ? <GroupTile name={row.name} kind={row.kind} color={group.color} shadeIndex={rowIdx} size={20} iconSize={13} /> : <CatTile name={row.name} kind={row.kind} size={20} iconSize={13} />}
                          <span className="t-body-sm truncate text-on-surface">{row.name}</span>
                        </div>
                      </td>
                      {row.cells.map((cell, i) => {
                        const v = valueOf(cell, mode);
                        const over = overIn(row, i);
                        const tint = i === currentMonthIdx ? "bg-primary-container/25" : "";
                        const content = (
                          <>
                            {over && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-error" title={`Over in ${MONTH_SHORT[i]}`} />}
                            <span>{fmtVal(v, i)}</span>
                          </>
                        );
                        const cls = `t-body-sm num ${v === 0 ? "text-on-surface-subtle" : "text-on-surface"}`;
                        if (row.kind === "income") {
                          return (
                            <td key={i} className={`px-1.5 text-right ${tint}`}>
                              <span className={`inline-flex items-center justify-end gap-1 ${cls}`} title={cellDetail(row, i)}>{content}</span>
                            </td>
                          );
                        }
                        return (
                          <td key={i} className={`p-0 ${tint}`}>
                            <button
                              type="button"
                              title={cellDetail(row, i)}
                              aria-label={`${cellDetail(row, i)} — tap to ${row.annual ? "see where it comes from" : "change the planned amount"}`}
                              onClick={(e) => openEditorFromCell(e, row, i)}
                              className={`flex h-9 w-full items-center justify-end gap-1 px-1.5 text-right ${cls}`}
                            >
                              {content}
                            </button>
                          </td>
                        );
                      })}
                      <td className="t-body-sm num pr-4 pl-2 text-right font-medium text-on-surface">
                        {fmtYearVal(yearValueOf(row, mode))}
                      </td>
                    </tr>
                  )) : []),
                ];
              })}
            </tbody>
            <tfoot>
              {savedNextYear > 0 && (
                <tr className="h-9">
                  <td className="t-body-sm sticky bottom-9 left-0 z-30 border-t border-outline-variant border-r border-r-outline-variant bg-surface pr-2 pl-4 whitespace-nowrap text-on-surface-muted">
                    Saved for next year&apos;s charges
                  </td>
                  {savedNextYearByMonth.map((_, i) => (
                    <td key={i} className="t-body-sm num sticky bottom-9 z-20 border-t border-outline-variant bg-surface px-1.5 text-right text-on-surface-subtle" title="Already inside that month's Non-Monthly/Annual total above — this line only sets it apart in the year's total, so the year adds up">
                      —
                    </td>
                  ))}
                  <td className="t-body-sm num sticky bottom-9 z-20 border-t border-outline-variant bg-surface pr-4 pl-2 text-right text-on-surface-muted">
                    {fmtYearVal(savedNextYear)}
                  </td>
                </tr>
              )}
              <tr className="h-9">
                <td className="t-body-strong sticky bottom-0 left-0 z-30 border-t-2 border-outline border-r border-r-outline-variant bg-surface pr-2 pl-4 whitespace-nowrap text-on-surface">
                  Left to assign
                </td>
                {leftToAssign.map((v, i) => (
                  <td key={i} className={`t-body-sm num sticky bottom-0 z-20 border-t-2 border-outline bg-surface px-1.5 text-right font-semibold ${v < 0 ? "text-error" : "text-on-surface"}`}>
                    {fmtVal(v, i)}
                  </td>
                ))}
                <td className={`t-body-sm num sticky bottom-0 z-20 border-t-2 border-outline bg-surface pr-4 pl-2 text-right font-semibold ${leftYear < 0 ? "text-error" : "text-on-surface"}`}>
                  {fmtYearVal(leftYear)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {/* Narrow (measured, C127 point 6): no 12-column table. The
          year's Left-to-assign card with 12 bars — a month below zero
          hangs DOWN from the line (C57) — then one card per group; a
          category opens into its 12 months in a 3-column grid that
          can be tapped to edit. */}
      <div className={`mt-4 flex-col gap-3 ${showTable ? "hidden" : "flex"}`}>
        <section className="card flex flex-col gap-3 p-4" aria-label={`Left to assign for ${year}`}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="t-body text-on-surface-muted">Left to assign for the year</span>
            <span className={`t-headline-md num ${leftYear < 0 ? "text-error" : "text-primary"}`}>{formatMoney(leftYear)}</span>
          </div>
          {savedNextYear > 0 && (
            <div className="flex items-baseline justify-between gap-2">
              <span className="t-body-sm text-on-surface-muted">Saved for next year&apos;s charges</span>
              <span className="t-body-sm num text-on-surface-muted">{formatMoney(savedNextYear)}</span>
            </div>
          )}
          {/* C130: the shared readout on the year's bars — planned
              income, planned spending and saving, and what's left to
              assign, in the page's $ / % unit with the other unit
              small beside it. The figures are the table's own. */}
          <ChartFrame
            readouts={leftToAssign.map((v, i) => {
              const inc = incomes[i] ?? 0;
              const assigned = inc - v;
              const val = (x: number) => (unit === "%" ? fmtVal(x, i) : formatMoney(x));
              const other = (x: number) => (unit === "%" ? formatMoney(x) : inc > 0 ? `${Math.round((x / inc) * 100)}%` : undefined);
              return {
                title: monthLabel(`${year}-${MONTHS[i]}`),
                lines: [
                  { label: "Planned income", value: val(inc), sub: other(inc) },
                  { label: "Planned spending & saving", value: val(assigned), sub: other(assigned) },
                  { label: v < 0 ? "Too much assigned" : "Left to assign", value: val(Math.abs(v)), sub: other(Math.abs(v)), bold: true },
                ],
                note: `${year}-${MONTHS[i]}` === today.slice(0, 7) ? "so far" : undefined,
              };
            })}
            label={`Left to assign by month in ${year}`}
            xPctFor={(i) => ((i + 0.5) / 12) * 100}
          >
            {(active) => (
          <div className="grid grid-cols-12 gap-1.5" role="img" aria-label={`Left to assign by month: ${leftToAssign.map((v, i) => `${MONTH_SHORT[i]} ${formatMoney(v)}`).join(", ")}`}>
            {leftToAssign.map((v, i) => {
              const maxAbs = Math.max(1, ...leftToAssign.map((x) => Math.abs(x)));
              const pct = Math.round((Math.abs(v) / maxAbs) * 100);
              return (
                <div key={i} className="flex flex-col items-center gap-1" title={`${MONTH_SHORT[i]}: ${formatMoney(v)}`}>
                  <div className="flex h-16 w-full flex-col" style={{ outline: active === i ? "2px solid var(--primary)" : undefined, outlineOffset: 2 }}>
                    <div className="flex flex-1 items-end justify-center border-b border-outline">
                      {v > 0 && <div className="w-full rounded-t-sm bg-primary" style={{ height: `${pct}%` }} />}
                    </div>
                    <div className="flex flex-1 justify-center">
                      {v < 0 && <div className="w-full rounded-b-sm bg-error" style={{ height: `${pct}%` }} />}
                    </div>
                  </div>
                  <span className={`text-[10px] ${v < 0 ? "font-bold text-error" : "text-on-surface-subtle"}`}>{MONTH_INITIAL[i]}</span>
                </div>
              );
            })}
          </div>
            )}
          </ChartFrame>
        </section>

        {groups.map((group) => (
          <section key={group.key} className="card overflow-hidden" aria-label={group.title}>
            <div className="flex min-h-12 items-center justify-between gap-3 border-b border-outline-variant bg-surface-subtle px-4 py-3">
              <span className="t-title flex items-center gap-2 text-on-surface">{group.color && <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ backgroundColor: group.color }} />}{group.title}</span>
              <span className="t-body-strong num text-on-surface">{unit === "%" ? fmtYearVal(groupYearValueOf(group, mode)) : formatMoney(groupYearValueOf(group, mode))}</span>
            </div>
            <div className="divide-y divide-outline-variant">
              {group.rows.map((row, rowIdx) => {
                const open = openCatId === row.id;
                const expandable = row.kind !== "income";
                return (
                  <div key={row.id}>
                    <button
                      type="button"
                      aria-expanded={expandable ? open : undefined}
                      disabled={!expandable}
                      onClick={() => expandable && setOpenCatId(open ? null : row.id)}
                      className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        {group.color ? <GroupTile name={row.name} kind={row.kind} color={group.color} shadeIndex={rowIdx} size={32} iconSize={18} /> : <CatTile name={row.name} kind={row.kind} size={32} iconSize={18} />}
                        <span className="min-w-0">
                          <span className="t-body block truncate font-medium text-on-surface">{row.name}</span>
                          <span className="t-label-sm block text-on-surface-subtle">{row.planRange}</span>
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="t-body num font-medium text-on-surface">{unit === "%" ? fmtYearVal(yearValueOf(row, mode)) : formatMoney(yearValueOf(row, mode))}</span>
                        {expandable && (open
                          ? <ChevronDown size={18} aria-hidden className="text-on-surface-muted" />
                          : <ChevronRight size={18} aria-hidden className="text-on-surface-muted" />)}
                      </span>
                    </button>
                    {expandable && open && (
                      <div className="border-t border-outline-variant bg-surface-subtle px-4 pt-1 pb-3">
                        <div className="grid grid-cols-3 gap-2 pt-2">
                          {row.cells.map((cell, i) => {
                            const v = valueOf(cell, mode);
                            const over = overIn(row, i);
                            return (
                              <button
                                key={i}
                                type="button"
                                aria-label={`${cellDetail(row, i)} — tap to ${row.annual ? "see where it comes from" : "change the planned amount"}`}
                                onClick={() => openEditor(row, i, null)}
                                className={`flex min-h-11 items-center justify-between rounded-control border px-2.5 py-1.5 text-left ${i === currentMonthIdx ? "border-primary bg-primary-container/25" : "border-outline-variant bg-surface"}`}
                              >
                                <span className="t-label-sm inline-flex items-center gap-1 text-on-surface-muted">
                                  {MONTH_SHORT[i]}
                                  {over && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-error" />}
                                </span>
                                <span className={`t-body-sm num ${v === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{fmtVal(v, i)}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      </div>

      {/* The cell editor: a small box beside the cell on desktop, a
          sheet on the phone. Annual cells explain the yearly amount
          and link to it instead of offering a number to type. */}
      {edit && edit.rect && (
        <div
          ref={popRef}
          role="dialog"
          aria-label={`${edit.row.name}, ${monthName(edit.month)}`}
          className="fixed z-50 w-60 rounded-card border border-outline-variant bg-surface p-3.5 text-left shadow-[0_8px_24px_rgba(24,24,23,0.12)]"
          style={(() => {
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const left = Math.min(Math.max(8, edit.rect.right - 240), Math.max(8, vw - 248));
            const top = edit.rect.bottom + 6 + 330 <= vh ? edit.rect.bottom + 6 : Math.max(8, edit.rect.top - 336);
            return { left, top };
          })()}
        >
          {editorBody(true)}
        </div>
      )}
      <Sheet title={edit ? `${edit.row.name} · ${MONTH_SHORT[edit.monthIdx]}` : ""} open={edit != null && edit.rect === null} onClose={() => setEdit(null)}>
        {edit && edit.rect === null && editorBody(false)}
        {/* Room at the end, as in the More sheet (C53): the host's own
            bar can cover the sheet's last row. */}
        <div aria-hidden className="h-10" />
      </Sheet>

      <Sheet title={`Start ${year + 1}?`} open={confirmStart} onClose={() => setConfirmStart(false)}>
        <p className="t-body text-on-surface-muted">
          Copies this year&apos;s category names and monthly amounts into {year + 1}. One-off changes and notes
          are left behind. Annual categories keep their yearly amounts.
        </p>
        <PrimaryButton className="mt-4 w-full" disabled={yearBusy} onClick={() => void startYear()}>
          {yearBusy ? "Setting up…" : `Start ${year + 1}`}
        </PrimaryButton>
        <OutlineButton className="mt-2 w-full" onClick={() => setConfirmStart(false)}>Not yet</OutlineButton>
      </Sheet>
    </>
  );
}
