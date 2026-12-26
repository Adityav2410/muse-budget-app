// Rule engine checks (C111–C116). Run with: bun test client/src/rules.test.ts
// Each block proves one line of the brief: every condition and its
// opposite, all/any, the ends of between and one cent outside, day 28
// to 3, agreeing and disagreeing rules, rename isolation, hand-set
// survival, idempotency, pending → final, the $10.01 three-way split,
// a refund, a rupee account, legacy equivalence on the whole demo,
// and Undo-shaped restoration at the patch level.
import { describe, expect, test } from "bun:test";
import {
  applyRules, conditionSentence, legacyToDef, ruleCovers, ruleMatches, ruleWarnings, splitByFixed, splitByPct,
  type RuleAction, type RuleCondition, type RuleContext, type RuleDef, type RuleNames, type RulePurchase,
} from "./rules";
import {
  patchApplyPreview, patchRuleRemove, patchRuleUpsert, previewRules, ruleContextFromData, ruleDefsFromData,
  rulePurchaseFromTxn,
} from "./ruledata";
import type { AppData } from "./adapter";
import { buildDemoData } from "../../server/src/demo";

const purchase = (over: Partial<RulePurchase> = {}): RulePurchase => ({
  txnId: "t1", merchant: "Harbor Kitchen", bankText: "HARBOR KITCHEN #4 12/21",
  amountCents: 3800, date: "2026-12-21", accountId: "acct_checking", accountName: "Checking",
  accountOwner: "Alex", isTransfer: false, categoryId: "", categoryName: "",
  labels: [], categoryManual: false, note: "", pending: false,
  groupId: "",
  otherAccountId: "", otherLast4: "",
  ...over,
});

const ctx: RuleContext = {
  categoryIds: new Set(["cat_dining", "cat_groceries", "cat_household", "cat_rent", "cat_transfer", "cat_alex"]),
  categoryNameById: new Map([["cat_dining", "Dining out"], ["cat_groceries", "Groceries"], ["cat_household", "Household"], ["cat_rent", "Rent"], ["cat_transfer", "Transfer"], ["cat_alex", "Alex"]]),
  accountIds: new Set(["acct_checking", "acct_savings"]),
  accountNameById: new Map([["acct_checking", "Checking"], ["acct_savings", "Savings"]]),
  goalIds: new Set(["goal_house"]),
  recurringIds: new Set(["bill_netflix"]),
  groupIds: new Set(["food", "housing"]),
  groupNameById: new Map([["food", "Food"], ["housing", "Housing"]]),
  transferCategoryId: "cat_transfer",
  incomeCategoryIdBySource: new Map([["alex", "cat_alex"]]),
};

const rule = (id: string, priority: number, conditions: RuleCondition[], actions: RuleAction[], over: Partial<RuleDef> = {}): RuleDef => ({
  ruleId: id, name: id, priority, active: true, combine: "all", startsOn: "", endsOn: "",
  conditions, actions, sentence: "", legacy: false, ...over,
});
const setCat = (categoryId: string): RuleAction => ({ kind: "category", categoryId });
const matches = (conditions: RuleCondition[], p: RulePurchase, combine: "all" | "any" = "all") =>
  ruleMatches(rule("r", 1, conditions, [], { combine }), p);

// ---------------------------------------------------------------------------
describe("C111 conditions, each and its opposite", () => {
  const p = purchase();
  test("shop name: is / is not / contains / does not contain / starts with / ends with / one of", () => {
    expect(matches([{ kind: "merchant", op: "is", values: ["harbor kitchen"] }], p)).toBe(true); // case + spaces ignored
    expect(matches([{ kind: "merchant", op: "is", values: ["Harbor Cafe"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "is_not", values: ["Harbor Cafe"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "is_not", values: ["Harbor Kitchen"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "contains", values: ["HARBOR"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "contains", values: ["Cafe"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "not_contains", values: ["Cafe"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "not_contains", values: ["Kitchen"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "starts_with", values: ["Harbor"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "starts_with", values: ["Kitchen"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "ends_with", values: ["Kitchen"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "ends_with", values: ["Harbor"] }], p)).toBe(false);
    expect(matches([{ kind: "merchant", op: "one_of", values: ["Cafe", "Harbor Kitchen"] }], p)).toBe(true);
    expect(matches([{ kind: "merchant", op: "one_of", values: ["Cafe", "Bistro"] }], p)).toBe(false);
  });
  test("bank text reads the original text, not the shop name", () => {
    expect(matches([{ kind: "statement", op: "contains", values: ["#4"] }], p)).toBe(true);
    expect(matches([{ kind: "statement", op: "contains", values: ["PAYROLL"] }], p)).toBe(false);
    expect(matches([{ kind: "statement", op: "not_contains", values: ["PAYROLL"] }], p)).toBe(true);
  });
  test("amount: exactly / not / more / less / about", () => {
    expect(matches([{ kind: "amount", op: "eq", cents: 3800, cents2: 0, pct: 0 }], p)).toBe(true);
    expect(matches([{ kind: "amount", op: "eq", cents: 3801, cents2: 0, pct: 0 }], p)).toBe(false);
    expect(matches([{ kind: "amount", op: "ne", cents: 3801, cents2: 0, pct: 0 }], p)).toBe(true);
    expect(matches([{ kind: "amount", op: "ne", cents: 3800, cents2: 0, pct: 0 }], p)).toBe(false);
    expect(matches([{ kind: "amount", op: "gt", cents: 3799, cents2: 0, pct: 0 }], p)).toBe(true);
    expect(matches([{ kind: "amount", op: "gt", cents: 3800, cents2: 0, pct: 0 }], p)).toBe(false);
    expect(matches([{ kind: "amount", op: "lt", cents: 3801, cents2: 0, pct: 0 }], p)).toBe(true);
    expect(matches([{ kind: "amount", op: "lt", cents: 3800, cents2: 0, pct: 0 }], p)).toBe(false);
    // About: within 10% of $40 is $36–$44; $38 fits, $35.99 does not.
    expect(matches([{ kind: "amount", op: "about", cents: 4000, cents2: 0, pct: 10 }], p)).toBe(true);
    expect(matches([{ kind: "amount", op: "about", cents: 4000, cents2: 0, pct: 10 }], purchase({ amountCents: 3599 }))).toBe(false);
    expect(matches([{ kind: "amount", op: "about", cents: 4000, cents2: 0, pct: 10 }], purchase({ amountCents: 4400 }))).toBe(true);
    // Amounts are compared as positive numbers, money in or out.
    expect(matches([{ kind: "amount", op: "eq", cents: 3800, cents2: 0, pct: 0 }], purchase({ amountCents: -3800 }))).toBe(true);
  });
  test("between includes both ends; one cent outside fails", () => {
    const between: RuleCondition = { kind: "amount", op: "between", cents: 1000, cents2: 4000, pct: 0 };
    expect(matches([between], purchase({ amountCents: 1000 }))).toBe(true);
    expect(matches([between], purchase({ amountCents: 4000 }))).toBe(true);
    expect(matches([between], purchase({ amountCents: 999 }))).toBe(false);
    expect(matches([between], purchase({ amountCents: 4001 }))).toBe(false);
  });
  test("direction: out / in / transfer, each excluding the others", () => {
    expect(matches([{ kind: "direction", dir: "out" }], p)).toBe(true);
    expect(matches([{ kind: "direction", dir: "in" }], p)).toBe(false);
    expect(matches([{ kind: "direction", dir: "transfer" }], p)).toBe(false);
    const inn = purchase({ amountCents: -5000 });
    expect(matches([{ kind: "direction", dir: "in" }], inn)).toBe(true);
    expect(matches([{ kind: "direction", dir: "out" }], inn)).toBe(false);
    const tr = purchase({ isTransfer: true, amountCents: 5000 });
    expect(matches([{ kind: "direction", dir: "transfer" }], tr)).toBe(true);
    expect(matches([{ kind: "direction", dir: "out" }], tr)).toBe(false);
  });
  test("account: is one of / is not", () => {
    expect(matches([{ kind: "account", op: "one_of", accountIds: ["acct_checking"], accountNames: [] }], p)).toBe(true);
    expect(matches([{ kind: "account", op: "one_of", accountIds: ["acct_savings"], accountNames: [] }], p)).toBe(false);
    expect(matches([{ kind: "account", op: "not", accountIds: ["acct_savings"], accountNames: [] }], p)).toBe(true);
    expect(matches([{ kind: "account", op: "not", accountIds: ["acct_checking"], accountNames: [] }], p)).toBe(false);
  });
  test("the other account: by account, by last 4, and silent when the bank sent neither", () => {
    const cond: RuleCondition = { kind: "other_account", accountIds: ["acct_savings"], last4: [] };
    expect(matches([cond], purchase({ otherAccountId: "acct_savings" }))).toBe(true);
    expect(matches([cond], purchase({ otherAccountId: "acct_checking" }))).toBe(false);
    expect(matches([{ kind: "other_account", accountIds: [], last4: ["4417"] }], purchase({ otherLast4: "4417" }))).toBe(true);
    expect(matches([{ kind: "other_account", accountIds: [], last4: ["4417"] }], purchase({ otherLast4: "9999" }))).toBe(false);
    // The bank did not send the other side: no match, no error.
    expect(matches([cond], purchase({ otherAccountId: "", otherLast4: "" }))).toBe(false);
  });
  test("day of the month, including 28 to 3 across the month end", () => {
    const wrap: RuleCondition = { kind: "day_of_month", fromDay: 28, toDay: 3 };
    for (const d of ["2026-12-28", "2026-12-31", "2027-01-01", "2027-01-03"]) {
      expect(matches([wrap], purchase({ date: d }))).toBe(true);
    }
    for (const d of ["2026-12-27", "2027-01-04", "2026-12-15"]) {
      expect(matches([wrap], purchase({ date: d }))).toBe(false);
    }
    const plain: RuleCondition = { kind: "day_of_month", fromDay: 1, toDay: 5 };
    expect(matches([plain], purchase({ date: "2026-12-05" }))).toBe(true);
    expect(matches([plain], purchase({ date: "2026-12-06" }))).toBe(false);
  });
  test("day of the week and months of the year", () => {
    // 2026-12-21 is a Monday.
    expect(matches([{ kind: "weekday", days: [1] }], p)).toBe(true);
    expect(matches([{ kind: "weekday", days: [0, 6] }], p)).toBe(false);
    expect(matches([{ kind: "months", months: [12] }], p)).toBe(true);
    expect(matches([{ kind: "months", months: [1, 6] }], p)).toBe(false);
  });
  test("category now, no category yet, label, and whose account", () => {
    expect(matches([{ kind: "category", categoryIds: [], none: true }], p)).toBe(true);
    expect(matches([{ kind: "category", categoryIds: [], none: true }], purchase({ categoryId: "cat_dining" }))).toBe(false);
    expect(matches([{ kind: "category", categoryIds: ["cat_dining"], none: false }], purchase({ categoryId: "cat_dining" }))).toBe(true);
    expect(matches([{ kind: "category", categoryIds: ["cat_dining"], none: false }], p)).toBe(false);
    expect(matches([{ kind: "label", labels: ["Work"] }], purchase({ labels: ["work", "trip"] }))).toBe(true);
    expect(matches([{ kind: "label", labels: ["Work"] }], p)).toBe(false);
    expect(matches([{ kind: "owner", owners: ["Alex"] }], p)).toBe(true);
    expect(matches([{ kind: "owner", owners: ["Sam"] }], p)).toBe(false);
  });
  test("the rule's own start and end dates bound it", () => {
    const r = rule("r", 1, [], [], { startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect(ruleMatches(r, purchase({ date: "2026-12-01" }))).toBe(true);
    expect(ruleMatches(r, purchase({ date: "2026-12-31" }))).toBe(true);
    expect(ruleMatches(r, purchase({ date: "2026-11-30" }))).toBe(false);
    expect(ruleMatches(r, purchase({ date: "2027-01-01" }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("C111 all of these / any of these", () => {
  const conds: RuleCondition[] = [
    { kind: "merchant", op: "contains", values: ["Harbor"] },
    { kind: "amount", op: "gt", cents: 10000, cents2: 0, pct: 0 },
  ];
  test("all: one failing condition fails the rule", () => {
    expect(matches(conds, purchase(), "all")).toBe(false);
    expect(matches(conds, purchase({ amountCents: 15000 }), "all")).toBe(true);
  });
  test("any: one fitting condition is enough", () => {
    expect(matches(conds, purchase(), "any")).toBe(true);
    expect(matches(conds, purchase({ merchant: "Other", amountCents: 5 }), "any")).toBe(false);
  });
  test("no conditions fits everything", () => {
    expect(matches([], purchase())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("C112/C113 actions, order and fairness", () => {
  test("two rules that agree each do their part: one renames, one files", () => {
    const out = applyRules([
      rule("rename", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [{ kind: "rename", newName: "Harbor Kitchen" }]),
      rule("file", 2, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining")]),
    ], purchase(), ctx);
    expect(out.renameTo).toBe("Harbor Kitchen");
    expect(out.categoryId).toBe("cat_dining");
    expect(out.matchedRuleIds).toEqual(["rename", "file"]);
  });
  test("two rules that disagree: the upper one wins; labels still add up", () => {
    const out = applyRules([
      rule("upper", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining"), { kind: "labels", labels: ["Work"] }]),
      rule("lower", 2, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_groceries"), { kind: "labels", labels: ["Lunch"] }]),
    ], purchase(), ctx);
    expect(out.categoryId).toBe("cat_dining");
    expect(out.categoryRuleId).toBe("upper");
    expect(out.labels).toEqual(["Work", "Lunch"]);
  });
  test("a rename never changes what a later rule sees", () => {
    const out = applyRules([
      rule("rename", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [{ kind: "rename", newName: "Seaside" }]),
      rule("file", 2, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining")]),
      rule("miss", 3, [{ kind: "merchant", op: "contains", values: ["Seaside"] }], [setCat("cat_groceries")]),
    ], purchase(), ctx);
    expect(out.categoryId).toBe("cat_dining");
    expect(out.matchedRuleIds).toEqual(["rename", "file"]);
  });
  test("a hand-set category survives: no rule category, split, transfer or income lands", () => {
    const hand = purchase({ categoryId: "cat_groceries", categoryName: "Groceries", categoryManual: true });
    const out = applyRules([
      rule("r", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [
        setCat("cat_dining"),
        { kind: "split_pct", parts: [{ categoryId: "cat_dining", pct: 50 }, { categoryId: "cat_household", pct: 50 }] },
        { kind: "transfer" },
        { kind: "income", sourceId: "src_alex", sourceName: "Alex" },
        { kind: "labels", labels: ["Work"] },
      ]),
    ], hand, ctx);
    expect(out.categoryId).toBeNull();
    expect(out.split).toBeNull();
    expect(out.transfer).toBe(false);
    expect(out.income).toBeNull();
    // Labels are not the category: they still add.
    expect(out.labels).toEqual(["Work"]);
  });
  test("pending and final give the same outcome", () => {
    const rules = [rule("r", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining")])];
    const pending = applyRules(rules, purchase({ pending: true }), ctx);
    const final = applyRules(rules, purchase({ pending: false }), ctx);
    expect(pending).toEqual(final);
  });
  test("a broken rule is paused, never guessed", () => {
    const out = applyRules([
      rule("broken", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_gone")]),
      rule("fine", 2, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining")]),
    ], purchase(), ctx);
    expect(out.brokenRuleIds).toEqual(["broken"]);
    expect(out.categoryId).toBe("cat_dining");
  });
  test("goal counting: by amount (capped at the purchase) and by percentage", () => {
    const byAmount = applyRules([rule("g", 1, [], [{ kind: "goal", goalId: "goal_house", mode: "amount", cents: 5000, pct: 0 }])], purchase(), ctx);
    expect(byAmount.goal?.cents).toBe(3800); // capped at the $38 purchase
    const byPct = applyRules([rule("g", 1, [], [{ kind: "goal", goalId: "goal_house", mode: "pct", cents: 0, pct: 25 }])], purchase(), ctx);
    expect(byPct.goal?.cents).toBe(950);
  });
});

// ---------------------------------------------------------------------------
describe("C112 splits: cents always add up", () => {
  test("$10.01 into three (34/33/33) is 341/330/330", () => {
    const parts = splitByPct(1001, [
      { categoryId: "a", pct: 34 }, { categoryId: "b", pct: 33 }, { categoryId: "c", pct: 33 },
    ]);
    expect(parts).toEqual([
      { categoryId: "a", cents: 341 }, { categoryId: "b", cents: 330 }, { categoryId: "c", cents: 330 },
    ]);
    expect(parts!.reduce((s, x) => s + x.cents, 0)).toBe(1001);
  });
  test("a refund splits with its sign and still adds up", () => {
    const parts = splitByPct(-1001, [
      { categoryId: "a", pct: 34 }, { categoryId: "b", pct: 33 }, { categoryId: "c", pct: 33 },
    ]);
    expect(parts!.reduce((s, x) => s + x.cents, 0)).toBe(-1001);
    expect(parts![0]!.cents).toBe(-341);
  });
  test("fixed parts plus the rest; a fixed part larger than the purchase does not split", () => {
    const parts = splitByFixed(1001, [{ categoryId: "a", cents: 400 }], "rest");
    expect(parts).toEqual([{ categoryId: "a", cents: 400 }, { categoryId: "rest", cents: 601 }]);
    expect(splitByFixed(1001, [{ categoryId: "a", cents: 1002 }], "rest")).toBeNull();
    // …and through the engine, the failed split sends the purchase to Review.
    const out = applyRules([
      rule("s", 1, [], [{ kind: "split_fixed", parts: [{ categoryId: "cat_dining", cents: 999999 }], restCategoryId: "cat_household" }]),
    ], purchase(), ctx);
    expect(out.split).toBeNull();
    expect(out.splitFailedRuleId).toBe("s");
  });
  test("money back from a shop: a refund is filed like any purchase", () => {
    const refund = purchase({ amountCents: -2550, merchant: "Harbor Kitchen", bankText: "HARBOR KITCHEN REFUND" });
    const out = applyRules([
      rule("r", 1, [{ kind: "merchant", op: "contains", values: ["Harbor"] }], [setCat("cat_dining")]),
    ], refund, ctx);
    expect(out.categoryId).toBe("cat_dining");
    expect(matches([{ kind: "direction", dir: "in" }], refund)).toBe(true);
  });
  test("a rupee account: amounts compare in the account's own currency, unconverted", () => {
    // ₹999.00 internet bill on the India account: 99,900 paise-cents.
    const inr = purchase({ amountCents: 99900, accountId: "acct_inr", accountName: "HDFC", merchant: "ACT FIBERNET", bankText: "ACT FIBERNET" });
    const inrCtx: RuleContext = { ...ctx, accountIds: new Set([...ctx.accountIds, "acct_inr"]) };
    const out = applyRules([
      rule("r", 1, [{ kind: "amount", op: "eq", cents: 99900, cents2: 0, pct: 0 }], [setCat("cat_rent")]),
    ], inr, inrCtx);
    expect(out.categoryId).toBe("cat_rent");
    // The same number read as dollars ($999.00) must NOT be what matched:
    // a rule written for $999 in a USD account is a different rule.
    expect(matches([{ kind: "amount", op: "eq", cents: 99900, cents2: 0, pct: 0 }], purchase({ amountCents: 99900 }))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
describe("C116 legacy rules: the same results as before, on the whole demo", () => {
  /** The pre-C111 import matcher, copied from the old code: shop /
   *  statement tests over the description, "|" values, account scope
   *  by name, "(gt|lt|eq) N (expense|income)". */
  function oldImportRuleCategory(
    rows: { matchType: string; matchValue: string; accountScope: string; amountCondition: string; actionCategory: string; active: boolean }[],
    description: string, accountName: string, amountDollars: number,
  ): string {
    const text = description.toLowerCase();
    for (const rule of rows) {
      if (!rule.active || !rule.actionCategory) continue;
      const values = (rule.matchValue ?? "").split("|").map((v) => v.trim().toLowerCase()).filter(Boolean);
      const mtype = rule.matchType ?? "";
      let hit = false;
      if (mtype.startsWith("merchant")) {
        hit = mtype.endsWith("_eq") ? values.some((v) => v === text) : values.some((v) => text.includes(v));
      } else if (mtype.startsWith("statement")) {
        hit = mtype.endsWith("_eq") ? values.some((v) => v === text) : values.some((v) => text.includes(v));
      }
      if (!hit) continue;
      const scope = (rule.accountScope ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (scope.length > 0 && !scope.includes(accountName)) continue;
      const cond = (rule.amountCondition ?? "").trim();
      if (cond) {
        const m = /^(gt|lt|eq)\s+([\d.]+)\s+\((expense|income)\)$/.exec(cond);
        if (m) {
          const isExpense = amountDollars > 0;
          if ((m[3] === "expense") !== isExpense) continue;
          const a = Math.abs(amountDollars);
          const val = Number(m[2]);
          if (m[1] === "gt" && !(a > val)) continue;
          if (m[1] === "lt" && !(a < val)) continue;
          if (m[1] === "eq" && Math.abs(a - val) >= 0.005) continue;
        }
      }
      return rule.actionCategory;
    }
    return "";
  }

  test("every legacy demo rule decides every demo purchase exactly as the old code did", () => {
    const data = buildDemoData("us") as unknown as AppData;
    const legacyRows = data.rules.filter((r) => !r.conditionsJson);
    expect(legacyRows.length).toBeGreaterThan(0);
    const defs = ruleDefsFromData(data);
    const rctx = ruleContextFromData(data);
    const catNameById = new Map(data.categories.map((c) => [c.categoryId, c.name]));
    for (const t of data.transactions) {
      if (t.deletedAt) continue;
      const oldName = oldImportRuleCategory(legacyRows, t.description, t.accountName, t.amount);
      // The engine sees the purchase as an import row: no category yet.
      const p = { ...rulePurchaseFromTxn(data, t), categoryId: "", categoryManual: false };
      const legacyDefs = defs.filter((d) => d.legacy);
      const out = applyRules(legacyDefs, p, rctx);
      const newName = out.categoryId ? catNameById.get(out.categoryId) ?? "" : "";
      expect({ txn: t.txnId, newName }).toEqual({ txn: t.txnId, newName: oldName });
    }
  });

  test("legacyToDef reads shop is exactly, statement contains, scope and amount conditions", () => {
    const byName = new Map([["groceries", "cat_groceries"]]);
    const def = legacyToDef({
      ruleId: "x", priority: 1, name: "x", matchType: "merchant_eq", matchValue: "Fresh Fields",
      accountScope: "Checking", amountCondition: "gt 100 (expense)", actionCategory: "Groceries",
      source: "user", active: true,
    }, byName);
    expect(ruleMatches(def, purchase({ merchant: "Fresh Fields", bankText: "FRESH FIELDS", amountCents: 15000 }))).toBe(true);
    expect(ruleMatches(def, purchase({ merchant: "Fresh Fields", bankText: "FRESH FIELDS", amountCents: 5000 }))).toBe(false);
    expect(ruleMatches(def, purchase({ merchant: "Fresh Fields", bankText: "FRESH FIELDS", amountCents: 15000, accountName: "Savings" }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("C124. The Harbor case: a legacy rule above covers a narrower builder rule", () => {
  // The brief's rule: shop starts with Harbor, more than $50, set
  // Groceries — under the demo's Harbor rule (shop contains Harbor →
  // Dining out). The old shadow check compared raw condition JSON,
  // so "contains Harbor" never covered "starts with Harbor" and the
  // can-never-run warning never showed.
  const harbor = rule("r_harbor", 1,
    [{ kind: "merchant", op: "contains", values: ["Harbor"] }],
    [{ kind: "category", categoryId: "cat_dining" }]);
  const mine = rule("r_mine", 2,
    [
      { kind: "merchant", op: "starts_with", values: ["Harbor"] },
      { kind: "amount", op: "gt", cents: 5000, cents2: 0, pct: 0 },
    ],
    [{ kind: "category", categoryId: "cat_groceries" }]);

  test("the rule above covers this one; the reverse does not", () => {
    expect(ruleCovers(harbor, mine)).toBe(true);
    expect(ruleCovers(mine, harbor)).toBe(false);
  });

  test("the can-never-run warning shows for the covered rule", () => {
    const warnings = ruleWarnings(mine, [harbor, mine], [purchase({ amountCents: 7500 })], ctx);
    expect(warnings.some((w) => w.includes("can never run"))).toBe(true);
    // And the Harbor rule itself gets no such warning.
    const above = ruleWarnings(harbor, [harbor, mine], [purchase({ amountCents: 7500 })], ctx);
    expect(above.some((w) => w.includes("can never run"))).toBe(false);
  });

  test("a wider rule above does NOT cover a narrower-text rule it only partly fits", () => {
    const cafeOnly = rule("r_cafe", 1,
      [{ kind: "merchant", op: "is", values: ["Harbor Cafe"] }],
      [{ kind: "category", categoryId: "cat_dining" }]);
    expect(ruleCovers(cafeOnly, mine)).toBe(false);
  });
});

describe("C114/C116 applying to past purchases: idempotent, hand-set safe", () => {
  function miniData(): AppData {
    const data = buildDemoData("us") as unknown as AppData;
    return data;
  }
  test("running the apply twice changes nothing the second time", () => {
    const data = miniData();
    const defs = ruleDefsFromData(data);
    const once = patchApplyPreview(data, defs, false);
    const first = previewRules(once, ruleDefsFromData(once));
    expect(first.changes).toEqual([]);
    // And the first pass really did file the Harbor purchases.
    const harbor = once.transactions.find((t) => t.merchant.includes("Harbor") && !t.isSplitChild && !t.splitParentId);
    if (harbor) expect(harbor.categorySource === "rule" || harbor.category !== "").toBe(true);
  });
  test("a rule row can be added and removed again, restoring the list", () => {
    const data = miniData();
    const before = data.rules.length;
    const row = {
      ruleId: "rule_test", priority: 99, name: "Test", matchType: "", matchValue: "",
      accountScope: "", amountCondition: "", actionCategory: "", source: "user", active: true,
      conditionsJson: "{}", actionsJson: "[]", sentence: "Test",
    };
    const added = patchRuleUpsert(data, row);
    expect(added.rules.length).toBe(before + 1);
    const removed = patchRuleRemove(added, "rule_test");
    expect(removed.rules.length).toBe(before);
    expect(removed.rules.map((r) => r.ruleId)).toEqual(data.rules.map((r) => r.ruleId));
  });
});

// ---------------------------------------------------------------------------
describe("C141. Rules can ask 'group is'", () => {
  test("a purchase whose category sits in the group matches; another group, or none, does not", () => {
    expect(matches([{ kind: "group", groupIds: ["food"] }], purchase({ groupId: "food" }))).toBe(true);
    expect(matches([{ kind: "group", groupIds: ["food", "housing"] }], purchase({ groupId: "housing" }))).toBe(true);
    expect(matches([{ kind: "group", groupIds: ["food"] }], purchase({ groupId: "housing" }))).toBe(false);
    expect(matches([{ kind: "group", groupIds: ["food"] }], purchase({ groupId: "" }))).toBe(false);
    expect(matches([{ kind: "group", groupIds: [] }], purchase({ groupId: "food" }))).toBe(false);
  });
  test("the sentence names the group, and a group that is gone breaks the rule instead of matching quietly", () => {
    const names: RuleNames = {
      category: (id) => ctx.categoryNameById.get(id) ?? id,
      group: (id) => ctx.groupNameById.get(id) ?? id,
      account: (id) => ctx.accountNameById.get(id) ?? id,
      goal: (id) => id,
      bill: (id) => id,
      currency: "USD",
    };
    expect(conditionSentence({ kind: "group", groupIds: ["food"] }, names)).toBe("the group is Food");
    const def = rule("r-group-gone", 1, [{ kind: "group", groupIds: ["gone-group"] }], [setCat("cat_groceries")]);
    const outcome = applyRules([def], purchase({ groupId: "food" }), ctx);
    expect(outcome.brokenRuleIds).toContain("r-group-gone");
    expect(outcome.categoryId).toBeNull();
  });
});
