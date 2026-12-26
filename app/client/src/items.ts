// Item lists inside budget categories (C33–C44, test copy only).
//
// A category's total stays exactly where it has always lived — the plan
// (or, for an Annual category, the yearly amount). Items are a breakdown
// of that total, stored on their own tab: the total is the items plus
// "Everything else", and Everything else is always worked out here,
// never stored.
//
// All functions are pure and work in whole cents, like annual.ts, so the
// automated checks (parta.test.ts) prove the exact arithmetic the
// screens show. The server actions apply the same rules against the
// snapshot (server/src/actions.ts: saveItem / removeItem).
import { annualSchedule, dueBillYearPlan, MONTH_NAMES } from "./annual";
import { formatMoney, toCents } from "./money";
import { occurrencesInMonth, parseRhythm, type Rhythm } from "./rhythm";

/** One item, as getData returns it (dollars). */
export interface ServerItem {
  itemId: string;
  categoryId: string;
  name: string;
  amount: number; // the stored amount: per month, or per year when period is "yearly"
  period: "monthly" | "yearly";
  dueMonth: number | null; // 1–12, yearly items only
  firstMonth: string; // YYYY-MM — the first month the item counts in
  lastMonth: string; // YYYY-MM, or "" while it runs on
  /** C104: the currency the amount is typed in ("" = the category's). */
  currency: string;
  /** C131: the charge comes back by itself ("Charged automatically").
   *  chargeDay is the day of the month it lands; chargeMonth (yearly
   *  items only) is the month it lands in. */
  autoCharge: boolean;
  chargeDay: number | null;
  chargeMonth: number | null;
  /** C135: the serialized rhythm spec (client/src/rhythm.ts) when the
   *  charge repeats on a rhythm the period alone cannot say. */
  rhythm: string;
}

/** One item in whole cents — the shape every function here uses. */
export interface Item {
  itemId: string;
  categoryId: string;
  name: string;
  amountCents: number; // stored amount, in cents (monthly amount, or yearly amount)
  period: "monthly" | "yearly";
  dueMonth: number | null;
  firstMonth: string;
  lastMonth: string;
  /** C104: the currency amountCents is typed in ("" = the category's). */
  currency?: string;
  /** C131: charged automatically — the charge repeats on its own. */
  autoCharge?: boolean;
  /** C131: the day of the month the charge lands (1–31). */
  chargeDay?: number | null;
  /** C131: yearly items only — the month the charge lands (1–12). */
  chargeMonth?: number | null;
  /** C135: the serialized rhythm spec, "" = the plain period rhythm. */
  rhythm?: string;
}

/** The wire shape as it actually arrives: the response types widen
 *  `period` to a plain string, so toItem takes the loose shape and
 *  narrows — anything that is not "yearly" is a monthly item. */
export interface ServerItemLike {
  itemId: string;
  categoryId: string;
  name: string;
  amount: number;
  period: string;
  dueMonth: number | null;
  firstMonth: string;
  lastMonth: string;
  currency?: string;
  autoCharge?: boolean;
  chargeDay?: number | null;
  chargeMonth?: number | null;
  rhythm?: string;
}

export const toItem = (s: ServerItemLike): Item => ({
  itemId: s.itemId,
  categoryId: s.categoryId,
  name: s.name,
  amountCents: toCents(s.amount),
  period: s.period === "yearly" ? "yearly" : "monthly",
  dueMonth: s.dueMonth ?? null,
  firstMonth: s.firstMonth,
  lastMonth: s.lastMonth ?? "",
  currency: s.currency ?? "",
  autoCharge: s.autoCharge === true,
  chargeDay: s.chargeDay ?? null,
  chargeMonth: s.chargeMonth ?? null,
  rhythm: s.rhythm ?? "",
});

export const toServerItem = (i: Item): ServerItem => ({
  itemId: i.itemId,
  categoryId: i.categoryId,
  name: i.name,
  amount: i.amountCents / 100,
  period: i.period,
  dueMonth: i.dueMonth,
  firstMonth: i.firstMonth,
  lastMonth: i.lastMonth,
  currency: i.currency ?? "",
  autoCharge: i.autoCharge === true,
  chargeDay: i.chargeDay ?? null,
  chargeMonth: i.chargeMonth ?? null,
  rhythm: i.rhythm ?? "",
});

// ---- Months ---------------------------------------------------------------

export const prevMonth = (month: string): string => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

export const nextMonth = (month: string): string => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/** Past months never change (C36): an item change may only touch the
 *  current month or a later one. */
export const itemChangeAllowed = (month: string, todayMonth: string): boolean => month >= todayMonth;

// ---- What an item counts for ----------------------------------------------

/** Whether the item is part of the category in `month` at all. The
 *  first/last months are how "just this month" vs "this and future
 *  months" is stored: a one-month change is a row that lives for one
 *  month; a change from a month on is a row that starts there. */
export const itemActiveIn = (item: Item, month: string): boolean =>
  item.firstMonth <= month && (item.lastMonth === "" || month <= item.lastMonth);

/** The items that make up a category in a month, in stored order. */
export function itemsForMonth(items: Item[], categoryId: string, month: string): Item[] {
  return items.filter((i) => i.categoryId === categoryId && itemActiveIn(i, month));
}

/** What one item counts toward a month's total. A monthly item counts
 *  its amount. A yearly item counts one twelfth, worked out by the
 *  Annual schedule (annual.ts) so the 12 months add up to EXACTLY the
 *  yearly amount, spare cents on the earliest months (C37). */
export function itemMonthlyCents(item: Item, month: string): number {
  if (!itemActiveIn(item, month)) return 0;
  if (item.period === "monthly") return item.amountCents;
  const idx = Number(month.slice(5, 7)) - 1;
  return annualSchedule(item.amountCents)[idx] ?? 0;
}

/** What one item counts toward a YEAR's total — the figure that matters
 *  in a category already in the Annual group, whose total is the yearly
 *  amount: a monthly item counts 12 times, a yearly item counts its
 *  amount once (C37). */
export function itemYearlyCents(item: Item, year: string): number {
  let total = 0;
  for (let m = 1; m <= 12; m++) {
    total += itemMonthlyCents(item, `${year}-${String(m).padStart(2, "0")}`);
  }
  return total;
}

/** The items' share of a category's total for a month, in cents. */
export function itemsTotalCents(items: Item[], categoryId: string, month: string): number {
  return itemsForMonth(items, categoryId, month)
    .reduce((s, i) => s + itemMonthlyCents(i, month), 0);
}

/** The items' share of a category's YEARLY total (Annual group). */
export function itemsYearlyTotalCents(items: Item[], categoryId: string, year: string): number {
  return items
    .filter((i) => i.categoryId === categoryId)
    .reduce((s, i) => s + itemYearlyCents(i, year), 0);
}

/** "Everything else": the part of the total no item names. Worked out,
 *  never stored (C34/C41). Hidden on screen when it is $0. */
export const everythingElseCents = (totalCents: number, itemsCents: number): number =>
  totalCents - itemsCents;

// ---- The total rules (C34/C35) ---------------------------------------------

/** The refusal for a typed total that would drop below the items (C35),
 *  word for word, or null when the total is allowed. Used for a month's
 *  total (itemsCents = the month's items) and for an Annual category's
 *  yearly total (itemsCents = the year's items) alike. */
export function totalGuardError(newTotalCents: number, itemsCents: number): string | null {
  if (newTotalCents >= itemsCents) return null;
  return `Your items already add up to ${formatMoney(itemsCents)}. Lower or remove one first.`;
}

/** The category total after an item change (C34/C35), in cents:
 *  - adding an item takes its amount from Everything else first — the
 *    total stays, and rises only by what Everything else could not
 *    cover;
 *  - changing or removing an item moves the total by the same amount,
 *    so Everything else is untouched.
 *  `totalCents`, `itemsBeforeCents` and `itemsAfterCents` are all on the
 *  same basis: a month's figures for a monthly category, a year's for an
 *  Annual category. */
export function totalAfterItemChange(args: {
  totalCents: number;
  itemsBeforeCents: number;
  itemsAfterCents: number;
  change: "add" | "edit" | "remove";
}): number {
  if (args.change === "add") return Math.max(args.totalCents, args.itemsAfterCents);
  return args.totalCents + (args.itemsAfterCents - args.itemsBeforeCents);
}

// ---- Applying a change to the list (C36) ------------------------------------
//
// One stored row per stretch of months. Saving an edit "just this month"
// splits the row around that month; "this and future months" ends the
// row the month before and starts a new one. Past months keep the rows
// they had, so they never change. The server applies these same splits
// to the sheet rows; this pure version drives the optimistic screen
// change and the checks.

export interface ItemValues {
  name: string;
  amountCents: number;
  period: "monthly" | "yearly";
  dueMonth: number | null;
  /** C104: the currency the amount is typed in ("" = the category's). */
  currency?: string;
  /** C131: charged automatically, and when it lands. */
  autoCharge?: boolean;
  chargeDay?: number | null;
  chargeMonth?: number | null;
  /** C135: the serialized rhythm spec for a non-plain rhythm. */
  rhythm?: string;
}

let localSeq = 0;
const freshId = (): string => `local-item-${Date.now()}-${++localSeq}`;

/** Adds an item, or saves an edit to one. `itemId` "" (or an id not in
 *  the list) adds. Scope "month" makes the change live for that month
 *  only; "onwards" from that month on. Returns the new list. */
export function applyItemSave(
  items: Item[],
  args: { itemId: string; categoryId: string; values: ItemValues; month: string; scope: "month" | "onwards" },
): Item[] {
  const { month, scope, values } = args;
  const orig = items.find((i) => i.itemId === args.itemId);
  if (!orig) {
    return [...items, {
      itemId: args.itemId || freshId(),
      categoryId: args.categoryId,
      ...values,
      firstMonth: month,
      lastMonth: scope === "month" ? month : "",
    }];
  }
  const edited: Item = { ...orig, ...values };
  const rest = items.filter((i) => i.itemId !== orig.itemId);
  const inPlace = items.map((i) => (i.itemId === orig.itemId ? edited : i));
  // A change before the item starts cannot be offered (the item is not
  // in that month's list); rewrite the row rather than split it.
  if (month < orig.firstMonth) return inPlace;
  if (scope === "onwards") {
    if (month === orig.firstMonth) return inPlace;
    return [
      ...rest,
      { ...orig, lastMonth: prevMonth(month) }, // the part before, old values
      { ...edited, itemId: freshId(), firstMonth: month, lastMonth: orig.lastMonth }, // from here on, new values
    ];
  }
  // Just this month: the row splits around the month.
  if (orig.firstMonth === month && orig.lastMonth === month) return inPlace;
  if (orig.firstMonth === month) {
    return [
      ...rest,
      { ...edited, lastMonth: month }, // this month keeps the id, new values
      { ...orig, itemId: freshId(), firstMonth: nextMonth(month) }, // the part after, old values
    ];
  }
  const out: Item[] = [
    ...rest,
    { ...orig, lastMonth: prevMonth(month) },
    { ...edited, itemId: freshId(), firstMonth: month, lastMonth: month },
  ];
  if (orig.lastMonth === "" || orig.lastMonth > month) {
    out.push({ ...orig, itemId: freshId(), firstMonth: nextMonth(month) });
  }
  return out;
}

/** Removes an item for one month, or from a month on. Returns the new
 *  list. (The caller pairs this with totalAfterItemChange "remove".) */
export function applyItemRemove(
  items: Item[],
  args: { itemId: string; month: string; scope: "month" | "onwards" },
): Item[] {
  const { month, scope } = args;
  const orig = items.find((i) => i.itemId === args.itemId);
  if (!orig) return items;
  if (scope === "onwards") {
    if (orig.firstMonth >= month) return items.filter((i) => i.itemId !== orig.itemId);
    return items.map((i) => (i.itemId === orig.itemId ? { ...i, lastMonth: prevMonth(month) } : i));
  }
  // Just this month.
  if (orig.firstMonth === month && orig.lastMonth === month) {
    return items.filter((i) => i.itemId !== orig.itemId);
  }
  if (orig.firstMonth === month) {
    const first = nextMonth(month);
    if (orig.lastMonth !== "" && first > orig.lastMonth) return items.filter((i) => i.itemId !== orig.itemId);
    return items.map((i) => (i.itemId === orig.itemId ? { ...i, firstMonth: first } : i));
  }
  if (orig.lastMonth === month) {
    return items.map((i) => (i.itemId === orig.itemId ? { ...i, lastMonth: prevMonth(month) } : i));
  }
  if (!itemActiveIn(orig, month)) return items;
  const out: Item[] = [];
  for (const i of items) {
    if (i.itemId !== orig.itemId) { out.push(i); continue; }
    out.push({ ...orig, lastMonth: prevMonth(month) });
    out.push({ ...orig, itemId: freshId(), firstMonth: nextMonth(month) });
  }
  return out;
}

// ---- The quick-add line (C33/C37) -------------------------------------------

const MONTH_LOOKUP: Record<string, number> = {};
MONTH_NAMES.forEach((name, i) => {
  MONTH_LOOKUP[name.toLowerCase()] = i + 1;
  MONTH_LOOKUP[name.slice(0, 3).toLowerCase()] = i + 1;
});

/** Reads one typed line — "Hulu 12", "Netflix 15.99", "Car insurance
 *  1200 a year", "Jewelry 240/yr, due August" — into an item's values.
 *  A name and an amount are all an item needs; the yearly words and a
 *  due month are optional extras. Returns null when the line cannot be
 *  read (no amount, no name, or a non-positive amount). */
export function parseItemLine(raw: string): ItemValues | null {
  let text = raw.trim().replace(/\s+/g, " ");
  if (!text) return null;
  let period: "monthly" | "yearly" = "monthly";
  let dueMonth: number | null = null;
  // C131: "Yoga 100 on the 5th" switches Charged automatically on, on
  // the 5th — the day phrase comes out before the amount is read, so
  // the day is never mistaken for the amount.
  let autoCharge = false;
  let chargeDay: number | null = null;
  let chargeMonth: number | null = null;
  const onMonthDay = /\bon\s+([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(text);
  const onDay = /\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(text) ?? /\bon\s+(\d{1,2})(?:st|nd|rd|th)\b/i.exec(text);
  if (onMonthDay && MONTH_LOOKUP[onMonthDay[1]!.toLowerCase()] != null) {
    const d = Number(onMonthDay[2]);
    if (d >= 1 && d <= 31) {
      autoCharge = true;
      chargeMonth = MONTH_LOOKUP[onMonthDay[1]!.toLowerCase()]!;
      chargeDay = d;
      text = `${text.slice(0, onMonthDay.index)} ${text.slice(onMonthDay.index + onMonthDay[0].length)}`.trim();
    }
  } else if (onDay) {
    const d = Number(onDay[1]);
    if (d >= 1 && d <= 31) {
      autoCharge = true;
      chargeDay = d;
      text = `${text.slice(0, onDay.index)} ${text.slice(onDay.index + onDay[0].length)}`.trim();
    }
  }
  const dueMatch = /\bdue\s+([A-Za-z]+|\d{1,2})\b/i.exec(text);
  if (dueMatch) {
    const token = dueMatch[1]!.toLowerCase();
    const byName = MONTH_LOOKUP[token];
    const byNum = /^\d{1,2}$/.test(token) ? Number(token) : null;
    if (byName != null) dueMonth = byName;
    else if (byNum != null && byNum >= 1 && byNum <= 12) dueMonth = byNum;
    if (dueMonth != null) text = `${text.slice(0, dueMatch.index)} ${text.slice(dueMatch.index + dueMatch[0].length)}`.trim();
  }
  if (/\b(a\s+year|per\s+year|a\s+yr|yearly|annually)\b/i.test(text) || /\/\s*(yr|year)\b/i.test(text)) {
    period = "yearly";
    text = text
      .replace(/\b(a\s+year|per\s+year|a\s+yr|yearly|annually)\b/gi, " ")
      .replace(/\/\s*(yr|year)\b/gi, " ")
      .trim();
  }
  // The amount is the last number in the line (a name may hold digits of
  // its own, like "Channel 4", earlier in the line). A comma left behind
  // by a removed "due …" ("Jewelry 240 a year, due August") is not part
  // of the line.
  text = text.replace(/[,\s]+$/, "");
  const amountMatch = /\$?\s*(\d[\d,]*\.?\d*)\s*$/.exec(text) ?? /\$(\d[\d,]*\.?\d*)/.exec(text);
  if (!amountMatch) return null;
  const amountCents = toCents(Number(amountMatch[1]!.replace(/,/g, "")));
  if (!Number.isFinite(amountCents) || amountCents <= 0) return null;
  const name = text.slice(0, amountMatch.index).replace(/[,\s]+$/, "").trim();
  if (!name) return null;
  // A yearly item charged on a named month/day keeps that month as its
  // due month too, so the forecast and the set-aside agree.
  if (period === "yearly" && chargeMonth != null && dueMonth == null) dueMonth = chargeMonth;
  return {
    name, amountCents, period, dueMonth: period === "yearly" ? dueMonth : null,
    autoCharge, chargeDay: autoCharge ? chargeDay : null,
    chargeMonth: autoCharge && period === "yearly" ? (chargeMonth ?? dueMonth) : null,
  };
}

/** How a yearly item reads under its name: "Jewelry — $240 a year, due
 *  August". Monthly items need no such line. */
export function itemCaption(item: Item): string {
  if (item.period !== "yearly") return "";
  const base = `${formatMoney(item.amountCents)} a year`;
  return item.dueMonth != null ? `${base}, due ${MONTH_NAMES[item.dueMonth - 1] ?? ""}` : base;
}

// ---- Paid ticks and price changes (C38) --------------------------------------

/** Shop names, reduced to the words that identify the shop: case,
 *  punctuation and company suffixes ("Inc", ".com") fall away. */
export function normalizeShop(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w !== "" && w !== "com" && w !== "inc" && w !== "llc" && w !== "co")
    .join(" ")
    .trim();
}

/** A CLEAR match only (C38): the names are the same shop once reduced,
 *  or one is the other plus extra words ("Amazon Prime" the item,
 *  "Amazon Prime Video" the shop). Anything looser shows nothing. */
export function shopsMatch(a: string, b: string): boolean {
  const x = normalizeShop(a);
  const y = normalizeShop(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}

export interface ItemTxn { merchant: string; amount: number; date: string } // amount: cents, money out positive

/** The payment that clearly belongs to an item among a category's
 *  purchases in one month: the matching purchases' total for the month,
 *  or null when no shop clearly matches. Purchases are filed under the
 *  category only — this never files anything under an item (C38). */
export function itemPayment(item: Item, monthTxns: ItemTxn[]): { paidCents: number; count: number } | null {
  let paidCents = 0;
  let count = 0;
  for (const t of monthTxns) {
    if (t.amount <= 0) continue;
    if (shopsMatch(item.name, t.merchant)) { paidCents += t.amount; count++; }
  }
  return count > 0 ? { paidCents, count } : null;
}

/** What was paid toward an item in each month (YYYY-MM → cents), from
 *  clear shop matches — the spending side of a yearly item's set-aside. */
export function matchedSpentByMonth(item: Item, txns: ItemTxn[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of txns) {
    if (t.amount <= 0) continue;
    if (!shopsMatch(item.name, t.merchant)) continue;
    const month = t.date.slice(0, 7);
    out.set(month, (out.get(month) ?? 0) + t.amount);
  }
  return out;
}

/** The price an item's payment is compared against in a month: the
 *  yearly amount when the payment lands in the due month at yearly
 *  scale, otherwise the monthly share. */
export function itemExpectedCents(item: Item, month: string, paidCents: number): number {
  if (item.period === "yearly" && item.dueMonth === Number(month.slice(5, 7))) {
    if (Math.abs(paidCents - item.amountCents) <= Math.abs(paidCents - itemMonthlyCents(item, month))) {
      return item.amountCents;
    }
  }
  return itemMonthlyCents(item, month);
}

// ---- Yearly items: set-aside and the forecast (C37/C39) -----------------------

/** Money set aside for a yearly item before `month`: its monthly shares
 *  from its first month up to the month before, less what was already
 *  paid toward it. Shares come from the Annual schedule, so they are the
 *  same cents the category total counts (C37). */
export function yearlySetAsideBefore(item: Item, spentByMonth: Map<string, number>, month: string): number {
  if (item.period !== "yearly") return 0;
  let aside = 0;
  let cursor = item.firstMonth;
  let guard = 0;
  while (cursor < month && guard++ < 600) {
    aside += itemMonthlyCents(item, cursor); // 0 in months the item is not running
    cursor = nextMonth(cursor);
  }
  for (const [m, cents] of spentByMonth) {
    if (m >= item.firstMonth && m < month) aside -= cents;
  }
  return Math.max(0, aside);
}

/** The set-aside that lands in a month's available money: for each
 *  yearly item whose bill is paid this month, the payment comes from
 *  the money set aside for it (up to the payment), so the category does
 *  not read as overspent (C37 — the Annual rule, applied per item). In
 *  months with no payment, nothing is added: set-aside is not spent,
 *  and it is not spendable left either. */
export function itemCarriedOffsetCents(items: Item[], categoryId: string, month: string, categoryTxns: ItemTxn[]): number {
  const monthTxns = categoryTxns.filter((t) => t.date.slice(0, 7) === month);
  let offset = 0;
  for (const item of itemsForMonth(items, categoryId, month)) {
    if (item.period !== "yearly") continue;
    const payment = itemPayment(item, monthTxns);
    if (!payment) continue;
    const aside = yearlySetAsideBefore(item, matchedSpentByMonth(item, categoryTxns), month);
    offset += Math.min(aside, payment.paidCents);
  }
  return offset;
}

/** One due-month line's own standing (C76, corrected by C123): how
 *  much of ITS bill is set aside so far, and whether it is paid. Each
 *  line's savings are its own — the spending side counts only the
 *  payments that clearly match THIS item's shop, so a payment for one
 *  line can never use up money saved for another line.
 *
 *  The set-aside itself comes from the ONE shared due-bill plan
 *  (annual.dueBillYearPlan — the same function a standalone paid-once
 *  category's plan comes from): one twelfth every month, the payment
 *  spending what was set aside, the twelfths continuing after it
 *  (C126). The old line-only maths counted flat twelfths and stopped
 *  at the due month while a standalone category ran catch-up, so the
 *  two disagreed; the shared plan makes them identical to the cent,
 *  in every month. */
export interface ItemDueState {
  /** Set aside for this line and not yet spent on it, in cents. */
  savedCents: number;
  /** Paid toward this line in its due month, in cents. */
  paidCents: number;
  /** The due month's payment covers the line's amount. */
  paid: boolean;
  dueMonth: number;
}

export function itemDueState(item: Item, txns: ItemTxn[], throughMonth: string): ItemDueState | null {
  if (item.period !== "yearly" || item.dueMonth == null) return null;
  const year = throughMonth.slice(0, 4);
  const dueMonthStr = `${year}-${String(item.dueMonth).padStart(2, "0")}`;
  const spentMap = matchedSpentByMonth(item, txns);
  const paidCents = spentMap.get(dueMonthStr) ?? 0;
  const spentByMonth = Array.from({ length: 12 }, (_, i) =>
    spentMap.get(`${year}-${String(i + 1).padStart(2, "0")}`) ?? 0);
  const plan = dueBillYearPlan(item.amountCents, item.dueMonth, spentByMonth);
  const idx = Number(throughMonth.slice(5, 7)) - 1;
  return {
    savedCents: Math.max(0, plan.savedAtMonthEnd[idx] ?? 0),
    paidCents,
    paid: paidCents >= item.amountCents && item.amountCents > 0,
    dueMonth: item.dueMonth,
  };
}

/** The recurring bill an item is the same charge as (C39): an active,
 *  non-income recurring row in the SAME category whose shop clearly
 *  matches the item's name. A linked item is counted once — the bill's
 *  own deduction covers it in the forecast, and Bills shows the bill. */
export function linkedRecurring<T extends { recurringId: string; merchant: string; categoryId: string; status: string; isIncome: boolean }>(
  item: Item, recurring: T[],
): T | null {
  return recurring.find((r) =>
    r.status === "active" && !r.isIncome && r.categoryId === item.categoryId && shopsMatch(item.name, r.merchant),
  ) ?? null;
}

// ---- Charged automatically (C131) -------------------------------------------
//
// A switched-on item is the SAME item everywhere: it stays in its own
// category in the budget, and it also stands as a recurring charge —
// in Recurring, the calendar, Coming up, the paycheck plan and the
// checking forecast (adapter.billViews builds those views from these
// helpers, so the item is stored once and counted once). An item that
// is already linked to a tracked recurring charge (linkedRecurring)
// is that charge already: the switch reads on and no second view is
// made.

const pad2 = (n: number): string => String(n).padStart(2, "0");
const daysIn = (month: string): number => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
};
const clampDay = (month: string, day: number): string =>
  `${month}-${pad2(Math.min(Math.max(1, day), daysIn(month)))}`;

/** The day a switched-on item lands in `month` (YYYY-MM-DD), or null
 *  when the item is off, not running that month, or — for a yearly
 *  item — lands in a different month. A yearly item's month is its
 *  charge month, falling back to its due month. */
export function autoChargeDateIn(item: Item, month: string): string | null {
  if (!item.autoCharge || !itemActiveIn(item, month)) return null;
  if (item.period === "yearly") {
    const cm = item.chargeMonth ?? item.dueMonth;
    if (cm == null || Number(month.slice(5, 7)) !== cm) return null;
    return clampDay(month, item.chargeDay ?? 15);
  }
  if (item.chargeDay == null) return null;
  return clampDay(month, item.chargeDay);
}

/** The charge date a switched-on item shows from `today`: this
 *  month's landing when it is still ahead (or already paid this
 *  cycle), otherwise next month's. Yearly items land on this year's
 *  date, or next year's once this year's has passed unpaid. */
export function autoChargeNextDate(item: Item, today: string): string | null {
  const month = today.slice(0, 7);
  if (item.period === "yearly") {
    const cm = item.chargeMonth ?? item.dueMonth;
    if (cm == null) return null;
    const thisYear = `${month.slice(0, 4)}-${pad2(cm)}`;
    const d = autoChargeDateIn(item, thisYear);
    if (d == null) return null;
    if (d >= today) return d;
    const nextYear = `${Number(month.slice(0, 4)) + 1}-${pad2(cm)}`;
    return itemActiveIn(item, nextYear) ? autoChargeDateIn(item, nextYear) : d;
  }
  const d = autoChargeDateIn(item, month);
  if (d == null) return null;
  if (d >= today) return d;
  const nm = nextMonth(month);
  return itemActiveIn(item, nm) ? autoChargeDateIn(item, nm) : d;
}

/** C135: the item's rhythm — its stored spec when it has one, else
 *  the plain rhythm its period and charge day/month have always
 *  meant (monthly on its charge day, yearly in its charge month). */
export function itemRhythm(item: Item): Rhythm {
  if (item.rhythm) {
    const day = item.period === "yearly" ? (item.chargeDay ?? 15) : (item.chargeDay ?? null);
    return parseRhythm(item.rhythm, day, "");
  }
  if (item.period === "yearly") {
    const cm = item.chargeMonth ?? item.dueMonth ?? 1;
    return {
      kind: "yearly", everyN: 3, unit: "months",
      day: item.chargeDay ?? 15, day2: null,
      anchor: `${new Date().getFullYear()}-${pad2(cm)}-${pad2(item.chargeDay ?? 15)}`,
      endsOn: "",
    };
  }
  return {
    kind: "monthly", everyN: 3, unit: "months",
    day: item.chargeDay ?? null, day2: null, anchor: "", endsOn: "",
  };
}

/** Every date a switched-on item lands on in `month`, on its rhythm's
 *  real calendar (C135) — a weekly item lands 4 or 5 times, a monthly
 *  item once, a yearly item once in its landing month. */
export function itemOccurrencesInMonth(item: Item, month: string): string[] {
  if (!item.autoCharge || !itemActiveIn(item, month)) return [];
  const r = itemRhythm(item);
  if (r.kind === "monthly" && r.day == null && !item.rhythm) return [];
  if ((r.kind === "weekly" || r.kind === "biweekly" || (r.kind === "everyN" && r.unit === "weeks")) && !r.anchor) return [];
  return occurrencesInMonth(r, month);
}

/** What a switched-on item charges when it lands in `month`: the
 *  monthly amount, or the full yearly amount in its landing month. */
export function autoChargeAmountCents(item: Item, month: string): number {
  if (item.period === "yearly") return autoChargeDateIn(item, month) != null ? item.amountCents : 0;
  return itemMonthlyCents(item, month);
}

export interface HoldbackEntry {
  itemId: string;
  name: string;
  categoryId: string;
  /** Cents held back — never more than the category has left. */
  cents: number;
  /** The day the charge lands this month (YYYY-MM-DD). */
  due: string;
}

/** Money promised is not free (C131 point 3): the switched-on,
 *  not-yet-paid items inside EVERYDAY categories whose charge lands
 *  this month. Each holds back its amount from "Left for everyday
 *  spending" — capped at what its category actually has left, so the
 *  holdback can never take the everyday total below what the
 *  categories hold. A paid item (a clear shop match, the same match
 *  that gives the Paid tick) holds nothing back, and neither does an
 *  item that is already a tracked recurring charge — that money is a
 *  bill, not everyday spending. Pure, in cents, so the checks prove
 *  the exact figures Home shows. */
export function promisedHoldback(args: {
  items: Item[];
  /** categoryId → kind, for every category. */
  kindById: ReadonlyMap<string, string>;
  /** categoryId → this month's purchases in that category. */
  txnsByCategory: ReadonlyMap<string, ItemTxn[]>;
  /** categoryId → cents left in that category this month. */
  leftByCategory: ReadonlyMap<string, number>;
  recurring: { recurringId: string; merchant: string; categoryId: string; status: string; isIncome: boolean }[];
  month: string;
}): { total: number; entries: HoldbackEntry[] } {
  const entries: HoldbackEntry[] = [];
  const heldByCategory = new Map<string, number>();
  for (const item of args.items) {
    if (!item.autoCharge || item.period !== "monthly") continue;
    if (args.kindById.get(item.categoryId) !== "everyday") continue;
    const due = autoChargeDateIn(item, args.month);
    if (due == null) continue;
    if (linkedRecurring(item, args.recurring)) continue;
    const monthTxns = args.txnsByCategory.get(item.categoryId) ?? [];
    if (itemPayment(item, monthTxns)) continue; // paid — counts as Spent, nothing held
    const left = Math.max(0, args.leftByCategory.get(item.categoryId) ?? 0);
    const already = heldByCategory.get(item.categoryId) ?? 0;
    const cents = Math.min(itemMonthlyCents(item, args.month), Math.max(0, left - already));
    if (cents <= 0) continue;
    heldByCategory.set(item.categoryId, already + cents);
    entries.push({ itemId: item.itemId, name: item.name, categoryId: item.categoryId, cents, due });
  }
  entries.sort((a, b) => a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
  return { total: entries.reduce((s, e) => s + e.cents, 0), entries };
}
