import { isAnnual, toCents, type Category, type Goal, type GoalAccount, type GoalEntry, type Kind, type Txn } from "./money";
import {
  monthIncome, paydaysBetween, placementAmountCents, placementOutcomes, sourcesFromSettings,
  type Deposit, type IncomeSource,
} from "./paychecks";

export { sourcesFromSettings, type IncomeSource };
/** The household's income sources (C95–C105), from the settings value
 *  the Paycheck setup screen writes. Empty when none are set up — the
 *  older income-lines path below then stands. */
export function incomeSources(data: AppData): IncomeSource[] {
  return sourcesFromSettings(data.settings as Record<string, string> | undefined);
}
import { asCurrencyCode } from "./currency";
import { annualSchedule, annualYearPlan, dueBillYearPlan, type AnnualInfo, type AnnualYearPlan } from "./annual";
import { autoChargeDateIn, autoChargeNextDate, itemPayment, itemRhythm, linkedRecurring, type ItemTxn } from "./items";
import { nextOnOrAfter, rhythmOfRow, type Rhythm } from "./rhythm";
import { itemCarriedOffsetCents, toItem } from "./items";
import type { ApiResponse } from "./api";
import type { api } from "./api";

export type AppData = ApiResponse<typeof api, "getData">;
export type ServerTxn = AppData["transactions"][number];
export type ServerCategory = AppData["categories"][number];
export type ServerAccount = AppData["accounts"][number];
export type ServerGoal = AppData["goals"][number];

const UNCATEGORIZED = new Set(["", "Uncategorized", "Uncategorized: Excluded from budget"]);

/** By name: the bank sync gives these rows a category_id too. */
export const isUncategorized = (t: ServerTxn) => UNCATEGORIZED.has(t.category);

/** Accounts whose purchases count nowhere: the merged "Show in budget"
 *  switch, applied inside the shared calculation (M13). */
export function hiddenAccountIds(data: AppData): Set<string> {
  return new Set(data.accounts.filter((a) => !a.showInBudget).map((a) => a.accountId));
}

export function splitParentIds(data: AppData): Set<string> {
  const parents = new Set<string>();
  for (const t of data.transactions) {
    if (t.splitParentId && !t.deletedAt) parents.add(t.splitParentId);
  }
  return parents;
}

/** Turns a server row into the shape money.ts expects. The amount is
 *  converted into the main currency at the rate for the purchase's own
 *  month (C103/C104) — the stored row keeps its own currency and is
 *  never overwritten; conversion lives only here, in the calc layer.
 *  With no rate, the amount stays in its own currency on the row and
 *  `unpriced` keeps it out of the totals. */
export function toTxn(t: ServerTxn, hiddenAccounts: Set<string>, splitParents: Set<string>, data?: AppData): Txn {
  const uncategorized = isUncategorized(t);
  const splitParent = splitParents.has(t.txnId);
  const account = data?.accounts.find((a) => a.accountId === t.accountId);
  const currency = storedCurrencyOf(account?.currency);
  let amount = toCents(t.amount);
  let unpriced = false;
  if (data && currency !== mainCurrencyOf(data)) {
    const converted = convertCents(data, amount, currency, t.date.slice(0, 7));
    if (converted == null) unpriced = true;
    else amount = converted;
  }
  return {
    id: t.txnId,
    date: t.date,
    amount,
    currency,
    unpriced,
    categoryId: uncategorized ? null : t.categoryId || null,
    // Uncategorized rows are stored as excluded. They must still show up,
    // so the flag is ignored for them.
    hidden: hiddenAccounts.has(t.accountId) || (t.excludeFromReports && !uncategorized && !splitParent) || t.deletedAt !== "",
    splitParent,
    paidFromGoalId: t.paidFromGoalId || null,
  };
}

export function allTxns(data: AppData): Txn[] {
  const hidden = hiddenAccountIds(data);
  const parents = splitParentIds(data);
  return data.transactions.map((t) => toTxn(t, hidden, parents, data));
}

/** Net budget moves into a category for a month, in cents (B5). */
export function netMovesCents(data: AppData, categoryId: string, month: string): number {
  let net = 0;
  for (const m of data.moves) {
    if (m.effectiveMonth !== month || m.status !== "applied") continue;
    if (m.toCategory === categoryId) net += toCents(m.amount);
    if (m.fromCategory === categoryId) net -= toCents(m.amount);
  }
  return net;
}

/** A category's amount for a month before moves: this-month edit, or the
 *  monthly amount (B5). Falls back to the category's own monthly amount
 *  when it has no plan line. */
export function plannedCents(data: AppData, categoryId: string, month: string): number {
  return basePlannedCents(data, categoryId, month) + netMovesCents(data, categoryId, month);
}

/** The same, before moves. This is what the edit sheet shows and saves:
 *  saving the total would add the moves a second time. For an Annual
 *  category the amount is always derived from the yearly amount (annual.ts)
 *  — a plan line never overrides it. */
export function basePlannedCents(data: AppData, categoryId: string, month: string): number {
  const cat = data.categories.find((c) => c.categoryId === categoryId);
  const info = cat ? annualInfoOf(cat) : null;
  if (info) {
    const txns = allTxns(data);
    return annualPlanFor(data, cat!, month.slice(0, 4), txns).allocations[Number(month.slice(5, 7)) - 1] ?? 0;
  }
  const line = data.planLines.find((p) => p.categoryId === categoryId && p.month === month);
  if (line) return toCents(line.override ?? line.monthly);
  const base = cat?.budgetType === "non_monthly" && cat.annualAmount != null
    ? cat.annualAmount / 12
    : cat?.baseMonthlyAmount ?? 0;
  return toCents(base);
}

/** The Annual fields of a server category, or null when it is not Annual.
 *  annual_type set is the whole test — Annual is an attribute, not a kind.
 *  C75: entryBasis says how the amount was entered ("year" unless the
 *  person chose "month"); setAsideCents is a paid-once category's own
 *  monthly set-aside, null while it is automatic. NOTE: for a
 *  month-entered category yearlyCents here is only the stored snapshot —
 *  the effective figures (months summed) come from annualInfoFor /
 *  annualFigures, which every screen uses. */
export function annualInfoOf(cat: ServerCategory): AnnualInfo | null {
  if (cat.annualType !== "once" && cat.annualType !== "through") return null;
  return {
    yearlyCents: toCents(cat.yearlyAmount ?? 0),
    annualType: cat.annualType,
    dueMonth: cat.annualType === "once" ? (cat.dueMonth ?? null) : null,
    entryBasis: cat.entryBasis === "month" ? "month" : "year",
    setAsideCents: cat.setAsideMonthly != null ? toCents(cat.setAsideMonthly) : null,
  };
}

/** The 12 monthly amounts of a month-entered category in a year, in
 *  cents: each month's plan line (this-month edit over the monthly
 *  amount). A month with no plan line yet reads as a twelfth of the
 *  stored yearly amount, so switching the entry basis never changes
 *  any month's money — the months become the truth exactly as they
 *  already stand. */
export function annualMonthlyAmounts(data: AppData, cat: ServerCategory, year: string): number[] {
  const info = annualInfoOf(cat);
  // The fallback for a month with no plan line is that month's share of
  // the yearly schedule — the schedule distributes the remainder cents,
  // so the 12 fallbacks sum EXACTLY to the stored yearly amount and
  // switching the basis never changes the money (a floored twelfth
  // would quietly turn a $1,000 year into $999.96).
  const fallback = info ? annualSchedule(info.yearlyCents) : null;
  const ccy = storedCurrencyOf(cat.currency);
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    const line = data.planLines.find((p) => p.categoryId === cat.categoryId && p.month === month);
    const native = line ? toCents(line.override ?? line.monthly) : (fallback ? (fallback[i] ?? 0) : toCents(cat.baseMonthlyAmount ?? 0));
    // A category typed in another currency (C104): the plan lines keep
    // the typed amounts; each month converts at its own month's rate.
    // A month with no rate contributes nothing — never its native
    // amount dressed as the main currency — and the category's line is
    // flagged unpriced in monthCategories so the screens can say so.
    if (ccy === mainCurrencyOf(data)) return native;
    return convertCents(data, native, ccy, month) ?? 0;
  });
}

/** The EFFECTIVE Annual info for a category in a year (C75): entered by
 *  year, the stored yearly amount is the truth; entered by month, the
 *  months are the truth and yearlyCents is their sum. Every screen and
 *  the forecast read annual figures through this (via annualFigures /
 *  annualPlanFor), never from the stored fields directly. */
export function annualInfoFor(data: AppData, cat: ServerCategory, year: string): AnnualInfo | null {
  const info = annualInfoOf(cat);
  if (!info) return null;
  if (info.entryBasis === "month") {
    const months = annualMonthlyAmounts(data, cat, year);
    return { ...info, yearlyCents: months.reduce((s, v) => s + v, 0) };
  }
  // Year-entered, in another currency (C104): the stored yearly amount
  // stays the truth in its own currency; the figures here are converted
  // at the year's first month rate so every total is in the main
  // currency. (Month-entered amounts convert per month, above.)
  const ccy = storedCurrencyOf(cat.currency);
  if (ccy === mainCurrencyOf(data)) return info;
  const jan = `${year}-01`;
  return {
    ...info,
    // No rate for the year: the converted figures are zero — the
    // category is left out of the totals (its line is flagged
    // unpriced in monthCategories), never priced at its native amount.
    yearlyCents: convertCents(data, info.yearlyCents, ccy, jan) ?? 0,
    setAsideCents: info.setAsideCents != null ? (convertCents(data, info.setAsideCents, ccy, jan) ?? 0) : null,
  };
}

/** What was spent in one category in each month of a year, in cents, by the
 *  budget's own counting rules (hidden rows, split originals and
 *  goal-paid purchases never count). */
export function spentByMonthCents(data: AppData, categoryId: string, year: string, txns: Txn[]): number[] {
  const byId = new Map(data.categories.map((c) => [c.categoryId, c]));
  const out = Array.from({ length: 12 }, () => 0);
  for (const t of txns) {
    if (t.date.slice(0, 4) !== year || t.categoryId !== categoryId) continue;
    const cat = byId.get(t.categoryId);
    if (!cat || t.hidden || t.splitParent || t.paidFromGoalId) continue;
    const kind = kindOf(cat);
    if (kind === "transfer" || kind === "income") continue;
    out[Number(t.date.slice(5, 7)) - 1]! += t.amount;
  }
  return out;
}

/** The full year plan (monthly twelfths, carried-in, saved) for
 *  one Annual category in one year. */
export function annualPlanFor(data: AppData, cat: ServerCategory, year: string, txns: Txn[]): AnnualYearPlan {
  const info = annualInfoFor(data, cat, year);
  if (!info) return { allocations: Array(12).fill(0), carriedInto: Array(12).fill(0), spent: Array(12).fill(0), spentYtd: Array(12).fill(0), savedAtMonthEnd: Array(12).fill(0) };
  const spent = spentByMonthCents(data, cat.categoryId, year, txns);
  if (info.entryBasis === "month") return annualYearPlan(info, spent, annualMonthlyAmounts(data, cat, year));
  // C123: a paid-once category's plan comes from the ONE shared
  // due-bill function — the same one a due-month line inside another
  // category uses (items.itemDueState) — so a bill's savings are
  // identical whether it stands alone or sits inside a category.
  if (info.annualType === "once" && info.dueMonth != null) {
    return dueBillYearPlan(info.yearlyCents, info.dueMonth, spent, info.setAsideCents);
  }
  return annualYearPlan(info, spent);
}

/** THE shared Annual figures (C75): one category's effective info, its
 *  year plan, and the monthly + yearly amounts every surface shows —
 *  Home, Budget (Month and Year), the category page, the Non-Monthly/
 *  Annual page, Reports and the forecast all read these, so a figure
 *  can never differ between two screens. monthlyCents[m] is what month
 *  m+1 sets aside / budgets; yearlyCents is the year's total (the stored
 *  year when entered by year, the sum of the months when entered by
 *  month). */
export function annualFigures(data: AppData, cat: ServerCategory, year: string, txns: Txn[]): {
  info: AnnualInfo; plan: AnnualYearPlan; yearlyCents: number; monthlyCents: number[];
} | null {
  const info = annualInfoFor(data, cat, year);
  if (!info) return null;
  const plan = annualPlanFor(data, cat, year, txns);
  return { info, plan, yearlyCents: info.yearlyCents, monthlyCents: plan.allocations };
}

/** THE Non-Monthly/Annual group's year total (C118.1) — the ONE
 *  figure both the Non-Monthly/Annual page ("Total per year") and the
 *  Budget Year view show for the group, computed here so the two can
 *  never disagree again. A category's year is its YEARLY amount: for
 *  an Annual category the effective yearly figure (annualFigures);
 *  for a month-planned category of the group, the sum of its 12
 *  months. Since C126 a year-entered paid-once category's twelve
 *  monthly twelfths sum to exactly that yearly amount, so the two
 *  ways of adding the year up agree; the nextYearSaving line below
 *  remains for month-entered plans whose typed months can run past
 *  the bill. The monthly allocations themselves are unchanged — they
 *  still drive each month's plan and Left to assign exactly as
 *  before. */
export function annualGroupYearCents(
  data: AppData, year: string, txns: Txn[],
): {
  total: number; byCategory: Map<string, number>;
  /** C121.1: the sum of the year's monthly allocations — what Left
   *  to assign is actually worked out from. It is MORE than `total`
   *  by exactly the next-year saving below. */
  allocationsTotal: number;
  /** C121.1: money allocated this year toward NEXT year's paid-once
   *  bills (see annualNextYearSaving) — the reconciling line that
   *  makes Budget Year's year column add up:
   *  income − group year totals − nextYearSaving = Left to assign. */
  nextYearSavingTotal: number;
  nextYearSavingByMonth: number[];
} {
  const byCategory = new Map<string, number>();
  let total = 0;
  let allocationsTotal = 0;
  for (const c of data.categories) {
    if (!c.active || !c.categoryId) continue;
    const fig = annualFigures(data, c, year, txns);
    if (fig) {
      byCategory.set(c.categoryId, fig.yearlyCents);
      total += fig.yearlyCents;
      allocationsTotal += fig.monthlyCents.reduce((s, v) => s + v, 0);
      continue;
    }
    if (kindOf(c) !== "irregular") continue;
    const sum = Array.from({ length: 12 }, (_, i) =>
      basePlannedCents(data, c.categoryId, `${year}-${String(i + 1).padStart(2, "0")}`),
    ).reduce((s, v) => s + v, 0);
    byCategory.set(c.categoryId, sum);
    total += sum;
    allocationsTotal += sum;
  }
  const nextYear = annualNextYearSaving(data, year, txns);
  return {
    total, byCategory, allocationsTotal,
    nextYearSavingTotal: nextYear.total,
    nextYearSavingByMonth: nextYear.byMonth,
  };
}

/** Money set aside this year toward NEXT year's bills (C121.1).
 *  A paid-once Annual category's monthly allocations do two jobs:
 *  until this year's bill is covered (set aside in full, or paid),
 *  they are this year's money; every allocation after that is
 *  already next year's saving. Since C126 every month sets aside
 *  exactly one twelfth and the twelve sum to the yearly amount, so
 *  nothing is left over for this line from a year-entered plan — it
 *  stays only for month-entered plans whose typed months can run
 *  past the bill. Budget Year shows this as its own line so the year
 *  adds up to the cent; the monthly allocations themselves (and each
 *  month's Left to assign, worked out from them) do not change. */
export function annualNextYearSaving(
  data: AppData, year: string, txns: Txn[],
): { total: number; byMonth: number[]; byCategory: Map<string, number> } {
  const byMonth = Array.from({ length: 12 }, () => 0);
  const byCategory = new Map<string, number>();
  let total = 0;
  for (const c of data.categories) {
    if (!c.active || !c.categoryId) continue;
    const fig = annualFigures(data, c, year, txns);
    if (!fig || fig.info.annualType !== "once" || fig.info.dueMonth == null) continue;
    const yearly = fig.yearlyCents;
    if (yearly <= 0) continue;
    let allocatedBefore = 0;
    let spentBefore = 0;
    let catTotal = 0;
    for (let m = 0; m < 12; m++) {
      const alloc = fig.plan.allocations[m] ?? 0;
      let next = 0;
      if (spentBefore >= yearly || allocatedBefore >= yearly) next = alloc;
      else if (allocatedBefore + alloc > yearly) next = allocatedBefore + alloc - yearly;
      if (next > 0) {
        byMonth[m] = (byMonth[m] ?? 0) + next;
        catTotal += next;
      }
      allocatedBefore += alloc;
      spentBefore += fig.plan.spent[m] ?? 0;
    }
    if (catTotal > 0) byCategory.set(c.categoryId, catTotal);
    total += catTotal;
  }
  return { total, byMonth, byCategory };
}

/** What "Found for you" must never suggest (C66): anything that is
 *  already a bill, an item or an Annual category. categoryIds holds the
 *  Annual and bill categories (a charge filed under either is already
 *  spoken for); names holds those categories' names plus every tracked
 *  bill's shop and every item's name, matched against the merchant. */
export function annualSuggestionExclusions(data: AppData): { categoryIds: Set<string>; names: Set<string> } {
  const categoryIds = new Set<string>();
  const names = new Set<string>();
  for (const c of data.categories) {
    if (!c.categoryId) continue;
    const kind = kindOf(c);
    if (kind === "annual" || kind === "bill") {
      categoryIds.add(c.categoryId);
      if (c.name) names.add(c.name.toLowerCase());
    }
  }
  for (const r of data.recurring) {
    if (!r.isIncome && r.merchant) names.add(r.merchant.toLowerCase());
  }
  for (const item of data.items ?? []) {
    if (item.name) names.add(item.name.toLowerCase());
  }
  return { categoryIds, names };
}

/** Money added to goals through one saving category this month (G2). */
function contributedCents(data: AppData, categoryId: string, month: string): number {
  const goalIds = new Set(data.goals.filter((g) => g.planCategoryId === categoryId).map((g) => g.goalId));
  if (goalIds.size === 0) return 0;
  // Entries converted to the main currency (goalEntriesMain): a goal
  // held on a foreign-currency account contributes converted amounts.
  return goalEntriesMain(data)
    .filter((e) => goalIds.has(e.goalId) && e.date.slice(0, 7) === month && (e.kind === "contribution" || e.kind === "transfer"))
    .reduce((s, e) => s + e.amount, 0);
}

/** Rollover carried into `month`, worked out from the category's start
 *  month and opening amount (B1/B3). Needs spent per month, so it walks
 *  month by month from the start. */
function carriedCents(data: AppData, cat: ServerCategory, month: string, txns: Txn[]): number {
  if (!cat.rollover || !cat.rolloverStartMonth || month <= cat.rolloverStartMonth) {
    return cat.rollover && cat.rolloverStartMonth && month === cat.rolloverStartMonth ? toCents(cat.rolloverOpening) : 0;
  }
  const byId = new Map(data.categories.map((c) => [c.categoryId, c]));
  // C119d: the walk runs in the CATEGORY's own currency — the plan is
  // stored in it, so the spending must be counted in it too. The Txn
  // amounts in `txns` are already converted to the main currency (at
  // each purchase's own month rate), so adding them to a foreign
  // plan mixed two currencies and the carried figure came out wrong
  // whenever anything was spent. For a foreign-currency category the
  // month's spending is re-counted here from the stored rows, each
  // purchase converted from its account's currency into the
  // category's at that month's rate (an unpriced purchase counts
  // nothing, as everywhere else). The native total then converts
  // ONCE, in monthCategories, at the rate of the month being viewed:
  // the current month at the current month's rate, and a closed month
  // keeps its own month's rate for what it carried in.
  const catCcy = storedCurrencyOf(cat.currency);
  const foreign = catCcy !== mainCurrencyOf(data);
  const hiddenAccts = foreign ? hiddenAccountIds(data) : null;
  const splitParents = foreign ? splitParentIds(data) : null;
  const acctCcy = foreign
    ? new Map(data.accounts.map((a) => [a.accountId, storedCurrencyOf(a.currency)]))
    : null;
  let carried = toCents(cat.rolloverOpening);
  let cursor = cat.rolloverStartMonth;
  let guard = 0;
  while (cursor < month && guard++ < 240) {
    const planned = plannedCents(data, cat.categoryId, cursor);
    let spent = 0;
    if (!foreign) {
      for (const t of txns) {
        if (t.date.slice(0, 7) !== cursor || t.categoryId !== cat.categoryId) continue;
        const c = byId.get(t.categoryId);
        if (t.hidden || t.splitParent || t.paidFromGoalId || !c || c.kind === "transfer" || c.kind === "income") continue;
        spent += t.amount;
      }
    } else if (cat.kind !== "transfer" && cat.kind !== "income") {
      for (const t of data.transactions) {
        if (t.date.slice(0, 7) !== cursor || t.categoryId !== cat.categoryId || t.deletedAt) continue;
        if (hiddenAccts!.has(t.accountId) || splitParents!.has(t.txnId) || t.paidFromGoalId) continue;
        const native = convertBetweenCents(data, toCents(t.amount), acctCcy!.get(t.accountId) ?? "USD", catCcy, cursor);
        if (native != null) spent += native;
      }
    }
    carried += planned - spent;
    const [y = 1970, m = 1] = cursor.split("-").map(Number);
    cursor = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return carried;
}

const KIND_FALLBACK: Record<string, Kind> = {
  income: "income", transfer: "transfer",
};

export function kindOf(cat: ServerCategory): Kind {
  // Annual is an attribute (annual_type set), not a stored kind — it wins
  // over the stored kind for grouping, whichever kind the category keeps.
  if (cat.annualType === "once" || cat.annualType === "through") return "annual";
  if (cat.kind === "bill" || cat.kind === "everyday" || cat.kind === "irregular" || cat.kind === "saving" || cat.kind === "income" || cat.kind === "transfer") {
    return cat.kind;
  }
  if (KIND_FALLBACK[cat.type]) return KIND_FALLBACK[cat.type]!;
  if (cat.budgetType === "non_monthly") return "irregular";
  return "everyday";
}

/** Item lists with every amount converted into ONE currency (C104):
 *  an item's own currency when it has one, else its category's. The
 *  stored amounts never change — the copies here carry the converted
 *  cents and the target code, for totals and guards only. An item with
 *  no rate counts as ZERO in the totals — never its native amount
 *  dressed as the target currency; its own panel still shows the
 *  stored amount in its own currency (ItemList reads the stored rows,
 *  not these copies). */
export function itemsForTotals(data: AppData, month: string, targetCcy: string): import("./items").Item[] {
  const main = mainCurrencyOf(data);
  const target = asCurrencyCode(targetCcy, main);
  const catCcy = new Map(data.categories.map((c) => [c.categoryId, storedCurrencyOf(c.currency)]));
  return (data.items ?? []).map(toItem).map((i) => {
    const from = i.currency ? storedCurrencyOf(i.currency) : (catCcy.get(i.categoryId) ?? "USD");
    if (from === target) return { ...i, currency: from };
    const converted = convertBetweenCents(data, i.amountCents, from, target, month);
    return converted == null ? { ...i, amountCents: 0, currency: target } : { ...i, amountCents: converted, currency: target };
  });
}

/** A category's purchases in the shape the item matcher reads (cents,
 *  money out positive), under the budget's own counting rules — hidden
 *  accounts, split originals, goal-paid and deleted rows never match an
 *  item (C38). */
function itemTxnsOf(data: AppData, categoryId: string): { merchant: string; amount: number; date: string }[] {
  const hidden = hiddenAccountIds(data);
  const parents = splitParentIds(data);
  return data.transactions
    .filter((t) => t.categoryId === categoryId && !t.deletedAt && !parents.has(t.txnId) && !t.paidFromGoalId && !hidden.has(t.accountId))
    .map((t) => ({ merchant: t.merchant, amount: toCents(t.amount), date: t.date }));
}

/** The Category list money.ts wants for one month, with planned amounts
 *  (edits + moves, B5) and rollover carried in (B1). */
export function monthCategories(data: AppData, month: string, txns: Txn[]): Category[] {
  const monthIdx = Number(month.slice(5, 7)) - 1;
  const lines = data.categories
    .filter((c) => c.active && c.categoryId && !UNCATEGORIZED.has(c.name))
    .map((c) => {
      const line = monthCategoryLine(data, c, month, monthIdx, txns);
      // C104: a category whose amounts are typed in another currency —
      // the typed amounts stay stored as they are; the line's planned
      // amount converts at this month's rate for the totals. With no
      // rate the line is left out of the totals and marked unpriced,
      // so the screens can say so instead of guessing.
      const ccy = storedCurrencyOf(c.currency);
      if (ccy === mainCurrencyOf(data)) return line;
      if (isAnnual(line)) {
        // Annual figures are already converted in annualInfoFor; with
        // no rate for this month they came out zero — flag the line so
        // the screens say it is out of the totals, like any other line.
        return rateFor(data, month, ccy) == null
          ? { ...line, currency: ccy, unpriced: true }
          : { ...line, currency: ccy };
      }
      const planned = convertCents(data, line.planned, ccy, month);
      if (planned == null) return { ...line, planned: 0, carried: 0, currency: ccy, unpriced: true };
      return {
        ...line, planned,
        carried: convertCents(data, line.carried, ccy, month) ?? 0,
        currency: ccy,
      };
    });
  // C98/C102/C105: paycheck saving lines counted as income are assigned
  // here, under Saving, as "From paychecks" — the same amount planned
  // income added on the other side, so Left to assign does not move.
  // The money never arrives in Checking (it goes straight into the
  // 401(k)/HSA), and it is counted once: a linked 401(k) account's
  // balance is the account's own figure, never this line as well.
  const sources = incomeSources(data);
  if (sources.length > 0) {
    const saving = monthIncome(sources, month).savingCents;
    if (saving > 0) {
      lines.push({
        id: "paycheck_saving", name: "From paychecks", kind: "saving",
        planned: saving, carried: 0, contributed: saving,
      });
    }
    // C120: "Give it a place" does the move, in the plan. A goal
    // placement plans the amount for the goal in that month — the
    // goal's linked saving category's plan rises by the amount; a
    // category placement adds the amount to that month's budget for
    // the category. monthIncome counted the extra as income when it
    // was placed, so for these two kinds Left to assign does not
    // move; a "budget" placement has no line of its own, so Left to
    // assign rises by the amount instead. This is the PLAN only: the
    // goal's saved figure counts the money only once the paycheck
    // has really arrived (goalEntriesMain, via placementOutcomes) —
    // money that never arrives is never counted in a goal.
    for (const s of sources) {
      if (s.extraMode !== "separate") continue;
      for (const [date, placement] of Object.entries(s.placements)) {
        if (placement.kind === "budget") continue;
        const paycheck = paydaysBetween(s, date, date)[0];
        if (!paycheck || paycheck.budgetMonth !== month) continue;
        const targetId = placement.kind === "goal"
          ? data.goals.find((g) => g.goalId === placement.targetId)?.planCategoryId
          : placement.targetId;
        if (!targetId) continue;
        const line = lines.find((l) => l.id === targetId);
        if (line) line.planned += placementAmountCents(paycheck, placement);
      }
    }
  }
  return lines;
}

/** Deposits that belong to the income sources (C120): bank rows of
 *  money in whose shop or category names the source — the same rows
 *  the Income page's depositsForSources reads, kept here so the goal
 *  totals and the Income page match the same deposits. */
export function depositsForData(data: AppData, sources: IncomeSource[]): Deposit[] {
  const catName = new Map(data.categories.map((c) => [c.categoryId, c.name]));
  const out: Deposit[] = [];
  for (const t of data.transactions) {
    if (t.deletedAt || t.isTransfer || t.amount >= 0) continue;
    const name = catName.get(t.categoryId) || t.merchant;
    const src = sources.find((s) => s.name === name || s.name === t.merchant);
    if (!src) continue;
    out.push({ id: t.txnId, date: t.date, amountCents: -toCents(t.amount), sourceId: src.id });
  }
  return out;
}

function monthCategoryLine(data: AppData, c: ServerCategory, month: string, monthIdx: number, txns: Txn[]): Category {
      const info = annualInfoFor(data, c, month.slice(0, 4));
      if (info) {
        // Annual: planned is this month's derived allocation (one
        // twelfth for a paid-once bill, C126), and the set-aside carries in — allocations
        // before this month minus spending before it — so paying the bill
        // spends the carried-in money instead of looking overspent. The
        // yearly figure is the EFFECTIVE one (C75): the stored year, or
        // the sum of the months when the amount was entered by month.
        const plan = annualPlanFor(data, c, month.slice(0, 4), txns);
        return {
          id: c.categoryId,
          name: c.name,
          kind: kindOf(c),
          planned: plan.allocations[monthIdx] ?? 0,
          carried: plan.carriedInto[monthIdx] ?? 0,
          contributed: contributedCents(data, c.categoryId, month),
          annualType: info.annualType,
          yearlyCents: info.yearlyCents,
          dueMonth: info.dueMonth,
          entryBasis: info.entryBasis ?? "year",
          setAsideCents: info.setAsideCents ?? null,
        };
      }
      // A yearly item whose bill is paid this month brings its
      // set-aside into the month with it (C37): the payment spends the
      // money set aside, so the line does not read as overspent. In
      // months with no such payment the offset is 0 — set-aside is
      // neither spent nor spendable left.
      const itemOffset = (data.items ?? []).length > 0
        ? itemCarriedOffsetCents(itemsForTotals(data, month, mainCurrencyOf(data)), c.categoryId, month, itemTxnsOf(data, c.categoryId))
        : 0;
      return {
        id: c.categoryId,
        name: c.name,
        kind: kindOf(c),
        planned: plannedCents(data, c.categoryId, month),
        carried: carriedCents(data, c, month, txns) + itemOffset,
        contributed: contributedCents(data, c.categoryId, month),
      };
}

export function plannedIncomeCents(data: AppData, month: string): number {
  // C99: when income sources are set up, THE shared paycheck function
  // gives the month's budget income (counted take-home plus the C98
  // saving add-back, which is assigned to Saving on the other side —
  // see monthCategories — so Left to assign is the same either way).
  const sources = incomeSources(data);
  if (sources.length > 0) return monthIncome(sources, month).budgetCents;
  const total = data.incomeTotals[month];
  if (total != null) return toCents(total);
  const lines = data.incomeLines.filter((l) => l.month === month);
  if (lines.length > 0) return lines.reduce((s, l) => s + toCents(l.planned), 0);
  // No income plan exists for this month at all. Income plans live in
  // per-year tabs, so a month in a year nobody has planned yet (next
  // year, say) would otherwise read as $0 — and the 12-month forecast
  // then deducts the whole spending plan with no paychecks coming in,
  // sinking month after month. Paychecks do not stop at the year
  // boundary: carry the most recent planned month forward (or, for a
  // month before any plan exists, the earliest one there is).
  const known = new Set<string>([
    ...Object.keys(data.incomeTotals),
    ...data.incomeLines.map((l) => l.month),
  ]);
  const sorted = [...known].sort();
  const earlier = sorted.filter((m) => m < month);
  const fallback = earlier[earlier.length - 1] ?? sorted.find((m) => m > month);
  if (!fallback) return 0;
  const fbTotal = data.incomeTotals[fallback];
  if (fbTotal != null) return toCents(fbTotal);
  return data.incomeLines.filter((l) => l.month === fallback).reduce((s, l) => s + toCents(l.planned), 0);
}

/** A goal's own currency (C119b): the GOALS tab's last column, the
 *  currency the TARGET is written in. A goal saved before the column
 *  existed has no code, which means the currency the household had
 *  when it was saved — USD for existing rows (storedCurrencyOf) —
 *  never today's main currency. */
export function goalCurrencyOf(g: ServerGoal): string {
  return storedCurrencyOf(g.currency);
}

/** A goal's target in the MAIN currency, for progress maths: the
 *  stored target converts from the goal's own currency at the current
 *  month's rate. With no rate the target cannot be priced in the main
 *  currency; it then stands at its stored amount and the goal's own
 *  page still shows the true figure in its own currency. */
export function goalTargetMainCents(data: AppData, g: ServerGoal): number {
  const native = toCents(g.targetAmount);
  const ccy = goalCurrencyOf(g);
  if (ccy === mainCurrencyOf(data)) return native;
  return convertBetweenCents(data, native, ccy, mainCurrencyOf(data), data.today.slice(0, 7)) ?? native;
}

export function goalObjects(data: AppData): Map<string, Goal> {
  return new Map(data.goals.map((g) => [g.goalId, {
    id: g.goalId,
    target: goalTargetMainCents(data, g),
    targetDate: g.targetDate,
    spendingReducesProgress: g.spendingReducesProgress,
  }]));
}

export function goalEntries(data: AppData): GoalEntry[] {
  return data.goalEntries.map((e) => ({
    id: e.entryId, goalId: e.goalId, accountId: e.accountId, date: e.date,
    amount: toCents(e.amount), kind: e.kind as GoalEntry["kind"], sourceTxnId: e.txnId || null,
    state: e.state === "set_aside" ? "set_aside" : "moved",
    matchTxnId: e.matchTxnId || null,
  }));
}

/** Goal entries converted to the main currency (C103): an entry sits on
 *  an account, so it carries that account's currency, converted at the
 *  entry's own month. An entry with no rate is LEFT OUT of the
 *  main-currency goal totals (its converted amount reads 0 and it is
 *  flagged `unpriced`, C121.2) — never its native amount dressed as
 *  the main currency, and never quietly: unpricedGoalEntries counts
 *  them and the goal screens say "N entries have no exchange rate
 *  yet" with a link to add one. The stored entry is untouched, and
 *  the goal's own account still shows its real balance in its own
 *  currency. */
export function goalEntriesMain(data: AppData): GoalEntry[] {
  const ccyOf = new Map(data.accounts.map((a) => [a.accountId, storedCurrencyOf(a.currency)]));
  const base = goalEntries(data).map((e) => {
    const ccy = ccyOf.get(e.accountId) ?? mainCurrencyOf(data);
    if (ccy === mainCurrencyOf(data)) return e;
    const converted = convertCents(data, e.amount, ccy, e.date.slice(0, 7) || data.today.slice(0, 7));
    return converted == null ? { ...e, amount: 0, unpriced: true } : { ...e, amount: converted };
  });
  // C120: an extra paycheck given a place in a goal counts toward the
  // goal ONCE — and only once it has really arrived. The arrival is
  // read from the bank deposits through placementOutcomes (the one
  // shared outcome function): a placed paycheck whose deposit matched
  // contributes exactly one entry here, of exactly what arrived (a
  // smaller paycheck contributes the smaller amount; one that never
  // arrived contributes nothing, so money that did not arrive is
  // never left sitting in a goal). The entry is derived, never
  // stored, so it cannot be counted twice; a real goal entry already
  // tied to the same deposit stands in its place.
  const sources = incomeSources(data);
  if (sources.length === 0) return base;
  const outcomes = placementOutcomes(sources, depositsForData(data, sources), data.today);
  const raw = goalEntries(data);
  const out = [...base];
  for (const o of outcomes) {
    if (o.placement.kind !== "goal" || o.receivedCents == null || o.receivedCents <= 0) continue;
    if (o.depositId && raw.some((e) => e.goalId === o.placement.targetId && (e.sourceTxnId === o.depositId || e.matchTxnId === o.depositId))) continue;
    const src = sources.find((s) => s.id === o.sourceId);
    if (!src) continue;
    const converted = convertBetweenCents(data, o.receivedCents, src.currency, mainCurrencyOf(data), o.date.slice(0, 7));
    if (converted == null || converted <= 0) continue;
    const link = data.goalAccounts.find((l) => l.goalId === o.placement.targetId);
    out.push({
      id: `placement_${o.sourceId}_${o.date}`, goalId: o.placement.targetId,
      accountId: link?.accountId ?? "", date: o.date, amount: converted,
      kind: "contribution", sourceTxnId: null, state: "moved", matchTxnId: o.depositId,
    });
  }
  return out;
}

/** Goal entries left out of the main-currency totals for want of an
 *  exchange rate (C121.2) — optionally only one goal's. The goal
 *  screens show their count ("N entries have no exchange rate yet")
 *  with a link to the rates, so a too-low saved figure is never
 *  mistaken for the whole story. */
export function unpricedGoalEntries(data: AppData, goalId?: string): GoalEntry[] {
  return goalEntriesMain(data).filter((e) => e.unpriced && (goalId == null || e.goalId === goalId));
}

/** Every row in the household left out of a total for want of an
 *  exchange rate (C121.2) — the ONE count behind every "no exchange
 *  rate yet" notice, so the rule is the same everywhere, not only
 *  on the goal screens: goal entries (above), purchases on a
 *  foreign-currency account (toTxn's unpriced flag), accounts left
 *  out of net worth, and budget categories whose typed amounts
 *  cannot be priced this month. `total` counts ROWS (entries,
 *  purchases, accounts, categories), each left out exactly once. */
export function missingRateSummary(data: AppData, month: string): {
  goalEntries: number; transactions: number; accounts: number; categories: number; total: number;
} {
  const goalEntriesCount = unpricedGoalEntries(data).length;
  const transactionsCount = allTxns(data).filter((t) => t.unpriced).length;
  const accountsCount = netWorthForMonth(data, month).unpriced.length > 0
    ? data.accounts.filter((a) => a.active && accountCounted(a) && a.currentBalance != null
      && convertCents(data, toCents(a.currentBalance), storedCurrencyOf(a.currency), month) == null).length
    : 0;
  const categoriesCount = monthCategories(data, month, allTxns(data)).filter((l) => l.unpriced).length;
  return {
    goalEntries: goalEntriesCount,
    transactions: transactionsCount,
    accounts: accountsCount,
    categories: categoriesCount,
    total: goalEntriesCount + transactionsCount + accountsCount + categoriesCount,
  };
}

/** Account balances converted to the main currency at a month's rate —
 *  the balances map goalSaved/accountFree expect when goal money sits
 *  in more than one currency. An account with no rate counts as zero
 *  here (left out of the goal totals), exactly like its entries. */
export function accountBalancesMain(data: AppData, month: string): Map<string, number> {
  return new Map(data.accounts.map((a) => {
    const native = toCents(a.currentBalance ?? 0);
    const ccy = storedCurrencyOf(a.currency);
    if (ccy === mainCurrencyOf(data)) return [a.accountId, native] as const;
    return [a.accountId, convertCents(data, native, ccy, month) ?? 0] as const;
  }));
}

/** The household's main currency (C104): the settings' currency,
 *  normalized. All totals, the budget and the reports are in it. */
export function mainCurrencyOf(data: AppData | undefined): string {
  return asCurrencyCode(data?.settings?.currency, "USD");
}

/** The currency of a STORED row (C119b): the row's own code when it
 *  has one. A row with NO code means the currency the household had
 *  when the row was saved — for every row saved before rows carried
 *  codes, that is USD — and NEVER the main currency of today:
 *  otherwise changing the main currency to rupees would silently turn
 *  a $60,000 goal into ₹60,000. New saves stamp the household's
 *  currency of the day into the row (server: saveGoal /
 *  createCategoryCore), so a codeless row is always an old row. */
export function storedCurrencyOf(code: string | null | undefined): string {
  return asCurrencyCode(code, "USD");
}

/** The second currency, when one is chosen in Settings ("" = none). */
export function secondCurrencyOf(data: AppData): string {
  const c = (data.settings.second_currency ?? "").trim().toUpperCase();
  return c !== "" && c !== mainCurrencyOf(data) && /^[A-Z]{3}$/.test(c) ? c : "";
}

/** The RATES row that prices a currency in a month: units of the
 *  currency per 1 USD (the pivot every stored rate is kept against, so
 *  changing the main currency never rewrites a stored rate). A month
 *  keeps the rate it had: the month's own row wins (the LAST one when a
 *  rate was fixed by hand later), else the newest earlier row — a later
 *  month's rate never reaches back. Returns null when there is no rate
 *  at all: a missing rate is never guessed and never replaced with a
 *  fixed number (C104). */
export function rateFor(data: AppData, month: string, currency: string): number | null {
  const ccy = asCurrencyCode(currency, "USD");
  if (ccy === "USD") return 1;
  const rows = data.rates.filter((r) => asCurrencyCode(r.currency, "") === ccy && r.rate > 0);
  if (rows.length === 0) return null;
  const exact = rows.filter((r) => r.month === month);
  if (exact.length > 0) return exact[exact.length - 1]!.rate;
  const earlier = rows.filter((r) => r.month < month).sort((a, b) => b.month.localeCompare(a.month))[0];
  return earlier ? earlier.rate : null;
}

/** THE shared convert function (C103): an amount in its own currency
 *  into the main currency, at the rate for the month the amount belongs
 *  to. Cents in, cents out. Returns null when there is no rate — the
 *  caller then shows the amount in its own currency, leaves it out of
 *  the total, and says so. The stored amount is never changed. */
export function convertCents(data: AppData, cents: number, currency: string, month: string): number | null {
  const ccy = asCurrencyCode(currency, mainCurrencyOf(data));
  const main = mainCurrencyOf(data);
  if (ccy === main) return cents;
  const rateCcy = rateFor(data, month, ccy);
  const rateMain = rateFor(data, month, main);
  if (rateCcy == null || rateMain == null) return null;
  return Math.round((cents / rateCcy) * rateMain);
}

/** Converts between any two currencies through the same stored rates
 *  (via the USD pivot), at a month's rates. Null when either side has
 *  no rate. */
export function convertBetweenCents(data: AppData, cents: number, from: string, to: string, month: string): number | null {
  const f = asCurrencyCode(from, mainCurrencyOf(data));
  const t = asCurrencyCode(to, mainCurrencyOf(data));
  if (f === t) return cents;
  const rateFrom = rateFor(data, month, f);
  const rateTo = rateFor(data, month, t);
  if (rateFrom == null || rateTo == null) return null;
  return Math.round((cents / rateFrom) * rateTo);
}

export function goalLinks(data: AppData): GoalAccount[] {
  return data.goalAccounts.map((l) => ({
    goalId: l.goalId, accountId: l.accountId,
    mode: l.mode === "whole" ? "whole" : "part",
    fixedAmount: l.fixedAmount != null ? toCents(l.fixedAmount) : null,
  }));
}

export function accountBalances(data: AppData): Map<string, number> {
  return new Map(data.accounts.map((a) => [a.accountId, toCents(a.currentBalance ?? 0)]));
}

/** A goal's planned monthly amount, read from the budget's Saving section
 *  through its linked category (G2); older goals without a link keep the
 *  amount stored on the goal itself. */
export function goalMonthlyCents(data: AppData, goal: ServerGoal, month: string): number {
  if (goal.planCategoryId) {
    const line = data.planLines.find((p) => p.categoryId === goal.planCategoryId && p.month === month);
    if (line) return toCents(line.override ?? line.monthly) + netMovesCents(data, goal.planCategoryId, month);
    const cat = data.categories.find((c) => c.categoryId === goal.planCategoryId);
    if (cat) return toCents(cat.baseMonthlyAmount ?? 0);
  }
  return toCents(goal.monthlyPlanned ?? 0);
}

/** Whether an account counts toward net worth: the sheet's `counted`
 *  column when it says, otherwise the older hide_from_net_worth switch. */
export function accountCounted(a: ServerAccount): boolean {
  return a.counted != null ? a.counted : !a.hideFromNetWorth;
}

/** C133: your share of a thing you own, as a fraction (1 = all of
 *  it). Only the share counts in net worth. Rows saved before the
 *  share column existed have no value, which means 100%. */
export function shareOf(a: ServerAccount): number {
  const pct = a.sharePct;
  if (pct == null || !Number.isFinite(pct) || pct <= 0) return 1;
  return Math.min(100, pct) / 100;
}

/** C133: a thing marked sold or gone leaves net worth from its end
 *  date — on that date it is already out; its past stays. */
export function accountEndedBy(a: ServerAccount, date: string): boolean {
  return !!a.endedOn && a.endedOn <= date;
}

/** The one debt test (C133): the account's kind says debt, its type
 *  names a card/loan/mortgage, or its balance is negative. */
export function isDebtAccount(a: ServerAccount): boolean {
  if (a.kind === "debt" || /credit|card|loan|mortgage/i.test(a.acctType)) return true;
  if (a.currentBalance == null) return false;
  return toCents(a.currentBalance) < 0;
}

/** C133 point 2: the Accounts groups, in their order. An account's
 *  group follows what it IS: a thing you own keeps its own kind
 *  (property, vehicle, gold, valuables); an account follows its type
 *  — retirement before investments, so a 401(k) never lands in
 *  Investments. Only groups with something in them show. */
export type AccountGroupKey = "cash" | "cards" | "investments" | "retirement" | "property" | "vehicles" | "gold" | "valuables" | "loans";
export const ACCOUNT_GROUPS: { key: AccountGroupKey; title: string }[] = [
  { key: "cash", title: "Cash" },
  { key: "cards", title: "Cards" },
  { key: "investments", title: "Investments" },
  { key: "retirement", title: "Retirement" },
  { key: "property", title: "Property" },
  { key: "vehicles", title: "Vehicles" },
  { key: "gold", title: "Gold and jewelry" },
  { key: "valuables", title: "Other valuables" },
  { key: "loans", title: "Loans" },
];
export function accountGroupOf(a: ServerAccount): AccountGroupKey {
  if (a.kind === "property" || a.acctType === "property") return "property";
  if (a.kind === "vehicle" || a.acctType === "vehicle") return "vehicles";
  if (a.kind === "gold" || a.acctType === "gold") return "gold";
  if (a.kind === "valuables" || a.acctType === "valuables") return "valuables";
  const t = a.acctType.toLowerCase();
  if (/credit|card/.test(t)) return "cards";
  if (/retire|401|ira|pension|provident/.test(t)) return "retirement";
  if (/loan|mortgage/.test(t) || a.kind === "debt") return "loans";
  if (/invest|broker/.test(t) || a.kind === "investment") return "investments";
  if (/check|savings|bank|cash/.test(t) || a.kind === "bank") return "cash";
  return "valuables";
}

/** The one net-worth calculation (Part 4): every counted account converted
 *  to the main currency at this month's rate, minus every counted debt.
 *  Amounts are dollars, as the snapshot stores them. An account whose
 *  currency has no rate is left OUT and named in `unpriced` (its own
 *  currency and native amount) — never guessed into the total (C104). */
export function netWorthForMonth(data: AppData, month: string): {
  total: number; assets: number; liabilities: number; priced: number; accounts: number;
  unpriced: { currency: string; cents: number }[];
} {
  let assets = 0;
  let liabilities = 0;
  let priced = 0;
  const unpriced = new Map<string, number>();
  const isCurrent = month === data.today.slice(0, 7);
  const asOfDate = isCurrent ? data.today : `${month}-31`;
  for (const a of data.accounts) {
    if (!a.active || !accountCounted(a) || a.currentBalance == null) continue;
    // C133: sold or gone — out of the total from its end date.
    if (accountEndedBy(a, asOfDate)) continue;
    const ccy = storedCurrencyOf(a.currency);
    const convertedCents = convertCents(data, toCents(a.currentBalance), ccy, month);
    if (convertedCents == null) {
      unpriced.set(ccy, (unpriced.get(ccy) ?? 0) + toCents(a.currentBalance));
      continue;
    }
    priced++;
    // C133: only your share of a thing counts.
    const converted = (convertedCents / 100) * shareOf(a);
    const isDebt = a.kind === "debt" || /credit|card|loan|mortgage/i.test(a.acctType) || converted < 0;
    if (isDebt) liabilities += Math.abs(converted);
    else assets += converted;
  }
  return {
    total: assets - liabilities, assets, liabilities, priced,
    accounts: data.accounts.filter((a) => a.active).length,
    unpriced: [...unpriced.entries()].map(([currency, cents]) => ({ currency, cents })),
  };
}

/** How much is held in each currency (C104): every counted account's
 *  balance in its OWN currency, assets minus debts per currency, in
 *  cents. Nothing is converted here — this is the "held in" breakdown
 *  the net-worth card shows next to the converted total. */
export function netWorthByCurrency(data: AppData): { currency: string; cents: number }[] {
  const byCcy = new Map<string, number>();
  for (const a of data.accounts) {
    if (!a.active || !accountCounted(a) || a.currentBalance == null) continue;
    if (accountEndedBy(a, data.today)) continue;
    const ccy = storedCurrencyOf(a.currency);
    const cents = Math.round(toCents(a.currentBalance) * shareOf(a));
    const isDebt = a.kind === "debt" || /credit|card|loan|mortgage/i.test(a.acctType) || cents < 0;
    byCcy.set(ccy, (byCcy.get(ccy) ?? 0) + (isDebt ? -Math.abs(cents) : cents));
  }
  return [...byCcy.entries()]
    .map(([currency, cents]) => ({ currency, cents }))
    .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
}

/** The date a balance is "as of": the explicit balance_as_of when set,
 *  else the day the balance last updated (the sync timestamp) — the same
 *  fallback the server applies (actions.ts). "" when neither exists. */
export function balanceAsOfDate(a: ServerAccount): string {
  return a.balanceAsOf || (a.balanceUpdatedAt ? a.balanceUpdatedAt.slice(0, 10) : "");
}

/** One series point in detail: the total plus each counted account's
 *  signed contribution to it (assets positive, debts negative), in
 *  cents. The detail is what makes like-for-like changes and
 *  account-added markers possible (C45). */
interface NetWorthPointDetail {
  date: string;
  cents: number;
  byAccount: Map<string, number>;
}

function netWorthSeriesDetail(data: AppData, currentMonth: string): NetWorthPointDetail[] {
  const counted = data.accounts.filter((a) => a.active && accountCounted(a));
  const snapsByAccount = new Map<string, { date: string; balance: number }[]>();
  for (const s of data.balanceSnapshots) {
    const arr = snapsByAccount.get(s.accountId) ?? [];
    arr.push({ date: s.date, balance: s.balance });
    snapsByAccount.set(s.accountId, arr);
  }
  for (const arr of snapsByAccount.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  const firstMonth = data.balanceSnapshots.reduce(
    (min, s) => (s.date.slice(0, 7) < min ? s.date.slice(0, 7) : min),
    currentMonth,
  );
  const signed = (a: ServerAccount, balanceDollars: number, month: string): number | null => {
    const converted = convertCents(data, toCents(balanceDollars), a.currency || "USD", month);
    if (converted == null) return null; // no rate that month: left out, never guessed
    // C133: only your share counts, in every month alike.
    const shared = Math.round(converted * shareOf(a));
    const isDebt = a.kind === "debt" || /credit|card|loan|mortgage/i.test(a.acctType) || shared < 0;
    return isDebt ? -Math.abs(shared) : shared;
  };
  const out: NetWorthPointDetail[] = [];
  let cursor = firstMonth;
  let guard = 0;
  while (cursor <= currentMonth && guard++ < 240) {
    if (cursor === currentMonth) {
      const date = data.today.slice(0, 7) === currentMonth ? data.today : `${currentMonth}-01`;
      const byAccount = new Map<string, number>();
      for (const a of counted) {
        if (a.currentBalance == null) continue;
        if (accountEndedBy(a, date)) continue;
        const v = signed(a, a.currentBalance, cursor);
        if (v != null) byAccount.set(a.accountId, v);
      }
      // The latest point IS the headline, exactly (netWorthForMonth).
      out.push({ date, cents: toCents(netWorthForMonth(data, currentMonth).total), byAccount });
    } else {
      const [y = 1970, m = 1] = cursor.split("-").map(Number);
      const end = `${cursor}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
      // C45 (superseding C22's drop-the-month rule): a past month shows
      // the accounts that were there then — every counted account with
      // a snapshot on or before that month's end. An account added
      // later simply is not in the old points; it never erases them.
      // (C22 dropped any month missing a current account, so adding
      // one account today emptied the whole chart: no earlier month
      // holds it.) Comparability is handled where changes are
      // measured — like-for-like, below — not by hiding history.
      const byAccount = new Map<string, number>();
      for (const a of counted) {
        if (accountEndedBy(a, end)) continue;
        const snaps = snapsByAccount.get(a.accountId);
        if (!snaps) continue;
        let bal: number | null = null;
        for (const s of snaps) {
          if (s.date <= end) bal = s.balance;
          else break;
        }
        if (bal == null) continue;
        const v = signed(a, bal, cursor);
        if (v != null) byAccount.set(a.accountId, v);
      }
      if (byAccount.size > 0) {
        const cents = [...byAccount.values()].reduce((s, v) => s + v, 0);
        out.push({ date: end, cents, byAccount });
      }
    }
    const [y = 1970, m = 1] = cursor.split("-").map(Number);
    cursor = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
}

/** The monthly net-worth series on the SAME basis as the headline
 *  (netWorthForMonth): counted accounts only, each converted at its
 *  month's rate, debts subtracted. Past months use each counted account's
 *  last balance snapshot on or before that month's end — for the accounts
 *  that existed then (C45); the current month uses live balances, so the
 *  series' latest point IS netWorthForMonth for the current month. (The
 *  engine's NET_WORTH_SNAPSHOTS are a different, holdings-only model and
 *  are never plotted here.) */
export function netWorthSeries(data: AppData, currentMonth: string): { date: string; cents: number }[] {
  return netWorthSeriesDetail(data, currentMonth).map((p) => ({ date: p.date, cents: p.cents }));
}

/** Accounts that first appear part-way through the series (C45): an
 *  account present in a point but in no earlier point was added at that
 *  point. Its date is the point's date — for an account added today,
 *  today; for one whose snapshots start in June, that June month-end.
 *  Accounts in the very first point are the baseline, never additions. */
export interface NetWorthAddition { accountId: string; name: string; date: string }
export function netWorthAdditions(data: AppData, currentMonth: string): NetWorthAddition[] {
  const detail = netWorthSeriesDetail(data, currentMonth);
  const byId = new Map(data.accounts.map((a) => [a.accountId, a]));
  const seen = new Set<string>();
  const out: NetWorthAddition[] = [];
  detail.forEach((p, i) => {
    if (i > 0) {
      for (const id of p.byAccount.keys()) {
        if (!seen.has(id)) out.push({ accountId: id, name: byId.get(id)?.name ?? id, date: p.date });
      }
    }
    for (const id of p.byAccount.keys()) seen.add(id);
  });
  return out;
}

/** The like-for-like change between two series points (C45): only the
 *  accounts present at BOTH ends are compared, so a newly added
 *  account's opening balance is never counted as a gain (and a removed
 *  account's balance is never counted as a loss). Returns null when the
 *  two points share no account, or either date is not a series point. */
export function netWorthLikeForLikeChangeCents(
  data: AppData, currentMonth: string,
  from: { date: string }, to: { date: string },
): number | null {
  if (from.date === to.date) return 0;
  const detail = netWorthSeriesDetail(data, currentMonth);
  const a = detail.find((p) => p.date === from.date);
  const b = detail.find((p) => p.date === to.date);
  if (!a || !b) return null;
  let change = 0;
  let common = 0;
  for (const [id, start] of a.byAccount) {
    const end = b.byAccount.get(id);
    if (end == null) continue;
    common++;
    change += end - start;
  }
  return common > 0 ? change : null;
}

/** The change in net worth between two series points, split three
 *  ways (C104): money saved (net money that flowed in from outside the
 *  counted accounts — income minus spending, converted at each flow's
 *  own month rate), growth (the rest of each account's own-currency
 *  change — market moves and interest — valued at the starting rates),
 *  and exchange rates (the residual: what the rate moves alone did to
 *  the ending balances). The three always add up to the total change,
 *  which is measured like-for-like (accounts present at both ends
 *  only). Returns null when the two points share no account. */
export function netWorthChangeBreakdown(
  data: AppData, currentMonth: string,
  from: { date: string }, to: { date: string },
): { total: number; saved: number; growth: number; fx: number } | null {
  const total = netWorthLikeForLikeChangeCents(data, currentMonth, from, to);
  if (total == null) return null;
  const detail = netWorthSeriesDetail(data, currentMonth);
  const a = detail.find((p) => p.date === from.date);
  const b = detail.find((p) => p.date === to.date);
  if (!a || !b) return null;
  const fromMonth = from.date.slice(0, 7);
  // Net outside flows per counted account over the period, in the main
  // currency: every non-transfer row on the account (transfers between
  // the household's own accounts are neither saved nor growth).
  const flows = new Map<string, number>();
  for (const t of allTxns(data)) {
    if (t.date <= from.date || t.date > to.date) continue;
    if (t.hidden || t.splitParent || t.unpriced) continue;
    const srv = data.transactions.find((x) => x.txnId === t.id);
    if (!srv || srv.isTransfer || srv.transferPairId) continue;
    // Ledger sign: negative = money in. A flow IN raises the balance.
    flows.set(srv.accountId, (flows.get(srv.accountId) ?? 0) - t.amount);
  }
  let saved = 0;
  let growth = 0;
  for (const [id, startMain] of a.byAccount) {
    const endMain = b.byAccount.get(id);
    if (endMain == null) continue;
    const acct = data.accounts.find((x) => x.accountId === id);
    if (!acct) continue;
    const flow = flows.get(id) ?? 0;
    saved += flow;
    // The account's own-currency change beyond its flows is growth,
    // valued at the starting month's rate so rate moves land in fx.
    const ccy = storedCurrencyOf(acct.currency);
    const startNative = convertBetweenCents(data, startMain, mainCurrencyOf(data), ccy, fromMonth);
    const endNative = convertBetweenCents(data, endMain, mainCurrencyOf(data), ccy, to.date.slice(0, 7));
    if (startNative == null || endNative == null) { growth += (endMain - startMain) - flow; continue; }
    const nativeChange = endNative - startNative;
    const flowNative = convertBetweenCents(data, flow, mainCurrencyOf(data), ccy, fromMonth) ?? 0;
    const growthMain = convertBetweenCents(data, nativeChange - flowNative, ccy, mainCurrencyOf(data), fromMonth);
    growth += growthMain ?? ((endMain - startMain) - flow);
  }
  return { total, saved, growth, fx: total - saved - growth };
}

/** Transfers between the household's own accounts (C104): rows paired
 *  by their shared transfer id. The two sides keep their own amounts —
 *  in two currencies the amounts are SUPPOSED to differ, and the pair
 *  still matches as one transfer. When both sides are the same
 *  currency and the amounts differ, the difference is the fee, shown
 *  apart — a transfer is never spending or income either way. */
export interface TransferPair {
  pairId: string;
  out: ServerTxn;   // money out (positive ledger amount)
  in: ServerTxn;    // money in (negative ledger amount)
  outCurrency: string;
  inCurrency: string;
  feeCents: number | null; // same-currency difference, in that currency
}
export function transferPairs(data: AppData): TransferPair[] {
  const ccyOf = new Map(data.accounts.map((a) => [a.accountId, storedCurrencyOf(a.currency)]));
  const byPair = new Map<string, ServerTxn[]>();
  for (const t of data.transactions) {
    if (!t.transferPairId || t.deletedAt) continue;
    const arr = byPair.get(t.transferPairId) ?? [];
    arr.push(t);
    byPair.set(t.transferPairId, arr);
  }
  const out: TransferPair[] = [];
  for (const [pairId, rows] of byPair) {
    if (rows.length !== 2) continue;
    const [r1, r2] = rows as [ServerTxn, ServerTxn];
    const outSide = r1.amount >= 0 ? r1 : r2;
    const inSide = r1.amount >= 0 ? r2 : r1;
    const outCurrency = ccyOf.get(outSide.accountId) ?? "USD";
    const inCurrency = ccyOf.get(inSide.accountId) ?? "USD";
    const feeCents = outCurrency === inCurrency
      ? Math.max(0, toCents(outSide.amount) + toCents(inSide.amount))
      : null;
    out.push({ pairId, out: outSide, in: inSide, outCurrency, inCurrency, feeCents });
  }
  return out.sort((x, y) => y.out.date.localeCompare(x.out.date));
}

/** The holdings-based calculation the older screens were built on, kept for
 *  the over-years report's detail rows. New totals use netWorthForMonth. */
export function netWorth(data: AppData): { total: number; assets: number; liabilities: number; priced: number; accounts: number } {
  const month = data.today.slice(0, 7);
  const byId = new Map(data.accounts.map((a) => [a.accountId, a]));
  let assets = 0;
  let liabilities = 0;
  let priced = 0;
  for (const h of data.holdings) {
    const account = h.accountId ? byId.get(h.accountId) : undefined;
    if (account?.hideFromNetWorth) continue;
    let balance = h.overrideBalance ?? (h.source === "plaid" && account ? account.currentBalance : h.balanceNative);
    if (balance == null) continue;
    // Converted through the one shared function at this month's rate;
    // a holding with no rate is left out, never priced at a guess.
    const converted = convertCents(data, toCents(balance), h.currency || "USD", month);
    if (converted == null) continue;
    priced++;
    balance = converted / 100;
    if (h.kind === "liability") liabilities += balance;
    else assets += balance;
  }
  // Accounts with a live balance but no holding row still count, so every
  // account appears unless the household leaves it out.
  const heldAccountIds = new Set(data.holdings.map((h) => h.accountId).filter(Boolean));
  for (const a of data.accounts) {
    if (!a.active || a.hideFromNetWorth || heldAccountIds.has(a.accountId) || a.currentBalance == null) continue;
    priced++;
    const isCard = /credit|card|loan|mortgage/i.test(a.acctType);
    if (isCard) liabilities += Math.abs(a.currentBalance);
    else if (a.currentBalance >= 0) assets += a.currentBalance;
    else liabilities += Math.abs(a.currentBalance);
  }
  return { total: assets - liabilities, assets, liabilities, priced, accounts: data.accounts.filter((a) => a.active).length };
}

/** Money in and out for a month, by the same rules as the budget. Transfers,
 *  card payments, split originals and hidden rows count in neither, and a
 *  refund lowers what went out. Home and every report use this. */
export function monthFlow(data: AppData, month: string, txns: Txn[] = allTxns(data)) {
  const byId = new Map(data.categories.map((c) => [c.categoryId, c]));
  let cameIn = 0;
  let wentOut = 0;
  const byCategory = new Map<string, number>(); // "" = not sorted yet
  for (const t of txns) {
    if (t.date.slice(0, 7) !== month || t.hidden || t.splitParent) continue;
    // A purchase paid from a goal is not this month's spending (the budget
    // leaves it out too) — "by the same rules as the budget" (gate test
    // 2026-12-23).
    if (t.paidFromGoalId) continue;
    const cat = t.categoryId ? byId.get(t.categoryId) : undefined;
    const kind = cat ? kindOf(cat) : null;
    if (kind === "transfer") continue;
    if (kind === "income" || (kind === null && t.amount < 0)) { cameIn -= t.amount; continue; }
    wentOut += t.amount;
    byCategory.set(t.categoryId ?? "", (byCategory.get(t.categoryId ?? "") ?? 0) + t.amount);
  }
  return { cameIn, wentOut, byCategory };
}

/** Paydays from RECURRING, repeated up to `until`. The ledger stores income as
 *  a negative amount, so the sign is dropped here, once. */
export function paydays(data: AppData, from: string, until: string): { date: string; amount: number; name: string }[] {
  const step: Record<string, number> = { weekly: 7, biweekly: 14 };
  const out: { date: string; amount: number; name: string }[] = [];
  for (const r of data.recurring) {
    if (!r.isIncome || r.status === "ignored" || !r.nextExpectedDate) continue;
    for (let i = 0, d = r.nextExpectedDate; d <= until && i < 12; i++) {
      if (d >= from) out.push({ date: d, amount: Math.abs(toCents(r.typicalAmount)), name: r.merchant });
      const next = new Date(`${d}T12:00:00Z`);
      if (step[r.cadence]) next.setUTCDate(next.getUTCDate() + step[r.cadence]!);
      else next.setUTCMonth(next.getUTCMonth() + 1);
      d = next.toISOString().slice(0, 10);
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Bills for the screens: tracked recurring rows that are bills, with the
 *  paid state for the current cycle. */
export interface BillView {
  id: string; name: string; due: string; amount: number; paid: boolean;
  categoryId: string; accountId: string; dueDay: number | null; cadence: string;
  /** C135: how often the charge comes back — every screen that lists
   *  the charge says it, and the forecast lands it on its real dates. */
  rhythm?: Rhythm;
  /** C131: this view IS a budget item with Charged automatically on —
   *  the same item, shown under its own name with its category in
   *  small text. `itemId` links back to the stored item. */
  isItem?: boolean;
  itemId?: string;
  categoryName?: string;
}

export function billViews(data: AppData, today: string): BillView[] {
  const bills: BillView[] = data.recurring
    .filter((r) => r.status === "active" && r.isIncome === false)
    .map((r) => {
      const due = r.nextExpectedDate || (r.dueDay ? dueDateFor(today, r.dueDay) : r.lastDate);
      const paid = r.paidTxnId !== "" && r.lastDate >= startOfCycle(today, r.dueDay);
      return {
        id: r.recurringId, name: r.merchant, due, amount: toCents(Math.abs(r.typicalAmount)),
        paid, categoryId: r.categoryId, accountId: r.accountId, dueDay: r.dueDay, cadence: r.cadence,
        rhythm: rhythmOfRow(r),
      };
    });
  // C131: switched-on MONTHLY items stand as recurring charges too —
  // the same stored item, never a second row. An item already linked
  // to a tracked charge is that charge already, so it is not added
  // again. Yearly switched-on items live in "Once a year" on the
  // Recurring page instead (yearlyAutoItems below), and their money
  // reaches the forecast through the yearly-item path as before.
  const catName = new Map(data.categories.map((c) => [c.categoryId, c.name]));
  const txnsByCat = new Map<string, ItemTxn[]>();
  for (const t of data.transactions) {
    if (t.deletedAt || t.isTransfer || t.isSplitChild) continue;
    const list = txnsByCat.get(t.categoryId) ?? [];
    list.push({ merchant: t.merchant, amount: toCents(t.amount), date: t.date });
    txnsByCat.set(t.categoryId, list);
  }
  for (const raw of data.items ?? []) {
    const item = toItem(raw);
    if (!item.autoCharge || item.period === "yearly") continue;
    if (linkedRecurring(item, data.recurring)) continue;
    // C135: an item with its own rhythm (every 2 weeks, twice a month,
    // every 3 months…) lands on that rhythm's next date; a plain
    // monthly item keeps the C131 reading exactly.
    const rhythm = itemRhythm(item);
    const hasOwnRhythm = item.rhythm !== "" && rhythm.kind !== "monthly";
    if (!hasOwnRhythm && item.chargeDay == null) continue;
    if (hasOwnRhythm && !rhythm.anchor) continue;
    const due = hasOwnRhythm ? nextOnOrAfter(rhythm, today) : autoChargeNextDate(item, today);
    if (!due) continue;
    const dueMonthTxns = (txnsByCat.get(item.categoryId) ?? []).filter((t) => t.date.startsWith(due.slice(0, 7)));
    const paid = itemPayment(item, dueMonthTxns) !== null;
    bills.push({
      id: `item:${item.itemId}`, name: item.name, due,
      amount: Math.round(item.amountCents), paid,
      categoryId: item.categoryId, accountId: "", dueDay: item.chargeDay ?? null,
      cadence: hasOwnRhythm ? (item.rhythm ?? "monthly") : "monthly", isItem: true, itemId: item.itemId,
      categoryName: catName.get(item.categoryId) ?? "",
      rhythm,
    });
  }
  return bills.sort((a, b) => a.due.localeCompare(b.due));
}

/** C131/C132: the switched-on YEARLY items, for "Once a year" on the
 *  Recurring page — each with its landing date this cycle and whether
 *  a clear purchase already paid it. */
export function yearlyAutoItems(data: AppData, today: string): {
  itemId: string; name: string; categoryId: string; categoryName: string;
  amountCents: number; due: string; paid: boolean;
}[] {
  const catName = new Map(data.categories.map((c) => [c.categoryId, c.name]));
  const out: {
    itemId: string; name: string; categoryId: string; categoryName: string;
    amountCents: number; due: string; paid: boolean;
  }[] = [];
  for (const raw of data.items ?? []) {
    const item = toItem(raw);
    if (!item.autoCharge || item.period !== "yearly") continue;
    if (linkedRecurring(item, data.recurring)) continue;
    // Once a year shows THIS cycle: the landing in today's year, with
    // whether it was paid — not next year's date.
    const cm = item.chargeMonth ?? item.dueMonth;
    if (cm == null) continue;
    const thisYearMonth = `${today.slice(0, 4)}-${String(cm).padStart(2, "0")}`;
    const due = autoChargeDateIn(item, thisYearMonth) ?? autoChargeNextDate(item, today);
    if (!due) continue;
    const dueMonth = due.slice(0, 7);
    const monthTxns: ItemTxn[] = data.transactions
      .filter((t) => !t.deletedAt && !t.isTransfer && !t.isSplitChild && t.categoryId === item.categoryId && t.date.startsWith(dueMonth))
      .map((t) => ({ merchant: t.merchant, amount: toCents(t.amount), date: t.date }));
    out.push({
      itemId: item.itemId, name: item.name, categoryId: item.categoryId,
      categoryName: catName.get(item.categoryId) ?? "",
      amountCents: Math.round(item.amountCents), due,
      paid: itemPayment(item, monthTxns) !== null,
    });
  }
  return out.sort((a, b) => a.due.localeCompare(b.due));
}

function startOfCycle(today: string, dueDay: number | null): string {
  if (!dueDay) return today.slice(0, 7) + "-01";
  const day = Number(today.slice(8, 10));
  const [y = 1970, m = 1] = today.split("-").map(Number);
  if (day >= dueDay) return `${y}-${String(m).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;
  const prev = new Date(y, m - 2, dueDay);
  return localDate(prev);
}

export function dueDateFor(from: string, dueDay: number): string {
  const [y = 1970, m = 1] = from.split("-").map(Number);
  const thisMonth = new Date(y, m - 1, Math.min(dueDay, new Date(y, m, 0).getDate()));
  const due = thisMonth >= new Date(`${from}T00:00:00`) ? thisMonth : new Date(y, m, Math.min(dueDay, new Date(y, m + 1, 0).getDate()));
  return localDate(due);
}

/** toISOString() converts to London time, which changes the date. This doesn't. */
export const localDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// C133: dated values, staleness, and the long net-worth history
// ---------------------------------------------------------------------------

/** Whether an account's value is kept by hand (things you own always
 *  are; accounts are when they have no bank feed). */
export function isHandKept(a: ServerAccount): boolean {
  return a.ingestionMode !== "plaid" && a.sentBy !== "Muse";
}

/** Hand-kept values that have gone stale (C133 point 4): more than a
 *  year old for most things; more than 3 months for bank and
 *  investment balances kept by hand. Ended things never count. */
export function staleValueAccounts(data: AppData, today: string): ServerAccount[] {
  const out: ServerAccount[] = [];
  for (const a of data.accounts) {
    if (!a.active || a.currentBalance == null) continue;
    if (accountEndedBy(a, today)) continue;
    const hand = isHandKept(a) || a.sentBy === "by hand" || a.ingestionMode === "manual";
    if (!hand) continue;
    const asOf = balanceAsOfDate(a);
    if (!asOf) continue;
    const group = accountGroupOf(a);
    const limitMonths = group === "cash" || group === "investments" || group === "retirement" ? 3 : 12;
    const [ty = 1970, tm = 1, td = 1] = today.split("-").map(Number);
    const cutoff = localDate(new Date(ty, tm - 1 - limitMonths, td));
    if (asOf < cutoff) out.push(a);
  }
  return out;
}

export interface NetWorthHistoryPoint {
  month: string; // YYYY-MM
  date: string; // month end, or today for the current month
  totalCents: number;
  assetsCents: number;
  debtsCents: number;
  /** Things that first count in this month ("House added") — the
   *  jump there is a thing joining, not growth. */
  added: { accountId: string; label: string }[];
}

/** Net worth at every month end from the first dated value to today
 *  (C133 points 3 and 5): each thing's last value on or before that
 *  date, nothing guessed between two values, a thing not counted
 *  before its first line, gone from its end date, only your share
 *  counted, everything converted at that month's rate. The current
 *  month is the live headline exactly. A month where a needed rate
 *  is missing leaves that account out of that month only. */
export function netWorthHistory(data: AppData, currentMonth: string): NetWorthHistoryPoint[] {
  const counted = data.accounts.filter((a) => a.active && accountCounted(a));
  const snapsByAccount = new Map<string, { date: string; balance: number }[]>();
  for (const s of data.balanceSnapshots) {
    const arr = snapsByAccount.get(s.accountId) ?? [];
    arr.push({ date: s.date, balance: s.balance });
    snapsByAccount.set(s.accountId, arr);
  }
  for (const arr of snapsByAccount.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  const firstMonth = data.balanceSnapshots.reduce(
    (min, s) => (s.date.slice(0, 7) < min ? s.date.slice(0, 7) : min),
    currentMonth,
  );
  const out: NetWorthHistoryPoint[] = [];
  const seen = new Set<string>();
  let cursor = firstMonth;
  let guard = 0;
  while (cursor <= currentMonth && guard++ < 600) {
    const isCurrent = cursor === currentMonth;
    const [y = 1970, m = 1] = cursor.split("-").map(Number);
    const end = isCurrent && data.today.slice(0, 7) === currentMonth
      ? data.today
      : `${cursor}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
    let assets = 0;
    let debts = 0;
    const added: { accountId: string; label: string }[] = [];
    for (const a of counted) {
      if (accountEndedBy(a, end)) continue;
      let bal: number | null = null;
      if (isCurrent) {
        bal = a.currentBalance;
      } else {
        const snaps = snapsByAccount.get(a.accountId);
        if (!snaps) continue;
        for (const s of snaps) {
          if (s.date <= end) bal = s.balance;
          else break;
        }
      }
      if (bal == null) continue;
      const converted = convertCents(data, toCents(bal), a.currency || "USD", cursor);
      if (converted == null) continue;
      const shared = Math.round(converted * shareOf(a));
      if (isDebtAccount(a)) debts += Math.abs(shared);
      else assets += shared;
      if (!seen.has(a.accountId)) {
        seen.add(a.accountId);
        if (out.length > 0) added.push({ accountId: a.accountId, label: `${(a.name.split(/\s+/)[0] ?? a.name)} added` });
      }
    }
    if (isCurrent) {
      const nw = netWorthForMonth(data, currentMonth);
      out.push({ month: cursor, date: end, totalCents: toCents(nw.total), assetsCents: toCents(nw.assets), debtsCents: toCents(nw.liabilities), added });
    } else if (assets !== 0 || debts !== 0) {
      out.push({ month: cursor, date: end, totalCents: assets - debts, assetsCents: assets, debtsCents: debts, added });
    }
    cursor = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return out;
}
