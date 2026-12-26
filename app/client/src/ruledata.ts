// Client plumbing for the rule engine (C111–C116): turns the app's
// dataset into the engine's purchases and context, computes the
// save-time preview, the "Why this category?" answer, broken-rule and
// usage figures for the list, and the optimistic patches the demo and
// the real save share. Everything decides through the ONE engine in
// rules.ts — the same function the server runs.
import type { AppData } from "./adapter";
import { convertCents, mainCurrencyOf } from "./adapter";
import { formatCcy } from "./currency";
import { toCents } from "./money";
import { groupIdOf, groupsOf } from "./groups";
import { sourcesFromSettings } from "./paychecks";
import {
  applyRules, defFromRow, last4InText, normText, ruleBrokenReason, ruleMatches, ruleSentence,
  type RuleContext, type RuleDef, type RuleNames, type RuleOutcome, type RulePurchase,
} from "./rules";

type TxnRow = AppData["transactions"][number];
type RuleRow = AppData["rules"][number];

export function ruleContextFromData(data: AppData): RuleContext {
  const incomeCategoryIdBySource = new Map<string, string>();
  for (const s of sourcesFromSettings(data.settings)) {
    const cat = data.categories.find((c) => normText(c.name) === normText(s.name));
    if (cat) incomeCategoryIdBySource.set(normText(s.name), cat.categoryId);
  }
  // Any income category also answers to its own name as a pay source.
  for (const c of data.categories) {
    if ((c.type === "income" || c.kind === "income") && !incomeCategoryIdBySource.has(normText(c.name))) {
      incomeCategoryIdBySource.set(normText(c.name), c.categoryId);
    }
  }
  const groups = groupsOf(data);
  return {
    categoryIds: new Set(data.categories.filter((c) => c.categoryId).map((c) => c.categoryId)),
    categoryNameById: new Map(data.categories.map((c) => [c.categoryId, c.name])),
    groupIds: new Set(groups.map((g) => g.id)),
    groupNameById: new Map(groups.map((g) => [g.id, g.name])),
    accountIds: new Set(data.accounts.map((a) => a.accountId)),
    accountNameById: new Map(data.accounts.map((a) => [a.accountId, a.name])),
    goalIds: new Set(data.goals.map((g) => g.goalId)),
    recurringIds: new Set(data.recurring.map((r) => r.recurringId)),
    transferCategoryId: data.categories.find((c) => c.type === "transfer" || c.kind === "transfer")?.categoryId ?? "",
    incomeCategoryIdBySource,
  };
}

export function ruleNamesFromData(data: AppData): RuleNames {
  const catName = new Map(data.categories.map((c) => [c.categoryId, c.name]));
  const acctName = new Map(data.accounts.map((a) => [a.accountId, a.name]));
  const goalName = new Map(data.goals.map((g) => [g.goalId, g.name]));
  const billName = new Map(data.recurring.map((r) => [r.recurringId, r.merchant]));
  const groupName = new Map(groupsOf(data).map((g) => [g.id, g.name]));
  return {
    category: (id) => catName.get(id) ?? "a category",
    group: (id) => groupName.get(id) ?? "a group",
    account: (id) => acctName.get(id) ?? "an account",
    goal: (id) => goalName.get(id) ?? "a goal",
    bill: (id) => billName.get(id) ?? "a recurring charge",
    currency: mainCurrencyOf(data),
  };
}

export function ruleDefsFromData(data: AppData): RuleDef[] {
  const byName = new Map(data.categories.map((c) => [normText(c.name), c.categoryId]));
  return data.rules
    .map((r) => defFromRow(r, byName))
    .sort((a, b) => a.priority - b.priority);
}

/** The stored row for a def, for lists that show the sentence. */
export function sentenceFor(data: AppData, def: RuleDef): string {
  if (def.sentence) return def.sentence;
  return ruleSentence(def, ruleNamesFromData(data));
}

export function rulePurchaseFromTxn(data: AppData, t: TxnRow): RulePurchase {
  const pair = t.transferPairId
    ? data.transactions.find((x) => x.transferPairId === t.transferPairId && x.txnId !== t.txnId && !x.deletedAt)
    : undefined;
  const account = data.accounts.find((a) => a.accountId === t.accountId);
  return {
    txnId: t.txnId,
    merchant: t.merchant,
    bankText: t.description,
    amountCents: toCents(t.amount),
    date: t.date,
    accountId: t.accountId,
    accountName: t.accountName,
    accountOwner: account?.owner ?? "",
    isTransfer: t.isTransfer,
    categoryId: t.categoryId,
    categoryName: t.category,
    groupId: (() => {
      const cat = data.categories.find((c) => c.categoryId === t.categoryId);
      return cat ? groupIdOf(data, cat) : "";
    })(),
    labels: (t.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean),
    categoryManual: t.categorySource === "manual",
    note: t.note,
    pending: t.pending,
    otherAccountId: pair?.accountId ?? "",
    otherLast4: last4InText(t.description),
  };
}

/** Purchases the preview and apply-to-past consider: live, not split
 *  children, not split parents (their parts are the purchases now). */
export function candidateTxns(data: AppData): TxnRow[] {
  const parents = new Set(data.transactions.filter((t) => t.splitParentId && !t.deletedAt).map((t) => t.splitParentId));
  return data.transactions.filter((t) => !t.deletedAt && !t.isSplitChild && !parents.has(t.txnId));
}

export interface PreviewChange {
  txn: TxnRow;
  outcome: RuleOutcome;
  /** "Uncategorized → Dining out" style lines, one per change. */
  lines: string[];
  handSet: boolean;
}

export interface RulePreview {
  changes: PreviewChange[];
  matchedCount: number;
  /** Total of the matched purchases, money out positive, in the main
   *  currency (converted at each purchase's month rate). */
  totalCents: number;
  handSetCount: number;
}

/** What a set of rules would change on the purchases as they stand —
 *  the save-time preview (C114) and, on the client, the demo's
 *  apply-to-past patch. Mirrors the server's applyRulesToPast checks:
 *  an effect already in place is not a change. */
export function previewRules(data: AppData, defs: RuleDef[]): RulePreview {
  const ctx = ruleContextFromData(data);
  const names = ruleNamesFromData(data);
  const catName = (id: string) => ctx.categoryNameById.get(id) ?? "a category";
  const main = mainCurrencyOf(data);
  const acctCurrency = new Map(data.accounts.map((a) => [a.accountId, a.currency || main]));
  const existingGoalKeys = new Set(data.goalEntries.map((e) => `${e.goalId}|${e.txnId}`));
  const openReviewTxnIds = new Set(data.reviewItems.filter((r) => r.status === "open").map((r) => r.txnId));
  const changes: PreviewChange[] = [];
  let matchedCount = 0;
  let totalCents = 0;
  let handSetCount = 0;
  for (const t of candidateTxns(data)) {
    const p = rulePurchaseFromTxn(data, t);
    const outcome = applyRules(defs, p, ctx);
    if (outcome.matchedRuleIds.length === 0) continue;
    matchedCount += 1;
    const converted = convertCents(data, Math.abs(toCents(t.amount)), acctCurrency.get(t.accountId) ?? main, t.month);
    totalCents += converted ?? Math.abs(toCents(t.amount));
    const lines: string[] = [];
    const handSet = p.categoryManual && t.categoryId !== "";
    if (handSet && (outcome.categoryId !== null || outcome.split)) handSetCount += 1;
    if (outcome.split) {
      lines.push(`Split into ${outcome.split.parts.map((x) => `${catName(x.categoryId)} ${formatCcy(Math.abs(x.cents), main, { cents: true })}`).join(", ")}`);
    } else {
      let targetId: string | null = outcome.categoryId;
      if (!targetId && outcome.transfer) targetId = ctx.transferCategoryId || null;
      if (!targetId && outcome.income) targetId = ctx.incomeCategoryIdBySource.get(normText(outcome.income.sourceName)) ?? null;
      if (targetId && targetId !== t.categoryId) {
        lines.push(`${t.categoryId ? catName(t.categoryId) : "No category yet"} → ${catName(targetId)}`);
      }
    }
    if (outcome.splitFailedRuleId) lines.push("The split doesn't fit — goes to Review");
    if (outcome.renameTo && outcome.renameTo !== t.merchant) lines.push(`Renamed to ${outcome.renameTo}`);
    if (outcome.labels.length > 0) {
      const have = new Set(p.labels.map(normText));
      const fresh = outcome.labels.filter((l) => !have.has(normText(l)));
      if (fresh.length > 0) lines.push(`Labels: ${fresh.join(", ")}`);
    }
    if (outcome.noteText && !(t.note ?? "").includes(outcome.noteText)) lines.push("Note added");
    if (outcome.goal && !existingGoalKeys.has(`${outcome.goal.goalId}|${t.txnId}`)) {
      lines.push(`Counts ${formatCcy(outcome.goal.cents, main, { cents: true })} toward ${names.goal(outcome.goal.goalId)}`);
    }
    if (outcome.billRecurringId) lines.push(`Linked to the ${names.bill(outcome.billRecurringId)} bill`);
    if (outcome.exclude && !t.excludeFromReports) lines.push("Left out of the budget");
    if (outcome.reviewed && (t.needsReview || !t.reviewed)) lines.push("Marked reviewed");
    if (outcome.ask && !openReviewTxnIds.has(t.txnId)) lines.push("Goes to Review");
    if (lines.length > 0) changes.push({ txn: t, outcome, lines, handSet });
  }
  return { changes, matchedCount, totalCents, handSetCount };
}

/** "Why this category?" (C115): run the engine over the purchase and
 *  say, in order of who decides — a person, then a rule, then what the
 *  app has learned, then the bank's own filing. */
export function whyCategory(data: AppData, t: TxnRow): { text: string; ruleId: string | null } {
  if (t.categorySource === "manual") {
    return { text: t.confirmedBy ? `${t.confirmedBy} filed this by hand.` : "You filed this by hand.", ruleId: null };
  }
  const defs = ruleDefsFromData(data);
  const ctx = ruleContextFromData(data);
  const outcome = applyRules(defs, rulePurchaseFromTxn(data, t), ctx);
  const decider = outcome.categoryRuleId ?? outcome.transferRuleId ?? outcome.income?.ruleId ?? null;
  if (t.categorySource === "rule" || decider) {
    const ruleId = decider ?? outcome.matchedRuleIds[0] ?? null;
    const def = ruleId ? defs.find((d) => d.ruleId === ruleId) : undefined;
    if (def) return { text: `The rule “${def.name}” filed this: ${sentenceFor(data, def)}`, ruleId: def.ruleId };
    return { text: "A rule filed this.", ruleId };
  }
  if (t.categorySource === "merchant_history") {
    return { text: "The app filed this from what this shop is usually filed as.", ruleId: null };
  }
  if (t.categoryId) return { text: "The bank's own filing put it here.", ruleId: null };
  return { text: "Nothing has filed this yet — it is waiting in Review.", ruleId: null };
}

/** Broken rules (C114): paused, named, never guessing. */
export function brokenRules(data: AppData): { def: RuleDef; reason: string }[] {
  const ctx = ruleContextFromData(data);
  const out: { def: RuleDef; reason: string }[] = [];
  for (const def of ruleDefsFromData(data)) {
    if (!def.active) continue;
    const reason = ruleBrokenReason(def, ctx);
    if (reason) out.push({ def, reason });
  }
  return out;
}

/** How often each rule is the one that decided something on the
 *  purchases as they stand now — the list's "used N times". */
export function ruleUsageCounts(data: AppData, defs: RuleDef[]): Map<string, number> {
  const ctx = ruleContextFromData(data);
  const counts = new Map<string, number>();
  for (const t of candidateTxns(data)) {
    const o = applyRules(defs, rulePurchaseFromTxn(data, t), ctx);
    const deciders = new Set<string>([
      o.categoryRuleId, o.renameRuleId, o.noteRuleId, o.split?.ruleId, o.transferRuleId,
      o.goal?.ruleId, o.income?.ruleId, o.billRuleId, o.excludeRuleId, o.reviewedRuleId, o.askRuleId,
      ...o.labelRuleIds,
    ].filter((x): x is string => typeof x === "string" && x !== ""));
    for (const id of deciders) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Purchases a single rule fits, for the builder's live preview. */
export function ruleMatchCount(data: AppData, def: RuleDef): number {
  let n = 0;
  for (const t of candidateTxns(data)) if (ruleMatches(def, rulePurchaseFromTxn(data, t))) n += 1;
  return n;
}

// ---------------------------------------------------------------------------
// Optimistic patches (shared by the real save's optimistic update and
// the demo's tab-local try-out).
// ---------------------------------------------------------------------------

export function patchRuleUpsert(data: AppData, row: RuleRow): AppData {
  const exists = data.rules.some((r) => r.ruleId === row.ruleId);
  const rules = exists
    ? data.rules.map((r) => (r.ruleId === row.ruleId ? row : r))
    : [...data.rules, row];
  return { ...data, rules: rules.sort((a, b) => a.priority - b.priority) };
}

export function patchRuleActive(data: AppData, id: string, active: boolean): AppData {
  return { ...data, rules: data.rules.map((r) => (r.ruleId === id ? { ...r, active } : r)) };
}

// ---------------------------------------------------------------------------
// Learned habits (C87, built in C122): the MERCHANTS mappings the app
// files by on its own. The patches below are the client's picture of
// saveMerchantDefault / forgetMerchant / promoteMerchantToRule — the
// same three controls the shop page already uses for one shop, here
// for the whole list.
// ---------------------------------------------------------------------------

type MerchantRow = AppData["merchants"][number];

/** The learned habits worth showing: a shop with a usual category.
 *  A MIXED mapping files nothing on its own, so it is not a habit. */
export function learnedHabits(data: AppData): MerchantRow[] {
  return data.merchants
    .filter((m) => m.defaultCategory && !m.defaultCategory.toUpperCase().startsWith("MIXED"))
    .sort((a, b) => b.totalTxns - a.totalTxns || a.merchant.localeCompare(b.merchant));
}

/** Change: the shop's usual category is rewritten in place. */
export function patchMerchantDefault(data: AppData, merchant: string, categoryName: string): AppData {
  return {
    ...data,
    merchants: data.merchants.map((m) => (m.merchant === merchant ? { ...m, defaultCategory: categoryName } : m)),
  };
}

/** Forget: the usual category is cleared, so the shop stops filing
 *  itself. The shop's history stays — only the habit goes. */
export function patchMerchantForget(data: AppData, merchant: string): AppData {
  return {
    ...data,
    merchants: data.merchants.map((m) => (m.merchant === merchant ? { ...m, defaultCategory: "" } : m)),
  };
}

/** Make it a rule: the habit becomes a rule of yours (patchRuleUpsert)
 *  and the learned mapping is cleared — one source of truth, so the
 *  shop is filed by the rule from now on, never by both. */
export function patchPromoteMerchant(data: AppData, merchant: string, row: RuleRow): AppData {
  return patchMerchantForget(patchRuleUpsert(data, row), merchant);
}

export function patchRuleRemove(data: AppData, id: string): AppData {
  return { ...data, rules: data.rules.filter((r) => r.ruleId !== id) };
}

export function patchRuleReorder(data: AppData, ids: string[]): AppData {
  const priority = new Map(ids.map((id, i) => [id, i + 1]));
  return {
    ...data,
    rules: data.rules.map((r) => (priority.has(r.ruleId) ? { ...r, priority: priority.get(r.ruleId)! } : r)),
  };
}

export function patchRuleMove(data: AppData, id: string, dir: "up" | "down"): AppData {
  const rows = [...data.rules].sort((a, b) => a.priority - b.priority);
  const idx = rows.findIndex((r) => r.ruleId === id);
  const swap = dir === "up" ? idx - 1 : idx + 1;
  if (idx < 0 || swap < 0 || swap >= rows.length) return data;
  const a = rows[idx]!;
  const b = rows[swap]!;
  return {
    ...data,
    rules: data.rules.map((r) =>
      r.ruleId === a.ruleId ? { ...r, priority: b.priority } : r.ruleId === b.ruleId ? { ...r, priority: a.priority } : r),
  };
}

/** Apply a preview's changes to the dataset — the client's picture of
 *  applyRulesToPast, used as the optimistic patch (and the demo's
 *  whole save). Closed months are skipped unless asked for, exactly
 *  as on the server. */
export function patchApplyPreview(data: AppData, defs: RuleDef[], includeClosedMonths: boolean): AppData {
  const ctx = ruleContextFromData(data);
  const closedMonths = new Set(
    Object.entries(data.settings).filter(([k, v]) => k.startsWith("closed:") && v).map(([k]) => k.slice("closed:".length)),
  );
  const preview = previewRules(data, defs);
  const byId = new Map(preview.changes.map((c) => [c.txn.txnId, c]));
  const now = data.today;
  let txns = data.transactions.map((t) => {
    const change = byId.get(t.txnId);
    if (!change) return t;
    if (!includeClosedMonths && closedMonths.has(t.month)) return t;
    const o = change.outcome;
    let next = { ...t };
    if (o.split) {
      next = { ...next, excludeFromReports: true };
      if (o.renameTo) next = { ...next, merchant: o.renameTo };
    } else {
      let targetId: string | null = o.categoryId;
      if (!targetId && o.transfer) targetId = ctx.transferCategoryId || null;
      if (!targetId && o.income) targetId = ctx.incomeCategoryIdBySource.get(normText(o.income.sourceName)) ?? null;
      const cat = targetId ? data.categories.find((c) => c.categoryId === targetId) : undefined;
      if (cat && cat.categoryId !== t.categoryId) {
        next = {
          ...next, categoryId: cat.categoryId, category: cat.name, grp: cat.grp, categorySource: "rule",
          isTransfer: cat.type === "transfer", confirmedBy: "",
          excludeFromReports: cat.type === "transfer" || cat.excludeFromBudget,
          needsReview: false, reviewReason: "", reviewed: true,
        };
      }
      if (o.renameTo && o.renameTo !== t.merchant) next = { ...next, merchant: o.renameTo };
      if (o.exclude) next = { ...next, excludeFromReports: true };
      if (o.reviewed) next = { ...next, reviewed: true, needsReview: false, reviewReason: "" };
    }
    const have = new Set((next.tags ?? "").split(",").map((x) => normText(x)));
    const fresh = o.labels.filter((l) => !have.has(normText(l)));
    if (fresh.length > 0) {
      next = { ...next, tags: [...(next.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean), ...fresh].join(", ") };
    }
    if (o.noteText && !(next.note ?? "").includes(o.noteText)) {
      next = { ...next, note: next.note ? `${next.note}\n${o.noteText}` : o.noteText };
    }
    return next;
  });
  // Split children, goal entries and review items the outcomes create.
  const children: TxnRow[] = [];
  const entries: AppData["goalEntries"] = [];
  const review: AppData["reviewItems"] = [];
  const existingGoalKeys = new Set(data.goalEntries.map((e) => `${e.goalId}|${e.txnId}`));
  const openReviewTxnIds = new Set(data.reviewItems.filter((r) => r.status === "open").map((r) => r.txnId));
  for (const change of preview.changes) {
    const t = change.txn;
    if (!includeClosedMonths && closedMonths.has(t.month)) continue;
    const o = change.outcome;
    if (o.split) {
      o.split.parts.forEach((part, i) => {
        const cat = data.categories.find((c) => c.categoryId === part.categoryId);
        if (!cat) return;
        children.push({
          ...t,
          txnId: `local_split_${t.txnId}_${i}`,
          merchant: o.renameTo ?? t.merchant,
          amount: part.cents / 100,
          category: cat.name, categoryId: cat.categoryId, grp: cat.grp, categorySource: "rule",
          isTransfer: cat.type === "transfer",
          excludeFromReports: cat.type === "transfer" || cat.excludeFromBudget,
          needsReview: false, reviewReason: "", note: "", source: "split",
          splitParentId: t.txnId, isSplitChild: true, reviewed: true,
        });
      });
    }
    if (o.goal && !existingGoalKeys.has(`${o.goal.goalId}|${t.txnId}`)) {
      entries.push({
        entryId: `local_ge_${t.txnId}`, goalId: o.goal.goalId, date: now, amount: o.goal.cents / 100,
        kind: "contribution", txnId: t.txnId, accountId: t.accountId, note: "Counted by a rule",
        createdBy: "", state: "moved", matchTxnId: "",
      });
      existingGoalKeys.add(`${o.goal.goalId}|${t.txnId}`);
    }
    const askIssue = o.splitFailedRuleId ? "A rule's split didn't fit this purchase" : o.ask ? "A rule asked for a look" : "";
    if (askIssue && !openReviewTxnIds.has(t.txnId)) {
      review.push({
        itemId: `local_rq_${t.txnId}`, txnId: t.txnId, date: t.date, accountName: t.accountName,
        merchant: t.merchant, amount: t.amount, issue: askIssue, status: "open", suggestedAction: "",
        suggestedCategory: "", suggestionReason: "", suggestionConfidence: "", assignedTo: "",
        question: "", createdAt: now,
      });
      openReviewTxnIds.add(t.txnId);
    }
  }
  txns = [...txns, ...children];
  // Bill links: the bill's row names the purchase as its payment.
  let recurring = data.recurring;
  for (const change of preview.changes) {
    const o = change.outcome;
    if (o.billRecurringId) {
      recurring = recurring.map((r) => (r.recurringId === o.billRecurringId ? { ...r, paidTxnId: change.txn.txnId } : r));
    }
  }
  return {
    ...data,
    transactions: txns,
    goalEntries: [...data.goalEntries, ...entries],
    reviewItems: [...data.reviewItems, ...review],
    recurring,
  };
}
