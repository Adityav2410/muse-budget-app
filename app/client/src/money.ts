// All amounts are whole cents. Convert once, when data arrives from the server.
// Ledger sign: positive = money out, negative = money in.
import { formatCcy } from "./currency";
export type Kind = "bill" | "everyday" | "irregular" | "annual" | "saving" | "income" | "transfer";

export interface Category {
  id: string; name: string; kind: Kind;
  planned: number;   // this month's amount, after edits and moves
  carried: number;   // rollover from earlier months; 0 when rollover is off
  contributed?: number; // savings only: money added to the goal this month
  /** Annual categories (phase 3): the yearly amount is the truth, in cents;
   *  planned/carried above are derived from it by annual.ts. annualType set
   *  ("once" | "through") is what makes a category Annual. */
  annualType?: "once" | "through" | "";
  yearlyCents?: number;
  dueMonth?: number | null; // 1–12, paid-once only
  /** C104: the currency this category's amounts are typed in, when it
   *  is not the main currency. planned/carried above are already
   *  converted into the main currency for the totals; the typed amount
   *  itself stays stored in this currency and is never overwritten.
   *  unpriced: no exchange rate exists, so the amounts are left OUT of
   *  the totals (planned reads 0 here) and the screens say so. */
  currency?: string;
  unpriced?: boolean;
  /** C75: how the amount was entered — "year" (the year is the truth)
   *  or "month" (the months are the truth, the year is their sum). */
  entryBasis?: "year" | "month";
  /** C75: a paid-once category's own monthly set-aside; null = automatic. */
  setAsideCents?: number | null;
}

export const isAnnual = (c: { annualType?: string }): boolean =>
  c.annualType === "once" || c.annualType === "through";
export interface Txn {
  id: string; date: string; amount: number;
  /** C103: the currency of the account this purchase sits on. `amount`
   *  in the calc layer is already converted to the main currency (the
   *  stored row keeps its own currency and is never overwritten);
   *  unpriced is set when no exchange rate exists — the purchase is
   *  then left out of every total and the screens say so. */
  currency?: string;
  unpriced?: boolean;
  categoryId: string | null;      // null = not categorized yet
  hidden: boolean;                // hidden by the user, or its account is hidden
  splitParent: boolean;           // the original of a split; its parts count instead
  paidFromGoalId: string | null;
}
export type Status = "ok" | "fast" | "over";
export interface CategoryLine extends Category {
  spent: number; available: number; left: number; status: Status;
}

export const toCents = (dollars: number) => Math.round(dollars * 100);

/** "Hide amounts" (Menu → More): every formatter in the app answers dots
 *  while it is on. The Shell flips this module flag and re-renders. */
let amountsHidden = false;
export const setAmountsHidden = (v: boolean) => { amountsHidden = v; };
export const getAmountsHidden = () => amountsHidden;

/** The household's main currency (C104): every total, budget figure
 *  and report is in it, and formatMoney writes amounts in it. The data
 *  layer sets it from the settings whenever data loads; changing it
 *  changes only what is shown — stored amounts never move. */
let mainCurrency = "USD";
export const setMainCurrency = (code: string) => {
  const c = (code || "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(c)) mainCurrency = c;
};
export const getMainCurrency = () => mainCurrency;

/** THE shared format function for amounts in the main currency. No
 *  screen writes a currency sign or code itself — this (and
 *  formatMoneyCcy for an amount's own currency) is the only way an
 *  amount is written. */
export function formatMoney(cents: number, opts: { cents?: boolean; plus?: boolean } = {}): string {
  if (amountsHidden) return "••••";
  const abs = formatCcy(Math.abs(cents), mainCurrency, opts);
  if (cents < 0) return `−${abs}`;
  return opts.plus && cents > 0 ? `+${abs}` : abs;
}

/** The shared format function for an amount in its OWN currency: INR
 *  uses Indian digit grouping (₹3,76,000), the yen shows no decimals,
 *  and a currency sharing a sign with another is disambiguated by Intl
 *  (CA$). Amounts stay in their own currency — conversion happens only
 *  in totals, never here. */
export function formatMoneyCcy(cents: number, currency: string, opts: { cents?: boolean } = {}): string {
  if (amountsHidden) return "••••";
  return formatCcy(cents, currency || mainCurrency, opts);
}

/** The only place that decides whether a transaction counts in the budget. */
export function countsInBudget(t: Txn, kind: Kind | null): boolean {
  if (t.hidden || t.splitParent || t.paidFromGoalId) return false;
  // No exchange rate: never guessed, never in a total (C104).
  if (t.unpriced) return false;
  return kind !== "transfer" && kind !== "income";
}

function statusOf(kind: Kind, spent: number, available: number, day: number, daysInMonth: number): Status {
  if (kind === "saving") return "ok"; // saving extra is never a problem
  if (spent > available) return "over";
  // Only everyday spending is judged by pace, and only once a week has passed.
  if (kind === "everyday" && day >= 7 && (spent / day) * daysInMonth > available * 1.05) return "fast";
  return "ok";
}

/** Overspend counts only when it is a real dollar: a left of −$0.29 rounds
 *  to $0 and is NOT "over" — no "over" wording, no red, anywhere. */
export const isOver = (left: number): boolean => left <= -50;

export interface MonthSummary {
  lines: CategoryLine[];
  leftToSpend: number; perDay: number; daysLeft: number;
  /** Everyday only: the everyday lines' left, minus uncategorized everyday
   *  spend. Bill/irregular overspend never nets into this figure. */
  everydayLeft: number; everydayPerDay: number;
  /** Bill/irregular lines that are over by a real dollar, biggest first —
   *  named separately, never folded into the everyday sentence. */
  overLines: { id: string; name: string; over: number }[];
  /** C86: lines that had spending but no planned amount (nothing planned
   *  and nothing carried in). Their spending is already inside every
   *  total above — this list only names them, so the Budget screen can
   *  show them with a "Set a budget" action. Saving lines are left out:
   *  their figure is money contributed to a goal, not spending. */
  unbudgeted: { id: string; name: string; spent: number }[];
  uncategorized: number;
  leftToAssign: number;
}

export function summarizeMonth(
  categories: Category[], txns: Txn[], plannedIncome: number, month: string, today: string,
): MonthSummary {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const day = today.slice(0, 7) === month ? Number(today.slice(8, 10)) : today > month ? daysInMonth : 0;
  const daysLeft = day === 0 ? daysInMonth : daysInMonth - day + 1; // today included

  const byId = new Map(categories.map((c) => [c.id, c]));
  const spentById = new Map<string, number>();
  let uncategorized = 0;
  for (const t of txns) {
    if (t.date.slice(0, 7) !== month) continue;
    const cat = t.categoryId ? byId.get(t.categoryId) ?? null : null;
    if (!countsInBudget(t, cat?.kind ?? null)) continue;
    // Adding the signed amount makes refunds reduce spending.
    if (cat) spentById.set(cat.id, (spentById.get(cat.id) ?? 0) + t.amount);
    else if (t.amount > 0) uncategorized += t.amount;
  }

  const lines = categories
    .filter((c) => c.kind !== "income" && c.kind !== "transfer")
    .map((c): CategoryLine => {
      const spent = c.kind === "saving" ? c.contributed ?? 0 : spentById.get(c.id) ?? 0;
      const available = c.planned + c.carried;
      return { ...c, spent, available, left: available - spent, status: statusOf(c.kind, spent, available, day, daysInMonth) };
    });

  const everyday = lines.filter((l) => l.kind === "everyday");
  const otherOverspend = lines
    .filter((l) => l.kind === "bill" || l.kind === "irregular" || l.kind === "annual")
    .reduce((s, l) => s + Math.max(0, -l.left), 0);
  const leftToSpend = everyday.reduce((s, l) => s + l.left, 0) - uncategorized - otherOverspend;
  const everydayLeft = everyday.reduce((s, l) => s + l.left, 0) - uncategorized;
  const overLines = lines
    .filter((l) => (l.kind === "bill" || l.kind === "irregular" || l.kind === "annual") && isOver(l.left))
    .map((l) => ({ id: l.id, name: l.name, over: -l.left }))
    .sort((a, b) => b.over - a.over);
  const unbudgeted = lines
    .filter((l) => l.kind !== "saving" && l.available <= 0 && l.spent > 0)
    .map((l) => ({ id: l.id, name: l.name, spent: l.spent }))
    .sort((a, b) => b.spent - a.spent);
  return {
    lines, leftToSpend, daysLeft, uncategorized, everydayLeft, overLines, unbudgeted,
    perDay: daysLeft > 0 ? Math.max(0, Math.floor(leftToSpend / daysLeft)) : 0,
    everydayPerDay: daysLeft > 0 ? Math.max(0, Math.floor(everydayLeft / daysLeft)) : 0,
    leftToAssign: plannedIncome - lines.reduce((s, l) => s + l.planned, 0),
  };
}

// ---- Goals -------------------------------------------------------------
export type EntryKind = "opening" | "contribution" | "withdrawal" | "spend" | "move" | "adjustment" | "transfer";
export interface GoalEntry {
  id: string; goalId: string; accountId: string; date: string;
  amount: number;                 // positive adds to the goal, negative takes away
  kind: EntryKind; sourceTxnId: string | null;
  state?: "set_aside" | "moved";  // set aside in the app, or actually moved at the bank
  matchTxnId?: string | null;     // the transfer that flipped set_aside → moved
  /** C121.2: no exchange rate exists for this entry's month, so its
   *  amount (in goalEntriesMain) is 0 — LEFT OUT of the totals, never
   *  counted at its native amount and never silently treated as
   *  worth nothing. The screens count these and say so, with a way
   *  to add the rate. The stored entry is untouched. */
  unpriced?: boolean;
}
export interface GoalAccount { goalId: string; accountId: string; mode: "whole" | "part"; fixedAmount?: number | null }
export interface Goal { id: string; target: number; targetDate: string | null; spendingReducesProgress: boolean }

export function goalSaved(goalId: string, entries: GoalEntry[], links: GoalAccount[], balances: Map<string, number>): number {
  const whole = links.filter((l) => l.goalId === goalId && l.mode === "whole").map((l) => l.accountId);
  // A whole-account goal is the balance itself. Money set aside for it adds
  // on top until the transfer arrives; then the balance includes it and
  // the entry drops out (its state flips to moved).
  const wholeSetAside = entries
    .filter((e) => e.goalId === goalId && whole.includes(e.accountId) && e.state === "set_aside")
    .reduce((s, e) => s + e.amount, 0);
  const fromWhole = whole.reduce((s, id) => s + Math.max(0, balances.get(id) ?? 0), 0) + wholeSetAside;
  const perAccount = new Map<string, number>();
  for (const e of entries) {
    if (e.goalId !== goalId || whole.includes(e.accountId)) continue;
    perAccount.set(e.accountId, (perAccount.get(e.accountId) ?? 0) + e.amount);
  }
  // A "part" link's saved amount is the sum of its entries, in full. The
  // link's fixedAmount is only an allocation note — it never caps the
  // saved figure (a goal whose entries total $84,443.13 reads $84,443.13).
  let fromParts = 0;
  for (const sum of perAccount.values()) fromParts += sum;
  return fromWhole + fromParts;
}

/** One-time goals keep credit for money already spent on the thing you saved for. */
export function goalProgress(goal: Goal, saved: number, entries: GoalEntry[]): number {
  if (goal.spendingReducesProgress) return saved;
  return saved + entries.filter((e) => e.goalId === goal.id && e.kind === "spend").reduce((s, e) => s - e.amount, 0);
}

/** Below zero means goals expect more money than the account holds. */
export function accountFree(accountId: string, balance: number, entries: GoalEntry[], links: GoalAccount[]): number {
  if (links.some((l) => l.accountId === accountId && l.mode === "whole")) return 0;
  return balance - entries.filter((e) => e.accountId === accountId).reduce((s, e) => s + e.amount, 0);
}

export function goalPlan(goal: Goal, progress: number, monthlyPlan: number, today: string) {
  const remaining = Math.max(0, goal.target - progress);
  if (remaining === 0) return { status: "done" as const, needed: 0, short: 0 };
  if (!goal.targetDate) return { status: null, needed: 0, short: 0 };
  const [ty = 0, tm = 1] = goal.targetDate.split("-").map(Number);
  const [y = 0, m = 1] = today.split("-").map(Number);
  const months = Math.max(1, (ty - y) * 12 + (tm - m));
  const needed = Math.ceil(remaining / months);
  const short = Math.max(0, needed - monthlyPlan);
  return { status: short === 0 ? ("on-track" as const) : ("behind" as const), needed, short };
}

// ---- The rest of Part 4's numbers, one function each ----------------------

/** Kept this month: money in − money out. Saving is not money out. */
export const keptThisMonth = (cameIn: number, wentOut: number): number => cameIn - wentOut;

/** Left over this year: money in − money out − money saved. */
export const leftOverYear = (cameIn: number, wentOut: number, saved: number): number => cameIn - wentOut - saved;

/** Usual month: the average of the past full months given (up to 12). The
 *  caller says how many months went in, so the screen can say "of 7 months"
 *  when there are fewer than 12. */
export function usualMonth(monthlySpent: number[]): { average: number; months: number } {
  const months = Math.min(12, monthlySpent.length);
  if (months === 0) return { average: 0, months: 0 };
  const slice = monthlySpent.slice(-12);
  return { average: Math.round(slice.reduce((s, v) => s + v, 0) / months), months };
}

/** Less than usual: spent so far, against the average spent by the same
 *  day in past months. Positive means less than usual. */
export const lessThanUsual = (spentSoFar: number, averageBySameDay: number): number => averageBySameDay - spentSoFar;

/** Non-monthly put by, per category: carried in + this month's amount −
 *  what was spent. */
export const nonMonthlyPutBy = (carriedIn: number, thisMonth: number, spent: number): number =>
  carriedIn + thisMonth - spent;

/** Close the month (C68): which lines' leftovers are TRULY free to move.
 *  Money is not free when it is still spoken for:
 *  - a bill whose bill is still due this month (its category is in
 *    billDueCategoryIds) — the money is needed when the bill lands;
 *  - a bill category holding a yearly item's set-aside (its category is
 *    in yearlyItemCategoryIds) — that share is spoken for too;
 *  - non-monthly and Annual lines — they build up for later by design;
 *  - saving lines — the money is already in a goal;
 *  - anything that rolled in from earlier months (carried ≠ 0) — it
 *    carries on by itself.
 *  What remains is everyday money left over, and bill money left after
 *  the bill was paid in full. Everything else stays where it is. */
export function freeToMoveLines(
  lines: CategoryLine[],
  opts: { billDueCategoryIds: ReadonlySet<string>; yearlyItemCategoryIds: ReadonlySet<string> },
): CategoryLine[] {
  return lines.filter((l) => {
    if (l.left <= 0 || l.carried) return false;
    if (l.kind === "everyday") return true;
    if (l.kind === "bill") {
      return !opts.billDueCategoryIds.has(l.id) && !opts.yearlyItemCategoryIds.has(l.id);
    }
    return false;
  });
}
