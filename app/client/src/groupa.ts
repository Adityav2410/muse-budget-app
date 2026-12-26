// Group A calculations (C81, C83–C85): transfers counted toward goals,
// repeating-charge detection, the Review accept-all rule, and the
// Transactions filter. Pure functions over the shared dataset — every
// screen and every test reads the same numbers from here.
import { toCents } from "./money";
import { annualSuggestionExclusions, isUncategorized, type AppData, type ServerTxn } from "./adapter";

type Data = AppData;

// ---------------------------------------------------------------------------
// C83. Transfers counted toward goals. An entry counts a transfer when
// it was made from that transfer (txnId) or matched to it when the
// transfer arrived (matchTxnId). The one rule: a transfer never counts
// twice — not toward the same goal again, and never for more than its
// own amount across all goals.
// ---------------------------------------------------------------------------

export type GoalEntryRow = Data["goalEntries"][number];

export const entryCountsTransfer = (e: GoalEntryRow, txnId: string): boolean =>
  e.txnId === txnId || e.matchTxnId === txnId;

export function entriesCountingTransfer(data: Data, txnId: string): GoalEntryRow[] {
  return data.goalEntries.filter((e) => entryCountsTransfer(e, txnId));
}

/** Cents of one transfer already counted toward goals (one goal, or all). */
export function transferCountedCents(data: Data, txnId: string, goalId?: string): number {
  return entriesCountingTransfer(data, txnId)
    .filter((e) => !goalId || e.goalId === goalId)
    .reduce((s, e) => s + toCents(e.amount), 0);
}

export function canCountTransfer(
  data: Data, txn: ServerTxn, goalId: string, cents: number,
): { ok: true } | { ok: false; reason: string } {
  if (cents <= 0) return { ok: false, reason: "Enter an amount over zero." };
  if (transferCountedCents(data, txn.txnId, goalId) > 0) {
    return { ok: false, reason: "This transfer already counts toward that goal — it is never counted twice." };
  }
  const counted = transferCountedCents(data, txn.txnId);
  if (counted + cents > Math.abs(toCents(txn.amount))) {
    return {
      ok: false,
      reason: counted > 0
        ? "The rest of this transfer already counts toward goals — only the part that is left can count here."
        : "That is more than the transfer itself.",
    };
  }
  return { ok: true };
}


// ---------------------------------------------------------------------------
// C84. New repeating charges: a shop whose charges come at a steady
// amount on a steady rhythm, that is not already a bill, an item or an
// Annual category, is a CANDIDATE. Nothing here makes it a bill — the
// Bills page asks, and only a yes does.
// ---------------------------------------------------------------------------

export type Cadence = "monthly" | "yearly" | "weekly" | "biweekly" | "quarterly" | "semiannual" | "other";

export interface RepeatingCandidate {
  merchant: string;
  cadence: Cadence;
  cadenceLabel: string;
  typicalCents: number;
  lastDate: string;
  nextDate: string;
  categoryId: string;
  txnIds: string[];
  /** C135: every charge landed on its month's last day — the rhythm
   *  is monthly, on the last day, not on the 28th/30th it happened
   *  to fall on. */
  monthEnd: boolean;
}

export function cadenceOfGap(gapDays: number): Cadence {
  if (gapDays >= 25 && gapDays <= 35) return "monthly";
  if (gapDays >= 330 && gapDays <= 400) return "yearly";
  if (gapDays >= 6 && gapDays <= 8) return "weekly";
  if (gapDays >= 12 && gapDays <= 16) return "biweekly";
  // C135: the finder also looks for 3-month and 6-month rhythms.
  if (gapDays >= 80 && gapDays <= 100) return "quarterly";
  if (gapDays >= 165 && gapDays <= 200) return "semiannual";
  return "other";
}

export function cadenceLabel(cadence: Cadence, gapDays: number): string {
  switch (cadence) {
    case "monthly": return "every month";
    case "yearly": return "every year";
    case "weekly": return "every week";
    case "biweekly": return "every 2 weeks";
    case "quarterly": return "every 3 months";
    case "semiannual": return "every 6 months";
    default: return gapDays > 0 ? `about every ${Math.round(gapDays)} days` : "now and then";
  }
}

/** C135: is this date the last day of its month? */
export const isMonthEnd = (date: string): boolean => {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return d === new Date(y, m, 0).getDate();
};

const dayMs = 86_400_000;
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)] ?? 0;
};
const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
};

/** Charges that have started to repeat, from the transactions alone.
 *  A merchant already tracked as a bill (any status — asked, answered
 *  or active), already an item or a bill/Annual category's charge, or
 *  already dismissed, is never a candidate: the question is asked once. */
export function detectRepeatingCharges(data: Data, dismissed: ReadonlySet<string> = new Set()): RepeatingCandidate[] {
  const excl = annualSuggestionExclusions(data);
  const tracked = new Set(
    data.recurring.filter((r) => !r.isIncome).map((r) => r.merchant.toLowerCase()),
  );
  const byMerchant = new Map<string, ServerTxn[]>();
  for (const t of data.transactions) {
    if (t.deletedAt || t.amount <= 0 || t.isTransfer || !t.merchant) continue;
    if (t.splitParentId) continue; // a split part is not a charge of its own
    const key = t.merchant.toLowerCase();
    if (tracked.has(key) || dismissed.has(key) || excl.names.has(key)) continue;
    if (t.categoryId && excl.categoryIds.has(t.categoryId)) continue;
    const arr = byMerchant.get(key) ?? [];
    arr.push(t);
    byMerchant.set(key, arr);
  }
  const out: RepeatingCandidate[] = [];
  for (const charges of byMerchant.values()) {
    const sorted = [...charges].sort((a, b) => a.date.localeCompare(b.date));
    const first = sorted[0];
    if (!first) continue;
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      gaps.push((Date.parse(sorted[i]!.date) - Date.parse(sorted[i - 1]!.date)) / dayMs);
    }
    if (gaps.length === 0) continue;
    const gap = median(gaps);
    const cadence = cadenceOfGap(gap);
    // A year-apart pair is enough for a yearly charge; anything faster
    // needs three charges before it reads as a rhythm, not a coincidence.
    if (cadence === "yearly" ? sorted.length < 2 : sorted.length < 3) continue;
    // Every gap must be near the rhythm — a shop charged monthly AND
    // once mid-month is not a bill-shaped charge.
    if (gaps.some((g) => Math.abs(g - gap) > Math.max(4, gap * 0.35))) continue;
    const amounts = sorted.map((t) => toCents(t.amount));
    const typical = median(amounts);
    if (typical <= 0) continue;
    if (amounts.some((a) => Math.abs(a - typical) > Math.max(100, typical * 0.2))) continue;
    const counts = new Map<string, number>();
    for (const t of sorted) if (t.categoryId) counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
    const categoryId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    const lastDate = sorted[sorted.length - 1]!.date;
    // C135: a monthly charge that always lands on the month's last
    // day is a month-end charge — its next date is the next month
    // end, not last date + the median gap.
    const monthEnd = cadence === "monthly" && sorted.every((t) => isMonthEnd(t.date));
    const nextDate = monthEnd
      ? (() => {
          const [y = 1970, m = 1] = lastDate.split("-").map(Number);
          const nm = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
          return `${nm}-${String(new Date(Number(nm.slice(0, 4)), Number(nm.slice(5, 7)), 0).getDate()).padStart(2, "0")}`;
        })()
      : addDays(lastDate, gap);
    out.push({
      merchant: first.merchant,
      cadence,
      cadenceLabel: monthEnd ? "every month, on the last day" : cadenceLabel(cadence, gap),
      typicalCents: typical,
      lastDate,
      nextDate,
      categoryId,
      txnIds: sorted.map((t) => t.txnId),
      monthEnd,
    });
  }
  return out.sort((a, b) => b.lastDate.localeCompare(a.lastDate));
}

/** The dismissed-ask list, kept as one setting: merchants the person
 *  said "not a bill" (or settled by changing the category) for a
 *  charge the app found on its own. */
export const BILL_ASK_DISMISSED_KEY = "bill_ask_dismissed";
export function dismissedBillAsks(settings: Record<string, string>): Set<string> {
  try {
    const raw = JSON.parse(settings[BILL_ASK_DISMISSED_KEY] ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase()) : []);
  } catch {
    return new Set();
  }
}

// ---------------------------------------------------------------------------
// C85. Review: accepting every guess at once takes only the sure ones,
// and only after a confirm step — the request is not even built until
// the person has confirmed.
// ---------------------------------------------------------------------------

export interface GuessLike { confidence: string; suggestedCategoryId: string | null }

export function sureGuesses<T extends GuessLike>(views: readonly T[]): T[] {
  return views.filter((v) => v.confidence.toLowerCase() === "high" && v.suggestedCategoryId);
}

/** The accept-all request, or null while it has not been confirmed.
 *  The confirm step is part of the rule, not a habit: with
 *  `confirmed` false this returns nothing to send. */
export function acceptAllRequest<T extends GuessLike>(views: readonly T[], confirmed: boolean): T[] | null {
  if (!confirmed) return null;
  const sure = sureGuesses(views);
  return sure.length > 0 ? sure : null;
}

// ---------------------------------------------------------------------------
// C81. The Transactions filter — one function for the list AND the
// export, so what is exported is always what is on screen. "All
// months" and a date range are modes of the month control, beside the
// single month; searching always looks through every month.
// ---------------------------------------------------------------------------

export type TxnRangeMode = "month" | "all" | "range";
export type TxnFilter = "all" | "uncategorized" | "large" | "income";

export interface TxnFilterState {
  mode: TxnRangeMode;
  from: string;
  to: string;
  q: string;
  filter: TxnFilter;
  accountId: string;
  categoryId: string;
}

export const defaultTxnFilters: TxnFilterState = {
  mode: "month", from: "", to: "", q: "", filter: "all", accountId: "", categoryId: "",
};

export function filterTransactions(
  data: Data,
  state: TxnFilterState,
  month: string,
  largeThresholdDollars: number,
  labelOf: (t: ServerTxn) => string,
): ServerTxn[] {
  const needle = state.q.trim().toLowerCase();
  const searching = needle !== "";
  return data.transactions
    .filter((t) => !t.deletedAt)
    .filter((t) => {
      if (searching || state.mode === "all") return true;
      if (state.mode === "range") {
        if (state.from && t.date < state.from) return false;
        if (state.to && t.date > state.to) return false;
        return true;
      }
      return t.date.slice(0, 7) === month;
    })
    .filter((t) => {
      if (state.filter === "uncategorized") return isUncategorized(t) || t.needsReview;
      if (state.filter === "large") return Math.abs(t.amount) >= largeThresholdDollars;
      if (state.filter === "income") return t.amount < 0;
      return true;
    })
    .filter((t) => !state.accountId || t.accountId === state.accountId)
    .filter((t) => !state.categoryId || t.categoryId === state.categoryId)
    .filter((t) => !needle
      || labelOf(t).toLowerCase().includes(needle)
      || t.category.toLowerCase().includes(needle)
      || t.note.toLowerCase().includes(needle)
      || t.tags.toLowerCase().includes(needle))
    .sort((a, b) => b.date.localeCompare(a.date));
}
