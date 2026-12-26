// The Planner (C134, with C138 and C139) — the pure maths of the
// year grid. Everything here works in whole cents and is shared by
// the Planner screen and the checks (planner.test.ts), so the figures
// the grid shows are the figures the tests prove. The grid itself
// reads and saves through the same shared functions as Budget and
// Income (adapter.monthCategories / plannedIncomeCents for reading,
// setPlan / saveCategory / saveSetting for saving) — this module
// holds no second copy of any number, only the grid's own working:
// how a typed cell is read, how a percent is written, how a paste,
// fill or clear is one undoable step, and how the Income tab's
// paycheck columns add up.

import { annualSchedule } from "./annual";
import { monthIncome, type IncomeSource } from "./paychecks";

// ---------------------------------------------------------------------------
// Reading what a person types in a cell (C134 + C138 points 8 and 9)
// ---------------------------------------------------------------------------

export interface CellParse {
  cents: number | null;
  /** The percent typed ("10%"), when the entry was a percent. */
  pct: number | null;
  /** Plain words for why the entry could not be read, else null. */
  error: string | null;
}

/** A safe little formula reader for "=120*3": numbers, + − * / and
 *  brackets only — anything else is refused, never run. */
function evalFormula(expr: string): number | null {
  const tokens = expr.replace(/\s+/g, "");
  if (!/^[\d.+\-*/()]+$/.test(tokens) || tokens === "") return null;
  let pos = 0;
  const peek = () => tokens[pos] ?? "";
  function parseExpr(): number | null {
    let v = parseTerm();
    if (v === null) return null;
    while (peek() === "+" || peek() === "-") {
      const op = tokens[pos++]!;
      const rhs = parseTerm();
      if (rhs === null) return null;
      v = op === "+" ? v + rhs : v - rhs;
    }
    return v;
  }
  function parseTerm(): number | null {
    let v = parseFactor();
    if (v === null) return null;
    while (peek() === "*" || peek() === "/") {
      const op = tokens[pos++]!;
      const rhs = parseFactor();
      if (rhs === null || (op === "/" && rhs === 0)) return null;
      v = op === "*" ? v * rhs : v / rhs;
    }
    return v;
  }
  function parseFactor(): number | null {
    if (peek() === "-") { pos++; const v = parseFactor(); return v === null ? null : -v; }
    if (peek() === "+") { pos++; return parseFactor(); }
    if (peek() === "(") {
      pos++;
      const v = parseExpr();
      if (v === null || peek() !== ")") return null;
      pos++;
      return v;
    }
    const m = /^\d*\.?\d+/.exec(tokens.slice(pos));
    if (!m) return null;
    pos += m[0].length;
    const v = Number(m[0]);
    return Number.isFinite(v) ? v : null;
  }
  const v = parseExpr();
  if (v === null || pos !== tokens.length || !Number.isFinite(v)) return null;
  return v;
}

/** Reads one typed cell (C134, C138.9): "500", " $1,200 ", "(50)",
 *  "1,200", "=120*3" and "10%" are all numbers — text that merely
 *  LOOKS like a number is always read as one, and "(50)" is −50 as
 *  in a spreadsheet. A percent means that share of the month's
 *  planned income and is saved as money (the caller shows the hint).
 *  Anything else comes back with an error — a pasted cell that is
 *  not a number is marked, never silently skipped. */
export function parsePlannerCell(raw: string, incomeCents: number): CellParse {
  const t = raw.trim();
  if (t === "") return { cents: 0, pct: null, error: null }; // cleared cell = 0
  if (t.endsWith("%")) {
    const numPart = t.slice(0, -1).replace(/[$,\s]/g, "");
    const pct = Number(numPart);
    if (numPart === "" || !Number.isFinite(pct)) return { cents: null, pct: null, error: "That percentage can't be read." };
    if (incomeCents <= 0) return { cents: null, pct, error: "Add income first — a percentage needs this month's planned income." };
    return { cents: Math.round((pct / 100) * incomeCents), pct, error: null };
  }
  if (t.startsWith("=")) {
    const v = evalFormula(t.slice(1));
    if (v === null) return { cents: null, pct: null, error: "That sum can't be read — use numbers and + − * / only." };
    return { cents: Math.round(v * 100), pct: null, error: null };
  }
  // "(50)" is a negative, as in a spreadsheet.
  const paren = /^\((.*)\)$/.exec(t);
  const body = paren ? `-${paren[1]}` : t;
  const cleaned = body.replace(/[$,\s]/g, "");
  if (/^-?\d*\.?\d+$/.test(cleaned)) {
    return { cents: Math.round(Number(cleaned) * 100), pct: null, error: null };
  }
  // A plain sum like 450+25 still reads (the budget boxes allow it).
  if (/^-?[\d.]+([+-][\d.]+)+$/.test(cleaned)) {
    const v = evalFormula(cleaned);
    if (v !== null) return { cents: Math.round(v * 100), pct: null, error: null };
  }
  return { cents: null, pct: null, error: "That isn't a number — the cell keeps its old amount." };
}

// ---------------------------------------------------------------------------
// Percents (C134): of that month's planned income; a dash with no
// income; one decimal under 10%, none above.
// ---------------------------------------------------------------------------

export function formatPlannerPct(cents: number, incomeCents: number): string {
  if (incomeCents <= 0) return "—";
  const pct = (cents / incomeCents) * 100;
  const abs = Math.abs(pct);
  const body = abs < 10 ? abs.toFixed(1) : String(Math.round(abs));
  return `${pct < 0 ? "−" : ""}${body}%`;
}

/** The percent a person typed in the percent column, back to a share:
 *  "12" or "12%" both mean 12 percent of the month's income. */
export function parsePlannerPct(raw: string): number | null {
  const t = raw.trim().replace(/%\s*$/, "").replace(/[$,\s]/g, "");
  if (t === "") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

// ---------------------------------------------------------------------------
// The Budget tab's year grid (C134 + C138 points 3–5)
// ---------------------------------------------------------------------------

export interface PlannerLineInput {
  id: string;
  name: string;
  /** bill | everyday | irregular | annual | saving — the budget kinds. */
  kind: string;
  /** The 12 planned amounts, in cents. */
  planned: number[];
  /** The 12 spent amounts, in cents. */
  spent: number[];
}

/** What each saving line of the pay (401(k), Roth, HSA …) puts into the
 *  budget each month, for the whole household: two people's 401(k) are one
 *  row. The rows always add up to the "From paychecks" amount, to the cent,
 *  whether a pay is evened out or its extra paycheck is kept separate. */
export function paycheckSavingRows(sources: IncomeSource[], year: number): { name: string; planned: number[] }[] {
  const rows = new Map<string, { name: string; planned: number[] }>();
  for (const s of sources) {
    const lines = s.lines.filter((l) => l.counts === "saving" && l.amountCents > 0);
    const perPaycheck = lines.reduce((n, l) => n + l.amountCents, 0);
    if (perPaycheck === 0) continue;
    for (let m = 0; m < 12; m++) {
      const counted = monthIncome([s], `${year}-${String(m + 1).padStart(2, "0")}`).savingCents;
      let left = counted;
      lines.forEach((l, i) => {
        const part = i === lines.length - 1 ? left : Math.round((counted * l.amountCents) / perPaycheck);
        left -= part;
        const key = l.name.trim().toLowerCase();
        const row = rows.get(key) ?? { name: l.name, planned: Array<number>(12).fill(0) };
        row.planned[m] = (row.planned[m] ?? 0) + part;
        rows.set(key, row);
      });
    }
  }
  return [...rows.values()];
}

export interface PlannerSummaryRow {
  key: string;
  label: string;
  planned: number[];
  /** planned ÷ income per month (null = no income that month). */
  pct: (number | null)[];
  yearTotal: number;
  yearPct: number | null;
}

const pctOf = (cents: number, income: number): number | null => (income > 0 ? cents / income : null);

function summaryRow(key: string, label: string, planned: number[], income: number[]): PlannerSummaryRow {
  const yearTotal = planned.reduce((s, v) => s + v, 0);
  const yearIncome = income.reduce((s, v) => s + v, 0);
  return { key, label, planned, pct: planned.map((v, i) => pctOf(v, income[i] ?? 0)), yearTotal, yearPct: pctOf(yearTotal, yearIncome) };
}

/** The Budget tab's calculated rows, in the C138.4 order: the income
 *  block on top, then Saving shown as its two parts (Retirement and
 *  Goals — the same Saving money underneath, split by each saving
 *  line's chosen part), Monthly bills, Everyday, Non-Monthly/Annual,
 *  and Left to assign last. Every month, Saving + bills + everyday +
 *  non-monthly + Left to assign = the month's income, so their
 *  percents of income add up to 100 (up to rounding) — the checks
 *  prove it. `savingPartOf` says which part a saving line belongs to;
 *  `paycheckSaving` is the From-paychecks amount (Retirement, from
 *  the Income tab, never typed here). */
export function plannerSummary(args: {
  income: number[];
  takeHome: number[];
  paycheckSaving: number[];
  lines: PlannerLineInput[];
  savingPartOf: (line: PlannerLineInput) => "retirement" | "goals";
}): {
  rows: PlannerSummaryRow[];
  retirement: PlannerSummaryRow;
  goalsPart: PlannerSummaryRow;
  saving: PlannerSummaryRow;
  leftToAssign: number[];
} {
  const { income, takeHome, paycheckSaving, lines } = args;
  const months = income.length;
  const zeros = Array.from({ length: months }, () => 0);
  const sumKind = (kinds: string[]) => {
    const out = [...zeros];
    for (const l of lines) if (kinds.includes(l.kind)) l.planned.forEach((v, i) => { out[i] = (out[i] ?? 0) + v; });
    return out;
  };
  const retirementPlanned = [...paycheckSaving];
  const goalsPlanned = [...zeros];
  for (const l of lines) {
    if (l.kind !== "saving") continue;
    const target = args.savingPartOf(l) === "goals" ? goalsPlanned : retirementPlanned;
    l.planned.forEach((v, i) => { target[i] = (target[i] ?? 0) + v; });
  }
  const savingPlanned = retirementPlanned.map((v, i) => v + (goalsPlanned[i] ?? 0));
  const bills = sumKind(["bill"]);
  const everyday = sumKind(["everyday"]);
  const nonMonthly = sumKind(["irregular", "annual"]);
  const left = income.map((inc, i) => inc - (savingPlanned[i] ?? 0) - (bills[i] ?? 0) - (everyday[i] ?? 0) - (nonMonthly[i] ?? 0));
  const retirement = summaryRow("retirement", "Retirement", retirementPlanned, income);
  const goalsPart = summaryRow("goals-part", "Goals", goalsPlanned, income);
  const saving = summaryRow("saving", "Saving", savingPlanned, income);
  const rows: PlannerSummaryRow[] = [
    summaryRow("income", "Income", income, income),
    summaryRow("takehome", "Take-home", takeHome, income),
    summaryRow("paycheck-saving", "From paychecks", paycheckSaving, income),
    saving,
    summaryRow("bill", "Monthly bills", bills, income),
    summaryRow("everyday", "Everyday", everyday, income),
    summaryRow("nonmonthly", "Non-Monthly/Annual", nonMonthly, income),
    summaryRow("left", "Left to assign", left, income),
  ];
  return { rows, retirement, goalsPart, saving, leftToAssign: left };
}

/** A category's usual amount: the amount it has in the most months —
 *  the figure "Back to usual" returns a one-off month to. Ties go to
 *  the earliest month's amount. */
export function usualAmountCents(planned: number[]): number {
  const counts = new Map<number, number>();
  for (const v of planned) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = planned[0] ?? 0;
  let bestCount = 0;
  for (const v of planned) {
    const c = counts.get(v) ?? 0;
    if (c > bestCount) { best = v; bestCount = c; }
  }
  return best;
}

/** Spreading a typed year total (C134): evenly — the Annual schedule,
 *  so the 12 months add up to the year to the cent — or over the
 *  months left only, earlier months keeping what they have. */
export function spreadYearTotal(yearCents: number, mode: "evenly" | "months-left", current: number[], fromMonthIdx: number): number[] {
  if (mode === "evenly") return annualSchedule(yearCents);
  const out = [...current];
  const already = current.slice(0, fromMonthIdx).reduce((s, v) => s + v, 0);
  const rest = annualSchedule(yearCents - already);
  // annualSchedule spreads over 12; for the months left we spread the
  // remainder over exactly those months with the same spare-cent rule.
  const n = 12 - fromMonthIdx;
  if (n <= 0) return out;
  const total = yearCents - already;
  const base = Math.floor(total / n);
  const rem = total - base * n;
  void rest;
  for (let i = 0; i < n; i++) out[fromMonthIdx + i] = base + (i < rem ? 1 : 0);
  return out;
}

// ---------------------------------------------------------------------------
// Grid edits as undoable steps (C134): a typed cell, a pasted block, a
// fill and a clear are each ONE step with one Undo; Ctrl/Cmd+Z undoes
// and Shift+Ctrl/Cmd+Z redoes. The screen applies a step's changes
// through the ordinary saves; this stack only remembers the steps.
// ---------------------------------------------------------------------------

export interface CellChange { rowId: string; monthIdx: number; before: number; after: number }
export interface GridStep { label: string; changes: CellChange[] }

export class GridHistory {
  private undoStack: GridStep[] = [];
  private redoStack: GridStep[] = [];
  push(step: GridStep) {
    if (step.changes.length === 0) return;
    this.undoStack.push(step);
    this.redoStack = [];
  }
  undo(): GridStep | null {
    const step = this.undoStack.pop() ?? null;
    if (step) this.redoStack.push(step);
    return step;
  }
  redo(): GridStep | null {
    const step = this.redoStack.pop() ?? null;
    if (step) this.undoStack.push(step);
    return step;
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
}

/** The changes a pasted block makes (C134/C138.9): TSV from Google
 *  Sheets or Excel, rows × the months it covers. Every cell is read
 *  with parsePlannerCell; a cell that is not a number is reported in
 *  `bad` (marked on screen), never silently skipped. */
export function pasteBlockChanges(args: {
  text: string;
  rowIds: string[];
  startRow: number;
  startMonth: number;
  current: (rowId: string, monthIdx: number) => number;
  income: number[];
}): { changes: CellChange[]; bad: { row: number; col: number; text: string }[] } {
  const changes: CellChange[] = [];
  const bad: { row: number; col: number; text: string }[] = [];
  const rows = args.text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  rows.forEach((rowText, r) => {
    const rowId = args.rowIds[args.startRow + r];
    if (rowId === undefined) return;
    rowText.split("\t").forEach((cellText, c) => {
      const monthIdx = args.startMonth + c;
      if (monthIdx > 11) return;
      if (cellText.trim() === "") return; // an empty pasted cell leaves the month as it was
      const parsed = parsePlannerCell(cellText, args.income[monthIdx] ?? 0);
      if (parsed.cents === null) { bad.push({ row: args.startRow + r, col: monthIdx, text: cellText }); return; }
      const before = args.current(rowId, monthIdx);
      if (parsed.cents !== before) changes.push({ rowId, monthIdx, before, after: parsed.cents });
    });
  });
  return { changes, bad };
}

/** Fill right (C134): the chosen cell's amount copied to every later
 *  month of the year, as one step. */
export function fillRightChanges(rowId: string, fromMonthIdx: number, current: number[]): CellChange[] {
  const value = current[fromMonthIdx] ?? 0;
  const changes: CellChange[] = [];
  for (let i = fromMonthIdx + 1; i < 12; i++) {
    if ((current[i] ?? 0) !== value) changes.push({ rowId, monthIdx: i, before: current[i] ?? 0, after: value });
  }
  return changes;
}

/** The bottom bar over a selection (C134): sum, average, and the sum
 *  as a percent of the selected months' income. */
export function selectionStats(values: number[], incomeForMonths: number[]): { sum: number; average: number; pct: number | null } {
  const sum = values.reduce((s, v) => s + v, 0);
  const income = incomeForMonths.reduce((s, v) => s + v, 0);
  return { sum, average: values.length ? Math.round(sum / values.length) : 0, pct: pctOf(sum, income) };
}

// ---------------------------------------------------------------------------
// The Income tab (C134 + C138 point 1): paychecks are COLUMNS inside a
// month. The arithmetic check: gross − before-tax − taxes − after-tax
// must equal take-home; a difference is shown, never hidden.
// ---------------------------------------------------------------------------

export interface PayslipColumn {
  gross: number;
  beforeTax: number;
  taxes: number;
  afterTax: number;
  /** Employer money that is part of total income (HSA from employer…). */
  employerSaving: number;
  takeHome: number;
  /** Stock that ran through the payslip and came back out — shown,
   *  never income, never in any total. */
  stockPassThrough: number;
}

/** Total income (C134/C102) = take-home + 401(k) + Roth + HSA +
 *  employer HSA — here: take-home plus the saving lines the person
 *  counts (the caller passes them as the parts of before/after-tax
 *  that are saving). */
export function totalIncomeOf(col: PayslipColumn, countedSaving: number): number {
  return col.takeHome + countedSaving;
}

/** The check (C134): what gross minus the deductions says take-home
 *  should be, against the take-home itself. 0 = the payslip adds up. */
export function takeHomeDifference(col: PayslipColumn): number {
  return col.gross - col.beforeTax - col.taxes - col.afterTax - col.stockPassThrough - col.takeHome;
}

// ---------------------------------------------------------------------------
// Bringing income in from a file (C134): what can be read INSIDE the
// app is a copied table, a CSV, and a plain-text payslip paste. A PDF
// or a picture of a payslip, and an Excel workbook, need Muse's
// chat — the app says so on the import sheet rather than pretending.
// Whatever is read is only ever a preview: the person checks it and
// nothing saves without a yes.
// ---------------------------------------------------------------------------

export type ImportKind = "table" | "csv" | "text" | "pdf" | "image" | "excel";

export function importKindOf(fileName: string, mime: string): ImportKind {
  const name = fileName.toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|heic)$/.test(name)) return "image";
  if (/\.(xlsx|xls)$/.test(name) || mime.includes("spreadsheetml") || mime.includes("ms-excel")) return "excel";
  if (name.endsWith(".csv") || mime === "text/csv") return "csv";
  return "text";
}

/** True when the app itself can read the file: CSV and plain text.
 *  PDFs, pictures and Excel files go through Muse's chat. */
export const importReadableInApp = (kind: ImportKind): boolean => kind === "csv" || kind === "text" || kind === "table";

export interface ImportLine { label: string; cents: number | null; unsure: boolean }

/** Lines that must never be saved or shown (C134): anything that
 *  looks like a tax id, an account number or an address is dropped
 *  from the preview entirely. */
const SENSITIVE_LINE = /(social\s*security|ssn|tax\s*id|\b ein\b|account\s*(number|no\.?|#)|routing|iban|\b\d{3}-\d{2}-\d{4}\b|\b\d{9,}\b|street|avenue|\bave\b|\broad\b|\bblvd\b|zip\s*code|postal)/i;

function splitCsvRow(row: string): string[] {
  const parts = row.split(",").map((c) => c.trim());
  const out: string[] = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && /^\d{1,3}$/.test(prev) && /^\d{3}(\.\d{1,2})?$/.test(p)) {
      out[out.length - 1] = `${prev},${p}`;
    } else {
      out.push(p);
    }
  }
  return out.filter((c) => c !== "");
}

/** Reads CSV / pasted-table / plain payslip text into preview lines:
 *  a label and an amount per row. A row whose amount cannot be read
 *  is kept and marked unsure — it stays out until the person chooses.
 *  Sensitive lines are dropped, not shown. */
export function parseIncomeImport(text: string): { lines: ImportLine[]; droppedSensitive: number } {
  const lines: ImportLine[] = [];
  let droppedSensitive = 0;
  for (const rawRow of text.replace(/\r\n?/g, "\n").split("\n")) {
    const row = rawRow.trim();
    if (!row) continue;
    if (SENSITIVE_LINE.test(row)) { droppedSensitive++; continue; }
    // Tab-separated rows split on tabs. Comma rows split on commas —
    // except a comma inside a number ("2,160.00"), which is a
    // thousands separator, not a cell break.
    const cells = row.includes("\t")
      ? row.split("\t").map((c) => c.trim()).filter((c) => c !== "")
      : splitCsvRow(row);
    if (cells.length === 0) continue;
    // The amount is the last cell that reads as a number; the label
    // is everything before it.
    let amountIdx = -1;
    let cents: number | null = null;
    for (let i = cells.length - 1; i >= 0; i--) {
      const parsed = parsePlannerCell(cells[i]!, 0);
      if (parsed.cents !== null && /\d/.test(cells[i]!)) { amountIdx = i; cents = parsed.cents; break; }
    }
    if (amountIdx === -1 || cents === null) {
      lines.push({ label: cells.join(" "), cents: null, unsure: true });
      continue;
    }
    const label = cells.slice(0, amountIdx).join(" ").trim();
    if (!label) { lines.push({ label: cells[amountIdx]!, cents, unsure: true }); continue; }
    lines.push({ label, cents: Math.abs(cents), unsure: false });
  }
  return { lines, droppedSensitive };
}

/** The same payslip brought in twice is noticed (C134): same person,
 *  same pay date, same gross and take-home as one already recorded. */
export function isDuplicatePayslip(
  seen: { person: string; payDate: string; gross: number; takeHome: number }[],
  candidate: { person: string; payDate: string; gross: number; takeHome: number },
): boolean {
  return seen.some((s) => s.person === candidate.person && s.payDate === candidate.payDate
    && s.gross === candidate.gross && s.takeHome === candidate.takeHome);
}
