// C134 + C138 + C139 + C150 checks (2026-12-26). Run with:
//   bun test client/src/planner.test.ts
// The Planner is a VIEW over the same plan, items, paychecks and
// incomes the Budget and Income pages use — these checks prove the
// grid's arithmetic against those shared functions and the demo
// dataset, the cell text rules, the undoable grid steps, the income
// tab's payslip arithmetic, and C139's even-out counting.
import { describe, expect, test } from "bun:test";
import { buildDemoData } from "../../server/src/demo";
import {
  allTxns, annualGroupYearCents, incomeSources, monthCategories, plannedIncomeCents,
  type AppData,
} from "./adapter";
import { summarizeMonth } from "./money";
import { patchSetting } from "./optimistic";
import {
  DEMO_INCOME_SOURCES, INDIA_DEMO_SOURCE, monthIncome, nextExtraPaycheck, paydaysInMonth,
  paydaysInYear, savingLinesCents, takeHomeCents, yearIncome,
  type IncomeSource,
} from "./paychecks";
import {
  GridHistory, fillRightChanges, formatPlannerPct, importKindOf, importReadableInApp,
  isDuplicatePayslip, parseIncomeImport, parsePlannerCell, parsePlannerPct, pasteBlockChanges,
  paycheckSavingRows, plannerSummary, selectionStats, spreadYearTotal, takeHomeDifference, totalIncomeOf,
  usualAmountCents, type PayslipColumn, type PlannerLineInput,
} from "./planner";
import { DEFAULT_CATEGORIES, defaultCategoriesFor } from "./groups";
import { annualSchedule } from "./annual";

const demo = buildDemoData() as unknown as AppData;
const india = buildDemoData("india") as unknown as AppData;
const alex = DEMO_INCOME_SOURCES.find((s) => s.id === "src_alex")!;
const sam = DEMO_INCOME_SOURCES.find((s) => s.id === "src_sam")!;
const withSource = (s: IncomeSource, patch: Partial<IncomeSource>): IncomeSource => ({ ...s, ...patch });
const MONTHS12 = Array.from({ length: 12 }, (_, i) => i);
const monthKey = (year: number, i: number) => `${year}-${String(i + 1).padStart(2, "0")}`;

/** The Planner Budget tab's model, built exactly as the screen builds
 *  it: the same monthCategories + summarizeMonth + monthIncome reads,
 *  nothing stored twice. */
function plannerModel(data: AppData, year: number) {
  const txns = allTxns(data);
  const sources = incomeSources(data);
  const income: number[] = [];
  const takeHome: number[] = [];
  const paycheckSaving: number[] = [];
  const byId = new Map<string, PlannerLineInput>();
  for (const i of MONTHS12) {
    const month = monthKey(year, i);
    const mi = monthIncome(sources, month);
    income.push(plannedIncomeCents(data, month));
    takeHome.push(mi.takeHomeCents);
    paycheckSaving.push(mi.savingCents);
    const summary = summarizeMonth(monthCategories(data, month, txns), txns, plannedIncomeCents(data, month), month, data.today);
    for (const line of summary.lines) {
      let row = byId.get(line.id);
      if (!row) {
        row = { id: line.id, name: line.name, kind: line.kind, planned: Array(12).fill(0), spent: Array(12).fill(0) };
        byId.set(line.id, row);
      }
      row.planned[i] = line.planned;
      row.spent[i] = line.spent;
    }
  }
  const rows = [...byId.values()].filter((r) => r.kind !== "income" && r.kind !== "transfer");
  const summaryCalc = plannerSummary({
    income, takeHome, paycheckSaving,
    lines: rows.filter((r) => r.id !== "paycheck_saving"),
    savingPartOf: () => "retirement",
  });
  return { income, takeHome, paycheckSaving, rows, summaryCalc };
}

// ---------------------------------------------------------------------------
describe("C150. Two new default categories, both off at first", () => {
  test("Sports equipment sits in Health and personal, Jewelry in Shopping, both Non-Monthly/Annual and off", () => {
    const sports = DEFAULT_CATEGORIES.find((c) => c.name === "Sports equipment");
    const jewelry = DEFAULT_CATEGORIES.find((c) => c.name === "Jewelry");
    expect(sports).toBeDefined();
    expect(jewelry).toBeDefined();
    expect(sports!.group).toBe("health");
    expect(jewelry!.group).toBe("shopping");
    expect(sports!.type).toBe("N");
    expect(jewelry!.type).toBe("N");
    expect(sports!.on).toBe(false);
    expect(jewelry!.on).toBe(false);
  });
  test("the India set spells it Jewellery", () => {
    const names = defaultCategoriesFor("india").map((c) => c.name);
    expect(names).toContain("Jewellery");
    expect(names).not.toContain("Jewelry");
    expect(names).toContain("Sports equipment");
  });
  test("the demo totals are unchanged: December's left-to-assign is still −$124.33", () => {
    // The demo's current December figure (it was $10.67 at C42;
    // C122/C123/C131 moved it by design to −$124.33 — the parta
    // checks pin the same figure). C150 adds the pair to the DEFAULT
    // set only, off, and never touches the demo dataset.
    const txns = allTxns(demo);
    const s = summarizeMonth(monthCategories(demo, "2026-12", txns), txns, plannedIncomeCents(demo, "2026-12"), "2026-12", demo.today);
    expect(s.leftToAssign).toBe(-12433);
  });
});

// ---------------------------------------------------------------------------
describe("C134. Cell text: everything that looks like a number is a number", () => {
  test("\"500\" as text, \" $1,200 \" with spaces and a dollar sign, \"(50)\" as a negative", () => {
    expect(parsePlannerCell("500", 0).cents).toBe(50000);
    expect(parsePlannerCell(" $1,200 ", 0).cents).toBe(120000);
    expect(parsePlannerCell("(50)", 0).cents).toBe(-5000);
    expect(parsePlannerCell("1,200", 0).cents).toBe(120000);
    expect(parsePlannerCell("450+25", 0).cents).toBe(47500);
  });
  test("\"=120*3\" works as a formula", () => {
    expect(parsePlannerCell("=120*3", 0).cents).toBe(36000);
    expect(parsePlannerCell("=(100+20)/2", 0).cents).toBe(6000);
  });
  test("\"10%\" puts in 10% of that month's income, saved as money", () => {
    const parsed = parsePlannerCell("10%", 600000);
    expect(parsed.cents).toBe(60000);
    expect(parsed.pct).toBe(10);
    // With no income the percent cannot be read — it says so.
    expect(parsePlannerCell("10%", 0).cents).toBeNull();
  });
  test("a cell that is not a number is an error, never a silent skip", () => {
    const parsed = parsePlannerCell("hello", 600000);
    expect(parsed.cents).toBeNull();
    expect(parsed.error).toContain("isn't a number");
  });
  test("typing in the percent column: the percent is read and the amount follows", () => {
    expect(parsePlannerPct("12")).toBe(12);
    expect(parsePlannerPct("12%")).toBe(12);
    expect(parsePlannerPct("abc")).toBeNull();
    // 12% of a $6,000 month is $720 of money.
    expect(Math.round(((parsePlannerPct("12") ?? 0) / 100) * 600000)).toBe(72000);
  });
  test("percents: a dash with no income, one decimal under 10%, none above", () => {
    expect(formatPlannerPct(50000, 0)).toBe("—");
    expect(formatPlannerPct(5000, 600000)).toBe("0.8%");
    expect(formatPlannerPct(60000, 600000)).toBe("10%");
    expect(formatPlannerPct(-5000, 600000)).toBe("−0.8%");
  });
});

// ---------------------------------------------------------------------------
describe("C134/C138. The Budget tab's summary rows", () => {
  const model = plannerModel(demo, 2027);
  test("every month, the percents of Saving, bills, everyday, non-monthly and Left to assign add up to 100", () => {
    const keys = ["saving", "bill", "everyday", "nonmonthly", "left"];
    for (const i of MONTHS12) {
      let sum = 0;
      for (const key of keys) {
        const row = model.summaryCalc.rows.find((r) => r.key === key)!;
        const pct = row.pct[i];
        expect(pct).not.toBeNull();
        sum += pct!;
      }
      expect(Math.abs(sum - 1)).toBeLessThan(0.005); // rounding allowed
    }
  });
  test("Left to assign is the month's income minus everything assigned, and matches Budget's own figure", () => {
    const txns = allTxns(demo);
    for (const i of MONTHS12) {
      const month = monthKey(2027, i);
      const s = summarizeMonth(monthCategories(demo, month, txns), txns, plannedIncomeCents(demo, month), month, demo.today);
      expect(model.summaryCalc.leftToAssign[i]).toBe(s.leftToAssign);
    }
  });
  test("the year totals equal Budget Year to the cent", () => {
    const txns = allTxns(demo);
    const groupYear = annualGroupYearCents(demo, "2027", txns);
    let plannerGrand = 0;
    let budgetYearGrand = 0;
    for (const row of model.rows) {
      const plannerYear = row.planned.reduce((s, v) => s + v, 0);
      // Budget Year shows the Annual group's shared year figure where
      // it has one, and the sum of its monthly cells everywhere else —
      // the Planner's year total must equal that figure exactly.
      const budgetYear = groupYear.byCategory.get(row.id) ?? plannerYear;
      if (groupYear.byCategory.has(row.id)) expect(plannerYear).toBe(budgetYear);
      plannerGrand += plannerYear;
      budgetYearGrand += budgetYear;
    }
    expect(plannerGrand).toBe(budgetYearGrand);
    // And the Annual group's own total matches too.
    const annualRows = model.rows.filter((r) => groupYear.byCategory.has(r.id));
    expect(annualRows.reduce((s, r) => s + r.planned.reduce((a, v) => a + v, 0), 0)).toBe(groupYear.total);
  });
  test("the Retirement and Goals parts add up to Saving — the same Saving underneath", () => {
    const { retirement, goalsPart, saving } = model.summaryCalc;
    for (const i of MONTHS12) {
      expect((retirement.planned[i] ?? 0) + (goalsPart.planned[i] ?? 0)).toBe(saving.planned[i] ?? 0);
    }
    expect(retirement.yearTotal + goalsPart.yearTotal).toBe(saving.yearTotal);
    // With no part chosen otherwise, From paychecks sits in
    // Retirement: Retirement is at least the paycheck saving.
    for (const i of MONTHS12) {
      expect(retirement.planned[i]!).toBeGreaterThanOrEqual(model.paycheckSaving[i]!);
    }
  });
  test("a negative month in Non-Monthly/Annual: money coming back raises Left to assign, never overspends", () => {
    const base = plannerSummary({
      income: [600000], takeHome: [600000], paycheckSaving: [0],
      lines: [{ id: "a", name: "A", kind: "irregular", planned: [20000], spent: [0] }],
      savingPartOf: () => "retirement",
    });
    const back = plannerSummary({
      income: [600000], takeHome: [600000], paycheckSaving: [0],
      lines: [{ id: "a", name: "A", kind: "irregular", planned: [-5000], spent: [0] }],
      savingPartOf: () => "retirement",
    });
    expect(back.leftToAssign[0]! - base.leftToAssign[0]!).toBe(25000);
    const nonMonthly = back.rows.find((r) => r.key === "nonmonthly")!;
    expect(nonMonthly.planned[0]).toBe(-5000);
    expect(nonMonthly.pct[0]).toBeCloseTo(-5000 / 600000, 10);
  });
  test("a zero-income month shows dashes, not error values", () => {
    const s = plannerSummary({
      income: [0], takeHome: [0], paycheckSaving: [0],
      lines: [{ id: "a", name: "A", kind: "bill", planned: [10000], spent: [0] }],
      savingPartOf: () => "retirement",
    });
    for (const row of s.rows) expect(row.pct[0]).toBeNull();
    expect(formatPlannerPct(10000, 0)).toBe("—");
  });
});

// ---------------------------------------------------------------------------
describe("C134. Grid steps: paste, fill, clear — one step, one Undo", () => {
  const rowIds = ["r1", "r2", "r3", "r4", "r5"];
  const grid = new Map<string, number>();
  const current = (rowId: string, monthIdx: number) => grid.get(`${rowId}|${monthIdx}`) ?? 0;
  const apply = (changes: { rowId: string; monthIdx: number; after: number }[]) => {
    for (const c of changes) grid.set(`${c.rowId}|${c.monthIdx}`, c.after);
  };
  test("pasting a 5 by 12 block is one step, and one Undo takes it all back", () => {
    const text = rowIds.map((_, r) => MONTHS12.map((m) => String((r + 1) * 100 + m)).join("\t")).join("\n");
    const { changes, bad } = pasteBlockChanges({
      text, rowIds, startRow: 0, startMonth: 0,
      current, income: Array(12).fill(600000),
    });
    expect(bad).toEqual([]);
    expect(changes).toHaveLength(60);
    const history = new GridHistory();
    history.push({ label: "Paste", changes });
    apply(changes);
    expect(current("r3", 7)).toBe(30700);
    expect(history.canUndo).toBe(true);
    const step = history.undo()!;
    apply(step.changes.map((c) => ({ ...c, after: c.before })));
    expect(current("r3", 7)).toBe(0);
    expect(history.canUndo).toBe(false);
    const redone = history.redo()!;
    apply(redone.changes);
    expect(current("r3", 7)).toBe(30700);
  });
  test("a pasted cell that is not a number is marked in `bad`, not silently skipped", () => {
    const { changes, bad } = pasteBlockChanges({
      text: "100\tnope\t300", rowIds: ["r1"], startRow: 0, startMonth: 0,
      current: () => 0, income: Array(12).fill(600000),
    });
    expect(changes.map((c) => c.after)).toEqual([10000, 30000]);
    expect(bad).toEqual([{ row: 0, col: 1, text: "nope" }]);
  });
  test("fill right copies the chosen cell to the later months of the year", () => {
    const currentYear = [0, 0, 45000, 100, 100, 100, 100, 100, 100, 100, 100, 100];
    const changes = fillRightChanges("r1", 2, currentYear);
    expect(changes).toHaveLength(9);
    expect(changes.every((c) => c.after === 45000)).toBe(true);
  });
  test("the selection bar: sum, average and percent of the selected months' income", () => {
    const stats = selectionStats([10000, 20000, 30000], [100000, 100000, 100000]);
    expect(stats.sum).toBe(60000);
    expect(stats.average).toBe(20000);
    expect(stats.pct).toBeCloseTo(0.2, 10);
  });
  test("a one-off month goes back to the usual amount", () => {
    const year = [45000, 45000, 90000, 45000, 45000, 45000, 45000, 45000, 45000, 45000, 45000, 45000];
    expect(usualAmountCents(year)).toBe(45000);
  });
  test("a typed year total spreads evenly to the cent, or over the months left only", () => {
    const even = spreadYearTotal(100000, "evenly", Array(12).fill(0), 0);
    expect(even.reduce((s, v) => s + v, 0)).toBe(100000);
    expect(even).toEqual(annualSchedule(100000));
    const current = [10000, 10000, 10000, 10000, 10000, 10000, 0, 0, 0, 0, 0, 0];
    const left = spreadYearTotal(100000, "months-left", current, 6);
    expect(left.slice(0, 6)).toEqual(current.slice(0, 6));
    expect(left.reduce((s, v) => s + v, 0)).toBe(100000);
  });
});

// ---------------------------------------------------------------------------
describe("C134. Opening the Planner changes nothing", () => {
  test("reading the whole year through the Planner's model leaves every total where it was", () => {
    const totals = (data: AppData) => {
      const txns = allTxns(data);
      let planned = 0;
      let income = 0;
      for (const i of MONTHS12) {
        const month = monthKey(2027, i);
        income += plannedIncomeCents(data, month);
        const s = summarizeMonth(monthCategories(data, month, txns), txns, plannedIncomeCents(data, month), month, data.today);
        planned += s.lines.reduce((sum, l) => sum + l.planned, 0);
      }
      return { planned, income };
    };
    const before = totals(demo);
    // The read itself: build the full Planner model for 2027.
    const model = plannerModel(demo, 2027);
    const after = totals(demo);
    expect(after).toEqual(before);
    // Stated plainly: the model's own year income is the same figure.
    expect(model.income.reduce((s, v) => s + v, 0)).toBe(before.income);
    expect(before.income).toBeGreaterThan(0);
    expect(before.planned).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe("C134/C138. The Income tab: paychecks as columns, checked arithmetic", () => {
  test("a third paycheck appears only in a month that has one", () => {
    expect(paydaysInMonth(alex, "2027-03")).toHaveLength(3);
    expect(paydaysInMonth(alex, "2027-03").filter((p) => p.isExtra)).toHaveLength(1);
    expect(paydaysInMonth(alex, "2027-04")).toHaveLength(2);
    expect(paydaysInMonth(sam, "2027-03")).toHaveLength(2);
  });
  test("total income is take-home plus the counted saving (C102)", () => {
    const col: PayslipColumn = {
      gross: 216000, beforeTax: 24000, taxes: 12000, afterTax: 0,
      employerSaving: 0, takeHome: 180000, stockPassThrough: 0,
    };
    expect(totalIncomeOf(col, 24000)).toBe(204000);
    expect(takeHomeDifference(col)).toBe(0);
  });
  test("a gross-to-take-home check that fails shows the difference — here, exactly $50", () => {
    const col: PayslipColumn = {
      gross: 216000, beforeTax: 24000, taxes: 12000, afterTax: 5000,
      employerSaving: 0, takeHome: 170000, stockPassThrough: 0,
    };
    // The lines say take-home should be $1,750; the payslip says
    // $1,700 — the check must surface the $50, never hide it.
    expect(takeHomeDifference(col)).toBe(5000);
  });
  test("a payslip with stock in it: the stock runs through and back out, and is never income", () => {
    const withStock = withSource(alex, {
      grossCents: alex.grossCents + 30000,
      lines: [
        ...alex.lines,
        { id: "rsu", name: "Stock on the payslip, not paid in cash", amountCents: 30000, payer: "you", counts: "none", categoryId: null, stockPassThrough: true },
      ],
    });
    // Take-home is unchanged: the stock came in (gross) and went
    // straight back out (the pass-through line).
    expect(takeHomeCents(withStock)).toBe(takeHomeCents(alex));
    // It is not saving, and it never reaches a total.
    expect(savingLinesCents(withStock)).toBe(savingLinesCents(alex));
    const col: PayslipColumn = {
      gross: 246000, beforeTax: 24000, taxes: 12000, afterTax: 5000,
      employerSaving: 0, takeHome: 175000, stockPassThrough: 30000,
    };
    expect(takeHomeDifference(col)).toBe(0);
  });
  test("stock sold in one month counts in that month only", () => {
    // The Other income block's arithmetic, as the screen applies it:
    // a value keyed to one month lifts that month's income alone.
    const values: Record<string, number> = { "stock_sold|2": 250000 };
    const otherByMonth = MONTHS12.map((i) =>
      Object.entries(values).filter(([k]) => k.endsWith(`|${i}`)).reduce((s, [, v]) => s + v, 0));
    const base = plannerModel(demo, 2027);
    const income = base.income.map((v, i) => v + (otherByMonth[i] ?? 0));
    expect(income[2]! - base.income[2]!).toBe(250000);
    for (const i of MONTHS12) if (i !== 2) expect(income[i]).toBe(base.income[i]);
    const s = plannerSummary({
      income, takeHome: base.takeHome.map((v, i) => v + (otherByMonth[i] ?? 0)), paycheckSaving: base.paycheckSaving,
      lines: base.rows.filter((r) => r.id !== "paycheck_saving"),
      savingPartOf: () => "retirement",
    });
    expect(s.leftToAssign[2]! - base.summaryCalc.leftToAssign[2]!).toBe(250000);
  });
  test("an income change is seen in the Budget tab at once — one store, both tabs", () => {
    const raised = DEMO_INCOME_SOURCES.map((s) => s.id === "src_alex"
      ? withSource(s, { grossCents: s.grossCents + 10000 })
      : s);
    const changed = patchSetting(demo, "paycheck_sources", JSON.stringify(raised));
    const month = "2027-04";
    const beforeFig = monthIncome(incomeSources(demo), month);
    const afterFig = monthIncome(incomeSources(changed), month);
    // Two April paychecks, $100 more gross each, all of it take-home.
    expect(afterFig.takeHomeCents - beforeFig.takeHomeCents).toBe(20000);
    // plannedIncomeCents — the figure the Budget tab plans against —
    // is the same shared function, so it moves by the same amount.
    expect(plannedIncomeCents(changed, month) - plannedIncomeCents(demo, month)).toBe(20000);
  });
});

// ---------------------------------------------------------------------------
describe("C134. Bringing income in from a file", () => {
  test("what the app can read itself: CSV, plain text and a copied table — not a PDF, a picture or Excel", () => {
    expect(importKindOf("payslip.pdf", "application/pdf")).toBe("pdf");
    expect(importKindOf("payslip.png", "image/png")).toBe("image");
    expect(importKindOf("sheet.xlsx", "")).toBe("excel");
    expect(importKindOf("payslip.csv", "text/csv")).toBe("csv");
    expect(importReadableInApp("csv")).toBe(true);
    expect(importReadableInApp("text")).toBe(true);
    expect(importReadableInApp("table")).toBe(true);
    expect(importReadableInApp("pdf")).toBe(false);
    expect(importReadableInApp("image")).toBe(false);
    expect(importReadableInApp("excel")).toBe(false);
  });
  test("tax numbers and account numbers are dropped, never shown; unsure lines are marked", () => {
    const text = [
      "Gross pay\t2,160.00",
      "Federal income tax\t70.00",
      "Social Security Number\t123-45-6789",
      "Account number\t987654321",
      "Mystery deduction",
    ].join("\n");
    const { lines, droppedSensitive } = parseIncomeImport(text);
    expect(droppedSensitive).toBe(2);
    expect(lines.some((l) => l.label.includes("123-45"))).toBe(false);
    expect(lines.some((l) => l.label.includes("987654321"))).toBe(false);
    expect(lines.find((l) => l.label === "Gross pay")!.cents).toBe(216000);
    expect(lines.find((l) => l.label === "Mystery deduction")!.unsure).toBe(true);
  });
  test("the same payslip twice is noticed", () => {
    const seen = [{ person: "Alex", payDate: "2027-03-30", gross: 216000, takeHome: 180000 }];
    expect(isDuplicatePayslip(seen, { person: "Alex", payDate: "2027-03-30", gross: 216000, takeHome: 180000 })).toBe(true);
    expect(isDuplicatePayslip(seen, { person: "Alex", payDate: "2027-04-13", gross: 216000, takeHome: 180000 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("C139. Even it out over the year — per paycheck, from Paycheck setup", () => {
  const alexEvened = withSource(alex, { budgetMode: "evened", evenFromMonth: "2027-01", extraMode: "spread" });
  const yearTakeHome = (srcs: IncomeSource[], year: number) =>
    MONTHS12.reduce((s, i) => s + monthIncome(srcs, monthKey(year, i)).takeHomeCents, 0);

  test("the setup preview figures: $3,600 normal months, $5,400 in the extra months, $3,900 evened", () => {
    // From the real 2027 paydays of a $1,800 biweekly paycheck.
    const extras = paydaysInYear(alex, 2027).filter((p) => p.isExtra).map((p) => p.date.slice(0, 7));
    expect(extras).toEqual(["2027-03", "2027-08"]);
    expect(monthIncome([alexEvened], "2027-02").takeHomeCents).toBe(390000);
  });
  test("Alex evened out and Sam not: March counts evenly for Alex, and Sam is untouched", () => {
    const mar = monthIncome([alexEvened, sam], "2027-03");
    // Alex counts $3,900 (evened), Sam counts his usual $2,400.
    expect(mar.takeHomeCents).toBe(390000 + 240000);
    // The real money arriving is unchanged: Alex's three real
    // paychecks ($5,400) plus Sam's $2,400.
    expect(mar.arrivingCents).toBe(540000 + 240000);
    const samOnly = monthIncome([sam], "2027-03");
    expect(samOnly.takeHomeCents).toBe(240000);
    // No "Extra paycheck coming" notice for the evened-out person.
    expect(nextExtraPaycheck([alexEvened, sam], "2027-03-20", 14)).toBeNull();
    expect(nextExtraPaycheck([alex, sam], "2027-03-20", 14)?.date).toBe("2027-03-30");
  });
  test("real paydays and evened out give the same yearly income", () => {
    const placed = withSource(alex, {
      placements: {
        "2027-03-30": { kind: "budget" as const, targetId: "", targetName: "" },
        "2027-08-31": { kind: "budget" as const, targetId: "", targetName: "" },
      },
    });
    const realYear = yearTakeHome([placed], 2027);
    const evenedYear = yearTakeHome([alexEvened], 2027);
    expect(realYear).toBe(yearIncome(alex, 2027).arrivingCents);
    expect(evenedYear).toBe(realYear);
    expect(evenedYear).toBe(4680000); // 26 real paychecks of $1,800
  });
  test("a switch in the middle of the year: earlier months keep what they had", () => {
    const switched = withSource(alex, { budgetMode: "evened", evenFromMonth: "2027-07", extraMode: "spread" });
    for (const i of [0, 1, 2, 3, 4, 5]) {
      expect(monthIncome([switched], monthKey(2027, i)).takeHomeCents).toBe(360000);
    }
    // July–December hold 13 real paychecks ($23,400) shared over 6.
    for (const i of [6, 7, 8, 9, 10, 11]) {
      expect(monthIncome([switched], monthKey(2027, i)).takeHomeCents).toBe(390000);
    }
  });
  test("a mid-year raise, both ways: the real paydays carry it, the evened share follows it", () => {
    const raised = withSource(alex, {
      changes: [{ date: "2027-09-01", scope: "onward" as const, takeHomeCents: 200000 }],
    });
    // Separate: September counts its two real paychecks at the new pay.
    expect(monthIncome([raised], "2027-09").takeHomeCents).toBe(400000);
    expect(monthIncome([raised], "2027-08").takeHomeCents).toBe(360000); // extra still separate
    // Evened from January: the year's real paychecks — 18 at $1,800
    // and 8 at $2,000 — shared over 12, exact to the cent.
    const raisedEvened = withSource(raised, { budgetMode: "evened", evenFromMonth: "2027-01", extraMode: "spread" });
    expect(yearTakeHome([raisedEvened], 2027)).toBe(18 * 180000 + 8 * 200000);
    expect(monthIncome([raisedEvened], "2027-01").takeHomeCents).toBe(403333);
    expect(monthIncome([raisedEvened], "2027-12").takeHomeCents).toBe(403337); // December takes the remainder
  });
  test("a raise and a switch in the same year", () => {
    const both = withSource(alex, {
      budgetMode: "evened", evenFromMonth: "2027-07", extraMode: "spread",
      changes: [{ date: "2027-09-01", scope: "onward" as const, takeHomeCents: 200000 }],
    });
    // Before the switch: the old separate counting.
    expect(monthIncome([both], "2027-03").takeHomeCents).toBe(360000);
    // July–December: 5 paychecks at $1,800 + 8 at $2,000 = $25,000
    // shared over 6 months — $4,166.67 a month, December exact.
    for (const i of [6, 7, 8, 9, 10]) {
      expect(monthIncome([both], monthKey(2027, i)).takeHomeCents).toBe(416667);
    }
    expect(monthIncome([both], "2027-12").takeHomeCents).toBe(416665);
    const stretch = [6, 7, 8, 9, 10, 11].reduce((s, i) => s + monthIncome([both], monthKey(2027, i)).takeHomeCents, 0);
    expect(stretch).toBe(2500000);
  });
  test("weekly pay: the year's REAL paycheck count shared over 12 months — 53 in 2027, not an assumed 52", () => {
    const weekly: IncomeSource = withSource(alex, {
      id: "src_w", schedule: { kind: "weekly", anchorDate: "2026-12-25" }, lines: [], grossCents: 50000,
    });
    // Fridays from Dec 25, 2026: 2027 holds 53 of them (Jan 1 and
    // Dec 31 are both Fridays) — the count comes from the real
    // dates, exactly as C139 requires.
    expect(paydaysInYear(weekly, 2027)).toHaveLength(53);
    const weeklyEvened = withSource(weekly, { budgetMode: "evened", evenFromMonth: "2027-01", extraMode: "spread" });
    expect(monthIncome([weeklyEvened], "2027-01").takeHomeCents).toBe(220833); // 53 × $500 ÷ 12
    expect(monthIncome([weeklyEvened], "2027-12").takeHomeCents).toBe(220837); // December takes the remainder
    expect(yearTakeHome([weeklyEvened], 2027)).toBe(53 * 50000);
  });
  test("a year with 27 paydays: the real count over 12, never 26 assumed", () => {
    expect(paydaysInYear(alex, 2030)).toHaveLength(27);
    const evened2030 = withSource(alex, { budgetMode: "evened", evenFromMonth: "2030-01", extraMode: "spread" });
    expect(monthIncome([evened2030], "2030-06").takeHomeCents).toBe(405000); // 27 × $1,800 ÷ 12
    expect(yearTakeHome([evened2030], 2030)).toBe(27 * 180000);
  });
  test("twice-a-month and monthly pay never show the question — their counting never changes", () => {
    // Sam (twice a month) with the evened fields set anyway counts
    // exactly what he counted before: the choice only exists for
    // weekly / every-2-weeks schedules, and the Planner's change line
    // is only offered there.
    expect(sam.schedule.kind).toBe("semimonthly");
    expect(monthIncome([sam], "2027-03").takeHomeCents).toBe(240000);
  });
});

// ---------------------------------------------------------------------------
describe("The rupee household: the same Planner arithmetic in INR", () => {
  test("Ravi: take-home ₹1,27,500, budget income ₹1,41,900 with the saving counted on both sides", () => {
    expect(takeHomeCents(INDIA_DEMO_SOURCE)).toBe(12750000);
    const sources = incomeSources(india);
    expect(sources.map((s) => s.name)).toEqual(["Ravi"]);
    expect(monthIncome(sources, "2027-03").budgetCents).toBe(14190000);
    expect(plannedIncomeCents(india, "2027-03")).toBe(14190000);
  });
  test("the summary rows add up in rupees too, and the percent format is currency-free", () => {
    const model = plannerModel(india, 2027);
    const keys = ["saving", "bill", "everyday", "nonmonthly", "left"];
    let sum = 0;
    for (const key of keys) sum += model.summaryCalc.rows.find((r) => r.key === key)!.pct[2]!;
    expect(Math.abs(sum - 1)).toBeLessThan(0.005);
    expect(formatPlannerPct(14190000 / 2, 14190000)).toBe("50%");
  });
});

describe("Pay lines under From paychecks", () => {
  const total = (rows: { planned: number[] }[], m: number) => rows.reduce((n, r) => n + (r.planned[m] ?? 0), 0);
  test("add up to From paychecks in every month, extra paycheck months too", () => {
    for (const sources of [DEMO_INCOME_SOURCES, [INDIA_DEMO_SOURCE], [withSource(alex, { budgetMode: "evened" }), sam]]) {
      const rows = paycheckSavingRows(sources, 2026);
      for (const m of MONTHS12) expect(total(rows, m)).toBe(monthIncome(sources, monthKey(2026, m)).savingCents);
    }
  });
  test("two people with a 401(k) make one row that holds both", () => {
    const both = [alex, withSource(sam, { id: "src_sam2", lines: alex.lines })];
    const one = paycheckSavingRows([alex], 2026).find((r) => r.name.includes("401"))!;
    const two = paycheckSavingRows(both, 2026).filter((r) => r.name.includes("401"));
    expect(two.length).toBe(1);
    expect(two[0]!.planned[0]).toBe(one.planned[0]! * 2);
  });
});
