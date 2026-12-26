// Optimistic patches for the shared dataset (C15). A save applies its
// patch to the cached data the moment Save is tapped — before the server
// answers — so the screen changes at once. If the action then fails,
// useAct puts the untouched copy back and says so. Each patch mirrors
// what the server action itself will land, so when the refetch arrives
// it settles onto the same figures.
import { annualInfoOf, basePlannedCents, netMovesCents, type AppData } from "./adapter";
import {
  applyItemRemove, applyItemSave, itemsTotalCents, itemsYearlyTotalCents, toItem, toServerItem,
  totalAfterItemChange, type ItemValues,
} from "./items";

type Data = AppData;
const dollars = (cents: number) => cents / 100;

/** setPlan: scope "month" sets that month's override; "onwards" sets the
 *  monthly amount for that month and every month after (and clears the
 *  overrides it supersedes). Mirrors adapter.basePlannedCents' read. */
export function patchSetPlan(data: Data, args: { categoryId: string; month: string; cents: number; scope: "month" | "onwards" }): Data {
  let found = false;
  const planLines = data.planLines.map((l) => {
    if (l.categoryId !== args.categoryId) return l;
    if (args.scope === "month") {
      if (l.month !== args.month) return l;
      found = true;
      return { ...l, override: dollars(args.cents) };
    }
    if (l.month < args.month) return l;
    if (l.month === args.month) found = true;
    return { ...l, monthly: dollars(args.cents), override: null };
  });
  if (!found) {
    planLines.push({
      month: args.month, categoryId: args.categoryId, line: "", section: "",
      monthly: dollars(args.cents), override: args.scope === "month" ? dollars(args.cents) : null,
    });
  }
  return { ...data, planLines };
}

/** moveBudget: the moves land as applied BUDGET_MOVES rows for the month. */
export function patchMoves(data: Data, month: string, moves: { from: string; to: string; cents: number }[]): Data {
  const stamp = Date.now();
  const added = moves.map((mv, i) => ({
    moveId: `local-${stamp}-${i}`, createdAt: new Date(stamp).toISOString(), effectiveMonth: month,
    fromCategory: mv.from, toCategory: mv.to, amount: dollars(mv.cents), moveType: "move",
    reason: "", requestedBy: "", status: "applied", reversesMoveId: "",
  }));
  return { ...data, moves: [...data.moves, ...added] };
}

/** saveCategory for an Annual category: the yearly amount is the stored
 *  truth when entered by year; annualType/dueMonth ride along, and so do
 *  the C75 fields when the caller changes them — entryBasis (how the
 *  amount was entered) and the paid-once set-aside (setAsideCents a
 *  number = the person's own amount, "auto" = back to automatic). */
export function patchAnnualCategory(data: Data, args: {
  id: string; yearlyCents: number; annualType: "once" | "through"; dueMonth: number | null;
  entryBasis?: "year" | "month"; setAside?: number | "auto";
}): Data {
  return {
    ...data,
    categories: data.categories.map((c) => (c.categoryId === args.id
      ? {
          ...c,
          yearlyAmount: dollars(args.yearlyCents), annualType: args.annualType, dueMonth: args.annualType === "once" ? args.dueMonth : null,
          ...(args.entryBasis ? { entryBasis: args.entryBasis } : {}),
          ...(args.setAside === "auto" ? { setAsideMonthly: null } : typeof args.setAside === "number" ? { setAsideMonthly: dollars(args.setAside) } : {}),
        }
      : c)),
  };
}

/** categorize: the chosen purchases get the category, and their open
 *  review items close. */
export function patchCategorize(data: Data, txnIds: string[], categoryId: string): Data {
  const cat = data.categories.find((c) => c.categoryId === categoryId);
  const ids = new Set(txnIds);
  return {
    ...data,
    transactions: data.transactions.map((t) => (ids.has(t.txnId)
      ? { ...t, categoryId, category: cat?.name ?? t.category, needsReview: false, reviewReason: "" }
      : t)),
    reviewItems: data.reviewItems.map((r) => (ids.has(r.txnId) && r.status === "open" ? { ...r, status: "resolved" } : r)),
  };
}

/** One transaction's own fields: note, tags, excluded flag. */
export function patchTxn(data: Data, txnId: string, fields: Partial<{ note: string; tags: string; excludeFromReports: boolean }>): Data {
  return {
    ...data,
    transactions: data.transactions.map((t) => (t.txnId === txnId ? { ...t, ...fields } : t)),
  };
}

/** saveItem / removeItem (C41): the list changes at once — the pure
 *  month splits from items.ts — and the category's total follows the
 *  total rules through the same patches the other edits use: patchSetPlan
 *  for a monthly category (the stored amount under the moves, so the
 *  shown total lands where the rules put it), the yearly amount for an
 *  Annual category. Mirrors itemChangeCore on the server. */
export function patchItemChange(data: Data, args: {
  change: "save" | "remove";
  itemId: string;
  categoryId: string;
  values?: ItemValues;
  month: string;
  scope: "month" | "onwards";
}): Data {
  const items = (data.items ?? []).map(toItem);
  const cat = data.categories.find((c) => c.categoryId === args.categoryId);
  // A month-entered Annual category's total lives in its plan lines, so
  // its items follow the monthly total rules, not the yearly ones (C75).
  const isAnnual = cat ? annualInfoOf(cat) != null && cat.entryBasis !== "month" : false;
  const year = args.month.slice(0, 4);
  const totalOf = (list: typeof items) => (isAnnual
    ? itemsYearlyTotalCents(list, args.categoryId, year)
    : itemsTotalCents(list, args.categoryId, args.month));
  const before = totalOf(items);
  const next = args.change === "remove"
    ? applyItemRemove(items, { itemId: args.itemId, month: args.month, scope: args.scope })
    : applyItemSave(items, { itemId: args.itemId, categoryId: args.categoryId, values: args.values!, month: args.month, scope: args.scope });
  const after = totalOf(next);
  const changeKind: "add" | "edit" | "remove" = args.change === "remove"
    ? "remove"
    : items.some((i) => i.itemId === args.itemId) ? "edit" : "add";
  let out: Data = { ...data, items: next.map(toServerItem) };
  if (isAnnual && cat) {
    const total = Math.round((cat.yearlyAmount ?? 0) * 100);
    const newTotal = totalAfterItemChange({ totalCents: total, itemsBeforeCents: before, itemsAfterCents: after, change: changeKind });
    if (newTotal !== total) {
      out = {
        ...out,
        categories: out.categories.map((c) => (c.categoryId === cat.categoryId ? { ...c, yearlyAmount: dollars(newTotal) } : c)),
      };
    }
  } else {
    const base = basePlannedCents(data, args.categoryId, args.month);
    const moves = netMovesCents(data, args.categoryId, args.month);
    const newDisplayed = totalAfterItemChange({ totalCents: base + moves, itemsBeforeCents: before, itemsAfterCents: after, change: changeKind });
    const newBase = newDisplayed - moves;
    if (newBase !== base) {
      out = patchSetPlan(out, { categoryId: args.categoryId, month: args.month, cents: newBase, scope: args.scope });
    }
  }
  return out;
}

/** saveCategory with no id — a NEW category (C124): the row appears
 *  at once with a local id, and a monthly amount lands as plan lines
 *  for every month the budget already has (the refetch, or in the
 *  demo the reload, replaces the local row with the server's). A
 *  year-entered Annual category stores its yearly amount instead —
 *  its months derive from it, exactly as the server stores it. This
 *  is what makes "Add" in Non-Monthly/Annual and "Add category" on
 *  Budget work in the demo: before it, those saves had no local
 *  picture of themselves and the demo refused them with nothing on
 *  screen but a toast at the bottom. */
export function patchNewCategory(data: Data, args: {
  name: string;
  kind: string;
  group?: string;
  /** C141: the new category's group id (what it is about). */
  groupId?: string;
  monthlyCents?: number;
  yearlyCents?: number;
  annualType?: "once" | "through";
  dueMonth?: number | null;
  entryBasis?: "year" | "month";
}): Data {
  const stamp = Date.now();
  const categoryId = `local-cat-${stamp}`;
  const isAnnual = args.yearlyCents != null && args.annualType != null;
  const cat = {
    categoryId, name: args.name, grp: args.group ?? (isAnnual ? "Annual" : ""), type: "expense",
    kind: args.kind, rollover: false, excludeFromBudget: false, active: true,
    budgetType: "monthly",
    baseMonthlyAmount: isAnnual ? dollars(Math.round(args.yearlyCents! / 12)) : dollars(args.monthlyCents ?? 0),
    annualAmount: null, sortOrder: data.categories.length + 1,
    rolloverStartMonth: "", rolloverOpening: 0, icon: "",
    yearlyAmount: isAnnual ? dollars(args.yearlyCents!) : null,
    annualType: isAnnual ? args.annualType! : "",
    dueMonth: isAnnual && args.annualType === "once" ? (args.dueMonth ?? null) : null,
    entryBasis: isAnnual ? (args.entryBasis ?? "year") : "",
    setAsideMonthly: null, currency: "", groupId: args.groupId ?? "",
  } as Data["categories"][number];
  let out: Data = { ...data, categories: [...data.categories, cat] };
  if (!isAnnual && args.monthlyCents != null) {
    const months = [...new Set(data.planLines.map((l) => l.month))].sort();
    out = {
      ...out,
      planLines: [
        ...out.planLines,
        ...months.map((month) => ({
          month, categoryId, line: args.name, section: "",
          monthly: dollars(args.monthlyCents!), override: null,
        })),
      ],
    };
  }
  return out;
}

/** C141: a category's own fields, changed at once — its group (a move
 *  between groups changes no money, only the bucket the category's
 *  lines are summed into), its type (kind), its name, or its on/off
 *  switch. A rename also renames the name-based uses, mirroring the
 *  server's renameCategoryUses: rules' action_category, the learned
 *  shops' default category, and recurring rows' category name.
 *  Everything keyed by the hidden category id — transactions, items,
 *  plan lines, moves, history — follows on its own. */
export function patchCategoryFields(data: Data, id: string, fields: Partial<{
  name: string; kind: string; groupId: string; active: boolean; rollover: boolean;
}>): Data {
  const cat = data.categories.find((c) => c.categoryId === id);
  if (!cat) return data;
  const renamed = fields.name != null && fields.name !== cat.name;
  let out: Data = {
    ...data,
    categories: data.categories.map((c) => (c.categoryId === id ? {
      ...c,
      ...(fields.name != null ? { name: fields.name } : {}),
      ...(fields.kind != null ? { kind: fields.kind } : {}),
      ...(fields.groupId != null ? { groupId: fields.groupId } : {}),
      ...(fields.active != null ? { active: fields.active } : {}),
      ...(fields.rollover != null ? { rollover: fields.rollover } : {}),
    } : c)),
  };
  if (renamed) {
    const oldName = cat.name;
    const newName = fields.name!;
    out = {
      ...out,
      rules: out.rules.map((r) => (r.actionCategory === oldName ? { ...r, actionCategory: newName } : r)),
      merchants: out.merchants.map((m) => (m.defaultCategory === oldName ? { ...m, defaultCategory: newName } : m)),
      recurring: out.recurring.map((r) => (r.category === oldName ? { ...r, category: newName } : r)),
    };
  }
  return out;
}

/** C141: merge one category into another, mirroring the server's
 *  mergeCategories: every purchase moves to the surviving category,
 *  plan lines relink by id (a year the survivor already has a line in
 *  keeps its own line — reported as skipped there, left pointing at
 *  the retired category here too), the name-based uses take the
 *  survivor's name, rule JSON that names the old id by id is
 *  re-pointed at the survivor, items follow, and the old category is
 *  switched off, never deleted — so Undo (the demo's snapshot) and the
 *  history both keep it. */
export function patchMergeCategories(data: Data, fromId: string, intoId: string): Data {
  const from = data.categories.find((c) => c.categoryId === fromId);
  const into = data.categories.find((c) => c.categoryId === intoId);
  if (!from || !into || fromId === intoId) return data;
  const intoYears = new Set(data.planLines.filter((l) => l.categoryId === intoId).map((l) => l.month.slice(0, 4)));
  const swapJsonIds = (json: string): string => {
    if (!json || !json.includes(fromId)) return json;
    try {
      const walk = (x: unknown): unknown => {
        if (x === fromId) return intoId;
        if (Array.isArray(x)) return x.map(walk);
        if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
        return x;
      };
      return JSON.stringify(walk(JSON.parse(json)));
    } catch { return json; }
  };
  return {
    ...data,
    categories: data.categories.map((c) => (c.categoryId === fromId ? { ...c, active: false } : c)),
    transactions: data.transactions.map((t) => (t.categoryId === fromId
      ? { ...t, categoryId: intoId, category: into.name, grp: into.grp }
      : t)),
    planLines: data.planLines.map((l) => (l.categoryId === fromId && !intoYears.has(l.month.slice(0, 4))
      ? { ...l, categoryId: intoId }
      : l)),
    items: (data.items ?? []).map((i) => (i.categoryId === fromId ? { ...i, categoryId: intoId } : i)),
    rules: data.rules.map((r) => ({
      ...r,
      actionCategory: r.actionCategory === from.name ? into.name : r.actionCategory,
      conditionsJson: swapJsonIds(r.conditionsJson),
      actionsJson: swapJsonIds(r.actionsJson),
    })),
    merchants: data.merchants.map((m) => (m.defaultCategory === from.name ? { ...m, defaultCategory: into.name } : m)),
    recurring: data.recurring.map((r) => (r.categoryId === fromId || r.category === from.name
      ? { ...r, categoryId: intoId, category: into.name }
      : r)),
  };
}

/** A settings value, changed at once (the dismissed bill-ask list
 *  rides on settings). */
export function patchSetting(data: Data, key: string, value: string): Data {
  return { ...data, settings: { ...data.settings, [key]: value } };
}

/** C119a: a rate fixed by hand, at once — the month's earlier rows
 *  for the currency go, the hand-fixed row stands (the server's
 *  saveRate replaces the month's rows the same way, and rateFor
 *  reads the last row for a month). */
export function patchSaveRate(data: Data, args: { month: string; currency: string; rate: number }): Data {
  const kept = data.rates.filter((r) => !(r.month === args.month && r.currency.toUpperCase() === args.currency.toUpperCase()));
  return {
    ...data,
    rates: [...kept, { month: args.month, currency: args.currency.toUpperCase(), rate: args.rate, source: "By hand" }],
  };
}

/** C83: goal entries counting a transfer land at once — one per goal
 *  share, state "moved" (the money really did move), tied to the
 *  transfer so it can never be counted twice. */
export function patchTransferGoalCounts(data: Data, args: {
  txnId: string; accountId: string; date: string;
  shares: { goalId: string; cents: number }[];
}): Data {
  const added = args.shares.map((s, i) => ({
    entryId: `local-ge-${Date.now()}-${i}`, goalId: s.goalId, date: args.date,
    amount: dollars(s.cents), kind: "transfer", txnId: args.txnId, accountId: args.accountId,
    note: "", createdBy: "", state: "moved", matchTxnId: "",
  }));
  return { ...data, goalEntries: [...added, ...data.goalEntries] };
}

/** C83: undoing a transfer's goal counts takes its entries back out. */
export function patchTransferGoalUncount(data: Data, txnId: string): Data {
  return {
    ...data,
    goalEntries: data.goalEntries.filter((e) => e.txnId !== txnId && e.matchTxnId !== txnId),
  };
}

/** C85: "Leave as it is" — the review item closes and the purchase
 *  stops asking, keeping the category it has (none). */
export function patchReviewLeave(data: Data, itemId: string): Data {
  const item = data.reviewItems.find((r) => r.itemId === itemId);
  return {
    ...data,
    reviewItems: data.reviewItems.map((r) => (r.itemId === itemId ? { ...r, status: "resolved" } : r)),
    transactions: item
      ? data.transactions.map((t) => (t.txnId === item.txnId ? { ...t, needsReview: false, reviewReason: "" } : t))
      : data.transactions,
  };
}

/** C84: a found charge confirmed as a bill joins the tracked bills at
 *  once (mirrors what saveBill lands for a detected charge). */
export function patchDetectedBill(data: Data, args: {
  merchant: string; cents: number; dueDay: number; categoryId: string; accountId: string; nextDate: string;
  cadence?: string;
}): Data {
  const cat = data.categories.find((c) => c.categoryId === args.categoryId);
  const row = {
    recurringId: `local-bill-${Date.now()}`, merchant: args.merchant, accountId: args.accountId,
    category: cat?.name ?? "", categoryId: args.categoryId, cadence: args.cadence ?? "monthly",
    typicalAmount: dollars(args.cents), amountVariancePct: 0, lastDate: "",
    nextExpectedDate: args.nextDate, status: "active", isIncome: false,
    dueDay: args.dueDay, paidTxnId: "", paydayOverride: "",
  } as Data["recurring"][number];
  return { ...data, recurring: [...data.recurring, row] };
}

/** markBillPaid (C93): a hand tick — the bill reads paid for this
 *  cycle (paidTxnId + lastDate, exactly what the server lands), and
 *  the next due date does NOT move: only a payment matched to a bank
 *  purchase advances it, so the forecast keeps its due day. */
export function patchMarkBillPaid(data: Data, billId: string, today: string): Data {
  return {
    ...data,
    recurring: data.recurring.map((r) => (r.recurringId === billId
      ? { ...r, paidTxnId: `manual:${today}`, lastDate: today }
      : r)),
  };
}

/** saveGoal (C93): setting a goal lands at once. Editing changes the
 *  goal's own fields (and its account links when the caller says
 *  where the money sits); a goal with a linked saving category keeps
 *  its monthly amount in the plan, through patchSetPlan. A NEW goal
 *  with a monthly amount gets its own saving category and plan lines,
 *  like the server's create path (G2) — the goal appears in the list
 *  and its monthly amount in the budget in the same tap. */
export function patchSaveGoal(data: Data, args: {
  id: string; name: string; goalType: "save_up" | "pay_down"; targetCents: number;
  targetDate: string; monthlyCents: number | null; planCategoryId: string;
  spendingReducesProgress: boolean; debtAccountId: string; startingDebtCents: number | null;
  // C119b: the target's own currency; "" on an edit keeps the stored
  // code, on a create the server stamps the household's of the day.
  currency?: string;
  accounts?: { accountId: string; mode: "whole" | "part"; fixedCents?: number | null }[];
  today: string;
}): Data {
  const links = args.accounts
    ? args.accounts.map((a) => ({
        goalId: args.id, accountId: a.accountId, mode: a.mode,
        fixedAmount: a.fixedCents != null ? dollars(a.fixedCents) : null,
      }))
    : null;
  const existing = args.id ? data.goals.find((g) => g.goalId === args.id) : undefined;
  if (existing) {
    const planCategoryId = args.planCategoryId || existing.planCategoryId || "";
    let out: Data = {
      ...data,
      goals: data.goals.map((g) => (g.goalId === args.id
        ? {
            ...g,
            name: args.name, targetAmount: dollars(args.targetCents),
            targetDate: args.targetDate || null, goalType: args.goalType,
            spendingReducesProgress: args.spendingReducesProgress,
            debtAccountId: args.debtAccountId,
            startingDebt: args.startingDebtCents != null ? dollars(args.startingDebtCents) : g.startingDebt,
            planCategoryId,
            currency: args.currency ? args.currency.toUpperCase() : g.currency,
            monthlyPlanned: !planCategoryId && args.monthlyCents != null ? dollars(args.monthlyCents) : g.monthlyPlanned,
          }
        : g)),
      goalAccounts: links
        ? [...data.goalAccounts.filter((l) => l.goalId !== args.id), ...links]
        : data.goalAccounts,
    };
    if (planCategoryId && args.monthlyCents != null) {
      out = patchSetPlan(out, {
        categoryId: planCategoryId, month: args.today.slice(0, 7),
        cents: args.monthlyCents, scope: "onwards",
      });
    }
    return out;
  }
  // A new goal. The id is local; the refetch (or, in the demo, the
  // reload) replaces it with the server's row — or with nothing.
  const stamp = Date.now();
  const goalId = `local-goal-${stamp}`;
  let planCategoryId = args.planCategoryId;
  let out: Data = { ...data };
  if (args.monthlyCents != null && !planCategoryId) {
    planCategoryId = `local-cat-goal-${stamp}`;
    const months = [...new Set(data.planLines.map((l) => l.month))].sort();
    const cat = {
      categoryId: planCategoryId, name: args.name, grp: "Saving", type: "expense", kind: "saving",
      rollover: false, excludeFromBudget: false, active: true, budgetType: "monthly",
      baseMonthlyAmount: dollars(args.monthlyCents), annualAmount: null,
      sortOrder: data.categories.length + 1, rolloverStartMonth: "", rolloverOpening: 0, icon: "",
      yearlyAmount: null, annualType: "", dueMonth: null, entryBasis: "", setAsideMonthly: null,
    } as Data["categories"][number];
    out = {
      ...out,
      categories: [...out.categories, cat],
      planLines: [
        ...out.planLines,
        ...months.map((month) => ({
          month, categoryId: planCategoryId, line: args.name, section: "Saving",
          monthly: dollars(args.monthlyCents!), override: null,
        })),
      ],
    };
  }
  const goal = {
    goalId, name: args.name, targetAmount: dollars(args.targetCents),
    monthlyPlanned: planCategoryId ? null : (args.monthlyCents != null ? dollars(args.monthlyCents) : null),
    targetDate: args.targetDate || null, status: "active", notes: "", goalType: args.goalType,
    active: true, priority: 0, spendingReducesProgress: args.spendingReducesProgress,
    debtAccountId: args.debtAccountId,
    startingDebt: args.startingDebtCents != null ? dollars(args.startingDebtCents) : null,
    planCategoryId, refill: false, keepIn: "",
    currency: (args.currency ?? "").toUpperCase(),
  } as Data["goals"][number];
  return {
    ...out,
    goals: [...out.goals, goal],
    goalAccounts: links
      ? [...out.goalAccounts, ...links.map((l) => ({ ...l, goalId }))]
      : out.goalAccounts,
  };
}

/** setGoalStatus (C93): finishing or archiving a goal lands at once —
 *  the goal leaves the active list, as the server leaves it. */
export function patchGoalStatus(data: Data, goalId: string, status: "complete" | "archived"): Data {
  return {
    ...data,
    goals: data.goals.map((g) => (g.goalId === goalId
      ? { ...g, status, active: status === "complete" ? g.active : false }
      : g)),
  };
}

/** addGoalMoney (C93): one entry, exactly what the server appends —
 *  a transfer counted toward the goal is "moved" and tied to it; new
 *  money keeps the state the caller chose (set aside, or moved). */
export function patchAddGoalMoney(data: Data, args: {
  goalId: string; accountId: string; cents: number; sourceTxnId: string;
  date: string; state: "set_aside" | "moved";
}): Data {
  const entry = {
    entryId: `local-ge-${Date.now()}`, goalId: args.goalId, date: args.date,
    amount: dollars(args.cents), kind: args.sourceTxnId ? "transfer" : "contribution",
    txnId: args.sourceTxnId, accountId: args.accountId, note: "", createdBy: "",
    state: args.sourceTxnId ? "moved" : args.state, matchTxnId: "",
  } as Data["goalEntries"][number];
  return { ...data, goalEntries: [entry, ...data.goalEntries] };
}

/** useGoalMoney (C93): money out of a goal is a negative entry — a
 *  "spend" tied to the purchase it paid for (which then stops using
 *  the month's budget), or a "withdrawal" back to free money. */
export function patchUseGoalMoney(data: Data, args: {
  goalId: string; accountId: string; cents: number; purchaseTxnId: string; today: string;
}): Data {
  const entry = {
    entryId: `local-ge-${Date.now()}`, goalId: args.goalId, date: args.today,
    amount: -dollars(args.cents), kind: args.purchaseTxnId ? "spend" : "withdrawal",
    txnId: args.purchaseTxnId, accountId: args.accountId, note: "", createdBy: "",
    state: "moved", matchTxnId: "",
  } as Data["goalEntries"][number];
  return {
    ...data,
    goalEntries: [entry, ...data.goalEntries],
    transactions: args.purchaseTxnId
      ? data.transactions.map((t) => (t.txnId === args.purchaseTxnId ? { ...t, paidFromGoalId: args.goalId } : t))
      : data.transactions,
  };
}

/** markGoalEntryMoved (C93): a set-aside entry whose transfer arrived
 *  is marked moved, tied to that transfer. */
export function patchGoalEntryMoved(data: Data, entryId: string, txnId: string): Data {
  return {
    ...data,
    goalEntries: data.goalEntries.map((e) => (e.entryId === entryId
      ? { ...e, state: "moved", matchTxnId: txnId }
      : e)),
  };
}

/** C133 + C151: a recurring charge saved from the Bills form lands
 *  at once — new charge or edit — so in the demo it shows on
 *  Recurring, in the calendar and in the forecast until a reload,
 *  exactly like the server's saveBill. */
export function patchRecurringCharge(data: Data, args: {
  id: string; name: string; cents: number; dueDay: number | null;
  categoryId: string; accountId: string; cadence: string; nextDate: string;
}): Data {
  const cat = data.categories.find((c) => c.categoryId === args.categoryId);
  if (args.id) {
    return {
      ...data,
      recurring: data.recurring.map((r) => (r.recurringId === args.id
        ? {
            ...r, merchant: args.name, typicalAmount: dollars(args.cents), dueDay: args.dueDay,
            category: cat?.name ?? r.category, categoryId: args.categoryId || r.categoryId,
            accountId: args.accountId || r.accountId, cadence: args.cadence,
            nextExpectedDate: args.nextDate || r.nextExpectedDate,
          }
        : r)),
    };
  }
  const row = {
    recurringId: `local-bill-${Date.now()}`, merchant: args.name, accountId: args.accountId,
    category: cat?.name ?? "", categoryId: args.categoryId, cadence: args.cadence,
    typicalAmount: dollars(args.cents), amountVariancePct: 0, lastDate: "",
    nextExpectedDate: args.nextDate, status: "active", isIncome: false,
    dueDay: args.dueDay, paidTxnId: "", paydayOverride: "",
  } as Data["recurring"][number];
  return { ...data, recurring: [...data.recurring, row] };
}

/** C133: an account, a thing you own, or money you owe, added by
 *  hand — the row and its dated value lines land at once (what you
 *  paid is the first line when it is earlier). Mirrors
 *  createManualAccount. */
export function patchAddAccount(data: Data, args: {
  name: string; kind: string; acctType: string; country: string; currency: string;
  cents: number; asOf: string; owner: string; sharePct: number | null;
  loanLinkId: string; paidCents: number | null; paidDate: string; note: string;
  showInBudget: boolean; isDebt: boolean;
}): Data {
  const accountId = `local-acct-${Date.now()}`;
  const balance = (args.isDebt ? -Math.abs(args.cents) : args.cents) / 100;
  const account = {
    accountId, name: args.name, institution: "", last4: "", acctType: args.acctType,
    owner: args.owner, currentBalance: balance, balanceAsOf: args.asOf, balanceUpdatedAt: args.asOf,
    showInBudget: args.showInBudget, hideFromNetWorth: false, active: true,
    connectionStatus: "", creditLimit: null, apy: null,
    ingestionMode: "manual", flipSigns: false,
    currency: args.currency.toUpperCase(), kind: args.kind, sentBy: "by hand", counted: true,
    valueChangedAt: "", endsOn: "", interestPct: null, remindMonths: null, dueDay: null,
    country: args.country, sharePct: args.sharePct, loanLinkId: args.loanLinkId,
    endedOn: "", paidAmount: args.paidCents != null ? args.paidCents / 100 : null, paidDate: args.paidDate,
  } as Data["accounts"][number];
  const snaps: Data["balanceSnapshots"] = [];
  if (args.paidCents != null && args.paidDate && args.paidDate < args.asOf) {
    snaps.push({ date: args.paidDate, accountId, balance: (args.isDebt ? -Math.abs(args.paidCents) : args.paidCents) / 100, source: "manual", note: "What you paid" });
  }
  snaps.push({ date: args.asOf, accountId, balance, source: "manual", note: "" });
  return { ...data, accounts: [...data.accounts, account], balanceSnapshots: [...data.balanceSnapshots, ...snaps] };
}

/** C133: one dated value line. The same thing on the same date
 *  replaces that date's line; the current balance moves only when
 *  the new line is the latest one. Mirrors updateAccountBalance. */
export function patchUpdateValue(data: Data, args: { accountId: string; cents: number; date: string; note?: string }): Data {
  const account = data.accounts.find((a) => a.accountId === args.accountId);
  if (!account) return data;
  const kept = data.balanceSnapshots.filter((s) => !(s.accountId === args.accountId && s.date === args.date));
  const snaps = [...kept, { date: args.date, accountId: args.accountId, balance: args.cents / 100, source: "manual", note: args.note ?? "" }]
    .sort((a, b) => a.date.localeCompare(b.date));
  const isLatest = args.date >= (account.balanceAsOf || "");
  return {
    ...data,
    balanceSnapshots: snaps,
    accounts: isLatest
      ? data.accounts.map((a) => (a.accountId === args.accountId ? { ...a, currentBalance: args.cents / 100, balanceAsOf: args.date } : a))
      : data.accounts,
  };
}

/** C133: the bulk update — every filled-in box lands as one step
 *  (one patch, one Undo). Empty boxes are never sent here. */
export function patchBulkValues(data: Data, entries: { accountId: string; cents: number }[], date: string): Data {
  let out = data;
  for (const e of entries) out = patchUpdateValue(out, { accountId: e.accountId, cents: e.cents, date });
  return out;
}

/** C133: removing one dated line; the current balance falls back to
 *  the latest remaining line. */
export function patchRemoveSnapshot(data: Data, args: { accountId: string; date: string }): Data {
  const snaps = data.balanceSnapshots.filter((s) => !(s.accountId === args.accountId && s.date === args.date));
  const rest = snaps.filter((s) => s.accountId === args.accountId).sort((a, b) => a.date.localeCompare(b.date));
  const latest = rest[rest.length - 1];
  return {
    ...data,
    balanceSnapshots: snaps,
    accounts: latest
      ? data.accounts.map((a) => (a.accountId === args.accountId ? { ...a, currentBalance: latest.balance, balanceAsOf: latest.date } : a))
      : data.accounts,
  };
}

/** C133: sold or gone from a date ("" brings it back). */
export function patchSetEnded(data: Data, args: { accountId: string; endedOn: string }): Data {
  return {
    ...data,
    accounts: data.accounts.map((a) => (a.accountId === args.accountId ? { ...a, endedOn: args.endedOn } : a)),
  };
}

/** addTransaction: the new purchase appears at once with a local id; the
 *  refetch replaces it with the server's row. */
export function patchAddTxn(data: Data, args: {
  merchant: string; amountCents: number; direction: "spent" | "received"; date: string; accountId: string; categoryId: string;
}): Data {
  const account = data.accounts.find((a) => a.accountId === args.accountId);
  const cat = data.categories.find((c) => c.categoryId === args.categoryId);
  const amount = (args.direction === "received" ? -1 : 1) * (args.amountCents / 100);
  const row = {
    txnId: `local-${Date.now()}`, date: args.date, month: args.date.slice(0, 7),
    accountId: args.accountId, accountName: account?.name ?? "", merchant: args.merchant,
    description: args.merchant, amount, category: cat?.name ?? "", categoryId: args.categoryId,
    grp: cat?.grp ?? "", categorySource: "manual", isTransfer: false, transferPairId: "",
    excludeFromReports: false, needsReview: !args.categoryId, reviewReason: args.categoryId ? "" : "No category yet",
    note: "", source: "manual", sourceRef: "", splitParentId: "", isSplitChild: false,
    tags: "", reviewed: !!args.categoryId, pending: false, pendingSourceRef: "",
    paidFromGoalId: "", confirmedBy: "", importId: "", deletedAt: "",
  } as Data["transactions"][number];
  return { ...data, transactions: [row, ...data.transactions] };
}
