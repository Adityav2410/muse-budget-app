// Annual categories (phase 3): the owner thinks per year, never per month.
//
// The YEARLY amount, in cents, is the stored truth. The monthly amount is
// always derived here — never typed, never stored. Two types:
//   "once"    — paid once a year, with a due month (1–12). Money is set
//               aside month by month; set-aside is NOT spent until the bill
//               is actually paid.
//   "through" — spent through the year, no due date. Left for the year is
//               the yearly amount minus what was spent this year.
//
// All functions are pure and work in whole cents, so the automated checks
// (parta.test.ts) prove the exact arithmetic the screens show.

export type AnnualType = "once" | "through";

export interface AnnualInfo {
  yearlyCents: number;
  annualType: AnnualType;
  dueMonth: number | null; // 1–12 for "once", null for "through"
  /** C75: how the amount was entered. "year" (the default for Annual
   *  categories) — the stored yearly amount is the truth and the months
   *  derive from it. "month" — the months are the truth: each month's
   *  amount stands on its own (single months may differ) and the yearly
   *  figure is the sum of the 12 months. When "month", callers pass the
   *  year's monthly amounts to annualYearPlan and keep yearlyCents equal
   *  to their sum (adapter.annualInfoFor does exactly that). */
  entryBasis?: "year" | "month";
  /** C75: a paid-once category's own monthly set-aside, when the person
   *  typed one instead of the automatic amount. Null/absent = automatic
   *  (one twelfth every month, C126). A custom amount replaces the
   *  automatic one outright — it never blocks saving; when it will not
   *  reach the bill in time, annualSetAsideWarning says so plainly. */
  setAsideCents?: number | null;
}

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
export const monthNameOf = (m: number): string => MONTH_NAMES[m - 1] ?? "";

/** (c) The 12 derived monthly amounts for a year, in cents. They add up to
 *  EXACTLY the yearly amount: base = floor(yearly / 12), and the remaining
 *  cents go one each to the earliest months of the calendar year. */
export function annualSchedule(yearlyCents: number): number[] {
  const y = Math.max(0, Math.round(yearlyCents));
  const base = Math.floor(y / 12);
  const rem = y - base * 12;
  return Array.from({ length: 12 }, (_, i) => base + (i < rem ? 1 : 0));
}

export interface AnnualYearPlan {
  /** The amount set aside / budgeted in each month (index 0 = January):
   *  one twelfth of the year for a paid-once bill (C126, see below). */
  allocations: number[];
  /** Set-aside balance carried INTO each month: allocations before it,
   *  minus spending before it. This is what makes paying the bill not
   *  look like overspending — the payment spends the carried-in money. */
  carriedInto: number[];
  /** Spending in each month (what the caller counted for the category). */
  spent: number[];
  /** Cumulative spending through each month. */
  spentYtd: number[];
  /** Set-aside balance at the END of each month (allocations − spending,
   *  cumulative). For "once" this is the money saved toward the bill;
   *  for "through" it tracks the year's remaining room on the same basis. */
  savedAtMonthEnd: number[];
}

/** One year's plan for an annual category.
 *
 *  (C126) One rule for the year, the same for a paid-once bill standing
 *  as its own category and for one sitting as a line in a list: a
 *  paid-once bill costs the year exactly its yearly amount, no matter
 *  how it was made. Every month sets aside exactly one twelfth of the
 *  yearly amount; the twelve months add up to the year. The payment,
 *  when it comes, spends what was set aside — it is not taken from its
 *  month a second time — and the twelfths keep going after the payment
 *  (the balance they rebuild is next year's head start, not extra cost:
 *  the year's allocations still sum to the yearly amount). Earlier
 *  rounds broke this two ways: catch-up raised the months before the
 *  due month when the money was not yet saved (C75's (d)), and C124
 *  zeroed the months after a payment while an UNPAID bill kept its
 *  post-due twelfths — so a $1,200 June bill added on the Annual page
 *  with no payment yet cost the year $1,800 (catch-up $200s to June,
 *  then $100s after). Pure twelfths is the whole rule now. A
 *  hand-typed set-aside (C75) still replaces the twelfth for the
 *  months up to the bill; past the due month the twelfths stand. */
export function annualYearPlan(info: AnnualInfo, spentByMonth: number[], monthlyAmounts?: number[]): AnnualYearPlan {
  // C75: entered by month, the months are the truth — the schedule IS
  // the year's monthly amounts (info.yearlyCents is their sum, kept by
  // the caller). Entered by year, the months derive from the year.
  const monthBasis = info.entryBasis === "month" && monthlyAmounts != null;
  const schedule = monthBasis
    ? Array.from({ length: 12 }, (_, i) => Math.max(0, Math.round(monthlyAmounts[i] ?? 0)))
    : annualSchedule(info.yearlyCents);
  const spent = Array.from({ length: 12 }, (_, i) => Math.round(spentByMonth[i] ?? 0));
  const allocations = [...schedule];
  if (
    info.annualType === "once" && info.dueMonth != null && info.dueMonth >= 1 && info.dueMonth <= 12
    && info.setAsideCents != null && info.setAsideCents > 0
  ) {
    // C75: the person's own set-aside replaces the twelfth for every
    // month up to the bill, until the bill is fully paid.
    let spentBefore = 0;
    for (let m = 0; m < info.dueMonth; m++) {
      if (spentBefore >= info.yearlyCents) break;
      allocations[m] = info.setAsideCents;
      spentBefore += spent[m]!;
    }
  }
  const carriedInto: number[] = [];
  const spentYtd: number[] = [];
  const savedAtMonthEnd: number[] = [];
  let allocCum = 0;
  let spentCum = 0;
  for (let m = 0; m < 12; m++) {
    carriedInto.push(allocCum - spentCum);
    allocCum += allocations[m]!;
    spentCum += spent[m]!;
    spentYtd.push(spentCum);
    savedAtMonthEnd.push(allocCum - spentCum);
  }
  return { allocations, carriedInto, spent, spentYtd, savedAtMonthEnd };
}

/** THE one plan for a bill that is paid once a year with a due month
 *  (C123): one twelfth set aside every month, the payment spending
 *  what was set aside, the twelfths continuing after it (C126) —
 *  worked out by annualYearPlan, the same function every surface
 *  reads. A standalone paid-once category reaches it through its
 *  AnnualInfo (adapter.annualPlanFor), and a line inside another
 *  category reaches it through this entry point (items.itemDueState),
 *  so the same bill keeps the same plan in both places: $1,200 due in
 *  June costs the year exactly $1,200 either way — $100 in every
 *  month, paid or not. */
export function dueBillYearPlan(
  yearlyCents: number, dueMonth: number, spentByMonth: number[], setAsideCents?: number | null,
): AnnualYearPlan {
  return annualYearPlan(
    { yearlyCents, annualType: "once", dueMonth, entryBasis: "year", setAsideCents: setAsideCents ?? null },
    spentByMonth,
  );
}

/** The plain-English catch-up line for the current month. Kept for the
 *  screens that call it, but C126's pure twelfths mean no month ever
 *  sets aside more than the normal twelfth, so this now always
 *  returns null for an automatic set-aside. */
export function annualCatchUpNote(
  info: AnnualInfo, spentByMonth: number[], currentMonth: number, fmt: (cents: number) => string,
): string | null {
  if (info.annualType !== "once" || info.dueMonth == null) return null;
  if (info.setAsideCents != null) return null; // a custom set-aside replaces the automatic one outright
  if (currentMonth < 1 || currentMonth > info.dueMonth) return null;
  const spentBefore = spentByMonth.slice(0, currentMonth - 1).reduce((s, v) => s + v, 0);
  if (spentBefore >= info.yearlyCents) return null; // fully paid this year
  const plan = annualYearPlan(info, spentByMonth);
  const now = plan.allocations[currentMonth - 1] ?? 0;
  const normal = annualSchedule(info.yearlyCents)[currentMonth - 1] ?? 0;
  if (now <= normal) return null;
  return `${fmt(now)} a month until ${monthNameOf(info.dueMonth)}, then ${fmt(normal)}`;
}

/** C75: the plain warning for a set-aside the person typed that will
 *  not reach the bill in time — "At $50 a month you will have $300 by
 *  June, $700 short." The figure is everything set aside from January
 *  through the due month at their amount (money already paid toward the
 *  bill came out of that same set-aside, so it counts). Null when the
 *  set-aside is automatic, when it reaches the bill, or when the bill
 *  is already fully paid. Saving is never blocked by this — it is a
 *  sentence, not a refusal. */
export function annualSetAsideWarning(
  info: AnnualInfo, spentByMonth: number[], fmt: (cents: number) => string,
): string | null {
  if (info.annualType !== "once" || info.dueMonth == null) return null;
  if (info.setAsideCents == null || info.setAsideCents <= 0) return null;
  const spentTotal = spentByMonth.reduce((s, v) => s + v, 0);
  if (spentTotal >= info.yearlyCents) return null; // already paid in full
  const plan = annualYearPlan(info, spentByMonth);
  let byDue = 0;
  for (let m = 0; m < info.dueMonth; m++) byDue += plan.allocations[m] ?? 0;
  if (byDue >= info.yearlyCents) return null;
  return `At ${fmt(info.setAsideCents)} a month you will have ${fmt(byDue)} by ${monthNameOf(info.dueMonth)}, ${fmt(info.yearlyCents - byDue)} short.`;
}

/** The automatic monthly set-aside for a paid-once category: a twelfth
 *  of the year, dollar-rounded the way a person would say it — exactly
 *  $83 for a $1,000 year, not $83.33. */
export const annualAutomaticSetAside = (yearlyCents: number): number => Math.round(yearlyCents / 1200) * 100;

export interface AnnualYearStats {
  /** Paid-once: money set aside so far and not yet spent on the bill. */
  saved: number;
  /** Paid-once: yearly − saved (what is still to go before the bill). */
  toGo: number;
  /** Actual spending this year (payments). For paid-once items this stays
   *  $0 until the bill is actually paid — set-aside is never spent. */
  spentYtd: number;
  /** Spent-through: yearly − spent this year. */
  leftForYear: number;
  /** True when a payment this year came in above the yearly amount. */
  paidOver: number;
}

/** The year's standing for one annual category, as of a month (1–12).
 *  Saved and spent are separate figures, always — never added together. */
export function annualYearStats(info: AnnualInfo, spentByMonth: number[], throughMonth: number): AnnualYearStats {
  const plan = annualYearPlan(info, spentByMonth);
  const idx = Math.min(12, Math.max(1, throughMonth)) - 1;
  const spentYtd = plan.spentYtd[idx] ?? 0;
  const savedRaw = plan.savedAtMonthEnd[idx] ?? 0;
  const saved = Math.max(0, savedRaw);
  return {
    saved,
    toGo: Math.max(0, info.yearlyCents - saved),
    spentYtd,
    leftForYear: info.yearlyCents - spentYtd,
    paidOver: Math.max(0, spentYtd - info.yearlyCents),
  };
}

/** "Found for you" (i): yearly charges spotted in transactions already in
 *  the app — the same merchant roughly 12 months apart (10–14 months) at a
 *  similar amount (within 10%). Suggests only a name, a yearly amount and a
 *  due month; nothing is added until the owner taps Add.
 *
 *  (C66) A merchant only counts as once-a-year when it NEVER charged in
 *  other months: every distinct month it charged in must sit about a year
 *  from the next (a gap whose remainder over 12 is 0, ±1 or ±2 months).
 *  A shop that charges every month — rent, a phone bill, the weekly
 *  grocery shop — always has a pair about a year apart by accident, so
 *  the pair alone proves nothing; the gaps between ALL its charges are
 *  the test. And a merchant that is already a bill, an item or an Annual
 *  category (excludeNames / excludeCategoryIds, built by the caller) is
 *  never suggested. */
export interface AnnualSuggestion {
  name: string;
  merchant: string;
  categoryId: string;
  yearlyCents: number;
  dueMonth: number;
  lastDate: string;
}

const monthIndexOf = (date: string): number =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

/** True when the gaps between a merchant's distinct charge months are
 *  all about a year (10–14 months, or a whole number of years give or
 *  take the same drift) — never a month or a quarter apart. */
export function chargesAboutYearly(dates: string[]): boolean {
  const months = [...new Set(dates.map(monthIndexOf))].sort((a, b) => a - b);
  for (let i = 1; i < months.length; i++) {
    const gap = months[i]! - months[i - 1]!;
    if (gap < 10) return false;
    const rem = gap % 12;
    if (rem > 2 && rem < 10) return false;
  }
  return true;
}

export function findAnnualSuggestions(
  txns: { date: string; merchant: string; amount: number; categoryId: string | null }[],
  excludeCategoryIds: Set<string>,
  excludeNames: Set<string> = new Set(),
): AnnualSuggestion[] {
  // Every charge a merchant ever made (money out), for the cadence test:
  // a charge in another month disqualifies the merchant even when that
  // charge itself could never be suggested.
  const allMonthsByMerchant = new Map<string, string[]>();
  for (const t of txns) {
    if (!t.merchant || t.amount <= 0) continue;
    const key = t.merchant.toLowerCase();
    allMonthsByMerchant.set(key, [...(allMonthsByMerchant.get(key) ?? []), t.date]);
  }
  const byMerchant = new Map<string, { date: string; merchant: string; amount: number; categoryId: string | null }[]>();
  for (const t of txns) {
    if (!t.merchant || t.amount <= 0 || !t.categoryId || excludeCategoryIds.has(t.categoryId)) continue;
    const key = t.merchant.toLowerCase();
    if (excludeNames.has(key)) continue;
    if (!chargesAboutYearly(allMonthsByMerchant.get(key) ?? [])) continue;
    byMerchant.set(key, [...(byMerchant.get(key) ?? []), t]);
  }
  const out: AnnualSuggestion[] = [];
  for (const rows of byMerchant.values()) {
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i]!;
        const b = sorted[j]!;
        const monthsApart = (Number(b.date.slice(0, 4)) - Number(a.date.slice(0, 4))) * 12
          + (Number(b.date.slice(5, 7)) - Number(a.date.slice(5, 7)));
        if (monthsApart < 10 || monthsApart > 14) continue;
        const similar = Math.abs(b.amount - a.amount) <= Math.max(100, a.amount * 0.1);
        if (!similar) continue;
        out.push({
          name: b.merchant,
          merchant: b.merchant,
          categoryId: b.categoryId ?? "",
          yearlyCents: Math.round(b.amount),
          dueMonth: Number(b.date.slice(5, 7)),
          lastDate: b.date,
        });
        break; // one suggestion per earlier charge is enough
      }
    }
  }
  // The most recent charge per merchant wins; biggest first.
  const byName = new Map<string, AnnualSuggestion>();
  for (const s of out.sort((a, b) => b.lastDate.localeCompare(a.lastDate))) {
    if (!byName.has(s.merchant.toLowerCase())) byName.set(s.merchant.toLowerCase(), s);
  }
  return [...byName.values()].sort((a, b) => b.yearlyCents - a.yearlyCents).slice(0, 6);
}
