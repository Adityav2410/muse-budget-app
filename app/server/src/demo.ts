// Demo mode — THIS TEST COPY ONLY (budget-final-design-test).
//
// While DEMO_MODE is on, the app runs entirely on the made-up household
// (Alex and Sam) from client/src/assets/made-up-household.json: getBootstrap
// reports a configured budget and getData returns a dataset synthesized from
// that JSON alone, for ANY caller — including one with no signed-in
// identity — so the screens can be photographed and shared safely. No
// workbook is read, no real household data is reachable, and every write
// action refuses (see assertNotDemo and its use in actions.ts).
//
// Demo mode is an overlay, not a replacement: the deployment config and the
// seeded-workbook binding underneath are untouched, and no refresh runs.
// Flip DEMO_MODE to false and rebuild to restore the seeded-workbook
// behavior exactly, identity guard included.

import fixtureJson from "../../client/src/assets/made-up-household.json" with { type: "json" };
import { DEMO_INCOME_SOURCES, INDIA_DEMO_SOURCE } from "../../client/src/paychecks";

export const DEMO_MODE = true;

export const DEMO_MESSAGE =
  "This is a demo with made-up numbers, so nothing can be changed or saved here.";

/** Every write/edit path calls this first while demo mode is on. With the
 *  flag off it is a no-op and behavior is exactly as before. */
export function assertNotDemo(): void {
  if (DEMO_MODE) throw new Error(DEMO_MESSAGE);
}

// ---------------------------------------------------------------------------
// The fixture, typed
// ---------------------------------------------------------------------------

interface FixtureAccount { name: string; from: string; kind: string; currency: string; balance: number; due?: string }
interface FixtureBill { name: string; amount: number; due_day: number; paid: boolean }
interface FixtureGoal { name: string; target: number; by: string; saved: number; monthly: number; set_aside_in_december: number; kept_in: string }
interface FixtureLine { line: string; months: number[]; year: number }
interface FixtureTxn { date: string; shop: string; amount: number; category: string | null; account: string; transfer: boolean; pending?: boolean }
interface FixtureOwed { name: string; kind: string; for: string; amount: number; due: string }
interface Fixture {
  today: string;
  currency: string;
  people: string[];
  paycheck: number;
  accounts: FixtureAccount[];
  rupees_to_1_dollar: number;
  bills: FixtureBill[];
  goals: FixtureGoal[];
  owed_to_you: FixtureOwed[];
  plan_2026: FixtureLine[];
  actual_2026: FixtureLine[];
  december_transactions: FixtureTxn[];
}

const fixture = fixtureJson as unknown as Fixture;

export const demoToday = (): string => fixture.today;

// ---------------------------------------------------------------------------
// Ids and lookups
// ---------------------------------------------------------------------------

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const catId = (name: string): string => `cat_${slug(name)}`;
const acctId = (name: string): string => `acct_${slug(name)}`;
const goalId = (name: string): string => `goal_${slug(name)}`;

const planOf = new Map(fixture.plan_2026.map((l) => [l.line, l]));
const actualOf = new Map(fixture.actual_2026.map((l) => [l.line, l]));
/** Flat monthly plan amounts for the demo-only categories the fixture
 *  has no lines for (C42): Subscriptions $100, Insurance $85. (C123:
 *  Subscriptions was $140; lowering this one made-up budget by $40 a
 *  month brings December's Left to assign from −$34.33 to +$5.67, so
 *  the demo starts slightly above zero again. Its items are $90, so
 *  "Everything else" is now $10.) */
const EXTRA_PLAN_MONTHLY: Record<string, number> = { Subscriptions: 100, Insurance: 85, Fitness: 130 };
const planMonths = (line: string): number[] =>
  planOf.get(line)?.months ?? (EXTRA_PLAN_MONTHLY[line] != null ? Array(12).fill(EXTRA_PLAN_MONTHLY[line]!) : []);
const actualMonths = (line: string): number[] => actualOf.get(line)?.months ?? [];
/** The fixture line a demo category's money comes from, where the
 *  C141 mapping renamed it: Restaurants reads the fixture's "Dining
 *  out" line, Household supplies its "Household" line, Fitness its
 *  "Gym" line (plus the $130 the demo-only Fitness category always
 *  carried), and the old "Kids" line splits into Childcare (a flat
 *  $250 a month of the plan, capped at the month's Kids plan) and
 *  Baby and kids supplies (the rest). Sums are preserved month by
 *  month, so every total the fixture pins stays the same. */
const FIXTURE_LINE_OF: Record<string, string> = {
  "Restaurants": "Dining out", "Household supplies": "Household", "Fitness": "Gym", "Baby and kids supplies": "Kids",
};
const planMonthsFor = (name: string): number[] => {
  if (name === "Fitness") return planMonths("Gym").map((v) => v + (EXTRA_PLAN_MONTHLY["Fitness"] ?? 0));
  if (name === "Childcare") return planMonths("Kids").map((v) => Math.min(250, v));
  if (name === "Baby and kids supplies") return planMonths("Kids").map((v) => v - Math.min(250, v));
  return planMonths(FIXTURE_LINE_OF[name] ?? name);
};
const actualMonthsFor = (name: string): number[] => actualMonths(FIXTURE_LINE_OF[name] ?? name);
const MONTHS_2026 = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

interface CatSpec { grp: string; type: string; kind: string; budgetType: string; rollover: boolean; group: string }

const CAT_SPECS: Record<string, CatSpec> = {
  "Alex": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, group: "income" },
  "Sam": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, group: "income" },
  "Stock sold": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, group: "income" },
  "Card points": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, group: "income" },
  "Refunds": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, group: "income" },
  "Rent": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "housing" },
  "Internet": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "bills" },
  "Phone": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "bills" },
  // Item lists (C42): two bill categories whose totals are broken into
  // named items in the demo dataset (see DEMO_ITEMS below). Their plan
  // is a flat monthly amount (EXTRA_PLAN_MONTHLY). At C42's amounts
  // ($140 + $85) December's left-to-assign became $10.67 and the Bills
  // group total $2,816; C122's Car costs then took December to −$34.33,
  // and C123 lowered Subscriptions to $100, so December's Left to
  // assign is now +$5.67 and the Bills group total is $2,776.
  "Subscriptions": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "bills" },
  "Insurance": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "housing" },
  "Groceries": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, group: "food" },
  "Restaurants": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, group: "food" },
  "Baby and kids supplies": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, group: "kids" },
  "Childcare": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "kids" },
  "Household supplies": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, group: "shopping" },
  // C141: Gym (a Monthly bill, $45) and Fitness (Everyday, $130 with
  // the Yoga and Stretch band items) become ONE category, Fitness —
  // Everyday, in Health and personal, planned at the two plans added
  // ($175 a month). The Gym charge itself stays a tracked recurring
  // charge (merchant "Gym", due the 28th) pointing at Fitness, and
  // the forecast takes it out of the everyday spread like a switched-
  // on item, so it is counted once, on its day. December's assigned
  // and spent do not move; what moves is only which TYPE each dollar
  // sits under (Bills loses $45 of plan, Everyday gains it, Childcare
  // takes $250 of the old Kids plan into Monthly bills).
  "Fitness": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, group: "health" },
  // Non-monthly categories stand month by month here (no rollover): with
  // rollover on, Car repairs' earlier overspend would carry into December
  // and eat into the everyday figure, and the fixture's December numbers
  // ($385 left) are worked out without that carry.
  "Travel": { grp: "Non-monthly", type: "expense", kind: "irregular", budgetType: "non_monthly", rollover: false, group: "travel" },
  "Clothes": { grp: "Non-monthly", type: "expense", kind: "irregular", budgetType: "non_monthly", rollover: false, group: "shopping" },
  "Car repairs": { grp: "Non-monthly", type: "expense", kind: "irregular", budgetType: "non_monthly", rollover: false, group: "car" },
  "Car costs": { grp: "Annual", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, group: "car" },
  "The house": { grp: "Saving", type: "expense", kind: "saving", budgetType: "monthly", rollover: false, group: "saving" },
  "Family trip": { grp: "Saving", type: "expense", kind: "saving", budgetType: "monthly", rollover: false, group: "saving" },
  "Transfer": { grp: "Transfers", type: "transfer", kind: "transfer", budgetType: "monthly", rollover: false, group: "outside" },
};
/** Annual (phase 3) demo examples. Clothes is reclassified: its fixture
 *  plan is a flat $50 a month, $600 a year, so as a spent-through annual
 *  category its derived monthly amount is exactly $50 — no demo total
 *  moves. Car costs (C122, the C117 point-4 example) is the other: a
 *  spent-through category of $1,540 a year whose three items each carry
 *  their own due month — Car insurance $1,000 a year due June,
 *  Registration $300 a year due March, Car wash $20 a month (the items
 *  live in DEMO_ITEMS). It replaces the paid-once "Car insurance"
 *  category outright — the old $1,000 payment moved into it, so nothing
 *  is counted twice. December's allocation becomes $128.33 (was
 *  $83.33), so December's left-to-assign moves by −$45.00; the merged
 *  group's year total becomes $5,310 (was $4,770) and, with no
 *  paid-once categories left, the "saved for next year's bills" line
 *  becomes $0 (was $499.98). */
const ANNUAL_SPECS: Record<string, { annualType: "once" | "through"; yearlyAmount: number; dueMonth: number | null }> = {
  "Clothes": { annualType: "through", yearlyAmount: 600, dueMonth: null },
  "Car costs": { annualType: "through", yearlyAmount: 1540, dueMonth: null },
};
const CAT_ORDER = Object.keys(CAT_SPECS);
const INCOME_LINES = ["Alex", "Sam", "Stock sold", "Card points", "Refunds"];
const BILL_DUE_DAY: Record<string, number> = { Rent: 1, Internet: 12, Phone: 26, Gym: 28 };
const EVERYDAY_MERCHANT: Record<string, string> = {
  Groceries: "Fresh Fields Market", "Restaurants": "Harbor Kitchen", "Baby and kids supplies": "Toy Shop", "Household supplies": "Maple Hardware",
};
const IRREGULAR_MERCHANT: Record<string, string> = {
  Travel: "Travel booking", Clothes: "Clothes shop", "Car repairs": "Auto shop",
};

// ---------------------------------------------------------------------------
// Transactions: December's own list from the fixture, verbatim; the other
// months of 2026 synthesized one row per category from the fixture's
// actual_2026 totals, so every month's numbers come out the same as the
// fixture's. Saving lines are not transactions — they are goal entries.
// ---------------------------------------------------------------------------

interface DemoTxn {
  txnId: string; date: string; month: string; accountId: string; accountName: string;
  merchant: string; description: string; amount: number; category: string; categoryId: string;
  grp: string; categorySource: string; isTransfer: boolean; transferPairId: string;
  excludeFromReports: boolean; needsReview: boolean; reviewReason: string; note: string;
  tags: string; reviewed: boolean; pending: boolean; paidFromGoalId: string;
  importId: string; splitParentId: string; isSplitChild: boolean; source: string;
  confirmedBy: string; deletedAt: string;
}

/** The C141 mapping for the fixture's December rows, which carry the
 *  old names: Dining out becomes Restaurants, Household becomes
 *  Household supplies, and Kids splits by shop — the Toy Shop is Baby
 *  and kids supplies; Paper and Pencil (school things) is Childcare. */
const DECEMBER_CATEGORY_OF: Record<string, string> = { "Dining out": "Restaurants", "Household": "Household supplies" };
function decemberCategoryOf(category: string | undefined, shop: string): string {
  if (!category) return "";
  if (category === "Kids") return shop === "Paper and Pencil" ? "Childcare" : "Baby and kids supplies";
  return DECEMBER_CATEGORY_OF[category] ?? category;
}

function buildTransactions(): { txns: DemoTxn[]; transferTxnId: string; billTxnId: Map<string, string> } {
  const txns: DemoTxn[] = [];
  let n = 0;
  const push = (t: Omit<DemoTxn, "txnId" | "month" | "description" | "grp" | "categorySource" | "transferPairId" | "excludeFromReports" | "note" | "tags" | "paidFromGoalId" | "importId" | "splitParentId" | "isSplitChild" | "source" | "confirmedBy" | "deletedAt"> & Partial<DemoTxn>): DemoTxn => {
    n += 1;
    const row: DemoTxn = {
      description: t.merchant, grp: "", categorySource: t.categoryId ? "fixture" : "", transferPairId: "",
      excludeFromReports: false, note: "", tags: "", paidFromGoalId: "", importId: "", splitParentId: "",
      isSplitChild: false, source: "bank", confirmedBy: "", deletedAt: "",
      ...t,
      txnId: `demo_txn_${n}`,
      month: t.date.slice(0, 7),
    };
    if (!row.grp) row.grp = CAT_SPECS[row.category]?.grp ?? "";
    txns.push(row);
    return row;
  };

  // December, exactly as the fixture lists it.
  let transferTxnId = "";
  const pairId = "demo_pair_house";
  for (const t of fixture.december_transactions) {
    const isTransfer = t.transfer === true;
    const row = push({
      date: t.date, accountId: acctId(t.account), accountName: t.account,
      merchant: t.shop, amount: t.amount,
      category: isTransfer ? "Transfer" : decemberCategoryOf(t.category ?? undefined, t.shop),
      categoryId: isTransfer ? catId("Transfer") : (t.category ? catId(decemberCategoryOf(t.category ?? undefined, t.shop)) : ""),
      isTransfer,
      needsReview: !isTransfer && t.category == null,
      reviewReason: !isTransfer && t.category == null ? "No category yet" : "",
      reviewed: t.category != null,
      pending: t.pending === true,
    });
    if (isTransfer) {
      transferTxnId = row.txnId;
      row.transferPairId = pairId;
      // The other side of the move, into Savings — a transfer pair adds to zero.
      push({
        date: t.date, accountId: acctId("Savings"), accountName: "Savings",
        merchant: t.shop, amount: -t.amount, category: "Transfer", categoryId: catId("Transfer"),
        isTransfer: true, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      }).transferPairId = pairId;
    }
  }

  // Car costs' three payments (C122): the old paid-once Car insurance
  // payment, moved into the new category — same date, same shop, so
  // the Car insurance item shows its Paid tick and nothing is counted
  // twice. Registration is paid in its due month (March); Car wash is
  // $20 on the 20th of every month of 2026. All three are real
  // spending on Checking: the year's Car costs spent is the full
  // $1,540, and December's is the $20 wash.
  push({
    date: "2026-06-15", accountId: acctId("Checking"), accountName: "Checking",
    merchant: "Car insurance", amount: 1000, category: "Car costs", categoryId: catId("Car costs"),
    isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
  });
  push({
    date: "2026-03-15", accountId: acctId("Checking"), accountName: "Checking",
    merchant: "Registration", amount: 300, category: "Car costs", categoryId: catId("Car costs"),
    isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
  });
  for (const monthPrefix of MONTHS_2026) {
    push({
      date: `${monthPrefix}-20`, accountId: acctId("Checking"), accountName: "Checking",
      merchant: "Car wash", amount: 20, category: "Car costs", categoryId: catId("Car costs"),
      isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
    });
  }

  // December's two paid bills and the month's pay, from actual_2026.
  const billTxnId = new Map<string, string>();
  const dec = 11;
  for (const name of ["Rent", "Internet"]) {
    const amount = actualMonths(name)[dec] ?? 0;
    if (amount <= 0) continue;
    const row = push({
      date: `2026-12-${String(BILL_DUE_DAY[name] ?? 1).padStart(2, "0")}`,
      accountId: acctId("Checking"), accountName: "Checking",
      merchant: name, amount, category: name, categoryId: catId(name),
      isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
    });
    billTxnId.set(name, row.txnId);
  }
  for (const name of INCOME_LINES.slice(0, 2)) {
    const amount = actualMonths(name)[dec] ?? 0;
    if (amount <= 0) continue;
    push({
      date: "2026-12-15", accountId: acctId("Checking"), accountName: "Checking",
      merchant: name, amount: -amount, category: name, categoryId: catId(name),
      isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
    });
  }

  // The item lists' payments (C38/C42/C46/C55): the shops match the
  // items by name, so the item lists show the Paid ticks. January's
  // three subscription payments were the original set (C42); C46
  // filed the same three in December too, plus December payments for
  // Insurance's two monthly items (Renters on the 8th, Life on the
  // 12th). That still left February–November empty, so Trends and the
  // Year table showed two categories that only ever spent in January
  // and December (C55): both sets of payments now run in every month
  // of 2026, on the same days, at the items' own prices. Jewelry is a
  // yearly item due in August, so it has no monthly payment. The
  // December payments are real December spending, on Checking like the
  // rest: December's Subscriptions spent is $90 (left $10 of $100 — the
  // total was $140, left $50, until C123 lowered it) and
  // Insurance's $65 (left $20 of $85) on every screen at once. Because
  // the month-end balance history walks back from today's balance
  // over these transactions, each past month-end's Checking balance
  // is higher by the spending that came after it — with the full year
  // in place the year net-worth change is +$16,354 (it read +$17,904
  // when only January and December carried these payments, and
  // +$18,059 before December had them). What does not move: the
  // net-worth headline ($56,990 — today's balances are the fixture's
  // own), the Checking forecast's lowest point ($3,142.84 on Dec 30 —
  // the December payments are already inside today's balance, so
  // nothing new comes off), left-to-assign ($10.67 — assignments are
  // unchanged) and every Everyday figure.
  for (const [day, merchant, amount] of [["05", "Amazon Prime", 40], ["10", "Netflix", 30], ["15", "Spotify", 20]] as const) {
    for (const monthPrefix of MONTHS_2026) {
      push({
        date: `${monthPrefix}-${day}`, accountId: acctId("Checking"), accountName: "Checking",
        merchant, amount, category: "Subscriptions", categoryId: catId("Subscriptions"),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
  }
  for (const [day, merchant, amount] of [["08", "Renters", 20], ["12", "Life", 45]] as const) {
    for (const monthPrefix of MONTHS_2026) {
      push({
        date: `${monthPrefix}-${day}`, accountId: acctId("Checking"), accountName: "Checking",
        merchant, amount, category: "Insurance", categoryId: catId("Insurance"),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
  }

  // January–November, one row per category from the fixture's actuals.
  for (let m = 0; m < 11; m++) {
    const month = MONTHS_2026[m]!;
    for (const name of INCOME_LINES) {
      const amount = actualMonths(name)[m] ?? 0;
      if (amount === 0) continue;
      push({
        date: `${month}-15`, accountId: acctId("Checking"), accountName: "Checking",
        merchant: name, amount: -amount, category: name, categoryId: catId(name),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
    for (const name of Object.keys(BILL_DUE_DAY)) {
      const amount = actualMonths(name)[m] ?? 0;
      if (amount <= 0) continue;
      const category = name === "Gym" ? "Fitness" : name;
      push({
        date: `${month}-${String(BILL_DUE_DAY[name]).padStart(2, "0")}`,
        accountId: acctId("Checking"), accountName: "Checking",
        merchant: name, amount, category, categoryId: catId(category),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
    for (const [name, merchant] of Object.entries(EVERYDAY_MERCHANT)) {
      const amount = actualMonthsFor(name)[m] ?? 0;
      if (amount <= 0) continue;
      push({
        date: `${month}-10`, accountId: acctId("Credit card"), accountName: "Credit card",
        merchant, amount, category: name, categoryId: catId(name),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
    for (const [name, merchant] of Object.entries(IRREGULAR_MERCHANT)) {
      const amount = actualMonths(name)[m] ?? 0;
      if (amount <= 0) continue;
      push({
        date: `${month}-18`, accountId: acctId("Credit card"), accountName: "Credit card",
        merchant, amount, category: name, categoryId: catId(name),
        isTransfer: false, needsReview: false, reviewReason: "", reviewed: true, pending: false,
      });
    }
    const unsorted = actualMonths("Not sorted yet")[m] ?? 0;
    if (unsorted > 0) {
      push({
        date: `${month}-20`, accountId: acctId("Credit card"), accountName: "Credit card",
        merchant: "Cedar Lane", amount: unsorted, category: "", categoryId: "",
        isTransfer: false, needsReview: true, reviewReason: "No category yet", reviewed: false, pending: false,
      });
    }
  }

  // Newest first, as getData returns them.
  const sorted = txns
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date === b.t.date ? a.i - b.i : a.t.date < b.t.date ? 1 : -1))
    .map(({ t }) => t);
  return { txns: sorted, transferTxnId, billTxnId };
}

// ---------------------------------------------------------------------------
// Item lists (C42): the demo's broken-down categories. Subscriptions:
// Amazon Prime 40 + Netflix 30 + Spotify 20 = $90 of items, and the
// other $10 of its $100 total is "Everything else" (worked out, never
// stored; the total was $140, Everything else $50, until C123). Insurance: two monthly items and one yearly item — Jewelry
// $240 a year, due August, counts $20 a month, so its items make the
// whole $85 total and there is no Everything else. Car costs (C122):
// Car insurance $1,000 a year due June + Registration $300 a year due
// March + Car wash $20 a month = $1,540 a year — the items ARE the
// category's whole yearly amount, each yearly line carrying its own
// due month and its own Paid tick.
// ---------------------------------------------------------------------------

const DEMO_ITEMS = [
  // C132 point 5: the Car costs yearly items are switched ON, so they
  // stand in "Once a year" on the Recurring page — the days match
  // their payments (Jun 15 and Mar 15).
  { itemId: "demo_item_car_insurance", categoryId: catId("Car costs"), name: "Car insurance", amount: 1000, period: "yearly" as const, dueMonth: 6 as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: true, chargeDay: 15 as number | null, chargeMonth: 6 as number | null, rhythm: "" },
  { itemId: "demo_item_registration", categoryId: catId("Car costs"), name: "Registration", amount: 300, period: "yearly" as const, dueMonth: 3 as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: true, chargeDay: 15 as number | null, chargeMonth: 3 as number | null, rhythm: "" },
  { itemId: "demo_item_car_wash", categoryId: catId("Car costs"), name: "Car wash", amount: 20, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_amazon_prime", categoryId: catId("Subscriptions"), name: "Amazon Prime", amount: 40, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_netflix", categoryId: catId("Subscriptions"), name: "Netflix", amount: 30, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_spotify", categoryId: catId("Subscriptions"), name: "Spotify", amount: 20, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_renters", categoryId: catId("Insurance"), name: "Renters", amount: 20, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_life", categoryId: catId("Insurance"), name: "Life", amount: 45, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_jewelry", categoryId: catId("Insurance"), name: "Jewelry", amount: 240, period: "yearly" as const, dueMonth: 8 as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
  // C131 point 6: Yoga $100 a month, charged automatically on the
  // 28th, running on; the Stretch band is $20 for December only.
  { itemId: "demo_item_yoga", categoryId: catId("Fitness"), name: "Yoga", amount: 100, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-01", lastMonth: "", currency: "", autoCharge: true, chargeDay: 28 as number | null, chargeMonth: null as number | null, rhythm: "" },
  { itemId: "demo_item_stretch_band", categoryId: catId("Fitness"), name: "Stretch band", amount: 20, period: "monthly" as const, dueMonth: null as number | null, firstMonth: "2026-12", lastMonth: "2026-12", currency: "", autoCharge: false, chargeDay: null as number | null, chargeMonth: null as number | null, rhythm: "" },
];

/** Merchant history and monthly rollups, derived from the transactions
 *  — shared by both demo households (C108). */
function deriveMerchantData(txns: DemoTxn[]) {
  const merchantAgg = new Map<string, { total: number; cats: Map<string, number> }>();
  const monthlyAgg = new Map<string, { month: string; merchant: string; spentOut: number; receivedIn: number; txnCount: number }>();
  for (const t of txns) {
    const m = merchantAgg.get(t.merchant) ?? { total: 0, cats: new Map<string, number>() };
    m.total += 1;
    if (t.category) m.cats.set(t.category, (m.cats.get(t.category) ?? 0) + 1);
    merchantAgg.set(t.merchant, m);
    const key = `${t.month}|${t.merchant}`;
    const mm = monthlyAgg.get(key) ?? { month: t.month, merchant: t.merchant, spentOut: 0, receivedIn: 0, txnCount: 0 };
    if (t.amount > 0) mm.spentOut += t.amount;
    else mm.receivedIn += -t.amount;
    mm.txnCount += 1;
    monthlyAgg.set(key, mm);
  }
  const merchants = [...merchantAgg.entries()].map(([merchant, m]) => {
    const top = [...m.cats.entries()].sort((a, b) => b[1] - a[1])[0];
    return {
      merchant, defaultCategory: top?.[0] ?? "", defaultShare: top ? top[1] / m.total : 0,
      totalTxns: m.total, treatment: "",
    };
  });
  return { merchants, monthlyMerchant: [...monthlyAgg.values()] };
}

// ---------------------------------------------------------------------------
// The full getData-shaped dataset
// ---------------------------------------------------------------------------

/** Which made-up household the demo serves (C108): the US one, as
 *  always, or the India one. Demo mode only — a real budget never
 *  reads this. */
export type DemoHousehold = "us" | "india";

export function buildDemoData(household: DemoHousehold = "us") {
  return household === "india" ? buildIndiaDemoData() : buildUsDemoData();
}

function buildUsDemoData() {
  const today = fixture.today;
  const { txns, transferTxnId, billTxnId } = buildTransactions();
  const savingsId = acctId("Savings");
  const checkingId = acctId("Checking");

  const categories = CAT_ORDER.map((name, i) => {
    const spec = CAT_SPECS[name]!;
    const decPlan = planMonthsFor(name)[11] ?? 0;
    const annual = ANNUAL_SPECS[name];
    return {
      categoryId: catId(name), name, grp: spec.grp, type: spec.type, kind: spec.kind, groupId: spec.group,
      rollover: spec.rollover, excludeFromBudget: false, active: true, budgetType: spec.budgetType,
      baseMonthlyAmount: decPlan,
      annualAmount: spec.budgetType === "non_monthly" ? planMonthsFor(name).reduce((s, v) => s + v, 0) : null,
      sortOrder: i + 1,
      rolloverStartMonth: spec.rollover ? "2026-01" : "",
      rolloverOpening: 0, icon: "",
      yearlyAmount: annual?.yearlyAmount ?? null,
      annualType: annual?.annualType ?? "",
      dueMonth: annual?.dueMonth ?? null,
      // C75/C78: the demo's Annual categories were entered by year; the
      // merged group's others (Travel, Car repairs) stand month by
      // month, as they always have — no demo figure changes.
      entryBasis: annual ? "year" : "",
      setAsideMonthly: null as number | null,
      currency: "",
    };
  });

  const accounts = fixture.accounts.map((a) => {
    const dueDay = a.due ? Number(a.due.slice(8, 10)) : null;
    return {
      accountId: acctId(a.name), name: a.name, institution: "", last4: "", acctType:
        a.name === "Checking" ? "checking" : a.name === "Savings" ? "savings" : a.name === "Credit card" ? "credit card" : a.name === "Car loan" ? "loan" : "investment",
      owner: "", currentBalance: a.balance, balanceAsOf: today, balanceUpdatedAt: today,
      showInBudget: a.kind === "bank" || a.name === "Credit card",
      hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: a.from === "by hand" ? "manual" : "bank", flipSigns: false,
      currency: a.currency, kind: a.kind, sentBy: a.from, counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null,
      dueDay: Number.isFinite(dueDay) ? dueDay : null,
      // C133: where each account is — the India account is in India,
      // the rest in the United States. Share 100%, no loan link, not
      // ended, nothing recorded as paid.
      country: a.currency === "INR" ? "India" : "United States",
      sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: null as number | null, paidDate: "",
    };
  });

  // C133 point 10: things this household owns, added to the US
  // example — a house with a first value in 2022 and four yearly
  // values, two cars (Car 1 carries the fixture's car loan), gold
  // coins, and one flat in India in rupees. Old net worth $56,990;
  // new net worth $527,890: the rise is these five things joining
  // ($385,000 house + $18,000 Car 1 + $11,500 Car 2 + $6,400 gold +
  // ₹4,700,000 flat = $50,000 at the demo rate) — the car loan was
  // already counted and is counted once, never twice. Their dated
  // history runs from 2022 in DEMO_OWNED_HISTORY below.
  const ownedExtras = [
    {
      accountId: acctId("House"), name: "House", institution: "", last4: "", acctType: "property",
      owner: "Alex and Sam", currentBalance: 385000, balanceAsOf: "2026-06-15", balanceUpdatedAt: "2026-06-15",
      showInBudget: false, hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: "manual", flipSigns: false,
      currency: "USD", kind: "property", sentBy: "by hand", counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null as number | null,
      country: "United States", sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: 340000 as number | null, paidDate: "2022-06-15",
    },
    {
      accountId: acctId("Car 1"), name: "Car 1", institution: "", last4: "", acctType: "vehicle",
      owner: "Alex", currentBalance: 18000, balanceAsOf: "2026-03-10", balanceUpdatedAt: "2026-03-10",
      showInBudget: false, hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: "manual", flipSigns: false,
      currency: "USD", kind: "vehicle", sentBy: "by hand", counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null as number | null,
      country: "United States", sharePct: null as number | null, loanLinkId: acctId("Car loan"), endedOn: "",
      paidAmount: 24000 as number | null, paidDate: "2024-03-10",
    },
    {
      accountId: acctId("Car 2"), name: "Car 2", institution: "", last4: "", acctType: "vehicle",
      owner: "Sam", currentBalance: 11500, balanceAsOf: "2026-05-20", balanceUpdatedAt: "2026-05-20",
      showInBudget: false, hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: "manual", flipSigns: false,
      currency: "USD", kind: "vehicle", sentBy: "by hand", counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null as number | null,
      country: "United States", sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: 13200 as number | null, paidDate: "2025-05-20",
    },
    {
      accountId: acctId("Gold coins"), name: "Gold coins", institution: "", last4: "", acctType: "gold",
      owner: "Alex and Sam", currentBalance: 6400, balanceAsOf: "2026-09-05", balanceUpdatedAt: "2026-09-05",
      showInBudget: false, hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: "manual", flipSigns: false,
      currency: "USD", kind: "gold", sentBy: "by hand", counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null as number | null,
      country: "United States", sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: 4100 as number | null, paidDate: "2023-09-05",
    },
    {
      accountId: acctId("Flat in India"), name: "Flat in India", institution: "", last4: "", acctType: "property",
      owner: "Alex and Sam", currentBalance: 4700000, balanceAsOf: "2026-04-12", balanceUpdatedAt: "2026-04-12",
      showInBudget: false, hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: "manual", flipSigns: false,
      currency: "INR", kind: "property", sentBy: "by hand", counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null as number | null,
      country: "India", sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: 3800000 as number | null, paidDate: "2022-04-12",
    },
  ];
  accounts.push(...ownedExtras);

  const planLines = CAT_ORDER.filter((name) => CAT_SPECS[name]!.kind !== "income" && name !== "Transfer")
    .flatMap((name) => MONTHS_2026.map((month, m) => ({
      month, categoryId: catId(name), line: name, section: CAT_SPECS[name]!.grp,
      monthly: planMonthsFor(name)[m] ?? 0, override: null as number | null,
    })));
  const incomeLines = INCOME_LINES.flatMap((name) => MONTHS_2026.map((month, m) => ({
    month, line: name, planned: planMonths(name)[m] ?? 0,
  })));
  const incomeTotals: Record<string, number> = {};
  MONTHS_2026.forEach((month, m) => { incomeTotals[month] = planMonths("Money in")[m] ?? 0; });

  // Goals: saved is the sum of the goal's entries. The opening entry holds
  // everything saved before 2026; the rest follow the fixture's actual
  // saving per month. December's house money is matched to the fixture's
  // Dec 21 transfer, so it is moved, not still to come off Checking.
  const goalEntries: {
    entryId: string; goalId: string; date: string; amount: number; kind: string;
    txnId: string; accountId: string; note: string; createdBy: string; state: string; matchTxnId: string;
  }[] = [];
  let entryN = 0;
  const goals = fixture.goals.map((g, gi) => {
    const actual = actualMonths(g.name);
    const opening = g.saved - actual.reduce((s, v) => s + v, 0);
    entryN += 1;
    goalEntries.push({
      entryId: `demo_entry_${entryN}`, goalId: goalId(g.name), date: "2025-12-15",
      amount: opening, kind: "opening", txnId: "", accountId: savingsId,
      note: "", createdBy: "", state: "moved", matchTxnId: "demo-opening",
    });
    actual.forEach((amount, m) => {
      if (amount <= 0) return;
      entryN += 1;
      const isDecHouse = m === 11 && g.name === "The house";
      goalEntries.push({
        entryId: `demo_entry_${entryN}`, goalId: goalId(g.name),
        date: isDecHouse ? "2026-12-21" : `${MONTHS_2026[m]}-15`,
        amount, kind: "contribution", txnId: "", accountId: savingsId,
        note: "", createdBy: "", state: "moved",
        matchTxnId: isDecHouse ? transferTxnId : "demo-match",
      });
    });
    return {
      goalId: goalId(g.name), name: g.name, targetAmount: g.target,
      monthlyPlanned: g.monthly, targetDate: g.by.length === 7 ? `${g.by}-01` : g.by,
      status: "active", notes: "", goalType: "save_up", active: true, priority: gi + 1,
      spendingReducesProgress: false, debtAccountId: "", startingDebt: null,
      planCategoryId: catId(g.name), refill: false, keepIn: g.kept_in,
      // C119b: no code — the demo's goals predate the column, so they
      // read as USD, the currency this household had when they were
      // saved (and still its main currency).
      currency: "",
    };
  });
  const goalAccounts = fixture.goals.map((g) => ({
    goalId: goalId(g.name), accountId: savingsId, mode: "part", fixedAmount: null as number | null,
  }));

  const recurring = [
    ...fixture.bills.map((b, i) => {
      const dueThisMonth = `2026-12-${String(b.due_day).padStart(2, "0")}`;
      const dueNextMonth = `2027-01-${String(b.due_day).padStart(2, "0")}`;
      const dueLastMonth = `2026-11-${String(b.due_day).padStart(2, "0")}`;
      return {
        recurringId: `demo_bill_${i + 1}`, merchant: b.name, accountId: checkingId,
        category: b.name === "Gym" ? "Fitness" : b.name, categoryId: catId(b.name === "Gym" ? "Fitness" : b.name), cadence: "monthly",
        typicalAmount: b.amount,
        lastDate: b.paid ? dueThisMonth : dueLastMonth,
        nextExpectedDate: b.paid ? dueNextMonth : dueThisMonth,
        status: "active", isIncome: false, dueDay: b.due_day,
        paidTxnId: b.paid ? (billTxnId.get(b.name) ?? "") : "",
      };
    }),
    // The fixture's paydays are the 15th and the last day of the month —
    // two monthly rows, one per payday, so the payday walk produces
    // Dec 15, Dec 31, Jan 15, Jan 31, … and never skips the 15th.
    {
      recurringId: "demo_paycheck_15", merchant: "Paycheck", accountId: checkingId,
      category: "", categoryId: "", cadence: "monthly",
      typicalAmount: fixture.paycheck, lastDate: "2026-11-15",
      nextExpectedDate: "2026-12-15", status: "active", isIncome: true,
      dueDay: null as number | null, paidTxnId: "",
    },
    {
      recurringId: "demo_paycheck_last", merchant: "Paycheck", accountId: checkingId,
      category: "", categoryId: "", cadence: "monthly",
      typicalAmount: fixture.paycheck, lastDate: "2026-11-30",
      nextExpectedDate: "2026-12-31", status: "active", isIncome: true,
      dueDay: null as number | null, paidTxnId: "",
    },
    // C84: two charges the detector found repeating, waiting on Bills
    // for a yes or a no — one monthly, one yearly, so the two timings
    // read differently. They are NOT bills: billViews and the forecast
    // only read active rows, so no verified figure moves.
    {
      recurringId: "demo_found_music", merchant: "Music Stream", accountId: checkingId,
      category: "", categoryId: "", cadence: "monthly",
      typicalAmount: 12.99, lastDate: "2026-12-05",
      nextExpectedDate: "2027-01-05", status: "to_review", isIncome: false,
      dueDay: null as number | null, paidTxnId: "",
    },
    {
      recurringId: "demo_found_domain", merchant: "Domain name", accountId: checkingId,
      category: "", categoryId: "", cadence: "yearly",
      typicalAmount: 18, lastDate: "2026-04-18",
      nextExpectedDate: "2027-04-18", status: "to_review", isIncome: false,
      dueDay: null as number | null, paidTxnId: "",
    },
  ];

  const owed = fixture.owed_to_you.map((o, i) => ({
    owedId: `demo_owed_${i + 1}`, kind: o.kind, name: o.name, what: o.for,
    amount: o.amount, currency: fixture.currency, due: o.due, txnId: "",
    status: "open", arrivedTxnId: "", createdBy: "",
  }));

  // C121.2: the fixture's rate is fixed for every month, December
  // 2025 included — the goals' opening entries are dated 2025-12-15,
  // and a month with no rate would leave them out of any total shown
  // in rupees (the too-low saved figure this fix is about).
  // C133: the rate now runs from January 2022, still fixed at the
  // fixture's 94 — the owned things' history starts in 2022, and the
  // flat in India needs a rate in those months to be priced at all.
  const rates = [
    ...Array.from({ length: 48 }, (_, i) => `${2022 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`),
    "2025-12", ...MONTHS_2026,
  ].filter((m, i, arr) => arr.indexOf(m) === i).map((month) => ({
    month, currency: "INR", rate: fixture.rupees_to_1_dollar, source: "Made-up household",
  }));

  // Net worth from the accounts alone, at the fixture's rate — the same
  // one calculation the Accounts screen runs.
  let assets = 0;
  let liabilities = 0;
  for (const a of fixture.accounts) {
    const usd = a.currency === "INR" ? a.balance / fixture.rupees_to_1_dollar : a.balance;
    if (a.kind === "debt" || usd < 0) liabilities += Math.abs(usd);
    else assets += usd;
  }
  const nwSnapshots = [{
    date: today, totalUsd: assets - liabilities, assetsUsd: assets,
    liabilitiesUsd: liabilities, fxUsdInr: fixture.rupees_to_1_dollar,
  }];
  // Month-end balance history for 2026, walked back from today's balance
  // over the fixture's own transactions (and the goal entries that stand
  // for bank moves no transaction records — the December house entry is
  // matched to the real transfer, so it is not counted twice). This is
  // what the net-worth trend and the per-account trend lines draw from;
  // with only today's snapshot neither chart could draw at all.
  const realTxnIds = new Set(txns.map((t) => t.txnId));
  const balanceSnapshots: { date: string; accountId: string; balance: number; source: string; note: string }[] = [];
  // Two flows move money between accounts without being transactions of
  // their own, and a walk-back that leaves them out invents balances
  // that never existed (it put Checking at −$31,784 and the card at
  // +$18,345 in January, so the year looked like it started at
  // −$7,909). They are part of the fixture's own arithmetic:
  //  - the card is paid from Checking on the 28th of the month after
  //    the purchases (the card's due day in the fixture is the 28th),
  //    by that month's purchases;
  //  - goal money set aside in Savings came out of Checking (the one
  //    December move that IS a transaction — the matched house entry —
  //    is already counted there, so it is not counted twice).
  const checkingAccountId = acctId("Checking");
  const cardPurchases = new Map<string, number>(); // month -> purchases
  for (const a of fixture.accounts) {
    if (a.kind !== "debt" || !/card/i.test(a.name)) continue;
    for (const t of txns) {
      if (t.accountId !== acctId(a.name) || t.amount <= 0) continue;
      const m = t.date.slice(0, 7);
      cardPurchases.set(m, (cardPurchases.get(m) ?? 0) + t.amount);
    }
  }
  const cardPaymentsAfter = (end: string): number => {
    let sum = 0;
    for (const [m, purchases] of cardPurchases) {
      const [py = 2026, pm = 1] = m.split("-").map(Number);
      const payDate = pm === 12 ? `${py + 1}-01-28` : `${py}-${String(pm + 1).padStart(2, "0")}-28`;
      if (payDate > end) sum += purchases;
    }
    return sum;
  };
  const unmatchedEntriesAfter = (end: string): number =>
    goalEntries
      .filter((e) => e.date > end && !realTxnIds.has(e.matchTxnId))
      .reduce((s, e) => s + e.amount, 0);
  for (const a of fixture.accounts) {
    const id = acctId(a.name);
    const isCard = a.kind === "debt" && /card/i.test(a.name);
    for (let m = 0; m < 11; m++) {
      const month = MONTHS_2026[m]!;
      const end = `${month}-${String(new Date(2026, m + 1, 0).getDate()).padStart(2, "0")}`;
      let balance = a.balance;
      for (const t of txns) {
        if (t.accountId === id && t.date > end) balance += t.amount;
      }
      for (const e of goalEntries) {
        if (e.accountId === id && e.date > end && !realTxnIds.has(e.matchTxnId)) balance -= e.amount;
      }
      if (id === checkingAccountId) balance += cardPaymentsAfter(end) + unmatchedEntriesAfter(end);
      if (isCard) balance -= cardPaymentsAfter(end);
      balanceSnapshots.push({ date: end, accountId: id, balance: Math.round(balance * 100) / 100, source: "Made-up household", note: "" });
    }
    balanceSnapshots.push({ date: today, accountId: id, balance: a.balance, source: "Made-up household", note: "" });
  }

  // C133 point 10: the owned things' dated history, from 2022. The
  // first line of each is what was paid (it is also the account's
  // paidAmount/paidDate); later lines are yearly values. Nothing is
  // guessed between two lines — a past month reads the last line on
  // or before it.
  const OWNED_HISTORY: [string, string, number][] = [
    ["House", "2022-06-15", 340000], ["House", "2023-06-15", 355000], ["House", "2024-06-15", 368000], ["House", "2025-06-15", 378000], ["House", "2026-06-15", 385000],
    ["Car 1", "2024-03-10", 24000], ["Car 1", "2025-03-10", 20500], ["Car 1", "2026-03-10", 18000],
    ["Car 2", "2025-05-20", 13200], ["Car 2", "2026-05-20", 11500],
    ["Gold coins", "2023-09-05", 4100], ["Gold coins", "2024-09-05", 4900], ["Gold coins", "2025-09-05", 5600], ["Gold coins", "2026-09-05", 6400],
    ["Flat in India", "2022-04-12", 3800000], ["Flat in India", "2023-04-12", 4100000], ["Flat in India", "2024-04-12", 4350000], ["Flat in India", "2025-04-12", 4520000], ["Flat in India", "2026-04-12", 4700000],
  ];
  for (const [name, date, balance] of OWNED_HISTORY) {
    balanceSnapshots.push({ date, accountId: acctId(name), balance, source: "Made-up household", note: "" });
  }
  balanceSnapshots.sort((a, b) => a.date.localeCompare(b.date));

  const { merchants, monthlyMerchant } = deriveMerchantData(txns);

  const uncategorizedDec = txns.find((t) => t.needsReview);
  const reviewItems = uncategorizedDec ? [{
    itemId: "demo_review_1", txnId: uncategorizedDec.txnId, date: uncategorizedDec.date,
    accountName: uncategorizedDec.accountName, merchant: uncategorizedDec.merchant,
    amount: uncategorizedDec.amount, issue: "No category yet", status: "open",
    suggestedAction: "", suggestedCategory: "", suggestionReason: "",
    suggestionConfidence: "", assignedTo: "", question: "", createdAt: uncategorizedDec.date,
  }] : [];

  return {
    configured: true,
    savedAt: `${today}T12:00:00.000Z`,
    today,
    settings: {
      currency: fixture.currency,
      // C124: the country is set at setup, like a real household's —
      // Settings reads "United States", not "Not set at setup".
      country: "united-states",
      time_zone: "America/Los_Angeles",
      fx_usd_inr: String(fixture.rupees_to_1_dollar),
      budget_mode: "full",
      large_transaction_alert_usd: "1000",
      schema_version: "3",
      // C95–C105: the household's income sources (Alex every 2 weeks,
      // Sam on the 15th and the last day), in the same settings value a
      // real household's Paycheck setup screen writes.
      paycheck_sources: JSON.stringify(DEMO_INCOME_SOURCES),
      // C108/C110: rupees are this household's second currency — it
      // holds a rupee account, so Accounts shows the USD | INR lead
      // switch and the "That is … in INR" line (C104). Totals are
      // untouched: the second currency only changes what is shown.
      second_currency: "INR",
    } as Record<string, string>,
    incomeTotals,
    categories,
    accounts,
    transactions: txns,
    planLines,
    incomeLines,
    goals,
    goalAccounts,
    goalEntries,
    owed,
    rates,
    checkins: [] as { weekStart: string; step: string; doneBy: string; doneAt: string }[],
    syncVersions: [] as { writer: string; tab: string; version: number; changedAt: string }[],
    batches: [] as { batchId: string; at: string; label: string; result: string; tabs: string }[],
    lastCheckAt: "",
    writerId: "demo",
    workbookTitle: "",
    visibleTabs: ["Transactions", "Accounts", "Goals", "Goal money", "Rules", "Changes", "Sync", "Plan 2026", "Income 2026", "Net worth 2026"],
    moves: [] as {
      moveId: string; createdAt: string; effectiveMonth: string; fromCategory: string;
      toCategory: string; amount: number; moveType: string; reason: string;
      requestedBy: string; status: string; reversesMoveId: string;
    }[],
    items: DEMO_ITEMS,
    reviewItems,
    recurring,
    // Demo rules (C111–C116): three legacy rules in the old columns,
    // exactly as the Dec 23 rebuild made them, plus one builder rule
    // in the appended columns. They are display data for the demo —
    // the demo's transactions are fixed, so no figure moves.
    rules: [
      {
        ruleId: "demo_rule_harbor", priority: 1, name: "Harbor → Restaurants", matchType: "merchant_contains",
        matchValue: "Harbor", accountScope: "", amountCondition: "", actionCategory: "Restaurants",
        source: "ui_rule", active: true, conditionsJson: "", actionsJson: "", sentence: "",
      },
      {
        ruleId: "demo_rule_payroll", priority: 2, name: "PAYROLL → Alex", matchType: "statement_contains",
        matchValue: "PAYROLL", accountScope: "", amountCondition: "", actionCategory: "Alex",
        source: "user", active: true, conditionsJson: "", actionsJson: "", sentence: "",
      },
      {
        ruleId: "demo_rule_netflix", priority: 3, name: "Netflix → Subscriptions", matchType: "", matchValue: "",
        accountScope: "", amountCondition: "", actionCategory: "",
        source: "user", active: true,
        conditionsJson: JSON.stringify({ combine: "all", startsOn: "", endsOn: "", conditions: [{ kind: "merchant", op: "contains", values: ["Netflix"] }] }),
        actionsJson: JSON.stringify([{ kind: "category", categoryId: "cat_subscriptions" }]),
        sentence: "If the shop contains Netflix, set Subscriptions",
      },
      {
        ruleId: "demo_rule_rent", priority: 4, name: "Rent on the 1st", matchType: "", matchValue: "",
        accountScope: "", amountCondition: "", actionCategory: "",
        source: "user", active: false,
        conditionsJson: JSON.stringify({ combine: "all", startsOn: "", endsOn: "", conditions: [{ kind: "amount", op: "eq", cents: 240000, cents2: 0, pct: 0 }, { kind: "day_of_month", from: 1, to: 5 }] }),
        actionsJson: JSON.stringify([{ kind: "category", categoryId: "cat_rent" }]),
        sentence: "If the amount is exactly $2,400.00 and the day is 1 to 5, set Rent",
      },
    ] as {
      ruleId: string; priority: number; name: string; matchType: string; matchValue: string;
      accountScope: string; amountCondition: string; actionCategory: string; source: string; active: boolean;
      conditionsJson: string; actionsJson: string; sentence: string;
    }[],
    merchants,
    monthlyMerchant,
    holdings: [] as {
      holdingId: string; section: string; name: string; kind: string; source: string;
      accountId: string; currency: string; balanceNative: number | null;
      overrideBalance: number | null; asOf: string;
    }[],
    nwSnapshots,
    balanceSnapshots,
    actionLog: [] as {
      actionId: string; at: string; actor: string; action: string; summary: string;
      undoOf: string; undoneBy: string; canUndo: boolean; entryId: string;
    }[],
    imports: [] as {
      importId: string; createdAt: string; accountId: string; fileName: string;
      rowCount: number; status: string;
    }[],
    tags: [] as { tagId: string; name: string }[],
    planYears: [2026],
    sync: { pending: 0, failed: 0, items: [] as { writeId: string; actionId: string; label: string; status: string; error: string; createdAt: string }[] },
  };
}

// ---------------------------------------------------------------------------
// The India demo household (C108): Ravi's household. Main currency
// INR, US dollars as the second currency, at a fixed demo rate of
// ₹90 to the dollar for every month. One monthly paycheck (Ravi's —
// see INDIA_DEMO_SOURCE in paychecks.ts: take-home ₹1,27,500, budget
// income ₹1,41,900, saving from the paycheck ₹14,400). Amounts below
// are rupees (the dataset's own unit is the major unit, as everywhere
// in this file). One transfer moves $500 from the US brokerage into
// Savings (₹45,000 at the demo rate) — a two-currency pair, counted
// once, never as spending or income.
// ---------------------------------------------------------------------------

const INDIA_CATS: Record<string, CatSpec & { plan: number; dueDay?: number }> = {
  "Ravi": { grp: "Money in", type: "income", kind: "income", budgetType: "monthly", rollover: false, plan: 141900, group: "income" },
  "Rent": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, plan: 18000, dueDay: 5, group: "housing" },
  "Internet": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, plan: 999, dueDay: 10, group: "bills" },
  "Phone": { grp: "Bills", type: "expense", kind: "bill", budgetType: "monthly", rollover: false, plan: 499, dueDay: 15, group: "bills" },
  "Groceries": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, plan: 12000, group: "food" },
  "Restaurants": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, plan: 4000, group: "food" },
  "Transport": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, plan: 3000, group: "car" },
  "Household supplies": { grp: "Everyday spending", type: "expense", kind: "everyday", budgetType: "monthly", rollover: false, plan: 3500, group: "shopping" },
  "Home deposit": { grp: "Saving", type: "expense", kind: "saving", budgetType: "monthly", rollover: false, plan: 15000, group: "saving" },
  "Transfer": { grp: "Transfers", type: "transfer", kind: "transfer", budgetType: "monthly", rollover: false, plan: 0, group: "outside" },
};
const INDIA_CAT_ORDER = Object.keys(INDIA_CATS);
const INDIA_RATE = 90; // rupees to 1 dollar, fixed for the demo
const INDIA_TODAY = "2026-12-23";

function buildIndiaTransactions(): { txns: DemoTxn[]; billTxnId: Map<string, string> } {
  const txns: DemoTxn[] = [];
  let n = 0;
  const savingsId = acctId("Savings");
  const push = (t: {
    date: string; accountId: string; accountName: string; merchant: string; amount: number;
    category: string; isTransfer?: boolean; needsReview?: boolean;
  }): DemoTxn => {
    n += 1;
    const row: DemoTxn = {
      txnId: `india_txn_${n}`, month: t.date.slice(0, 7), date: t.date,
      accountId: t.accountId, accountName: t.accountName, merchant: t.merchant,
      description: t.merchant, amount: t.amount, category: t.category,
      categoryId: t.category ? catId(t.category) : "",
      grp: INDIA_CATS[t.category]?.grp ?? "", categorySource: t.category ? "fixture" : "",
      isTransfer: t.isTransfer === true, transferPairId: "",
      excludeFromReports: false, needsReview: t.needsReview === true,
      reviewReason: t.needsReview ? "No category yet" : "", note: "", source: "bank", sourceRef: "",
      splitParentId: "", isSplitChild: false, tags: "", reviewed: !t.needsReview && t.category !== "",
      pending: false, pendingSourceRef: "", paidFromGoalId: "", confirmedBy: "", importId: "", deletedAt: "",
    } as DemoTxn;
    txns.push(row);
    return row;
  };
  const lastDay = (month: string): string => {
    const [y = 2026, m = 1] = month.split("-").map(Number);
    return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  };
  const billTxnId = new Map<string, string>();
  const EVERYDAY: [string, string, number][] = [
    ["Groceries", "Local market", 11200], ["Restaurants", "Cafe", 3150],
    ["Transport", "Metro card", 2640], ["Household supplies", "Home store", 3050],
  ];
  for (const month of MONTHS_2026) {
    // Ravi's salary lands on the last day of the month, in Savings.
    // December's payday (the 31st) is still ahead on the demo's today.
    if (month !== "2026-12") {
      push({ date: lastDay(month), accountId: savingsId, accountName: "Savings", merchant: "Ravi", amount: -127500, category: "Ravi" });
    }
    for (const name of ["Rent", "Internet", "Phone"]) {
      const spec = INDIA_CATS[name]!;
      const row = push({
        date: `${month}-${String(spec.dueDay ?? 1).padStart(2, "0")}`,
        accountId: savingsId, accountName: "Savings", merchant: name,
        amount: spec.plan, category: name,
      });
      if (month === "2026-12") billTxnId.set(name, row.txnId);
    }
    for (const [name, merchant, amount] of EVERYDAY) {
      push({ date: `${month}-10`, accountId: savingsId, accountName: "Savings", merchant, amount, category: name });
    }
  }
  // The dollar-to-rupee transfer, Dec 18: $500 out of the US
  // brokerage, ₹45,000 into Savings at the demo rate — one pair.
  const pairId = "india_pair_usd_inr";
  push({
    date: "2026-12-18", accountId: acctId("US brokerage"), accountName: "US brokerage",
    merchant: "Move to Savings", amount: 500, category: "Transfer", isTransfer: true,
  }).transferPairId = pairId;
  push({
    date: "2026-12-18", accountId: savingsId, accountName: "Savings",
    merchant: "Move to Savings", amount: -45000, category: "Transfer", isTransfer: true,
  }).transferPairId = pairId;
  // One purchase still to sort, so Review has something to show.
  push({
    date: "2026-12-16", accountId: savingsId, accountName: "Savings",
    merchant: "Bookstore", amount: 850, category: "", needsReview: true,
  });

  const sorted = txns
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.date === b.t.date ? a.i - b.i : a.t.date < b.t.date ? 1 : -1))
    .map(({ t }) => t);
  return { txns: sorted, billTxnId };
}

function buildIndiaDemoData() {
  const today = INDIA_TODAY;
  const { txns, billTxnId } = buildIndiaTransactions();
  const savingsId = acctId("Savings");
  const fdId = acctId("Fixed deposit");

  const categories = INDIA_CAT_ORDER.map((name, i) => {
    const spec = INDIA_CATS[name]!;
    return {
      categoryId: catId(name), name, grp: spec.grp, type: spec.type, kind: spec.kind, groupId: spec.group,
      rollover: spec.rollover, excludeFromBudget: false, active: true, budgetType: spec.budgetType,
      baseMonthlyAmount: spec.plan,
      annualAmount: null as number | null,
      sortOrder: i + 1,
      rolloverStartMonth: "", rolloverOpening: 0, icon: "",
      yearlyAmount: null as number | null, annualType: "", dueMonth: null as number | null,
      entryBasis: "", setAsideMonthly: null as number | null,
      // Stamped INR: a codeless category reads as USD (the currency
      // existing rows were saved under, C119b), which would convert
      // these rupee amounts into the main currency a second time.
      currency: "INR",
    };
  });

  const indiaAccounts: { name: string; from: string; kind: string; currency: string; balance: number; due?: string }[] = [
    { name: "Savings", from: "Muse", kind: "bank", currency: "INR", balance: 245000 },
    { name: "Fixed deposit", from: "by hand", kind: "investment", currency: "INR", balance: 800000 },
    { name: "Provident fund", from: "by hand", kind: "investment", currency: "INR", balance: 1380000 },
    { name: "US brokerage", from: "by hand", kind: "investment", currency: "USD", balance: 4200 },
    { name: "Credit card", from: "Muse", kind: "debt", currency: "INR", balance: -18400, due: "2027-01-05" },
  ];
  const accounts = indiaAccounts.map((a) => {
    const dueDay = a.due ? Number(a.due.slice(8, 10)) : null;
    return {
      accountId: acctId(a.name), name: a.name, institution: "", last4: "", acctType:
        a.name === "Savings" ? "savings" : a.name === "Credit card" ? "credit card" : "investment",
      owner: "", currentBalance: a.balance, balanceAsOf: today, balanceUpdatedAt: today,
      showInBudget: a.kind === "bank" || a.name === "Credit card",
      hideFromNetWorth: false, active: true,
      connectionStatus: "", creditLimit: null, apy: null,
      ingestionMode: a.from === "by hand" ? "manual" : "bank", flipSigns: false,
      currency: a.currency, kind: a.kind, sentBy: a.from, counted: true,
      valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null,
      dueDay: Number.isFinite(dueDay) ? dueDay : null,
      // C133: the US brokerage is in the United States, the rest in
      // India — so this household also spans two countries.
      country: a.currency === "USD" ? "United States" : "India",
      sharePct: null as number | null, loanLinkId: "", endedOn: "",
      paidAmount: null as number | null, paidDate: "",
    };
  });

  const planLines = INDIA_CAT_ORDER.filter((name) => INDIA_CATS[name]!.kind !== "income" && name !== "Transfer")
    .flatMap((name) => MONTHS_2026.map((month) => ({
      month, categoryId: catId(name), line: name, section: INDIA_CATS[name]!.grp,
      monthly: INDIA_CATS[name]!.plan, override: null as number | null,
    })));
  const incomeLines = MONTHS_2026.map((month) => ({ month, line: "Ravi", planned: 141900 }));
  const incomeTotals: Record<string, number> = {};
  MONTHS_2026.forEach((month) => { incomeTotals[month] = 141900; });

  const goals = [{
    goalId: goalId("Home deposit"), name: "Home deposit", targetAmount: 1000000,
    monthlyPlanned: 15000 as number | null, targetDate: "2028-06-01",
    status: "active", notes: "", goalType: "save_up", active: true, priority: 1,
    spendingReducesProgress: false, debtAccountId: "", startingDebt: null as number | null,
    planCategoryId: catId("Home deposit"), refill: false, keepIn: "Fixed deposit",
    currency: "INR",
  }];
  const goalEntries = [{
    entryId: "india_entry_1", goalId: goalId("Home deposit"), date: "2025-12-15",
    amount: 240000, kind: "opening", txnId: "", accountId: fdId,
    note: "", createdBy: "", state: "moved", matchTxnId: "demo-opening",
  }];
  const goalAccounts = [{ goalId: goalId("Home deposit"), accountId: fdId, mode: "part", fixedAmount: null as number | null }];

  const recurring = [
    ...["Rent", "Internet", "Phone"].map((name, i) => {
      const spec = INDIA_CATS[name]!;
      return {
        recurringId: `india_bill_${i + 1}`, merchant: name, accountId: savingsId,
        category: name, categoryId: catId(name), cadence: "monthly",
        typicalAmount: spec.plan,
        lastDate: `2026-12-${String(spec.dueDay ?? 1).padStart(2, "0")}`,
        nextExpectedDate: `2027-01-${String(spec.dueDay ?? 1).padStart(2, "0")}`,
        status: "active", isIncome: false, dueDay: spec.dueDay ?? null,
        paidTxnId: billTxnId.get(name) ?? "",
      };
    }),
    {
      recurringId: "india_paycheck", merchant: "Paycheck", accountId: savingsId,
      category: "", categoryId: "", cadence: "monthly",
      typicalAmount: 127500, lastDate: "2026-11-30",
      nextExpectedDate: "2026-12-31", status: "active", isIncome: true,
      dueDay: null as number | null, paidTxnId: "",
    },
  ];

  const rates = ["2025-12", ...MONTHS_2026].map((month) => ({
    month, currency: "INR", rate: INDIA_RATE, source: "Made-up household",
  }));

  let assets = 0;
  let liabilities = 0;
  for (const a of indiaAccounts) {
    const inr = a.currency === "USD" ? a.balance * INDIA_RATE : a.balance;
    if (a.kind === "debt" || inr < 0) liabilities += Math.abs(inr);
    else assets += inr;
  }
  const nwSnapshots = [{
    date: today, totalUsd: (assets - liabilities) / INDIA_RATE, assetsUsd: assets / INDIA_RATE,
    liabilitiesUsd: liabilities / INDIA_RATE, fxUsdInr: INDIA_RATE,
  }];
  // Month-end balances walked back over the household's transactions,
  // the same way the US household's are.
  const balanceSnapshots: { date: string; accountId: string; balance: number; source: string; note: string }[] = [];
  for (const a of indiaAccounts) {
    const id = acctId(a.name);
    for (let m = 0; m < 11; m++) {
      const month = MONTHS_2026[m]!;
      const end = `${month}-${String(new Date(2026, m + 1, 0).getDate()).padStart(2, "0")}`;
      let balance = a.balance;
      for (const t of txns) {
        if (t.accountId === id && t.date > end) balance += t.amount;
      }
      balanceSnapshots.push({ date: end, accountId: id, balance: Math.round(balance * 100) / 100, source: "Made-up household", note: "" });
    }
    balanceSnapshots.push({ date: today, accountId: id, balance: a.balance, source: "Made-up household", note: "" });
  }

  const { merchants, monthlyMerchant } = deriveMerchantData(txns);
  const uncategorized = txns.find((t) => t.needsReview);
  const reviewItems = uncategorized ? [{
    itemId: "india_review_1", txnId: uncategorized.txnId, date: uncategorized.date,
    accountName: uncategorized.accountName, merchant: uncategorized.merchant,
    amount: uncategorized.amount, issue: "No category yet", status: "open",
    suggestedAction: "", suggestedCategory: "", suggestionReason: "",
    suggestionConfidence: "", assignedTo: "", question: "", createdAt: uncategorized.date,
  }] : [];

  return {
    configured: true,
    savedAt: `${today}T12:00:00.000Z`,
    today,
    settings: {
      currency: "INR",
      second_currency: "USD",
      country: "india",
      time_zone: "Asia/Kolkata",
      fx_usd_inr: String(INDIA_RATE),
      budget_mode: "full",
      large_transaction_alert_usd: "1000",
      schema_version: "3",
      paycheck_sources: JSON.stringify([INDIA_DEMO_SOURCE]),
    } as Record<string, string>,
    incomeTotals,
    categories,
    accounts,
    transactions: txns,
    planLines,
    incomeLines,
    goals,
    goalAccounts,
    goalEntries,
    owed: [] as never[],
    rates,
    checkins: [] as { weekStart: string; step: string; doneBy: string; doneAt: string }[],
    syncVersions: [] as { writer: string; tab: string; version: number; changedAt: string }[],
    batches: [] as { batchId: string; at: string; label: string; result: string; tabs: string }[],
    lastCheckAt: "",
    writerId: "demo",
    workbookTitle: "",
    visibleTabs: ["Transactions", "Accounts", "Goals", "Goal money", "Rules", "Changes", "Sync", "Plan 2026", "Income 2026", "Net worth 2026"],
    moves: [] as {
      moveId: string; createdAt: string; effectiveMonth: string; fromCategory: string;
      toCategory: string; amount: number; moveType: string; reason: string;
      requestedBy: string; status: string; reversesMoveId: string;
    }[],
    items: [] as typeof DEMO_ITEMS,
    reviewItems,
    recurring,
    rules: [] as {
      ruleId: string; priority: number; name: string; matchType: string; matchValue: string;
      accountScope: string; amountCondition: string; actionCategory: string; source: string; active: boolean;
      conditionsJson: string; actionsJson: string; sentence: string;
    }[],
    merchants,
    monthlyMerchant,
    holdings: [] as {
      holdingId: string; section: string; name: string; kind: string; source: string;
      accountId: string; currency: string; balanceNative: number | null;
      overrideBalance: number | null; asOf: string;
    }[],
    nwSnapshots,
    balanceSnapshots,
    actionLog: [] as {
      actionId: string; at: string; actor: string; action: string; summary: string;
      undoOf: string; undoneBy: string; canUndo: boolean; entryId: string;
    }[],
    imports: [] as {
      importId: string; createdAt: string; accountId: string; fileName: string;
      rowCount: number; status: string;
    }[],
    tags: [] as { tagId: string; name: string }[],
    planYears: [2026],
    sync: { pending: 0, failed: 0, items: [] as { writeId: string; actionId: string; label: string; status: string; error: string; createdAt: string }[] },
  };
}

/** Today's message for the demo (C54): the live getDailyMessage rules
 *  run over the demo dataset, so Settings' "Today's message" says the
 *  same kind of thing Home shows — Dining out over its budget, a refund
 *  still owed — instead of "Nothing needs you today" while Home is
 *  flagging both. Same rules, same wording as the live handler: a bill
 *  due tomorrow, a large purchase, a category over or close to its
 *  budget, an account that stopped updating, late money owed. */
export function demoDailyMessage(household: DemoHousehold = "us"): { text: string; count: number } {
  const data = buildDemoData(household);
  const today = data.today;
  const month = today.slice(0, 7);
  const dayAfter = (date: string, days: number): string => {
    const d = new Date(`${date}T00:00:00`);
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const tomorrow = dayAfter(today, 1);
  const yesterday = dayAfter(today, -1);
  const mainCcy = data.settings.currency ?? "USD";
  const fmt = (dollars: number) => {
    const abs = Math.abs(dollars).toLocaleString(mainCcy === "INR" ? "en-IN" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return mainCcy === "INR" ? `₹${abs}` : `$${abs}`;
  };
  const fmtDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const parts: string[] = [];

  for (const r of data.recurring) {
    if (r.isIncome || r.paidTxnId) continue;
    if (r.nextExpectedDate === tomorrow) parts.push(`${r.merchant} is due tomorrow (${fmt(r.typicalAmount)}).`);
  }

  const threshold = Number(data.settings.large_transaction_alert_usd ?? "1000") || 1000;
  for (const t of data.transactions) {
    if (t.deletedAt || t.isTransfer) continue;
    if (t.amount >= threshold && t.date >= yesterday && t.date <= today) {
      parts.push(`A large purchase: ${t.merchant || t.description} for ${fmt(t.amount)}.`);
    }
  }

  const spent = new Map<string, number>();
  for (const t of data.transactions) {
    if (t.deletedAt || t.isTransfer || t.paidFromGoalId || !t.categoryId || t.month !== month) continue;
    spent.set(t.categoryId, (spent.get(t.categoryId) ?? 0) + t.amount);
  }
  for (const c of data.categories) {
    if (!c.active || !c.categoryId || c.kind === "saving" || c.kind === "income" || c.kind === "transfer") continue;
    const line = data.planLines.find((l) => l.categoryId === c.categoryId && l.month === month);
    const planned = line ? (line.override ?? line.monthly) : 0;
    const used = Math.max(0, spent.get(c.categoryId) ?? 0);
    const overCents = Math.round((used - planned) * 100);
    if (planned > 0 && overCents >= 1) parts.push(`${c.name} is over its budget by ${fmt(used - planned)}.`);
    // Spent to exactly the plan = paid, not "close" (C71): no
    // "$0.00 left" warning for a bill that is simply paid.
    else if (planned > 0 && used >= planned * 0.9 && overCents <= -1) parts.push(`${c.name} is close to its budget — ${fmt(planned - used)} left.`);
  }

  const weekAgo = dayAfter(today, -7);
  for (const a of data.accounts) {
    if (!a.active) continue;
    const asOf = a.balanceAsOf || a.balanceUpdatedAt.slice(0, 10);
    if (a.sentBy && asOf && asOf < weekAgo) parts.push(`${a.name} has not updated since ${fmtDate(asOf)}.`);
    if (!a.sentBy && a.endsOn) {
      const remind = new Date(`${a.endsOn}T00:00:00`);
      remind.setMonth(remind.getMonth() - (a.remindMonths ?? 3));
      if (today >= remind.toISOString().slice(0, 10) && a.endsOn >= today) {
        parts.push(`${a.name} ends on ${fmtDate(a.endsOn)} — check its value.`);
      }
    }
  }

  for (const o of data.owed) {
    if (o.status === "open" && o.due && o.due < today) {
      parts.push(`${o.name} still owes ${fmt(o.amount)} for ${o.what || "a purchase"} (due ${fmtDate(o.due)}).`);
    }
  }

  return { text: parts.join(" "), count: parts.length };
}

/** The month-close transfer check, run over the demo transactions with the
 *  same rules as the real one (pairs must add to zero; unpaired transfers
 *  are listed). The fixture's one transfer is a complete pair, so a demo
 *  month close finds no problems. */
export function demoCloseMonthProblems(month: string, household: DemoHousehold = "us") {
  const { txns } = household === "india" ? buildIndiaTransactions() : buildTransactions();
  const live = txns.filter((t) => t.isTransfer || t.transferPairId !== "");
  const touched = live.filter((t) => t.month === month);
  const pairIds = new Set(touched.map((t) => t.transferPairId).filter((p) => p !== ""));
  const problems: {
    pairId: string; reason: string;
    legs: { txnId: string; date: string; merchant: string; accountName: string; amountCents: number }[];
  }[] = [];
  const legOf = (t: DemoTxn) => ({
    txnId: t.txnId, date: t.date, merchant: t.merchant, accountName: t.accountName,
    amountCents: Math.round(t.amount * 100),
  });
  for (const pairId of pairIds) {
    const legs = live.filter((t) => t.transferPairId === pairId);
    const total = legs.reduce((s, t) => s + Math.round(t.amount * 100), 0);
    if (legs.length === 1) {
      problems.push({ pairId, reason: "Only one side is in the books — the other side may be in an account that does not feed this record, or has not arrived yet.", legs: legs.map(legOf) });
    } else if (total !== 0) {
      problems.push({ pairId, reason: "The two sides do not add up to zero.", legs: legs.map(legOf) });
    }
  }
  for (const t of touched) {
    if (t.transferPairId === "") {
      problems.push({ pairId: "", reason: "Marked as moving your own money, but not linked to another side.", legs: [legOf(t)] });
    }
  }
  return { problems };
}
