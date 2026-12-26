import { allTxns, annualInfoOf, billViews, convertCents, dueDateFor, incomeSources, itemsForTotals, kindOf, mainCurrencyOf, monthCategories, paydays, plannedIncomeCents, spentByMonthCents, type AppData } from "./adapter";
import { paydaysBetween } from "./paychecks";
import { summarizeMonth, toCents } from "./money";
import { addMonths } from "./say";
import { itemActiveIn, itemMonthlyCents, itemPayment, linkedRecurring, type Item } from "./items";
import { occurrencesInMonth, rhythmOfRow, stepAfter, type Rhythm } from "./rhythm";

// "Will Checking cover it?" (design Part 4.4), worked out day by day from
// today's balance. The everyday spread covers today through month-end,
// today included: the remaining Left figure already excludes everything
// spent up to now, so the first day's spread comes off today's balance.
// The invariants the design calls out:
//  - setting money aside lowers the lowest point (goal money that is set
//    aside but not moved comes off on day one, wherever the entry sits,
//    and so does goal money marked moved whose bank transfer has not
//    shown yet and could still be in flight — within the 7-day transfer
//    window (Part 4.3). Older moved-but-unmatched entries are settled
//    history: today's balance already reflects them, so they never come
//    off. Once an entry is matched to a bank transaction, the balance
//    already reflects the move and it stops coming off);
//  - planned saving that was never set aside does NOT come off;
//  - ticking a bill paid by hand does NOT raise it (a hand-ticked bill
//    stays taken off on its due day until the bank shows the payment);
//  - recording a card purchase does NOT raise it (hand-typed card
//    purchases the bank has not shown come off with the card bill).
// A bill the bank has already shown (a matching purchase in this cycle) is
// not taken off twice — that money has already left the balance.

export interface ForecastDay { date: string; balance: number }
export interface Forecast {
  accountId: string;
  accountName: string;
  startBalance: number;
  days: ForecastDay[];
  lowest: number;
  lowestDate: string;
  endBalance: number;
}

const cents = (dollars: number) => toCents(dollars);

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function monthEnd(month: string): string {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return `${y}-${String(m).padStart(2, "0")}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}

/** The account people spend from: a checking account if there is one, else
 *  the first counted bank account with a balance. */
export function spendingAccount(data: AppData) {
  const active = data.accounts.filter((a) => a.active && a.currentBalance != null);
  return (
    active.find((a) => /checking/i.test(`${a.name} ${a.acctType}`)) ??
    active.find((a) => a.kind === "bank") ??
    active[0] ??
    null
  );
}

/** Has the bank already shown this bill's payment in the current cycle? */
function bankShowsPayment(data: AppData, bill: { name: string; categoryId: string; amount: number }, cycleStart: string, today: string): boolean {
  return data.transactions.some((t) =>
    !t.deletedAt && t.date >= cycleStart && t.date <= today &&
    (t.categoryId === bill.categoryId || t.merchant.toLowerCase() === bill.name.toLowerCase()) &&
    Math.abs(cents(t.amount) - bill.amount) < 100,
  );
}

export function checkingForecast(data: AppData, today: string): Forecast | null {
  const account = spendingAccount(data);
  if (!account || account.currentBalance == null) return null;
  const month = today.slice(0, 7);
  const end = monthEnd(month);
  const txns = allTxns(data);
  const summary = summarizeMonth(monthCategories(data, month, txns), txns, plannedIncomeCents(data, month), month, today);

  // Off on day one: goal money that is set aside but not moved — wherever
  // the entry sits (Part 4.4 step 4). The bank move originates from
  // Checking, so a set-aside entry on any account (the goal's Savings
  // account, say) still comes off Checking, regardless of its date: that
  // money is still in the account and committed to leave. Goal money
  // marked moved whose bank transfer has not shown yet (no matching
  // transaction recorded) comes off only while its transfer could still
  // be in flight — the 7-day transfer-matching window (Part 4.3):
  // today − 7 days <= entry date. Older moved-but-unmatched entries are
  // settled history whose transfers are already reflected in today's
  // balance, so deducting them would double-count them. Once a moved
  // entry is matched to a bank transaction, it stops coming off — the
  // balance that arrives with that transaction already reflects the
  // move. Planned saving that was never set aside does not come off at
  // all.
  const movedWindowStart = addDays(today, -7);
  const setAside = data.goalEntries
    .filter((e) =>
      e.state === "set_aside" ||
      (e.state === "moved" && !(e.matchTxnId ?? "").trim() && e.date >= movedWindowStart),
    )
    .reduce((s, e) => s + cents(e.amount), 0);

  // Bills off on their due days. Hand-ticked bills stay off (billViews
  // marks them paid, and we take them off anyway); only a payment the bank
  // already shows is skipped, because the balance already reflects it.
  const cycleStart = `${month}-01`;
  const billOff = new Map<string, number>();
  const seenBillIds = new Set<string>();
  // C131: money a switched-on item takes on its due day is not ALSO
  // spread as everyday spending — the item's amount comes out of the
  // spread base, so the charge is counted once, on its day.
  let itemSpreadOff = 0;
  for (const bill of billViews(data, today)) {
    // C135: a charge lands on EVERY date its rhythm gives this month —
    // a weekly charge comes off 4 or 5 times, a two-week charge 2 or
    // 3 — never on a monthly average. A plain monthly charge lands
    // exactly once, on its due day, as before.
    const landings = bill.rhythm && bill.rhythm.kind !== "monthly"
      ? occurrencesInMonth(bill.rhythm, month)
      : [bill.due];
    const dueLandings = landings.filter((d) => d >= today && d <= end);
    if (dueLandings.length === 0) continue;
    if (bankShowsPayment(data, bill, cycleStart, today)) continue;
    for (const d of dueLandings) billOff.set(d, (billOff.get(d) ?? 0) + bill.amount);
    seenBillIds.add(bill.id);
    // C141: the same once-only rule covers a tracked bill whose
    // category is an Everyday one (the Gym charge now sits in
    // Fitness): its amount is inside the everyday budget, so it comes
    // out of the spread base and lands once, on its due day.
    const billCat = data.categories.find((c) => c.categoryId === bill.categoryId);
    if (billCat && kindOf(billCat) === "everyday") itemSpreadOff += bill.amount * dueLandings.length;
  }
  // A bill ticked paid by hand (paid_txn_id "manual:…") stays taken off on
  // its due day until the bank shows the payment (Part 4.4 step 1) — even
  // when an older save already advanced its next due date out of this
  // month, which is how the tick used to raise the forecast. A bill paid
  // through a matching bank transaction (any other paid_txn_id) is not
  // reconstructed: the bank showing the payment is what ends the deduction.
  for (const r of data.recurring) {
    if (r.status !== "active" || r.isIncome) continue;
    if (!r.paidTxnId.startsWith("manual:")) continue;
    // C135: this reconstruction is the monthly reading; a charge on
    // another rhythm is already landed by the billViews loop above.
    if (rhythmOfRow(r).kind !== "monthly") continue;
    if (seenBillIds.has(r.recurringId) || r.dueDay == null) continue;
    const due = dueDateFor(cycleStart, r.dueDay);
    if (due < today || due > end) continue;
    const bill = { name: r.merchant, categoryId: r.categoryId, amount: cents(Math.abs(r.typicalAmount)) };
    if (bankShowsPayment(data, bill, cycleStart, today)) continue;
    billOff.set(due, (billOff.get(due) ?? 0) + bill.amount);
    seenBillIds.add(r.recurringId);
  }

  // Annual paid-once bills (g): the FULL yearly bill leaves Checking in
  // its due month — not the monthly set-aside, which is only a budget
  // assignment and never moves bank money. Due day: the 15th of the due
  // month, or today when that has already passed. A bill the bank already
  // shows paid this month is not taken off twice.
  const annualOff = new Map<string, number>();
  for (const ded of annualForecastDeductions(data, month, today)) {
    annualOff.set(ded.date, (annualOff.get(ded.date) ?? 0) + ded.amount);
  }
  // Yearly items with a due month (C37) land the same way: the full
  // bill in its due month. An item that is also a tracked bill is
  // counted once — the bill above covers it (C39).
  for (const ded of itemForecastDeductions(data, month, today)) {
    annualOff.set(ded.date, (annualOff.get(ded.date) ?? 0) + ded.amount);
  }

  // Card bills off on their due days, plus hand-typed card purchases the
  // bank has not shown yet (they are not in the card's balance).
  const cardOff = new Map<string, number>();
  for (const card of data.accounts) {
    const isCard = card.kind === "debt" && /credit|card/i.test(`${card.name} ${card.acctType}`);
    if (!isCard || card.currentBalance == null) continue;
    const dueDay = card.dueDay ?? 28;
    const [y = 1970, m = 1] = month.split("-").map(Number);
    const due = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(dueDay, new Date(y, m, 0).getDate())).padStart(2, "0")}`;
    if (due < today || due > end) continue;
    const statement = Math.abs(cents(card.currentBalance));
    const byHand = data.transactions
      .filter((t) => t.accountId === card.accountId && t.source === "manual" && !t.deletedAt && t.date <= today && t.amount > 0)
      .reduce((s, t) => s + cents(t.amount), 0);
    cardOff.set(due, (cardOff.get(due) ?? 0) + statement + byHand);
  }

  // What is left of the everyday budget, spread over the rest of the month.
  // The one shared "Left for everyday spending" figure (Part 4.4 step 3):
  // budgets − spending including unsorted, NETTED across lines — an
  // overspent line eats into the others. Summing each line's positive left
  // instead double-counted every overspent line.
  const everydayLeft = Math.max(0, summary.leftToSpend - itemSpreadOff);
  const daysLeft = Math.max(1, summary.daysLeft);
  const perDay = Math.floor(everydayLeft / daysLeft);

  const paychecks = new Map<string, number>();
  // C99: when income sources are set up, the forecast uses their REAL
  // payday dates — every paycheck, the third one in a month included.
  // (The money really arriving, not the budget's counted figure.)
  const sources = incomeSources(data);
  if (sources.length > 0) {
    for (const s of sources) {
      for (const p of paydaysBetween(s, today, end)) paychecks.set(p.date, (paychecks.get(p.date) ?? 0) + p.takeHomeCents);
    }
  } else {
    for (const p of paydays(data, today, end)) paychecks.set(p.date, (paychecks.get(p.date) ?? 0) + p.amount);
  }

  // The spread deducts on every remaining day including today
  // (daysLeft is today-inclusive), so today's share comes off day one.
  // Bills, card bills and paychecks keep their existing due-day timing:
  // only the everyday spread lands today.
  let balance = cents(account.currentBalance) - setAside - perDay - (annualOff.get(today) ?? 0);
  const days: ForecastDay[] = [{ date: today, balance }];
  let lowest = balance;
  let lowestDate = today;
  for (let d = addDays(today, 1); d <= end; d = addDays(d, 1)) {
    balance -= billOff.get(d) ?? 0;
    balance -= cardOff.get(d) ?? 0;
    balance -= annualOff.get(d) ?? 0;
    balance -= perDay;
    balance += paychecks.get(d) ?? 0;
    days.push({ date: d, balance });
    if (balance < lowest) { lowest = balance; lowestDate = d; }
  }
  return {
    accountId: account.accountId,
    accountName: account.name,
    startBalance: cents(account.currentBalance),
    days, lowest, lowestDate,
    endBalance: days[days.length - 1]?.balance ?? balance,
  };
}

/** The annual paid-once deductions for one month (g): one entry per
 *  paid-once Annual category whose due month is this month and whose bill
 *  has not already been paid this month — the FULL yearly amount, dated
 *  the 15th of the month (or `notBefore` when that day has passed).
 *  Exported so the checks can prove the forecast rule directly. */
export function annualForecastDeductions(
  data: AppData, month: string, notBefore?: string,
): { date: string; amount: number; categoryId: string; name: string }[] {
  const monthNum = Number(month.slice(5, 7));
  const txns = allTxns(data);
  const out: { date: string; amount: number; categoryId: string; name: string }[] = [];
  for (const cat of data.categories) {
    if (!cat.active) continue;
    const info = annualInfoOf(cat);
    if (!info || info.annualType !== "once" || info.dueMonth !== monthNum) continue;
    const spent = spentByMonthCents(data, cat.categoryId, month.slice(0, 4), txns);
    if ((spent[monthNum - 1] ?? 0) > 0) continue; // already paid this month
    const end = monthEnd(month);
    let date = `${month}-15`;
    if (date > end) date = end;
    if (notBefore && date < notBefore) date = notBefore;
    if (date > end) continue;
    out.push({ date, amount: info.yearlyCents, categoryId: cat.categoryId, name: cat.name });
  }
  return out;
}

/** Whether a yearly item's due-month bill is already covered by its
 *  category's own forecast treatment (C76): a paid-once Annual category
 *  takes its FULL yearly amount off in its own due month, so an item
 *  due that same month is inside that figure. Any other item in an
 *  Annual category — a different due month, or a spent-through
 *  category whose plan only spreads — lands in its own month here. */
function itemCoveredByCategory(data: AppData, item: Item): boolean {
  const cat = data.categories.find((c) => c.categoryId === item.categoryId);
  if (!cat) return true;
  const info = annualInfoOf(cat);
  if (!info) return false;
  return info.annualType === "once" && info.dueMonth === item.dueMonth;
}

/** The yearly-item deductions for one month (C37): one entry per
 *  yearly item whose due month is this month — the FULL yearly amount,
 *  dated the 15th (or `notBefore` when that day has passed). Skipped
 *  when the item is also a tracked bill (counted once, C39), when the
 *  bank already shows the payment this month, or when a paid-once
 *  category's own deduction already covers that month (C76).
 *  shareCents is the month's twelfth, which callers that already spread
 *  the category's plan (forecast12Months) net off. */
export function itemForecastDeductions(
  data: AppData, month: string, notBefore?: string,
): { date: string; amount: number; shareCents: number; categoryId: string; name: string }[] {
  const monthNum = Number(month.slice(5, 7));
  const items = itemsForTotals(data, month, mainCurrencyOf(data));
  if (items.length === 0) return [];
  const out: { date: string; amount: number; shareCents: number; categoryId: string; name: string }[] = [];
  for (const item of items) {
    if (item.period !== "yearly" || item.dueMonth !== monthNum) continue;
    if (!itemActiveIn(item, month)) continue;
    const cat = data.categories.find((c) => c.categoryId === item.categoryId);
    if (!cat || !cat.active || itemCoveredByCategory(data, item)) continue;
    if (linkedRecurring(item, data.recurring)) continue;
    const monthTxns = data.transactions
      .filter((t) => t.categoryId === item.categoryId && t.date.slice(0, 7) === month && !t.deletedAt)
      .map((t) => ({ merchant: t.merchant, amount: toCents(t.amount), date: t.date }));
    if (itemPayment(item, monthTxns)) continue; // the bank already shows it paid
    const end = monthEnd(month);
    let date = `${month}-15`;
    if (date > end) date = end;
    if (notBefore && date < notBefore) date = notBefore;
    if (date > end) continue;
    out.push({ date, amount: item.amountCents, shareCents: itemMonthlyCents(item, month), categoryId: item.categoryId, name: item.name });
  }
  return out;
}

/** The twelfths of due-month yearly items inside one month's plan
 *  spread: money the plan counts monthly but the bank only pays once,
 *  in the due month. Mirrors itemForecastDeductions' skips (bill-linked
 *  items, and items a paid-once category's own deduction covers, are
 *  counted their own way). Items inside spent-through Annual
 *  categories count here too (C76): their shares sit inside the Annual
 *  spread, so they come out of it the same way. */
function yearlyItemShares(data: AppData, month: string): number {
  const items = itemsForTotals(data, month, mainCurrencyOf(data));
  let sum = 0;
  for (const item of items) {
    if (item.period !== "yearly" || item.dueMonth == null) continue;
    if (!itemActiveIn(item, month)) continue;
    const cat = data.categories.find((c) => c.categoryId === item.categoryId);
    if (!cat || !cat.active || itemCoveredByCategory(data, item)) continue;
    // A paid-once category's money is never in a monthly spread (its
    // full bill lands in its due month), so its items' shares are not
    // in the spread either — nothing to net off here.
    const info = annualInfoOf(cat);
    if (info && info.annualType === "once") continue;
    if (linkedRecurring(item, data.recurring)) continue;
    sum += itemMonthlyCents(item, month);
  }
  return sum;
}

export interface MonthLow { month: string; lowest: number; lowestDate: string; endBalance: number }

/** The 12-month version: each month's plan run forward from the forecast's
 *  end balance — bills on their due days, everyday spread over the month,
 *  non-monthly in its month, saving out, planned income in. An extra
 *  one-off spend can be taken off from a chosen month on (what-if). */
export function forecast12Months(data: AppData, today: string, whatIf?: { month: string; cents: number }): MonthLow[] {
  const first = checkingForecast(data, today);
  if (!first) return [];
  const out: MonthLow[] = [{ month: today.slice(0, 7), lowest: first.lowest, lowestDate: first.lowestDate, endBalance: first.endBalance }];
  let balance = first.endBalance;
  const txns = allTxns(data);
  for (let i = 1; i < 12; i++) {
    const month = addMonths(today.slice(0, 7), i);
    const cats = monthCategories(data, month, txns);
    const byKind = (kind: string) => cats.filter((c) => c.kind === kind).reduce((s, c) => s + c.planned + c.carried, 0);
    const billsTotal = byKind("bill");
    const everydayTotal = byKind("everyday");
    const nonMonthlyTotal = byKind("irregular");
    const savingTotal = byKind("saving");
    // Annual: spent-through items spread like everyday spending (their
    // derived monthly amount); paid-once items take the FULL yearly bill
    // off mid-month in their due month instead of any monthly amount.
    const annualThroughTotal = cats.filter((c) => c.kind === "annual" && c.annualType === "through").reduce((s, c) => s + c.planned, 0);
    const annualOnceDue = annualForecastDeductions(data, month).reduce((s, d) => s + d.amount, 0);
    // Yearly items with a due month (C37): their twelfths come OUT of
    // the spread below (the money stays in the bank until the bill) and
    // the full bill lands mid-month instead — the year's total is the
    // same either way, only the timing moves.
    const itemDue = itemForecastDeductions(data, month).reduce((s, d) => s + d.amount, 0);
    const itemShares = yearlyItemShares(data, month);
    const income = plannedIncomeCents(data, month);
    const end = monthEnd(month);
    const daysInMonth = Number(end.slice(8, 10));
    // C96/C99: an extra paycheck kept separate with NO place given is
    // not in the budget's income, but the money really arrives in the
    // bank on its real date — the forecast counts it there. A placed
    // extra (C120: any place — budget, goal or category) is already
    // inside the month's income through monthIncome, so counting its
    // arrival here too would count it twice. (Under "add" it is
    // already inside the month's income; under "spread" the year's
    // total is the same, only the budget's timing differs.)
    const extraArrivals = new Map<string, number>();
    for (const s of incomeSources(data)) {
      if (s.extraMode !== "separate") continue;
      for (const p of paydaysBetween(s, `${month}-01`, end)) {
        if (!p.isExtra || s.placements[p.date]) continue;
        extraArrivals.set(p.date, (extraArrivals.get(p.date) ?? 0) + p.takeHomeCents);
      }
    }
    // Bills land through the month (due days vary); spreading them evenly
    // by day is the careful approximation at this distance, with the
    // month's non-monthly amount taken off mid-month.
    const dailyOut = Math.floor((billsTotal - itemShares + everydayTotal + savingTotal + annualThroughTotal) / daysInMonth);
    let lowest = balance;
    let lowestDate = `${month}-01`;
    let running = balance;
    for (let day = 1; day <= daysInMonth; day++) {
      const date = `${month}-${String(day).padStart(2, "0")}`;
      running -= dailyOut;
      running += extraArrivals.get(date) ?? 0;
      if (day === 15) running -= nonMonthlyTotal + annualOnceDue + itemDue;
      if (whatIf && month >= whatIf.month && day === 1) running -= whatIf.cents;
      // Planned income is added mid-month and at month end, like paydays.
      if (day === 15) running += Math.floor(income / 2);
      if (day === daysInMonth) running += income - Math.floor(income / 2);
      if (running < lowest) { lowest = running; lowestDate = date; }
    }
    balance = running;
    out.push({ month, lowest, lowestDate, endBalance: balance });
  }
  return out;
}

export interface PaycheckGroup { date: string; name: string; amount: number; bills: { name: string; amount: number; due: string; categoryName?: string }[]; billsTotal: number }

/** Step a due date one cycle forward, on the charge's own rhythm
 *  (C135): a weekly charge steps a week, twice-a-month steps to its
 *  other day, a plain monthly charge steps a month as before. */
function stepDue(due: string, cadence: string, rhythm?: Rhythm): string {
  if (rhythm) {
    const next = stepAfter(rhythm, due);
    if (next) return next;
  }
  const step: Record<string, number> = { weekly: 7, biweekly: 14 };
  const d = new Date(`${due}T12:00:00Z`);
  if (step[cadence]) d.setUTCDate(d.getUTCDate() + step[cadence]!);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

/** Which paycheck pays what — bills only, and it says so. The plan runs
 *  from the start of the month through the end of the next month, so the
 *  turn of the month is planned too: bills due early next month fall to
 *  this month's last paycheck, and the next month's bills fall to its
 *  paychecks (the 15th included — a payday is never skipped). Each bill
 *  goes to the last paycheck on or before its due day (or the first
 *  paycheck in the window when the bill comes first). A bill whose cycle
 *  comes round again inside the window appears at both due dates. */
export function paycheckPaysWhat(data: AppData, month: string, today: string): PaycheckGroup[] {
  const start = `${month}-01`;
  const end = monthEnd(addMonths(month, 1));
  const checks = paydays(data, start, end);
  const bills: { name: string; amount: number; due: string; categoryName?: string }[] = [];
  for (const b of billViews(data, today)) {
    let guard = 0;
    for (let due = b.due; due <= end && guard++ < 40; due = stepDue(due, b.cadence, b.rhythm)) {
      if (due >= start) bills.push({ name: b.name, amount: b.amount, due, categoryName: b.isItem ? b.categoryName : undefined });
      if (!b.cadence) break;
    }
  }
  bills.sort((a, b) => a.due.localeCompare(b.due));
  const groups: PaycheckGroup[] = checks.map((c) => ({ date: c.date, name: c.name, amount: c.amount, bills: [], billsTotal: 0 }));
  for (const bill of bills) {
    let group = groups.filter((g) => g.date <= bill.due).at(-1) ?? groups[0];
    if (!group) {
      group = { date: bill.due, name: "Before the first paycheck", amount: 0, bills: [], billsTotal: 0 };
      groups.unshift(group);
    }
    group.bills.push({ name: bill.name, amount: bill.amount, due: bill.due, categoryName: bill.categoryName });
    group.billsTotal += bill.amount;
  }
  return groups;
}

/** Foreign-currency account detail: how much of the change is the account
 *  growing, and how much is the rate moving (Part 4.6). */
export function fxSplit(data: AppData, accountId: string, month: string): { growthMain: number; rateEffect: number } | null {
  const account = data.accounts.find((a) => a.accountId === accountId);
  if (!account || account.currentBalance == null) return null;
  const snaps = data.balanceSnapshots.filter((s) => s.accountId === accountId).sort((a, b) => a.date.localeCompare(b.date));
  const prevMonth = addMonths(month, -1);
  const prev = [...snaps].reverse().find((s) => s.date.slice(0, 7) === prevMonth) ?? snaps[0];
  if (!prev) return null;
  const nowMain = convertCents(data, cents(account.currentBalance), account.currency, month);
  const thenAtOldRate = convertCents(data, cents(prev.balance), account.currency, prevMonth);
  const thenAtNewRate = convertCents(data, cents(prev.balance), account.currency, month);
  // No rate for one of the months: the split cannot be made honestly.
  if (nowMain == null || thenAtOldRate == null || thenAtNewRate == null) return null;
  return { growthMain: nowMain - thenAtNewRate, rateEffect: thenAtNewRate - thenAtOldRate };
}
