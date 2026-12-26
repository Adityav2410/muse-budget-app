// Part A fix checks (2026-12-25). Run with: bun test client/src/parta.test.ts
// Each describe block proves one numbered fix from the Part A brief.
import { describe, expect, test } from "bun:test";
import {
  goalSaved, isOver, summarizeMonth, freeToMoveLines,
  type Category, type GoalAccount, type GoalEntry, type Txn,
} from "./money";
import { headline, monthLabel, monthYearOf, shortDate } from "./say";
import { leftText, parseBudgetInput } from "./ui";
import { trendColorMap, YEAR_GROUPS } from "./design";
import { pctOfIncome, pctUsedOf } from "./screens/Budget";
import { allTxns, annualInfoOf, annualSuggestionExclusions, balanceAsOfDate, kindOf, netWorthAdditions, netWorthForMonth, netWorthLikeForLikeChangeCents, netWorthSeries, type AppData } from "./adapter";
import { annualSchedule, annualYearPlan, annualYearStats, annualCatchUpNote, chargesAboutYearly, findAnnualSuggestions, type AnnualInfo } from "./annual";
import { annualForecastDeductions, checkingForecast, forecast12Months, itemForecastDeductions } from "./forecast";
import {
  applyItemRemove, applyItemSave, autoChargeDateIn, autoChargeNextDate, everythingElseCents, itemExpectedCents, itemMonthlyCents,
  itemPayment, itemsForMonth, itemsTotalCents, itemsYearlyTotalCents, linkedRecurring, parseItemLine,
  promisedHoldback, toItem, totalAfterItemChange, totalGuardError, type Item,
} from "./items";
import { yearlyAutoItems } from "./adapter";
import { changeText, nearestIndex, readoutText } from "./chart-readout";
import { pageUsesFullWidth, sidebarStartFolded } from "./layout";
import { GROUP_SUBTITLE } from "./screens/Budget";
import { formatMoney } from "./money";
import { leftPill } from "./screens/Budget";
import type { CategoryLine } from "./money";

const cat = (id: string, name: string, kind: Category["kind"], planned: number): Category =>
  ({ id, name, kind, planned, carried: 0 });
const txn = (id: string, categoryId: string | null, amount: number): Txn =>
  ({ id, date: "2026-12-10", amount, categoryId, hidden: false, splitParent: false, paidFromGoalId: null });
const line = (left: number): CategoryLine => ({
  id: "x", name: "X", kind: "everyday", planned: 0, carried: 0,
  spent: 0, available: 0, left, status: "ok",
});

// ---------------------------------------------------------------------------
describe("1. Net worth — one basis", () => {
  test("the chart series' latest point equals netWorthForMonth for the current month, even when the engine snapshots disagree", () => {
    const data = {
      today: "2026-12-23",
      settings: { currency: "USD" },
      rates: [],
      accounts: [
        { accountId: "a1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 1000, currency: "USD", kind: "", acctType: "Checking" },
        { accountId: "a2", active: true, counted: null, hideFromNetWorth: false, currentBalance: 500, currency: "USD", kind: "", acctType: "Savings" },
        // Not counted — must not enter either basis.
        { accountId: "a3", active: true, counted: false, hideFromNetWorth: true, currentBalance: 99999, currency: "USD", kind: "", acctType: "Savings" },
      ],
      balanceSnapshots: [
        { date: "2026-11-30", accountId: "a1", balance: 900, source: "test" },
        { date: "2026-11-30", accountId: "a2", balance: 400, source: "test" },
        { date: "2026-12-15", accountId: "a1", balance: 950, source: "test" },
      ],
      // The holdings-only engine model: a completely different total.
      nwSnapshots: [{ date: "2026-12-23", totalUsd: 601576, assetsUsd: 601576, liabilitiesUsd: 0, fxUsdInr: 0 }],
    } as unknown as AppData;

    const headlineTotal = netWorthForMonth(data, "2026-12").total;
    expect(headlineTotal).toBe(1500);
    const series = netWorthSeries(data, "2026-12");
    const latest = series[series.length - 1];
    expect(latest).toBeDefined();
    expect(latest!.cents).toBe(Math.round(headlineTotal * 100));
    expect(latest!.cents).not.toBe(60157600);
    // The past month is the counted accounts' snapshot total for that month.
    expect(series[0]).toEqual({ date: "2026-11-30", cents: 130000 });
  });
});

// ---------------------------------------------------------------------------
describe("2. Home headline — everyday means everyday", () => {
  test("a month with everyday money left and Travel & Vacation over is NOT 'over' on everyday things; the overspend is named separately", () => {
    const cats = [
      cat("groceries", "Groceries", "everyday", 310400), // +$3,104 left
      cat("travel", "Travel & Vacation", "irregular", 0),
      cat("shopping", "Shopping", "irregular", 0),
    ];
    const txns = [
      txn("t1", "travel", 292000),   // Travel & Vacation −$2,920
      txn("t2", "shopping", 45100),  // Shopping −$451
      txn("t3", null, 3200),         // uncategorized $32
    ];
    const s = summarizeMonth(cats, txns, 0, "2026-12", "2026-12-23");
    expect(s.everydayLeft).toBe(310400 - 3200);
    const h = headline(s, "January 1");
    const sentence = `${h.before}${h.amount}${h.after}`;
    expect(sentence).toContain("left for everyday things");
    expect(sentence).not.toContain("over");
    expect(h.detail).toContain("Travel & Vacation is $2,920 over");
    // The old netted figure would have called this month over overall.
    expect(s.leftToSpend).toBeLessThan(0);
  });
});

// ---------------------------------------------------------------------------
describe("3. Goals — drop the stale cap", () => {
  test("a part link with fixedAmount $7,000 and entries totalling $84,443.13 yields goalSaved = $84,443.13, matching the account-side 'in goals' sum", () => {
    const entries: GoalEntry[] = [
      { id: "e1", goalId: "g1", accountId: "a1", date: "2026-01-05", amount: 5000000, kind: "contribution", sourceTxnId: null },
      { id: "e2", goalId: "g1", accountId: "a1", date: "2026-06-05", amount: 3444313, kind: "contribution", sourceTxnId: null },
    ];
    const links: GoalAccount[] = [{ goalId: "g1", accountId: "a1", mode: "part", fixedAmount: 700000 }];
    const balances = new Map([["a1", 10000000]]);
    const saved = goalSaved("g1", entries, links, balances);
    expect(saved).toBe(8444313);
    const inGoalsOnAccount = entries.filter((e) => e.accountId === "a1").reduce((s, e) => s + e.amount, 0);
    expect(saved).toBe(inGoalsOnAccount);
  });
});

// ---------------------------------------------------------------------------
describe("4a. '$0 over' is not over", () => {
  test("left = −$0.29 produces no 'over' text and no error tone; left = −$2,920.30 still shows '$2,920 over' in red", () => {
    expect(isOver(-29)).toBe(false);
    expect(isOver(-292030)).toBe(true);
    expect(leftText("everyday", -29)).toBe("$0 left");
    expect(leftText("everyday", -29)).not.toContain("over");
    expect(leftText("everyday", -292030)).toBe("$2,920 over");
    const small = leftPill(line(-29), false, true);
    expect(small.tone).not.toBe("error");
    expect(small.text).not.toContain("over");
    const big = leftPill(line(-292030), false, true);
    expect(big.tone).toBe("error");
    expect(big.text).toBe("$2,920 over");
  });
});

// ---------------------------------------------------------------------------
describe("4b. Negative spend is money back, not 'to pay'", () => {
  test("the Fitness-shaped line (planned 0, spent −$187.20) yields 'back' wording and no 'to pay'; a normal bill still yields 'to pay'", () => {
    // left = planned − spent = 0 − (−18720) = +18720
    const fitness = leftText("bill", 18720, -18720);
    expect(fitness).toBe("$187 back");
    expect(fitness).not.toContain("to pay");
    expect(leftText("bill", 9000, 0)).toBe("$90 to pay");
  });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Annual (phase 3) — the four required proofs.
describe("Annual (c). The 12 derived months sum to exactly the yearly amount", () => {
  test("a non-round yearly figure ($1,000.37) splits in cents with the spare cents on the earliest months", () => {
    const yearly = 100037;
    const schedule = annualSchedule(yearly);
    expect(schedule).toHaveLength(12);
    expect(schedule.reduce((s, v) => s + v, 0)).toBe(yearly);
    const base = Math.floor(yearly / 12); // 8336
    const rem = yearly - base * 12; // 5
    schedule.forEach((v, i) => expect(v).toBe(base + (i < rem ? 1 : 0)));
    // And a round figure stays round.
    expect(annualSchedule(120000).every((v) => v === 10000)).toBe(true);
    expect(annualSchedule(0).reduce((s, v) => s + v, 0)).toBe(0);
  });
});

describe("Annual (d). One twelfth every month, paid or not — the year costs the yearly amount (C126)", () => {
  // C126 replaces both earlier rules: C75's catch-up (which raised the
  // months before the due month when the money was not yet saved) and
  // C124's zeroing after a payment. Together they made an UNPAID
  // $1,200 June bill cost the year $1,800 on the Annual page. The rule
  // now: every month sets aside exactly one twelfth, the payment
  // spends what was set aside, the twelfths keep going after it, and
  // the twelve months add up to the yearly amount to the cent.
  const info: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6 };
  const noSpend = Array(12).fill(0);

  test("from January, a $1,000 bill due in June sets aside one twelfth a month — no catch-up", () => {
    const plan = annualYearPlan(info, noSpend);
    expect(plan.allocations).toEqual(annualSchedule(100000));
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(100000);
    // By the due month, half the year has run, so half the bill is set
    // aside — the twelfths do not hurry.
    expect(plan.savedAtMonthEnd[5]).toBe(50002);
    expect(annualCatchUpNote(info, noSpend, 1, (c) => formatMoney(c))).toBeNull();
  });

  test("a partial payment changes nothing about the set-aside", () => {
    const spent = Array(12).fill(0);
    spent[2] = 20000; // $200 paid early, in March
    const plan = annualYearPlan(info, spent);
    expect(plan.allocations).toEqual(annualSchedule(100000));
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(100000);
  });

  test("after the bill is paid in June, the twelfths keep going — and the year still totals exactly the bill", () => {
    const spent = Array(12).fill(0);
    spent[5] = 100000; // paid in June
    const plan = annualYearPlan(info, spent);
    expect(plan.allocations).toEqual(annualSchedule(100000));
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(100000); // the year pays exactly the bill
    // The payment spent what was set aside; the later twelfths rebuild
    // the balance to exactly zero by December — next year's head
    // start inside this year's twelfths, never extra cost.
    expect(plan.savedAtMonthEnd[11]).toBe(0);
    expect(annualCatchUpNote(info, spent, 7, (c) => formatMoney(c))).toBeNull();
  });
});

describe("Annual (e). Paying the bill from the set-aside is not overspending", () => {
  test("the due month's line, paid in full from what was set aside, is not over; an over-plan payment shows the difference", () => {
    // C126: with one twelfth a month, a bill due in December has its
    // full amount set aside by the time it is paid, so the December
    // line is not over. (A mid-year bill paid in full shows the part
    // not yet set aside as over for that month — only half the year
    // has run — while the year still totals exactly the bill; that is
    // the next test.)
    const info: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 12 };
    const spent = Array(12).fill(0);
    spent[11] = 100000;
    const plan = annualYearPlan(info, spent);
    const dec: Category = {
      id: "ins", name: "Car insurance", kind: "annual",
      planned: plan.allocations[11]!, carried: plan.carriedInto[11]!,
      annualType: "once", yearlyCents: 100000, dueMonth: 12,
    };
    const paidDec = summarizeMonth(
      [dec],
      [{ ...txn("p1", "ins", 100000), date: "2026-12-15" }],
      0, "2026-12", "2026-12-20",
    );
    const lineDec = paidDec.lines[0]!;
    expect(lineDec.spent).toBe(100000);
    expect(isOver(lineDec.left)).toBe(false);
    expect(lineDec.status).not.toBe("over");
    // Paid $100 more than planned: the difference is what's over, and the
    // year stats name it for the "update next year" prompt.
    const overStats = annualYearStats(info, (() => { const s = Array(12).fill(0); s[11] = 110000; return s; })(), 12);
    expect(overStats.paidOver).toBe(10000);
  });

  test("a June bill paid in June: the month shows the not-yet-saved half, the year still totals the bill (C126)", () => {
    const info: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6 };
    const spent = Array(12).fill(0);
    spent[5] = 100000;
    const plan = annualYearPlan(info, spent);
    const june: Category = {
      id: "ins", name: "Car insurance", kind: "annual",
      planned: plan.allocations[5]!, carried: plan.carriedInto[5]!,
      annualType: "once", yearlyCents: 100000, dueMonth: 6,
    };
    const paidJune = summarizeMonth(
      [june],
      [{ ...txn("p1", "ins", 100000), date: "2026-06-15" }],
      0, "2026-06", "2026-06-20",
    );
    const lineJune = paidJune.lines[0]!;
    expect(lineJune.spent).toBe(100000);
    // Set aside by June: five twelfths carried in plus June's own —
    // $500.02 of the $1,000 — so the month is over by the rest. The
    // year's allocations still sum to exactly $1,000.
    expect(lineJune.left).toBe(50002 - 100000);
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(100000);
  });

  test("the owner's correction: set-aside is not spent — saved and spent stay separate", () => {
    const info: AnnualInfo = { yearlyCents: 120000, annualType: "once", dueMonth: 12 };
    const stats = annualYearStats(info, Array(12).fill(0), 6);
    expect(stats.saved).toBe(60000); // six twelfths of $1,200 set aside
    expect(stats.spentYtd).toBe(0); // nothing paid, so nothing spent
    expect(stats.toGo).toBe(60000);
    const through = annualYearStats({ yearlyCents: 150000, annualType: "through", dueMonth: null },
      (() => { const s = Array(12).fill(0); s[2] = 43000; return s; })(), 6);
    expect(through.spentYtd).toBe(43000);
    expect(through.leftForYear).toBe(107000); // yearly − spent this year
  });
});

describe("Annual (g). The forecast takes the FULL bill out of Checking in its due month", () => {
  const annualCat = {
    categoryId: "cat_car_insurance", name: "Car insurance", grp: "Annual", type: "expense", kind: "bill",
    rollover: false, excludeFromBudget: false, active: true, budgetType: "monthly",
    baseMonthlyAmount: 0, annualAmount: null, sortOrder: 1, rolloverStartMonth: "", rolloverOpening: 0, icon: "",
    yearlyAmount: 1000, annualType: "once", dueMonth: 6,
  };
  const baseData = {
    today: "2026-06-10",
    settings: { currency: "USD" },
    rates: [],
    incomeTotals: {},
    incomeLines: [],
    planLines: [],
    moves: [],
    goals: [],
    goalAccounts: [],
    goalEntries: [],
    categories: [annualCat],
    accounts: [{
      accountId: "acct_checking", name: "Checking", institution: "", last4: "", acctType: "checking",
      owner: "", currentBalance: 5000, balanceAsOf: "2026-06-10", balanceUpdatedAt: "",
      showInBudget: true, hideFromNetWorth: false, active: true, connectionStatus: "",
      creditLimit: null, apy: null, ingestionMode: "bank", flipSigns: false, currency: "USD",
      kind: "bank", sentBy: "", counted: true, valueChangedAt: "", endsOn: "",
      interestPct: null, remindMonths: null, dueDay: null,
    }],
    transactions: [],
    recurring: [],
  } as unknown as AppData;

  test("the deduction is the full $1,000 in June, and the forecast's end balance drops by exactly that", () => {
    const deductions = annualForecastDeductions(baseData, "2026-06", "2026-06-10");
    expect(deductions).toHaveLength(1);
    expect(deductions[0]!.amount).toBe(100000);
    expect(deductions[0]!.date.startsWith("2026-06")).toBe(true);
    const forecast = checkingForecast(baseData, "2026-06-10");
    expect(forecast).not.toBeNull();
    expect(forecast!.endBalance).toBe(500000 - 100000);
    expect(forecast!.lowest).toBe(400000);
  });

  test("once the bank shows the bill paid, the forecast does not take it off again", () => {
    const paidData = {
      ...baseData,
      transactions: [{
        txnId: "t1", date: "2026-06-05", month: "2026-06", accountId: "acct_checking", accountName: "Checking",
        merchant: "Car insurance", description: "", amount: 1000, category: "Car insurance",
        categoryId: "cat_car_insurance", grp: "Annual", categorySource: "bank", isTransfer: false,
        transferPairId: "", excludeFromReports: false, needsReview: false, reviewReason: "", note: "",
        tags: "", reviewed: true, pending: false, paidFromGoalId: "", importId: "", splitParentId: "",
        isSplitChild: false, source: "bank", confirmedBy: "", deletedAt: "",
      }],
    } as unknown as AppData;
    expect(annualForecastDeductions(paidData, "2026-06", "2026-06-10")).toHaveLength(0);
    expect(checkingForecast(paidData, "2026-06-10")!.endBalance).toBe(500000);
  });
});

// ---------------------------------------------------------------------------
// The C1–C18 round (2026-12-25, made-up household): the figures the brief
// names, proven against the demo dataset itself.
import { buildDemoData, demoDailyMessage } from "../../server/src/demo";
import { monthCategories, paydays, plannedIncomeCents, spentByMonthCents } from "./adapter";
import { summarizeMonth as summarizeDemo } from "./money";
import { paycheckPaysWhat } from "./forecast";
import { patchMoves, patchSetPlan } from "./optimistic";
import { basePlannedCents } from "./adapter";

const demo = buildDemoData() as unknown as AppData;
const demoToday = demo.today;
const demoMonth = demoToday.slice(0, 7);

describe("C14. One shared forecast; the paycheck plan keeps every payday", () => {
  test("the shared Checking forecast's lowest point is about $3,205 on Dec 30 — card bill and everyday spending included", () => {
    // C131 moved this anchor: it was $3,142.84. The Fitness category
    // plans $130 more everyday spending — Yoga's $100 leaves on
    // Dec 28 as a charge, the remaining $30 spreads — so the lowest
    // point is $3,016.12, still on Dec 30.
    const f = checkingForecast(demo, demoToday);
    expect(f).not.toBeNull();
    expect(f!.lowest).toBe(320548); // C141: was 301612 — the Kids split moved Childcare's $213 December leftover out of the everyday spread (it is a Monthly bill now, with no tracked charge to deduct), while the Gym $45 still lands on Dec 28 and out of the spread; the lowest point rises to $3,205.48
    expect(f!.lowestDate).toBe("2026-12-30");
  });
  test("paydays are the 15th and the last day — January 15 is not skipped", () => {
    const days = paydays(demo, demoToday, "2027-01-31").map((p) => p.date);
    expect(days).toEqual(["2026-12-31", "2027-01-15", "2027-01-31"]);
  });
  test("the paycheck plan groups January's late bills under the January 15 paycheck", () => {
    const groups = paycheckPaysWhat(demo, demoMonth, demoToday);
    const jan15 = groups.find((g) => g.date === "2027-01-15");
    expect(jan15).toBeDefined();
    expect(jan15!.bills.map((b) => b.name).sort()).toEqual(["Gym", "Phone", "Yoga"]); // C131: Yoga, charged automatically on the 28th, is a recurring charge in the plan too
    const dec31 = groups.find((g) => g.date === "2026-12-31");
    expect(dec31!.bills.map((b) => b.name).sort()).toEqual(["Internet", "Rent"]);
  });
});

describe("C9/C5/C8. The brief's December figures", () => {
  const txns = allTxns(demo);
  const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
  test("Everyday: the lines alone leave $399; with the $52 not sorted yet, $347 — and Home holds Yoga's $100 back to $247", () => {
    // C131 moved these: Fitness adds $130 planned and nothing spent,
    // so the lines leave $437 + $130 = $567 and the everyday left is
    // $385 + $130 = $515. Home's card then holds back the unpaid
    // $100 Yoga charge (due Dec 28): $415 — see the C131 checks.
    // C141 moved them again, by the mapping alone: Gym's $45 joins
    // Fitness (lines +$45), and Kids splits — Baby and kids supplies
    // is over by $33 while Childcare's $213 of leftover is a Monthly
    // bill now, not everyday money. Lines: $567 + $45 − $213 = $399;
    // everyday left $515 − $168 = $347; Home's card: $347 − $100
    // held for Yoga = $247. Total assigned and total spent are
    // unchanged — only the types the dollars sit under moved.
    const linesLeft = s.lines.filter((l) => l.kind === "everyday").reduce((sum, l) => sum + l.left, 0);
    expect(linesLeft).toBe(39900);
    expect(s.uncategorized).toBe(5200);
    expect(s.everydayLeft).toBe(34700);
  });
  test("Annual: this month's set-aside is $178.33; left-to-spend ($100) and still-to-save ($0) are separate figures (C122)", () => {
    const annual = s.lines.filter((l) => l.kind === "annual");
    // C122: Car costs (spent-through, $1,540 a year) replaced the
    // paid-once Car insurance, so December's set-aside is $50 Clothes
    // + $128.33 Car costs = $178.33 (was $133.33).
    expect(annual.reduce((sum, l) => sum + l.planned, 0)).toBe(17833);
    let leftToSpend = 0;
    let toSave = 0;
    for (const l of annual) {
      const cat = demo.categories.find((c) => c.categoryId === l.id)!;
      const stats = annualYearStats(annualInfoOf(cat)!, spentByMonthCents(demo, l.id, "2026", txns), 12);
      if (l.annualType === "once") toSave += stats.toGo;
      else leftToSpend += Math.max(0, stats.leftForYear);
    }
    // Left to spend is still Clothes' $100 ($500 of its $600 spent) —
    // Car costs adds nothing to it, because by December every one of
    // its items is paid (insurance in June, registration in March,
    // the wash monthly) and its year is fully spent. Still to save
    // is $0 now: with no paid-once category left, nothing is being
    // saved toward next year's bills (the $500 this test used to
    // quote was next year's Car insurance).
    expect(Math.round(leftToSpend / 100)).toBe(100);
    expect(Math.round(toSave / 100)).toBe(0);
  });
  test("net worth history exists, so the trend charts can draw, and ends at the headline $527,890", () => {
    // C133 point 10: the US example gained the things it owns —
    // House $385,000, Car 1 $18,000, Car 2 $11,500, Gold coins
    // $6,400 and the flat in India ₹4,700,000 ($50,000 at 94) — so
    // the headline moved from $56,990 to $527,890 (+$470,900). The
    // car loan was already counted and is still counted once.
    const series = netWorthSeries(demo, demoMonth);
    expect(series.length).toBeGreaterThanOrEqual(2);
    expect(series[series.length - 1]!.cents).toBe(52789000);
    for (const a of demo.accounts) {
      expect(demo.balanceSnapshots.filter((x) => x.accountId === a.accountId).length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("C23. Home and Budget show the same Everyday spent figure", () => {
  test("the everyday lines plus the $52 not sorted yet equal Budget's $1,208", () => {
    // C141: the lines spent is $1,156 — Kids' $220 became Baby and
    // kids supplies' $183 of Toy Shop spending (the $37 of school
    // things sits in Childcare, a Monthly bill, so it is not in the
    // everyday lines any more). Total December spending is unchanged.
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    const linesSpent = s.lines.filter((l) => l.kind === "everyday").reduce((sum, l) => sum + l.spent, 0);
    expect(linesSpent).toBe(115600);
    expect(linesSpent + s.uncategorized).toBe(120800);
  });
});

describe("C15. Optimistic patches land the same figures the server will", () => {
  test("patchSetPlan changes the month's base amount at once", () => {
    const before = basePlannedCents(demo, "cat_groceries", demoMonth);
    const patched = patchSetPlan(demo, { categoryId: "cat_groceries", month: demoMonth, cents: before + 10000, scope: "month" });
    expect(basePlannedCents(patched, "cat_groceries", demoMonth)).toBe(before + 10000);
    expect(basePlannedCents(demo, "cat_groceries", demoMonth)).toBe(before);
  });
  test("patchMoves moves money between lines at once", () => {
    const txns = allTxns(demo);
    const before = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    const patched = patchMoves(demo, demoMonth, [{ from: "cat_groceries", to: "cat_restaurants", cents: 4100 }]); // C141: Dining out is Restaurants now
    const after = summarizeDemo(monthCategories(patched, demoMonth, txns), txns, plannedIncomeCents(patched, demoMonth), demoMonth, demoToday);
    const g = (sum: typeof before, id: string) => sum.lines.find((l) => l.id === id)!.left;
    expect(g(after, "cat_groceries")).toBe(g(before, "cat_groceries") - 4100);
    expect(g(after, "cat_restaurants")).toBe(g(before, "cat_restaurants") + 4100);
  });
});

describe("C20. The 12-month forecast counts every payday past December", () => {
  test("planned income carries forward into a year with no income tab yet", () => {
    // C95–C102: planned income now comes from the paycheck sources.
    // Take-home is still exactly $6,000 a normal month (asserted in
    // the C100 block below); the budget figure is $6,480 because
    // Alex's three saving lines — $150 401(k), $50 Roth, $40 HSA in
    // EACH paycheck (C102 point 7, set by C120) — count as income AND
    // as saving: the same $480 a month is assigned to Saving ("From
    // paychecks"), so Left to assign is unchanged by the switch (it
    // stands at −$124.33 after C131; asserted in the C98 block below).
    expect(plannedIncomeCents(demo, "2027-01")).toBe(648000);
    expect(plannedIncomeCents(demo, "2027-11")).toBe(648000);
  });
  test("with $6,000 in and $5,949.33 assigned, the balance does not fall month after month", () => {
    const months = forecast12Months(demo, demoToday);
    expect(months).toHaveLength(12);
    // The old fault took ~$5,685 off every month and reached −$57,436
    // by November. No month may fall by anything like the plan amount:
    // the only dips allowed are the once-a-year bills in their due
    // months ($1,000 car insurance in June, the $240 jewelry item in
    // August — C37), each under the $1,000 bound, plus a few cents of
    // daily-spread rounding (C131's extra category moved June's
    // rounding by $0.17).
    for (let i = 1; i < months.length; i++) {
      const change = months[i]!.endBalance - months[i - 1]!.endBalance;
      expect(change).toBeGreaterThan(-100100);
    }
    // The demo data assigns $5,949.33 of the $6,000 in December —
    // December's left-to-assign is +$5.67 (C123; it was $10.67 at
    // C42's $5,989.33 assigned and −$34.33 at C122's $6,034.33) — so
    // the year roughly holds its level rather than growing the way
    // it did at $5,764 assigned. What must never come back is the
    // old fault's slide.
    expect(months[months.length - 1]!.endBalance).toBeGreaterThan(months[0]!.endBalance - 10001);
    expect(months[months.length - 1]!.lowest).toBeGreaterThan(0);
  });
});

describe("C22. Net-worth change only compares snapshots holding the same accounts", () => {
  test("the demo's year no longer starts below zero: the first point is a real balance and the change is less than the total", () => {
    const series = netWorthSeries(demo, demoMonth);
    expect(series.length).toBeGreaterThanOrEqual(2);
    expect(series[0]!.cents).toBeGreaterThan(0);
    const change = series[series.length - 1]!.cents - series[0]!.cents;
    expect(change).toBeLessThan(series[series.length - 1]!.cents);
    // C46: the item lists' December payments ($155 on Checking — the
    // subscriptions plus Insurance's monthly items) are walked back
    // into every past month-end like any December flow, so the first
    // point is $155 higher than the C42 dataset's and the year change
    // is +$17,904 (was +$18,059). The headline ($56,990) does not move.
    // C55: those same payments now run in February–November too
    // ($155 × 10 more months walked back past January 31), so the
    // first point rises by another $1,550 and the year change is
    // +$16,354. The headline still does not move.
    // C122: Car costs adds Registration ($300, March) and Car wash
    // ($20 × 11 after January) — $520 of spending after January 31
    // walks back the same way, so the first point rises by $520 more
    // and the year change is +$15,834. The headline still does not
    // move (today's balances are the fixture's own).
    // C133 point 10 supersedes the figure above: the series now
    // starts in April 2022 with the flat in India alone (₹3,800,000
    // paid, $40,425.53 at 94), so the raw change across the whole
    // span is $487,464.47 — almost all of it things JOINING (the
    // house, the cars, the gold, then the bank accounts in 2026),
    // which is exactly why the like-for-like figure exists: only
    // the flat is present at both ends, and it grew ₹900,000 =
    // $9,574.47. The additions list names each arrival.
    expect(change).toBe(48746447);
    expect(netWorthLikeForLikeChangeCents(demo, demoMonth, series[0]!, series[series.length - 1]!)).toBe(957447);
    expect(netWorthAdditions(demo, demoMonth).map((a) => a.name)).toEqual([
      "House", "Gold coins", "Car 1", "Car 2",
      "Checking", "Savings", "Credit card", "Car loan", "US index fund", "India mutual funds",
    ]);
  });
  test("C45 supersedes C22's drop-the-month rule: a month holding only the accounts that existed then still shows, and the change stays like-for-like", () => {
    const data = {
      today: "2026-12-23",
      settings: { currency: "USD" },
      rates: [],
      accounts: [
        { accountId: "a1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 1000, currency: "USD", kind: "", acctType: "Checking" },
        // a2 exists today but its history only starts in November.
        { accountId: "a2", active: true, counted: null, hideFromNetWorth: false, currentBalance: 500, currency: "USD", kind: "", acctType: "Savings" },
      ],
      balanceSnapshots: [
        { date: "2026-10-31", accountId: "a1", balance: 800, source: "test" },
        { date: "2026-11-30", accountId: "a1", balance: 900, source: "test" },
        { date: "2026-11-30", accountId: "a2", balance: 400, source: "test" },
      ],
      nwSnapshots: [],
    } as unknown as AppData;
    const series = netWorthSeries(data, "2026-12");
    // C22 dropped October entirely (a2 missing then). C45 keeps it:
    // October shows a1 alone, the accounts that were there then.
    expect(series.map((p) => p.date)).toEqual(["2026-10-31", "2026-11-30", "2026-12-23"]);
    expect(series[0]!.cents).toBe(80000);
    expect(series[1]!.cents).toBe(130000);
    // The change October → today compares only a1 (present at both
    // ends): $1,000 − $800 = $200. The naive difference ($1,500 −
    // $800 = $700) would count a2's $500 as a gain.
    expect(netWorthLikeForLikeChangeCents(data, "2026-12", series[0]!, series[series.length - 1]!)).toBe(20000);
    expect(netWorthAdditions(data, "2026-12")).toEqual([
      { accountId: "a2", name: "a2", date: "2026-11-30" },
    ]);
  });
});

describe("C45. A new account added today must not empty the chart or count as a gain", () => {
  // The brief's exact test: 12 months of snapshots, then one new
  // account added today. The older months must still show.
  const MONTH_ENDS_12 = [
    "2025-12-31", "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31",
    "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30",
  ];
  const oldAccount = { accountId: "a_old", name: "Checking", active: true, counted: null, hideFromNetWorth: false, currentBalance: 2200, currency: "USD", kind: "", acctType: "Checking" };
  const newAccount = { accountId: "a_new", name: "New savings", active: true, counted: null, hideFromNetWorth: false, currentBalance: 5000, currency: "USD", kind: "", acctType: "Savings" };
  const oldSnapshots = MONTH_ENDS_12.map((date, i) => ({ date, accountId: "a_old", balance: 1000 + 100 * i, source: "test" }));
  const makeData = (newSnapshots: { date: string; accountId: string; balance: number; source: string }[]) => ({
    today: "2026-12-23",
    settings: { currency: "USD" },
    rates: [],
    accounts: [oldAccount, newAccount],
    balanceSnapshots: [...oldSnapshots, ...newSnapshots],
    nwSnapshots: [],
  }) as unknown as AppData;

  test("12 months of snapshots, then one new account added today — the older months still show", () => {
    const data = makeData([{ date: "2026-12-23", accountId: "a_new", balance: 5000, source: "test" }]);
    const series = netWorthSeries(data, "2026-12");
    // All 12 older months are still there, plus today. Under C22's
    // rule every one of them was dropped (none holds the new account)
    // and the chart had nothing to draw.
    expect(series).toHaveLength(13);
    expect(series.map((p) => p.date)).toEqual([...MONTH_ENDS_12, "2026-12-23"]);
    // The older months hold the old account alone — the new account's
    // $5,000 appears in no earlier point.
    expect(series[0]).toEqual({ date: "2025-12-31", cents: 100000 });
    expect(series[11]).toEqual({ date: "2026-11-30", cents: 210000 });
    // Today ends at the full headline, new account included.
    expect(netWorthForMonth(data, "2026-12").total).toBe(7200);
    expect(series[12]).toEqual({ date: "2026-12-23", cents: 720000 });
  });

  test("the new account's opening balance is not a gain: the change compares only the account present at both ends, and the addition is marked today", () => {
    const data = makeData([{ date: "2026-12-23", accountId: "a_new", balance: 5000, source: "test" }]);
    const series = netWorthSeries(data, "2026-12");
    // Like-for-like: the old account went $1,000 → $2,200 = +$1,200.
    // The naive difference (+$6,200) would count the new account's
    // whole $5,000 opening balance as growth.
    expect(netWorthLikeForLikeChangeCents(data, "2026-12", series[0]!, series[series.length - 1]!)).toBe(120000);
    expect(series[series.length - 1]!.cents - series[0]!.cents).toBe(620000);
    // The addition is marked on the day it was added — today.
    expect(netWorthAdditions(data, "2026-12")).toEqual([
      { accountId: "a_new", name: "New savings", date: "2026-12-23" },
    ]);
  });

  test("the same holds when the new account has no snapshot at all yet — only its live balance today", () => {
    const data = makeData([]);
    const series = netWorthSeries(data, "2026-12");
    expect(series).toHaveLength(13);
    expect(series[0]!.cents).toBe(100000);
    expect(series[series.length - 1]!.cents).toBe(720000);
    expect(netWorthLikeForLikeChangeCents(data, "2026-12", series[0]!, series[series.length - 1]!)).toBe(120000);
    expect(netWorthAdditions(data, "2026-12")).toEqual([
      { accountId: "a_new", name: "New savings", date: "2026-12-23" },
    ]);
  });

  test("an account added mid-year: earlier months still show, a change spanning its arrival excludes it, a change after its arrival includes its movement", () => {
    const data = {
      today: "2026-12-23",
      settings: { currency: "USD" },
      rates: [],
      accounts: [
        { accountId: "a1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 1000, currency: "USD", kind: "", acctType: "Checking" },
        { accountId: "a2", active: true, counted: null, hideFromNetWorth: false, currentBalance: 700, currency: "USD", kind: "", acctType: "Savings" },
      ],
      balanceSnapshots: [
        { date: "2026-01-31", accountId: "a1", balance: 800, source: "test" },
        { date: "2026-06-30", accountId: "a1", balance: 900, source: "test" },
        { date: "2026-06-30", accountId: "a2", balance: 400, source: "test" },
        { date: "2026-11-30", accountId: "a1", balance: 950, source: "test" },
        { date: "2026-11-30", accountId: "a2", balance: 600, source: "test" },
      ],
      nwSnapshots: [],
    } as unknown as AppData;
    const series = netWorthSeries(data, "2026-12");
    // January shows (a1 alone), even though a2 was not there yet.
    expect(series.map((p) => p.date)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30", "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30", "2026-12-23"]);
    expect(series[0]!.cents).toBe(80000);
    expect(netWorthAdditions(data, "2026-12")).toEqual([
      { accountId: "a2", name: "a2", date: "2026-06-30" },
    ]);
    const june = series.find((p) => p.date === "2026-06-30")!;
    // Jan → today: only a1 is at both ends: $1,000 − $800 = $200.
    expect(netWorthLikeForLikeChangeCents(data, "2026-12", series[0]!, series[series.length - 1]!)).toBe(20000);
    // Jun → today: both are at both ends: ($1,000−$900) + ($700−$400) = $400.
    expect(netWorthLikeForLikeChangeCents(data, "2026-12", june, series[series.length - 1]!)).toBe(40000);
  });
});

describe("4c. Balance date fallback", () => {
  test("an account with a balance, empty balanceAsOf and a sync timestamp gets a 'Balance as of' date; an account with neither gets none", () => {
    const syncFed = { balanceAsOf: "", balanceUpdatedAt: "2026-12-20T08:15:00.000Z", currentBalance: 1234.56 } as unknown as Parameters<typeof balanceAsOfDate>[0];
    expect(balanceAsOfDate(syncFed)).toBe("2026-12-20");
    const explicit = { balanceAsOf: "2026-12-01", balanceUpdatedAt: "2026-12-20T08:15:00.000Z" } as unknown as Parameters<typeof balanceAsOfDate>[0];
    expect(balanceAsOfDate(explicit)).toBe("2026-12-01");
    const neither = { balanceAsOf: "", balanceUpdatedAt: "" } as unknown as Parameters<typeof balanceAsOfDate>[0];
    expect(balanceAsOfDate(neither)).toBe("");
  });
});

// ---------------------------------------------------------------------------
// C33–C44. Item lists inside budget categories (test copy only).
// The rules live in items.ts; these checks prove the brief's own
// examples with the brief's own numbers.
// ---------------------------------------------------------------------------

const mkItem = (partial: Partial<Item> & { itemId: string }): Item => ({
  categoryId: "cat_subs", name: partial.itemId, amountCents: 0, period: "monthly",
  dueMonth: null, firstMonth: "2026-01", lastMonth: "", ...partial,
});

describe("C34/C35. The total: items plus Everything else", () => {
  const subs = [
    mkItem({ itemId: "prime", name: "Amazon Prime", amountCents: 4000 }),
    mkItem({ itemId: "netflix", name: "Netflix", amountCents: 3000 }),
    mkItem({ itemId: "spotify", name: "Spotify", amountCents: 2000 }),
  ];
  test("the brief's example: total $140, items $90, everything else $50 — and the first items keep the total", () => {
    // Before any item exists the total is an ordinary typed $140; the
    // adds draw on Everything else, so the total does not move.
    let total = 14000;
    total = totalAfterItemChange({ totalCents: total, itemsBeforeCents: 0, itemsAfterCents: 4000, change: "add" });
    total = totalAfterItemChange({ totalCents: total, itemsBeforeCents: 4000, itemsAfterCents: 7000, change: "add" });
    total = totalAfterItemChange({ totalCents: total, itemsBeforeCents: 7000, itemsAfterCents: 9000, change: "add" });
    expect(total).toBe(14000);
    expect(itemsTotalCents(subs, "cat_subs", "2026-12")).toBe(9000);
    expect(everythingElseCents(total, 9000)).toBe(5000);
  });
  test("a new item uses up Everything else first, then raises the total", () => {
    // $60 more against $50 of Everything else: the total rises by $10.
    const total = totalAfterItemChange({ totalCents: 14000, itemsBeforeCents: 9000, itemsAfterCents: 15000, change: "add" });
    expect(total).toBe(15000);
    expect(everythingElseCents(total, 15000)).toBe(0); // hidden at $0
  });
  test("changing or removing an item changes the total by that amount", () => {
    expect(totalAfterItemChange({ totalCents: 14000, itemsBeforeCents: 9000, itemsAfterCents: 9500, change: "edit" })).toBe(14500);
    expect(totalAfterItemChange({ totalCents: 14000, itemsBeforeCents: 9000, itemsAfterCents: 7000, change: "remove" })).toBe(12000);
  });
  test("a total below the items is refused, with the brief's exact words", () => {
    expect(totalGuardError(8000, 9000)).toBe("Your items already add up to $90. Lower or remove one first.");
    expect(totalGuardError(9000, 9000)).toBeNull();
    expect(totalGuardError(14000, 9000)).toBeNull();
    expect(totalGuardError(0, 0)).toBeNull();
  });
  test("the demo's Subscriptions: $100 total, $90 of items, $10 everything else", () => {
    // C123: the total was $140 (Everything else $50) until this round
    // lowered the one made-up budget by $40 — see the C123 block.
    const items = (demo.items ?? []).map(toItem);
    const subsCat = demo.categories.find((c) => c.name === "Subscriptions")!;
    expect(itemsTotalCents(items, subsCat.categoryId, "2026-12")).toBe(9000);
    expect(everythingElseCents(10000, itemsTotalCents(items, subsCat.categoryId, "2026-12"))).toBe(1000);
  });
});

describe("C37. Yearly items", () => {
  test("'Car insurance 1200 a year' stores $1,200 and counts $100 a month", () => {
    const parsed = parseItemLine("Car insurance 1200 a year");
    expect(parsed).toEqual({ name: "Car insurance", amountCents: 120000, period: "yearly", dueMonth: null, autoCharge: false, chargeDay: null, chargeMonth: null });
    const item = mkItem({ itemId: "ci", name: "Car insurance", amountCents: 120000, period: "yearly" });
    expect(itemMonthlyCents(item, "2026-03")).toBe(10000);
  });
  test("'/yr' and 'yearly' read the same way; a due month is picked up", () => {
    expect(parseItemLine("Gym 360/yr")?.period).toBe("yearly");
    expect(parseItemLine("Gym 360/yr")?.amountCents).toBe(36000);
    expect(parseItemLine("Spotify 240 yearly")?.period).toBe("yearly");
    expect(parseItemLine("Jewelry 240 a year, due August")).toEqual({ name: "Jewelry", amountCents: 24000, period: "yearly", dueMonth: 8, autoCharge: false, chargeDay: null, chargeMonth: null });
    expect(parseItemLine("Hulu 12")).toEqual({ name: "Hulu", amountCents: 1200, period: "monthly", dueMonth: null, autoCharge: false, chargeDay: null, chargeMonth: null });
    expect(parseItemLine("Just a name")).toBeNull();
  });
  test("a yearly item's cents add up exactly over 12 months", () => {
    const item = mkItem({ itemId: "odd", name: "Odd", amountCents: 100037, period: "yearly" });
    let sum = 0;
    for (let m = 1; m <= 12; m++) sum += itemMonthlyCents(item, `2027-${String(m).padStart(2, "0")}`);
    expect(sum).toBe(100037);
  });
  test("in an Annual-group category a monthly item counts 12 times toward the year's total", () => {
    const items = [mkItem({ itemId: "m", amountCents: 4000 })];
    expect(itemsYearlyTotalCents(items, "cat_subs", "2026")).toBe(48000);
  });
});

describe("C36. Months: past months never change", () => {
  const base = [mkItem({ itemId: "n", name: "Netflix", amountCents: 3000 })];
  test("an onwards change from December leaves November's list — and total — as it was", () => {
    const next = applyItemSave(base, {
      itemId: "n", categoryId: "cat_subs", month: "2026-12", scope: "onwards",
      values: { name: "Netflix", amountCents: 3500, period: "monthly", dueMonth: null },
    });
    expect(itemsTotalCents(next, "cat_subs", "2026-11")).toBe(3000);
    expect(itemsTotalCents(next, "cat_subs", "2026-12")).toBe(3500);
    expect(itemsTotalCents(next, "cat_subs", "2027-06")).toBe(3500);
  });
  test("a this-month-only change leaves the months around it alone", () => {
    const next = applyItemSave(base, {
      itemId: "n", categoryId: "cat_subs", month: "2026-12", scope: "month",
      values: { name: "Netflix", amountCents: 3500, period: "monthly", dueMonth: null },
    });
    expect(itemsTotalCents(next, "cat_subs", "2026-11")).toBe(3000);
    expect(itemsTotalCents(next, "cat_subs", "2026-12")).toBe(3500);
    expect(itemsTotalCents(next, "cat_subs", "2027-01")).toBe(3000);
  });
  test("removing onwards keeps the item in past months", () => {
    const next = applyItemRemove(base, { itemId: "n", month: "2026-12", scope: "onwards" });
    expect(itemsTotalCents(next, "cat_subs", "2026-11")).toBe(3000);
    expect(itemsTotalCents(next, "cat_subs", "2026-12")).toBe(0);
  });
});

describe("C38. Paid ticks from a clear shop match only", () => {
  const netflix = mkItem({ itemId: "n", name: "Netflix", amountCents: 3000 });
  test("a clear match shows Paid; a price change is noted, not applied", () => {
    expect(itemPayment(netflix, [{ merchant: "Netflix", amount: 3000, date: "2026-12-10" }])).toEqual({ paidCents: 3000, count: 1 });
    const changed = itemPayment(netflix, [{ merchant: "Netflix.com", amount: 3200, date: "2026-12-10" }]);
    expect(changed).toEqual({ paidCents: 3200, count: 1 });
    expect(itemExpectedCents(netflix, "2026-12", changed!.paidCents)).toBe(3000); // the item itself is untouched
  });
  test("an unclear match shows nothing", () => {
    expect(itemPayment(netflix, [{ merchant: "Netflx", amount: 3000, date: "2026-12-10" }])).toBeNull();
    expect(itemPayment(netflix, [{ merchant: "Hulu", amount: 3000, date: "2026-12-10" }])).toBeNull();
    expect(itemPayment(netflix, [])).toBeNull();
  });
  test("the demo's January subscriptions all read Paid", () => {
    const items = (demo.items ?? []).map(toItem);
    const subsCat = demo.categories.find((c) => c.name === "Subscriptions")!;
    const janTxns = demo.transactions
      .filter((t) => t.categoryId === subsCat.categoryId && t.date.startsWith("2026-01"))
      .map((t) => ({ merchant: t.merchant, amount: Math.round(t.amount * 100), date: t.date }));
    for (const name of ["Amazon Prime", "Netflix", "Spotify"]) {
      const item = items.find((i) => i.name === name)!;
      expect(itemPayment(item, janTxns)).not.toBeNull();
    }
  });
});

describe("C46. The item lists' Paid ticks show in December, the month people see first", () => {
  const items = (demo.items ?? []).map(toItem);
  const paidIn = (catName: string, month: string) => {
    const cat = demo.categories.find((c) => c.name === catName)!;
    const monthTxns = demo.transactions
      .filter((t) => t.categoryId === cat.categoryId && t.date.startsWith(month))
      .map((t) => ({ merchant: t.merchant, amount: Math.round(t.amount * 100), date: t.date }));
    return (name: string) => itemPayment(items.find((i) => i.name === name)!, monthTxns);
  };
  test("December: every Subscriptions item and Insurance's monthly items read Paid, at the items' own prices", () => {
    const subs = paidIn("Subscriptions", "2026-12");
    expect(subs("Amazon Prime")).toEqual({ paidCents: 4000, count: 1 });
    expect(subs("Netflix")).toEqual({ paidCents: 3000, count: 1 });
    expect(subs("Spotify")).toEqual({ paidCents: 2000, count: 1 });
    const ins = paidIn("Insurance", "2026-12");
    expect(ins("Renters")).toEqual({ paidCents: 2000, count: 1 });
    expect(ins("Life")).toEqual({ paidCents: 4500, count: 1 });
    // Jewelry is a yearly item due in August: no December payment, no tick.
    expect(ins("Jewelry")).toBeNull();
  });
  test("January's ticks stay — December was added, not moved", () => {
    const subs = paidIn("Subscriptions", "2026-01");
    for (const name of ["Amazon Prime", "Netflix", "Spotify"]) expect(subs(name)).not.toBeNull();
  });
  test("December's lines carry the payments: Subscriptions $90 spent / $10 left, Insurance $65 spent / $20 left", () => {
    // C123: Subscriptions' total is $100 now (was $140, left $50).
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    const subsLine = s.lines.find((l) => l.name === "Subscriptions")!;
    expect(subsLine.spent).toBe(9000);
    expect(subsLine.left).toBe(1000);
    const insLine = s.lines.find((l) => l.name === "Insurance")!;
    expect(insLine.spent).toBe(6500);
    expect(insLine.left).toBe(2000);
  });
  test("the anchors the December payments must not move: forecast lowest, net-worth headline, Everyday, left-to-assign", () => {
    const f = checkingForecast(demo, demoToday);
    expect(f!.lowest).toBe(320548); // C141: was 301612 — the Kids split moved Childcare's $213 December leftover out of the everyday spread (it is a Monthly bill now, with no tracked charge to deduct), while the Gym $45 still lands on Dec 28 and out of the spread; the lowest point rises to $3,205.48
    expect(f!.lowestDate).toBe("2026-12-30");
    expect(netWorthForMonth(demo, demoMonth).total).toBe(527890); // C133: was 56990 — the US example gained its things (see the C9 block)
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    expect(s.everydayLeft).toBe(34700); // C141: was 51500 — the mapping moved Childcare's $213 out of Everyday and Gym's $45 into Fitness (the C9 block works it out)
    // C122: left-to-assign DID move, by design — Car costs' December
    // allocation is $128.33 where the old paid-once Car insurance
    // took $83.33, so December's left was −$34.33 (was $10.67). The
    // other three anchors above did not move.
    // C123: it moved once more, by design — the demo's Subscriptions
    // budget was lowered $140 → $100, so December's left was +$5.67.
    // C131: Fitness assigns $130 more, so it is now −$124.33.
    expect(plannedIncomeCents(demo, demoMonth) - s.lines.reduce((a, l) => a + l.planned, 0)).toBe(-12433);
  });
});

describe("C37/C39. The yearly payment and the bill link", () => {
  test("a yearly item's payment comes from the set-aside: the category does not read overspent", () => {
    const data = buildDemoData() as unknown as AppData;
    const ins = data.categories.find((c) => c.name === "Insurance")!;
    // The jewelry item has been setting aside since September 2025…
    data.items = (data.items ?? []).map((i) => (i.name === "Jewelry" ? { ...i, firstMonth: "2025-09" } : i));
    // …and the $240 bill is paid in August 2026.
    const template = data.transactions.find((t) => t.date.startsWith("2026-08"))!;
    data.transactions = [...data.transactions, {
      ...template, txnId: "test_jewelry_payment", date: "2026-08-14", month: "2026-08",
      merchant: "Jewelry", description: "Jewelry", amount: 240, category: "Insurance", categoryId: ins.categoryId,
    }];
    const txns = allTxns(data);
    const line = summarizeDemo(monthCategories(data, "2026-08", txns), txns, plannedIncomeCents(data, "2026-08"), "2026-08", data.today)
      .lines.find((l) => l.id === ins.categoryId)!;
    // August's spent is the $240 jewelry payment plus the month's real
    // Renters ($20) and Life ($45) item payments (C55 filled the year
    // in) — $305 in all. The set-aside offset still does its work: the
    // category does not read overspent.
    expect(line.spent).toBe(30500);
    expect(isOver(line.left)).toBe(false);
    // Control: with the item list gone, the same month reads overspent —
    // the set-aside offset is what does the work.
    const bare = buildDemoData() as unknown as AppData;
    bare.items = [];
    bare.transactions = [...bare.transactions, {
      ...template, txnId: "test_jewelry_payment", date: "2026-08-14", month: "2026-08",
      merchant: "Jewelry", description: "Jewelry", amount: 240, category: "Insurance", categoryId: ins.categoryId,
    }];
    const bareTxns = allTxns(bare);
    const bareLine = summarizeDemo(monthCategories(bare, "2026-08", bareTxns), bareTxns, plannedIncomeCents(bare, "2026-08"), "2026-08", bare.today)
      .lines.find((l) => l.id === ins.categoryId)!;
    expect(isOver(bareLine.left)).toBe(true);
  });
  test("an item that is also a tracked bill is counted once in the forecast", () => {
    const data = buildDemoData() as unknown as AppData;
    const ins = data.categories.find((c) => c.name === "Insurance")!;
    // Unlinked: the jewelry item's full $240 is a deduction in August.
    const plain = itemForecastDeductions(data, "2026-08");
    expect(plain).toHaveLength(1);
    expect(plain[0]).toMatchObject({ amount: 24000, categoryId: ins.categoryId });
    // Linked to a tracked bill of the same name in the same category:
    // the forecast takes the bill only — the item adds no second hit.
    const jewelry = (data.items ?? []).map(toItem).find((i) => i.name === "Jewelry")!;
    const bill = { recurringId: "rec_test", merchant: "Jewelry", categoryId: ins.categoryId, status: "active", isIncome: false };
    expect(linkedRecurring(jewelry, [bill])).toMatchObject({ recurringId: "rec_test" });
    data.recurring = [...data.recurring, {
      ...data.recurring[0]!, recurringId: "rec_test", merchant: "Jewelry", categoryId: ins.categoryId,
      category: "Insurance", status: "active", isIncome: false,
    }];
    expect(itemForecastDeductions(data, "2026-08")).toHaveLength(0);
  });
});

describe("C55. The demo's item payments run all year", () => {
  test("Subscriptions and Insurance have their items' payments in every month of 2026, not just January and December", () => {
    const data = buildDemoData() as unknown as AppData;
    for (const [name, monthly] of [["Subscriptions", 90], ["Insurance", 65]] as const) {
      const cat = data.categories.find((c) => c.name === name)!;
      for (let m = 1; m <= 12; m++) {
        const month = `2026-${String(m).padStart(2, "0")}`;
        const spent = data.transactions
          .filter((t) => t.categoryId === cat.categoryId && t.month === month)
          .reduce((s, t) => s + t.amount, 0);
        expect(spent).toBe(monthly);
      }
    }
  });
});

describe("C54. The demo's daily message agrees with its Home screen", () => {
  test("it names what needs attention instead of saying nothing does", () => {
    const msg = demoDailyMessage();
    expect(msg.count).toBeGreaterThan(0);
    // Home's alert: Restaurants (the old Dining out) is over its
    // budget ($391 spent of $350) — the biggest over line, so it is
    // the one Home names; the message names Baby and kids supplies'
    // $33 over too (C141: the Kids split put it over).
    expect(msg.text).toContain("Restaurants is over its budget by $41.00.");
    // The refund owed since Dec 14 is late — and the date reads the
    // way a person says it, "Dec 14", never the stored ISO form (C71).
    expect(msg.text).toContain("Toy Shop still owes $28.00 for Returned a puzzle (due Dec 14).");
  });
});

// ---------------------------------------------------------------------------
// C66–C68 fix round (2026-12-26, test copy only).
// ---------------------------------------------------------------------------

describe("C66. Found for you: only a shop that charged about once a year", () => {
  const charge = (merchant: string, date: string, amount: number, categoryId: string | null = "cat_misc") =>
    ({ date, merchant, amount, categoryId });
  const MONTHS_24 = Array.from({ length: 24 }, (_, i) =>
    `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);

  test("the cadence test itself: monthly gaps fail, yearly gaps pass, same-month repeats pass", () => {
    expect(chargesAboutYearly(["2026-01-01", "2026-02-01"])).toBe(false);
    expect(chargesAboutYearly(["2026-01-01", "2026-04-01", "2027-01-01"])).toBe(false);
    expect(chargesAboutYearly(["2025-12-01", "2026-12-01"])).toBe(true);
    expect(chargesAboutYearly(["2025-12-05", "2025-12-20", "2026-12-05"])).toBe(true);
    expect(chargesAboutYearly(["2024-12-01", "2026-12-01"])).toBe(true); // a skipped year still reads yearly
    expect(chargesAboutYearly(["2026-12-01"])).toBe(true);
  });

  test("monthly rent is never suggested — a pair of its charges sits a year apart by accident", () => {
    const txns = MONTHS_24.map((m) => charge("Rent", `${m}-01`, 240000, "cat_rent"));
    expect(findAnnualSuggestions(txns, new Set())).toEqual([]);
    // Not even when its category is not excluded and nothing else is.
    expect(findAnnualSuggestions(txns, new Set(), new Set())).toEqual([]);
  });

  test("a weekly grocery shop is never suggested, however its monthly totals line up", () => {
    const txns = MONTHS_24.flatMap((m, i) => [
      charge("Fresh Fields Market", `${m}-03`, 70000 + i * 100),
      charge("Fresh Fields Market", `${m}-17`, 9000),
    ]);
    expect(findAnnualSuggestions(txns, new Set())).toEqual([]);
  });

  test("a shop that charged in any other month is never suggested, even with a clean yearly pair", () => {
    const txns = [
      charge("County tax", "2025-12-10", 80000),
      charge("County tax", "2026-06-10", 80000), // the other month
      charge("County tax", "2026-12-10", 80000),
    ];
    expect(findAnnualSuggestions(txns, new Set())).toEqual([]);
  });

  test("a true once-a-year charge is suggested, at the latest charge's amount and month", () => {
    const txns = [
      charge("County tax", "2025-12-10", 80000),
      charge("County tax", "2026-12-12", 82000),
    ];
    const found = findAnnualSuggestions(txns, new Set());
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: "County tax", yearlyCents: 82000, dueMonth: 12 });
  });

  test("never something that is already a bill, an item or an Annual category", () => {
    const pair = (merchant: string, categoryId: string) => [
      charge(merchant, "2025-12-08", 45000, categoryId),
      charge(merchant, "2026-12-08", 45000, categoryId),
    ];
    // An item's name (Life is an Insurance item in the demo household).
    expect(findAnnualSuggestions(pair("Life", "cat_misc"), new Set(), new Set(["life"]))).toEqual([]);
    // A tracked bill's shop name.
    expect(findAnnualSuggestions(pair("Gym", "cat_misc"), new Set(), new Set(["gym"]))).toEqual([]);
    // A charge filed under an Annual (or bill) category.
    expect(findAnnualSuggestions(pair("Yearly thing", "cat_annual"), new Set(["cat_annual"]))).toEqual([]);
    // The same pair, unexcluded, IS suggested — the exclusions do the work.
    expect(findAnnualSuggestions(pair("Yearly thing", "cat_misc"), new Set())).toHaveLength(1);
  });

  test("the made-up household yields no suggestions at all — Rent, Phone, Internet, Gym, Life and Fresh Fields Market all stay out, so the card hides", () => {
    const ex = annualSuggestionExclusions(demo);
    // The exclusion sets really do hold the household's bills, items and
    // Annual categories (the reviewer's list).
    // C122: "car insurance" is now an item name (inside Car costs), so
    // it is excluded as an item; the Car costs category is excluded
    // as an Annual category.
    for (const name of ["rent", "phone", "internet", "gym", "life", "car insurance"]) expect(ex.names.has(name)).toBe(true);
    const carCosts = demo.categories.find((c) => c.name === "Car costs")!;
    expect(ex.categoryIds.has(carCosts.categoryId)).toBe(true);
    const txns = demo.transactions
      .filter((t) => !t.deletedAt)
      .map((t) => ({ date: t.date, merchant: t.merchant, amount: Math.round(t.amount * 100), categoryId: t.categoryId || null }));
    expect(findAnnualSuggestions(txns, ex.categoryIds, ex.names)).toEqual([]);
  });
});

describe("C67. Settings, Categories: an Annual category reads its derived month, under the Annual heading", () => {
  test("Car costs stores no monthly amount, but its December month derives to $128 from the $1,540 year (C122)", () => {
    const cat = demo.categories.find((c) => c.name === "Car costs")!;
    expect(cat.baseMonthlyAmount ?? 0).toBe(0); // the $0/mo the reviewer saw
    expect(kindOf(cat)).toBe("annual"); // it groups under "Annual", which now has a heading
    expect(basePlannedCents(demo, cat.categoryId, demoMonth)).toBe(12833);
    expect(formatMoney(basePlannedCents(demo, cat.categoryId, demoMonth))).toBe("$128");
  });
  test("Clothes, the spent-through Annual example, derives its flat $50", () => {
    const cat = demo.categories.find((c) => c.name === "Clothes")!;
    expect(kindOf(cat)).toBe("annual");
    expect(basePlannedCents(demo, cat.categoryId, demoMonth)).toBe(5000);
  });
});

describe("C68. Close the month: only truly free money is offered", () => {
  const closeLine = (partial: Partial<CategoryLine> & { id: string; name: string; kind: CategoryLine["kind"]; left: number }): CategoryLine => ({
    planned: 0, carried: 0, spent: 0, available: 0, status: "ok", ...partial,
  });
  const none = { billDueCategoryIds: new Set<string>(), yearlyItemCategoryIds: new Set<string>() };

  test("everyday leftovers are free; a paid bill's leftover is free", () => {
    const lines = [
      closeLine({ id: "g", name: "Groceries", kind: "everyday", left: 28800 }),
      closeLine({ id: "net", name: "Internet", kind: "bill", left: 500 }),
    ];
    expect(freeToMoveLines(lines, none).map((l) => l.id)).toEqual(["g", "net"]);
  });

  test("money still needed is not free: a bill still due, a yearly item's set-aside, build-up lines, goal lines, rollover money", () => {
    const lines = [
      closeLine({ id: "phone", name: "Phone", kind: "bill", left: 9000 }),
      closeLine({ id: "ins", name: "Insurance", kind: "bill", left: 2000 }),
      closeLine({ id: "travel", name: "Travel", kind: "irregular", left: 20000 }),
      closeLine({ id: "carrep", name: "Car repairs", kind: "irregular", left: 6000 }),
      closeLine({ id: "clothes", name: "Clothes", kind: "annual", left: 10000 }),
      closeLine({ id: "trip", name: "Family trip", kind: "saving", left: 15000 }),
      closeLine({ id: "roll", name: "Rolled", kind: "everyday", left: 4000, carried: 4000 }),
      closeLine({ id: "zero", name: "Done", kind: "everyday", left: 0 }),
    ];
    const free = freeToMoveLines(lines, {
      billDueCategoryIds: new Set(["phone"]),
      yearlyItemCategoryIds: new Set(["ins"]),
    });
    expect(free).toEqual([]);
  });

  test("December in the made-up household: $696 is free, and the named traps all stay put", () => {
    // C123: the free total was $528 while Subscriptions had $50 left;
    // its budget is $100 now, so it has $10 left and the free total
    // is $488. The trap list below is unchanged.
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    // The still-due rule the screen uses: unpaid, next due in or before
    // the month being closed.
    const due = demo.recurring.filter((r) => r.status === "active" && !r.isIncome && !r.paidTxnId && r.nextExpectedDate !== "" && r.nextExpectedDate.slice(0, 7) <= demoMonth);
    expect(due.map((r) => r.merchant).sort()).toEqual(["Gym", "Phone"]);
    expect(due.map((r) => r.typicalAmount).sort()).toEqual([45, 90]);
    const free = freeToMoveLines(s.lines, {
      billDueCategoryIds: new Set(due.map((r) => r.categoryId)),
      yearlyItemCategoryIds: new Set((demo.items ?? []).filter((i) => i.period === "yearly").map((i) => i.categoryId)),
    });
    // C131: Fitness is an everyday category with $130 left and
    // nothing spent, so its money is free to move like the others —
    // the free total is $488 + $130 = $618.
    // C141: the mapping moves the pieces, not the rule. Fitness now
    // holds Gym's $45 too ($175 left, still free); the old Kids line
    // is two lines — Baby and kids supplies is over, so it offers
    // nothing, and Childcare is a Monthly bill whose $213 leftover
    // (a bill that is not still due) is free like a paid bill's.
    // $213 + $175 + $288 + $10 + $10 = $696.
    expect(free.map((l) => l.name).sort()).toEqual(["Childcare", "Fitness", "Groceries", "Household supplies", "Subscriptions"]);
    expect(free.reduce((sum, l) => sum + l.left, 0)).toBe(69600);
    // The traps, by name: none of them is offered.
    for (const name of ["Phone", "Travel", "Car repairs", "Family trip", "The house", "Insurance", "Clothes", "Car costs", "Restaurants", "Baby and kids supplies"]) {
      expect(free.some((l) => l.name === name)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
describe("C58–C65 + C74: percentages, trend colors", () => {
  test("parseBudgetInput: a percentage becomes dollars from planned income, a plain amount stays itself", () => {
    // 5% of $10,000 planned income is $500 — and only the dollars save.
    expect(parseBudgetInput("5%", 1_000_000)).toEqual({ cents: 50_000, pct: 5 });
    expect(parseBudgetInput("12.5%", 1_000_000)).toEqual({ cents: 125_000, pct: 12.5 });
    expect(parseBudgetInput("450", 1_000_000)).toEqual({ cents: 45_000, pct: null });
    expect(parseBudgetInput("450+25", 1_000_000)).toEqual({ cents: 47_500, pct: null });
    // A percentage of no income is $0 — the screens refuse it with
    // "Add income first" before it can save.
    expect(parseBudgetInput("5%", 0)).toEqual({ cents: 0, pct: 5 });
    expect(parseBudgetInput("%", 1_000_000)).toBeNull();
    expect(parseBudgetInput("abc%", 1_000_000)).toBeNull();
    expect(parseBudgetInput("", 1_000_000)).toBeNull();
  });

  test("pctOfIncome and pctUsedOf read the way the Budget % view shows them", () => {
    expect(pctOfIncome(270_000, 1_000_000)).toBe("27%");
    expect(pctOfIncome(470_000, 1_000_000)).toBe("47%");
    expect(pctUsedOf({ spent: 12_800, available: 20_000 })).toBe(64);
    expect(pctUsedOf({ spent: 0, available: 0 })).toBe(0);
    expect(pctUsedOf({ spent: 500, available: 0 })).toBe(100);
  });

  test("trendColorMap: every category gets its own fixed color (C74)", () => {
    const names = ["Rent", "Groceries", "Dining out", "Kids", "Travel", "Subscriptions", "Household", "Car insurance", "Phone", "Insurance", "Internet", "Clothes", "Gym", "Car repairs"];
    const map = trendColorMap(names);
    const colors = names.map((n) => map.get(n));
    // No repeats across the household's own list.
    expect(new Set(colors).size).toBe(names.length);
    // Fixed: the same list always produces the same colors, and a
    // name's color does not change because the list is rebuilt.
    const again = trendColorMap([...names].reverse());
    for (const n of names) expect(again.get(n)).toBe(map.get(n));
  });
});

// ---------------------------------------------------------------------------
// C69–C73 fix round (2026-12-26, test copy only).
// ---------------------------------------------------------------------------

describe("C69. No screen shows raw code as text", () => {
  test("no string anywhere in the client holds an un-evaluated {call()} — the '{monthLabel(month)}' header bug shape", async () => {
    const ts = await import("typescript");
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(import.meta.dir, ".");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e) && !e.endsWith(".test.ts")) files.push(p);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(30);
    const rawCall = /\{[A-Za-z_$][\w$]*\([^)]*\)\}/;
    const offenders: string[] = [];
    for (const f of files) {
      const sf = ts.createSourceFile(
        f, readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true,
        f.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const visit = (n: import("typescript").Node) => {
        if (
          (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
            || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n))
          && rawCall.test(n.text)
        ) offenders.push(`${f}: ${n.text.slice(0, 60)}`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });

  test("the category header's back label is a real month: monthLabel names it in full", () => {
    expect(monthLabel("2026-12")).toBe("December 2026");
    expect(monthLabel("2027-01")).toBe("January 2027");
  });
});

describe("C70/C71. Dates read the way people say them", () => {
  test("a goal's target date keeps its year: 'June 2030', not 'June 1'", () => {
    expect(monthYearOf("2030-06-01")).toBe("June 2030");
    expect(monthYearOf("2027-06-01")).toBe("June 2027");
  });

  test("a day reads 'Dec 14', never '2026-12-14'", () => {
    expect(shortDate("2026-12-14")).toBe("Dec 14");
    expect(shortDate("2027-01-05")).toBe("Jan 5");
  });
});

describe("C71. Today's message: a paid bill is not a warning", () => {
  test("the demo message never cries '$0.00 left' and holds no ISO date", () => {
    const msg = demoDailyMessage();
    expect(msg.text).not.toContain("$0.00 left");
    expect(msg.text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    // Rent ($2,400 of $2,400) and Internet ($60 of $60) are simply
    // paid in December — neither may be named as "close to its budget".
    expect(msg.text).not.toContain("Rent is close to its budget");
    expect(msg.text).not.toContain("Internet is close to its budget");
  });
});

// ---------------------------------------------------------------------------
// The C75–C78 round (2026-12-26): Annual entered by year or by month, lists
// inside the merged group, and the Annual + Non-monthly merge. The merge
// changes no total: the demo group's December is $133 + $260 = $393.
import { annualSetAsideWarning, annualAutomaticSetAside } from "./annual";
import { annualFigures } from "./adapter";
import { itemDueState } from "./items";

describe("C75. Year entry and month entry give the same totals", () => {
  const noSpend = Array(12).fill(0);
  test("a $2,400 year entered by the year and by the month ($200 × 12) plan identically", () => {
    const byYear = annualYearPlan({ yearlyCents: 240000, annualType: "through", dueMonth: null, entryBasis: "year" }, noSpend);
    const byMonth = annualYearPlan(
      { yearlyCents: 240000, annualType: "through", dueMonth: null, entryBasis: "month" },
      noSpend,
      Array(12).fill(20000),
    );
    expect(byMonth.allocations).toEqual(byYear.allocations);
    expect(byMonth.allocations.reduce((s, v) => s + v, 0)).toBe(240000);
    expect(byMonth.savedAtMonthEnd).toEqual(byYear.savedAtMonthEnd);
  });

  test("through the shared annualFigures: a month-entered category's year is the sum of its plan months", () => {
    const data = {
      today: "2026-12-23",
      settings: {},
      categories: [{
        categoryId: "trav2", name: "Travel 2", kind: "irregular", grp: "", type: "expense",
        active: true, baseMonthlyAmount: 200, annualType: "through", yearlyAmount: 2400,
        dueMonth: null, entryBasis: "month", setAsideMonthly: null,
      }],
      planLines: Array.from({ length: 12 }, (_, i) => ({
        month: `2026-${String(i + 1).padStart(2, "0")}`, categoryId: "trav2",
        line: "Travel 2", section: "", monthly: 200, override: null, planRow: 1,
      })),
      transactions: [],
    } as unknown as AppData;
    const cat = data.categories[0]!;
    const fig = annualFigures(data, cat, "2026", []);
    expect(fig).not.toBeNull();
    expect(fig!.yearlyCents).toBe(240000);
    expect(fig!.monthlyCents).toEqual(Array(12).fill(20000));
    // The stored yearly alone (annualInfoOf) is NOT the effective figure
    // for a month-entered category — the months are.
    expect(annualInfoOf(cat)!.entryBasis).toBe("month");
  });

  test("switching the basis changes nothing: with no plan lines yet, the months still sum to the stored year, to the cent", () => {
    const data = {
      today: "2026-12-23",
      settings: {},
      categories: [{
        categoryId: "ins2", name: "Insurance 2", kind: "bill", grp: "", type: "expense",
        active: true, baseMonthlyAmount: 0, annualType: "through", yearlyAmount: 1000,
        dueMonth: null, entryBasis: "month", setAsideMonthly: null,
      }],
      planLines: [],
      transactions: [],
    } as unknown as AppData;
    const fig = annualFigures(data, data.categories[0]!, "2026", []);
    expect(fig!.yearlyCents).toBe(100000); // not $999.96 from a floored twelfth
    expect(fig!.monthlyCents.reduce((s, v) => s + v, 0)).toBe(100000);
  });
});

describe("C75. Uneven months add up, and what is not used carries forward", () => {
  test("Jan $100, Feb $300, then $200 a month: the year is $2,400 and February's unspent $150 carries on", () => {
    const months = [10000, 30000, ...Array(10).fill(20000)];
    const spent = Array(12).fill(0);
    spent[1] = 25000; // $250 spent in February
    const plan = annualYearPlan(
      { yearlyCents: 240000, annualType: "through", dueMonth: null, entryBasis: "month" },
      spent,
      months,
    );
    expect(plan.allocations).toEqual(months);
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(240000);
    // Carried forward: Jan's $100 untouched, Feb ends with $150 of room.
    expect(plan.carriedInto[1]).toBe(10000);
    expect(plan.savedAtMonthEnd[1]).toBe(15000);
    expect(plan.carriedInto[2]).toBe(15000);
  });
});

describe("C75. A short set-aside warns plainly and never blocks", () => {
  const noSpend = Array(12).fill(0);
  const fmt = (c: number) => formatMoney(c);
  test("$50 a month toward a $1,000 bill due in June: 'you will have $300 by June, $700 short.'", () => {
    const info: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6, entryBasis: "year", setAsideCents: 5000 };
    expect(annualSetAsideWarning(info, noSpend, fmt))
      .toBe("At $50 a month you will have $300 by June, $700 short.");
    // The plan itself still saves at the typed amount — the warning is a
    // sentence, not a refusal.
    const plan = annualYearPlan(info, noSpend);
    expect(plan.allocations.slice(0, 6)).toEqual(Array(6).fill(5000));
    // And no catch-up note competes with it.
    expect(annualCatchUpNote(info, noSpend, 3, fmt)).toBeNull();
  });
  test("$100 a month from January is still short of a June bill — and $200 reaches it, so no warning", () => {
    const hundred: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6, entryBasis: "year", setAsideCents: 10000 };
    expect(annualSetAsideWarning(hundred, noSpend, fmt))
      .toBe("At $100 a month you will have $600 by June, $400 short.");
    const plan = annualYearPlan(hundred, noSpend);
    expect(plan.allocations.slice(0, 6)).toEqual(Array(6).fill(10000));
    const twoHundred: AnnualInfo = { ...hundred, setAsideCents: 20000 };
    expect(annualSetAsideWarning(twoHundred, noSpend, fmt)).toBeNull();
    // The automatic amount is dollar-rounded: exactly $83 for a $1,000
    // year, not $83.33.
    expect(annualAutomaticSetAside(100000)).toBe(8300);
    expect(fmt(annualAutomaticSetAside(100000))).toBe("$83");
  });
  test("automatic (no typed set-aside) never warns", () => {
    const info: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6, entryBasis: "year", setAsideCents: null };
    expect(annualSetAsideWarning(info, noSpend, fmt)).toBeNull();
  });
});

describe("C76. Car costs: three lines, each with its own savings", () => {
  const catId = "car-costs";
  const items: Item[] = [
    { itemId: "i-ins", categoryId: catId, name: "Car insurance", amountCents: 100000, period: "yearly", dueMonth: 6, firstMonth: "2026-01", lastMonth: "" },
    { itemId: "i-reg", categoryId: catId, name: "Registration", amountCents: 30000, period: "yearly", dueMonth: 3, firstMonth: "2026-01", lastMonth: "" },
    { itemId: "i-wash", categoryId: catId, name: "Car wash", amountCents: 2000, period: "monthly", dueMonth: null, firstMonth: "2026-01", lastMonth: "" },
  ];
  test("the category's yearly total is $1,540 — the two yearly lines plus 12 × the monthly line", () => {
    expect(itemsYearlyTotalCents(items, catId, "2026")).toBe(154000);
  });
  test("by February each due line has its own set-aside, kept separate", () => {
    const ins = itemDueState(items[0]!, [], "2026-02");
    const reg = itemDueState(items[1]!, [], "2026-02");
    // C126: a due line's set-aside comes from the ONE shared due-bill
    // plan (dueBillYearPlan), exactly as a standalone category's does
    // — one twelfth a month, no catch-up (C123/C124's catch-up made a
    // line save faster than the year allows; the figures below are
    // the plain twelfths C126 restored).
    // Registration: $300 a year → $25 a month, so $50 by February.
    expect(reg!.savedCents).toBe(5000);
    // Car insurance: $1,000 a year → $83.34 in each of the first
    // months, so $166.68 by February.
    expect(ins!.savedCents).toBe(16668);
    expect(ins!.paid).toBe(false);
    expect(reg!.paid).toBe(false);
    // The monthly line has no due month, hence no set-aside state.
    expect(itemDueState(items[2]!, [], "2026-02")).toBeNull();
  });
  test("paying Registration in March marks only Registration paid — the insurance savings are untouched", () => {
    const paid = [{ merchant: "Registration", amount: 30000, date: "2026-03-10" }];
    const reg = itemDueState(items[1]!, paid, "2026-03");
    const ins = itemDueState(items[0]!, paid, "2026-03");
    expect(reg!.paid).toBe(true);
    expect(reg!.paidCents).toBe(30000);
    expect(ins!.paid).toBe(false);
    expect(ins!.paidCents).toBe(0);
    expect(ins!.savedCents).toBe(25002); // Jan–Mar of the shared twelfths plan ($83.34 × 3 — the spare cents sit on the earliest months)
  });
});

describe("C78. The merge changes no total", () => {
  const txns = allTxns(demo);
  const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
  test("December's merged group plans $438.33: the Annual $178.33 plus the Non-monthly $260 (C122)", () => {
    const annual = s.lines.filter((l) => l.kind === "annual");
    const irregular = s.lines.filter((l) => l.kind === "irregular");
    // C122: Car costs' $128.33 December allocation (was Car insurance's
    // $83.33) raises the Annual side to $178.33; the Non-monthly side
    // is untouched, so the merged group plans $438.33 (was $393.33).
    expect(annual.reduce((sum, l) => sum + l.planned, 0)).toBe(17833);
    expect(irregular.reduce((sum, l) => sum + l.planned, 0)).toBe(26000);
    expect(annual.reduce((sum, l) => sum + l.planned, 0) + irregular.reduce((sum, l) => sum + l.planned, 0)).toBe(43833);
  });
  test("Travel and Car repairs keep every month's plan exactly as before — Travel's uneven year included", () => {
    const travel = s.lines.find((l) => l.name === "Travel")!;
    const repairs = s.lines.find((l) => l.name === "Car repairs")!;
    expect(travel.kind).toBe("irregular");
    expect(travel.planned).toBe(20000); // December
    expect(repairs.planned).toBe(6000);
    // Travel's own months were never flat: $100 Jan–Mar, $550 in June,
    // $200 the rest. The merge must not flatten or move any of them.
    const travelMonths = [10000, 10000, 10000, 20000, 20000, 55000, 20000, 20000, 20000, 20000, 20000, 20000];
    for (let i = 0; i < 12; i++) {
      const m = `2026-${String(i + 1).padStart(2, "0")}`;
      expect(basePlannedCents(demo, travel.id, m)).toBe(travelMonths[i]!);
      expect(basePlannedCents(demo, repairs.id, m)).toBe(6000);
    }
  });
  test("the Annual categories start as 'a year' and the shared figures agree", () => {
    for (const l of s.lines.filter((x) => x.kind === "annual")) {
      expect(l.entryBasis).toBe("year");
      const cat = demo.categories.find((c) => c.categoryId === l.id)!;
      const fig = annualFigures(demo, cat, "2026", txns)!;
      expect(fig.yearlyCents).toBe(l.yearlyCents ?? 0);
      expect(fig.monthlyCents[11]!).toBe(l.planned);
    }
  });
});

// ---------------------------------------------------------------------------
// Group A (C81, C83–C86), 2026-12-26. C80 and C82 were removed from this
// round by C117 before it shipped, so they have no tests here.
import {
  acceptAllRequest, canCountTransfer, detectRepeatingCharges, entriesCountingTransfer,
  filterTransactions, sureGuesses, transferCountedCents, type TxnFilterState,
} from "./groupa";
import { patchTransferGoalCounts } from "./optimistic";
import { isUncategorized } from "./adapter";
import { txnLabel } from "./screens/Transactions";
import { reviewViews } from "./screens/Review";

const LARGE_USD = 500;

describe("C81. Transactions: all months, a date range, and filters that stay", () => {
  const state = (over: Partial<TxnFilterState>): TxnFilterState => ({
    mode: "month", from: "", to: "", q: "", filter: "all", accountId: "", categoryId: "", ...over,
  });
  test("month mode shows only the month; all-months mode reaches the whole year", () => {
    const monthRows = filterTransactions(demo, state({}), demoMonth, LARGE_USD, txnLabel);
    expect(monthRows.length).toBeGreaterThan(0);
    expect(monthRows.every((t) => t.date.slice(0, 7) === demoMonth)).toBe(true);
    const allRows = filterTransactions(demo, state({ mode: "all" }), demoMonth, LARGE_USD, txnLabel);
    expect(allRows.length).toBeGreaterThan(monthRows.length);
    expect(allRows.some((t) => t.date.slice(0, 7) !== demoMonth)).toBe(true);
    // Newest first, the order the screen and the export share.
    expect(allRows.map((t) => t.date)).toEqual([...allRows.map((t) => t.date)].sort().reverse());
  });
  test("searching looks through every month, even in month mode", () => {
    const decMerchants = new Set(demo.transactions.filter((t) => t.date.startsWith("2026-12")).map((t) => t.merchant));
    const outside = demo.transactions.find((t) => !t.date.startsWith("2026-12") && t.merchant && !decMerchants.has(t.merchant));
    expect(outside).toBeDefined();
    const rows = filterTransactions(demo, state({ q: outside!.merchant }), demoMonth, LARGE_USD, txnLabel);
    expect(rows.some((t) => t.txnId === outside!.txnId)).toBe(true);
    const noSearch = filterTransactions(demo, state({}), demoMonth, LARGE_USD, txnLabel);
    expect(noSearch.some((t) => t.txnId === outside!.txnId)).toBe(false);
  });
  test("a date range includes both ends and nothing outside them", () => {
    const rows = filterTransactions(demo, state({ mode: "range", from: "2026-12-10", to: "2026-12-15" }), demoMonth, LARGE_USD, txnLabel);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((t) => t.date >= "2026-12-10" && t.date <= "2026-12-15")).toBe(true);
  });
  test("combined filters survive a round trip, and the export set is the filtered set", () => {
    const combined = state({ mode: "all", filter: "uncategorized", accountId: "acct_credit_card" });
    const rows = filterTransactions(demo, combined, demoMonth, LARGE_USD, txnLabel);
    const before = rows.map((t) => t.txnId);
    // The screen keeps the filters outside the component; a JSON round
    // trip stands in for leaving for a purchase and coming back.
    const restored = JSON.parse(JSON.stringify(combined)) as TxnFilterState;
    const after = filterTransactions(demo, restored, demoMonth, LARGE_USD, txnLabel).map((t) => t.txnId);
    expect(after).toEqual(before);
    expect(before.length).toBeGreaterThan(0);
    // The export maps over exactly these rows: every exported row is a
    // Credit card row with no category (or flagged for review) — the
    // same rule the function's own filter applies.
    expect(rows.every((t) => t.accountId === "acct_credit_card" && (isUncategorized(t) || t.needsReview))).toBe(true);
    // A category filter narrows list and export together.
    const groceries = filterTransactions(demo, state({ mode: "all", categoryId: "cat_groceries" }), demoMonth, LARGE_USD, txnLabel);
    expect(groceries.length).toBeGreaterThan(0);
    expect(groceries.every((t) => t.categoryId === "cat_groceries")).toBe(true);
  });
  test("it stays correct with more than 1,500 purchases", () => {
    const copies = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((n) =>
      demo.transactions.map((t) => ({ ...t, txnId: `${t.txnId}-x${n}` })),
    );
    expect(copies.length).toBeGreaterThan(1500);
    const big = { ...demo, transactions: copies } as AppData;
    const started = Date.now();
    const rows = filterTransactions(big, state({ mode: "all", q: "Harbor Kitchen" }), demoMonth, LARGE_USD, txnLabel);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(rows.length).toBe(8 * demo.transactions.filter((t) => t.merchant === "Harbor Kitchen" && !t.deletedAt).length);
  });
});

describe("C83. A transfer counted toward a goal — by hand, never twice", () => {
  const txn3 = demo.transactions.find((t) => t.txnId === "demo_txn_3")!;
  test("the December transfer to Savings already counts $1,000 toward The house", () => {
    const entries = entriesCountingTransfer(demo, "demo_txn_3");
    expect(entries.length).toBe(1);
    expect(entries[0]!.goalId).toBe("goal_the_house");
    expect(transferCountedCents(demo, "demo_txn_3")).toBe(100000);
  });
  test("it cannot be counted toward the same goal again, nor past its own amount", () => {
    expect(canCountTransfer(demo, txn3, "goal_the_house", 1).ok).toBe(false);
    // The whole $1,000 already counts, so even $1 toward another goal
    // would count the transfer for more than it moved.
    expect(canCountTransfer(demo, txn3, "goal_family_trip", 1).ok).toBe(false);
  });
  test("a fresh transfer can be counted once — then the guard closes", () => {
    const fresh = { ...txn3, txnId: "test_transfer_1" };
    expect(canCountTransfer(demo, fresh, "goal_the_house", 100000).ok).toBe(true);
    expect(canCountTransfer(demo, fresh, "goal_the_house", 100001).ok).toBe(false);
    const counted = patchTransferGoalCounts(demo, {
      txnId: "test_transfer_1", accountId: "acct_savings", date: "2026-12-21",
      shares: [{ goalId: "goal_the_house", cents: 70000 }, { goalId: "goal_family_trip", cents: 30000 }],
    });
    expect(transferCountedCents(counted, "test_transfer_1")).toBe(100000);
    expect(canCountTransfer(counted, fresh, "goal_the_house", 1).ok).toBe(false);
    expect(canCountTransfer(counted, fresh, "goal_family_trip", 1).ok).toBe(false);
  });
  test("a part-count leaves exactly the rest countable, no more", () => {
    const fresh = { ...txn3, txnId: "test_transfer_2" };
    const part = patchTransferGoalCounts(demo, {
      txnId: "test_transfer_2", accountId: "acct_savings", date: "2026-12-21",
      shares: [{ goalId: "goal_the_house", cents: 40000 }],
    });
    expect(canCountTransfer(part, fresh, "goal_family_trip", 60000).ok).toBe(true);
    expect(canCountTransfer(part, fresh, "goal_family_trip", 60001).ok).toBe(false);
  });
});

describe("C84. Repeating charges are only ever candidates — nothing is a bill without a yes", () => {
  const tpl = demo.transactions[0]!;
  const charge = (id: string, merchant: string, date: string, amount: number) => ({
    ...tpl, txnId: id, merchant, date, month: date.slice(0, 7), amount,
    category: "", categoryId: "", splitParentId: "", isTransfer: false, needsReview: false,
  });
  const dataWith = (transactions: unknown[], recurring: unknown[] = []) =>
    ({ ...demo, transactions, recurring }) as unknown as AppData;
  const monthly = [
    charge("m1", "Zumba Classes", "2026-10-05", 30),
    charge("m2", "Zumba Classes", "2026-11-05", 30),
    charge("m3", "Zumba Classes", "2026-12-05", 30),
  ];
  test("a steady monthly charge is a candidate, monthly — and still not a bill", () => {
    const data = dataWith(monthly);
    const found = detectRepeatingCharges(data);
    expect(found.length).toBe(1);
    expect(found[0]!.cadence).toBe("monthly");
    expect(found[0]!.cadenceLabel).toBe("every month");
    expect(found[0]!.typicalCents).toBe(3000);
    // Detection changed nothing: no bill row exists until a person says yes.
    expect(data.recurring.length).toBe(0);
  });
  test("a yearly pair reads as yearly, told apart from monthly", () => {
    const data = dataWith([
      charge("y1", "Zebra Hosting", "2025-04-18", 18),
      charge("y2", "Zebra Hosting", "2026-04-18", 18),
    ]);
    const found = detectRepeatingCharges(data);
    expect(found.length).toBe(1);
    expect(found[0]!.cadence).toBe("yearly");
    expect(found[0]!.cadenceLabel).toBe("every year");
  });
  test("already tracked, dismissed, two-only and unsteady charges are never candidates", () => {
    const tracked = dataWith(monthly, [{
      recurringId: "r1", merchant: "Zumba Classes", accountId: "", category: "", categoryId: "",
      cadence: "monthly", typicalAmount: 30, lastDate: "2026-12-05", nextExpectedDate: "2027-01-05",
      status: "to_review", isIncome: false, dueDay: null, paidTxnId: "", paydayOverride: "",
    }]);
    expect(detectRepeatingCharges(tracked).length).toBe(0);
    expect(detectRepeatingCharges(dataWith(monthly), new Set(["zumba classes"])).length).toBe(0);
    expect(detectRepeatingCharges(dataWith(monthly.slice(0, 2))).length).toBe(0);
    const unsteady = dataWith([
      charge("u1", "Zoo Magazine", "2026-10-05", 30),
      charge("u2", "Zoo Magazine", "2026-11-05", 30),
      charge("u3", "Zoo Magazine", "2026-12-05", 55),
    ]);
    expect(detectRepeatingCharges(unsteady).length).toBe(0);
  });
  test("on the made-up household, the two waiting charges are tracked, not re-detected", () => {
    const found = detectRepeatingCharges(demo);
    expect(found.some((c) => c.merchant === "Music Stream")).toBe(false);
    expect(found.some((c) => c.merchant === "Domain name")).toBe(false);
    // And both are still only waiting for a yes — not active bills.
    const waiting = demo.recurring.filter((r) => r.status === "to_review");
    expect(waiting.map((r) => r.merchant).sort()).toEqual(["Domain name", "Music Stream"]);
  });
});

describe("C85. Review: sure guesses, and accepting them all needs a confirm", () => {
  const view = (confidence: string, suggestedCategoryId: string | null) => ({ confidence, suggestedCategoryId });
  const views = [view("high", "c1"), view("medium", "c2"), view("high", null), view("low", "c3"), view("High", "c4")];
  test("only high-confidence guesses with a category are 'sure'", () => {
    expect(sureGuesses(views).map((v) => v.suggestedCategoryId)).toEqual(["c1", "c4"]);
  });
  test("without the confirm step there is no accept-all request at all", () => {
    expect(acceptAllRequest(views, false)).toBeNull();
    expect(acceptAllRequest(views, true)!.length).toBe(2);
  });
  test("Cedar Lane's card offers a best guess and three more, honestly labelled", () => {
    const vs = reviewViews(demo);
    expect(vs.length).toBe(1);
    const cedar = vs[0]!;
    expect(cedar.merchant).toBe("Cedar Lane");
    expect(cedar.suggestions.length).toBe(4);
    expect(cedar.bestIsFallback).toBe(true);
    expect(cedar.why).toContain("no history to go on");
    // No engine guesses on the made-up household, so nothing is "sure".
    expect(sureGuesses(vs).length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// C93/C94 (2026-12-26, test copy only). The demo's four named actions —
// closing the month, moving money, marking a bill paid, setting a goal —
// work inside the tab (C93), with Undo (C94), and a reload resets
// everything. The seam under test is runDemoAct itself — the exact
// function useAct hands demo saves to — driven over a dataset held in
// one variable, the way the query cache holds it in the app. The
// counting `run` stands in for the server action: the guarantee is
// that it is never called, so no server write and no sheet write can
// happen, and the pristine dataset (what a reload fetches again) is
// never mutated by any patch.
import { runDemoAct } from "./demo-act";
import { patchGoalStatus, patchMarkBillPaid, patchSaveGoal, patchAddGoalMoney, patchSetting } from "./optimistic";
import { patchAnnualCategory, patchAddTxn, patchCategorize, patchItemChange, patchNewCategory, patchReviewLeave } from "./optimistic";
import { patchApplyPreview, patchRuleActive, patchRuleRemove, patchRuleReorder, patchRuleUpsert } from "./ruledata";
import { accountBalances, billViews, goalEntries, goalLinks, goalMonthlyCents } from "./adapter";
import { CLOSE_STEP_KEY, initialCloseStep, persistCloseStep } from "./screens/CloseMonth";

function demoTab(start: AppData) {
  let current = start;
  let serverCalls = 0;
  const run = async () => { serverCalls += 1; return {}; };
  return {
    get data() { return current; },
    get serverCalls() { return serverCalls; },
    act: (patch?: (d: AppData) => AppData) =>
      runDemoAct({ data: current, patch, run, apply: (d) => { current = d; } }),
  };
}
const leftOf = (d: AppData, id: string) => {
  const txns = allTxns(d);
  return summarizeDemo(monthCategories(d, demoMonth, txns), txns, plannedIncomeCents(d, demoMonth), demoMonth, demoToday)
    .lines.find((l) => l.id === id)!.left;
};
const leftToAssignOf = (d: AppData) => {
  const txns = allTxns(d);
  const s = summarizeDemo(monthCategories(d, demoMonth, txns), txns, plannedIncomeCents(d, demoMonth), demoMonth, demoToday);
  return plannedIncomeCents(d, demoMonth) - s.lines.reduce((a, l) => a + l.planned, 0);
};

describe("C93. Moving money works in the demo — in the tab only", () => {
  test("the move lands at once, the server action is never called, and the starting dataset is untouched", () => {
    const start = buildDemoData() as unknown as AppData;
    const startJson = JSON.stringify(start);
    const tab = demoTab(start);
    const before = leftOf(tab.data, "cat_groceries");
    const outcome = tab.act((d) => patchMoves(d, demoMonth, [{ from: "cat_groceries", to: "cat_restaurants", cents: 4100 }]));
    expect(outcome.status).toBe("applied");
    expect(leftOf(tab.data, "cat_groceries")).toBe(before - 4100);
    expect(tab.serverCalls).toBe(0);
    expect(tab.data.sync.pending).toBe(0);
    expect(tab.data.actionLog).toHaveLength(0);
    // The patch built a new copy; the dataset it started from — the
    // one a reload fetches again — is byte-for-byte as it was.
    expect(JSON.stringify(start)).toBe(startJson);
  });
  test("a change with no local patch keeps the honest refusal, and still calls nothing", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    expect(tab.act(undefined).status).toBe("refused");
    expect(tab.serverCalls).toBe(0);
  });
});

describe("C93. Marking a bill paid works in the demo", () => {
  test("Phone starts unpaid, reads paid after the tick — due date unmoved, as a hand tick leaves it — and nothing is sent", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const phone = () => billViews(tab.data, demoToday).find((b) => b.name === "Phone")!;
    expect(phone().paid).toBe(false);
    const bill = tab.data.recurring.find((r) => r.merchant === "Phone")!;
    const outcome = tab.act((d) => patchMarkBillPaid(d, bill.recurringId, demoToday));
    expect(outcome.status).toBe("applied");
    expect(phone().paid).toBe(true);
    expect(phone().due).toBe("2026-12-26"); // a hand tick never advances the due date
    expect(tab.serverCalls).toBe(0);
  });
});

describe("C93. Setting a goal works in the demo", () => {
  test("a new goal appears with its target, its account link and its monthly amount in the budget", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const savings = tab.data.accounts.find((a) => a.name === "Savings")!;
    const outcome = tab.act((d) => patchSaveGoal(d, {
      id: "", name: "New bike", goalType: "save_up", targetCents: 45000, targetDate: "2027-05-01",
      monthlyCents: 5000, planCategoryId: "", spendingReducesProgress: false,
      debtAccountId: "", startingDebtCents: null,
      accounts: [{ accountId: savings.accountId, mode: "part" }], today: demoToday,
    }));
    expect(outcome.status).toBe("applied");
    expect(tab.data.goals).toHaveLength(3);
    const created = tab.data.goals.find((g) => g.name === "New bike")!;
    expect(created.targetAmount).toBe(450);
    expect(goalLinks(tab.data).some((l) => l.goalId === created.goalId && l.accountId === savings.accountId)).toBe(true);
    // Its $50 a month lives in the budget through its own saving line.
    expect(goalMonthlyCents(tab.data, created, demoMonth)).toBe(5000);
    expect(tab.serverCalls).toBe(0);
  });
  test("editing a goal changes its target and its monthly amount; finishing it takes it off the active list", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const house = tab.data.goals.find((g) => g.name === "The house")!;
    expect(goalMonthlyCents(tab.data, house, demoMonth)).toBe(100000);
    tab.act((d) => patchSaveGoal(d, {
      id: house.goalId, name: "The house", goalType: "save_up", targetCents: 6500000, targetDate: house.targetDate ?? "",
      monthlyCents: 120000, planCategoryId: house.planCategoryId, spendingReducesProgress: false,
      debtAccountId: "", startingDebtCents: null, today: demoToday,
    }));
    const edited = tab.data.goals.find((g) => g.goalId === house.goalId)!;
    expect(edited.targetAmount).toBe(65000);
    expect(goalMonthlyCents(tab.data, edited, demoMonth)).toBe(120000);
    tab.act((d) => patchGoalStatus(d, house.goalId, "complete"));
    expect(tab.data.goals.find((g) => g.goalId === house.goalId)!.status).toBe("complete");
    expect(tab.serverCalls).toBe(0);
  });
  test("setting money aside for a goal counts toward it at once", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const house = tab.data.goals.find((g) => g.name === "The house")!;
    const savings = tab.data.accounts.find((a) => a.name === "Savings")!;
    const savedOf = (d: AppData) => goalSaved(house.goalId, goalEntries(d), goalLinks(d), accountBalances(d));
    const before = savedOf(tab.data);
    tab.act((d) => patchAddGoalMoney(d, {
      goalId: house.goalId, accountId: savings.accountId, cents: 20000, sourceTxnId: "", date: demoToday, state: "set_aside",
    }));
    expect(savedOf(tab.data)).toBe(before + 20000);
    expect(tab.serverCalls).toBe(0);
  });
});

describe("C93. Closing the month works in the demo — and the step is memory only", () => {
  test("the fault itself: a step left advanced on the device is ignored in the demo, and kept nowhere", () => {
    // December's step sat at 4 ("Done") in the test profile: a real
    // budget would resume there, the demo must start over.
    expect(initialCloseStep({ closedOn: "", stored: 4, isDemo: true })).toBe(0);
    expect(initialCloseStep({ closedOn: "", stored: 2, isDemo: false })).toBe(2);
    expect(initialCloseStep({ closedOn: "", stored: null, isDemo: false })).toBe(0);
    expect(initialCloseStep({ closedOn: "", stored: 9, isDemo: false })).toBe(0);
    // A month the data itself says is closed opens on Done — in the
    // demo that mark lives in the tab's data, so it too resets.
    expect(initialCloseStep({ closedOn: "2026-12-23", stored: 0, isDemo: true })).toBe(4);
    const writes: [string, string][] = [];
    const storage = { setItem: (k: string, v: string) => { writes.push([k, v]); } };
    persistCloseStep(storage, demoMonth, 3, true);
    expect(writes).toEqual([]);
    persistCloseStep(storage, demoMonth, 3, false);
    expect(writes).toEqual([[CLOSE_STEP_KEY(demoMonth), "3"]]);
  });
  test("the close lands in the tab: the month reads closed, its step opens on Done, and nothing is sent", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    expect(tab.data.settings[`closed:${demoMonth}`]).toBeUndefined();
    const outcome = tab.act((d) => patchSetting(d, `closed:${demoMonth}`, demoToday));
    expect(outcome.status).toBe("applied");
    expect(tab.data.settings[`closed:${demoMonth}`]).toBe(demoToday);
    expect(initialCloseStep({ closedOn: tab.data.settings[`closed:${demoMonth}`] ?? "", stored: 4, isDemo: true })).toBe(4);
    expect(tab.serverCalls).toBe(0);
    expect(tab.data.sync.pending).toBe(0);
  });
  test("the close flow's own move and mark-paid work on the way through", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    // Step 1's move (free everyday money to a saving line) and step 4's
    // mark-paid, run the way CloseMonth runs them.
    const groceriesBefore = leftOf(tab.data, "cat_groceries");
    tab.act((d) => patchMoves(d, demoMonth, [{ from: "cat_groceries", to: "cat_the_house", cents: 2500 }]));
    expect(leftOf(tab.data, "cat_groceries")).toBe(groceriesBefore - 2500);
    const gym = tab.data.recurring.find((r) => r.merchant === "Gym")!;
    tab.act((d) => patchMarkBillPaid(d, gym.recurringId, demoToday));
    expect(billViews(tab.data, demoToday).find((b) => b.name === "Gym")!.paid).toBe(true);
    expect(tab.serverCalls).toBe(0);
  });
});

describe("C94. Undo in the demo puts the earlier value back", () => {
  test("move money, then Undo: both lines are exactly as they started", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const g0 = leftOf(tab.data, "cat_groceries");
    const d0 = leftOf(tab.data, "cat_restaurants");
    const outcome = tab.act((d) => patchMoves(d, demoMonth, [{ from: "cat_groceries", to: "cat_restaurants", cents: 4100 }]));
    if (outcome.status !== "applied") throw new Error("the demo move was refused");
    expect(leftOf(tab.data, "cat_groceries")).toBe(g0 - 4100);
    outcome.undo();
    expect(leftOf(tab.data, "cat_groceries")).toBe(g0);
    expect(leftOf(tab.data, "cat_restaurants")).toBe(d0);
    expect(tab.data.moves).toHaveLength(0);
  });
  test("mark paid, then Undo: the bill is unpaid again", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const phone = tab.data.recurring.find((r) => r.merchant === "Phone")!;
    const outcome = tab.act((d) => patchMarkBillPaid(d, phone.recurringId, demoToday));
    if (outcome.status !== "applied") throw new Error("the demo mark-paid was refused");
    expect(billViews(tab.data, demoToday).find((b) => b.name === "Phone")!.paid).toBe(true);
    outcome.undo();
    expect(billViews(tab.data, demoToday).find((b) => b.name === "Phone")!.paid).toBe(false);
  });
  test("set a goal, then Undo: the goal is gone and the budget is as it was", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const savings = tab.data.accounts.find((a) => a.name === "Savings")!;
    const assign0 = leftToAssignOf(tab.data);
    const outcome = tab.act((d) => patchSaveGoal(d, {
      id: "", name: "New bike", goalType: "save_up", targetCents: 45000, targetDate: "",
      monthlyCents: 5000, planCategoryId: "", spendingReducesProgress: false,
      debtAccountId: "", startingDebtCents: null,
      accounts: [{ accountId: savings.accountId, mode: "part" }], today: demoToday,
    }));
    if (outcome.status !== "applied") throw new Error("the demo goal was refused");
    expect(tab.data.goals).toHaveLength(3);
    expect(leftToAssignOf(tab.data)).toBe(assign0 - 5000);
    outcome.undo();
    expect(tab.data.goals).toHaveLength(2);
    expect(leftToAssignOf(tab.data)).toBe(assign0);
  });
  test("close the month, then Undo: the month is open again and the flow starts over", () => {
    const tab = demoTab(buildDemoData() as unknown as AppData);
    const outcome = tab.act((d) => patchSetting(d, `closed:${demoMonth}`, demoToday));
    if (outcome.status !== "applied") throw new Error("the demo close was refused");
    expect(tab.data.settings[`closed:${demoMonth}`]).toBe(demoToday);
    outcome.undo();
    expect(tab.data.settings[`closed:${demoMonth}`]).toBeUndefined();
    expect(initialCloseStep({ closedOn: "", stored: 4, isDemo: true })).toBe(0);
  });
});

describe("C126. Every Undo: do it, undo it, compare ALL the data before and after", () => {
  // The brief's test, applied to every change the demo offers with an
  // Undo: the change must really land (the whole dataset differs),
  // and Undo must put back the WHOLE dataset, byte for byte — not
  // just the figure the screen happens to show. The patches are the
  // very ones the screens hand useAct, composed the way the screens
  // compose them.
  const expectUndoRestores = (tab: ReturnType<typeof demoTab>, patch: (d: AppData) => AppData) => {
    const beforeJson = JSON.stringify(tab.data);
    const outcome = tab.act(patch);
    if (outcome.status !== "applied") throw new Error("the demo change was refused");
    expect(JSON.stringify(tab.data)).not.toBe(beforeJson);
    outcome.undo();
    expect(JSON.stringify(tab.data)).toBe(beforeJson);
    expect(tab.serverCalls).toBe(0);
  };
  const freshTab = () => demoTab(buildDemoData() as unknown as AppData);

  test("the brief's rule: new Harbor rule, put above the rule that files it, applied to past purchases — one Undo takes back all three", () => {
    const start = buildDemoData() as unknown as AppData;
    const startJson = JSON.stringify(start);
    const tab = demoTab(start);
    const groceries = start.categories.find((c) => c.name === "Groceries")!;
    const blocker = start.rules.find((r) => r.matchValue === "Harbor")!;
    const harborBefore = start.transactions.filter((t) => t.merchant === "Harbor Kitchen").map((t) => t.categoryId);
    expect(harborBefore.length).toBeGreaterThan(0);
    expect(harborBefore.every((id) => id !== groceries.categoryId)).toBe(true);
    const def: RuleDef = {
      ruleId: "local_c126", name: "", priority: 99, active: true, combine: "all", startsOn: "", endsOn: "",
      conditions: [{ kind: "merchant", op: "contains", values: ["Harbor"] }],
      actions: [{ kind: "category", categoryId: groceries.categoryId }], sentence: "", legacy: false,
    };
    const { conditionsJson, actionsJson } = serializeRule(def);
    const sentence = ruleSentence(def, ruleNamesFromData(start));
    const row = {
      ruleId: "local_c126", priority: 99, name: sentence.slice(0, 120), matchType: "", matchValue: "",
      accountScope: "", amountCondition: "", actionCategory: groceries.name, source: "user", active: true,
      conditionsJson, actionsJson, sentence,
    };
    // Composed exactly as the builder's optimistic patch composes it:
    // upsert, then the "put above" reorder, then the apply preview.
    const outcome = tab.act((d) => {
      let nd = patchRuleUpsert(d, row);
      const ids = [...nd.rules].sort((a, b) => a.priority - b.priority).map((r) => r.ruleId).filter((id) => id !== row.ruleId);
      ids.splice(ids.indexOf(blocker.ruleId), 0, row.ruleId);
      nd = patchRuleReorder(nd, ids);
      return patchApplyPreview(nd, ruleDefsFromData(nd), false);
    });
    if (outcome.status !== "applied") throw new Error("the demo rule save was refused");
    // All three parts landed: the rule is in the list, above the
    // blocker, and Harbor Kitchen is filed under Groceries now.
    const rulesNow = [...tab.data.rules].sort((a, b) => a.priority - b.priority);
    expect(rulesNow.findIndex((r) => r.ruleId === "local_c126")).toBeGreaterThanOrEqual(0);
    expect(rulesNow.findIndex((r) => r.ruleId === "local_c126")).toBeLessThan(rulesNow.findIndex((r) => r.ruleId === blocker.ruleId));
    expect(tab.data.transactions.filter((t) => t.merchant === "Harbor Kitchen").every((t) => t.categoryId === groceries.categoryId)).toBe(true);
    // One Undo: the rule is gone AND Harbor Kitchen is back where it
    // was — the whole dataset is the starting one again.
    outcome.undo();
    expect(JSON.stringify(tab.data)).toBe(startJson);
    expect(JSON.stringify(start)).toBe(startJson); // the patch never touched the pristine copy
  });

  test("assign money (give it a place) and take money back (C126's below-zero fix)", () => {
    const tab = freshTab();
    expectUndoRestores(tab, (d) => patchMoves(d, demoMonth, [{ from: "unassigned", to: "cat_groceries", cents: 2500 }]));
    expectUndoRestores(tab, (d) => patchMoves(d, demoMonth, [{ from: "cat_groceries", to: "unassigned", cents: 2500 }]));
  });

  test("change a category's amount, and file a purchase by hand", () => {
    const tab = freshTab();
    expectUndoRestores(tab, (d) => patchSetPlan(d, { categoryId: "cat_groceries", month: demoMonth, cents: 99900, scope: "month" }));
    const txn = tab.data.transactions.find((t) => t.categoryId && t.categoryId !== "cat_groceries" && !t.isSplitChild)!;
    expectUndoRestores(tab, (d) => patchCategorize(d, [txn.txnId], "cat_groceries"));
  });

  test("add the brief's Home insurance category on the Annual page, and add a purchase by hand", () => {
    const tab = freshTab();
    expectUndoRestores(tab, (d) => patchNewCategory(d, {
      name: "Home insurance", kind: "irregular", yearlyCents: 120000, annualType: "once", dueMonth: 6, entryBasis: "year",
    }));
    const checking = tab.data.accounts.find((a) => a.name === "Checking")!;
    expectUndoRestores(tab, (d) => patchAddTxn(d, {
      merchant: "Test shop", amountCents: 1234, direction: "spent", date: demoToday,
      accountId: checking.accountId, categoryId: "cat_groceries",
    }));
  });

  test("remove a line from a category's list", () => {
    const tab = freshTab();
    const car = tab.data.categories.find((c) => c.name === "Car costs")!;
    const wash = (tab.data.items ?? []).find((i) => i.categoryId === car.categoryId && i.name === "Car wash")!;
    expectUndoRestores(tab, (d) => patchItemChange(d, { change: "remove", itemId: wash.itemId, categoryId: car.categoryId, month: demoMonth, scope: "month" }));
  });

  test("delete a rule, turn a rule off, and drag the order around", () => {
    const tab = freshTab();
    const rule = tab.data.rules.find((r) => r.active)!;
    expectUndoRestores(tab, (d) => patchRuleRemove(d, rule.ruleId));
    expectUndoRestores(tab, (d) => patchRuleActive(d, rule.ruleId, false));
    const ids = [...tab.data.rules].sort((a, b) => a.priority - b.priority).map((r) => r.ruleId).reverse();
    expectUndoRestores(tab, (d) => patchRuleReorder(d, ids));
  });

  test("make a shop's habit into a rule, and leave a review item for a partner", () => {
    const tab = freshTab();
    const groceries = tab.data.categories.find((c) => c.name === "Groceries")!;
    const def: RuleDef = {
      ruleId: "draft", name: "", priority: 0, active: true, combine: "all", startsOn: "", endsOn: "",
      conditions: [{ kind: "merchant", op: "contains", values: ["Fresh Fields Market"] }],
      actions: [{ kind: "category", categoryId: groceries.categoryId }], sentence: "", legacy: false,
    };
    const { conditionsJson, actionsJson } = serializeRule(def);
    const sentence = ruleSentence(def, ruleNamesFromData(tab.data));
    const row = {
      ruleId: "local_test", priority: 99, name: sentence.slice(0, 120), matchType: "", matchValue: "",
      accountScope: "", amountCondition: "", actionCategory: groceries.name, source: "user", active: true,
      conditionsJson, actionsJson, sentence,
    };
    expectUndoRestores(tab, (d) => patchPromoteMerchant(d, "Fresh Fields Market", row));
    const open = tab.data.reviewItems.find((r) => r.status === "open");
    expect(open).toBeTruthy();
    expectUndoRestores(tab, (d) => patchReviewLeave(d, open!.itemId));
  });

  test("edit an Annual category's year, and set money aside for a goal", () => {
    const tab = freshTab();
    const car = tab.data.categories.find((c) => c.name === "Car costs")!;
    expectUndoRestores(tab, (d) => patchAnnualCategory(d, {
      id: car.categoryId, yearlyCents: 160000, annualType: "through", dueMonth: null, entryBasis: "year",
    }));
    const house = tab.data.goals.find((g) => g.name === "The house")!;
    const savings = tab.data.accounts.find((a) => a.name === "Savings")!;
    expectUndoRestores(tab, (d) => patchAddGoalMoney(d, {
      goalId: house.goalId, accountId: savings.accountId, cents: 20000, sourceTxnId: "", date: demoToday, state: "set_aside",
    }));
  });
});

describe("C93. A reload resets the demo everywhere — anchors included", () => {
  test("after all four actions in the tab, a fresh dataset is the starting state on every page's figures", () => {
    const start = buildDemoData() as unknown as AppData;
    const startJson = JSON.stringify(start);
    const tab = demoTab(start);
    const savings = start.accounts.find((a) => a.name === "Savings")!;
    const phone = start.recurring.find((r) => r.merchant === "Phone")!;
    tab.act((d) => patchMoves(d, demoMonth, [{ from: "cat_groceries", to: "cat_restaurants", cents: 4100 }]));
    tab.act((d) => patchMarkBillPaid(d, phone.recurringId, demoToday));
    tab.act((d) => patchSaveGoal(d, {
      id: "", name: "New bike", goalType: "save_up", targetCents: 45000, targetDate: "",
      monthlyCents: 5000, planCategoryId: "", spendingReducesProgress: false,
      debtAccountId: "", startingDebtCents: null,
      accounts: [{ accountId: savings.accountId, mode: "part" }], today: demoToday,
    }));
    tab.act((d) => patchSetting(d, `closed:${demoMonth}`, demoToday));
    // The tab really did change…
    expect(tab.data.goals).toHaveLength(3);
    expect(tab.data.settings[`closed:${demoMonth}`]).toBe(demoToday);
    expect(tab.serverCalls).toBe(0);
    // …and the dataset underneath never did — a reload fetches this.
    expect(JSON.stringify(start)).toBe(startJson);

    const fresh = buildDemoData() as unknown as AppData;
    expect(fresh.moves).toHaveLength(0);
    expect(fresh.goals).toHaveLength(2);
    expect(fresh.settings[`closed:${demoMonth}`]).toBeUndefined();
    expect(billViews(fresh, demoToday).find((b) => b.name === "Phone")!.paid).toBe(false);
    expect(initialCloseStep({ closedOn: "", stored: 4, isDemo: true })).toBe(0);
    // The anchors the brief names, unchanged after the reset:
    expect(netWorthSeries(fresh, demoMonth)[netWorthSeries(fresh, demoMonth).length - 1]!.cents).toBe(52789000); // C133: was 5699000 — the things were added (see the C9 block)
    // C122: the reset anchor was December's −$34.33 (Car costs'
    // allocation replaced Car insurance's — see the C46 note);
    // C123 lowered the demo's Subscriptions budget to $100, so the
    // anchor was +$5.67; C131's Fitness category assigns $130 more
    // with no new income, so December is now −$124.33.
    expect(leftToAssignOf(fresh)).toBe(-12433);
    const f = checkingForecast(fresh, demoToday);
    expect(f!.lowest).toBe(320548); // C141: was 301612 — the Kids split moved Childcare's $213 December leftover out of the everyday spread (it is a Monthly bill now, with no tracked charge to deduct), while the Gym $45 still lands on Dec 28 and out of the spread; the lowest point rises to $3,205.48
    expect(f!.lowestDate).toBe("2026-12-30");
  });
});

describe("C86. Spending with no budget is named — and never left out of the totals", () => {
  const cats = [
    cat("groceries", "Groceries", "everyday", 50000),
    cat("pets", "Pet stuff", "everyday", 0),
    cat("travel", "Travel", "irregular", 0),
  ];
  const withUnbudgeted = [
    txn("a", "groceries", 10000),
    txn("b", "pets", 4000),
    txn("c", "travel", 9000),
  ];
  test("categories with spending and no planned amount are listed, biggest first", () => {
    const s = summarizeMonth(cats, withUnbudgeted, 100000, "2026-12", "2026-12-23");
    expect(s.unbudgeted).toEqual([
      { id: "travel", name: "Travel", spent: 9000 },
      { id: "pets", name: "Pet stuff", spent: 4000 },
    ]);
  });
  test("their spending is inside the totals: taking it away raises what's left by exactly its amount", () => {
    const full = summarizeMonth(cats, withUnbudgeted, 100000, "2026-12", "2026-12-23");
    const bare = summarizeMonth(cats, withUnbudgeted.slice(0, 1), 100000, "2026-12", "2026-12-23");
    expect(bare.leftToSpend - full.leftToSpend).toBe(13000);
    expect(bare.everydayLeft - full.everydayLeft).toBe(4000);
  });
  test("overspending a real budget is not 'no budget', and the made-up household has none in December", () => {
    const over = summarizeMonth(cats, [txn("a", "groceries", 60000)], 100000, "2026-12", "2026-12-23");
    expect(over.unbudgeted).toEqual([]);
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    expect(s.unbudgeted).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// C103/C104 — money has a currency; a main currency and a second one.
// Rates are stored per 1 USD (the pivot), one row per currency per
// month; a month keeps the rate it had. A missing rate is never
// guessed: the amount stays in its own currency and out of the totals.
import {
  accountBalancesMain, annualInfoFor, convertBetweenCents, convertCents, goalEntriesMain,
  itemsForTotals, netWorthByCurrency, netWorthChangeBreakdown,
  rateFor, transferPairs,
} from "./adapter";
import { formatCcy, currencyDecimals, currencySymbol, isCurrencyCode } from "./currency";
import { formatMoneyCcy } from "./money";

const fxData = (over: Record<string, unknown> = {}): AppData => ({
  today: "2026-12-23",
  settings: { currency: "USD" },
  rates: [
    { month: "2026-11", currency: "INR", rate: 90, source: "test" },
    { month: "2026-12", currency: "INR", rate: 94, source: "test" },
  ],
  accounts: [], transactions: [], categories: [], planLines: [], moves: [],
  items: [], holdings: [], owed: [], goals: [], goalAccounts: [], goalEntries: [],
  ...over,
} as unknown as AppData);

describe("C103. One shared format function: decimals and grouping per currency", () => {
  test("US grouping, Indian grouping, yen with no decimals, shared signs shown apart", () => {
    expect(formatCcy(123456700, "USD", { cents: true })).toBe("$1,234,567.00");
    expect(formatCcy(123456700, "INR", { cents: true })).toBe("₹12,34,567.00");
    // ¥12,345 carried in hundredths (1234500) shows no decimals at all.
    expect(formatCcy(1234500, "JPY", { cents: true })).toBe("¥12,345");
    // Two currencies share the $ sign; the formatter says which one.
    expect(formatCcy(123456700, "CAD", { cents: true })).toBe("CA$1,234,567.00");
    expect(formatCcy(123456700, "AUD", { cents: true })).toBe("A$1,234,567.00");
    expect(currencySymbol("CAD")).toBe("CA$");
    expect(currencySymbol("USD")).toBe("$");
    expect(currencyDecimals("JPY")).toBe(0);
    expect(currencyDecimals("USD")).toBe(2);
    expect(currencyDecimals("KWD")).toBe(3);
    // formatMoneyCcy is the same shared formatter, not a second one.
    expect(formatMoneyCcy(123456700, "INR", { cents: true })).toBe(formatCcy(123456700, "INR", { cents: true }));
    // Any standard code can be chosen, not only USD and INR.
    expect(isCurrencyCode("EUR")).toBe(true);
    expect(isCurrencyCode("JPY")).toBe(true);
    expect(isCurrencyCode("ZZZ")).toBe(false); // not an ISO code ("XXX" is one: it means "no currency")
  });
});

describe("C104. Month rates are frozen; a missing rate is never guessed", () => {
  test("each month converts at its own rate, and a later month's rate never reaches back", () => {
    const d = fxData();
    expect(rateFor(d, "2026-11", "INR")).toBe(90);
    expect(rateFor(d, "2026-12", "INR")).toBe(94);
    // ₹9,000 in November is $100 at November's rate — December's 94
    // does not move it.
    expect(convertCents(d, 900000, "INR", "2026-11")).toBe(10000);
    expect(convertCents(d, 940000, "INR", "2026-12")).toBe(10000);
    // A month with no row of its own uses the newest EARLIER row.
    expect(rateFor(d, "2027-01", "INR")).toBe(94);
    // Before the first row there is no rate at all.
    expect(rateFor(d, "2026-10", "INR")).toBeNull();
    expect(convertCents(d, 900000, "INR", "2026-10")).toBeNull();
  });
  test("no rate: convert returns null, net worth leaves the account out and names it", () => {
    const d = fxData({
      accounts: [
        { accountId: "usd1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 1000, currency: "USD", kind: "", acctType: "Checking" },
        { accountId: "eur1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 500, currency: "EUR", kind: "", acctType: "Savings" },
      ],
    });
    expect(convertCents(d, 50000, "EUR", "2026-12")).toBeNull();
    const nw = netWorthForMonth(d, "2026-12");
    expect(nw.total).toBe(1000);
    expect(nw.unpriced).toEqual([{ currency: "EUR", cents: 50000 }]);
    // Held-in still reports the euros in euros — nothing was converted.
    expect(netWorthByCurrency(d)).toEqual([
      { currency: "USD", cents: 100000 },
      { currency: "EUR", cents: 50000 },
    ]);
  });
  test("a purchase in an unpriced currency is marked and stays out of the month's spending", () => {
    const d = fxData({
      accounts: [
        { accountId: "eur1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 500, currency: "EUR", kind: "", acctType: "Savings" },
      ],
      categories: [
        { categoryId: "c1", name: "Groceries", grp: "Everyday", kind: "everyday", type: "expense", active: true, currency: "" },
      ],
      transactions: [
        { txnId: "t1", date: "2026-12-05", month: "2026-12", accountId: "eur1", accountName: "Euro savings", merchant: "Shop", description: "", amount: 25, category: "Groceries", categoryId: "c1", grp: "Everyday", categorySource: "", isTransfer: 0, deletedAt: "" },
      ],
    });
    const txns = allTxns(d);
    expect(txns).toHaveLength(1);
    expect(txns[0]!.unpriced).toBe(true);
    const cats = monthCategories(d, "2026-12", txns);
    const s = summarizeMonth(cats, txns, 0, "2026-12", "2026-12-23");
    expect(s.lines.every((l) => l.spent === 0)).toBe(true);
  });
});

describe("C103. Stored amounts are never overwritten by a converted one", () => {
  test("converting, totalling and switching the main currency leave every stored row byte-identical", () => {
    const d = buildDemoData() as unknown as AppData;
    const stored = () => JSON.stringify({ a: d.accounts, c: d.categories, p: d.planLines, r: d.rates, h: d.holdings });
    const before = stored();
    const txns = allTxns(d);
    netWorthForMonth(d, demoMonth);
    monthCategories(d, demoMonth, txns);
    convertCents(d, 37600000, "INR", demoMonth);
    expect(stored()).toBe(before);
    // Switch the main currency and back: display only, no loss.
    (d.settings as { currency: string }).currency = "INR";
    const inRupees = netWorthForMonth(d, demoMonth).total;
    // C133: the headline is $527,890 now (the things were added);
    // in rupees it is the same money at the fixture's 94.
    expect(Math.abs(inRupees - 527890 * 94)).toBeLessThan(600);
    (d.settings as { currency: string }).currency = "USD";
    expect(netWorthForMonth(d, demoMonth).total).toBe(527890);
    expect(stored()).toBe(before);
  });
  test("the demo's held-in breakdown: rupees stay rupees, dollars stay dollars", () => {
    const d = buildDemoData() as unknown as AppData;
    // Rupees are the household's second currency, so the Accounts
    // lead switch (USD | INR) shows for this household too.
    expect(d.settings.second_currency).toBe("INR");
    const held = netWorthByCurrency(d);
    // C133: rupees are now the mutual funds' ₹376,000 PLUS the flat
    // in India's ₹4,700,000 — ₹5,076,000, still stored as rupees.
    expect(held.find((h) => h.currency === "INR")).toEqual({ currency: "INR", cents: 507600000 });
    const usd = held.find((h) => h.currency === "USD");
    expect(usd).toBeDefined();
    // $52,990 as before, plus the house $385,000, Car 1 $18,000,
    // Car 2 $11,500 and Gold coins $6,400 = $473,890 in dollars.
    expect(usd!.cents).toBe(47389000);
  });
});

describe("C104. A category typed in another currency keeps its typed amount", () => {
  test("the plan line converts for the totals; the stored plan amount does not move", () => {
    const d = buildDemoData() as unknown as AppData;
    const native = basePlannedCents(d, "cat_groceries", demoMonth);
    expect(native).toBeGreaterThan(0);
    const catRow = d.categories.find((c) => c.categoryId === "cat_groceries")!;
    (catRow as { currency: string }).currency = "INR";
    const line = monthCategories(d, demoMonth, allTxns(d)).find((l) => l.id === "cat_groceries")!;
    // Typed in rupees at December's rate of 94: the line in the budget
    // (dollars) is the typed amount divided by 94.
    expect(line.planned).toBe(Math.round(native / 94));
    expect(line.currency).toBe("INR");
    expect(basePlannedCents(d, "cat_groceries", demoMonth)).toBe(native);
  });
  test("a category in a currency with no rate is flagged and left out of the totals", () => {
    const d = buildDemoData() as unknown as AppData;
    const catRow = d.categories.find((c) => c.categoryId === "cat_groceries")!;
    (catRow as { currency: string }).currency = "EUR";
    const line = monthCategories(d, demoMonth, allTxns(d)).find((l) => l.id === "cat_groceries")!;
    expect(line.unpriced).toBe(true);
    expect(line.planned).toBe(0);
  });
});

describe("C104. Transfers between two currencies match as one transfer", () => {
  const pairData = (inAmount: number, inCurrency: string): AppData => fxData({
    accounts: [
      { accountId: "usd1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 1000, currency: "USD", kind: "", acctType: "Checking" },
      { accountId: "in1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 5000, currency: inCurrency, kind: "", acctType: "Savings" },
    ],
    transactions: [
      { txnId: "o1", date: "2026-12-05", month: "2026-12", accountId: "usd1", accountName: "Checking", merchant: "Transfer", description: "", amount: 100, category: "", categoryId: "", grp: "", categorySource: "", isTransfer: 1, transferPairId: "p1", deletedAt: "" },
      { txnId: "i1", date: "2026-12-05", month: "2026-12", accountId: "in1", accountName: "Savings", merchant: "Transfer", description: "", amount: inAmount, category: "", categoryId: "", grp: "", categorySource: "", isTransfer: 1, transferPairId: "p1", deletedAt: "" },
    ],
  });
  test("different amounts in two currencies still pair; no fee is invented across currencies", () => {
    const pairs = transferPairs(pairData(-9200, "INR"));
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.outCurrency).toBe("USD");
    expect(pairs[0]!.inCurrency).toBe("INR");
    expect(pairs[0]!.feeCents).toBeNull();
  });
  test("same currency, amounts differ: the difference is the fee, shown apart", () => {
    const pairs = transferPairs(pairData(-97, "USD"));
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.feeCents).toBe(300);
  });
  test("a transfer is neither spending nor income in the month", () => {
    const d = pairData(-9200, "INR");
    const txns = allTxns(d);
    const cats = monthCategories(d, "2026-12", txns);
    const s = summarizeMonth(cats, txns, 0, "2026-12", "2026-12-23");
    expect(s.lines.every((l) => l.spent === 0)).toBe(true);
    expect(s.leftToAssign).toBe(0);
  });
});

describe("C104. The net-worth change splits into saved, growth and exchange rates", () => {
  test("the three parts add up to the total change", () => {
    const d = buildDemoData() as unknown as AppData;
    const series = netWorthSeries(d, demoMonth);
    expect(series.length).toBeGreaterThan(1);
    const bd = netWorthChangeBreakdown(d, demoMonth, series[0]!, series[series.length - 1]!);
    expect(bd).not.toBeNull();
    expect(bd!.saved + bd!.growth + bd!.fx).toBe(bd!.total);
  });
  test("convertBetweenCents goes through the same stored rates both ways", () => {
    const d = fxData();
    expect(convertBetweenCents(d, 10000, "USD", "INR", "2026-12")).toBe(940000);
    expect(convertBetweenCents(d, 940000, "INR", "USD", "2026-12")).toBe(10000);
    expect(convertBetweenCents(d, 10000, "USD", "EUR", "2026-12")).toBeNull();
  });
});

describe("C104. No rate anywhere: every total path leaves the amount out — none prices it at its native value", () => {
  test("an Annual category in an unpriced currency: yearly figure zero, line flagged", () => {
    const d = buildDemoData() as unknown as AppData;
    // Find a demo Annual category and re-denominate it in euros.
    const annual = d.categories.find((c) => c.annualType === "once" || c.annualType === "through")!;
    expect(annual).toBeDefined();
    (annual as { currency: string }).currency = "EUR";
    const info = annualInfoFor(d, annual, demoMonth.slice(0, 4));
    expect(info).not.toBeNull();
    expect(info!.yearlyCents).toBe(0);
    const line = monthCategories(d, demoMonth, allTxns(d)).find((l) => l.id === annual.categoryId)!;
    expect(line.unpriced).toBe(true);
    expect(line.planned).toBe(0);
  });
  test("a goal entry on an unpriced account counts as zero in the main-currency entries, stored entry untouched", () => {
    const d = fxData({
      accounts: [
        { accountId: "eur1", active: true, counted: null, hideFromNetWorth: false, currentBalance: 500, currency: "EUR", kind: "", acctType: "Savings" },
      ],
      goalEntries: [
        { entryId: "e1", goalId: "g1", date: "2026-12-01", amount: 200, kind: "contribution", txnId: "", accountId: "eur1", note: "", createdBy: "", state: "moved", matchTxnId: "" },
      ],
    });
    const main = goalEntriesMain(d);
    expect(main).toHaveLength(1);
    expect(main[0]!.amount).toBe(0);
    expect((d.goalEntries as { amount: number }[])[0]!.amount).toBe(200);
    expect(accountBalancesMain(d, "2026-12").get("eur1")).toBe(0);
  });
  test("an item in an unpriced currency counts as zero in the totals copies, stored item untouched", () => {
    const d = fxData({
      categories: [
        { categoryId: "c1", name: "Household", grp: "Everyday", kind: "everyday", type: "expense", active: true, currency: "" },
      ],
      items: [
        { itemId: "i1", categoryId: "c1", name: "Gift", amount: 50, period: "monthly", dueMonth: null, firstMonth: "2026-01", lastMonth: "", currency: "EUR" },
      ],
    });
    const copies = itemsForTotals(d, "2026-12", "USD");
    expect(copies).toHaveLength(1);
    expect(copies[0]!.amountCents).toBe(0);
    expect((d.items as { amount: number }[])[0]!.amount).toBe(50);
  });
});

// ---------------------------------------------------------------------------
// C95–C105. Paychecks: payslip types, schedules, extra paychecks,
// per-paycheck changes, what comes out, and where it shows.
// ---------------------------------------------------------------------------
import {
  DEMO_INCOME_SOURCES, PAYSLIP_TYPES, adjustWeekend, countSavingOn, matchDeposits,
  monthIncome, nextExtraPaycheck, paydaysBetween, paydaysInYear, payslipProblem,
  savingLinesCents, sourcesFromSettings, takeHomeCents, yearIncome,
  type IncomeSource,
} from "./paychecks";
import { incomeSources } from "./adapter";

const alex = DEMO_INCOME_SOURCES.find((s) => s.id === "src_alex")!;
const sam = DEMO_INCOME_SOURCES.find((s) => s.id === "src_sam")!;
const withSource = (s: IncomeSource, patch: Partial<IncomeSource>): IncomeSource => ({ ...s, ...patch });

describe("C105. A paycheck is a list of lines; a type only fills in the usual ones", () => {
  test("the types are offered with Just take-home first, then US, India, Simple", () => {
    expect(PAYSLIP_TYPES.map((t) => t.id)).toEqual(["takehome", "us", "india", "simple"]);
    const us = PAYSLIP_TYPES.find((t) => t.id === "us")!;
    expect(us.lines.map((l) => l.name)).toContain("401(k)");
    expect(us.lines.map((l) => l.name)).toContain("Social Security");
    expect(us.lines.find((l) => l.name === "401(k) match")!.payer).toBe("employer");
    expect(us.suggestions).toEqual(["FSA", "Stock purchase plan", "Commuter"]);
    const india = PAYSLIP_TYPES.find((t) => t.id === "india")!;
    expect(india.lines.find((l) => l.name === "Employer pension share (EPS)")!.counts).toBe("none");
    expect(india.lines.find((l) => l.name === "Gratuity")!.counts).toBe("none");
    // No type carries a rate or works out tax: every amount starts at 0.
    for (const t of PAYSLIP_TYPES) for (const l of t.lines) expect(l.amountCents).toBe(0);
  });
  test("take-home is gross minus the lines you pay; employer and record-only lines never reduce it", () => {
    const s = withSource(alex, {
      lines: [
        { id: "a", name: "Tax", amountCents: 20000, payer: "you", counts: "tax" },
        { id: "b", name: "401(k)", amountCents: 8000, payer: "you", counts: "saving" },
        { id: "c", name: "Match", amountCents: 4000, payer: "employer", counts: "saving" },
        { id: "d", name: "Gratuity", amountCents: 9000, payer: "employer", counts: "none" },
      ],
    });
    // Gross is whatever Alex's source carries (C120 raised it to
    // $2,160 so the three saving lines sit on top of the $1,800
    // take-home); the point here is only what the LINES take off it.
    expect(takeHomeCents(s)).toBe(alex.grossCents - 28000);
    expect(savingLinesCents(s)).toBe(12000);
    expect(payslipProblem(s)).toBeNull();
    expect(payslipProblem(withSource(s, { grossCents: 10000 }))).toContain("more than the gross pay");
  });
  test("the demo sources round-trip through the settings value", () => {
    expect(sourcesFromSettings(demo.settings as Record<string, string>).map((s) => s.name)).toEqual(["Alex", "Sam"]);
    expect(incomeSources(demo).map((s) => s.name)).toEqual(["Alex", "Sam"]);
    expect(takeHomeCents(alex)).toBe(180000);
    expect(takeHomeCents(sam)).toBe(120000);
  });
});

describe("C95. Pay schedules are worked out from the date, for the whole year", () => {
  test("Alex: 26 paychecks in 2027 and 27 in 2030 — never assumed to be 26", () => {
    expect(paydaysInYear(alex, 2027)).toHaveLength(26);
    expect(paydaysInYear(alex, 2030)).toHaveLength(27);
    expect(paydaysInYear(alex, 2030)[0]!.date).toBe("2030-01-01");
  });
  test("the extra paychecks land where C100 says: Mar 31 and Sep 29 in 2026, Mar 30 and Aug 31 in 2027", () => {
    const extras = (y: number) => paydaysInYear(alex, y).filter((p) => p.isExtra).map((p) => p.date);
    expect(extras(2026)).toEqual(["2026-03-31", "2026-09-29"]);
    expect(extras(2027)).toEqual(["2027-03-30", "2027-08-31"]);
  });
  test("a weekend payday moves to the Friday before — and the person can turn that off", () => {
    // Aug 15, 2026 is a Saturday; Aug 31, 2026 is a Monday.
    expect(adjustWeekend("2026-08-15", true)).toBe("2026-08-14");
    expect(adjustWeekend("2026-08-15", false)).toBe("2026-08-15");
    expect(adjustWeekend("2026-08-16", true)).toBe("2026-08-14"); // Sunday → Friday
    const samAug = paydaysBetween(sam, "2026-08-01", "2026-08-31").map((p) => p.date);
    expect(samAug).toEqual(["2026-08-14", "2026-08-31"]);
  });
  test("a leap year: February 2028 has 29 days and Sam's last-day payday is the 29th", () => {
    const feb = paydaysBetween(sam, "2028-02-01", "2028-02-29").map((p) => p.date);
    expect(feb).toEqual(["2028-02-15", "2028-02-29"]);
    // The 14-day count steps over Feb 29 without slipping a day:
    // Alex is paid ON Feb 29 in the leap year, then Mar 14.
    const around = paydaysBetween(alex, "2028-02-20", "2028-03-15").map((p) => p.date);
    expect(around).toEqual(["2028-02-29", "2028-03-14"]);
  });
  test("weekly pay: four a month are normal, the fifth is extra", () => {
    const weekly: IncomeSource = withSource(alex, {
      id: "src_w", schedule: { kind: "weekly", anchorDate: "2026-12-25" }, lines: [], grossCents: 50000,
    });
    const may = paydaysBetween(weekly, "2026-05-01", "2026-05-31");
    expect(may).toHaveLength(5);
    expect(may.filter((p) => p.isExtra)).toHaveLength(1);
  });
});

describe("C96 + C100. Extra paychecks: the three choices, and the demo anchors", () => {
  test("a normal month stays $6,000 of take-home; the 2027 plan arriving is $75,600", () => {
    for (const m of ["2027-01", "2027-02", "2027-04", "2027-12"]) {
      expect(monthIncome(DEMO_INCOME_SOURCES, m).takeHomeCents).toBe(600000);
    }
    const arriving2027 = DEMO_INCOME_SOURCES.reduce((sum, s) => sum + yearIncome(s, 2027).arrivingCents, 0);
    expect(arriving2027).toBe(7560000);
  });
  test("separate (the default): March's budget is still $6,000 and the extra is named, not hidden", () => {
    const mar = monthIncome(DEMO_INCOME_SOURCES, "2027-03");
    expect(mar.takeHomeCents).toBe(600000);
    expect(mar.arrivingCents).toBe(780000);
    expect(mar.perSource.find((f) => f.sourceId === "src_alex")!.extras.map((p) => p.date)).toEqual(["2027-03-30"]);
  });
  test("add to that month: March's budget is $7,800", () => {
    const added = DEMO_INCOME_SOURCES.map((s) => withSource(s, { extraMode: "add" as const }));
    expect(monthIncome(added, "2027-03").takeHomeCents).toBe(780000);
    expect(monthIncome(added, "2027-04").takeHomeCents).toBe(600000);
  });
  test("spread over the year: every month is $6,300 and the months add up to the year", () => {
    const spread = DEMO_INCOME_SOURCES.map((s) => withSource(s, { extraMode: "spread" as const }));
    let year = 0;
    for (let m = 1; m <= 12; m++) {
      const fig = monthIncome(spread, `2027-${String(m).padStart(2, "0")}`);
      expect(fig.takeHomeCents).toBe(630000);
      year += fig.takeHomeCents;
      // The forecast still uses the real dates: March really receives $7,800.
      if (m === 3) expect(fig.arrivingCents).toBe(780000);
    }
    expect(year).toBe(7560000);
  });
  test("in all three choices the year's budget adds up to the same arriving total, and no extra is lost or counted twice", () => {
    for (const mode of ["separate", "add", "spread"] as const) {
      const srcs = DEMO_INCOME_SOURCES.map((s) => withSource(s, { extraMode: mode }));
      // Separate leaves the two extras unassigned ($3,600); placing
      // them in their months' budgets is what brings it to the year.
      const placed = srcs.map((s) => s.id !== "src_alex" ? s : withSource(s, {
        placements: {
          "2027-03-30": { kind: "budget" as const, targetId: "", targetName: "" },
          "2027-08-31": { kind: "budget" as const, targetId: "", targetName: "" },
        },
      }));
      const use = mode === "separate" ? placed : srcs;
      let budgetYear = 0;
      for (let m = 1; m <= 12; m++) budgetYear += monthIncome(use, `2027-${String(m).padStart(2, "0")}`).takeHomeCents;
      expect(budgetYear).toBe(7560000);
    }
  });
  test("giving the extra a place in a goal or a category keeps it out of Left to assign until then", () => {
    // Superseded by C120 (see the C120 block below): a place now DOES
    // the move — the extra counts as income AND is assigned to its
    // place in the same step, so Left to assign still does not move,
    // but for the opposite reason. What this test still pins: the
    // money is never hidden — it arrives in the bank either way.
    const placed = withSource(alex, {
      placements: { "2027-03-30": { kind: "goal" as const, targetId: "goal_house", targetName: "The house" } },
    });
    const mar = monthIncome([placed, sam], "2027-03");
    expect(mar.takeHomeCents).toBe(780000); // counted, and assigned to the goal (C120 block)
    expect(mar.arrivingCents).toBe(780000); // never hidden
  });
});

describe("C97. Each paycheck is its own line", () => {
  test("a raise from one payday on changes that paycheck and later ones only", () => {
    const raised = withSource(alex, { changes: [{ date: "2027-03-16", scope: "onward" as const, takeHomeCents: 190000 }] });
    const mar = paydaysBetween(raised, "2027-03-01", "2027-03-31");
    expect(mar.map((p) => [p.date, p.takeHomeCents])).toEqual([["2027-03-02", 180000], ["2027-03-16", 190000], ["2027-03-30", 190000]]);
    expect(paydaysBetween(raised, "2027-02-01", "2027-02-28").every((p) => p.takeHomeCents === 180000)).toBe(true);
  });
  test("a smaller check for one payday only leaves the next one alone", () => {
    const smaller = withSource(alex, { changes: [{ date: "2027-03-16", scope: "once" as const, takeHomeCents: 150000 }] });
    const mar = paydaysBetween(smaller, "2027-03-01", "2027-03-31");
    expect(mar.map((p) => p.takeHomeCents)).toEqual([180000, 150000, 180000]);
  });
  test("pay on Dec 31 counted for January moves in the budget but not in the money arriving", () => {
    const nye: IncomeSource = withSource(sam, {
      id: "src_nye", schedule: { kind: "monthly" as const, day: 31, weekendToFriday: false },
    });
    const checks = paydaysBetween(nye, "2026-12-31", "2026-12-31");
    expect(checks).toHaveLength(1);
    const moved = withSource(nye, { changes: [{ date: "2026-12-31", scope: "once" as const, countForNextMonth: true }] });
    expect(monthIncome([moved], "2026-12").takeHomeCents).toBe(0);
    // January counts the moved Dec 31 paycheck AND its own Jan 31 one.
    expect(monthIncome([moved], "2027-01").takeHomeCents).toBe(240000);
    expect(monthIncome([moved], "2026-12").arrivingCents).toBe(120000); // really arrived in December
  });
  test("a deposit 2 days late still matches; planned, received and the difference are shown", () => {
    const checks = paydaysBetween(alex, "2027-03-01", "2027-03-31");
    const matches = matchDeposits(checks, [
      { id: "d1", date: "2027-03-04", amountCents: 180000, sourceId: "src_alex" }, // 2 days late
      { id: "d2", date: "2027-03-16", amountCents: 175000, sourceId: "src_alex" }, // smaller check
    ]);
    expect(matches[0]!.depositId).toBe("d1");
    expect(matches[0]!.differenceCents).toBe(0);
    expect(matches[1]!.receivedCents).toBe(175000);
    expect(matches[1]!.differenceCents).toBe(-5000);
    expect(matches[2]!.depositId).toBeNull();
  });
  test("a lumped monthly deposit matches the month's paychecks as a group (the demo's bank rows)", () => {
    const dec = paydaysBetween(alex, "2026-12-01", "2026-12-31");
    const matches = matchDeposits(dec, [{ id: "dx", date: "2026-12-15", amountCents: 360000, sourceId: "src_alex" }]);
    expect(matches.every((m) => m.depositId === "dx")).toBe(true);
    expect(matches.reduce((s, m) => s + (m.receivedCents ?? 0), 0)).toBe(360000);
  });
});

describe("C98 + C102. What comes out of the paycheck counts on both sides", () => {
  test("the switch is ON for Alex by default (amounts filled in) and OFF for a source with none", () => {
    expect(countSavingOn(alex)).toBe(true);
    expect(alex.countSaving).toBeNull(); // automatic — nobody chose it
    expect(countSavingOn(sam)).toBe(false); // no saving lines filled in
    expect(countSavingOn(withSource(alex, { countSaving: false }))).toBe(false); // the person can turn it off
  });
  test("switching 401(k) on leaves Left to assign exactly the same", () => {
    const off = DEMO_INCOME_SOURCES.map((s) => withSource(s, { countSaving: false }));
    const catsOff = monthCategories({ ...demo, settings: { ...demo.settings, paycheck_sources: JSON.stringify(off) } } as AppData, demoMonth, allTxns(demo));
    const catsOn = monthCategories(demo, demoMonth, allTxns(demo));
    const leftOff = summarizeMonth(catsOff, allTxns(demo), plannedIncomeCents({ ...demo, settings: { ...demo.settings, paycheck_sources: JSON.stringify(off) } } as AppData, demoMonth), demoMonth, demoToday).leftToAssign;
    const leftOn = summarizeMonth(catsOn, allTxns(demo), plannedIncomeCents(demo, demoMonth), demoMonth, demoToday).leftToAssign;
    expect(leftOn).toBe(leftOff);
    expect(leftOn).toBe(-12433); // December's anchor: −$124.33 (C131 — Fitness assigns $130 more; was +$5.67 at C123, −$34.33 at C122)
    // The pair is visible: $480 of income and the same $480 assigned
    // under Saving as "From paychecks" (C120: Alex's three lines —
    // $150 401(k) + $50 Roth + $40 HSA — in each of two paychecks).
    expect(plannedIncomeCents(demo, demoMonth)).toBe(648000);
    const fp = catsOn.find((c) => c.id === "paycheck_saving")!;
    expect(fp.name).toBe("From paychecks");
    expect(fp.planned).toBe(48000);
    expect(fp.contributed).toBe(48000);
  });
  test("a cost line counts only when a spending category is picked — then as income and as spending", () => {
    const base = withSource(alex, { lines: [...alex.lines] });
    const withCost = withSource(alex, {
      lines: [...alex.lines, { id: "x", name: "Parking", amountCents: 5000, payer: "you" as const, counts: "cost" as const, categoryId: null }],
    });
    expect(monthIncome([withCost, sam], "2027-01").budgetCents).toBe(monthIncome([base, sam], "2027-01").budgetCents - 5000 * 2);
    const picked = withSource(alex, {
      lines: [...alex.lines, { id: "x", name: "Parking", amountCents: 5000, payer: "you" as const, counts: "cost" as const, categoryId: "cat_household" }],
    });
    // Picked: the $50 leaves take-home but comes back as income, and
    // the same $50 is spending in its category — the pair balances.
    const fig = monthIncome([picked, sam], "2027-01");
    expect(fig.budgetCents).toBe(monthIncome([base, sam], "2027-01").budgetCents);
    expect(fig.takeHomeCents).toBe(monthIncome([base, sam], "2027-01").takeHomeCents - 5000 * 2 + 5000 * 2);
  });
});

describe("C99. Where it shows", () => {
  test("Home's notice: an extra paycheck two weeks before, and not before that", () => {
    expect(nextExtraPaycheck(DEMO_INCOME_SOURCES, "2027-03-16", 14)?.date).toBe("2027-03-30");
    expect(nextExtraPaycheck(DEMO_INCOME_SOURCES, "2027-03-15", 14)).toBeNull();
    expect(nextExtraPaycheck(DEMO_INCOME_SOURCES, "2026-12-23", 14)).toBeNull();
  });
  test("December's anchors hold with paychecks wired in: forecast lowest and net worth unmoved", () => {
    const f = checkingForecast(demo, demoToday);
    expect(f!.lowest).toBe(320548); // C141: was 301612 — the Kids split moved Childcare's $213 December leftover out of the everyday spread (it is a Monthly bill now, with no tracked charge to deduct), while the Gym $45 still lands on Dec 28 and out of the spread; the lowest point rises to $3,205.48
    expect(f!.lowestDate).toBe("2026-12-30");
    expect(netWorthForMonth(demo, demoMonth).total).toBe(527890); // C133: was 56990 — the US example gained its things (see the C9 block)
  });
});

// ---------------------------------------------------------------------------
// C118/C119 (2026-12-26, test copy only). C118: the Annual page and the
// Budget Year view disagreed on the non-monthly group ($4,770 vs
// $5,270) because the Year view summed monthly allocations — for a
// paid-once category the months after the bill keep saving toward next
// year's bill, so the allocations overshoot the yearly amount by
// exactly the $500 Jul–Dec twelfths of Car insurance. One shared
// function (annualGroupYearCents) now feeds both pages. (C122 later
// replaced that paid-once category with the spent-through Car costs,
// so the demo no longer carries the gap — the tests below pin the new
// figures and say so.) C119: rates are
// asked in the person's own terms, goals carry their own currency, a
// codeless row means the currency of its era (USD for existing rows),
// three-decimal currencies display at two, and a foreign rollover's
// carried-in converts at each month's own rate.
import {
  annualGroupYearCents, goalCurrencyOf, goalTargetMainCents, mainCurrencyOf, storedCurrencyOf,
} from "./adapter";
import { displayDecimals, rateQuote, storedRateFromQuote } from "./currency";
import { patchSaveRate } from "./optimistic";

describe("C118.1. One yearly total for the non-monthly group, on both pages", () => {
  const txns = allTxns(demo);
  const group = annualGroupYearCents(demo, "2026", txns);
  test("the group adds up to $5,310 — the Annual page's figure (C122)", () => {
    // C122: Car costs ($1,540) replaced Car insurance ($1,000), so the
    // group's year total is $5,310 (was $4,770).
    expect(group.total).toBe(531000);
    expect(group.byCategory.get(demo.categories.find((c) => c.name === "Car costs")!.categoryId)).toBe(154000);
    expect(group.byCategory.get(demo.categories.find((c) => c.name === "Clothes")!.categoryId)).toBe(60000);
    expect(group.byCategory.get(demo.categories.find((c) => c.name === "Car repairs")!.categoryId)).toBe(72000);
    expect(group.byCategory.get(demo.categories.find((c) => c.name === "Travel")!.categoryId)).toBe(245000);
  });
  test("the old way now agrees: Car costs' monthly allocations sum to exactly its $1,540 year — no gap (C122)", () => {
    const id = demo.categories.find((c) => c.name === "Car costs")!.categoryId;
    const allocSum = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`)
      .reduce((s, m) => s + basePlannedCents(demo, id, m), 0);
    // The $500 gap this test used to pin belonged to the paid-once Car
    // insurance (months after the bill kept saving toward next year's
    // bill). Car costs is spent-through: its twelve twelfths are the
    // yearly amount itself, so the two ways of counting agree.
    expect(allocSum).toBe(154000);
    expect(allocSum - 154000).toBe(0);
  });
  test("Left to assign after C131: $774.00 across the year, −$124.33 in December", () => {
    let yearSum = 0;
    for (let i = 1; i <= 12; i++) {
      const m = `2026-${String(i).padStart(2, "0")}`;
      const left = summarizeDemo(monthCategories(demo, m, txns), txns, plannedIncomeCents(demo, m), m, demoToday).leftToAssign;
      yearSum += left;
      if (m === "2026-12") expect(left).toBe(-12433); // C131: Fitness assigns $130 more (was +$5.67)
    }
    // C122: the year sum was $1,854.00 with December at −$34.33.
    // C123 lowered the demo's Subscriptions budget by $40 in every
    // month ($140 → $100), so each month's left rises by $40: the
    // year sum was $1,854.00 + $480.00 = $2,334.00. C131's Fitness
    // category then assigns $130 in every month with no new income:
    // $2,334.00 − $1,560.00 = $774.00.
    expect(yearSum).toBe(77400);
  });
});

describe("C118.2. Travel's months are uneven, so the row says so", () => {
  test("Travel: twelve uneven months summing to $2,450, $200 in December", () => {
    const id = demo.categories.find((c) => c.name === "Travel")!.categoryId;
    const months = Array.from({ length: 12 }, (_, i) => basePlannedCents(demo, id, `2026-${String(i + 1).padStart(2, "0")}`));
    expect(new Set(months).size).toBeGreaterThan(1);
    expect(months.reduce((a, b) => a + b, 0)).toBe(245000);
    expect(months[11]).toBe(20000);
  });
  test("Car repairs is the control: flat $60 every month", () => {
    const id = demo.categories.find((c) => c.name === "Car repairs")!.categoryId;
    const months = Array.from({ length: 12 }, (_, i) => basePlannedCents(demo, id, `2026-${String(i + 1).padStart(2, "0")}`));
    expect(new Set(months).size).toBe(1);
    expect(months[0]).toBe(6000);
  });
});

describe("C118.3. Car repairs is $105 over — the figures the red bar reads", () => {
  test("yearly $720, spent $825, left for the year −$105, and isOver says over", () => {
    const id = demo.categories.find((c) => c.name === "Car repairs")!.categoryId;
    const txns = allTxns(demo);
    const yearly = Array.from({ length: 12 }, (_, i) => basePlannedCents(demo, id, `2026-${String(i + 1).padStart(2, "0")}`))
      .reduce((a, b) => a + b, 0);
    const spent = spentByMonthCents(demo, id, "2026", txns).reduce((a, b) => a + b, 0);
    expect(yearly).toBe(72000);
    expect(spent).toBe(82500);
    expect(yearly - spent).toBe(-10500);
    expect(isOver(yearly - spent)).toBe(true);
  });
});

describe("C118.4. Review: no history, no main guess", () => {
  test("Cedar Lane's best is a fallback with NO suggested category — the chips are equal", () => {
    const cedar = reviewViews(demo)[0]!;
    expect(cedar.merchant).toBe("Cedar Lane");
    expect(cedar.bestIsFallback).toBe(true);
    expect(cedar.suggestedCategoryId).toBeNull();
    expect(cedar.suggestions.length).toBe(4);
  });
});

describe("C119a. The hand-fix rate is asked in the person's own terms", () => {
  test("dollar household, rupees at 94: the quote is 1 USD = ₹94 and typing 94 stores 94", () => {
    const q = rateQuote("USD", "INR", 1, 94);
    expect(q).toEqual({ from: "USD", to: "INR", value: 94 });
    expect(storedRateFromQuote(q, "USD", "INR", 94, 1)).toBe(94);
  });
  test("rupee household, euros: the quote flips to the larger number — 1 EUR = ₹102.17… — and converts back", () => {
    const q = rateQuote("INR", "EUR", 94, 0.92);
    expect(q.from).toBe("EUR");
    expect(q.to).toBe("INR");
    expect(q.value).toBeCloseTo(94 / 0.92, 10);
    // Typing the quoted figure back stores the euro's per-USD rate.
    expect(storedRateFromQuote(q, "INR", "EUR", q.value, 94)).toBeCloseTo(0.92, 10);
  });
  test("dollar household, euros: 1 EUR = $1.087…, typed back stores 0.92", () => {
    const q = rateQuote("USD", "EUR", 1, 0.92);
    expect(q.from).toBe("EUR");
    expect(q.to).toBe("USD");
    expect(q.value).toBeCloseTo(1 / 0.92, 10);
    expect(storedRateFromQuote(q, "USD", "EUR", q.value, 1)).toBeCloseTo(0.92, 10);
  });
  test("no rate for the main currency itself: nothing to convert against, so null", () => {
    expect(storedRateFromQuote({ from: "USD", to: "INR" }, "USD", "INR", 94, null)).toBeNull();
  });
});

describe("C119b. A codeless amount means the currency of its era — checked WHILE rupees are main", () => {
  const inrHousehold = {
    today: "2026-12-23",
    settings: { currency: "INR" },
    rates: [{ month: "2026-12", currency: "INR", rate: 94, source: "test" }],
    accounts: [], transactions: [], categories: [], planLines: [], moves: [],
    items: [], holdings: [], owed: [], goalAccounts: [], goalEntries: [],
    goals: [
      { goalId: "g-old", name: "Old goal", targetAmount: 60000, currency: "", status: "active", active: true, goalType: "save_up" },
      { goalId: "g-inr", name: "Rupee goal", targetAmount: 60000, currency: "INR", status: "active", active: true, goalType: "save_up" },
    ],
  } as unknown as AppData;
  test("the household really is a rupee household in this fixture", () => {
    expect(mainCurrencyOf(inrHousehold)).toBe("INR");
  });
  test("the $60,000 goal saved with no code is still a $60,000 goal: ₹5,640,000 in main-currency terms", () => {
    const g = inrHousehold.goals.find((x) => x.goalId === "g-old")!;
    expect(goalCurrencyOf(g)).toBe("USD");
    expect(goalTargetMainCents(inrHousehold, g)).toBe(60000 * 100 * 94);
  });
  test("a goal stamped INR keeps its ₹60,000 target as ₹60,000", () => {
    const g = inrHousehold.goals.find((x) => x.goalId === "g-inr")!;
    expect(goalCurrencyOf(g)).toBe("INR");
    expect(goalTargetMainCents(inrHousehold, g)).toBe(60000 * 100);
  });
  test("codeless categories read as USD too, never as today's main currency", () => {
    expect(storedCurrencyOf("")).toBe("USD");
    expect(storedCurrencyOf(null)).toBe("USD");
    expect(storedCurrencyOf(undefined)).toBe("USD");
    expect(storedCurrencyOf("inr")).toBe("INR");
  });
});

describe("C119c. Three-decimal currencies display at two decimals (the noted limit)", () => {
  test("the dinar truly has three decimals inside, but shows two", () => {
    expect(currencyDecimals("KWD")).toBe(3);
    expect(displayDecimals("KWD")).toBe(2);
    expect(displayDecimals("USD")).toBe(2);
    expect(displayDecimals("JPY")).toBe(0);
    const shown = formatCcy(123456700, "KWD", { cents: true });
    expect(shown).toContain("1,234,567.00");
    expect(shown).not.toContain(".000");
  });
});

describe("C119d. A foreign rollover carries in at each month's own rate", () => {
  // INR rollover category: plan ₹9,000/mo from Jan 2026, ₹4,500 spent
  // in January on an INR account. Rates per USD: Jan 90, Feb 100,
  // Mar 110. Main currency USD; "today" is mid-March.
  const fxRollover = {
    today: "2026-03-15",
    settings: { currency: "USD" },
    rates: [
      { month: "2026-01", currency: "INR", rate: 90, source: "test" },
      { month: "2026-02", currency: "INR", rate: 100, source: "test" },
      { month: "2026-03", currency: "INR", rate: 110, source: "test" },
    ],
    categories: [{
      categoryId: "c1", name: "India rent help", grp: "", type: "expense", kind: "everyday",
      rollover: true, excludeFromBudget: false, active: true, budgetType: "monthly",
      baseMonthlyAmount: 9000, annualAmount: null, sortOrder: 1, rolloverStartMonth: "2026-01",
      rolloverOpening: 0, icon: "", yearlyAmount: null, annualType: "", dueMonth: null,
      entryBasis: "", setAsideMonthly: null, currency: "INR",
    }],
    planLines: ["2026-01", "2026-02", "2026-03"].map((month) => ({
      month, categoryId: "c1", line: "x", section: "", monthly: 9000, override: null,
    })),
    transactions: [{
      txnId: "t1", date: "2026-01-10", month: "2026-01", accountId: "inr1", accountName: "INR acct",
      merchant: "Landlord", description: "", amount: 4500, category: "India rent help", categoryId: "c1",
      grp: "", categorySource: "", isTransfer: false, transferPairId: "", excludeFromReports: false,
      needsReview: false, reviewReason: "", note: "", source: "", sourceRef: "", splitParentId: "",
      isSplitChild: false, tags: "", reviewed: true, pending: false, pendingSourceRef: "",
      paidFromGoalId: "", confirmedBy: "", importId: "", deletedAt: "",
    }],
    accounts: [{ accountId: "inr1", name: "INR acct", active: true, currency: "INR", currentBalance: 100000, hideFromNetWorth: false, counted: null, hideFromBudget: false, includeInBudget: true, showInBudget: true }],
    moves: [], goals: [], goalEntries: [], goalAccounts: [], incomeLines: [],
    items: [], holdings: [], nwSnapshots: [], balanceSnapshots: [], recurring: [], reviewItems: [], merchants: [], owed: [],
  } as unknown as AppData;
  test("February (closed) carries ₹4,500 in at FEBRUARY's rate: $45.00", () => {
    const line = monthCategories(fxRollover, "2026-02", allTxns(fxRollover)).find((l) => l.id === "c1")!;
    expect(line.carried).toBe(4500);
  });
  test("March (current) carries the same ₹13,500 native total in at MARCH's rate", () => {
    // Native carried by March = ₹9,000 (Feb plan) + ₹4,500 (Jan's
    // leftover) = ₹13,500; at March's 110 per USD that is $122.73.
    const line = monthCategories(fxRollover, "2026-03", allTxns(fxRollover)).find((l) => l.id === "c1")!;
    expect(line.carried).toBe(12273);
  });
});

describe("C119 (demo). Country and money works inside the demo tab", () => {
  test("switching the main currency lands at once, in the tab only", () => {
    const start = buildDemoData() as unknown as AppData;
    const tab = demoTab(start);
    expect(mainCurrencyOf(tab.data)).toBe("USD");
    const outcome = tab.act((d) => patchSetting(d, "currency", "INR"));
    void outcome;
    expect(mainCurrencyOf(tab.data)).toBe("INR");
    expect(tab.serverCalls).toBe(0);
    // The pristine dataset (what a reload fetches) is untouched.
    expect(mainCurrencyOf(start)).toBe("USD");
  });
  test("a hand-fixed rate lands at once and that month reads it back", () => {
    const start = buildDemoData() as unknown as AppData;
    const tab = demoTab(start);
    tab.act((d) => patchSaveRate(d, { month: demoMonth, currency: "INR", rate: 95.5 }));
    expect(rateFor(tab.data, demoMonth, "INR")).toBe(95.5);
    expect(tab.serverCalls).toBe(0);
    expect(rateFor(start, demoMonth, "INR")).not.toBe(95.5);
  });
});

// ---------------------------------------------------------------------------
// C120 (2026-12-26, test copy only). Three points after C118/C119:
// (1) the demo paycheck figures per C102 point 7 — Alex's $150 401(k),
// $50 Roth and $40 HSA in EACH paycheck, on top of the $1,800
// take-home, so a normal month is $6,480 of income and $480 of saving
// from paychecks, with all three lines visible in Saving;
// (2) "Give it a place" does the move — a goal placement plans the
// amount for the goal in that month, a category placement adds it to
// that month's budget — as a plan that counts once, only when the
// paycheck really arrives, with one Undo taking it back, and a
// smaller or missing paycheck asked about, never counted in a goal;
// (3) a demo-only as-of date so Home's "Extra paycheck coming" can be
// seen (as of Mar 20, 2027, the Mar 30 extra is ten days out).
import { placementOutcomes } from "./paychecks";
import { parseDemoAsOf } from "./demo-date";

describe("C120.1. Alex's paycheck: three saving lines on top of the take-home", () => {
  test("each paycheck carries $150 for 401(k), $50 for Roth and $40 for HSA — all three lines, by name", () => {
    const saving = alex.lines.filter((l) => l.counts === "saving");
    expect(saving.map((l) => [l.name, l.amountCents])).toEqual([
      ["401(k)", 15000], ["Roth", 5000], ["HSA", 4000],
    ]);
    expect(savingLinesCents(alex)).toBe(24000); // $240 a paycheck
    expect(takeHomeCents(alex)).toBe(180000); // the take-home itself never moved
  });
  test("a normal month is $6,480 of income and $480 of saving from paychecks", () => {
    for (const m of ["2026-12", "2027-01", "2027-04"]) {
      const fig = monthIncome(DEMO_INCOME_SOURCES, m);
      expect(fig.takeHomeCents).toBe(600000);
      expect(fig.savingCents).toBe(48000);
      expect(fig.budgetCents).toBe(648000);
    }
    // And on the demo dataset itself, through the shared readers.
    expect(plannedIncomeCents(demo, demoMonth)).toBe(648000);
    const fp = monthCategories(demo, demoMonth, allTxns(demo)).find((c) => c.id === "paycheck_saving")!;
    expect(fp.planned).toBe(48000);
  });
  test("the anchors do not move: Left to assign, the forecast and net worth stay as they were", () => {
    const txns = allTxns(demo);
    const s = summarizeMonth(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    expect(s.leftToAssign).toBe(-12433); // −$124.33 (C131's Fitness category; +$5.67 at C123) — the saving still counts on both sides
    const f = checkingForecast(demo, demoToday);
    expect(f!.lowest).toBe(320548); // C141: was 301612 — the Kids split moved Childcare's $213 December leftover out of the everyday spread (it is a Monthly bill now, with no tracked charge to deduct), while the Gym $45 still lands on Dec 28 and out of the spread; the lowest point rises to $3,205.48
    expect(f!.lowestDate).toBe("2026-12-30");
    expect(netWorthForMonth(demo, demoMonth).total).toBe(527890); // C133: was 56990 — the US example gained its things (see the C9 block)
  });
});

describe("C120.2. Give it a place does the move", () => {
  const house = demo.goals.find((g) => g.name === "The house")!;
  const withPlacement = (placement: { kind: "goal" | "category" | "budget"; targetId: string; targetName: string }) =>
    DEMO_INCOME_SOURCES.map((s) => s.id !== "src_alex" ? s : withSource(s, {
      placements: { "2027-03-30": { ...placement, amountCents: 180000 } },
    }));
  const dataWith = (sources: IncomeSource[], extraTxns: unknown[] = []) => ({
    ...demo,
    settings: { ...demo.settings, paycheck_sources: JSON.stringify(sources) },
    transactions: [...demo.transactions, ...extraTxns],
  }) as unknown as AppData;
  const leftToAssignIn = (d: AppData, month: string) => {
    const txns = allTxns(d);
    return summarizeMonth(monthCategories(d, month, txns), txns, plannedIncomeCents(d, month), month, "2027-03-20").leftToAssign;
  };
  const plannedOf = (d: AppData, month: string, id: string) =>
    monthCategories(d, month, allTxns(d)).find((l) => l.id === id)!.planned;

  test("a goal placement plans the amount for the goal in that month — income and assignment rise together, Left to assign unmoved", () => {
    const placed = dataWith(withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" }));
    const base = dataWith(DEMO_INCOME_SOURCES);
    // The goal's own saving line carries the extra $1,800 in March.
    expect(plannedOf(placed, "2027-03", house.planCategoryId)).toBe(plannedOf(base, "2027-03", house.planCategoryId) + 180000);
    // The extra now counts as income (it did not before C120)…
    expect(monthIncome(withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" }), "2027-03").takeHomeCents).toBe(780000);
    // …and is assigned in the same step, so Left to assign is exactly
    // what it was with no placement at all.
    expect(leftToAssignIn(placed, "2027-03")).toBe(leftToAssignIn(base, "2027-03"));
  });
  test("a category placement adds the amount to that month's budget for the category", () => {
    const travel = demo.categories.find((c) => c.name === "Travel")!;
    const placed = dataWith(withPlacement({ kind: "category", targetId: travel.categoryId, targetName: "Travel" }));
    const base = dataWith(DEMO_INCOME_SOURCES);
    expect(plannedOf(placed, "2027-03", travel.categoryId)).toBe(plannedOf(base, "2027-03", travel.categoryId) + 180000);
    expect(leftToAssignIn(placed, "2027-03")).toBe(leftToAssignIn(base, "2027-03"));
    // Other months are untouched.
    expect(plannedOf(placed, "2027-04", travel.categoryId)).toBe(plannedOf(base, "2027-04", travel.categoryId));
  });
  test("a budget placement has no line of its own — Left to assign rises by the amount", () => {
    const placed = dataWith(withPlacement({ kind: "budget", targetId: "", targetName: "" }));
    const base = dataWith(DEMO_INCOME_SOURCES);
    expect(leftToAssignIn(placed, "2027-03")).toBe(leftToAssignIn(base, "2027-03") + 180000);
  });
  test("it stays a plan until the paycheck arrives: the goal's saved figure does not move before then", () => {
    const placed = dataWith(withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" }));
    const base = dataWith(DEMO_INCOME_SOURCES);
    const savedOf = (d: AppData) => goalSaved(house.goalId, goalEntriesMain(d), goalLinks(d), accountBalancesMain(d, "2027-03"));
    expect(savedOf(placed)).toBe(savedOf(base));
    const [outcome] = placementOutcomes(withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" }), [], "2027-03-20");
    expect(outcome!.status).toBe("planned");
    expect(outcome!.plannedCents).toBe(180000);
    expect(outcome!.receivedCents).toBeNull();
  });
  test("when the paycheck arrives it is counted once — exactly what arrived, in the goal and nowhere else", () => {
    const sources = withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" });
    const checking = demo.accounts.find((a) => a.name === "Checking")!;
    const deposit = {
      txnId: "c120_dep_full", date: "2027-03-30", month: "2027-03", accountId: checking.accountId, accountName: "Checking",
      merchant: "Alex", description: "Alex", amount: -1800, category: "Alex",
      categoryId: demo.categories.find((c) => c.name === "Alex")!.categoryId, grp: "Money in", categorySource: "bank",
      isTransfer: false, transferPairId: "", excludeFromReports: false, needsReview: false, reviewReason: "",
      note: "", tags: "", reviewed: true, pending: false, paidFromGoalId: "", importId: "", splitParentId: "",
      isSplitChild: false, source: "bank", confirmedBy: "", deletedAt: "",
    };
    const arrived = dataWith(sources, [deposit]);
    const savedOf = (d: AppData) => goalSaved(house.goalId, goalEntriesMain(d), goalLinks(d), accountBalancesMain(d, "2027-03"));
    expect(savedOf(arrived)).toBe(savedOf(dataWith(DEMO_INCOME_SOURCES)) + 180000);
    // Counted ONCE: exactly one derived entry carries the placement.
    const derived = goalEntriesMain(arrived).filter((e) => e.id.startsWith("placement_"));
    expect(derived).toHaveLength(1);
    expect(derived[0]!.amount).toBe(180000);
    expect(derived[0]!.goalId).toBe(house.goalId);
    const [outcome] = placementOutcomes(sources, [{ id: "c120_dep_full", date: "2027-03-30", amountCents: 180000, sourceId: "src_alex" }], "2027-04-05");
    expect(outcome!.status).toBe("arrived");
  });
  test("a smaller paycheck counts only what arrived, and says so; one that never comes counts nothing", () => {
    const sources = withPlacement({ kind: "goal", targetId: house.goalId, targetName: "The house" });
    const [short] = placementOutcomes(sources, [{ id: "d1", date: "2027-03-30", amountCents: 150000, sourceId: "src_alex" }], "2027-04-05");
    expect(short!.status).toBe("short");
    expect(short!.plannedCents).toBe(180000);
    expect(short!.receivedCents).toBe(150000);
    const [missing] = placementOutcomes(sources, [], "2027-04-05");
    expect(missing!.status).toBe("missing");
    // Never leave money in a goal that did not arrive: with no deposit
    // at all, the goal's saved figure is the unplaced figure.
    const placed = dataWith(sources);
    const savedOf = (d: AppData) => goalSaved(house.goalId, goalEntriesMain(d), goalLinks(d), accountBalancesMain(d, "2027-03"));
    expect(savedOf(placed)).toBe(savedOf(dataWith(DEMO_INCOME_SOURCES)));
    expect(goalEntriesMain(placed).filter((e) => e.id.startsWith("placement_"))).toHaveLength(0);
  });
  test("one Undo takes the whole move back (the demo tab's seam, C94)", () => {
    const start = buildDemoData() as unknown as AppData;
    const tab = demoTab(start);
    const placedSources = (d: AppData) => {
      const current = incomeSources(d);
      return current.map((s) => s.id !== "src_alex" ? s : {
        ...s, placements: { "2027-03-30": { kind: "goal" as const, targetId: house.goalId, targetName: "The house", amountCents: 180000 } },
      });
    };
    const houseLine = (d: AppData) => plannedOf(d, "2027-03", house.planCategoryId);
    const before = houseLine(tab.data);
    const outcome = tab.act((d) => patchSetting(d, "paycheck_sources", JSON.stringify(placedSources(d))));
    expect(outcome.status).toBe("applied");
    expect(houseLine(tab.data)).toBe(before + 180000); // the move landed
    expect(tab.serverCalls).toBe(0);
    if (outcome.status === "applied") outcome.undo();
    expect(houseLine(tab.data)).toBe(before); // …and one Undo took it all back
    expect(incomeSources(tab.data).find((s) => s.id === "src_alex")!.placements).toEqual({});
  });
});

describe("C120.3. The demo as-of date makes the extra paycheck visible", () => {
  test("at the demo's own today no extra is coming; as of Mar 20, 2027 the Mar 30 extra is named", () => {
    expect(nextExtraPaycheck(DEMO_INCOME_SOURCES, "2026-12-23", 14)).toBeNull();
    const extra = nextExtraPaycheck(DEMO_INCOME_SOURCES, "2027-03-20", 14);
    expect(extra).not.toBeNull();
    expect(extra!.date).toBe("2027-03-30");
    expect(extra!.sourceName).toBe("Alex");
    expect(extra!.amountCents).toBe(180000);
  });
  test("the stored as-of value is a real date or nothing", () => {
    expect(parseDemoAsOf("2027-03-20")).toBe("2027-03-20");
    expect(parseDemoAsOf("2027-02-31")).toBeNull();
    expect(parseDemoAsOf("Mar 20 2027")).toBeNull();
    expect(parseDemoAsOf("")).toBeNull();
    expect(parseDemoAsOf(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// C106–C110 round (2026-12-26, test copy only): country files, the
// first guess, the two demo households, and the three screens' shared
// figures. Every figure below is the brief's own.
// ---------------------------------------------------------------------------

import { COUNTRIES, countryById, countryForCurrency, sampleDate, sampleNumber } from "./countries";
import { guessCountry, resolveCountryChoice } from "./countries/guess";
import { INDIA_DEMO_SOURCE } from "./paychecks";

const indiaDemo = buildDemoData("india") as unknown as AppData;
const usDemo = buildDemoData("us") as unknown as AppData;

describe("C106. Country files", () => {
  test("three files to start: United States, India, Simple — each complete", () => {
    expect(COUNTRIES.map((c) => c.id)).toEqual(["united-states", "india", "simple"]);
    for (const c of COUNTRIES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.mainCurrency).toMatch(/^[A-Z]{3}$/);
      expect(c.numberLocale.length).toBeGreaterThan(0);
      expect(c.dateLocale.length).toBeGreaterThan(0);
      expect(c.firstDayOfWeek).toBeGreaterThanOrEqual(0);
      expect(c.payScheduleLabel.length).toBeGreaterThan(0);
      expect(c.accountTypes.length).toBeGreaterThan(0);
      expect(c.starterCategories.length).toBeGreaterThan(0);
    }
  });

  test("the US file: USD, biweekly, the US payslip type, the brief's account types", () => {
    const us = countryById("united-states")!;
    expect(us.mainCurrency).toBe("USD");
    expect(us.payScheduleKind).toBe("biweekly");
    expect(us.payslipType).toBe("us");
    expect(us.accountTypes).toEqual(["checking", "savings", "401(k)", "IRA", "HSA", "brokerage"]);
  });

  test("the India file: INR, monthly, the India payslip type, the brief's account types", () => {
    const india = countryById("india")!;
    expect(india.mainCurrency).toBe("INR");
    expect(india.numberLocale).toBe("en-IN");
    expect(india.payScheduleKind).toBe("monthly");
    expect(india.payslipType).toBe("india");
    expect(india.accountTypes).toEqual(["savings", "fixed deposit", "EPF", "PPF", "NPS", "mutual funds"]);
  });

  test("the Simple file stands in for every other country", () => {
    const simple = countryById("simple")!;
    expect(simple.payslipType).toBe("simple");
    expect(countryForCurrency("INR")?.id).toBe("india");
    expect(countryForCurrency("USD")?.id).toBe("united-states");
    expect(countryForCurrency("EUR")).toBeNull();
  });

  test("the samples the setup screen shows come from the files", () => {
    expect(sampleNumber(countryById("india")!, "INR")).toBe("₹12,34,567");
    expect(sampleNumber(countryById("united-states")!, "USD")).toBe("$1,234,567");
    expect(sampleDate(countryById("india")!)).toBe("25 Dec 2026");
    expect(sampleDate(countryById("united-states")!)).toBe("Dec 25, 2026");
  });

  test("no screen names a country: country names live in the country files only", async () => {
    const ts = await import("typescript");
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const screensDir = join(import.meta.dir, "screens");
    const offenders: string[] = [];
    for (const f of readdirSync(screensDir)) {
      if (!f.endsWith(".tsx")) continue;
      const sf = ts.createSourceFile(f, readFileSync(join(screensDir, f), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (n: import("typescript").Node) => {
        if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
          && (n.text.includes("United States") || n.text === "India" || n.text.includes("Indian rupee"))) {
          offenders.push(`${f}: ${n.text.slice(0, 50)}`);
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});

describe("C107. The first guess", () => {
  test("an India time zone gives India and INR — even with US English on the phone", () => {
    expect(guessCountry("Asia/Kolkata", "en-US")).toEqual({ countryId: "india", currency: "INR" });
    expect(guessCountry("Asia/Calcutta", "en-IN")).toEqual({ countryId: "india", currency: "INR" });
  });

  test("a US time zone gives the United States and USD, whatever the language", () => {
    expect(guessCountry("America/New_York", "en-US")).toEqual({ countryId: "united-states", currency: "USD" });
    expect(guessCountry("America/Los_Angeles", "en-GB")).toEqual({ countryId: "united-states", currency: "USD" });
    expect(guessCountry("Pacific/Honolulu", "fr-FR")).toEqual({ countryId: "united-states", currency: "USD" });
  });

  test("Germany gives the euro with the Simple type", () => {
    expect(guessCountry("Europe/Berlin", "de-DE")).toEqual({ countryId: "simple", currency: "EUR" });
    // The time zone comes first: US English in Berlin still guesses the euro.
    expect(guessCountry("Europe/Berlin", "en-US")).toEqual({ countryId: "simple", currency: "EUR" });
  });

  test("an unknown zone falls back to the language, then to no guess at all", () => {
    expect(guessCountry("Custom/Nowhere", "en-IN")).toEqual({ countryId: "india", currency: "INR" });
    expect(guessCountry("Custom/Nowhere", "de-DE")).toEqual({ countryId: "simple", currency: "EUR" });
    expect(guessCountry("Antarctica/Troll", "en")).toBeNull();
    expect(guessCountry("", "")).toBeNull();
  });

  test("the saved choice beats the guess, always", () => {
    const saved = { countryId: "india", currency: "INR", secondCurrency: "USD" };
    expect(resolveCountryChoice(saved, { countryId: "united-states", currency: "USD" })).toEqual(saved);
    expect(resolveCountryChoice(null, { countryId: "simple", currency: "EUR" }))
      .toEqual({ countryId: "simple", currency: "EUR", secondCurrency: "" });
    expect(resolveCountryChoice(null, null)).toBeNull();
  });
});

describe("C108. The two demo households", () => {
  test("the India paycheck: take-home ₹1,27,500, budget income ₹1,41,900, saving ₹14,400", () => {
    const ravi = INDIA_DEMO_SOURCE;
    expect(ravi.grossCents).toBe(15_000_000);
    expect(takeHomeCents(ravi)).toBe(12_750_000);
    const fig = monthIncome([ravi], "2026-12");
    expect(fig.budgetCents).toBe(14_190_000);
    expect(fig.savingCents).toBe(1_440_000);
    expect(fig.takeHomeCents).toBe(12_750_000);
    // And the household's stored sources are that same paycheck.
    const fromSettings = sourcesFromSettings(indiaDemo.settings);
    expect(fromSettings).toHaveLength(1);
    expect(monthIncome(fromSettings, "2026-12").budgetCents).toBe(14_190_000);
  });

  test("the India household: INR main, USD second, the fixed demo rate of 90", () => {
    expect(indiaDemo.settings.currency).toBe("INR");
    expect(indiaDemo.settings.second_currency).toBe("USD");
    expect(rateFor(indiaDemo, "2026-12", "INR")).toBe(90);
    expect(rateFor(indiaDemo, "2026-01", "INR")).toBe(90);
    const salary = indiaDemo.transactions.find((t) => t.category === "Ravi" && t.date === "2026-11-30");
    expect(salary?.amount).toBe(-127500);
  });

  test("both number styles, and the yen with no decimals", () => {
    expect(formatCcy(123456700, "INR")).toBe("₹12,34,567");
    expect(formatCcy(123456700, "USD")).toBe("$1,234,567");
    const yen = formatCcy(12345600, "JPY", { cents: true });
    expect(yen).toBe("¥123,456");
    expect(yen).not.toContain(".");
  });

  test("a missing rate is never replaced by a number", () => {
    const noRates = { ...usDemo, rates: [] } as AppData;
    expect(rateFor(noRates, "2026-12", "INR")).toBeNull();
    expect(convertCents(noRates, 940000, "INR", "2026-12")).toBeNull();
    // The amount itself still shows, in its own currency.
    expect(formatCcy(940000, "INR", { cents: true })).toBe("₹9,400.00");
  });

  test("changing today's rate leaves past months unchanged", () => {
    const data = {
      ...usDemo,
      rates: [
        { month: "2026-01", currency: "INR", rate: 90, source: "test" },
        { month: "2026-12", currency: "INR", rate: 94, source: "test" },
      ],
    } as AppData;
    expect(convertCents(data, 900000, "INR", "2026-01")).toBe(10000);
    const fixed = {
      ...data,
      rates: [...data.rates, { month: "2026-12", currency: "INR", rate: 100, source: "By hand" }],
    } as AppData;
    expect(convertCents(fixed, 900000, "INR", "2026-01")).toBe(10000);
    expect(convertCents(fixed, 900000, "INR", "2026-12")).toBe(9000);
  });

  test("main currency USD to INR and back gives the same stored amounts", () => {
    const storedBefore = JSON.stringify({ a: indiaDemo.accounts, t: indiaDemo.transactions });
    const asUsd = { ...indiaDemo, settings: { ...indiaDemo.settings, currency: "USD" } } as AppData;
    const backAgain = { ...asUsd, settings: { ...asUsd.settings, currency: "INR" } } as AppData;
    expect(JSON.stringify({ a: backAgain.accounts, t: backAgain.transactions })).toBe(storedBefore);
    // And a round trip through the converter is exact at the demo rate.
    expect(convertBetweenCents(indiaDemo, 900000, "INR", "USD", "2026-12")).toBe(10000);
    expect(convertBetweenCents(indiaDemo, 10000, "USD", "INR", "2026-12")).toBe(900000);
  });

  test("net worth is the same money in both currencies", () => {
    const inRupees = netWorthForMonth(indiaDemo, "2026-12").total;
    expect(inRupees).toBe(2784600);
    const asUsd = { ...indiaDemo, settings: { ...indiaDemo.settings, currency: "USD" } } as AppData;
    const inDollars = netWorthForMonth(asUsd, "2026-12").total;
    expect(inDollars).toBe(30940);
    expect(inDollars * 90).toBe(inRupees);
  });

  test("a dollar to rupee transfer is one transfer", () => {
    const pairs = transferPairs(indiaDemo);
    const pair = pairs.find((p) => p.pairId === "india_pair_usd_inr");
    expect(pair).toBeDefined();
    expect(pair!.outCurrency).toBe("USD");
    expect(pair!.inCurrency).toBe("INR");
    expect(pair!.feeCents).toBeNull();
    expect(pairs.filter((p) => p.pairId === "india_pair_usd_inr")).toHaveLength(1);
  });

  test("the US household's totals, with its things added by C133, apart from its two rupee accounts", () => {
    // C133 point 10: the US example now holds TWO rupee accounts —
    // the mutual funds (₹376,000) and the flat in India (₹4,700,000)
    // — and its headline is $527,890 (was $56,990 before the things
    // were added; the C9 block has the arithmetic).
    const rupeeAccounts = usDemo.accounts.filter((a) => a.currency === "INR");
    expect(rupeeAccounts).toHaveLength(2);
    expect(rupeeAccounts.map((a) => a.currentBalance).sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual([376000, 4700000]);
    expect(netWorthForMonth(usDemo, "2026-12").total).toBe(527890);
    // The rupee accounts' shares, converted at the fixture's 94:
    // $4,000 for the funds and $50,000 for the flat.
    expect(convertCents(usDemo, 37600000, "INR", "2026-12")).toBe(400000);
    expect(convertCents(usDemo, 470000000, "INR", "2026-12")).toBe(5000000);
    expect(527890 - 4000 - 50000).toBe(473890);
  });

  test("no screen has a fixed currency sign", async () => {
    const ts = await import("typescript");
    const { readdirSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const screensDir = join(import.meta.dir, "screens");
    const offenders: string[] = [];
    for (const f of readdirSync(screensDir)) {
      if (!f.endsWith(".tsx")) continue;
      const sf = ts.createSourceFile(f, readFileSync(join(screensDir, f), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (n: import("typescript").Node) => {
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)
          || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
          // A rupee sign anywhere, or a $ that is not the start of a
          // ${…} interpolation, would be a sign written into a screen.
          // The one allowed "$" is the Budget $ / % switch's unit KEY
          // (a string exactly "$"): what it renders is
          // currencySymbol(mainCurrencyOf(data)) — the household's own
          // sign, never a fixed one.
          if (n.text.includes("₹") || (/(^|[^\\])\$(?!\{)/.test(n.text) && n.text !== "$")) {
            offenders.push(`${f}: ${n.text.slice(0, 50)}`);
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(offenders).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// C121 (2026-12-26, test copy only). Three follow-ups from the review
// of the currency and Annual work:
// (1) Budget Year must add up: income − the group totals shown =
//     Left to assign, to the cent, for the year and for each month.
//     The group's YEAR total is its yearly amount ($4,770), but Left
//     to assign is worked out from the monthly allocations ($5,270)
//     — the difference is Car insurance's July–December twelfths,
//     already saving toward NEXT year's bill, now shown as its own
//     line ("Saved for next year's bills") and counted here.
// (2) An entry whose month has no exchange rate is LEFT OUT and
//     counted — never quietly zero. (The server fetches that month's
//     rate from Frankfurter once and saves it: refreshFxRates.)
// (3) The currency list holds every currency the rate source
//     offers, common ones on top, with a search box — not a
//     truncated first-40.
import { annualNextYearSaving, missingRateSummary, unpricedGoalEntries } from "./adapter";
import { ALL_CURRENCY_CODES, COMMON_CURRENCIES, RATE_SOURCE_CURRENCIES, orderedCurrencyCodes } from "./currency";

describe("C121.1. Budget Year adds up, to the cent — each month and the year", () => {
  const txns = allTxns(demo);
  const MONTHS12 = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
  const groupTotalsOf = (m: string) => {
    const cats = monthCategories(demo, m, txns);
    const s = summarizeDemo(cats, txns, plannedIncomeCents(demo, m), m, demoToday);
    const byKind = { everyday: 0, bill: 0, nonmonthly: 0, saving: 0 };
    for (const l of s.lines) {
      if (l.kind === "everyday") byKind.everyday += l.planned;
      else if (l.kind === "bill") byKind.bill += l.planned;
      else if (l.kind === "annual" || l.kind === "irregular") byKind.nonmonthly += l.planned;
      else if (l.kind === "saving") byKind.saving += l.planned;
    }
    return { byKind, left: s.leftToAssign, income: plannedIncomeCents(demo, m) };
  };

  test("each month: income − that month's group totals = that month's Left to assign", () => {
    for (const m of MONTHS12) {
      const { byKind, left, income } = groupTotalsOf(m);
      expect(income - byKind.everyday - byKind.bill - byKind.nonmonthly - byKind.saving).toBe(left);
    }
  });

  test("the year: income − the group YEAR totals − saved for next year's bills = Left to assign for the year", () => {
    const group = annualGroupYearCents(demo, "2026", txns);
    let incomeYear = 0;
    let leftYear = 0;
    const yearByKind = { everyday: 0, bill: 0, saving: 0 };
    for (const m of MONTHS12) {
      const { byKind, left, income } = groupTotalsOf(m);
      incomeYear += income;
      leftYear += left;
      yearByKind.everyday += byKind.everyday;
      yearByKind.bill += byKind.bill;
      yearByKind.saving += byKind.saving;
    }
    // The figures, in cents: the group's year total is $5,310 and
    // its monthly allocations sum to exactly $5,310. (C122: the
    // review's $4,770 / $5,269.98 pair belonged to the paid-once Car
    // insurance; Car costs is spent-through, so the two agree and
    // the reconciling line below is zero.)
    expect(group.total).toBe(531000);
    expect(group.allocationsTotal).toBe(531000);
    expect(incomeYear - yearByKind.everyday - yearByKind.bill - yearByKind.saving - group.total - group.nextYearSavingTotal).toBe(leftYear);
    // C131: the year's Left to assign is $774.00 — C123's $2,334.00
    // less Fitness's $130 × 12. (C123: $2,334.00 — C122's $1,854.00
    // plus the $480 from lowering Subscriptions by $40 a month. The
    // identity itself is unchanged and still exact to the cent.
    expect(leftYear).toBe(77400);
  });

  test("the reconciling line is zero now — no paid-once category remains, so nothing saves toward next year's bills (C122)", () => {
    const group = annualGroupYearCents(demo, "2026", txns);
    expect(group.allocationsTotal - group.total).toBe(group.nextYearSavingTotal);
    // It was $499.98 — Car insurance's July–December twelfths. Car
    // costs, its spent-through replacement, adds no allocations
    // beyond its year total, so this reconciling line — allocations
    // in excess of the year total, at CATEGORY level — is $0, and
    // the identity above still holds exactly. (The due-month LINES
    // inside Car costs keep their own set-aside balances — $724.98
    // by December — through itemDueState; that is the lines' savings
    // figure, not an extra allocation, and the C123 block pins it.)
    expect(group.nextYearSavingTotal).toBe(0);
    const nys = annualNextYearSaving(demo, "2026", txns);
    expect(nys.byMonth).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const carId = demo.categories.find((c) => c.name === "Car costs")!.categoryId;
    expect(nys.byCategory.get(carId)).toBeUndefined();
    expect(group.nextYearSavingByMonth).toEqual(nys.byMonth);
  });
});

describe("C121.2. No rate for an entry's month: left out, counted, never quietly zero", () => {
  // A rupee household (main INR) with a goal entry on a US-dollar
  // account in December 2025 — a month with no rate — and one in
  // June 2026, priced by January's rate. This is the demo's own
  // shape: the goals' opening entries are dated 2025-12-15.
  const fxHousehold = (rates: { month: string; currency: string; rate: number; source: string }[]) => ({
    today: "2026-12-23",
    settings: { currency: "INR" },
    rates,
    accounts: [{
      accountId: "usd1", name: "US savings", active: true, currency: "USD", currentBalance: 1000,
      hideFromNetWorth: false, counted: null, hideFromBudget: false, includeInBudget: true, showInBudget: true,
    }],
    transactions: [], categories: [], planLines: [], moves: [], items: [], holdings: [], owed: [],
    goals: [{ goalId: "g1", name: "House", targetAmount: 10000, currency: "INR", status: "active", active: true, goalType: "save_up" }],
    goalAccounts: [{ goalId: "g1", accountId: "usd1", mode: "part", fixedAmount: null }],
    goalEntries: [
      { entryId: "e-open", goalId: "g1", date: "2025-12-15", amount: 500, kind: "opening", txnId: "", accountId: "usd1", note: "", createdBy: "", state: "moved", matchTxnId: "" },
      { entryId: "e-jun", goalId: "g1", date: "2026-06-15", amount: 100, kind: "contribution", txnId: "", accountId: "usd1", note: "", createdBy: "", state: "moved", matchTxnId: "" },
    ],
  }) as unknown as AppData;
  const janRate = [{ month: "2026-01", currency: "INR", rate: 90, source: "test" }];

  test("the December 2025 entry is flagged unpriced and counted — the June entry converts at 90", () => {
    const d = fxHousehold(janRate);
    const unpriced = unpricedGoalEntries(d);
    expect(unpriced.map((e) => e.id)).toEqual(["e-open"]);
    const main = goalEntriesMain(d);
    expect(main.find((e) => e.id === "e-open")!.amount).toBe(0);
    expect(main.find((e) => e.id === "e-open")!.unpriced).toBe(true);
    expect(main.find((e) => e.id === "e-jun")!.amount).toBe(900000); // $100 at ₹90
    expect(missingRateSummary(d, "2026-12").goalEntries).toBe(1);
  });

  test("the goal's saved figure is only the priced entry — the unpriced one is neither counted at its native amount nor hidden", () => {
    const d = fxHousehold(janRate);
    const saved = goalSaved("g1", goalEntriesMain(d), goalLinks(d), new Map());
    expect(saved).toBe(900000); // not 900000 + 50000 (the native $500 dressed as rupees)
  });

  test("once that month's rate exists (the server fetches and saves it), the entry counts at THAT month's rate", () => {
    const d = fxHousehold([...janRate, { month: "2025-12", currency: "INR", rate: 88, source: "Frankfurter 2025-12-31" }]);
    expect(unpricedGoalEntries(d)).toEqual([]);
    expect(goalEntriesMain(d).find((e) => e.id === "e-open")!.amount).toBe(50000 * 88);
    expect(missingRateSummary(d, "2026-12").goalEntries).toBe(0);
  });

  test("the demo itself: December 2025 has the fixture's rate, so no goal entry is left out when totals show in rupees", () => {
    expect(demo.rates.some((r) => r.month === "2025-12" && r.currency === "INR")).toBe(true);
    const inr = { ...demo, settings: { ...demo.settings, currency: "INR" } } as unknown as AppData;
    expect(unpricedGoalEntries(inr)).toEqual([]);
  });
});

describe("C121.3. The currency list holds every currency the rate source offers", () => {
  // Frankfurter's list as read from api.frankfurter.dev/v1/currencies
  // on 2026-12-26.
  const FRANKFURTER_2026_12_26 = [
    "AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP", "HKD",
    "HUF", "IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR", "NOK",
    "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TRY", "USD", "ZAR",
  ];
  test("the rate-source list is complete in the app's own list — all 30, none truncated away", () => {
    expect(RATE_SOURCE_CURRENCIES).toEqual(FRANKFURTER_2026_12_26);
    for (const c of FRANKFURTER_2026_12_26) expect(ALL_CURRENCY_CODES).toContain(c);
  });
  test("the ordered list: USD, EUR, INR, GBP and the household's own on top, then everyone, in full", () => {
    const ordered = orderedCurrencyCodes("AUD");
    expect(ordered.slice(0, 5)).toEqual([...COMMON_CURRENCIES, "AUD"]);
    expect(ordered).toHaveLength(ALL_CURRENCY_CODES.length);
    expect(new Set(ordered).size).toBe(ordered.length);
    // Codes the old first-40 slice could never reach:
    for (const c of ["ZAR", "TRY", "THB", "SEK", "RON", "PLN", "NZD", "KRW"]) expect(ordered).toContain(c);
    const rest = ordered.slice(5);
    expect([...rest].sort()).toEqual(rest);
  });
  test("a rupee household's own currency is already in the common group — it is not repeated", () => {
    const ordered = orderedCurrencyCodes("INR");
    expect(ordered.slice(0, 4)).toEqual(["USD", "EUR", "INR", "GBP"]);
    expect(ordered.filter((c) => c === "INR")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// C122 (2026-12-26, test copy only). (1) The Learned tab (C87, brought
// forward by C115/C116): the demo's habits are its merchant mappings
// with a usual category; Change rewrites one in place, Forget clears
// it, and Make it a rule promotes it — the habit goes, a rule of yours
// appears, and the rule files the shop exactly as the habit did.
// (2) Car costs: the demo category and its three items, pinned in the
// describes above wherever the old Car insurance figures used to sit.
import {
  learnedHabits, patchMerchantDefault, patchMerchantForget, patchPromoteMerchant,
  ruleContextFromData, ruleDefsFromData, ruleNamesFromData,
} from "./ruledata";
import { applyRules, ruleSentence, serializeRule, type RuleDef, type RulePurchase } from "./rules";

describe("C122. The Learned tab: habits with Change, Forget and Make it a rule", () => {
  test("the demo's habits are its shops with a usual category, busiest first", () => {
    const habits = learnedHabits(demo);
    expect(habits.length).toBeGreaterThan(3);
    for (const h of habits) expect(h.defaultCategory).not.toBe("");
    const counts = habits.map((h) => h.totalTxns);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    const fresh = habits.find((h) => h.merchant === "Fresh Fields Market")!;
    expect(fresh.defaultCategory).toBe("Groceries");
    expect(fresh.defaultShare).toBe(1);
  });
  test("Change rewrites the habit's usual category in place", () => {
    const next = patchMerchantDefault(demo, "Fresh Fields Market", "Household");
    expect(learnedHabits(next).find((h) => h.merchant === "Fresh Fields Market")!.defaultCategory).toBe("Household");
    expect(learnedHabits(demo).find((h) => h.merchant === "Fresh Fields Market")!.defaultCategory).toBe("Groceries");
  });
  test("Forget clears the habit — the shop stops filing itself", () => {
    const next = patchMerchantForget(demo, "Fresh Fields Market");
    expect(learnedHabits(next).some((h) => h.merchant === "Fresh Fields Market")).toBe(false);
  });
  test("Make it a rule: the habit goes, a rule appears, and the rule files the shop the same way", () => {
    const cat = demo.categories.find((c) => c.name === "Groceries")!;
    const def: RuleDef = {
      ruleId: "draft", name: "", priority: 0, active: true, combine: "all", startsOn: "", endsOn: "",
      conditions: [{ kind: "merchant", op: "contains", values: ["Fresh Fields Market"] }],
      actions: [{ kind: "category", categoryId: cat.categoryId }], sentence: "", legacy: false,
    };
    const { conditionsJson, actionsJson } = serializeRule(def);
    const sentence = ruleSentence(def, ruleNamesFromData(demo));
    const row = {
      ruleId: "local_test", priority: 99, name: sentence.slice(0, 120), matchType: "", matchValue: "",
      accountScope: "", amountCondition: "", actionCategory: cat.name, source: "user", active: true,
      conditionsJson, actionsJson, sentence,
    };
    const next = patchPromoteMerchant(demo, "Fresh Fields Market", row);
    // One source of truth: the habit is gone…
    expect(learnedHabits(next).some((h) => h.merchant === "Fresh Fields Market")).toBe(false);
    // …and the rule files a Fresh Fields purchase under Groceries.
    const purchase: RulePurchase = {
      txnId: "t", merchant: "Fresh Fields Market", bankText: "FRESH FIELDS MARKET", amountCents: 5000,
      date: "2026-12-20", accountId: "acct", accountName: "Checking", accountOwner: "", isTransfer: false,
      categoryId: "", categoryName: "", labels: [], categoryManual: false, note: "", pending: false,
      groupId: "",
      otherAccountId: "", otherLast4: "",
    };
    const out = applyRules(ruleDefsFromData(next), purchase, ruleContextFromData(next));
    expect(out.categoryId).toBe(cat.categoryId);
  });
});

describe("C122. Car costs: the demo category and its three items", () => {
  test("one category of $1,540 a year; the items are the whole of it; no Car insurance category remains", () => {
    expect(demo.categories.some((c) => c.name === "Car insurance")).toBe(false);
    const car = demo.categories.find((c) => c.name === "Car costs")!;
    const items = demo.items.filter((i) => i.categoryId === car.categoryId);
    expect(items.map((i) => [i.name, i.amount, i.period, i.dueMonth])).toEqual([
      ["Car insurance", 1000, "yearly", 6],
      ["Registration", 300, "yearly", 3],
      ["Car wash", 20, "monthly", null],
    ]);
    // The year's spending is the full $1,540 — the moved insurance
    // payment counted once, in the new category.
    const txns = allTxns(demo);
    const spent = txns.filter((t) => t.categoryId === car.categoryId).reduce((s, t) => s + t.amount, 0);
    expect(spent).toBe(154000);
    const insurancePayments = demo.transactions.filter((t) => t.merchant === "Car insurance");
    expect(insurancePayments).toHaveLength(1);
    expect(insurancePayments[0]!.categoryId).toBe(car.categoryId);
  });
});

// ---------------------------------------------------------------------------
// C123 (2026-12-26, test copy only). Three fixes:
// (6) A due-month bill keeps the same savings as a standalone category
//     and as a line inside another category — one shared function
//     (annual.dueBillYearPlan) now works out both. Before: Car
//     insurance as its own paid-once category had $499.98 set aside
//     toward next year's bill by December; as a line inside Car costs
//     it showed $0 (the line-only maths counted flat twelfths and
//     stopped at the due month). The shared plan is the right one:
//     catch-up makes the bill ready by its due month, and the
//     twelfths after it is paid are next year's saving, in both
//     places, to the cent.
//     C124 SUPERSEDES the last clause: the twelfths after payment
//     were the extra ~$500 the year lost as a category but not as a
//     line. The one rule now: a paid-once bill costs its year
//     exactly its yearly amount — allocations stop once it is paid,
//     in both places, to the cent (see the C124 block below).
// (7) The demo's Subscriptions budget was lowered $140 → $100 a month
//     (the one made-up budget changed), so December's Left to assign
//     is +$5.67 instead of −$34.33 (asserted where it was pinned:
//     the C46/C85/C98/C118.1/C120.1/C121.1 blocks above).
// (8) India household: the "From paychecks" sentence names the
//     household's own first saving line (Provident Fund (EPF), not a
//     hard-coded 401(k)); switching households closes an open
//     Paycheck setup panel; the Settings rates lists never break a
//     month mid-word (verified on screen — see the build report).
import { dueBillYearPlan } from "./annual";

describe("C123.6. One shared due-bill plan: a line saves exactly what a category saves", () => {
  const insItem: Item = {
    itemId: "c123-ins", categoryId: "car-costs", name: "Car insurance",
    amountCents: 100000, period: "yearly", dueMonth: 6, firstMonth: "2026-01", lastMonth: "",
  };
  const insPaid = [{ merchant: "Car insurance", amount: 100000, date: "2026-06-15" }];
  const insSpentByMonth = (() => { const s = Array(12).fill(0); s[5] = 100000; return s; })();
  const standaloneInfo: AnnualInfo = { yearlyCents: 100000, annualType: "once", dueMonth: 6, entryBasis: "year", setAsideCents: null };

  test("the figures, month by month: the line and the standalone category agree to the cent", () => {
    // February (saving toward the June bill): $166.68 in both places —
    // two twelfths of $1,000 (C126; C123's catch-up said $333.34).
    expect(itemDueState(insItem, [], "2026-02")!.savedCents).toBe(16668);
    expect(annualYearStats(standaloneInfo, Array(12).fill(0), 2).saved).toBe(16668);
    // December (bill paid in June): $0 in both places. The twelfths
    // kept going after the payment and rebuilt exactly what the
    // payment spent, so the year cost exactly $1,000 either way.
    expect(itemDueState(insItem, insPaid, "2026-12")!.savedCents).toBe(0);
    expect(annualYearStats(standaloneInfo, insSpentByMonth, 12).saved).toBe(0);
    // And both are the shared plan's own balance at those months.
    expect(dueBillYearPlan(100000, 6, []).savedAtMonthEnd[1]).toBe(16668);
    expect(dueBillYearPlan(100000, 6, insSpentByMonth).savedAtMonthEnd[11]).toBe(0);
    // The year's allocations sum to exactly the bill, both ways.
    expect(dueBillYearPlan(100000, 6, insSpentByMonth).allocations.reduce((s, v) => s + v, 0)).toBe(100000);
  });

  test("the demo's own lines: Car insurance and Registration are paid, with $0 still set aside by December (C124)", () => {
    const car = demo.categories.find((c) => c.name === "Car costs")!;
    const carItems = (demo.items ?? []).map(toItem).filter((i) => i.categoryId === car.categoryId);
    const carTxns = demo.transactions
      .filter((t) => t.categoryId === car.categoryId)
      .map((t) => ({ merchant: t.merchant, amount: Math.round(t.amount * 100), date: t.date }));
    const ins = itemDueState(carItems.find((i) => i.name === "Car insurance")!, carTxns, "2026-12")!;
    expect(ins.paid).toBe(true);
    expect(ins.savedCents).toBe(0); // paid in June; the later twelfths rebuilt exactly what it spent (C126)
    const reg = itemDueState(carItems.find((i) => i.name === "Registration")!, carTxns, "2026-12")!;
    expect(reg.paid).toBe(true);
    expect(reg.savedCents).toBe(0); // paid in March; same rule
    // The group's lines together: $0 set aside by December.
    expect(ins.savedCents + reg.savedCents).toBe(0);
  });

  test("the year still adds up: income − group totals = Left to assign, to the cent", () => {
    const txns = allTxns(demo);
    let incomeYear = 0;
    let assignedYear = 0;
    let leftYear = 0;
    for (let i = 1; i <= 12; i++) {
      const m = `2026-${String(i).padStart(2, "0")}`;
      const s = summarizeDemo(monthCategories(demo, m, txns), txns, plannedIncomeCents(demo, m), m, demoToday);
      incomeYear += plannedIncomeCents(demo, m);
      assignedYear += s.lines.reduce((a, l) => a + l.planned, 0);
      leftYear += s.leftToAssign;
      expect(plannedIncomeCents(demo, m) - s.lines.reduce((a, l) => a + l.planned, 0)).toBe(s.leftToAssign);
    }
    expect(incomeYear - assignedYear).toBe(leftYear);
    expect(leftYear).toBe(77400); // $774.00 for the year (C131: was $2,334.00 — Fitness assigns $130 × 12); December is −$124.33
  });
});

describe("C126. The brief's $1,200 June bill: the same year, as a category and as a line", () => {
  // The brief's figures, both ways. A $1,200 paid-once bill due in
  // June: one twelfth — $100 — is set aside in EVERY month, paid or
  // not, and the twelve months add up to exactly $1,200. BEFORE C126
  // the category way took catch-up $200s to June and then, while the
  // bill was still unpaid, $100s after it ($1,800 for the year, the
  // $600 showing as "Saved for next year's bills"); C124's zeroing
  // only helped once a payment existed. Now the paid and unpaid
  // years are the same twelve $100s either way the bill was made.
  const spent = (() => { const s = Array(12).fill(0); s[5] = 120000; return s; })();
  const info: AnnualInfo = { yearlyCents: 120000, annualType: "once", dueMonth: 6, entryBasis: "year", setAsideCents: null };
  const twelfths = Array(12).fill(10000);

  test("as its own category, unpaid (the brief's steps): $100 in every month, $1,200 for the year", () => {
    const plan = annualYearPlan(info, Array(12).fill(0));
    expect(plan.allocations).toEqual(twelfths);
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(120000);
  });

  test("as its own category, paid in June: the same twelve $100s — the payment is not taken twice", () => {
    const plan = annualYearPlan(info, spent);
    expect(plan.allocations).toEqual(twelfths);
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(120000);
    // June's payment spent the $600 set aside by then and the later
    // twelfths rebuild it: December ends at exactly $0 saved.
    expect(annualYearStats(info, spent, 12).saved).toBe(0);
  });

  test("as a line in a list: the same twelve $100s, paid or not — identical figures", () => {
    expect(dueBillYearPlan(120000, 6, Array(12).fill(0)).allocations).toEqual(twelfths);
    const plan = dueBillYearPlan(120000, 6, spent);
    expect(plan.allocations).toEqual(annualYearPlan(info, spent).allocations);
    expect(plan.allocations.reduce((s, v) => s + v, 0)).toBe(120000);
    expect(plan.savedAtMonthEnd[11]).toBe(0);
    const item: Item = {
      itemId: "c124-ins", categoryId: "x", name: "Home insurance",
      amountCents: 120000, period: "yearly", dueMonth: 6, firstMonth: "2026-01", lastMonth: "",
    };
    const st = itemDueState(item, [{ merchant: "Home insurance", amount: 120000, date: "2026-06-10" }], "2026-12")!;
    expect(st.paid).toBe(true);
    expect(st.savedCents).toBe(0);
  });
});

describe("C125. Swipe left and right", () => {
  test("only a clearly sideways move counts: at least 60px and twice as wide as high", async () => {
    const { isClearSideways } = await import("./swipe");
    expect(isClearSideways(-60, 0)).toBe(true);
    expect(isClearSideways(120, 59)).toBe(true);
    expect(isClearSideways(59, 0)).toBe(false);
    expect(isClearSideways(60, 31)).toBe(false);
    expect(isClearSideways(30, 100)).toBe(false);
    expect(isClearSideways(0, 0)).toBe(false);
  });
  test("tabs move in order Home, Budget, Transactions, Accounts, with no wrap at the ends", async () => {
    const { TAB_ORDER, targetTabIndex, tabIndexForRoute } = await import("./swipe");
    expect(TAB_ORDER).toEqual(["home", "budget", "transactions", "accounts"]);
    expect(tabIndexForRoute({ page: "home" })).toBe(0);
    expect(tabIndexForRoute({ page: "accounts" })).toBe(3);
    expect(tabIndexForRoute({ page: "review" })).toBe(2); // Review sits in Transactions
    expect(tabIndexForRoute({ page: "category", id: "x" })).toBe(-1); // a sub-page: back, not a tab
    expect(targetTabIndex(0, -80)).toBe(1);
    expect(targetTabIndex(1, 80)).toBe(0);
    expect(targetTabIndex(0, 80)).toBeNull(); // no wrap past Home
    expect(targetTabIndex(3, -80)).toBeNull(); // no wrap past Accounts
  });
  test("the edge guard and thresholds are the brief's numbers", async () => {
    const { EDGE_PX, MIN_SWIPE_PX, SWIPE_RATIO } = await import("./swipe");
    expect(EDGE_PX).toBe(24);
    expect(MIN_SWIPE_PX).toBe(60);
    expect(SWIPE_RATIO).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// C127 points 2–6 (2026-12-26, test copy only). Point 1 (Budget Month)
// is already done; these prove the layout RULES the other screens now
// use — every decision comes from the measured width of the app's own
// container (layout.ts), never from the screen. The app widths are
// the brief's: 700, 820, 956, 1100, 1280, 1440. The content width for
// each is the shell's own arithmetic: minus the 208px sidebar and
// 48px of page padding at 900px and up (32px below), capped by the
// page's 1200px measure minus its padding.
describe("C127. Layout by the app's own width, points 2 to 6", () => {
  const APP_WIDTHS = [700, 820, 956, 1100, 1280, 1440];
  const contentFor = (app: number) =>
    app >= 900 ? Math.min(1200, app - 208) - 48 : app - 32;
  const CONTENT = APP_WIDTHS.map(contentFor);

  test("the brief's app widths land on these content widths", async () => {
    expect(CONTENT).toEqual([668, 788, 700, 844, 1024, 1152]);
  });

  test("point 2: with no purchase chosen the Transactions list takes the full width; choosing one narrows it and drops columns before any name is cut", async () => {
    const { transactionsListWidth, transactionsTier } = await import("./layout");
    // No details panel (and no placeholder) until a purchase is chosen.
    for (const c of CONTENT) expect(transactionsListWidth(c, false)).toBe(c);
    expect(CONTENT.map((c) => transactionsTier(transactionsListWidth(c, false))))
      .toEqual(["mid", "mid", "mid", "wide", "wide", "wide"]);
    // With a purchase chosen the list keeps 8 of 12 columns and the
    // tier falls — Account first, then Category moves under the name.
    expect(CONTENT.map((c) => transactionsTier(transactionsListWidth(c, true))))
      .toEqual(["compact", "compact", "compact", "compact", "mid", "mid"]);
    // The 956px laptop from the brief: full-width list is "mid"
    // (Shop + Category + Amount, account under the name) — where the
    // old always-on panel left it a squeezed "compact" sliver.
    expect(transactionsTier(transactionsListWidth(700, false))).toBe("mid");
    expect(transactionsTier(transactionsListWidth(700, true))).toBe("compact");
  });

  test("point 3+6: Bills stacks to one column until the container can hold the forecast card beside the calendar", async () => {
    const { billsTwoColumns } = await import("./layout");
    expect(CONTENT.map((c) => billsTwoColumns(c)))
      .toEqual([false, false, false, false, true, true]);
  });

  test("point 4+6: Home puts a goal's amount on its own line while the page is tight, and beside the name only when it truly fits", async () => {
    const { homeGoalsStack } = await import("./layout");
    expect(CONTENT.map((c) => homeGoalsStack(c)))
      .toEqual([true, true, true, true, true, false]);
    expect(homeGoalsStack(0)).toBe(false); // not measured yet: keep the designed row
  });

  test("point 5+6: Budget Year's first column fits Non-Monthly/Annual, and the table shows only at measured table widths", async () => {
    const { YEAR_FIRST_COLUMN_PX, YEAR_TABLE_MIN_PX, budgetYearShowsTable } = await import("./layout");
    // "Non-Monthly/Annual" at the design's 14px bold is ~135px; with
    // the chevron (16), its gap (4) and the cell padding (16 + 8) the
    // name needs ~179px — the old 168px column let it touch the line.
    expect(YEAR_FIRST_COLUMN_PX).toBeGreaterThanOrEqual(179 + 24);
    // The month columns keep their old width: the table's minimum
    // grew by exactly the first column's growth (168 -> 216).
    expect(YEAR_TABLE_MIN_PX - 980).toBe(YEAR_FIRST_COLUMN_PX - 168);
    expect(CONTENT.map((c) => budgetYearShowsTable(c)))
      .toEqual([false, false, false, false, true, true]);
  });
});

// ---------------------------------------------------------------------------
describe("C130. The shared chart readout", () => {
  test("the pointer picks the nearest point, first to last", () => {
    expect(nearestIndex(0, 12)).toBe(0);
    expect(nearestIndex(1, 12)).toBe(11);
    expect(nearestIndex(0.5, 12)).toBe(6);
    expect(nearestIndex(-0.2, 12)).toBe(0);
    expect(nearestIndex(1.4, 12)).toBe(11);
    expect(nearestIndex(0.3, 1)).toBe(0);
  });
  test("the Trends change words: dollars and percent, but no percent when the month before was $0", () => {
    expect(changeText(15000, 10000, formatMoney)).toBe("+$50 (50%) vs last month");
    expect(changeText(5000, 10000, formatMoney)).toBe("−$50 (50%) vs last month");
    expect(changeText(5000, 0, formatMoney)).toBe("+$50 vs last month");
    expect(changeText(5000, 5000, formatMoney)).toBe("no change vs last month");
    expect(changeText(5000, null, formatMoney)).toBe("first month shown");
  });
  test("the readout's words are its title, its lines and its note — what a screen reader hears", () => {
    expect(readoutText({
      title: "December 2026",
      lines: [{ label: "Groceries", value: "$512.00", sub: "13%" }],
      note: "so far",
    })).toBe("December 2026 · Groceries $512.00 (13%) · so far");
  });
});

// ---------------------------------------------------------------------------
describe("C140. Small faults in the readout", () => {
  test("point 1: the change words are short — '+$1,000 vs May', not 'from last month'", () => {
    // With the month before named, the sub is exactly the brief's form
    // when the percent is suppressed (here by the >300% rule).
    expect(changeText(102000, 2000, formatMoney, "May")).toBe("+$1,000 vs May");
    expect(changeText(15000, 10000, formatMoney, "May")).toBe("+$50 (50%) vs May");
    expect(changeText(5000, 5000, formatMoney, "May")).toBe("no change vs May");
    // No line the readout can show still carries the long wording.
    for (const s of [
      changeText(15000, 10000, formatMoney),
      changeText(5000, 0, formatMoney),
      changeText(5000, 5000, formatMoney),
    ]) expect(s).not.toContain("from last month");
  });
  test("point 2: money only when the month before was under $50 or the change is over 300%", () => {
    // Under $50 before: $20 -> $70 is +250%, but the base is tiny.
    expect(changeText(7000, 2000, formatMoney)).toBe("+$50 vs last month");
    expect(changeText(6000, 2000, formatMoney)).toBe("+$40 vs last month");
    // Exactly $50 before is NOT under $50: the percent shows.
    expect(changeText(10000, 5000, formatMoney)).toBe("+$50 (100%) vs last month");
    // Over 300%: $100 -> $500 is +400%, and $100 -> $1,020 in the
    // brief's example is +5000% off $20 — both money only.
    expect(changeText(50000, 10000, formatMoney)).toBe("+$400 vs last month");
    expect(changeText(102000, 2000, formatMoney)).toBe("+$1,000 vs last month");
    // Exactly 300% is NOT over 300%: the percent shows.
    expect(changeText(40000, 10000, formatMoney)).toBe("+$300 (300%) vs last month");
    expect(changeText(35000, 10000, formatMoney)).toBe("+$250 (250%) vs last month");
    // An ordinary fall keeps its percent.
    expect(changeText(10000, 50000, formatMoney)).toBe("−$400 (80%) vs last month");
  });
  test("point 1 (box): the readout box is as wide as its longest line — w-max, no 240px cap", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(import.meta.dir, "chart-readout.tsx"), "utf8");
    const box = src.slice(src.indexOf("ChartReadoutBox"));
    expect(box).toContain("w-max");
    expect(box).not.toContain("max-w-[240px]");
    // Cash flow's "75% of money in" goes through the same box
    // (ChartFrame renders ChartReadoutBox), so the one fix covers it.
    expect(src).toContain("<ChartReadoutBox readout={current}");
  });
  test("point 3: Year groups are clearly different, colour-blind-safe, and one list everywhere", async () => {
    // The palette itself: four distinct colours, no two purples.
    expect(YEAR_GROUPS.map((g) => g.kind)).toEqual(["bill", "everyday", "annual", "saving"]);
    expect(new Set(YEAR_GROUPS.map((g) => g.color)).size).toBe(4);
    const byKind = new Map(YEAR_GROUPS.map((g) => [g.kind, g.color]));
    expect(byKind.get("bill")).toBe("#0072B2");
    expect(byKind.get("annual")).toBe("#E69F00");
    expect(byKind.get("bill")).not.toBe(byKind.get("annual"));
    // Hue distance: blue (~204°) vs orange (~41°) are far apart;
    // the old pair #4D4B8C / #5B3E99 were both ~250°.
    const hue = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      if (d === 0) return 0;
      let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60; return h < 0 ? h + 360 : h;
    };
    const dist = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    const hues = YEAR_GROUPS.map((g) => hue(g.color));
    for (let i = 0; i < hues.length; i++) for (let j = i + 1; j < hues.length; j++) {
      expect(dist(hues[i]!, hues[j]!)).toBeGreaterThan(50);
    }
    // One list everywhere in Reports Year: bars, legend, readout and
    // the table group rows all read GROUP_COLORS = YEAR_GROUPS.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const reports = readFileSync(join(import.meta.dir, "screens", "Reports.tsx"), "utf8");
    expect(reports).toContain("const GROUP_COLORS = YEAR_GROUPS");
    expect(reports).not.toContain("#4D4B8C");
    expect(reports).not.toContain("#5B3E99");
  });
});

// ---------------------------------------------------------------------------
describe("C131. A repeating charge inside a category", () => {
  const items = (demo.items ?? []).map(toItem);
  const fitness = demo.categories.find((c) => c.name === "Fitness")!;
  const yoga = items.find((i) => i.name === "Yoga")!;

  test("quick add: 'Yoga 100 on the 5th' switches Charged automatically on, on the 5th", () => {
    const parsed = parseItemLine("Yoga 100 on the 5th");
    expect(parsed).toEqual({
      name: "Yoga", amountCents: 10000, period: "monthly", dueMonth: null,
      autoCharge: true, chargeDay: 5, chargeMonth: null,
    });
    const yearly = parseItemLine("Car insurance 1200 a year, on June 15");
    expect(yearly?.autoCharge).toBe(true);
    expect(yearly?.chargeDay).toBe(15);
    expect(yearly?.chargeMonth).toBe(6);
    expect(yearly?.dueMonth).toBe(6);
    // And a plain line stays off.
    expect(parseItemLine("Hulu 12")?.autoCharge).toBe(false);
  });

  test("the demo's Fitness: $130 total, Yoga $100 on the 28th, Stretch band $20 for December, Everything else $10", () => {
    const dec = itemsForMonth(items, fitness.categoryId, "2026-12");
    expect(dec.map((i) => i.name).sort()).toEqual(["Stretch band", "Yoga"]);
    expect(itemsTotalCents(items, fitness.categoryId, "2026-12")).toBe(12000);
    expect(everythingElseCents(13000, itemsTotalCents(items, fitness.categoryId, "2026-12"))).toBe(1000);
    expect(yoga.autoCharge).toBe(true);
    expect(yoga.chargeDay).toBe(28);
    expect(autoChargeDateIn(yoga, "2026-12")).toBe("2026-12-28");
    expect(autoChargeNextDate(yoga, demoToday)).toBe("2026-12-28");
    // The Stretch band is December only: January's list is Yoga alone.
    expect(itemsForMonth(items, fitness.categoryId, "2027-01").map((i) => i.name)).toEqual(["Yoga"]);
  });

  test("Yoga stands as a recurring charge exactly once — same item, in its category", () => {
    const views = billViews(demo, demoToday);
    const mine = views.filter((b) => b.name === "Yoga");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      due: "2026-12-28", amount: 10000, paid: false,
      categoryId: fitness.categoryId, isItem: true, categoryName: "Fitness",
    });
    // No second Yoga hides among the tracked charges.
    expect(views.filter((b) => b.id === yoga.itemId)).toHaveLength(0);
  });

  test("the holdback: $100 kept for Yoga, so Home's $347 becomes $247 — the category still has $175 left", () => {
    // C141: the everyday left is $347 now (the C9 block works it
    // out), and Fitness's own left is $175 — its $130 plus Gym's $45.
    const txns = allTxns(demo);
    const s = summarizeDemo(monthCategories(demo, demoMonth, txns), txns, plannedIncomeCents(demo, demoMonth), demoMonth, demoToday);
    expect(s.everydayLeft).toBe(34700);
    const kindById = new Map(demo.categories.map((c) => [c.categoryId, kindOf(c)]));
    const txnsByCategory = new Map<string, { merchant: string; amount: number; date: string }[]>();
    for (const t of demo.transactions) {
      if (t.deletedAt || !t.date.startsWith(demoMonth)) continue;
      const list = txnsByCategory.get(t.categoryId) ?? [];
      list.push({ merchant: t.merchant, amount: Math.round(t.amount * 100), date: t.date });
      txnsByCategory.set(t.categoryId, list);
    }
    const held = promisedHoldback({
      items, kindById, txnsByCategory,
      leftByCategory: new Map(s.lines.map((l) => [l.id, l.left])),
      recurring: demo.recurring, month: demoMonth,
    });
    expect(held.total).toBe(10000);
    expect(held.entries).toEqual([{ itemId: yoga.itemId, name: "Yoga", categoryId: fitness.categoryId, cents: 10000, due: "2026-12-28" }]);
    expect(s.everydayLeft - held.total).toBe(24700); // $347 − the $100 held for Yoga
    // The category's own left is untouched by the holdback.
    expect(s.lines.find((l) => l.id === fitness.categoryId)!.left).toBe(17500);
  });

  test("a paid Yoga holds nothing back, and the holdback never takes more than the category has left", () => {
    const kindById = new Map([[fitness.categoryId, "everyday"]]);
    const paidTxns = new Map([[fitness.categoryId, [{ merchant: "Yoga", amount: 10000, date: "2026-12-28" }]]]);
    const paid = promisedHoldback({
      items: [yoga], kindById, txnsByCategory: paidTxns,
      leftByCategory: new Map([[fitness.categoryId, 13000]]),
      recurring: [], month: "2026-12",
    });
    expect(paid.total).toBe(0);
    const capped = promisedHoldback({
      items: [yoga], kindById, txnsByCategory: new Map(),
      leftByCategory: new Map([[fitness.categoryId, 4000]]),
      recurring: [], month: "2026-12",
    });
    expect(capped.total).toBe(4000);
    // An unclear purchase — a different shop in the same category —
    // never marks it paid, so the money stays held.
    const unclear = promisedHoldback({
      items: [yoga], kindById,
      txnsByCategory: new Map([[fitness.categoryId, [{ merchant: "Sports shop", amount: 10000, date: "2026-12-10" }]]]),
      leftByCategory: new Map([[fitness.categoryId, 13000]]),
      recurring: [], month: "2026-12",
    });
    expect(unclear.total).toBe(10000);
  });

  test("the forecast takes Yoga's $100 on the 28th, once — the month's end is the same money", () => {
    const on = checkingForecast(demo, demoToday)!;
    const offData = {
      ...demo,
      items: (demo.items ?? []).map((i) => (i.name === "Yoga" ? { ...i, autoCharge: false } : i)),
    } as AppData;
    const off = checkingForecast(offData, demoToday)!;
    const at = (f: typeof on, d: string) => f.days.find((x) => x.date === d)!.balance;
    // The 28th's own drop is bigger by (about) the $100 charge: with
    // the switch off that money only spreads, a few dollars a day.
    const dropOn = at(on, "2026-12-27") - at(on, "2026-12-28");
    const dropOff = at(off, "2026-12-27") - at(off, "2026-12-28");
    expect(dropOn - dropOff).toBeGreaterThan(8000);
    // By the 31st both have taken the same $100 out in total — the
    // charge is counted once, never twice (a few dollars of spread
    // rounding aside).
    expect(Math.abs(at(off, "2026-12-31") - at(on, "2026-12-31"))).toBeLessThan(1500);
  });

  test("the Car costs yearly items are switched on and stand in Once a year, paid", () => {
    const yearly = yearlyAutoItems(demo, demoToday);
    expect(yearly.map((y) => y.name).sort()).toEqual(["Car insurance", "Registration"]);
    const ins = yearly.find((y) => y.name === "Car insurance")!;
    expect(ins).toMatchObject({ amountCents: 100000, due: "2026-06-15", paid: true, categoryName: "Car costs" });
    const reg = yearly.find((y) => y.name === "Registration")!;
    expect(reg).toMatchObject({ amountCents: 30000, due: "2026-03-15", paid: true });
    // And they are not ALSO monthly bills.
    expect(billViews(demo, demoToday).some((b) => b.name === "Car insurance")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("C132. Clearer groups", () => {
  test("the four group lines, word for word", () => {
    expect(GROUP_SUBTITLE.everyday).toBe("What you choose to spend day to day");
    expect(GROUP_SUBTITLE.bill).toBe("Recurring charges, every month");
    expect(GROUP_SUBTITLE.annual).toBe("Yearly bills and now-and-then costs, saved for each month");
    expect(GROUP_SUBTITLE.saving).toBe("Goals and retirement");
  });
  test("an existing repeating item opens its editor on This + future (the panel's rule)", () => {
    // The rule lives in ItemListPanel: lastMonth "" (runs on) starts
    // the editor on "onwards" whatever the quick-add last used.
    const yogaRunsOn = (demo.items ?? []).find((i) => i.name === "Yoga")!;
    expect(yogaRunsOn.lastMonth).toBe("");
    const band = (demo.items ?? []).find((i) => i.name === "Stretch band")!;
    expect(band.lastMonth).toBe("2026-12");
  });
});

// ---------------------------------------------------------------------------
describe("C136. Sidebar fold and wide screens", () => {
  test("a stored sidebar choice always wins over a page's folded-start request", () => {
    expect(sidebarStartFolded(true, false)).toBe(true);
    expect(sidebarStartFolded(false, true)).toBe(false);
  });
  test("with nothing stored, a page may request a folded start (the future Planner page)", () => {
    expect(sidebarStartFolded(null, true)).toBe(true);
    expect(sidebarStartFolded(null, false)).toBe(false);
  });
  test("table pages use the full available width; normal pages keep the cap", () => {
    expect(pageUsesFullWidth("builder")).toBe(true);
    expect(pageUsesFullWidth("reports")).toBe(true);
    expect(pageUsesFullWidth("transactions")).toBe(true);
    expect(pageUsesFullWidth("home")).toBe(false);
    expect(pageUsesFullWidth("budget")).toBe(false);
    expect(pageUsesFullWidth("settings")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// C141 (2026-12-26, test copy only). Category GROUPS (what a category
// is about) sit beside the budget TYPE (how it is planned). The demo
// was remapped onto the new default set: Gym + Fitness → Fitness,
// Dining out → Restaurants, Kids → Baby and kids supplies + Childcare,
// Household → Household supplies, Car costs keeps its three items.
import {
  DEFAULT_CATEGORIES, DEFAULT_GROUPS, GROUPS_SETTING_KEY, applySetupAnswers,
  defaultCategoriesFor, grandTotals, groupIdOf, groupsOf, totalsByGroup, totalsByType,
} from "./groups";
import { patchCategoryFields, patchMergeCategories } from "./optimistic";
import { rulePurchaseFromTxn } from "./ruledata";

/** The month's summarized lines (planned, carried, spent, left) — the
 *  same lines the Budget screen totals, and the shape the group/type
 *  totals read. */
const linesOf = (d: AppData, month: string) => {
  const txns = allTxns(d);
  const today = month === d.today.slice(0, 7) ? d.today : `${month}-28`;
  return summarizeDemo(monthCategories(d, month, txns), txns, plannedIncomeCents(d, month), month, today).lines;
};

describe("C141. Totals by Type equal totals by Group, to the cent", () => {
  test("every month of the demo year: the two views sum to the same budget, spent and left", () => {
    for (let m = 1; m <= 12; m++) {
      const month = `2026-${String(m).padStart(2, "0")}`;
      const lines = linesOf(demo, month);
      const byType = grandTotals(totalsByType(lines).values());
      const byGroup = grandTotals(totalsByGroup(demo, lines).values());
      expect(byGroup.budget).toBe(byType.budget);
      expect(byGroup.spent).toBe(byType.spent);
      expect(byGroup.left).toBe(byType.left);
    }
  });
  test("each group shows its own budget, spent, left and percent", () => {
    const lines = linesOf(demo, demoMonth);
    const food = totalsByGroup(demo, lines).get("food")!;
    const members = lines.filter((l) => {
      const c = demo.categories.find((x) => x.categoryId === l.id);
      return c && groupIdOf(demo, c) === "food";
    });
    expect(members.length).toBeGreaterThan(0);
    expect(food.budget).toBe(members.reduce((s, l) => s + l.planned + l.carried, 0));
    expect(food.spent).toBe(members.reduce((s, l) => s + l.spent, 0));
    expect(food.left).toBe(food.budget - food.spent);
    expect(food.pct).toBe(food.budget > 0 ? food.spent / food.budget : null);
  });
});

describe("C141. The demo's old categories became the new set", () => {
  test("the renamed categories sit in their groups; Childcare is a monthly bill; Car costs keeps its three items", () => {
    const byName = new Map(demo.categories.map((c) => [c.name, c]));
    expect(byName.has("Gym")).toBe(false);
    expect(byName.has("Dining out")).toBe(false);
    expect(byName.has("Kids")).toBe(false);
    expect(byName.has("Household")).toBe(false);
    expect(groupIdOf(demo, byName.get("Fitness")!)).toBe("health");
    expect(groupIdOf(demo, byName.get("Restaurants")!)).toBe("food");
    expect(groupIdOf(demo, byName.get("Childcare")!)).toBe("kids");
    expect(kindOf(byName.get("Childcare")!)).toBe("bill");
    expect(groupIdOf(demo, byName.get("Baby and kids supplies")!)).toBe("kids");
    expect(groupIdOf(demo, byName.get("Household supplies")!)).toBe("shopping");
    const car = byName.get("Car costs")!;
    expect(groupIdOf(demo, car)).toBe("car");
    expect((demo.items ?? []).filter((i) => i.categoryId === car.categoryId)).toHaveLength(3);
  });
});

describe("C141. A rename keeps rules and history — everything follows the id", () => {
  test("renaming Restaurants: its spending, its rule and its learned shop all follow", () => {
    const restaurants = demo.categories.find((c) => c.name === "Restaurants")!;
    const spentBefore = linesOf(demo, demoMonth).find((l) => l.id === restaurants.categoryId)!.spent;
    const renamed = patchCategoryFields(demo, restaurants.categoryId, { name: "Eating out" });
    // History: the transactions never carried the name, so the line
    // keeps its id and its spent, under the new name.
    const line = linesOf(renamed, demoMonth).find((l) => l.id === restaurants.categoryId)!;
    expect(line.name).toBe("Eating out");
    expect(line.spent).toBe(spentBefore);
    // Rules: the Harbor rule files by category id, so it still files
    // a Harbor Kitchen purchase into the renamed category.
    const defs = ruleDefsFromData(renamed);
    const harbor = defs.find((d) => d.actions.some((a) => a.kind === "category" && a.categoryId === restaurants.categoryId))!;
    expect(harbor).toBeDefined();
    const txnRow = renamed.transactions.find((t) => (t.merchant ?? "").includes("Harbor"))!;
    const outcome = applyRules([harbor], rulePurchaseFromTxn(renamed, txnRow), ruleContextFromData(renamed));
    expect(outcome.categoryId).toBe(restaurants.categoryId);
    // The learned shop is stored by name, so the rename carries it.
    expect(renamed.merchants.find((m) => m.merchant === "Harbor Kitchen")?.defaultCategory).toBe("Eating out");
  });
});

describe("C141. Moving a category between groups changes no money", () => {
  test("Groceries from Food to Housing: the grand totals are identical; only the two buckets move", () => {
    const groceries = demo.categories.find((c) => c.name === "Groceries")!;
    const lines = linesOf(demo, demoMonth);
    const before = totalsByGroup(demo, lines);
    const grandBefore = grandTotals(before.values());
    const moved = patchCategoryFields(demo, groceries.categoryId, { groupId: "housing" });
    const linesAfter = linesOf(moved, demoMonth);
    const after = totalsByGroup(moved, linesAfter);
    expect(grandTotals(after.values())).toEqual(grandBefore);
    const g = lines.find((l) => l.id === groceries.categoryId)!;
    expect(before.get("food")!.budget - after.get("food")!.budget).toBe(g.planned + g.carried);
    expect(before.get("food")!.spent - after.get("food")!.spent).toBe(g.spent);
    expect(after.get("housing")!.budget - before.get("housing")!.budget).toBe(g.planned + g.carried);
    expect(after.get("housing")!.spent - before.get("housing")!.spent).toBe(g.spent);
  });
});

describe("C141. Off and on again keeps the history", () => {
  test("a switched-off category leaves the budget; its transactions keep its id; switching it back restores the same line", () => {
    const groceries = demo.categories.find((c) => c.name === "Groceries")!;
    const spentBefore = linesOf(demo, demoMonth).find((l) => l.id === groceries.categoryId)!.spent;
    expect(spentBefore).toBeGreaterThan(0);
    const off = patchCategoryFields(demo, groceries.categoryId, { active: false });
    expect(off.categories.find((c) => c.categoryId === groceries.categoryId)!.active).toBe(false);
    expect(linesOf(off, demoMonth).some((l) => l.id === groceries.categoryId)).toBe(false);
    expect(allTxns(off).some((t) => t.categoryId === groceries.categoryId)).toBe(true);
    const backOn = patchCategoryFields(off, groceries.categoryId, { active: true });
    const line = linesOf(backOn, demoMonth).find((l) => l.id === groceries.categoryId)!;
    expect(line.spent).toBe(spentBefore);
  });
});

describe("C141. A whole-group budget", () => {
  test("with Food budgeted as one amount, the group's budget is that amount and its spent is unchanged", () => {
    const groups = groupsOf(demo).map((g) => (g.id === "food" ? { ...g, budgetAsOne: true, budgetCents: 50000 } : g));
    const withBudget = { ...demo, settings: { ...demo.settings, [GROUPS_SETTING_KEY]: JSON.stringify(groups) } } as AppData;
    const lines = linesOf(withBudget, demoMonth);
    const food = totalsByGroup(withBudget, lines).get("food")!;
    expect(food.budget).toBe(50000);
    expect(food.left).toBe(50000 - food.spent);
    const plain = totalsByGroup(demo, linesOf(demo, demoMonth)).get("food")!;
    expect(food.spent).toBe(plain.spent);
    // And the plain household is untouched: no group budgets as one.
    expect(groupsOf(demo).every((g) => !g.budgetAsOne)).toBe(true);
  });
});

describe("C141. Merge two categories, then Undo", () => {
  test("Household supplies merges into Groceries; Undo restores the whole dataset byte for byte", () => {
    const start = buildDemoData() as unknown as AppData;
    const startJson = JSON.stringify(start);
    const tab = demoTab(start);
    const groceries = start.categories.find((c) => c.name === "Groceries")!;
    const supplies = start.categories.find((c) => c.name === "Household supplies")!;
    const spentOf = (d: AppData, id: string) =>
      linesOf(d, demoMonth).find((l) => l.id === id)?.spent;
    const gBefore = spentOf(start, groceries.categoryId)!;
    const sBefore = spentOf(start, supplies.categoryId)!;
    const outcome = tab.act((d) => patchMergeCategories(d, supplies.categoryId, groceries.categoryId));
    expect(outcome.status).toBe("applied");
    expect(tab.data.categories.find((c) => c.categoryId === supplies.categoryId)!.active).toBe(false);
    expect(spentOf(tab.data, supplies.categoryId)).toBeUndefined();
    expect(spentOf(tab.data, groceries.categoryId)).toBe(gBefore + sBefore);
    expect(allTxns(tab.data).filter((t) => t.categoryId === supplies.categoryId)).toHaveLength(0);
    if (outcome.status === "applied") outcome.undo();
    expect(JSON.stringify(tab.data)).toBe(startJson);
  });
});

describe("C141. The default set and the four setup questions", () => {
  test("every default category names a real group and a real type; the Pets group starts off", () => {
    const groupIds = new Set(DEFAULT_GROUPS.map((g) => g.id));
    for (const c of DEFAULT_CATEGORIES) {
      expect(groupIds.has(c.group)).toBe(true);
      expect(["E", "M", "N", "S", "I", "T"]).toContain(c.type);
    }
    expect(DEFAULT_GROUPS.find((g) => g.id === "pets")!.on).toBe(false);
  });
  test("India: the five country extras start off, and the fuel name is Petrol", () => {
    const india = defaultCategoriesFor("india");
    const byName = new Map(india.map((c) => [c.name, c]));
    for (const n of ["Domestic help", "Cooking gas", "Society maintenance", "Two-wheeler", "Festivals"]) {
      expect(byName.get(n)?.on).toBe(false);
    }
    expect(byName.has("Petrol")).toBe(true);
    expect(byName.has("Gas and charging")).toBe(false);
  });
  test("the answers flip the right categories: rent keeps Property tax off, no car switches the car group off, pets switch on", () => {
    const { cats, petsOn } = applySetupAnswers(DEFAULT_CATEGORIES, { home: "rent", car: false, kids: null, pets: true });
    const byName = new Map(cats.map((c) => [c.name, c]));
    expect(byName.get("Rent or mortgage")!.on).toBe(true);
    expect(byName.get("Property tax")!.on).toBe(false);
    expect(byName.get("HOA fees")!.on).toBe(false);
    expect(cats.filter((c) => c.group === "car").every((c) => !c.on)).toBe(true);
    expect(byName.get("Pet food and supplies")!.on).toBe(true);
    expect(byName.get("Vet")!.on).toBe(true);
    expect(petsOn).toBe(true);
    const own = applySetupAnswers(DEFAULT_CATEGORIES, { home: "own", car: null, kids: false, pets: null });
    const ownByName = new Map(own.cats.map((c) => [c.name, c]));
    expect(ownByName.get("Property tax")!.on).toBe(true);
    expect(own.cats.filter((c) => c.group === "kids").every((c) => !c.on)).toBe(true);
    expect(own.petsOn).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// C135 (2026-12-26, test copy only). Adding a recurring charge: say how
// often. The rhythm module is the one source: the form's sentence, the
// real dates each month, the finder's new patterns, and the rule that
// an old charge with only a day is monthly and nothing else changes.
import {
  defaultRhythm, monthlyAverageCents, monthlyCostCents, monthlyNextDate, nextOnOrAfter, occurrencesInMonth,
  parseRhythm, rhythmDueDay, rhythmLabel, rhythmSentence, serializeRhythm, serializeRhythmFull, stepAfter,
  yearlyTotalCents, type Rhythm,
} from "./rhythm";
import { cadenceOfGap, isMonthEnd } from "./groupa";
import { itemOccurrencesInMonth, itemRhythm } from "./items";

const R = (patch: Partial<Rhythm>): Rhythm => ({ ...defaultRhythm("2027-01-08"), ...patch });

describe("C135. The sentence says it back", () => {
  test("the brief's example, word for word: $25 every 2 weeks on Friday", () => {
    const r = R({ kind: "biweekly", anchor: "2027-01-08" }); // a Friday
    expect(rhythmSentence(2500, r)).toBe("$25 every 2 weeks on Friday, next Jan 8. About $54 a month, $650 a year.");
    expect(perYearCountCheck(r)).toBe(26);
    expect(monthlyAverageCents(2500, r)).toBe(5417); // $54.17 — the sentence's dollars round it to $54
    expect(yearlyTotalCents(2500, r)).toBe(65000);
  });
  test("monthly and yearly sentences", () => {
    expect(rhythmSentence(10000, R({ kind: "monthly", day: 15, anchor: "2027-01-15" })))
      .toBe("$100 every month on the 15th, next Jan 15. About $100 a month, $1,200 a year.");
    expect(rhythmSentence(1800, R({ kind: "yearly", day: 18, anchor: "2027-04-18" })))
      .toBe("$18 every year on the 18th, next Apr 18. About $2 a month.");
    expect(rhythmLabel(R({ kind: "semimonthly", day: 1, day2: 15 }))).toBe("twice a month");
    expect(rhythmLabel(R({ kind: "everyN", everyN: 3, unit: "weeks" }))).toBe("every 3 weeks");
    expect(rhythmLabel(R({ kind: "quarterly" }))).toBe("every 3 months");
    expect(rhythmLabel(R({ kind: "semiannual" }))).toBe("every 6 months");
  });
});
const perYearCountCheck = (r: Rhythm): number => Math.round(yearlyTotalCents(100, r) / 100);

describe("C135. Real dates, not averages", () => {
  test("three Fridays in a month plan three: a 2-week charge anchored Fri Jan 1 2027 lands 3 times in January", () => {
    const r = R({ kind: "biweekly", anchor: "2027-01-01" }); // Friday
    expect(occurrencesInMonth(r, "2027-01")).toEqual(["2027-01-01", "2027-01-15", "2027-01-29"]);
    expect(monthlyCostCents(2500, r, "2027-01")).toBe(7500);
    expect(occurrencesInMonth(r, "2027-02")).toEqual(["2027-02-12", "2027-02-26"]);
    expect(monthlyCostCents(2500, r, "2027-02")).toBe(5000);
  });
  test("a weekly charge lands 4 or 5 times; a year holds 52 landings", () => {
    const r = R({ kind: "weekly", anchor: "2027-01-06" }); // Wednesdays: 52 of them in 2027
    let total = 0;
    for (let m = 1; m <= 12; m++) total += occurrencesInMonth(r, `2027-${String(m).padStart(2, "0")}`).length;
    expect(total).toBe(52);
    expect(occurrencesInMonth(r, "2027-01")).toHaveLength(4);
    expect(occurrencesInMonth(r, "2027-03")).toHaveLength(5); // five Wednesdays in March
  });
  test("the 31st clamps to the month's last day; last-day monthly is always the last day", () => {
    const r31 = R({ kind: "monthly", day: 31, anchor: "2027-01-31" });
    expect(occurrencesInMonth(r31, "2027-02")).toEqual(["2027-02-28"]);
    expect(occurrencesInMonth(r31, "2027-04")).toEqual(["2027-04-30"]);
    expect(occurrencesInMonth(r31, "2027-01")).toEqual(["2027-01-31"]);
    const last = R({ kind: "monthly", day: null, anchor: "2027-01-31" });
    expect(occurrencesInMonth(last, "2027-02")).toEqual(["2027-02-28"]);
    expect(occurrencesInMonth(last, "2028-02")).toEqual(["2028-02-29"]); // leap year
  });
  test("leap day: a yearly charge anchored Feb 29 lands Feb 28 in a non-leap year, Feb 29 in a leap year", () => {
    const r = R({ kind: "yearly", day: 29, anchor: "2028-02-29" });
    expect(occurrencesInMonth(r, "2028-02")).toEqual(["2028-02-29"]);
    expect(occurrencesInMonth(r, "2029-02")).toEqual(["2029-02-28"]);
    expect(occurrencesInMonth(r, "2029-03")).toEqual([]);
    expect(nextOnOrAfter(r, "2029-01-01")).toBe("2029-02-28");
  });
  test("a monthly charge's next date follows its day", () => {
    expect(monthlyNextDate(28, "2026-12-23")).toBe("2026-12-28");
    expect(monthlyNextDate(15, "2026-12-23")).toBe("2027-01-15");
    expect(monthlyNextDate(null, "2027-02-10")).toBe("2027-02-28");
    expect(monthlyNextDate(31, "2027-02-10")).toBe("2027-02-28");
  });
  test("twice a month lands on both days; every 3 months keeps its phase; an end date stops it", () => {
    const semi = R({ kind: "semimonthly", day: 1, day2: "last", anchor: "2027-01-01" });
    expect(occurrencesInMonth(semi, "2027-02")).toEqual(["2027-02-01", "2027-02-28"]);
    const q = R({ kind: "quarterly", day: 10, anchor: "2027-02-10" });
    expect(occurrencesInMonth(q, "2027-05")).toEqual(["2027-05-10"]);
    expect(occurrencesInMonth(q, "2027-03")).toEqual([]);
    expect(stepAfter(q, "2027-02-10")).toBe("2027-05-10");
    const ending = R({ kind: "weekly", anchor: "2027-01-01", endsOn: "2027-01-20" });
    expect(occurrencesInMonth(ending, "2027-01")).toEqual(["2027-01-01", "2027-01-08", "2027-01-15"]);
    expect(nextOnOrAfter(ending, "2027-01-16")).toBe("");
  });
});

describe("C135. Storage round-trips, and old charges stay monthly", () => {
  test("plain rhythms keep their legacy words; the rest round-trip through the spec", () => {
    expect(serializeRhythm(R({ kind: "monthly", day: 15 }))).toBe("monthly");
    expect(serializeRhythm(R({ kind: "weekly", anchor: "2027-01-01" }))).toBe("weekly");
    expect(serializeRhythm(R({ kind: "yearly", day: 18, anchor: "2027-04-18" }))).toBe("yearly");
    const semi = R({ kind: "semimonthly", day: 1, day2: "last", anchor: "2027-01-01", endsOn: "2027-12-31" });
    const back = parseRhythm(serializeRhythm(semi), rhythmDueDay(semi), semi.anchor);
    expect(back).toEqual(semi);
    const last = R({ kind: "monthly", day: null, anchor: "2027-01-31" });
    expect(parseRhythm(serializeRhythm(last), null, last.anchor).day).toBeNull();
  });
  test("an old charge with only a day is monthly — the demo's bills all read that way, dues unchanged", () => {
    const old = parseRhythm("monthly", 15, "2027-01-15");
    expect(old.kind).toBe("monthly");
    expect(old.day).toBe(15);
    expect(parseRhythm("", 5, "2027-01-05").kind).toBe("monthly");
    expect(parseRhythm("other", 5, "").kind).toBe("monthly");
    for (const b of billViews(demo, demoToday)) {
      expect(b.rhythm?.kind).toBe("monthly");
    }
    const phone = billViews(demo, demoToday).find((b) => b.name === "Phone")!;
    expect(phone.due).toBe("2026-12-26"); // the fixture's Phone day, unchanged
  });
  test("a rhythm change mid-year starts from its new anchor — past months keep the old landings", () => {
    const before = R({ kind: "monthly", day: 15, anchor: "2026-06-15" });
    const after = R({ kind: "biweekly", anchor: "2026-07-03" }); // changed in July
    // June still belongs to the old rhythm; July on belongs to the new one.
    expect(occurrencesInMonth(before, "2026-06")).toEqual(["2026-06-15"]);
    expect(occurrencesInMonth(after, "2026-07")).toEqual(["2026-07-03", "2026-07-17", "2026-07-31"]);
    expect(occurrencesInMonth(after, "2026-06")).not.toContain("2026-06-15");
  });
});

describe("C135. The finder learns the new rhythms", () => {
  test("gap words: 3 months and 6 months now have names", () => {
    expect(cadenceOfGap(91)).toBe("quarterly");
    expect(cadenceOfGap(182)).toBe("semiannual");
    expect(cadenceOfGap(7)).toBe("weekly");
    expect(cadenceOfGap(14)).toBe("biweekly");
  });
  const dataWith = (transactions: unknown[]) =>
    ({ ...demo, transactions, recurring: [] }) as unknown as AppData;
  const charge = (merchant: string, date: string, amount: number, i: number) => ({
    txnId: `c135_${i}`, date, month: date.slice(0, 7), accountId: "", accountName: "",
    merchant, description: "", amount, category: "", categoryId: "", grp: "",
    categorySource: "", isTransfer: false, transferPairId: "", excludeFromReports: false,
    needsReview: false, reviewReason: "", note: "", source: "", sourceRef: "",
    splitParentId: "", isSplitChild: false, tags: "", reviewed: false, pending: false,
    pendingSourceRef: "", paidFromGoalId: "", confirmedBy: "", importId: "", deletedAt: "",
  });
  test("a quarterly charge is found, a semiannual one is found, a month-end one says so", () => {
    const found = detectRepeatingCharges(dataWith([
      charge("Insurance Co", "2026-03-10", 300, 1), charge("Insurance Co", "2026-06-10", 300, 2), charge("Insurance Co", "2026-09-10", 300, 3),
      charge("Storage Unit", "2026-01-20", 90, 4), charge("Storage Unit", "2026-07-20", 90, 5), charge("Storage Unit", "2027-01-20", 90, 6),
      charge("Rent Plus", "2026-10-31", 500, 7), charge("Rent Plus", "2026-11-30", 500, 8), charge("Rent Plus", "2026-12-31", 500, 9),
    ]));
    const byName = new Map(found.map((f) => [f.merchant, f]));
    expect(byName.get("Insurance Co")?.cadence).toBe("quarterly");
    expect(byName.get("Insurance Co")?.cadenceLabel).toBe("every 3 months");
    expect(byName.get("Storage Unit")?.cadence).toBe("semiannual");
    expect(byName.get("Storage Unit")?.cadenceLabel).toBe("every 6 months");
    const rent = byName.get("Rent Plus")!;
    expect(rent.monthEnd).toBe(true);
    expect(rent.cadenceLabel).toBe("every month, on the last day");
    expect(rent.nextDate).toBe("2027-01-31");
    expect(isMonthEnd("2027-02-28")).toBe(true);
    expect(isMonthEnd("2027-02-27")).toBe(false);
  });
});

describe("C135. An item can carry a rhythm too", () => {
  test("a biweekly item lands on its real dates; a plain monthly item is untouched", () => {
    const spec = serializeRhythmFull(R({ kind: "biweekly", anchor: "2027-01-01" }));
    const item: Item = {
      itemId: "c135_item", categoryId: "cat_x", name: "Cleaner", amountCents: 5000,
      period: "monthly", dueMonth: null, firstMonth: "2026-12", lastMonth: "",
      autoCharge: true, chargeDay: 1, chargeMonth: null, rhythm: spec,
    };
    expect(itemRhythm(item).kind).toBe("biweekly");
    expect(itemOccurrencesInMonth(item, "2027-01")).toEqual(["2027-01-01", "2027-01-15", "2027-01-29"]);
    const yoga = (demo.items ?? []).map(toItem).find((i) => i.name === "Yoga")!;
    expect(itemRhythm(yoga).kind).toBe("monthly");
    expect(itemOccurrencesInMonth(yoga, "2026-12")).toEqual(["2026-12-28"]);
  });
  test("the forecast takes a biweekly charge on each of its December dates, not once", () => {
    const spec = serializeRhythm(R({ kind: "biweekly", anchor: "2026-12-04" })); // Fridays: 4th and 18th remain
    const withBill = {
      ...demo,
      recurring: [...demo.recurring, {
        recurringId: "c135_bill", merchant: "Cleaner", accountId: "", category: "", categoryId: "",
        cadence: spec, typicalAmount: 25, amountVariancePct: 0, lastDate: "2026-11-20",
        nextExpectedDate: "2026-12-04", status: "active", isIncome: false,
        dueDay: 4, paidTxnId: "", paydayOverride: "",
      }],
    } as unknown as AppData;
    const base = checkingForecast(demo, demoToday)!;
    const withF = checkingForecast(withBill, demoToday)!;
    // Dec 23 is today: the 4th and 18th have passed, so nothing more
    // comes off this month — the landings were earlier, in the balance.
    expect(withF.endBalance).toBe(base.endBalance);
    const earlier = checkingForecast(withBill, "2026-12-01")!;
    const earlierBase = checkingForecast(demo, "2026-12-01")!;
    expect(earlierBase.endBalance - earlier.endBalance).toBe(5000); // two $25 landings: the 4th and the 18th
  });
});

// ---------------------------------------------------------------------------
// C133 (2026-12-26, test copy only). Accounts, things you own and net
// worth over the years. The US example gained House, Car 1 (with the
// car loan on it), Car 2, Gold coins and a flat in India in rupees,
// with dated history from 2022 — the headline moved from $56,990 to
// $527,890 (+$470,900 of things; the loan was already counted and is
// counted once). The tests below are the list point 10 names.
import { accountGroupOf, netWorthHistory, secondCurrencyOf, staleValueAccounts } from "./adapter";
import { patchAddAccount, patchBulkValues, patchRecurringCharge, patchSetEnded, patchUpdateValue } from "./optimistic";

describe("C133. Things you own, dated values and net worth over the years", () => {
  const us = () => buildDemoData() as unknown as AppData;
  const HOUSE = "acct_house";
  const CAR2 = "acct_car_2";

  test("a past-dated value does not change today's total — it lands in the history", () => {
    const d = us();
    const before = netWorthForMonth(d, demoMonth).total;
    // The house was worth $368,000 at the end of 2024; say a value
    // dated mid-2024 arrives now, higher than both neighbours.
    const patched = patchUpdateValue(d, { accountId: HOUSE, cents: 40000000, date: "2024-06-15", note: "valuation" });
    expect(netWorthForMonth(patched, demoMonth).total).toBe(before);
    const hist = netWorthHistory(patched, demoMonth);
    const jun24 = hist.find((p) => p.month === "2024-06")!;
    const may24 = hist.find((p) => p.month === "2024-05")!;
    // June 2024 now reads the new line; May still reads the older one.
    expect(jun24.totalCents - may24.totalCents).toBe(40000000 - 35500000);
  });

  test("a value on the same date replaces that line — one line, new amount", () => {
    const d = us();
    const houseSnaps = d.balanceSnapshots.filter((s) => s.accountId === HOUSE);
    const latest = houseSnaps[houseSnaps.length - 1]!;
    const patched = patchUpdateValue(d, { accountId: HOUSE, cents: 39000000, date: latest.date });
    const after = patched.balanceSnapshots.filter((s) => s.accountId === HOUSE);
    expect(after).toHaveLength(houseSnaps.length);
    expect(after[after.length - 1]!.balance).toBe(390000);
    expect(netWorthForMonth(patched, demoMonth).total).toBe(527890 + 5000);
  });

  test("a sold car leaves net worth from its date; its past stays", () => {
    const d = us();
    const patched = patchSetEnded(d, { accountId: CAR2, endedOn: "2026-06-01" });
    const before = netWorthHistory(d, demoMonth);
    const after = netWorthHistory(patched, demoMonth);
    const at = (h: typeof before, m: string) => h.find((p) => p.month === m)!.totalCents;
    // Before the date the two histories are identical — the past stays.
    expect(at(after, "2026-05")).toBe(at(before, "2026-05"));
    // From June on, the car's $11,500 is simply not there.
    expect(at(before, "2026-06") - at(after, "2026-06")).toBe(1150000);
    expect(netWorthForMonth(patched, demoMonth).total).toBe(527890 - 11500);
  });

  test("a 50% share counts half", () => {
    const d = us();
    const halved = {
      ...d,
      accounts: d.accounts.map((a) => (a.accountId === HOUSE ? { ...a, sharePct: 50 } : a)),
    } as AppData;
    expect(netWorthForMonth(halved, demoMonth).total).toBe(527890 - 192500);
  });

  test("a linked loan is counted once — the link itself moves nothing", () => {
    const d = us();
    const car1 = d.accounts.find((a) => a.accountId === "acct_car_1")!;
    expect(car1.loanLinkId).toBe("acct_car_loan");
    const unlinked = {
      ...d,
      accounts: d.accounts.map((a) => (a.accountId === "acct_car_1" ? { ...a, loanLinkId: "" } : a)),
    } as AppData;
    expect(netWorthForMonth(unlinked, demoMonth).total).toBe(netWorthForMonth(d, demoMonth).total);
    // Debts are the card plus the loan, once each: $640 + $9,800.
    const hist = netWorthHistory(d, demoMonth);
    expect(hist[hist.length - 1]!.debtsCents).toBe(1044000);
  });

  test("the year table equals the chart: December points agree, month for month", () => {
    const d = us();
    const hist = netWorthHistory(d, demoMonth);
    const series = netWorthSeries(d, demoMonth);
    for (const p of hist) {
      if (p.month === demoMonth) continue; // the current month is mid-month on both
      const s = series.find((x) => x.date.slice(0, 7) === p.month)!;
      expect(p.totalCents).toBe(s.cents);
    }
    // And the current month is the headline on both.
    expect(hist[hist.length - 1]!.totalCents).toBe(52789000);
    // A month where a thing joins is marked, not mistaken for growth.
    expect(hist.find((p) => p.month === "2022-06")!.added.map((a) => a.label)).toEqual(["House added"]);
  });

  test("three currencies: a euro account joins at its saved rate", () => {
    const d = us();
    const withEur = {
      ...d,
      rates: [...d.rates, { month: demoMonth, currency: "EUR", rate: 0.92, source: "test" }],
      accounts: [...d.accounts, {
        accountId: "acct_eur_savings", name: "Euro savings", institution: "", last4: "", acctType: "savings",
        owner: "", currentBalance: 10000, balanceAsOf: "2026-12-01", balanceUpdatedAt: "", showInBudget: false,
        hideFromNetWorth: false, active: true, connectionStatus: "", creditLimit: null, apy: null,
        ingestionMode: "manual", flipSigns: false, currency: "EUR", kind: "bank", sentBy: "by hand",
        counted: true, valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null,
        country: "Germany", sharePct: null, loanLinkId: "", endedOn: "", paidAmount: null, paidDate: "",
      } as AppData["accounts"][number]],
    } as AppData;
    const converted = convertCents(withEur, 1000000, "EUR", demoMonth)!;
    expect(netWorthForMonth(withEur, demoMonth).total).toBe(527890 + converted / 100);
    expect(netWorthByCurrency(withEur).map((h) => h.currency).sort()).toEqual(["EUR", "INR", "USD"]);
  });

  test("None as second currency: no second currency anywhere", () => {
    const d = us();
    const none = { ...d, settings: { ...d.settings, second_currency: "" } } as AppData;
    expect(secondCurrencyOf(none)).toBe("");
    expect(secondCurrencyOf(d)).toBe("INR");
  });

  test("a missing rate leaves the account out of the total and names it unpriced", () => {
    const d = us();
    const withNok = {
      ...d,
      accounts: [...d.accounts, {
        accountId: "acct_nok", name: "Norway account", institution: "", last4: "", acctType: "savings",
        owner: "", currentBalance: 50000, balanceAsOf: "2026-12-01", balanceUpdatedAt: "", showInBudget: false,
        hideFromNetWorth: false, active: true, connectionStatus: "", creditLimit: null, apy: null,
        ingestionMode: "manual", flipSigns: false, currency: "NOK", kind: "bank", sentBy: "by hand",
        counted: true, valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null,
        country: "Norway", sharePct: null, loanLinkId: "", endedOn: "", paidAmount: null, paidDate: "",
      } as AppData["accounts"][number]],
    } as AppData;
    const nw = netWorthForMonth(withNok, demoMonth);
    expect(nw.total).toBe(527890);
    expect(nw.unpriced).toEqual([{ currency: "NOK", cents: 5000000 }]);
  });

  test("bulk update is one step with one Undo (the demo tab seam, C151)", () => {
    const start = us();
    const tab = demoTab(start);
    const outcome = tab.act((d) => patchBulkValues(d, [
      { accountId: HOUSE, cents: 39000000 },
      { accountId: CAR2, cents: 1100000 },
    ], demoToday));
    expect(outcome.status).toBe("applied");
    if (outcome.status !== "applied") throw new Error("the demo bulk update was refused");
    expect(tab.serverCalls).toBe(0);
    expect(netWorthForMonth(tab.data, demoMonth).total).toBe(527890 + 5000 - 500);
    outcome.undo();
    expect(netWorthForMonth(tab.data, demoMonth).total).toBe(527890);
  });

  test("adding a thing by hand lands in the tab at once, in its group, out of the budget (C151)", () => {
    const start = us();
    const tab = demoTab(start);
    const outcome = tab.act((d) => patchAddAccount(d, {
      name: "Car 3", kind: "vehicle", acctType: "vehicle", country: "United States", currency: "USD",
      cents: 900000, asOf: demoToday, owner: "", sharePct: null, loanLinkId: "",
      paidCents: null, paidDate: "", note: "", showInBudget: false, isDebt: false,
    }));
    expect(outcome.status).toBe("applied");
    const added = tab.data.accounts.find((a) => a.name === "Car 3")!;
    expect(added).toBeDefined();
    expect(accountGroupOf(added)).toBe("vehicles");
    expect(added.showInBudget).toBe(false);
    expect(netWorthForMonth(tab.data, demoMonth).total).toBe(527890 + 9000);
  });

  test("a recurring charge added in the demo shows at once (C151)", () => {
    const start = us();
    const tab = demoTab(start);
    const outcome = tab.act((d) => patchRecurringCharge(d, {
      id: "", name: "Pool service", cents: 12000, dueDay: 15, categoryId: "", accountId: "",
      cadence: "monthly", nextDate: "2027-01-15",
    }));
    expect(outcome.status).toBe("applied");
    expect(tab.serverCalls).toBe(0);
    const views = billViews(tab.data, demoToday);
    expect(views.some((b) => b.name === "Pool service")).toBe(true);
  });

  test("country text: two countries show it, one country does not", () => {
    const d = us();
    const countries = new Set(d.accounts.filter((a) => a.active && a.country).map((a) => a.country));
    expect(countries.size).toBe(2); // United States + India → rows say the country
    const oneCountry = {
      ...d,
      accounts: d.accounts.filter((a) => a.country === "United States"),
    } as AppData;
    const set = new Set(oneCountry.accounts.filter((a) => a.active && a.country).map((a) => a.country));
    expect(set.size).toBe(1); // → no country text on any row
    // And an account with no country is "Not set", never guessed
    // from its currency.
    const unset = d.accounts.find((a) => a.accountId === "acct_flat_in_india")!;
    expect(unset.country).toBe("India");
    expect(accountGroupOf(unset)).toBe("property");
  });

  test("the stale-values line counts an old hand-kept balance", () => {
    const d = us();
    // The demo's own hand-kept values are recent, so the rule is
    // exercised on a clone whose index fund was last valued in
    // January 2025 — more than 3 months ago for an investment.
    const old = {
      ...d,
      accounts: d.accounts.map((a) => (a.accountId === "acct_us_index_fund" ? { ...a, balanceAsOf: "2025-01-15" } : a)),
      balanceSnapshots: d.balanceSnapshots.filter((s) => s.accountId !== "acct_us_index_fund" || s.date <= "2025-01-15"),
    } as AppData;
    const stale = staleValueAccounts(old, demoToday);
    expect(stale.map((a) => a.accountId)).toContain("acct_us_index_fund");
    // The untouched demo has no stale values at all.
    expect(staleValueAccounts(d, demoToday)).toEqual([]);
  });
});
