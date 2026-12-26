import { useMemo, useRef, useState } from "react";
import { FileDrop, readPdf } from "../file-drop";
import { payslipText } from "../statement";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Link2, StickyNote, Upload } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Sheet } from "../ui";
import { ViewBySwitch } from "../design";
import { useViewBy, groupsOf, groupIdOf } from "../groups";
import { formatMoney } from "../money";
import {
  allTxns, annualInfoOf, incomeSources, monthCategories, plannedIncomeCents, type AppData,
} from "../adapter";
import { summarizeMonth } from "../money";
import {
  countedVsArrived, isEvenedOut, matchDeposits, monthIncome, paydaysInMonth, savingLinesCents,
  takeHomeCents, type IncomeSource, type PayslipLine,
} from "../paychecks";
import { depositsForSources } from "./Income";
import {
  GridHistory, fillRightChanges, formatPlannerPct, parseIncomeImport, parsePlannerCell, parsePlannerPct, pasteBlockChanges,
  paycheckSavingRows, plannerSummary, selectionStats, spreadYearTotal, takeHomeDifference, totalIncomeOf, usualAmountCents,
  isDuplicatePayslip, type CellChange, type PayslipColumn,
} from "../planner";
import { itemsForMonth, itemMonthlyCents, toItem } from "../items";
import { monthLabel } from "../say";
import { api } from "../api";
import { patchAnnualCategory, patchSetPlan, patchSetting } from "../optimistic";
import { useMeasuredWidth } from "../layout";

// The Planner (C134 + C138 + C139): the whole year like a spreadsheet,
// budget and income together, on one page with two tabs. It reads the
// SAME plan, items, paychecks and incomes as Budget and Income —
// monthCategories / plannedIncomeCents / monthIncome for every figure,
// setPlan / saveCategory / saveSetting for every save — so there is no
// second place for any number. The only things stored for the Planner
// itself are cell notes, the row order, the saving lines' Retirement /
// Goals parts, the retirement target and the "Other income" rows the
// person names (settings values, like the paycheck sources are).

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthOf = (year: number, idx: number) => `${year}-${String(idx + 1).padStart(2, "0")}`;

// ---- Settings-backed planner extras ----------------------------------------

interface OtherIncome { rows: { id: string; name: string }[]; values: Record<string, number>; notes: Record<string, string> }
function readOtherIncome(data: AppData): OtherIncome {
  try {
    const raw = data.settings["planner_other_income"];
    if (raw) {
      const p = JSON.parse(raw) as OtherIncome;
      if (Array.isArray(p.rows) && p.values) return { rows: p.rows, values: p.values, notes: p.notes ?? {} };
    }
  } catch { /* fall through */ }
  return {
    rows: [
      { id: "oi_stock", name: "Stock sold" }, { id: "oi_points", name: "Card points" },
      { id: "oi_bonus", name: "Bonus" }, { id: "oi_refund", name: "Refund" }, { id: "oi_gift", name: "Gift" },
    ],
    values: {}, notes: {},
  };
}
const readJson = <T,>(data: AppData, key: string, fallback: T): T => {
  try {
    const raw = data.settings[key];
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
};

// ---- Budget tab row model ----------------------------------------------------

interface PRow {
  id: string; name: string; kind: string; section: string;
  planned: number[]; spent: number[];
  /** Calculated rows (paycheck lines, group/summary rows) look plain
   *  and cannot be typed in; typed rows carry the light yellow tint. */
  calc: boolean;
  annualOnceYear?: boolean; // year-entered paid-once: a month cell asks to change the year
  item?: boolean;
}

const INPUT_CELL_BG = "bg-[#fdf6d8] dark:bg-[#4a3f14]";

export function Planner({ tab, year: yearProp }: { tab: "budget" | "income"; year: number }) {
  const nav = useNav();
  const { today } = useMonth();
  const [year, setYear] = useState(yearProp);
  const goTab = (t: "budget" | "income", y = year) => nav.go({ page: "planner", tab: t, year: y });
  const setYearBoth = (y: number) => { setYear(y); nav.go({ page: "planner", tab, year: y }); };
  return (
    <div data-no-swipe="true">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="t-headline-lg text-on-surface">Planner</h1>
          <div className="inline-flex items-center gap-1 rounded-control border border-outline-variant bg-surface px-1.5 py-1">
            <button type="button" aria-label="Previous year" onClick={() => setYearBoth(year - 1)} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle"><ChevronLeft size={18} aria-hidden /></button>
            <span className="t-label num px-2 text-on-surface">{year}</span>
            <button type="button" aria-label="Next year" onClick={() => setYearBoth(year + 1)} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle"><ChevronRight size={18} aria-hidden /></button>
          </div>
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="tablist" aria-label="Planner tabs">
            {(["budget", "income"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => goTab(t)}
                className={`t-label-sm rounded-sm px-3 py-1.5 capitalize ${tab === t ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted"}`}>
                {t === "budget" ? "Budget" : "Income"}
              </button>
            ))}
          </div>
        </div>
        <CopyYear year={year} onDone={(y) => setYearBoth(y)} />
      </header>
      {tab === "budget" ? <PlannerBudget year={year} today={today} /> : <PlannerIncome year={year} today={today} />}
    </div>
  );
}

/** "Copy 2026 to 2027" (C134): same amounts, or raised by a percent.
 *  Category amounts go through setPlan for every month of the new
 *  year (Annual yearly amounts through saveCategory); paychecks carry
 *  themselves — their schedules already reach into the new year. */
function CopyYear({ year, onDone }: { year: number; onDone: (y: number) => void }) {
  const data = useData();
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [raise, setRaise] = useState("");
  const run = async (factor: number) => {
    const target = year + 1;
    const changes: { categoryId: string; month: string; cents: number }[] = [];
    const txns = allTxns(data);
    for (const c of data.categories) {
      if (!c.active || !c.categoryId) continue;
      const info = annualInfoOf(c);
      if (info && info.entryBasis !== "month") continue; // yearly amounts carry themselves
      for (let i = 0; i < 12; i++) {
        const src = monthCategories(data, monthOf(year, i), txns).find((l) => l.id === c.categoryId);
        if (!src) continue;
        changes.push({ categoryId: c.categoryId, month: monthOf(target, i), cents: Math.round(src.planned * factor) });
      }
    }
    const annualRaises = data.categories.filter((c) => {
      const info = annualInfoOf(c);
      return c.active && info && info.entryBasis !== "month" && factor !== 1;
    });
    const r = await act(async () => {
      let last: unknown = null;
      for (const ch of changes) last = await api.setPlan({ categoryId: ch.categoryId, month: ch.month, cents: Math.max(0, ch.cents), scope: "month" });
      for (const c of annualRaises) {
        const info = annualInfoOf(c)!;
        last = await api.saveCategory({
          id: c.categoryId, name: c.name, kind: (c.kind || "irregular") as never,
          yearlyCents: Math.round(info.yearlyCents * factor), annualType: info.annualType, dueMonth: info.dueMonth,
        });
      }
      return last as { actionId?: string };
    }, {
      toast: `${target} is planned from ${year}${factor !== 1 ? `, raised by ${Math.round((factor - 1) * 100)}%` : ""}.`,
      optimistic: (d) => {
        let out = d;
        for (const ch of changes) out = patchSetPlan(out, { categoryId: ch.categoryId, month: ch.month, cents: Math.max(0, ch.cents), scope: "month" });
        for (const c of annualRaises) {
          const info = annualInfoOf(c)!;
          out = patchAnnualCategory(out, { id: c.categoryId, yearlyCents: Math.round(info.yearlyCents * factor), annualType: info.annualType, dueMonth: info.dueMonth });
        }
        return out;
      },
      failText: `Copying ${year} to ${target}`,
    });
    if (r) { setOpen(false); onDone(target); }
  };
  return (
    <>
      <Button onClick={() => setOpen(true)}>Copy {year} to {year + 1}</Button>
      <Sheet title={`Copy ${year} to ${year + 1}`} open={open} onClose={() => setOpen(false)}>
        <p className="t-body text-on-surface-muted">Plan {year + 1} while {year} is still running. Paychecks carry themselves — their paydays already reach into {year + 1}.</p>
        <div className="mt-4 flex flex-col gap-2.5">
          <Button look="main" onClick={() => void run(1)}>Same amounts</Button>
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">Raise by (percent)</span>
            <input aria-label="Raise by percent" inputMode="decimal" value={raise} onChange={(e) => setRaise(e.target.value)} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" placeholder="3" />
          </label>
          <Button disabled={!(Number(raise) > 0)} onClick={() => void run(1 + Number(raise) / 100)}>Raise by {raise || "…"}%</Button>
        </div>
      </Sheet>
    </>
  );
}

// ===========================================================================
// Budget tab
// ===========================================================================

function PlannerBudget({ year, today }: { year: number; today: string }) {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const { ref: wrapRef, width: wrapW } = useMeasuredWidth<HTMLDivElement>();
  const phone = wrapW > 0 && wrapW < 700;
  const currentIdx = year === Number(today.slice(0, 4)) ? Number(today.slice(5, 7)) - 1 : -1;
  const [monthsShown, setMonthsShown] = useState<number | null>(null);
  const shown = monthsShown ?? (phone ? 3 : 12);
  const [startIdx, setStartIdx] = useState(() => Math.max(0, Math.min(9, (Number(today.slice(5, 7)) - 1) - 1)));
  const [pctBasis, setPctBasis] = useState<"income" | "takehome">("income");
  const [showMode, setShowMode] = useState<"plan" | "spent" | "both">("plan");
  const [notesOn, setNotesOn] = useState(false);
  const [viewBy, setViewBy] = useViewBy("planner");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [openItems, setOpenItems] = useState<ReadonlySet<string>>(new Set());
  const [sel, setSel] = useState<{ row: number; col: number } | null>(null);
  const [selEnd, setSelEnd] = useState<{ row: number; col: number } | null>(null);
  const [editing, setEditing] = useState<{ row: number; col: number; text: string; pct?: boolean } | null>(null);
  const [editError, setEditError] = useState("");
  const [hint, setHint] = useState("");
  const [badCells, setBadCells] = useState<ReadonlySet<string>>(new Set());
  const [noteFor, setNoteFor] = useState<{ rowId: string; monthIdx: number } | null>(null);
  const [noteText, setNoteText] = useState("");
  const [yearEdit, setYearEdit] = useState<{ row: PRow; text: string; mode: "evenly" | "months-left" } | null>(null);
  const [pendingStep, setPendingStep] = useState<{ step: { label: string; changes: CellChange[] }; annual?: { row: PRow; yearlyCents: number } } | null>(null);
  const [phoneMonth, setPhoneMonth] = useState(currentIdx >= 0 ? currentIdx : 0);
  const [phoneYearTotals, setPhoneYearTotals] = useState(false);
  const historyRef = useRef(new GridHistory());
  const [, forceHist] = useState(0);
  const dragRef = useRef(false);

  const notes = readJson<Record<string, string>>(data, "planner_notes", {});
  const rowOrder = readJson<string[]>(data, "planner_row_order", []);
  const savingParts = readJson<Record<string, "retirement" | "goals">>(data, "planner_saving_parts", {});
  const retTarget = readJson<{ mode: "pct" | "cents"; value: number } | null>(data, "planner_retirement_target", null);
  const other = readOtherIncome(data);
  const otherByMonth = useMemo(() => Array.from({ length: 12 }, (_, i) =>
    Object.entries(other.values).filter(([k]) => k.endsWith(`|${i}`)).reduce((s, [, v]) => s + v, 0)),
  [other]);

  const model = useMemo(() => {
    const txns = allTxns(data);
    const sources = incomeSources(data);
    const income: number[] = [];
    const takeHome: number[] = [];
    const paycheckSaving: number[] = [];
    const lineMap = new Map<string, PRow>();
    const order: string[] = [];
    for (let i = 0; i < 12; i++) {
      const month = monthOf(year, i);
      const mi = monthIncome(sources, month);
      income.push(plannedIncomeCents(data, month) + (otherByMonth[i] ?? 0));
      takeHome.push(mi.takeHomeCents + (otherByMonth[i] ?? 0));
      paycheckSaving.push(mi.savingCents);
      const cats = monthCategories(data, month, txns);
      const summary = summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today);
      for (const line of summary.lines) {
        let row = lineMap.get(line.id);
        if (!row) {
          const cat = data.categories.find((c) => c.categoryId === line.id);
          const info = cat ? annualInfoOf(cat) : null;
          row = {
            id: line.id, name: line.name, kind: line.kind, section: "",
            planned: Array(12).fill(0), spent: Array(12).fill(0),
            calc: line.id === "paycheck_saving",
            annualOnceYear: !!(info && info.annualType === "once" && info.entryBasis !== "month"),
          };
          lineMap.set(line.id, row);
          order.push(line.id);
        }
        row.planned[i] = line.planned;
        row.spent[i] = line.spent;
      }
    }
    // Row order: the person's stored order first, then the rest as they come.
    const ordered = [...order].sort((a, b) => {
      const ia = rowOrder.indexOf(a); const ib = rowOrder.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
    const rows = ordered.map((id) => lineMap.get(id)!).filter((r) => r.kind !== "income" && r.kind !== "transfer");
    const partOf = (l: { id: string; name: string }): "retirement" | "goals" => {
      if (l.id === "paycheck_saving") return "retirement";
      const chosen = savingParts[l.id];
      if (chosen) return chosen;
      const goalLinked = data.goals.some((g) => g.planCategoryId === l.id);
      return goalLinked || /goal/i.test(l.name) ? "goals" : "retirement";
    };
    const summaryCalc = plannerSummary({
      income, takeHome, paycheckSaving,
      // The "From paychecks" line is NOT passed as a line: it is the
      // paycheckSaving argument itself (plannerSummary puts it in
      // Retirement), so passing it twice would count it twice.
      lines: rows.filter((r) => r.id !== "paycheck_saving").map((r) => ({ id: r.id, name: r.name, kind: r.kind, planned: r.planned, spent: r.spent })),
      savingPartOf: (l) => partOf(l),
    });
    // Paycheck saving lines (401(k), Roth, HSA…) as calculated rows in
    // Retirement: straight from the Income tab, never typed here.
    const paycheckRows: PRow[] = paycheckSavingRows(sources, year).map((l) => ({
      id: `payline:${l.name}`, name: l.name, kind: "saving", section: "retirement", planned: l.planned, spent: l.planned, calc: true,
    }));
    return { income, takeHome, paycheckSaving, rows, summaryCalc, paycheckRows, partOf };
  }, [data, year, today, otherByMonth, rowOrder, savingParts]);

  const { income, rows, summaryCalc } = model;
  const basisIncome = pctBasis === "income" ? income : model.takeHome;

  // Sections in the C138.4 order (Type view) or by group (C141 switch).
  const sections = useMemo(() => {
    const catById = new Map(data.categories.map((c) => [c.categoryId, c]));
    // 401(k), Roth, HSA … are what "From paychecks" is made of, so they
    // stand right under it.
    const placePaycheckRows = (list: PRow[]) => {
      const at = list.findIndex((r) => r.id === "paycheck_saving");
      list.splice(at === -1 ? list.length : at + 1, 0, ...model.paycheckRows);
    };
    if (viewBy === "group") {
      const out: { key: string; title: string; rows: PRow[] }[] = [];
      for (const g of groupsOf(data)) {
        const grows = rows.filter((r) => {
          if (r.id === "paycheck_saving") return g.id === "saving";
          const cat = catById.get(r.id);
          return cat ? groupIdOf(data, cat) === g.id : g.id === "other";
        });
        if (g.id === "saving") placePaycheckRows(grows);
        if (grows.length) out.push({ key: `g:${g.id}`, title: g.name, rows: grows });
      }
      return out;
    }
    const bySection = (key: string) => rows.filter((r) => {
      if (key === "retirement") return r.kind === "saving" && model.partOf(r) === "retirement";
      if (key === "goals-part") return r.kind === "saving" && model.partOf(r) === "goals";
      if (key === "bill") return r.kind === "bill";
      if (key === "everyday") return r.kind === "everyday";
      return r.kind === "irregular" || r.kind === "annual";
    });
    const defs: { key: string; title: string }[] = [
      { key: "retirement", title: "Retirement" }, { key: "goals-part", title: "Goals" },
      { key: "bill", title: "Monthly bills" }, { key: "everyday", title: "Everyday" },
      { key: "nonmonthly", title: "Non-Monthly/Annual" },
    ];
    return defs.map((d) => {
      const srows = bySection(d.key);
      if (d.key === "retirement") placePaycheckRows(srows);
      return { ...d, rows: srows };
    }).filter((s) => s.rows.length > 0);
  }, [data, rows, viewBy, model]);

  // Flat display list: summary rows, then sections with their rows and items.
  interface DRow { row: PRow; depth: number; sectionKey?: string; sectionTitle?: string; isSection?: boolean }
  const displayRows = useMemo(() => {
    const out: DRow[] = [];
    for (const s of sections) {
      out.push({ row: sectionRowOf(s.key, s.title, s.rows), depth: 0, sectionKey: s.key, sectionTitle: s.title, isSection: true });
      if (collapsed[s.key]) continue;
      for (const r of s.rows) {
        out.push({ row: r, depth: r.id.startsWith("payline:") ? 2 : 1 });
        if (openItems.has(r.id)) {
          const items = (data.items ?? []).map(toItem);
          for (const item of itemsForMonth(items, r.id, monthOf(year, 0)).concat(
            items.filter((it) => it.categoryId === r.id && !itemsForMonth(items, r.id, monthOf(year, 0)).some((x) => x.itemId === it.itemId)),
          )) {
            out.push({
              row: {
                id: `item:${item.itemId}`, name: item.name, kind: r.kind, section: "",
                planned: Array.from({ length: 12 }, (_, i) => itemMonthlyCents(item, monthOf(year, i))),
                spent: Array(12).fill(0), calc: true, item: true,
              },
              depth: 2,
            });
          }
        }
      }
    }
    return out;
  }, [sections, collapsed, openItems, data, year]);

  function sectionRowOf(key: string, title: string, all: PRow[]): PRow {
    // The pay lines are parts of "From paychecks", never on top of it.
    const srows = all.some((r) => r.id === "paycheck_saving") ? all.filter((r) => !r.id.startsWith("payline:")) : all;
    const planned = Array.from({ length: 12 }, (_, i) => srows.reduce((s, r) => s + (r.planned[i] ?? 0), 0));
    const spent = Array.from({ length: 12 }, (_, i) => srows.reduce((s, r) => s + (r.spent[i] ?? 0), 0));
    return { id: `section:${key}`, name: title, kind: "", section: key, planned, spent, calc: true };
  }

  const visibleMonths = useMemo(() => {
    const start = Math.max(0, Math.min(startIdx, 12 - shown));
    return Array.from({ length: shown }, (_, k) => start + k).filter((i) => i < 12);
  }, [startIdx, shown]);

  // ---- Saving edits -----------------------------------------------------------

  const applyChanges = async (changes: CellChange[], label: string) => {
    if (changes.length === 0) return;
    // A closed month asks before a change (C134).
    const closedHit = changes.some((c) => (data.settings[`closed:${monthOf(year, c.monthIdx)}`] ?? "") !== "");
    if (closedHit && !pendingStep) {
      setPendingStep({ step: { label, changes } });
      return;
    }
    historyRef.current.push({ label, changes });
    forceHist((v) => v + 1);
    const real = changes.filter((c) => !c.rowId.startsWith("payline:") && !c.rowId.startsWith("item:") && c.rowId !== "paycheck_saving");
    await act(async () => {
      let last: unknown = null;
      for (const c of real) last = await api.setPlan({ categoryId: c.rowId, month: monthOf(year, c.monthIdx), cents: c.after, scope: "month" });
      return last as { actionId?: string };
    }, {
      toast: label,
      optimistic: (d) => real.reduce((acc, c) => patchSetPlan(acc, { categoryId: c.rowId, month: monthOf(year, c.monthIdx), cents: c.after, scope: "month" }), d),
      failText: label,
    });
  };

  const applyAnnualYear = async (row: PRow, yearlyCents: number, label: string) => {
    const cat = data.categories.find((c) => c.categoryId === row.id);
    if (!cat) return;
    const info = annualInfoOf(cat);
    if (!info) return;
    historyRef.current.push({ label, changes: row.planned.map((before, i) => ({ rowId: row.id, monthIdx: i, before, after: spreadYearTotal(yearlyCents, "evenly", row.planned, 0)[i] ?? before })) });
    forceHist((v) => v + 1);
    await act(() => api.saveCategory({
      id: cat.categoryId, name: cat.name, kind: (cat.kind || "irregular") as never,
      yearlyCents, annualType: info.annualType, dueMonth: info.dueMonth,
    }), {
      toast: label,
      optimistic: (d) => patchAnnualCategory(d, { id: cat.categoryId, yearlyCents, annualType: info.annualType, dueMonth: info.dueMonth }),
      failText: `${row.name}'s year amount`,
    });
  };

  const undoRedo = async (dir: "undo" | "redo") => {
    const step = dir === "undo" ? historyRef.current.undo() : historyRef.current.redo();
    forceHist((v) => v + 1);
    if (!step) return;
    const inverse = step.changes.map((c) => ({ ...c, after: dir === "undo" ? c.before : c.after, before: c.after }));
    const real = inverse.filter((c) => !c.rowId.startsWith("payline:") && !c.rowId.startsWith("item:"));
    await act(async () => {
      let last: unknown = null;
      for (const c of real) last = await api.setPlan({ categoryId: c.rowId, month: monthOf(year, c.monthIdx), cents: c.after, scope: "month" });
      return last as { actionId?: string };
    }, {
      toast: dir === "undo" ? `Undid: ${step.label}` : `Redid: ${step.label}`,
      optimistic: (d) => real.reduce((acc, c) => patchSetPlan(acc, { categoryId: c.rowId, month: monthOf(year, c.monthIdx), cents: c.after, scope: "month" }), d),
      failText: step.label,
    });
  };

  // ---- Cell editing -------------------------------------------------------------

  const rowAt = (idx: number): PRow | null => displayRows[idx]?.row ?? null;
  const isEditable = (row: PRow) => !row.calc && !row.item;

  const startEdit = (rIdx: number, monthIdx: number, initial?: string) => {
    const row = rowAt(rIdx);
    if (!row || !isEditable(row)) return;
    setSel({ row: rIdx, col: monthIdx });
    setSelEnd(null);
    setEditing({ row: rIdx, col: monthIdx, text: initial ?? String((row.planned[monthIdx] ?? 0) / 100) });
    setEditError("");
  };

  const commitEdit = async (move: "down" | "right" | "stay") => {
    if (!editing) return;
    const row = rowAt(editing.row);
    const monthIdx = editing.col;
    setEditing(null);
    if (!row) return;
    // Paid-once year-entered rows keep their own rule (C134): typing in
    // a month asks to change the year amount instead.
    if (row.annualOnceYear) {
      const parsed = editing.pct
        ? (() => { const p = parsePlannerPct(editing.text); return p === null ? { cents: null, error: "That percentage can't be read." } : { cents: Math.round((p / 100) * (income[monthIdx] ?? 0)), error: null }; })()
        : parsePlannerCell(editing.text, income[monthIdx] ?? 0);
      if (parsed.cents === null) { setEditError(parsed.error ?? ""); return; }
      const others = row.planned.reduce((s, v, i) => s + (i === monthIdx ? 0 : v), 0);
      setYearEdit({ row, text: String((others + parsed.cents) / 100), mode: "evenly" });
      setHint(`“${row.name}” is planned by the year — change the year amount and the months follow in twelve equal parts.`);
      return;
    }
    // Typing in the percent column (C134): the percent is read and the
    // AMOUNT changes — the cell saves money, never a percent.
    const parsed = editing.pct
      ? (() => {
          const p = parsePlannerPct(editing.text);
          if (p === null) return { cents: null, pct: null, error: "That percentage can't be read." } as const;
          if ((income[monthIdx] ?? 0) <= 0) return { cents: null, pct: p, error: "Add income first — a percentage needs this month's planned income." } as const;
          return { cents: Math.round((p / 100) * (income[monthIdx] ?? 0)), pct: p, error: null } as const;
        })()
      : parsePlannerCell(editing.text, income[monthIdx] ?? 0);
    if (parsed.cents === null) { setEditError(parsed.error ?? "That isn't a number."); return; }
    setEditError("");
    if (parsed.pct != null) {
      setHint(`${parsed.pct}% of ${MONTH_SHORT[monthIdx]}'s income (${formatMoney(income[monthIdx] ?? 0)}) = ${formatMoney(parsed.cents)} — saved as money.`);
    }
    const before = row.planned[monthIdx] ?? 0;
    if (parsed.cents !== before) {
      void applyChanges([{ rowId: row.id, monthIdx, before, after: parsed.cents }], `${row.name}, ${MONTH_SHORT[monthIdx]}: ${formatMoney(parsed.cents)}`);
      if (parsed.cents < 0 && (row.kind === "irregular" || row.kind === "annual")) {
        setNoteFor({ rowId: row.id, monthIdx });
        setNoteText(notes[`${row.id}|${monthOf(year, monthIdx)}`] ?? "");
        setHint("Money coming back — add a note saying what it is.");
      }
    }
    if (move === "down") setSel({ row: Math.min(displayRows.length - 1, editing.row + 1), col: monthIdx });
    if (move === "right") setSel({ row: editing.row, col: Math.min(11, monthIdx + 1) });
  };

  const selectionCells = (): { rowIdx: number; monthIdx: number; row: PRow }[] => {
    if (!sel) return [];
    const end = selEnd ?? sel;
    const out: { rowIdx: number; monthIdx: number; row: PRow }[] = [];
    for (let r = Math.min(sel.row, end.row); r <= Math.max(sel.row, end.row); r++) {
      const row = rowAt(r);
      if (!row) continue;
      for (let c = Math.min(sel.col, end.col); c <= Math.max(sel.col, end.col); c++) out.push({ rowIdx: r, monthIdx: c, row });
    }
    return out;
  };
  const selStats = useMemo(() => {
    const cells = selectionCells();
    return selectionStats(cells.map((c) => c.row.planned[c.monthIdx] ?? 0), cells.map((c) => income[c.monthIdx] ?? 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, selEnd, rows, income]);

  const doFillRight = () => {
    if (!sel) return;
    const row = rowAt(sel.row);
    if (!row || !isEditable(row)) return;
    const changes = fillRightChanges(row.id, sel.col, row.planned);
    void applyChanges(changes, `Filled ${row.name} right from ${MONTH_SHORT[sel.col]}`);
  };
  const doClear = () => {
    const changes: CellChange[] = [];
    for (const c of selectionCells()) {
      if (!isEditable(c.row)) continue;
      const before = c.row.planned[c.monthIdx] ?? 0;
      if (before !== 0) changes.push({ rowId: c.row.id, monthIdx: c.monthIdx, before, after: 0 });
    }
    void applyChanges(changes, "Clear to zero");
  };
  const doBackToUsual = () => {
    if (!sel) return;
    const row = rowAt(sel.row);
    if (!row || !isEditable(row)) return;
    const usual = usualAmountCents(row.planned);
    const before = row.planned[sel.col] ?? 0;
    if (before !== usual) void applyChanges([{ rowId: row.id, monthIdx: sel.col, before, after: usual }], `${row.name} back to its usual ${formatMoney(usual)}`);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (editing || !sel) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text.includes("\t") && !text.includes("\n")) return;
    e.preventDefault();
    const rowIds = displayRows.map((d) => d.row.id);
    const { changes, bad } = pasteBlockChanges({
      text, rowIds, startRow: sel.row, startMonth: sel.col,
      current: (rowId, monthIdx) => rows.find((r) => r.id === rowId)?.planned[monthIdx] ?? model.paycheckRows.find((r) => r.id === rowId)?.planned[monthIdx] ?? 0,
      income,
    });
    const editable = changes.filter((c) => {
      const r = displayRows.find((d) => d.row.id === c.rowId)?.row;
      return r && isEditable(r);
    });
    setBadCells(new Set(bad.map((b) => `${rowIds[b.row]}|${b.col}`)));
    if (bad.length) setHint(`${bad.length} pasted cell${bad.length === 1 ? " wasn't" : "s weren't"} numbers — marked, and left as they were.`);
    void applyChanges(editable, `Pasted ${editable.length} cell${editable.length === 1 ? "" : "s"}`);
  };
  const onCopy = (e: React.ClipboardEvent) => {
    if (editing) return;
    const cells = selectionCells();
    if (cells.length === 0) return;
    e.preventDefault();
    const byRow = new Map<number, number[]>();
    for (const c of cells) byRow.set(c.rowIdx, [...(byRow.get(c.rowIdx) ?? []), c.monthIdx]);
    const text = [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([r, cols]) => {
      const row = rowAt(r)!;
      return cols.sort((a, b) => a - b).map((c) => String((row.planned[c] ?? 0) / 100)).join("\t");
    }).join("\n");
    e.clipboardData.setData("text/plain", text);
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); void undoRedo(e.shiftKey ? "redo" : "undo"); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); void undoRedo("redo"); return; }
    if (!sel) return;
    const move = (dr: number, dc: number) => setSel({ row: Math.max(0, Math.min(displayRows.length - 1, sel.row + dr)), col: Math.max(0, Math.min(11, sel.col + dc)) });
    if (e.key === "ArrowDown") { e.preventDefault(); move(1, 0); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1, 0); }
    else if (e.key === "ArrowRight") { e.preventDefault(); move(0, 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); move(0, -1); }
    else if (e.key === "Enter") { e.preventDefault(); startEdit(sel.row, sel.col); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); doClear(); }
    else if (e.key.toLowerCase() === "n") {
      const row = rowAt(sel.row);
      if (row) { setNoteFor({ rowId: row.id, monthIdx: sel.col }); setNoteText(notes[`${row.id}|${monthOf(year, sel.col)}`] ?? ""); }
    } else if (/^[0-9.=(%$-]$/.test(e.key)) {
      startEdit(sel.row, sel.col, e.key);
    }
  };

  const saveNote = async () => {
    if (!noteFor) return;
    const key = `${noteFor.rowId}|${monthOf(year, noteFor.monthIdx)}`;
    const next = { ...notes, [key]: noteText };
    if (!noteText.trim()) delete next[key];
    await act(() => api.saveSetting({ key: "planner_notes", value: JSON.stringify(next) }), {
      optimistic: (d) => patchSetting(d, "planner_notes", JSON.stringify(next)),
      toast: "Note saved.", failText: "The note",
    });
    setNoteFor(null);
  };

  const moveRow = async (rowId: string, dir: -1 | 1) => {
    const ids = rows.map((r) => r.id);
    const i = ids.indexOf(rowId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await act(() => api.saveSetting({ key: "planner_row_order", value: JSON.stringify(ids) }), {
      optimistic: (d) => patchSetting(d, "planner_row_order", JSON.stringify(ids)),
      toast: "Row order saved.", failText: "The row order",
    });
  };

  const setPart = async (row: PRow, part: "retirement" | "goals") => {
    const next = { ...savingParts, [row.id]: part };
    await act(() => api.saveSetting({ key: "planner_saving_parts", value: JSON.stringify(next) }), {
      optimistic: (d) => patchSetting(d, "planner_saving_parts", JSON.stringify(next)),
      toast: `${row.name} counts under ${part === "retirement" ? "Retirement" : "Goals"} — Saving itself doesn't move.`,
      failText: "The saving part",
    });
  };

  // ---- Rendering helpers -------------------------------------------------------

  const pctCell = (cents: number, monthIdx: number) => formatPlannerPct(cents, basisIncome[monthIdx] ?? 0);
  const yearPct = (cents: number) => formatPlannerPct(cents, basisIncome.reduce((s, v) => s + v, 0));
  const cellKey = (rowId: string, monthIdx: number) => `${rowId}|${monthIdx}`;
  const inSelection = (r: number, c: number) => {
    if (!sel) return false;
    const end = selEnd ?? sel;
    return r >= Math.min(sel.row, end.row) && r <= Math.max(sel.row, end.row) && c >= Math.min(sel.col, end.col) && c <= Math.max(sel.col, end.col);
  };

  const summaryRowsRender = summaryCalc.rows.map((r) => ({
    id: `sum:${r.key}`, name: r.label, planned: r.planned,
    spent: Array(12).fill(0), calc: true, kind: r.key, section: "",
  } as PRow));
  const retPlanned = summaryCalc.retirement.planned;
  const retYear = retPlanned.reduce((s, v) => s + v, 0);
  const retTargetCents = retTarget ? (retTarget.mode === "pct" ? Math.round((retTarget.value / 100) * income.reduce((s, v) => s + v, 0)) : retTarget.value) : null;

  const renderAmountCell = (row: PRow, rIdx: number, monthIdx: number) => {
    const isSel = inSelection(rIdx, monthIdx);
    const isEditing = editing?.row === rIdx && editing?.col === monthIdx;
    const value = row.planned[monthIdx] ?? 0;
    const usual = usualAmountCents(row.planned);
    const oneOff = isEditable(row) && row.kind !== "annual" && value !== usual;
    const hasNote = !!notes[cellKey(row.id, monthIdx)] || !!notes[`${row.id}|${monthOf(year, monthIdx)}`];
    const begun = monthOf(year, monthIdx) <= today.slice(0, 7);
    const bg = row.calc ? "" : INPUT_CELL_BG;
    return (
      <td key={`a${monthIdx}`}
        className={`relative border-l border-outline-variant px-1.5 py-1 text-right align-middle ${bg} ${monthIdx === currentIdx ? "bg-primary-container/20" : ""} ${monthIdx % 2 === 1 ? "bg-opacity-60" : ""} ${isSel ? "outline outline-2 outline-primary -outline-offset-2" : ""} ${badCells.has(cellKey(row.id, monthIdx)) ? "outline outline-2 outline-error -outline-offset-2" : ""}`}
        onMouseDown={(e) => {
          if (editing) return;
          if (e.shiftKey && sel) setSelEnd({ row: rIdx, col: monthIdx });
          else { setSel({ row: rIdx, col: monthIdx }); setSelEnd(null); dragRef.current = true; }
        }}
        onMouseEnter={() => { if (dragRef.current && sel) setSelEnd({ row: rIdx, col: monthIdx }); }}
        onDoubleClick={() => startEdit(rIdx, monthIdx)}
        onContextMenu={(e) => { e.preventDefault(); setNoteFor({ rowId: row.id, monthIdx }); setNoteText(notes[`${row.id}|${monthOf(year, monthIdx)}`] ?? ""); }}
      >
        {hasNote && <span aria-hidden className="absolute top-0 right-0 h-0 w-0 border-t-[7px] border-l-[7px] border-t-primary border-l-transparent" title={notes[`${row.id}|${monthOf(year, monthIdx)}`]} />}
        {isEditing ? (
          <input
            aria-label={`Amount for ${row.name} in ${MONTH_SHORT[monthIdx]}`}
            autoFocus
            onFocus={(e) => e.target.select()}
            value={editing.text}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
            onBlur={() => void commitEdit("stay")}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void commitEdit("down"); }
              else if (e.key === "Tab") { e.preventDefault(); void commitEdit("right"); }
              else if (e.key === "Escape") { e.preventDefault(); setEditing(null); }
            }}
            className="num no-ring t-body-sm w-full min-w-14 bg-transparent text-right font-semibold text-on-surface"
            style={{ outline: "none" }}
          />
        ) : (
          <span className={`num t-body-sm inline-flex items-center gap-1 ${value === 0 ? "text-on-surface-subtle" : "text-on-surface"} ${value < 0 ? "text-error" : ""}`}>
            {oneOff && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" title="Changed from the usual amount" />}
            {formatMoney(value)}
          </span>
        )}
        {showMode === "both" && begun && !isEditing && (
          <span className="num t-label-sm block text-on-surface-subtle">{formatMoney(row.spent[monthIdx] ?? 0)} spent</span>
        )}
        {showMode === "spent" && (
          <span className="num t-body-sm block text-on-surface">{formatMoney(row.spent[monthIdx] ?? 0)}</span>
        )}
        {notesOn && (
          <span className="t-label-sm block max-w-24 truncate text-on-surface-subtle">{notes[`${row.id}|${monthOf(year, monthIdx)}`] ?? ""}</span>
        )}
      </td>
    );
  };
  const renderPctCell = (row: PRow, rIdx: number, monthIdx: number) => (
    <td key={`p${monthIdx}`}
      className={`num t-body-sm border-outline-variant px-1 py-1 text-right align-middle text-on-surface-muted ${monthIdx === currentIdx ? "bg-primary-container/20" : ""}`}
      onMouseDown={() => { if (!editing) { setSel({ row: rIdx, col: monthIdx }); setSelEnd(null); } }}
      onDoubleClick={() => {
        if (!isEditable(row)) return;
        setSel({ row: rIdx, col: monthIdx });
        setEditing({ row: rIdx, col: monthIdx, pct: true, text: String(Math.round(((row.planned[monthIdx] ?? 0) / Math.max(1, income[monthIdx] ?? 0)) * 1000) / 10) });
      }}
      title={isEditable(row) ? "Type a percent here and the amount follows" : undefined}
    >
      {pctCell(row.planned[monthIdx] ?? 0, monthIdx)}
    </td>
  );

  // ---- Phone: one month at a time (C134) -----------------------------------------

  if (phone) {
    const mi = phoneMonth;
    return (
      <div ref={wrapRef} className="mt-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <button type="button" aria-label="Previous month" onClick={() => setPhoneMonth(Math.max(0, mi - 1))} className="flex h-9 w-9 items-center justify-center rounded-full border border-outline-variant"><ChevronLeft size={18} aria-hidden /></button>
          <span className="t-title text-on-surface">{MONTH_SHORT[mi]} {year}</span>
          <button type="button" aria-label="Next month" onClick={() => setPhoneMonth(Math.min(11, mi + 1))} className="flex h-9 w-9 items-center justify-center rounded-full border border-outline-variant"><ChevronRight size={18} aria-hidden /></button>
        </div>
        <Button onClick={() => setPhoneYearTotals((v) => !v)}>{phoneYearTotals ? "Back to the month" : "Year totals"}</Button>
        <section className="card px-4 py-3" aria-label="Summary">
          {summaryCalc.rows.map((r) => (
            <div key={r.key} className="flex min-h-9 items-center justify-between gap-3 border-b border-outline-variant last:border-b-0">
              <span className="t-body text-on-surface">{r.label}</span>
              <span className={`num t-body ${r.key === "left" && (r.planned[mi] ?? 0) < 0 ? "font-bold text-error" : "text-on-surface"}`}>
                {formatMoney(phoneYearTotals ? r.yearTotal : (r.planned[mi] ?? 0))}
                <span className="t-body-sm ml-2 text-on-surface-muted">{phoneYearTotals ? yearPct(r.yearTotal) : pctCell(r.planned[mi] ?? 0, mi)}</span>
              </span>
            </div>
          ))}
        </section>
        {sections.map((s) => (
          <section key={s.key} className="card overflow-hidden" aria-label={s.title}>
            <div className="border-b border-outline-variant bg-surface-subtle px-4 py-2.5">
              <span className="t-title text-on-surface">{s.title}</span>
              <span className="num t-body-sm float-right text-on-surface">{formatMoney(phoneYearTotals ? s.rows.reduce((a, r) => a + r.planned.reduce((x, y) => x + y, 0), 0) : s.rows.reduce((a, r) => a + (r.planned[mi] ?? 0), 0))}</span>
            </div>
            <div className="divide-y divide-outline-variant">
              {s.rows.map((r) => (
                <PhoneRow key={r.id} row={r} monthIdx={mi} year={year} incomeCents={income[mi] ?? 0} pct={pctCell(r.planned[mi] ?? 0, mi)}
                  yearTotal={r.planned.reduce((a, b) => a + b, 0)} showYear={phoneYearTotals}
                  onSave={async (cents) => {
                    const before = r.planned[mi] ?? 0;
                    if (cents !== before) await applyChanges([{ rowId: r.id, monthIdx: mi, before, after: cents }], `${r.name}, ${MONTH_SHORT[mi]}: ${formatMoney(cents)}`);
                  }} />
              ))}
            </div>
          </section>
        ))}
        {noteSheet()}
        {closedSheet()}
      </div>
    );
  }

  function noteSheet() {
    return (
      <Sheet title="Cell note" open={noteFor !== null} onClose={() => setNoteFor(null)}>
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Note</span>
          <textarea aria-label="Cell note" value={noteText} onChange={(e) => setNoteText(e.target.value)} rows={3} className="t-body rounded-control border border-outline bg-surface px-3 py-2 text-on-surface" />
        </label>
        <p className="t-body-sm mt-2 text-on-surface-muted">Press N or right-click a cell to add or change its note. With the Notes switch off, a small corner mark shows there is one.</p>
        <Button look="main" className="mt-3 w-full" onClick={() => void saveNote()}>Save note</Button>
      </Sheet>
    );
  }
  function closedSheet() {
    return (
      <Sheet title="That month is closed" open={pendingStep !== null} onClose={() => setPendingStep(null)}>
        <p className="t-body text-on-surface-muted">A month in this change is closed. Change it anyway? The change is written down like any other.</p>
        <div className="mt-4 flex flex-col gap-2">
          <Button look="main" onClick={() => {
            const p = pendingStep;
            setPendingStep(null);
            if (p) void applyChanges(p.step.changes, p.step.label);
          }}>Change it anyway</Button>
          <Button onClick={() => setPendingStep(null)}>Leave it</Button>
        </div>
      </Sheet>
    );
  }

  // ---- Desktop / wide grid --------------------------------------------------------

  return (
    <div ref={wrapRef} className="mt-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Percent of">
          <span className="t-label-sm px-2 text-on-surface-muted">Percent</span>
          {(["income", "takehome"] as const).map((b) => (
            <button key={b} type="button" aria-pressed={pctBasis === b} onClick={() => setPctBasis(b)} className={`t-label-sm rounded-sm px-2.5 py-1 ${pctBasis === b ? "bg-surface font-bold text-on-surface" : "text-on-surface-muted"}`}>
              of {b === "income" ? "income" : "take-home"}
            </button>
          ))}
        </div>
        <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Show">
          {(["plan", "spent", "both"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={showMode === m} onClick={() => setShowMode(m)} className={`t-label-sm rounded-sm px-2.5 py-1 capitalize ${showMode === m ? "bg-surface font-bold text-on-surface" : "text-on-surface-muted"}`}>{m}</button>
          ))}
        </div>
        <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Months shown">
          <span className="t-label-sm px-2 text-on-surface-muted">Months:</span>
          {[3, 6, 12].map((n) => (
            <button key={n} type="button" aria-pressed={shown === n} onClick={() => { setMonthsShown(n); setStartIdx(Math.max(0, Math.min(12 - n, currentIdx >= 0 ? currentIdx : startIdx))); }} className={`t-label-sm rounded-sm px-2.5 py-1 ${shown === n ? "bg-surface font-bold text-on-surface" : "text-on-surface-muted"}`}>{n}</button>
          ))}
        </div>
        {shown < 12 && (
          <div className="inline-flex items-center gap-1">
            <button type="button" aria-label="Show earlier months" onClick={() => setStartIdx(Math.max(0, startIdx - shown))} className="flex h-8 w-8 items-center justify-center rounded-full border border-outline-variant"><ChevronLeft size={16} aria-hidden /></button>
            <button type="button" aria-label="Show later months" onClick={() => setStartIdx(Math.min(12 - shown, startIdx + shown))} className="flex h-8 w-8 items-center justify-center rounded-full border border-outline-variant"><ChevronRight size={16} aria-hidden /></button>
          </div>
        )}
        <ViewBySwitch value={viewBy} onChange={setViewBy} />
        <label className="flex items-center gap-2">
          <span className="t-body-sm text-on-surface-muted">Notes</span>
          <input type="checkbox" role="switch" aria-checked={notesOn} aria-label="Show notes in the grid" checked={notesOn} onChange={(e) => setNotesOn(e.target.checked)} className="size-5" />
        </label>
        <Button disabled={!historyRef.current.canUndo} onClick={() => void undoRedo("undo")}>Undo</Button>
        <Button disabled={!historyRef.current.canRedo} onClick={() => void undoRedo("redo")}>Redo</Button>
        <Button onClick={() => nav.go({ page: "settings", section: "categories" })}>Add category</Button>
      </div>
      {(hint || editError) && <p role={editError ? "alert" : "status"} className={`t-body-sm mt-2 ${editError ? "text-error" : "text-on-surface-muted"}`}>{editError || hint}</p>}
      <p className="t-body-sm mt-1.5 text-on-surface-subtle">Click a cell to choose it, type or double-click to change it. Enter moves down, Tab right, Delete clears it to zero. Type 10% to save 10% of that month&apos;s income as money, or a sum like =120*3. Drag or Shift-click to select; N adds a note.</p>

      <div className="card mt-3 overflow-hidden">
        <div className="max-h-[calc(100dvh-260px)] overflow-auto" data-no-swipe="true"
          tabIndex={0} role="grid" aria-label={`Budget planner for ${year}`}
          onKeyDown={onGridKey} onPaste={onPaste} onCopy={onCopy}
          onMouseUp={() => { dragRef.current = false; }}
        >
          <table className="border-collapse text-left" style={{ tableLayout: "fixed" }}>
            <colgroup>
              <col style={{ width: 220 }} />
              {visibleMonths.flatMap((mi) => [<col key={`a${mi}`} style={{ width: 92 }} />, <col key={`p${mi}`} style={{ width: 52 }} />])}
              <col style={{ width: 96 }} /><col style={{ width: 84 }} /><col style={{ width: 56 }} />
            </colgroup>
            <thead>
              <tr className="border-b border-outline-variant bg-surface-subtle">
                <th scope="col" className="t-label sticky top-0 left-0 z-30 bg-surface-subtle px-3 py-2 text-on-surface-muted">Category</th>
                {visibleMonths.map((mi) => (
                  <th key={mi} scope="colgroup" colSpan={2} aria-current={mi === currentIdx ? "date" : undefined}
                    className={`t-label sticky top-0 z-20 border-l-2 border-outline px-2 py-2 text-right ${mi === currentIdx ? "bg-primary-container/40 text-primary" : "bg-surface-subtle text-on-surface-muted"} ${mi % 2 === 1 ? "bg-surface-muted/60" : ""}`}>
                    {MONTH_SHORT[mi]}
                  </th>
                ))}
                <th scope="col" className="t-label sticky top-0 z-20 border-l border-outline-variant bg-surface-subtle px-2 py-2 text-right text-on-surface-muted">Year</th>
                <th scope="col" className="t-label sticky top-0 z-20 bg-surface-subtle px-2 py-2 text-right text-on-surface-muted">Avg / mo</th>
                <th scope="col" className="t-label sticky top-0 z-20 bg-surface-subtle px-2 py-2 text-right text-on-surface-muted">% yr</th>
              </tr>
            </thead>
            <tbody>
              {summaryRowsRender.map((row) => (
                <tr key={row.id} className={row.id === "sum:left" ? "border-t-2 border-outline font-semibold" : ""}>
                  <th scope="row" className="t-body sticky left-0 z-10 bg-surface px-3 py-1.5 font-semibold text-on-surface">{row.name}</th>
                  {visibleMonths.flatMap((mi) => [
                    <td key={`a${mi}`} className={`num t-body-sm border-l border-outline-variant px-1.5 py-1.5 text-right ${mi === currentIdx ? "bg-primary-container/20" : ""} ${row.id === "sum:left" && (row.planned[mi] ?? 0) < 0 ? "font-bold text-error" : "text-on-surface"}`}>{formatMoney(row.planned[mi] ?? 0)}</td>,
                    <td key={`p${mi}`} className="num t-body-sm px-1 py-1.5 text-right text-on-surface-muted">{pctCell(row.planned[mi] ?? 0, mi)}</td>,
                  ])}
                  <td className={`num t-body-sm px-2 py-1.5 text-right font-semibold ${row.id === "sum:left" && row.planned.reduce((s, v) => s + v, 0) < 0 ? "text-error" : "text-on-surface"}`}>{formatMoney(row.planned.reduce((s, v) => s + v, 0))}</td>
                  <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface-muted">{formatMoney(Math.round(row.planned.reduce((s, v) => s + v, 0) / 12))}</td>
                  <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface-muted">{yearPct(row.planned.reduce((s, v) => s + v, 0))}</td>
                </tr>
              ))}
              {/* Retirement target (C138.4) */}
              <tr>
                <th scope="row" className="t-body-sm sticky left-0 z-10 bg-surface px-3 py-1.5 text-on-surface-muted">
                  Retirement target
                  <RetTargetEditor current={retTarget} incomeYear={income.reduce((s, v) => s + v, 0)} />
                </th>
                <td colSpan={visibleMonths.length * 2} className="t-body-sm px-2 py-1.5 text-on-surface-muted">
                  {retTargetCents != null ? <>Target {formatMoney(retTargetCents)} a year · Planned for retirement {formatMoney(retYear)} · {retYear >= retTargetCents ? `${formatMoney(retYear - retTargetCents)} over the target` : `${formatMoney(retTargetCents - retYear)} to go`}</> : "Set a target as a percent of income or an amount."}
                </td>
                <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface">{retTargetCents != null ? formatMoney(retTargetCents) : "—"}</td>
                <td /><td className="num t-body-sm px-2 py-1.5 text-right text-on-surface-muted">{retTargetCents != null ? yearPct(retTargetCents) : "—"}</td>
              </tr>
              {displayRows.map((d, rIdx) => {
                const row = d.row;
                if (d.isSection) {
                  const isCollapsed = !!collapsed[d.sectionKey!];
                  return (
                    <tr key={row.id} className="bg-surface-subtle">
                      <th scope="row" className="sticky left-0 z-10 bg-surface-subtle px-2 py-1.5">
                        <span className="flex items-center gap-1">
                          <button type="button" aria-expanded={!isCollapsed} aria-label={`${isCollapsed ? "Open" : "Fold"} ${d.sectionTitle}`} onClick={() => setCollapsed((c) => ({ ...c, [d.sectionKey!]: !isCollapsed }))} className="flex h-7 w-7 items-center justify-center rounded-full text-on-surface-muted">
                            {isCollapsed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
                          </button>
                          <span className="t-body-strong text-on-surface">{d.sectionTitle}</span>
                        </span>
                      </th>
                      {visibleMonths.flatMap((mi) => [
                        <td key={`a${mi}`} className={`num t-body-sm border-l border-outline-variant px-1.5 py-1.5 text-right font-semibold ${mi === currentIdx ? "bg-primary-container/20" : ""} text-on-surface`}>{formatMoney(row.planned[mi] ?? 0)}</td>,
                        <td key={`p${mi}`} className="num t-body-sm px-1 py-1.5 text-right font-semibold text-on-surface-muted">{pctCell(row.planned[mi] ?? 0, mi)}</td>,
                      ])}
                      <td className="num t-body-sm px-2 py-1.5 text-right font-semibold text-on-surface">{formatMoney(row.planned.reduce((s, v) => s + v, 0))}</td>
                      <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface-muted">{formatMoney(Math.round(row.planned.reduce((s, v) => s + v, 0) / 12))}</td>
                      <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface-muted">{yearPct(row.planned.reduce((s, v) => s + v, 0))}</td>
                    </tr>
                  );
                }
                return (
                  <tr key={row.id} className="hover:bg-surface-subtle/60">
                    <th scope="row" className="sticky left-0 z-10 bg-surface py-1 pr-2 font-normal" style={{ paddingLeft: `${12 + d.depth * 16}px` }}>
                      <span className="flex min-w-0 items-center gap-1">
                        {!row.item && !row.calc && (
                          <button type="button" aria-expanded={openItems.has(row.id)} aria-label={openItems.has(row.id) ? `Hide the items in ${row.name}` : `Show the items in ${row.name}`}
                            onClick={() => setOpenItems((s) => { const n = new Set(s); if (n.has(row.id)) n.delete(row.id); else n.add(row.id); return n; })}
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-on-surface-muted">
                            {openItems.has(row.id) ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                          </button>
                        )}
                        <button type="button" onClick={() => { if (!row.calc && !row.item) nav.go({ page: "category", id: row.id, month: monthOf(year, currentIdx >= 0 ? currentIdx : 0) }); }}
                          className="t-body-sm min-w-0 truncate text-left text-on-surface" title={row.calc ? "Worked out from the Income tab" : row.name}>
                          {row.name}
                        </button>
                        {row.calc && row.id.startsWith("payline:") && (
                          <button type="button" onClick={() => nav.go({ page: "planner", tab: "income", year })} className="t-label-sm shrink-0 text-primary hover:underline">Income</button>
                        )}
                        {!row.calc && !row.item && (
                          <span className="ml-auto flex shrink-0 items-center">
                            <button type="button" aria-label={`Move ${row.name} up`} onClick={() => void moveRow(row.id, -1)} className="flex h-6 w-6 items-center justify-center text-on-surface-subtle"><ChevronUp size={13} aria-hidden /></button>
                            <button type="button" aria-label={`Move ${row.name} down`} onClick={() => void moveRow(row.id, 1)} className="flex h-6 w-6 items-center justify-center text-on-surface-subtle"><ChevronDown size={13} aria-hidden /></button>
                            {row.kind === "saving" && (
                              <button type="button" aria-label={`Choose the saving part for ${row.name}`} title="Counts under Retirement or Goals"
                                onClick={() => void setPart(row, model.partOf(row) === "retirement" ? "goals" : "retirement")}
                                className="t-label-sm px-1 text-primary">
                                {model.partOf(row) === "retirement" ? "Ret." : "Goals"}
                              </button>
                            )}
                          </span>
                        )}
                      </span>
                    </th>
                    {visibleMonths.flatMap((mi) => [renderAmountCell(row, rIdx, mi), renderPctCell(row, rIdx, mi)])}
                    <td className="num t-body-sm px-2 py-1 text-right align-middle">
                      {isEditable(row) ? (
                        <button type="button" aria-label={`Change the year total for ${row.name}`} onClick={() => setYearEdit({ row, text: String(row.planned.reduce((s, v) => s + v, 0) / 100), mode: "evenly" })} className="font-semibold text-on-surface hover:underline">
                          {formatMoney(row.planned.reduce((s, v) => s + v, 0))}
                        </button>
                      ) : <span className="font-semibold text-on-surface">{formatMoney(row.planned.reduce((s, v) => s + v, 0))}</span>}
                    </td>
                    <td className="num t-body-sm px-2 py-1 text-right align-middle text-on-surface-muted">{formatMoney(Math.round(row.planned.reduce((s, v) => s + v, 0) / 12))}</td>
                    <td className="num t-body-sm px-2 py-1 text-right align-middle text-on-surface-muted">{yearPct(row.planned.reduce((s, v) => s + v, 0))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* Selection bar (C134) */}
        {sel && (
          <div className="flex flex-wrap items-center gap-3 border-t border-outline-variant bg-surface-subtle px-3 py-2">
            <span className="t-body-sm num text-on-surface">Sum {formatMoney(selStats.sum)} · Average {formatMoney(selStats.average)} · {selStats.pct != null ? `${selStats.pct < 0.1 && selStats.pct > -0.1 && selStats.pct !== 0 ? (selStats.pct * 100).toFixed(1) : String(Math.round(selStats.pct * 100))}%` : "—"} of the selected months&apos; income</span>
            <Button onClick={doFillRight}>Fill right</Button>
            <Button onClick={doClear}>Clear to zero</Button>
            <Button onClick={doBackToUsual}>Back to usual</Button>
            <span className="t-body-sm text-on-surface-muted">A dot marks a month changed from its usual amount; Back to usual returns the chosen cell.</span>
          </div>
        )}
      </div>

      {noteSheet()}
      {closedSheet()}

      {/* Year-total editor (C134) */}
      <Sheet title={yearEdit ? `Year total — ${yearEdit.row.name}` : ""} open={yearEdit !== null} onClose={() => setYearEdit(null)}>
        {yearEdit && (
          <>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Year total</span>
              <input aria-label="Year total" inputMode="decimal" value={yearEdit.text} onChange={(e) => setYearEdit({ ...yearEdit, text: e.target.value })} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            {yearEdit.row.annualOnceYear ? (
              <p className="t-body-sm mt-3 text-on-surface-muted">This category is planned by the year: the year amount changes and the twelve months follow in equal parts, so the year costs exactly that much.</p>
            ) : (
              <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="How to spread the year total">
                {(["evenly", "months-left"] as const).map((m) => (
                  <label key={m} className="t-body flex min-h-9 items-center gap-2 text-on-surface">
                    <input type="radio" name="year-spread" checked={yearEdit.mode === m} onChange={() => setYearEdit({ ...yearEdit, mode: m })} className="size-4" />
                    {m === "evenly" ? "Spread evenly over the year" : "Only the months left (earlier months keep what they have)"}
                  </label>
                ))}
              </div>
            )}
            <Button look="main" className="mt-4 w-full" onClick={() => {
              const parsed = parsePlannerCell(yearEdit.text, 0);
              if (parsed.cents === null) { setEditError(parsed.error ?? "That isn't a number."); return; }
              const row = yearEdit.row;
              setYearEdit(null);
              if (row.annualOnceYear) {
                void applyAnnualYear(row, parsed.cents, `${row.name} is now ${formatMoney(parsed.cents)} a year`);
              } else {
                const fromIdx = year === Number(today.slice(0, 4)) ? Number(today.slice(5, 7)) - 1 : 0;
                const next = spreadYearTotal(parsed.cents, yearEdit.mode, row.planned, fromIdx);
                const changes = next.map((after, i) => ({ rowId: row.id, monthIdx: i, before: row.planned[i] ?? 0, after })).filter((c) => c.after !== c.before);
                void applyChanges(changes, `${row.name}'s year is now ${formatMoney(parsed.cents)}`);
              }
            }}>Save the year total</Button>
          </>
        )}
      </Sheet>
    </div>
  );
}

function PhoneRow({ row, monthIdx, year, incomeCents, pct, yearTotal, showYear, onSave }: {
  row: PRow; monthIdx: number; year: number; incomeCents: number; pct: string; yearTotal: number; showYear: boolean;
  onSave: (cents: number) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const value = showYear ? yearTotal : (row.planned[monthIdx] ?? 0);
  return (
    <div className="px-4 py-2.5">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <span className="t-body min-w-0 truncate text-on-surface">{row.name}</span>
        {editing ? (
          <span className="flex items-center gap-2">
            <input aria-label={`Amount for ${row.name}`} inputMode="decimal" autoFocus value={text} onChange={(e) => setText(e.target.value)}
              className="num t-body w-24 rounded-control border border-primary px-2 py-1 text-right" />
            <Button onClick={() => {
              const parsed = parsePlannerCell(text, incomeCents);
              setEditing(false);
              if (parsed.cents !== null) void onSave(parsed.cents);
            }}>Save</Button>
          </span>
        ) : (
          <button type="button" disabled={row.calc} onClick={() => { setText(String((row.planned[monthIdx] ?? 0) / 100)); setEditing(true); }}
            className="num t-body text-right text-on-surface" aria-label={`${row.name}: ${formatMoney(value)}, ${pct} of income`}>
            {formatMoney(value)} <span className="t-body-sm text-on-surface-muted">{showYear ? "" : pct}</span>
          </button>
        )}
      </div>
      {void year}
    </div>
  );
}

function RetTargetEditor({ current, incomeYear }: { current: { mode: "pct" | "cents"; value: number } | null; incomeYear: number }) {
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"pct" | "cents">("pct");
  const save = async () => {
    const v = Number(text);
    if (!Number.isFinite(v) || v < 0) return;
    const value = mode === "pct" ? v : Math.round(v * 100);
    await act(() => api.saveSetting({ key: "planner_retirement_target", value: JSON.stringify({ mode, value }) }), {
      optimistic: (d) => patchSetting(d, "planner_retirement_target", JSON.stringify({ mode, value })),
      toast: "Retirement target saved.", failText: "The retirement target",
    });
    setOpen(false);
  };
  void incomeYear;
  return (
    <>
      <button type="button" onClick={() => { setMode(current?.mode ?? "pct"); setText(current ? String(current.mode === "pct" ? current.value : current.value / 100) : ""); setOpen(true); }} className="t-label-sm ml-2 text-primary hover:underline">
        {current ? "Change" : "Set"}
      </button>
      <Sheet title="Retirement target" open={open} onClose={() => setOpen(false)}>
        <div className="flex flex-col gap-3">
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Target as">
            {(["pct", "cents"] as const).map((m) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`t-label-sm rounded-sm px-3 py-1.5 ${mode === m ? "bg-surface font-bold text-on-surface" : "text-on-surface-muted"}`}>{m === "pct" ? "Percent of income" : "Amount a year"}</button>
            ))}
          </div>
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">{mode === "pct" ? "Percent of the year's income" : "Amount a year"}</span>
            <input aria-label="Retirement target value" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
          </label>
          <Button look="main" onClick={() => void save()}>Save the target</Button>
        </div>
      </Sheet>
    </>
  );
}

// ===========================================================================
// Income tab
// ===========================================================================

/** Classifies a payslip line for the Income grid's groups. */
function lineGroup(l: PayslipLine): "before" | "tax" | "after" | "stock" | "record" {
  if (l.stockPassThrough) return "stock";
  if (l.counts === "tax") return "tax";
  if (l.counts === "none") return "record";
  if (/roth/i.test(l.name)) return "after";
  if (l.counts === "saving") return "before";
  if (l.counts === "cost") return /health/i.test(l.name) ? "before" : "after";
  return "after";
}

function PlannerIncome({ year, today }: { year: number; today: string }) {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const sources = useMemo(() => incomeSources(data), [data]);
  const [monthIdx, setMonthIdx] = useState(() => (year === Number(today.slice(0, 4)) ? Number(today.slice(5, 7)) - 1 : 0));
  const month = monthOf(year, monthIdx);
  const other = readOtherIncome(data);
  const [importOpen, setImportOpen] = useState(false);
  const [changeFor, setChangeFor] = useState<{ source: IncomeSource; date: string; text: string; scope: "once" | "onward" } | null>(null);
  const [evenFor, setEvenFor] = useState<{ source: IncomeSource; mode: "separate" | "evened"; from: string } | null>(null);

  const saveSources = async (next: IncomeSource[], toastText: string) => {
    const value = JSON.stringify(next);
    await act(() => api.saveSetting({ key: "paycheck_sources", value }), {
      optimistic: (d) => patchSetting(d, "paycheck_sources", value),
      undoToast: toastText, failText: "The paycheck setup",
    });
  };

  const household = useMemo(() => {
    const rows: { key: string; label: string; months: number[] }[] = [];
    const mk = (key: string, label: string, f: (i: number) => number) => rows.push({ key, label, months: Array.from({ length: 12 }, (_, i) => f(i)) });
    const lineSum = (pred: (l: PayslipLine) => boolean) => (i: number) => sources.reduce((sum, s) => {
      const fig = monthIncome([s], monthOf(year, i));
      const checks = fig.perSource[0]?.paydays.length ?? 0;
      const per = s.lines.filter(pred).reduce((a, l) => a + l.amountCents, 0);
      if (isEvenedOut(s)) {
        const yearTotal = Array.from({ length: 12 }, (_, j) => {
          const f2 = monthIncome([s], monthOf(year, j));
          return per * (f2.perSource[0]?.paydays.length ?? 0);
        }).reduce((a, b) => a + b, 0);
        return sum + Math.round(yearTotal / 12);
      }
      return sum + per * checks;
    }, 0);
    mk("total", "Total income", (i) => monthIncome(sources, monthOf(year, i)).budgetCents + Object.entries(other.values).filter(([k]) => k.endsWith(`|${i}`)).reduce((s, [, v]) => s + v, 0));
    mk("takehome", "Take-home", (i) => monthIncome(sources, monthOf(year, i)).takeHomeCents);
    // The lines below follow the real paydays, so they rise in a month with an
    // extra paycheck while Total income doesn't. This row says why.
    const extra = (i: number): number => sources.filter((s) => !isEvenedOut(s)).reduce((sum, s) =>
      sum + (monthIncome([s], monthOf(year, i)).perSource[0]?.paydays ?? []).filter((p) => p.isExtra).reduce((a, p) => a + p.takeHomeCents, 0), 0);
    if (Array.from({ length: 12 }, (_, i) => extra(i)).some((v) => v !== 0)) mk("extra", "Extra paycheck, not in total", extra);
    mk("hsa", "HSA", lineSum((l) => /hsa/i.test(l.name) && l.counts === "saving"));
    mk("401k", "401(k)", lineSum((l) => /401/i.test(l.name)));
    mk("roth", "Roth", lineSum((l) => /roth/i.test(l.name)));
    mk("gross", "Gross", (i) => sources.reduce((sum, s) => sum + s.grossCents * (monthIncome([s], monthOf(year, i)).perSource[0]?.paydays.length ?? 0), 0));
    mk("before", "Before-tax", lineSum((l) => lineGroup(l) === "before" && l.payer === "you"));
    mk("taxes", "Taxes", lineSum((l) => l.counts === "tax"));
    mk("after", "After-tax", lineSum((l) => lineGroup(l) === "after" && l.payer === "you"));
    mk("stock", "Stock sold", (i) => other.values[`oi_stock|${i}`] ?? 0);
    mk("points", "Card points", (i) => other.values[`oi_points|${i}`] ?? 0);
    mk("other", "Other income", (i) => Object.entries(other.values).filter(([k]) => k.endsWith(`|${i}`) && !k.startsWith("oi_stock|") && !k.startsWith("oi_points|")).reduce((s, [, v]) => s + v, 0));
    return rows;
  }, [sources, year, other]);

  const savePaycheckChange = async () => {
    if (!changeFor) return;
    const cents = parsePlannerCell(changeFor.text, 0).cents;
    if (cents === null || cents < 0) return;
    const next = sources.map((s) => s.id !== changeFor.source.id ? s : {
      ...s, changes: [...s.changes.filter((c) => !(c.date === changeFor.date && c.scope === changeFor.scope)), { date: changeFor.date, scope: changeFor.scope, takeHomeCents: cents }],
    });
    setChangeFor(null);
    await saveSources(next, changeFor.scope === "once" ? "That paycheck alone was changed." : "Paychecks from that payday on were changed.");
  };

  const saveEvenChange = async () => {
    if (!evenFor) return;
    const next = sources.map((s) => s.id !== evenFor.source.id ? s : {
      ...s,
      budgetMode: evenFor.mode,
      extraMode: evenFor.mode === "evened" ? ("spread" as const) : ("separate" as const),
      evenFromMonth: evenFor.mode === "evened" ? evenFor.from : s.evenFromMonth,
    });
    setEvenFor(null);
    await saveSources(next, evenFor.mode === "evened" ? "Pay is evened out over the year from that month." : "The extra paycheck is kept separate again.");
  };

  return (
    <div className="mt-4 flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex items-center gap-1 rounded-control border border-outline-variant bg-surface px-1.5 py-1">
          <button type="button" aria-label="Previous month" onClick={() => setMonthIdx(Math.max(0, monthIdx - 1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle"><ChevronLeft size={18} aria-hidden /></button>
          <span className="t-label num px-2 text-on-surface">{monthLabel(month)}</span>
          <button type="button" aria-label="Next month" onClick={() => setMonthIdx(Math.min(11, monthIdx + 1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle"><ChevronRight size={18} aria-hidden /></button>
        </div>
        <Button onClick={() => setImportOpen(true)}><Upload size={16} aria-hidden /> Bring in a payslip or a sheet</Button>
        <Button onClick={() => nav.go({ page: "income", setup: true })}>Paycheck setup</Button>
        <span className="t-body-sm text-on-surface-muted">Paychecks are the columns. Months gone by show what really arrived, with the plan in small gray.</span>
      </div>

      {/* Household block */}
      <section className="card overflow-hidden" aria-label="Household income">
        <div className="overflow-x-auto" data-no-swipe="true">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-variant bg-surface-subtle">
                <th scope="col" className="t-label sticky left-0 bg-surface-subtle px-3 py-2 text-on-surface-muted">Household</th>
                {MONTH_SHORT.map((m, i) => (
                  <th key={m} scope="col" className={`t-label-sm num px-2 py-2 text-right ${i === monthIdx ? "bg-primary-container/40 text-primary" : "text-on-surface-muted"}`}>
                    <button type="button" onClick={() => setMonthIdx(i)} className="hover:underline">{m}</button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {household.map((r) => (
                <tr key={r.key} className={r.key === "total" ? "font-semibold" : ""}>
                  <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 font-normal text-on-surface">{r.label}</th>
                  {r.months.map((v, i) => (
                    <td key={i} className={`num t-body-sm px-2 py-1.5 text-right ${i === monthIdx ? "bg-primary-container/20" : ""} ${v === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {sources.length === 0 && (
        <section className="card px-4 py-4">
          <h2 className="t-title text-on-surface">No income sources yet</h2>
          <p className="t-body mt-1 text-on-surface-muted">Set up a paycheck and this page plans from its real paydays.</p>
        </section>
      )}

      {sources.map((s) => (
        <PersonBlock key={s.id} source={s} month={month} monthIdx={monthIdx} year={year} today={today}
          onChangePaycheck={(date, current) => setChangeFor({ source: s, date, text: String(current / 100), scope: "once" })}
          onEvenChange={() => setEvenFor({ source: s, mode: isEvenedOut(s) ? "separate" : "evened", from: today.slice(0, 7) })}
        />
      ))}

      <OtherIncomeBlock year={year} monthIdx={monthIdx} other={other} />

      {/* Changed paycheck dialog */}
      <Sheet title="Change this paycheck?" open={changeFor !== null} onClose={() => setChangeFor(null)}>
        {changeFor && (
          <>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Take-home for the paycheck on {changeFor.date}</span>
              <input aria-label="New take-home" inputMode="decimal" value={changeFor.text} onChange={(e) => setChangeFor({ ...changeFor, text: e.target.value })} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="How long the change lasts">
              {(["once", "onward"] as const).map((sc) => (
                <label key={sc} className="t-body flex min-h-9 items-center gap-2 text-on-surface">
                  <input type="radio" name="paycheck-scope" checked={changeFor.scope === sc} onChange={() => setChangeFor({ ...changeFor, scope: sc })} className="size-4" />
                  {sc === "once" ? "Only this one" : "From this payday on"}
                </label>
              ))}
            </div>
            <Button look="main" className="mt-4 w-full" onClick={() => void savePaycheckChange()}>Save</Button>
          </>
        )}
      </Sheet>

      {/* C139 change dialog */}
      <Sheet title="How this pay counts" open={evenFor !== null} onClose={() => setEvenFor(null)}>
        {evenFor && (() => {
          const before = monthIncome([evenFor.source], monthOf(year, monthIdx)).budgetCents;
          const previewSource: IncomeSource = { ...evenFor.source, budgetMode: evenFor.mode, extraMode: evenFor.mode === "evened" ? "spread" : "separate", evenFromMonth: evenFor.mode === "evened" ? evenFor.from : evenFor.source.evenFromMonth };
          const after = monthIncome([previewSource], monthOf(year, monthIdx)).budgetCents;
          return (
            <>
              <div className="flex flex-col gap-2" role="radiogroup" aria-label="How this pay counts in the budget">
                {(["separate", "evened"] as const).map((m) => (
                  <label key={m} className="t-body flex min-h-9 items-start gap-2 text-on-surface">
                    <input type="radio" name="even-mode" checked={evenFor.mode === m} onChange={() => setEvenFor({ ...evenFor, mode: m })} className="mt-1 size-4" />
                    <span>{m === "separate" ? "Keep the extra paycheck separate" : "Even it out over the year"}
                      <span className="t-body-sm block text-on-surface-muted">{m === "separate" ? "Normal months count the normal paychecks; a month with one more shows it as an Extra paycheck." : "Every month counts the same: the year's real paychecks shared over the months left."}</span>
                    </span>
                  </label>
                ))}
              </div>
              {evenFor.mode === "evened" && (
                <label className="mt-3 flex flex-col gap-1">
                  <span className="t-label text-on-surface">From which month?</span>
                  <input type="month" aria-label="Even out from this month" value={evenFor.from} onChange={(e) => setEvenFor({ ...evenFor, from: e.target.value || today.slice(0, 7) })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
                </label>
              )}
              <p className="t-body-sm mt-3 text-on-surface-muted">
                Planned income for {monthLabel(month)}: {formatMoney(before)} a month before, {formatMoney(after)} after. Earlier and closed months keep what they had.
              </p>
              <Button look="main" className="mt-4 w-full" onClick={() => void saveEvenChange()}>Save</Button>
            </>
          );
        })()}
      </Sheet>

      <ImportSheet open={importOpen} onClose={() => setImportOpen(false)} sources={sources} onApply={async (next, label) => { await saveSources(next, label); }} />
    </div>
  );
}

function PersonBlock({ source, month, monthIdx, year, today, onChangePaycheck, onEvenChange }: {
  source: IncomeSource; month: string; monthIdx: number; year: number; today: string;
  onChangePaycheck: (date: string, takeHomeCents: number) => void;
  onEvenChange: () => void;
}) {
  const data = useData();
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const checks = useMemo(() => paydaysInMonth(source, month), [source, month]);
  const deposits = useMemo(() => depositsForSources(data, [source]), [data, source]);
  const matches = useMemo(() => matchDeposits(checks, deposits), [checks, deposits]);
  const fig = monthIncome([source], month);
  const evened = isEvenedOut(source);
  const canEven = source.schedule.kind === "weekly" || source.schedule.kind === "biweekly";
  const past = month < today.slice(0, 7);

  const columnOf = (idx: number): PayslipColumn => {
    const p = checks[idx]!;
    const base = takeHomeCents(source);
    const ratio = base > 0 ? p.takeHomeCents / base : 1;
    const sum = (pred: (l: PayslipLine) => boolean) => Math.round(source.lines.filter(pred).reduce((a, l) => a + l.amountCents, 0) * ratio);
    return {
      gross: Math.round(source.grossCents * ratio),
      beforeTax: sum((l) => lineGroup(l) === "before" && l.payer === "you"),
      taxes: sum((l) => l.counts === "tax" && l.payer === "you"),
      afterTax: sum((l) => lineGroup(l) === "after" && l.payer === "you"),
      employerSaving: sum((l) => l.payer === "employer" && l.counts === "saving"),
      takeHome: p.takeHomeCents,
      stockPassThrough: sum((l) => !!l.stockPassThrough),
    };
  };
  const columns = checks.map((_, i) => columnOf(i));
  const totalCol: PayslipColumn = {
    gross: columns.reduce((s, c) => s + c.gross, 0),
    beforeTax: columns.reduce((s, c) => s + c.beforeTax, 0),
    taxes: columns.reduce((s, c) => s + c.taxes, 0),
    afterTax: columns.reduce((s, c) => s + c.afterTax, 0),
    employerSaving: columns.reduce((s, c) => s + c.employerSaving, 0),
    takeHome: columns.reduce((s, c) => s + c.takeHome, 0),
    stockPassThrough: columns.reduce((s, c) => s + c.stockPassThrough, 0),
  };
  const countedSavingFor = (idx: number) => checks[idx]?.savingCents ?? 0;

  const groupRows: { key: string; label: string; pred: (l: PayslipLine) => boolean; totalRow?: boolean }[] = [
    { key: "gross", label: "Gross", pred: () => false, totalRow: true },
    { key: "before", label: "Before-tax money", pred: (l) => lineGroup(l) === "before" },
    { key: "tax", label: "Taxes", pred: (l) => l.counts === "tax" },
    { key: "after", label: "After-tax money", pred: (l) => lineGroup(l) === "after" },
    { key: "stock", label: "Stock on the payslip, not paid in cash", pred: (l) => !!l.stockPassThrough },
  ];
  const groupValue = (g: (typeof groupRows)[number], idx: number): number => {
    const col = idx < columns.length ? columns[idx]! : totalCol;
    if (g.key === "gross") return col.gross;
    if (g.key === "before") return col.beforeTax;
    if (g.key === "tax") return col.taxes;
    if (g.key === "after") return col.afterTax;
    return col.stockPassThrough;
  };

  return (
    <section className="card overflow-hidden" aria-label={`${source.name}'s income in ${monthLabel(month)}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant bg-surface-subtle px-4 py-2.5">
        <span className="t-title text-on-surface">{source.name}</span>
        {canEven && (
          <button type="button" onClick={onEvenChange} className="t-label-sm text-primary hover:underline">
            {evened ? "Pay evened out — Change" : "Extra paycheck kept separate — Change"}
          </button>
        )}
      </div>
      {checks.length === 0 ? (
        <p className="t-body px-4 py-3 text-on-surface-muted">No paydays this month on this schedule.</p>
      ) : (
        <div className="overflow-x-auto" data-no-swipe="true">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-outline-variant">
                <th scope="col" className="t-label sticky left-0 bg-surface px-3 py-2 text-on-surface-muted"> </th>
                {checks.map((p, i) => (
                  <th key={p.date} scope="col" className="t-label px-2 py-2 text-right text-on-surface-muted">
                    Paycheck {i + 1}
                    <span className="t-label-sm block font-normal">{p.date.slice(5).replace("-", "/")}/{p.date.slice(0, 4)}</span>
                    {p.isExtra && <span className="t-label-sm block font-semibold text-[var(--soon)]">Extra paycheck</span>}
                  </th>
                ))}
                <th scope="col" className="t-label px-2 py-2 text-right text-on-surface">Month total</th>
              </tr>
            </thead>
            <tbody>
              {groupRows.map((g) => {
                const lines = source.lines.filter(g.pred);
                const isFolded = folded[g.key];
                return [
                  <tr key={g.key} className="bg-surface-subtle/60 font-semibold">
                    <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 text-on-surface">
                      {lines.length > 0 && (
                        <button type="button" aria-expanded={!isFolded} aria-label={`${isFolded ? "Open" : "Fold"} ${g.label}`} onClick={() => setFolded((f) => ({ ...f, [g.key]: !isFolded }))} className="mr-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-on-surface-muted">
                          {isFolded ? <ChevronRight size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
                        </button>
                      )}
                      {g.label}
                    </th>
                    {checks.map((_, i) => (
                      <td key={i} className="num t-body-sm px-2 py-1.5 text-right text-on-surface">{formatMoney(groupValue(g, i))}</td>
                    ))}
                    <td className="num t-body-sm px-2 py-1.5 text-right font-semibold text-on-surface">{formatMoney(groupValue(g, columns.length))}</td>
                  </tr>,
                  ...(!isFolded ? lines.map((l) => (
                    <tr key={l.id}>
                      <th scope="row" className="t-body-sm sticky left-0 bg-surface py-1 pr-2 pl-8 font-normal text-on-surface-muted">{l.name}{l.payer === "employer" ? " · employer" : ""}</th>
                      {checks.map((p, i) => {
                        const base = takeHomeCents(source);
                        const ratio = base > 0 ? p.takeHomeCents / base : 1;
                        return <td key={i} className="num t-body-sm px-2 py-1 text-right text-on-surface-muted">{formatMoney(Math.round(l.amountCents * ratio))}</td>;
                      })}
                      <td className="num t-body-sm px-2 py-1 text-right text-on-surface-muted">{formatMoney(Math.round(l.amountCents * checks.reduce((s2, p) => s2 + (takeHomeCents(source) > 0 ? p.takeHomeCents / takeHomeCents(source) : 1), 0)))}</td>
                    </tr>
                  )) : []),
                ];
              })}
              <tr className="border-t border-outline-variant font-semibold">
                <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 text-on-surface">Take-home</th>
                {checks.map((p, i) => (
                  <td key={p.date} className="px-2 py-1.5 text-right">
                    <button type="button" onClick={() => onChangePaycheck(p.date, p.takeHomeCents)} className="num t-body-sm font-semibold text-on-surface hover:underline" aria-label={`Change the paycheck on ${p.date}`}>
                      {formatMoney(p.takeHomeCents)}
                    </button>
                    {past && matches[i]?.receivedCents != null && (
                      <span className="num t-label-sm block text-on-surface-subtle">arrived {formatMoney(matches[i]!.receivedCents!)}</span>
                    )}
                    {past && matches[i]?.receivedCents == null && (
                      <span className="t-label-sm block text-on-surface-subtle">plan {formatMoney(p.takeHomeCents)} — nothing arrived yet</span>
                    )}
                  </td>
                ))}
                <td className="num t-body-sm px-2 py-1.5 text-right font-semibold text-on-surface">{formatMoney(totalCol.takeHome)}</td>
              </tr>
              <tr>
                <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 text-on-surface">Total income</th>
                {checks.map((_, i) => (
                  <td key={i} className="num t-body-sm px-2 py-1.5 text-right text-on-surface">{formatMoney(totalIncomeOf(columns[i]!, countedSavingFor(i)))}</td>
                ))}
                <td className="num t-body-sm px-2 py-1.5 text-right text-on-surface">{formatMoney(totalIncomeOf(totalCol, checks.reduce((s, p) => s + p.savingCents, 0)))}</td>
              </tr>
              {columns.map((col, i) => {
                const diff = takeHomeDifference(col);
                if (diff === 0) return null;
                return (
                  <tr key={`diff${i}`}>
                    <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 text-error">Doesn&apos;t add up — Paycheck {i + 1}</th>
                    <td colSpan={checks.length + 1} className="t-body-sm px-2 py-1.5 text-error" role="alert">
                      Gross minus before-tax, taxes and after-tax leaves {formatMoney(col.gross - col.beforeTax - col.taxes - col.afterTax - col.stockPassThrough)}, but take-home is {formatMoney(col.takeHome)} — a difference of {formatMoney(Math.abs(diff))}. Check the payslip lines.
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-col gap-0.5 px-4 py-2.5">
        <p className="t-body-sm text-on-surface-muted">
          Totals for {monthLabel(month)}: take-home {formatMoney(fig.takeHomeCents)} · saved from paychecks {formatMoney(fig.savingCents)} · total income {formatMoney(fig.budgetCents)}
          {fig.budgetCents > 0 && <> · take-home is {Math.round((fig.takeHomeCents / fig.budgetCents) * 100)}% of total income</>}
        </p>
        {evened && (
          <p className="t-body-sm text-on-surface-muted">
            Counted in the budget: {formatMoney(fig.budgetCents)} this month — the pay is evened out, so the budget counts the same every month while the real paydays land as they fall.
            {(() => { const d = countedVsArrived(source, today); return d !== 0 ? ` So far this year the budget is ${formatMoney(Math.abs(d))} ${d > 0 ? "ahead of" : "behind"} your real paydays.` : ""; })()}
          </p>
        )}
        {!evened && (() => {
          const extras = paydaysInMonth(source, month).filter((p) => p.isExtra);
          return extras.length > 0 ? (
            <p className="t-body-sm text-on-surface-muted">Includes an extra paycheck of {formatMoney(extras.reduce((s2, p) => s2 + p.takeHomeCents, 0))} this month.</p>
          ) : null;
        })()}
      </div>
      {void monthIdx}{void year}
    </section>
  );
}

function OtherIncomeBlock({ year, monthIdx, other }: { year: number; monthIdx: number; other: OtherIncome }) {
  const act = useAct();
  const [editing, setEditing] = useState<{ rowId: string; monthIdx: number; text: string; note: string } | null>(null);
  const [newName, setNewName] = useState("");
  const save = async (next: OtherIncome, label: string) => {
    await act(() => api.saveSetting({ key: "planner_other_income", value: JSON.stringify(next) }), {
      optimistic: (d) => patchSetting(d, "planner_other_income", JSON.stringify(next)),
      undoToast: label, failText: "Other income",
    });
  };
  const commit = async () => {
    if (!editing) return;
    const parsed = parsePlannerCell(editing.text, 0);
    if (parsed.cents === null) { setEditing(null); return; }
    const next: OtherIncome = {
      ...other,
      values: { ...other.values, [`${editing.rowId}|${editing.monthIdx}`]: parsed.cents },
      notes: { ...other.notes, [`${editing.rowId}|${editing.monthIdx}`]: editing.note },
    };
    setEditing(null);
    await save(next, "Other income saved — stock sold is money that reached the account after tax; the app never works out tax.");
  };
  return (
    <section className="card overflow-hidden" aria-label="Other income">
      <div className="border-b border-outline-variant bg-surface-subtle px-4 py-2.5">
        <span className="t-title text-on-surface">Other income</span>
        <span className="t-body-sm block text-on-surface-muted">Stock sold means money that reached the account after tax — the app never works out tax. Type an amount in any month; a note can ride with it.</span>
      </div>
      <div className="overflow-x-auto" data-no-swipe="true">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-outline-variant">
              <th scope="col" className="t-label sticky left-0 bg-surface px-3 py-2 text-on-surface-muted"> </th>
              {MONTH_SHORT.map((m, i) => <th key={m} scope="col" className={`t-label-sm num px-2 py-2 text-right ${i === monthIdx ? "bg-primary-container/40 text-primary" : "text-on-surface-muted"}`}>{m}</th>)}
            </tr>
          </thead>
          <tbody>
            {other.rows.map((r) => (
              <tr key={r.id}>
                <th scope="row" className="t-body-sm sticky left-0 bg-surface px-3 py-1.5 font-normal text-on-surface">
                  {r.name}
                  {r.name === "Stock sold" && <span className="t-label-sm block font-normal text-on-surface-subtle">Also on each person&apos;s payslip rows above when it runs through a paycheck</span>}
                </th>
                {Array.from({ length: 12 }, (_, i) => {
                  const v = other.values[`${r.id}|${i}`] ?? 0;
                  const isEd = editing?.rowId === r.id && editing?.monthIdx === i;
                  return (
                    <td key={i} className={`px-1 py-1 text-right ${INPUT_CELL_BG}`}>
                      {isEd ? (
                        <span className="flex flex-col gap-1">
                          <input aria-label={`Amount for ${r.name} in ${MONTH_SHORT[i]}`} inputMode="decimal" autoFocus value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                            onKeyDown={(e) => { if (e.key === "Enter") void commit(); if (e.key === "Escape") setEditing(null); }}
                            className="num t-body-sm w-20 rounded-control border border-primary px-1.5 py-1 text-right" />
                          <input aria-label={`Note for ${r.name} in ${MONTH_SHORT[i]}`} value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                            onKeyDown={(e) => { if (e.key === "Enter") void commit(); }}
                            className="t-body-sm w-20 rounded-control border border-outline-variant px-1.5 py-1" placeholder="Note" />
                          <Button onClick={() => void commit()}>Save</Button>
                        </span>
                      ) : (
                        <button type="button" onClick={() => setEditing({ rowId: r.id, monthIdx: i, text: v ? String(v / 100) : "", note: other.notes[`${r.id}|${i}`] ?? "" })}
                          className={`num t-body-sm ${v === 0 ? "text-on-surface-subtle" : "text-on-surface"}`} aria-label={`${r.name} in ${MONTH_SHORT[i]} ${year}: ${formatMoney(v)} — tap to change`}>
                          {formatMoney(v)}
                          {other.notes[`${r.id}|${i}`] && <StickyNote size={11} aria-hidden className="ml-1 inline text-on-surface-muted" />}
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <label className="flex items-center gap-2">
          <span className="t-label text-on-surface">Name your own row</span>
          <input aria-label="New other-income row name" value={newName} onChange={(e) => setNewName(e.target.value)} className="t-body min-h-10 rounded-control border border-outline bg-surface px-3 text-on-surface" />
        </label>
        <Button disabled={!newName.trim()} onClick={() => {
          const next = { ...other, rows: [...other.rows, { id: `oi_${Date.now()}`, name: newName.trim() }] };
          setNewName("");
          void save(next, `Added the row “${newName.trim()}”.`);
        }}>Add the row</Button>
        <span className="t-body-sm inline-flex items-center gap-1 text-on-surface-subtle"><Link2 size={13} aria-hidden /> A real amount can be typed here or linked to a deposit on the Income page — never both counted.</span>
      </div>
    </section>
  );
}

/** Bring in a payslip or a sheet (C134): a copied table, a CSV or
 *  pasted payslip text is read here and shown first — person, pay
 *  date, each line, where it will go, old and new amount. Unsure
 *  lines are marked and left out until chosen; nothing saves without
 *  a yes; the file itself is not kept after reading. PDF and
 *  Excel files are read here too; a picture goes to Muse's chat. */
function ImportSheet({ open, onClose, sources, onApply }: {
  open: boolean; onClose: () => void; sources: IncomeSource[];
  onApply: (next: IncomeSource[], label: string) => Promise<void>;
}) {
  const data = useData();
  const [text, setText] = useState("");
  const [fileNote, setFileNote] = useState("");
  const [personId, setPersonId] = useState("");
  const [payDate, setPayDate] = useState("");
  const [targets, setTargets] = useState<Record<number, string>>({});
  const parsed = useMemo(() => (text.trim() ? parseIncomeImport(text) : { lines: [], droppedSensitive: 0 }), [text]);
  const person = sources.find((s) => s.id === personId) ?? sources[0];
  const imported = readJson<{ person: string; payDate: string; gross: number; takeHome: number }[]>(data, "planner_imported_payslips", []);
  const grossLine = parsed.lines.find((l) => /gross/i.test(l.label));
  const takeHomeLine = parsed.lines.find((l) => /take.?home|net pay/i.test(l.label));
  const duplicate = person && payDate && grossLine?.cents != null && takeHomeLine?.cents != null
    ? isDuplicatePayslip(imported, { person: person.name, payDate, gross: grossLine.cents, takeHome: takeHomeLine.cents })
    : false;

  const [locked, setLocked] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const onFile = async (f: File, withPassword?: string) => {
    setFileNote("");
    setLocked(null);
    setTargets({});
    try {
      const got = await payslipText(new Uint8Array(await f.arrayBuffer()), readPdf, withPassword);
      setPassword("");
      if (got.problem === "password" || got.problem === "wrong-password") {
        setLocked(f);
        setText("");
        setFileNote(got.problem === "password" ? "This PDF needs its password. It is used once and never saved." : "That password didn't open it.");
      } else if (got.problem === "old-excel") setFileNote("This is the old Excel format. Save it as .xlsx first, or paste the table below.");
      else if (got.problem || !got.text.trim()) setFileNote("This one is a picture, with no text to read. Attach it in the Muse chat, or paste its text below.");
      else setText(got.text);
    } catch (e) {
      setFileNote(e instanceof Error ? e.message : "That file couldn't be read.");
    }
  };

  // Where a line goes unless the person chooses otherwise. The menu shows this
  // same answer, so nothing is saved that wasn't on screen.
  const targetOf = (l: (typeof parsed.lines)[number], i: number, lines: PayslipLine[]): string => {
    if (targets[i]) return targets[i]!;
    if (l.unsure || l.cents === null) return "out";
    if (/^(total )?gross( pay| earnings)?$/i.test(l.label.trim())) return "gross";
    const same = lines.find((x) => x.name.toLowerCase() === l.label.toLowerCase());
    return same ? `line:${same.id}` : "out";
  };

  const apply = async () => {
    if (!person) return;
    const nextLines = [...person.lines];
    let gross = person.grossCents;
    parsed.lines.forEach((l, i) => {
      if (l.cents === null) return;
      const target = targetOf(l, i, nextLines);
      if (target === "out") return;
      if (target === "gross") { gross = l.cents; return; }
      if (target.startsWith("line:")) {
        const id = target.slice(5);
        const idx = nextLines.findIndex((x) => x.id === id);
        if (idx >= 0) nextLines[idx] = { ...nextLines[idx]!, amountCents: l.cents };
      }
    });
    const next = sources.map((s) => s.id === person.id ? { ...s, grossCents: gross, lines: nextLines } : s);
    onClose();
    setText("");
    await onApply(next, "The payslip was brought in — one Undo takes it back.");
  };

  return (
    <Sheet title="Bring in a payslip or a sheet" open={open} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <p className="t-body-sm text-on-surface-muted">
          The file is never kept. Tax numbers, account numbers and addresses are never saved or shown.
        </p>
        <FileDrop label="Drop a payslip here, or choose one" hint="PDF, Excel, CSV or text, up to 8 MB" accept=".pdf,.xlsx,.csv,.txt,.tsv,application/pdf,text/csv,text/plain"
          onFiles={(files) => { if (files[0]) void onFile(files[0]); }} onError={setFileNote} />
        {fileNote && <p role="alert" className="t-body-sm rounded-control bg-warning-container px-3 py-2 text-on-warning-container">{fileNote}</p>}
        {locked && (
          <form className="flex items-end gap-3" onSubmit={(e) => { e.preventDefault(); void onFile(locked, password); }}>
            <label className="flex flex-1 flex-col gap-1">
              <span className="t-label text-on-surface">Password</span>
              <input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <Button look="main" type="submit" disabled={!password}>Open it</Button>
          </form>
        )}
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Or paste the payslip or table</span>
          <textarea aria-label="Paste a payslip or table" value={text} onChange={(e) => setText(e.target.value)} rows={5} className="t-body rounded-control border border-outline bg-surface px-3 py-2 text-on-surface" placeholder={"Gross pay\t2,160.00\n401(k)\t150.00"} />
        </label>
        {parsed.droppedSensitive > 0 && <p className="t-body-sm text-on-surface-muted">{parsed.droppedSensitive} line{parsed.droppedSensitive === 1 ? "" : "s"} that looked like a tax number, account number or address {parsed.droppedSensitive === 1 ? "was" : "were"} left out — never saved, never shown.</p>}
        {parsed.lines.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="t-label text-on-surface">Person</span>
                <select aria-label="Person" value={person?.id ?? ""} onChange={(e) => setPersonId(e.target.value)} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
                  {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="t-label text-on-surface">Pay date</span>
                <input type="date" aria-label="Pay date" value={payDate} onChange={(e) => setPayDate(e.target.value)} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
              </label>
            </div>
            {duplicate && <p role="alert" className="t-body-sm rounded-control bg-warning-container px-3 py-2 text-on-warning-container">This looks like the same payslip — same person, pay date, gross and take-home as one already brought in. Bringing it in again would count it twice.</p>}
            <div className="flex flex-col divide-y divide-outline-variant rounded-control border border-outline-variant">
              {parsed.lines.map((l, i) => {
                const oldLine = person?.lines.find((x) => x.name.toLowerCase() === l.label.toLowerCase());
                const oldCents = /gross/i.test(l.label) ? person?.grossCents : oldLine?.amountCents;
                return (
                  <div key={i} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <span className="t-body min-w-0 flex-1 text-on-surface">{l.label}{l.unsure && <span className="t-label-sm ml-2 rounded-full bg-warning-container px-2 py-0.5 text-on-warning-container">Not sure — left out until you choose</span>}</span>
                    <span className="num t-body-sm text-on-surface-muted">{oldCents != null ? `${formatMoney(oldCents)} → ` : ""}{l.cents != null ? formatMoney(l.cents) : "couldn't be read"}</span>
                    <select aria-label={`Where ${l.label} goes`} value={targetOf(l, i, person?.lines ?? [])} onChange={(e) => setTargets((t) => ({ ...t, [i]: e.target.value }))}
                      className="t-body-sm min-h-9 rounded-control border border-outline bg-surface px-2 text-on-surface">
                      <option value="gross">Gross pay</option>
                      {(person?.lines ?? []).map((x) => <option key={x.id} value={`line:${x.id}`}>{x.name}</option>)}
                      <option value="out">Leave it out</option>
                    </select>
                  </div>
                );
              })}
            </div>
            <Button look="main" disabled={!person || duplicate} onClick={() => void apply()}>Yes — save what was found</Button>
            <p className="t-body-sm text-on-surface-muted">Nothing saves without this yes, and one Undo takes the whole import back.</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
