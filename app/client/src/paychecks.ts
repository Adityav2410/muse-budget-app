// Paychecks (C95–C102, C105) — THE one shared calculation for income
// sources. Every surface that talks about pay reads through here:
// Budget Month (the Income group and Left to assign, via adapter's
// plannedIncomeCents + the synthetic "From paychecks" Saving line),
// Budget Year (the extra-paycheck marks), Bills (the paycheck table),
// the checking forecast (real payday dates), Reports' cash flow
// (money really received) and Home (the extra-paycheck notice).
//
// A paycheck is a LIST OF LINES, not fixed fields (C105). Each line
// has a name, an amount, who pays it (you or your employer) and how
// it counts:
//   tax    — taken out, never in the budget;
//   saving — counts as income AND as saving when the source's switch
//            is on (C98/C102), so Left to assign never moves;
//   cost   — taken out and not in the budget, UNLESS the person picks
//            a spending category for the line; then it counts as
//            income and as spending, so the budget still balances;
//   none   — shown for the record only (employer pension share,
//            gratuity), never deducted, never in the budget.
// Take-home = gross − the lines YOU pay (record-only lines excluded).
// A payslip type only fills in the usual lines; everything can be
// renamed, removed or added, and no type ever carries a tax rate or
// works out tax — the person types the amounts from the payslip.

export type PayslipCounts = "tax" | "saving" | "cost" | "none";
export type Payer = "you" | "employer";

export interface PayslipLine {
  id: string;
  name: string;
  amountCents: number;
  payer: Payer;
  counts: PayslipCounts;
  /** Cost lines only: a spending category the person picked. When set,
   *  the line counts as income and as spending in that category. */
  categoryId?: string | null;
  /** C138 point 4: which part of Saving this line belongs to in the
   *  Planner — "retirement" (the default for saving lines: 401(k),
   *  Roth, HSA and other retirement/investment saving) or "goals".
   *  The person can choose the part for each saving line; the two
   *  parts always add up to the same Saving total underneath. */
  part?: "retirement" | "goals";
  /** C134 Income tab: "Stock on the payslip, not paid in cash" — vested
   *  stock that runs through the payslip and is taken out again. It is
   *  shown on the grid for the record and is NEVER income: it is not
   *  deducted from gross and never counted anywhere. */
  stockPassThrough?: boolean;
}

export type PaySchedule =
  | { kind: "weekly"; anchorDate: string } // a known payday; every 7 days from it
  | { kind: "biweekly"; lastPayday: string } // a last payday; every 14 days from it
  | { kind: "semimonthly"; day1: number; day2: number | "last"; weekendToFriday: boolean }
  | { kind: "monthly"; day: number | "last"; weekendToFriday: boolean }
  | { kind: "varies" };

export type ExtraMode = "separate" | "add" | "spread";

/** A change to one paycheck (C97): this paycheck only, or this one and
 *  every later one (a raise). takeHomeCents replaces the usual
 *  take-home for the affected paychecks. countForNextMonth moves the
 *  paycheck in the BUDGET only — the money still arrives on its real
 *  date in the forecast and the account. */
export interface PaycheckChange {
  date: string;
  scope: "once" | "onward";
  takeHomeCents?: number | null;
  countForNextMonth?: boolean;
}

export interface ExtraPlacement {
  kind: "goal" | "category" | "budget";
  targetId: string;
  targetName: string;
  /** C120: the amount planned for the place, in cents — the paycheck's
   *  take-home when it was given a place. It stays a PLAN until the
   *  paycheck really arrives (see placementOutcomes): only money that
   *  arrived is ever counted toward a goal. When the paycheck comes
   *  in smaller, the person can lower this to what arrived. Rows saved
   *  before this field existed read as the paycheck's take-home. */
  amountCents?: number;
}

/** The amount a placement plans for its place (C120): the amount the
 *  person gave it, or the paycheck's take-home when none was stored. */
export const placementAmountCents = (p: Paycheck, placement: ExtraPlacement): number =>
  placement.amountCents != null && placement.amountCents > 0 ? placement.amountCents : p.takeHomeCents;

export interface IncomeSource {
  id: string;
  name: string; // "Alex", "Sam" — the line name in Income
  employer: string;
  currency: string;
  payslipType: "takehome" | "us" | "india" | "simple";
  grossCents: number;
  lines: PayslipLine[];
  schedule: PaySchedule;
  extraMode: ExtraMode;
  /** C139: how this paycheck counts in the budget — the choice sits in
   *  Paycheck setup, per paycheck (it replaces the old household-wide
   *  choice). "separate" (chosen at first): normal months count the
   *  normal paychecks and a month with one more shows it as an Extra
   *  paycheck. "evened": every month counts the same — the paychecks
   *  that really fall in the year, shared over the months from
   *  `evenFromMonth` on, so a full year adds up exactly. Absent =
   *  follow extraMode ("spread" reads as evened from January). Only
   *  weekly and every-2-weeks pay ever shows the question. */
  budgetMode?: "separate" | "evened";
  /** C139: the month (YYYY-MM) the evened-out counting starts from.
   *  Earlier months keep what they had. "" / absent = January of the
   *  year being worked out. */
  evenFromMonth?: string;
  /** The C98 switch: null = automatic (ON once the source has saving
   *  amounts filled in — C102, product decision); true/false = the
   *  person chose. */
  countSaving: boolean | null;
  changes: PaycheckChange[];
  /** Extra paychecks the person has given a place (C96), by payday date. */
  placements: Record<string, ExtraPlacement>;
}

export interface Paycheck {
  sourceId: string;
  sourceName: string;
  date: string; // the real payday — forecast and account timing
  budgetMonth: string; // the month it counts in (C97 count-for-next-month)
  takeHomeCents: number;
  savingCents: number; // this paycheck's saving lines, when the switch is on
  costCategorizedCents: number; // cost lines with a category picked
  isExtra: boolean; // a 3rd biweekly / 5th weekly paycheck in its month
}

// ---------------------------------------------------------------------------
// Dates (plain YYYY-MM-DD arithmetic, no time zones)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const parseDate = (d: string): number => Date.parse(`${d}T12:00:00Z`);
const fmtDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDaysTo = (d: string, n: number): string => fmtDate(parseDate(d) + n * DAY_MS);
export const daysBetween = (a: string, b: string): number => Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
const weekdayOf = (d: string): number => new Date(parseDate(d)).getUTCDay(); // 0 Sun … 6 Sat

/** A payday that lands on a weekend moves to the Friday before (C95),
 *  when the source keeps that rule. */
export function adjustWeekend(date: string, toFriday: boolean): string {
  if (!toFriday) return date;
  const wd = weekdayOf(date);
  if (wd === 6) return addDaysTo(date, -1);
  if (wd === 0) return addDaysTo(date, -2);
  return date;
}

const daysInMonthOf = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthOf = (date: string): string => date.slice(0, 7);
export const nextMonthOf = (month: string): string => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

// ---------------------------------------------------------------------------
// Payslip lines (C105 / C98 / C102)
// ---------------------------------------------------------------------------

/** The lines YOU pay: everything deducted from gross except the
 *  record-only lines. A stock pass-through line (C134) IS deducted —
 *  the stock ran through the payslip and came straight back out —
 *  even though it never counts as income, saving or cost. */
export const youPayCents = (s: IncomeSource): number =>
  s.lines.filter((l) => l.payer === "you" && (l.counts !== "none" || l.stockPassThrough)).reduce((sum, l) => sum + l.amountCents, 0);

export const takeHomeCents = (s: IncomeSource): number => s.grossCents - youPayCents(s);

/** All saving lines, yours and your employer's (a 401(k) match is
 *  saving too). */
export const savingLinesCents = (s: IncomeSource): number =>
  s.lines.filter((l) => l.counts === "saving").reduce((sum, l) => sum + l.amountCents, 0);

/** Cost lines with a spending category picked: they count as income
 *  and as spending, so the budget still balances. */
export const costCategorizedCents = (s: IncomeSource): number =>
  s.lines.filter((l) => l.counts === "cost" && l.categoryId).reduce((sum, l) => sum + l.amountCents, 0);

/** The C98 switch, with C102's default: ON once a source has saving
 *  amounts filled in, unless the person turned it off. */
export const countSavingOn = (s: IncomeSource): boolean =>
  s.countSaving != null ? s.countSaving : savingLinesCents(s) > 0;

export const savingPerPaycheckCents = (s: IncomeSource): number =>
  countSavingOn(s) ? savingLinesCents(s) : 0;

/** The parts check (C98): the lines must not take out more than the
 *  gross. Returns a plain sentence when they do, else null. */
export function payslipProblem(s: IncomeSource): string | null {
  if (s.grossCents < 0) return "Gross pay can't be below zero.";
  if (s.lines.some((l) => l.amountCents < 0)) return "A payslip line can't be below zero.";
  if (takeHomeCents(s) < 0) return "The lines you pay add up to more than the gross pay — check the amounts against the payslip.";
  return null;
}

// ---------------------------------------------------------------------------
// Payslip types (C105): usual lines only — never rates, never tax maths.
// Amounts start at 0: the person types them from their own payslip.
// ---------------------------------------------------------------------------

export interface PayslipType {
  id: IncomeSource["payslipType"];
  name: string;
  usualSchedule: string;
  lines: PayslipLine[];
  suggestions: string[];
}

const line = (id: string, name: string, payer: Payer, counts: PayslipCounts): PayslipLine =>
  ({ id, name, amountCents: 0, payer, counts, categoryId: null });

export const PAYSLIP_TYPES: PayslipType[] = [
  {
    id: "takehome", name: "Just take-home", usualSchedule: "varies",
    lines: [], suggestions: [],
  },
  {
    id: "us", name: "United States", usualSchedule: "biweekly",
    lines: [
      line("us_fed", "Federal income tax", "you", "tax"),
      line("us_state", "State income tax", "you", "tax"),
      line("us_ss", "Social Security", "you", "tax"),
      line("us_med", "Medicare", "you", "tax"),
      line("us_401k", "401(k)", "you", "saving"),
      line("us_roth401k", "Roth 401(k)", "you", "saving"),
      line("us_hsa", "HSA", "you", "saving"),
      line("us_health", "Health insurance", "you", "cost"),
      line("us_dental", "Dental insurance", "you", "cost"),
      line("us_vision", "Vision insurance", "you", "cost"),
      line("us_life", "Life & disability insurance", "you", "cost"),
      line("us_match", "401(k) match", "employer", "saving"),
      line("us_emp_hsa", "HSA (employer)", "employer", "saving"),
    ],
    suggestions: ["FSA", "Stock purchase plan", "Commuter"],
  },
  {
    id: "india", name: "India", usualSchedule: "monthly",
    lines: [
      line("in_tds", "Income tax (TDS)", "you", "tax"),
      line("in_pt", "Professional tax", "you", "tax"),
      line("in_epf", "Provident Fund (EPF)", "you", "saving"),
      line("in_vpf", "Voluntary PF", "you", "saving"),
      line("in_nps", "NPS", "you", "saving"),
      line("in_esi", "ESI", "you", "cost"),
      line("in_health", "Health insurance", "you", "cost"),
      line("in_emp_epf", "Provident Fund (employer)", "employer", "saving"),
      line("in_emp_nps", "NPS (employer)", "employer", "saving"),
      line("in_eps", "Employer pension share (EPS)", "employer", "none"),
      line("in_gratuity", "Gratuity", "employer", "none"),
    ],
    suggestions: [],
  },
  {
    id: "simple", name: "Simple (any other country)", usualSchedule: "monthly",
    lines: [
      line("sm_tax", "Tax", "you", "tax"),
      line("sm_pension", "Pension or retirement", "you", "saving"),
      line("sm_insurance", "Insurance", "you", "cost"),
      line("sm_other", "Other", "you", "cost"),
    ],
    suggestions: [],
  },
];

/** "Just take-home" is always offered first (C105); the type and the
 *  currency are chosen per income source, not per household. */
export const payslipTypeOf = (id: string): PayslipType =>
  PAYSLIP_TYPES.find((t) => t.id === id) ?? PAYSLIP_TYPES[0]!;

// ---------------------------------------------------------------------------
// Paydays (C95): worked out from the schedule for any range. Weekly and
// 14-day pay is counted from the DATE, never as "2 per month" — a year
// can hold 27 paychecks, and this never assumes 26.
// ---------------------------------------------------------------------------

function rawPaydaysInMonth(s: IncomeSource, month: string): string[] {
  const sch = s.schedule;
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const dim = daysInMonthOf(y, m);
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(dim).padStart(2, "0")}`;
  if (sch.kind === "weekly" || sch.kind === "biweekly") {
    const step = sch.kind === "weekly" ? 7 : 14;
    const anchor = sch.kind === "weekly" ? sch.anchorDate : sch.lastPayday;
    // Step the anchor into this month, in either direction.
    const diff = daysBetween(anchor, monthStart);
    let first = addDaysTo(anchor, Math.ceil(diff / step) * step);
    if (first < monthStart) first = addDaysTo(first, step);
    const out: string[] = [];
    for (let d = first; d <= monthEnd; d = addDaysTo(d, step)) out.push(d);
    return out;
  }
  if (sch.kind === "semimonthly") {
    const d1 = Math.min(sch.day1, dim);
    const d2 = sch.day2 === "last" ? dim : Math.min(sch.day2, dim);
    const raw = [
      adjustWeekend(`${month}-${String(d1).padStart(2, "0")}`, sch.weekendToFriday),
      adjustWeekend(`${month}-${String(d2).padStart(2, "0")}`, sch.weekendToFriday),
    ];
    // A weekend move can pull a payday into the month before (the 1st
    // on a Saturday → the Friday before): it still belongs to its own
    // month for counting, so keep the scheduled month, not the date's.
    return [...new Set(raw)].sort();
  }
  if (sch.kind === "monthly") {
    const d = sch.day === "last" ? dim : Math.min(sch.day, dim);
    return [adjustWeekend(`${month}-${String(d).padStart(2, "0")}`, sch.weekendToFriday)];
  }
  return []; // varies: no schedule to work out
}

/** The usual number of paychecks in a month for the schedule — the
 *  ones past it are the extra paychecks (C96). */
export const normalPerMonth = (s: IncomeSource): number =>
  s.schedule.kind === "weekly" ? 4 : s.schedule.kind === "biweekly" ? 2 : 0;

/** Every paycheck of one source whose REAL date falls in [from, to]. */
export function paydaysBetween(s: IncomeSource, from: string, to: string): Paycheck[] {
  const out: Paycheck[] = [];
  let month = monthOf(from);
  const lastMonth = monthOf(to);
  let guard = 0;
  while (month <= lastMonth && guard++ < 600) {
    const dates = rawPaydaysInMonth(s, month);
    const normal = normalPerMonth(s);
    dates.forEach((date, i) => {
      // Weekend-adjusted semimonthly/monthly dates can land just
      // outside their scheduled month; range membership is by the
      // real (adjusted) date.
      if (date < from || date > to) return;
      out.push(buildPaycheck(s, date, normal > 0 && i >= normal));
    });
    month = nextMonthOf(month);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function buildPaycheck(s: IncomeSource, date: string, isExtra: boolean): Paycheck {
  let takeHome = takeHomeCents(s);
  let budgetMonth = monthOf(date);
  // C97 changes: a "once" change for this exact date wins over an
  // "onward" change; the latest onward change on or before the date
  // applies to it and every later paycheck (a raise).
  const onward = s.changes
    .filter((c) => c.scope === "onward" && c.date <= date)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const c of onward) {
    if (c.takeHomeCents != null) takeHome = c.takeHomeCents;
    if (c.countForNextMonth) budgetMonth = nextMonthOf(monthOf(date));
  }
  for (const c of s.changes) {
    if (c.scope !== "once" || c.date !== date) continue;
    if (c.takeHomeCents != null) takeHome = c.takeHomeCents;
    if (c.countForNextMonth) budgetMonth = nextMonthOf(monthOf(date));
  }
  const ratio = takeHomeCents(s) > 0 ? takeHome / takeHomeCents(s) : 1;
  return {
    sourceId: s.id, sourceName: s.name, date, budgetMonth,
    takeHomeCents: takeHome,
    // A changed paycheck (a smaller check, a bonus) scales its saving
    // and categorized-cost lines with it, so the pair stays balanced.
    savingCents: Math.round(savingPerPaycheckCents(s) * ratio),
    costCategorizedCents: Math.round(costCategorizedCents(s) * ratio),
    isExtra,
  };
}

export const paydaysInYear = (s: IncomeSource, year: number): Paycheck[] =>
  paydaysBetween(s, `${year}-01-01`, `${year}-12-31`);

export const paydaysInMonth = (s: IncomeSource, month: string): Paycheck[] =>
  paydaysBetween(s, `${month}-01`, `${month}-31`);

/** Months of a year that hold an extra paycheck for this source. */
export function extraMonthsInYear(s: IncomeSource, year: number): string[] {
  const months = new Set<string>();
  for (const p of paydaysInYear(s, year)) if (p.isExtra) months.add(monthOf(p.date));
  return [...months].sort();
}

// ---------------------------------------------------------------------------
// The month's figures (C96 + C99): ONE function gives the budget income
// and the money really arriving, for every source together.
// ---------------------------------------------------------------------------

export interface SourceMonthFigure {
  sourceId: string;
  name: string;
  /** What the budget counts for this source this month. */
  budgetCents: number;
  /** The saving add-back inside budgetCents (C98): the same amount is
   *  assigned to Saving, so Left to assign does not move. */
  savingCents: number;
  /** Cost lines with a category picked, inside budgetCents (C105). */
  costCategorizedCents: number;
  /** Money really arriving in the bank this month (real dates, every
   *  paycheck, extras included) — the forecast and cash flow read it. */
  arrivingCents: number;
  paydays: Paycheck[];
  extras: Paycheck[];
}

/** C139: is this paycheck evened out over the year? The stored choice
 *  (budgetMode) wins; a source saved before it existed reads its old
 *  extraMode — "spread" was the same idea — as evened. */
export function isEvenedOut(s: IncomeSource): boolean {
  if (s.budgetMode) return s.budgetMode === "evened";
  return s.extraMode === "spread";
}

/** C139: the month evened counting starts from, for a month in `month`'s
 *  year — the stored start month when it falls in that year, January
 *  when it fell in an earlier year, and null when it only starts in a
 *  later year (this year still counts the old way). */
export function evenStartMonth(s: IncomeSource, month: string): string | null {
  const year = month.slice(0, 4);
  const raw = (s.evenFromMonth ?? "").trim();
  if (!/^\d{4}-\d{2}$/.test(raw)) return `${year}-01`;
  if (raw.slice(0, 4) < year) return `${year}-01`;
  if (raw.slice(0, 4) > year) return null;
  return raw;
}

/** C139: the figures shown under the two choices in Paycheck setup,
 *  worked out from the source as it stands (the amount just typed) and
 *  the REAL paydays of `year`: a normal month's counted take-home, the
 *  months that hold an extra paycheck (from the real dates, never a
 *  fixed 2), what those months count when separate, and the evened
 *  amount every month counts. With $1,800 every 2 weeks in 2027 this
 *  reads: normal $3,600, extra months count $5,400, evened $3,900. */
export function evenedPreview(s: IncomeSource, year: number): {
  normalCents: number; extraMonths: string[]; extraMonthCents: number; evenedCents: number; paychecks: number;
} {
  const separate: IncomeSource = { ...s, budgetMode: "separate", extraMode: "separate" };
  const evenedSrc: IncomeSource = { ...s, budgetMode: "evened", extraMode: "spread", evenFromMonth: `${year}-01` };
  const checks = paydaysInYear(s, year);
  const extras = extraMonthsInYear(s, year);
  // A normal month: the first month of the year with no extra paycheck.
  const normalMonth = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`)
    .find((m) => !extras.includes(m)) ?? `${year}-01`;
  return {
    normalCents: monthIncome([separate], normalMonth).takeHomeCents,
    extraMonths: extras,
    extraMonthCents: extras[0] ? monthIncome([separate], extras[0]).takeHomeCents : 0,
    evenedCents: monthIncome([evenedSrc], `${year}-02`).takeHomeCents,
    paychecks: checks.length,
  };
}

/** C138/C139: for an evened-out source, how the budget's counting
 *  stands against the real paydays so far this year — positive =
 *  counted ahead of the real paydays, negative = behind. Real dates
 *  only: what has really arrived (paydays on or before today) against
 *  what the budget has counted for the months begun. */
export function countedVsArrived(s: IncomeSource, today: string): number {
  const year = today.slice(0, 4);
  let counted = 0;
  for (let m = 1; m <= Number(today.slice(5, 7)); m++) {
    counted += monthIncome([s], `${year}-${String(m).padStart(2, "0")}`).takeHomeCents;
  }
  const arrived = paydaysBetween(s, `${year}-01-01`, today).reduce((sum, p) => sum + p.takeHomeCents, 0);
  return counted - arrived;
}

function countedPaychecks(s: IncomeSource, month: string): Paycheck[] {
  // Paychecks that COUNT in this budget month: their budget month is
  // this month (a count-for-next-month paycheck counts in the next).
  const year = Number(month.slice(0, 4));
  const around = [
    ...paydaysInYear(s, year - 1), ...paydaysInYear(s, year), ...paydaysInYear(s, year + 1),
  ].filter((p) => p.budgetMonth === month);
  return around;
}

function sourceMonthFigure(s: IncomeSource, month: string): SourceMonthFigure {
  const counted = countedPaychecks(s, month);
  const arriving = paydaysInMonth(s, month);
  const year = Number(month.slice(0, 4));
  let budget = 0;
  let saving = 0;
  let costCat = 0;
  // C139: evened out — every month from the start month on counts the
  // same: the paychecks that really fall in that stretch of the year
  // (the year's real count — 26, 52, sometimes 27 — never 15/14 or a
  // fixed 2 extra months), shared over the months left in the year,
  // with the last month taking the remainder so the stretch adds up
  // exactly. A pay change mid-year is already inside the real
  // paychecks, so the sharing follows it. Months before the start
  // month keep what they had (the separate counting below).
  const evened = isEvenedOut(s);
  const fromMonth = evened ? evenStartMonth(s, month) : null;
  if (evened && fromMonth !== null && month >= fromMonth) {
    const pool = paydaysInYear(s, year).filter((p) => p.budgetMonth >= fromMonth && p.budgetMonth.slice(0, 4) === String(year));
    const poolTotal = pool.reduce((sum, p) => sum + p.takeHomeCents, 0);
    const poolSaving = pool.reduce((sum, p) => sum + p.savingCents, 0);
    const poolCost = pool.reduce((sum, p) => sum + p.costCategorizedCents, 0);
    const firstIdx = Number(fromMonth.slice(5, 7)) - 1;
    const monthsLeft = 12 - firstIdx;
    const isLast = month.endsWith("-12");
    const share = (total: number) => isLast ? total - Math.round(total / monthsLeft) * (monthsLeft - 1) : Math.round(total / monthsLeft);
    budget = share(poolTotal);
    saving = share(poolSaving);
    costCat = share(poolCost);
  } else if (!evened && s.extraMode === "add") {
    budget = counted.reduce((sum, p) => sum + p.takeHomeCents, 0);
    saving = counted.reduce((sum, p) => sum + p.savingCents, 0);
    costCat = counted.reduce((sum, p) => sum + p.costCategorizedCents, 0);
  } else {
    // Keep them separate (the default): the budget uses the normal
    // paychecks; an extra counts once it is given a place (C120) —
    // ANY place: this month's budget, a goal, or a category. The
    // place decides where the money is assigned (adapter's
    // monthCategories adds a goal/category placement to that line's
    // plan, so Left to assign does not move for those; a "budget"
    // placement has no line, so Left to assign rises by the amount).
    // An extra with no place is never hidden — it shows in Income,
    // Budget Year and the forecast either way.
    for (const p of counted) {
      if (!p.isExtra || s.placements[p.date]) {
        budget += p.takeHomeCents;
        saving += p.savingCents;
        costCat += p.costCategorizedCents;
      }
    }
  }
  return {
    sourceId: s.id, name: s.name,
    // Budget income = counted take-home + the saving add-back + cost
    // lines with a category picked (C105: those count as income and
    // as spending in their category, so the budget still balances).
    budgetCents: budget + saving + costCat,
    savingCents: saving,
    costCategorizedCents: costCat,
    arrivingCents: arriving.reduce((sum, p) => sum + p.takeHomeCents, 0),
    paydays: counted,
    extras: counted.filter((p) => p.isExtra),
  };
}

export interface MonthIncome {
  /** The month's budget income: take-home counted for the month plus
   *  the saving add-back (which is assigned to Saving on the other
   *  side, so Left to assign is the same either way). */
  budgetCents: number;
  takeHomeCents: number;
  savingCents: number;
  arrivingCents: number;
  perSource: SourceMonthFigure[];
}

/** THE shared month figure (C99). */
export function monthIncome(sources: IncomeSource[], month: string): MonthIncome {
  const perSource = sources.map((s) => sourceMonthFigure(s, month));
  return {
    budgetCents: perSource.reduce((sum, f) => sum + f.budgetCents, 0),
    takeHomeCents: perSource.reduce((sum, f) => sum + (f.budgetCents - f.savingCents), 0),
    savingCents: perSource.reduce((sum, f) => sum + f.savingCents, 0),
    arrivingCents: perSource.reduce((sum, f) => sum + f.arrivingCents, 0),
    perSource,
  };
}

/** The year's budget income and arriving total for one source. */
export function yearIncome(s: IncomeSource, year: number): { budgetCents: number; arrivingCents: number; paychecks: number } {
  const checks = paydaysInYear(s, year);
  let budget = 0;
  for (let m = 1; m <= 12; m++) {
    budget += sourceMonthFigure(s, `${year}-${String(m).padStart(2, "0")}`).budgetCents;
  }
  return {
    budgetCents: budget,
    arrivingCents: checks.reduce((sum, p) => sum + p.takeHomeCents, 0),
    paychecks: checks.length,
  };
}

/** The next extra paycheck on or after `today`, within `withinDays`.
 *  C139: an evened-out paycheck never raises this notice — its extra
 *  paycheck is already shared into every month. */
export function nextExtraPaycheck(
  sources: IncomeSource[], today: string, withinDays: number,
): { sourceName: string; date: string; amountCents: number } | null {
  const until = addDaysTo(today, withinDays);
  let best: { sourceName: string; date: string; amountCents: number } | null = null;
  for (const s of sources) {
    if (isEvenedOut(s)) continue;
    for (const p of paydaysBetween(s, today, until)) {
      if (!p.isExtra) continue;
      if (!best || p.date < best.date) best = { sourceName: s.name, date: p.date, amountCents: p.takeHomeCents };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Matching deposits (C97): a deposit matches a planned payday of the
// same source when it lands within a few days and the amount is
// reasonable (within a quarter of the planned amount). A deposit that
// equals a whole month's paychecks together (a lumped bank description)
// matches them as a group. The person can correct a match — the
// function is pure, so a correction is just a different deposit list.
// ---------------------------------------------------------------------------

export interface Deposit { id: string; date: string; amountCents: number; sourceId: string }
export interface PaycheckMatch {
  paycheck: Paycheck;
  depositId: string | null;
  receivedCents: number | null;
  differenceCents: number | null; // received − planned
}

export function matchDeposits(
  paychecks: Paycheck[], deposits: Deposit[], opts: { withinDays?: number } = {},
): PaycheckMatch[] {
  const within = opts.withinDays ?? 4;
  const used = new Set<string>();
  const result = new Map<string, PaycheckMatch>();
  const key = (p: Paycheck) => `${p.sourceId}|${p.date}`;
  const sorted = [...paychecks].sort((a, b) => a.date.localeCompare(b.date));
  for (const p of sorted) {
    let best: { d: Deposit; gap: number } | null = null;
    for (const d of deposits) {
      if (used.has(d.id) || d.sourceId !== p.sourceId) continue;
      const gap = Math.abs(daysBetween(p.date, d.date));
      if (gap > within) continue;
      if (Math.abs(d.amountCents - p.takeHomeCents) > Math.max(2500, Math.round(p.takeHomeCents * 0.25))) continue;
      if (!best || gap < best.gap) best = { d, gap };
    }
    if (best) {
      used.add(best.d.id);
      result.set(key(p), {
        paycheck: p, depositId: best.d.id, receivedCents: best.d.amountCents,
        differenceCents: best.d.amountCents - p.takeHomeCents,
      });
    }
  }
  // Group fallback: one deposit covering a month's remaining paychecks.
  const byMonth = new Map<string, Paycheck[]>();
  for (const p of sorted) {
    if (result.has(key(p))) continue;
    const k = `${p.sourceId}|${monthOf(p.date)}`;
    byMonth.set(k, [...(byMonth.get(k) ?? []), p]);
  }
  for (const [k, group] of byMonth) {
    if (group.length === 0) continue;
    const total = group.reduce((sum, p) => sum + p.takeHomeCents, 0);
    const [sourceId, month] = k.split("|") as [string, string];
    const d = deposits.find((x) =>
      !used.has(x.id) && x.sourceId === sourceId && monthOf(x.date) === month &&
      Math.abs(x.amountCents - total) <= Math.max(100, Math.round(total * 0.01)));
    if (!d) continue;
    used.add(d.id);
    group.forEach((p, i) => {
      result.set(key(p), {
        paycheck: p, depositId: d.id,
        receivedCents: i === 0 ? d.amountCents : 0,
        differenceCents: i === 0 ? d.amountCents - total : 0,
      });
    });
  }
  return sorted.map((p) => result.get(key(p)) ?? {
    paycheck: p, depositId: null, receivedCents: null, differenceCents: null,
  });
}

/** What was actually received for a source in a month, from deposits. */
export const receivedInMonth = (matches: PaycheckMatch[], month: string): number =>
  matches
    .filter((m) => monthOf(m.paycheck.date) === month && m.receivedCents != null)
    .reduce((sum, m) => sum + (m.receivedCents ?? 0), 0);

// ---------------------------------------------------------------------------
// Placement outcomes (C120): "Give it a place" DOES the move — the
// amount is planned for the goal in that month, or added to that
// month's budget for the category — but it stays a plan until the
// paycheck really arrives. This function is the one place that says
// where each placement stands, so the Income page, the goal totals
// and the tests can never disagree:
//   planned — the payday is still ahead; nothing counted yet;
//   arrived — a deposit matched the paycheck; the received amount is
//             counted, once (the goal totals read it through here);
//   short   — a deposit matched but came in below the planned
//             amount; only what arrived can count, and the person
//             is asked to lower the plan or take it back;
//   missing — the payday has passed and no deposit matched; the
//             money is NOT counted anywhere, and the person is
//             asked what to do. Money that did not arrive is never
//             left sitting in a goal.
// ---------------------------------------------------------------------------

export interface PlacementOutcome {
  sourceId: string;
  sourceName: string;
  date: string; // the extra paycheck's real payday
  month: string; // the month it counts in (its budget month)
  placement: ExtraPlacement;
  paycheck: Paycheck;
  plannedCents: number;
  receivedCents: number | null;
  depositId: string | null;
  status: "planned" | "arrived" | "short" | "missing";
}

export function placementOutcomes(
  sources: IncomeSource[], deposits: Deposit[], today: string,
): PlacementOutcome[] {
  const out: PlacementOutcome[] = [];
  for (const s of sources) {
    const dates = Object.keys(s.placements).sort();
    if (dates.length === 0) continue;
    // Match each placed paycheck against the deposits of its own
    // month, with the month's other paychecks present so a lumped
    // monthly deposit still matches as a group.
    const byMonth = new Map<string, PaycheckMatch[]>();
    for (const date of dates) {
      const month = monthOf(date);
      if (!byMonth.has(month)) {
        byMonth.set(month, matchDeposits(paydaysInMonth(s, month), deposits.filter((d) => d.sourceId === s.id)));
      }
      const match = byMonth.get(month)!.find((m) => m.paycheck.date === date);
      if (!match) continue; // the stored date is not a payday of this source
      const placement = s.placements[date]!;
      const planned = placementAmountCents(match.paycheck, placement);
      let received = match.receivedCents;
      // A lumped monthly deposit lands its whole amount on the first
      // paycheck it covers (matchDeposits' group rule); when the lump
      // covers the group's planned total, every paycheck in the group
      // arrived in full — this one included.
      if (match.depositId && received != null) {
        const group = byMonth.get(month)!.filter((m) => m.depositId === match.depositId);
        if (group.length > 1) {
          const groupReceived = group.reduce((sum, m) => sum + (m.receivedCents ?? 0), 0);
          const groupPlanned = group.reduce((sum, m) => sum + m.paycheck.takeHomeCents, 0);
          if (Math.abs(groupReceived - groupPlanned) <= Math.max(100, Math.round(groupPlanned * 0.01))) {
            received = match.paycheck.takeHomeCents;
          }
        }
      }
      const status: PlacementOutcome["status"] =
        received != null
          ? received >= planned ? "arrived" : "short"
          : date < today ? "missing" : "planned";
      out.push({
        sourceId: s.id, sourceName: s.name, date, month: match.paycheck.budgetMonth,
        placement, paycheck: match.paycheck, plannedCents: planned,
        receivedCents: received, depositId: match.depositId, status,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// Stored sources: the household's income sources live in one settings
// value (JSON), written by the Paycheck setup screen through the
// ordinary saveSetting action — no new sheet tab, no migration. The
// demo household's sources are defined here once and the demo dataset
// carries them in its settings, exactly like a real household's would.
// ---------------------------------------------------------------------------

export function sourcesFromSettings(settings: Record<string, string> | undefined): IncomeSource[] {
  const raw = settings?.paycheck_sources;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as IncomeSource[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s) => s && typeof s.id === "string" && typeof s.name === "string" && s.schedule);
  } catch {
    return [];
  }
}

const usLine = (id: string, name: string, dollars: number, payer: Payer, counts: PayslipCounts): PayslipLine =>
  ({ id, name, amountCents: Math.round(dollars * 100), payer, counts, categoryId: null });

/** The made-up household (C100, figures per C102 point 7 as set by
 *  C120): Alex is paid $1,800 take-home every 2 weeks (last payday
 *  Dec 22, 2026 — extras Mar 31 and Sep 29 in 2026, Mar 30 and Aug 31
 *  in 2027); Sam is paid $1,200 on the 15th and the last day. ON TOP
 *  of the take-home, EACH of Alex's paychecks puts $150 into the
 *  401(k), $50 into Roth and $40 into the HSA — three saving lines,
 *  $240 a paycheck, so the count-as-saving switch is ON for Alex by
 *  C102 (automatic, not chosen). Gross is $2,160: the $1,800
 *  take-home plus the $120 of tax lines plus the $240 of saving. A
 *  normal month is then $6,000 of take-home, $480 of paycheck saving
 *  and $6,480 of budget income; the 2027 plan is $75,600 arriving. */
export const DEMO_INCOME_SOURCES: IncomeSource[] = [
  {
    id: "src_alex", name: "Alex", employer: "Alex's employer", currency: "USD",
    payslipType: "us", grossCents: 216_000,
    lines: [
      usLine("us_fed", "Federal income tax", 70, "you", "tax"),
      usLine("us_state", "State income tax", 30, "you", "tax"),
      usLine("us_ss", "Social Security", 12, "you", "tax"),
      usLine("us_med", "Medicare", 8, "you", "tax"),
      usLine("us_401k", "401(k)", 150, "you", "saving"),
      usLine("us_roth", "Roth", 50, "you", "saving"),
      usLine("us_hsa", "HSA", 40, "you", "saving"),
      usLine("us_health", "Health insurance", 0, "you", "cost"),
    ],
    schedule: { kind: "biweekly", lastPayday: "2026-12-22" },
    extraMode: "separate", countSaving: null, changes: [], placements: {},
  },
  {
    id: "src_sam", name: "Sam", employer: "Sam's employer", currency: "USD",
    payslipType: "us", grossCents: 135_000,
    lines: [
      usLine("us_fed", "Federal income tax", 90, "you", "tax"),
      usLine("us_state", "State income tax", 40, "you", "tax"),
      usLine("us_ss", "Social Security", 12, "you", "tax"),
      usLine("us_med", "Medicare", 8, "you", "tax"),
    ],
    schedule: { kind: "semimonthly", day1: 15, day2: "last", weekendToFriday: true },
    extraMode: "separate", countSaving: null, changes: [], placements: {},
  },
];

/** The India demo household's paycheck (C108): Ravi, paid once a
 *  month on the last day. Gross ₹1,50,000; the lines he pays are TDS
 *  ₹14,000, EPF ₹7,200, professional tax ₹200 and health insurance
 *  ₹1,100, so take-home is ₹1,27,500. His own EPF and the employer's
 *  PF (₹7,200) are both saving lines — ₹14,400 of saving from the
 *  paycheck — so the income counted in the budget is ₹1,41,900
 *  (take-home plus the saving counted on both sides, C98/C102). */
const inrLine = (id: string, name: string, rupees: number, payer: Payer, counts: PayslipCounts): PayslipLine =>
  ({ id, name, amountCents: Math.round(rupees * 100), payer, counts, categoryId: null });

export const INDIA_DEMO_SOURCE: IncomeSource = {
  id: "src_ravi", name: "Ravi", employer: "Ravi's employer", currency: "INR",
  payslipType: "india", grossCents: 15_000_000,
  lines: [
    inrLine("in_tds", "Income tax (TDS)", 14_000, "you", "tax"),
    inrLine("in_epf", "Provident Fund (EPF)", 7_200, "you", "saving"),
    inrLine("in_pt", "Professional tax", 200, "you", "tax"),
    inrLine("in_health", "Health insurance", 1_100, "you", "cost"),
    inrLine("in_emp_epf", "Provident Fund (employer)", 7_200, "employer", "saving"),
  ],
  schedule: { kind: "monthly", day: "last", weekendToFriday: true },
  extraMode: "separate", countSaving: null, changes: [], placements: {},
};

/** A plain-English sentence for a source's schedule. */
export function scheduleSentence(s: IncomeSource): string {
  const sch = s.schedule;
  switch (sch.kind) {
    case "weekly": return "Every week";
    case "biweekly": return "Every 2 weeks";
    case "semimonthly": return `Twice a month — the ${sch.day1}${sch.day1 === 1 ? "st" : sch.day1 === 2 ? "nd" : sch.day1 === 3 ? "rd" : "th"} and ${sch.day2 === "last" ? "the last day" : `the ${sch.day2}`}`;
    case "monthly": return sch.day === "last" ? "Once a month — the last day" : `Once a month — the ${sch.day}`;
    case "varies": return "It varies";
  }
}

export const EXTRA_MODE_TEXT: Record<ExtraMode, { name: string; hint: string }> = {
  separate: { name: "Keep them separate", hint: "The budget uses the normal paychecks. The extra one waits until you give it a place." },
  add: { name: "Add to that month", hint: "That month's budget is higher." },
  spread: { name: "Spread over the year", hint: "The year's total divided by 12. Some months the money arrives later than the budget counts it." },
};
