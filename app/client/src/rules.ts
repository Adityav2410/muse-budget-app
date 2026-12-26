// The rule engine (C111–C116, test copy only).
//
// ONE shared function decides what a rule does to a purchase:
// `applyRules`. The statement import, the save-time preview, Review's
// broken-rule check and the "Why this category?" line all call it, so
// the preview is always the truth. The live bank sync (outside this
// app) must call the same function at the live update — see DATA-PLAN.
//
// A rule is a WHEN (any number of conditions, "all" or "any") and a
// THEN (one or more actions). Rules run top to bottom (priority order).
// Different rules can each do their part; when two rules set the same
// thing, the upper one wins; labels add up. Every condition looks at
// the purchase AS IT CAME FROM THE BANK (the original shop name and
// bank text), so a rename by one rule never changes what a later rule
// sees. A rule never overwrites a category a person set by hand.
//
// Storage: the RULES tab keeps its original columns exactly as they
// were (rule_id, priority, name, match_type, match_value,
// account_scope, amount_condition, action_category, action_notes,
// source, active). Three columns are APPENDED at the end —
// conditions_json, actions_json, sentence — holding the builder's
// rule as plain text (never a formula, never code). A row with no
// conditions_json is a LEGACY rule: it is read through `legacyToDef`,
// which reproduces the old engine's matching exactly (shop is
// exactly / statement contains / account scope / "(gt|lt|eq) N
// (expense|income)"), so every existing rule keeps working as now.

import { formatCcy } from "./currency";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type TextOp = "is" | "is_not" | "contains" | "not_contains" | "starts_with" | "ends_with" | "one_of";
export type AmountOp = "eq" | "ne" | "gt" | "lt" | "between" | "about";

export type RuleCondition =
  | { kind: "merchant"; op: TextOp; values: string[]; legacyBoth?: boolean }
  | { kind: "statement"; op: TextOp; values: string[] }
  | { kind: "amount"; op: AmountOp; cents: number; cents2: number; pct: number }
  | { kind: "direction"; dir: "out" | "in" | "transfer" }
  | { kind: "account"; op: "one_of" | "not"; accountIds: string[]; accountNames: string[] }
  | { kind: "other_account"; accountIds: string[]; last4: string[] }
  | { kind: "day_of_month"; fromDay: number; toDay: number }
  | { kind: "weekday"; days: number[] }
  | { kind: "months"; months: number[] }
  | { kind: "category"; categoryIds: string[]; none: boolean }
  /** C141: the group (what the category is about) of the purchase's
   *  current category — groups follow their hidden ids, so a rename
   *  or recolour never changes what this matches. */
  | { kind: "group"; groupIds: string[] }
  | { kind: "label"; labels: string[] }
  | { kind: "owner"; owners: string[] };

export type RuleAction =
  | { kind: "category"; categoryId: string }
  | { kind: "rename"; newName: string }
  | { kind: "labels"; labels: string[] }
  | { kind: "note"; noteText: string }
  | { kind: "split_pct"; parts: { categoryId: string; pct: number }[] }
  | { kind: "split_fixed"; parts: { categoryId: string; cents: number }[]; restCategoryId: string }
  | { kind: "transfer" }
  | { kind: "goal"; goalId: string; mode: "amount" | "pct"; cents: number; pct: number }
  | { kind: "income"; sourceId: string; sourceName: string }
  | { kind: "bill"; recurringId: string }
  | { kind: "exclude" }
  | { kind: "reviewed" }
  | { kind: "ask" };

export interface RuleDef {
  ruleId: string;
  name: string;
  priority: number;
  active: boolean;
  combine: "all" | "any";
  /** Optional window for the rule itself, by the purchase's date. */
  startsOn: string; // "" or YYYY-MM-DD
  endsOn: string;
  conditions: RuleCondition[];
  actions: RuleAction[];
  sentence: string;
  /** True when this def was read from the old columns only. */
  legacy: boolean;
}

/** A purchase as it came from the bank — the only view conditions get. */
export interface RulePurchase {
  txnId: string;
  merchant: string;
  bankText: string;
  /** Signed cents in the account's own currency: + money out, − money in. */
  amountCents: number;
  date: string; // YYYY-MM-DD
  accountId: string;
  accountName: string;
  accountOwner: string;
  isTransfer: boolean;
  categoryId: string; // "" = no category yet
  /** C141: the group id of the purchase's current category ("" = it
   *  has no category yet, so no group either). Filled by the purchase
   *  builders from the category's stored group, never from its name. */
  groupId: string;
  categoryName: string;
  labels: string[];
  /** The category was set by a person (category_source "manual"). */
  categoryManual: boolean;
  note: string;
  pending: boolean;
  /** The other side of a transfer, when the bank named one of the
   *  household's accounts; "" when it did not. */
  otherAccountId: string;
  /** Last 4 digits of the other account, when the bank text shows
   *  them; "" otherwise. Only ever the last 4 — never a full number. */
  otherLast4: string;
}

/** The household the rules point into. A rule that points at something
 *  that is gone is BROKEN: it is paused, never guessed at. */
export interface RuleContext {
  categoryIds: ReadonlySet<string>;
  categoryNameById: ReadonlyMap<string, string>;
  accountIds: ReadonlySet<string>;
  accountNameById: ReadonlyMap<string, string>;
  goalIds: ReadonlySet<string>;
  recurringIds: ReadonlySet<string>;
  /** C141: the household's category groups (Settings → Categories),
   *  for the "group is" condition and its broken-rule check. */
  groupIds: ReadonlySet<string>;
  groupNameById: ReadonlyMap<string, string>;
  /** The household's transfer category, for "mark as transfer". */
  transferCategoryId: string;
  /** Pay source name (lowercased) → the income category that counts
   *  its deposits (deposits belong to a source when their category or
   *  shop names it — paychecks.ts). */
  incomeCategoryIdBySource: ReadonlyMap<string, string>;
}

export interface RuleOutcome {
  matchedRuleIds: string[];
  brokenRuleIds: string[];
  categoryId: string | null;
  categoryRuleId: string | null;
  renameTo: string | null;
  renameRuleId: string | null;
  labels: string[];
  labelRuleIds: string[];
  noteText: string | null;
  noteRuleId: string | null;
  split: { parts: { categoryId: string; cents: number }[]; ruleId: string } | null;
  /** A fixed split whose fixed parts are larger than the purchase:
   *  no split happens; the purchase goes to Review instead. */
  splitFailedRuleId: string | null;
  transfer: boolean;
  transferRuleId: string | null;
  goal: { goalId: string; cents: number; ruleId: string } | null;
  income: { sourceId: string; sourceName: string; ruleId: string } | null;
  billRecurringId: string | null;
  billRuleId: string | null;
  exclude: boolean;
  excludeRuleId: string | null;
  reviewed: boolean;
  reviewedRuleId: string | null;
  ask: boolean;
  askRuleId: string | null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Text compares ignore capital letters and extra spaces (C111). */
export const normText = (s: string): string => s.toLowerCase().trim().replace(/\s+/g, " ");

function textMatches(op: TextOp, values: string[], text: string): boolean {
  const t = normText(text);
  const vs = values.map(normText).filter(Boolean);
  if (vs.length === 0) return false;
  switch (op) {
    case "is": return vs.some((v) => v === t);
    case "is_not": return vs.every((v) => v !== t);
    case "contains": return vs.some((v) => t.includes(v));
    case "not_contains": return vs.every((v) => !t.includes(v));
    case "starts_with": return vs.some((v) => t.startsWith(v));
    case "ends_with": return vs.some((v) => t.endsWith(v));
    case "one_of": return vs.some((v) => v === t);
  }
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dateParts(date: string): { y: number; m: number; d: number; weekday: number } {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return { y, m, d, weekday: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** The last 4 digits showing in bank text, when a run of 4+ digits
 *  appears (an account tail, a card tail). Only the last 4 are ever
 *  returned or stored. */
export function last4InText(text: string): string {
  const runs = text.match(/\d{4,}/g);
  if (!runs || runs.length === 0) return "";
  const last = runs[runs.length - 1]!;
  return last.slice(-4);
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

export function conditionMatches(c: RuleCondition, p: RulePurchase): boolean {
  switch (c.kind) {
    case "merchant": {
      if (textMatches(c.op, c.values, p.merchant)) return true;
      // Legacy shop rules tested the shop name AND the bank text (the
      // sync engine's rule_matches); the builder's test the shop only.
      return c.legacyBoth === true && textMatches(c.op, c.values, p.bankText);
    }
    case "statement": return textMatches(c.op, c.values, p.bankText);
    case "amount": {
      const a = Math.abs(p.amountCents);
      switch (c.op) {
        case "eq": return Math.abs(a - c.cents) < 0.5;
        case "ne": return Math.abs(a - c.cents) >= 0.5;
        case "gt": return a > c.cents;
        case "lt": return a < c.cents;
        case "between": return a >= Math.min(c.cents, c.cents2) && a <= Math.max(c.cents, c.cents2);
        case "about": return Math.abs(a - c.cents) <= (Math.abs(c.cents) * Math.max(0, c.pct)) / 100 + 0.5;
      }
      return false;
    }
    case "direction": {
      if (c.dir === "transfer") return p.isTransfer;
      if (p.isTransfer) return false;
      return c.dir === "out" ? p.amountCents > 0 : p.amountCents < 0;
    }
    case "account": {
      const byId = c.accountIds.includes(p.accountId);
      const byName = c.accountNames.length > 0 && c.accountNames.some((n) => normText(n) === normText(p.accountName));
      const hit = byId || byName;
      return c.op === "one_of" ? hit : !hit;
    }
    case "other_account": {
      const byId = p.otherAccountId !== "" && c.accountIds.includes(p.otherAccountId);
      const byTail = p.otherLast4 !== "" && c.last4.includes(p.otherLast4);
      return byId || byTail;
    }
    case "day_of_month": {
      const { d } = dateParts(p.date);
      const from = Math.min(31, Math.max(1, Math.round(c.fromDay)));
      const to = Math.min(31, Math.max(1, Math.round(c.toDay)));
      // 28 to 3 wraps over the month end.
      return from <= to ? d >= from && d <= to : d >= from || d <= to;
    }
    case "weekday": return c.days.includes(dateParts(p.date).weekday);
    case "months": return c.months.includes(dateParts(p.date).m);
    case "category": {
      if (c.none) return p.categoryId === "";
      return c.categoryIds.includes(p.categoryId);
    }
    case "group": return c.groupIds.length > 0 && p.groupId !== "" && c.groupIds.includes(p.groupId);
    case "label": {
      const have = new Set(p.labels.map(normText));
      return c.labels.some((l) => have.has(normText(l)));
    }
    case "owner": return c.owners.some((o) => normText(o) === normText(p.accountOwner));
  }
}

export function ruleMatches(rule: RuleDef, p: RulePurchase): boolean {
  if (rule.startsOn && p.date < rule.startsOn) return false;
  if (rule.endsOn && p.date > rule.endsOn) return false;
  if (rule.conditions.length === 0) return true;
  return rule.combine === "any"
    ? rule.conditions.some((c) => conditionMatches(c, p))
    : rule.conditions.every((c) => conditionMatches(c, p));
}

// ---------------------------------------------------------------------------
// Broken rules (C114): a rule pointing at a category, account or goal
// that is gone is paused and named — it never guesses.
// ---------------------------------------------------------------------------

export function ruleBrokenReason(rule: RuleDef, ctx: RuleContext): string | null {
  for (const a of rule.actions) {
    if (a.kind === "category" && !ctx.categoryIds.has(a.categoryId)) return "its category is gone";
    if (a.kind === "split_pct" && a.parts.some((x) => !ctx.categoryIds.has(x.categoryId))) return "a split category is gone";
    if (a.kind === "split_fixed" && (a.parts.some((x) => !ctx.categoryIds.has(x.categoryId)) || !ctx.categoryIds.has(a.restCategoryId))) return "a split category is gone";
    if (a.kind === "goal" && !ctx.goalIds.has(a.goalId)) return "its goal is gone";
    if (a.kind === "bill" && !ctx.recurringIds.has(a.recurringId)) return "its recurring charge is gone";
    if (a.kind === "transfer" && !ctx.transferCategoryId) return "there is no transfer category";
    if (a.kind === "income" && !ctx.incomeCategoryIdBySource.has(normText(a.sourceName))) return "its pay source has no income category";
  }
  for (const c of rule.conditions) {
    if (c.kind === "account" && c.accountIds.length > 0 && c.accountIds.every((id) => !ctx.accountIds.has(id))) return "its account is gone";
    if (c.kind === "other_account" && c.accountIds.length > 0 && c.last4.length === 0 && c.accountIds.every((id) => !ctx.accountIds.has(id))) return "its other account is gone";
    if (c.kind === "category" && !c.none && c.categoryIds.length > 0 && c.categoryIds.every((id) => !ctx.categoryIds.has(id))) return "the category it looks for is gone";
    if (c.kind === "group" && c.groupIds.length > 0 && c.groupIds.every((id) => !ctx.groupIds.has(id))) return "the group it looks for is gone";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Splits (C112): cents always add up to the purchase, exactly.
// ---------------------------------------------------------------------------

/** Percentage split. Shares are floored, then the leftover cents go
 *  one each to the earliest parts, so the parts sum to the purchase
 *  to the cent — for $10.01 split 34/33/33 that is 341/330/330. */
export function splitByPct(totalCents: number, parts: { categoryId: string; pct: number }[]): { categoryId: string; cents: number }[] | null {
  const pctSum = parts.reduce((s, x) => s + x.pct, 0);
  if (parts.length === 0 || Math.abs(pctSum - 100) > 0.001) return null;
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const shares = parts.map((x) => Math.floor((abs * x.pct) / 100));
  let rest = abs - shares.reduce((s, x) => s + x, 0);
  for (let i = 0; rest > 0 && shares.length > 0; i = (i + 1) % shares.length) {
    shares[i] = shares[i]! + 1;
    rest -= 1;
  }
  const out = parts
    .map((x, i) => ({ categoryId: x.categoryId, cents: sign * shares[i]! }))
    .filter((x) => x.cents !== 0);
  return out.length > 0 ? out : null;
}

/** Fixed-amount split: the fixed parts come off first and the rest
 *  goes to one category. When the fixed parts are larger than the
 *  purchase there is NO split (null) — the purchase goes to Review. */
export function splitByFixed(
  totalCents: number,
  parts: { categoryId: string; cents: number }[],
  restCategoryId: string,
): { categoryId: string; cents: number }[] | null {
  const sign = totalCents < 0 ? -1 : 1;
  const abs = Math.abs(totalCents);
  const fixed = parts.reduce((s, x) => s + Math.abs(x.cents), 0);
  if (fixed > abs) return null;
  const out = parts
    .map((x) => ({ categoryId: x.categoryId, cents: sign * Math.abs(x.cents) }))
    .filter((x) => x.cents !== 0);
  const rest = abs - fixed;
  if (rest > 0) out.push({ categoryId: restCategoryId, cents: sign * rest });
  return out.length > 0 ? out : null;
}

// ---------------------------------------------------------------------------
// The one deciding function (C113/C116)
// ---------------------------------------------------------------------------

export function emptyOutcome(): RuleOutcome {
  return {
    matchedRuleIds: [], brokenRuleIds: [],
    categoryId: null, categoryRuleId: null,
    renameTo: null, renameRuleId: null,
    labels: [], labelRuleIds: [],
    noteText: null, noteRuleId: null,
    split: null, splitFailedRuleId: null,
    transfer: false, transferRuleId: null,
    goal: null, income: null,
    billRecurringId: null, billRuleId: null,
    exclude: false, excludeRuleId: null,
    reviewed: false, reviewedRuleId: null,
    ask: false, askRuleId: null,
  };
}

/** Run every active rule, top to bottom, over one purchase as it came
 *  from the bank. Pure and deterministic: the same rules over the same
 *  purchase always give the same outcome, which is what makes a
 *  re-run (pending → final, or a second pass) change nothing. The
 *  caller applies the outcome; a hand-set category is protected by the
 *  caller too — and here: a rule's category, split, transfer and
 *  income actions never land on a hand-set purchase. */
export function applyRules(rules: RuleDef[], p: RulePurchase, ctx: RuleContext): RuleOutcome {
  const out = emptyOutcome();
  const ordered = [...rules].filter((r) => r.active).sort((a, b) => a.priority - b.priority);
  for (const rule of ordered) {
    if (ruleBrokenReason(rule, ctx)) {
      out.brokenRuleIds.push(rule.ruleId);
      continue;
    }
    if (!ruleMatches(rule, p)) continue;
    out.matchedRuleIds.push(rule.ruleId);
    for (const a of rule.actions) {
      switch (a.kind) {
        case "category":
          if (out.categoryId === null && !p.categoryManual) { out.categoryId = a.categoryId; out.categoryRuleId = rule.ruleId; }
          break;
        case "rename":
          if (out.renameTo === null && a.newName.trim() !== "") { out.renameTo = a.newName.trim(); out.renameRuleId = rule.ruleId; }
          break;
        case "labels":
          for (const l of a.labels) {
            if (l.trim() && !out.labels.some((x) => normText(x) === normText(l))) out.labels.push(l.trim());
          }
          if (a.labels.length > 0 && !out.labelRuleIds.includes(rule.ruleId)) out.labelRuleIds.push(rule.ruleId);
          break;
        case "note":
          if (out.noteText === null && a.noteText.trim() !== "") { out.noteText = a.noteText.trim(); out.noteRuleId = rule.ruleId; }
          break;
        case "split_pct": {
          if (out.split === null && out.splitFailedRuleId === null && !p.categoryManual) {
            const parts = splitByPct(p.amountCents, a.parts);
            if (parts) out.split = { parts, ruleId: rule.ruleId };
          }
          break;
        }
        case "split_fixed": {
          if (out.split === null && out.splitFailedRuleId === null && !p.categoryManual) {
            const parts = splitByFixed(p.amountCents, a.parts, a.restCategoryId);
            if (parts) out.split = { parts, ruleId: rule.ruleId };
            else out.splitFailedRuleId = rule.ruleId;
          }
          break;
        }
        case "transfer":
          if (!out.transfer && !p.categoryManual) { out.transfer = true; out.transferRuleId = rule.ruleId; }
          break;
        case "goal":
          if (out.goal === null) {
            const cents = a.mode === "amount"
              ? Math.min(Math.abs(a.cents), Math.abs(p.amountCents))
              : Math.round((Math.abs(p.amountCents) * Math.max(0, a.pct)) / 100);
            if (cents > 0) out.goal = { goalId: a.goalId, cents, ruleId: rule.ruleId };
          }
          break;
        case "income":
          if (out.income === null && !p.categoryManual) { out.income = { sourceId: a.sourceId, sourceName: a.sourceName, ruleId: rule.ruleId }; }
          break;
        case "bill":
          if (out.billRecurringId === null) { out.billRecurringId = a.recurringId; out.billRuleId = rule.ruleId; }
          break;
        case "exclude":
          if (!out.exclude) { out.exclude = true; out.excludeRuleId = rule.ruleId; }
          break;
        case "reviewed":
          if (!out.reviewed) { out.reviewed = true; out.reviewedRuleId = rule.ruleId; }
          break;
        case "ask":
          if (!out.ask) { out.ask = true; out.askRuleId = rule.ruleId; }
          break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Legacy rules: the old columns, read exactly as the old engine read
// them, so existing rules give the same results as before (C116).
// ---------------------------------------------------------------------------

export interface LegacyRuleRow {
  ruleId: string;
  priority: number;
  name: string;
  matchType: string;
  matchValue: string;
  accountScope: string;
  amountCondition: string;
  actionCategory: string;
  source: string;
  active: boolean;
}

/** Convert an old-columns rule into a def. merchant_* / statement_*
 *  values are "|"-separated; merchant_eq is "is", merchant_contains
 *  is "contains"; the account scope is a comma list of account NAMES;
 *  the amount condition reads "(gt|lt|eq) N (expense|income)". The
 *  action is the category, resolved by NAME at run time — so the def
 *  carries the name and `resolveLegacyCategory` fills the id in. */
export function legacyToDef(row: LegacyRuleRow, categoryIdByName: ReadonlyMap<string, string>): RuleDef {
  const conditions: RuleCondition[] = [];
  const values = (row.matchValue ?? "").split("|").map((v) => v.trim()).filter(Boolean);
  const mtype = row.matchType ?? "";
  if (values.length > 0 && (mtype.startsWith("merchant") || mtype.startsWith("statement"))) {
    const op: TextOp = mtype.endsWith("_eq") ? "is" : "contains";
    if (mtype.startsWith("merchant")) conditions.push({ kind: "merchant", op, values, legacyBoth: true });
    else conditions.push({ kind: "statement", op, values });
  }
  const scope = (row.accountScope ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (scope.length > 0) conditions.push({ kind: "account", op: "one_of", accountIds: [], accountNames: scope });
  const cond = (row.amountCondition ?? "").trim();
  const m = /^(gt|lt|eq)\s+([\d.]+)\s+\((expense|income)\)$/.exec(cond);
  if (m) {
    const dollars = Number(m[2]);
    conditions.push({ kind: "amount", op: m[1] === "gt" ? "gt" : m[1] === "lt" ? "lt" : "eq", cents: dollars * 100, cents2: 0, pct: 0 });
    conditions.push({ kind: "direction", dir: m[3] === "expense" ? "out" : "in" });
  }
  const actions: RuleAction[] = [];
  const catId = row.actionCategory ? categoryIdByName.get(normText(row.actionCategory)) : undefined;
  if (row.actionCategory) actions.push({ kind: "category", categoryId: catId ?? `name:${normText(row.actionCategory)}` });
  return {
    ruleId: row.ruleId, name: row.name, priority: row.priority, active: row.active,
    combine: "all", startsOn: "", endsOn: "", conditions, actions,
    sentence: "", legacy: true,
  };
}

// ---------------------------------------------------------------------------
// Reading and writing the stored JSON (conditions_json / actions_json).
// Stored text is data, never a formula or code: it is only ever parsed
// with JSON.parse and validated field by field here.
// ---------------------------------------------------------------------------

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
const strList = (x: unknown): string[] =>
  Array.isArray(x) ? x.filter((v): v is string => typeof v === "string").map((v) => v.slice(0, 200)) : [];
const numList = (x: unknown): number[] =>
  Array.isArray(x) ? x.filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : [];
const num = (x: unknown, fallback = 0): number => (typeof x === "number" && Number.isFinite(x) ? x : fallback);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

export function parseCondition(x: unknown): RuleCondition | null {
  if (!isRecord(x)) return null;
  const kind = str(x.kind);
  const textOp = (v: unknown): TextOp =>
    v === "is_not" || v === "contains" || v === "not_contains" || v === "starts_with" || v === "ends_with" || v === "one_of" ? v : "is";
  switch (kind) {
    case "merchant": return { kind, op: textOp(x.op), values: strList(x.values) };
    case "statement": return { kind, op: textOp(x.op), values: strList(x.values) };
    case "amount": {
      const op = x.op === "ne" || x.op === "gt" || x.op === "lt" || x.op === "between" || x.op === "about" ? x.op : "eq";
      return { kind, op, cents: num(x.cents), cents2: num(x.cents2), pct: num(x.pct) };
    }
    case "direction": return { kind, dir: x.dir === "in" || x.dir === "transfer" ? x.dir : "out" };
    case "account": return { kind, op: x.op === "not" ? "not" : "one_of", accountIds: strList(x.accountIds), accountNames: strList(x.accountNames) };
    case "other_account": return { kind, accountIds: strList(x.accountIds), last4: strList(x.last4).map((v) => v.replace(/\D/g, "").slice(-4)).filter((v) => v.length === 4) };
    case "day_of_month": return { kind, fromDay: num(x.fromDay ?? x.from, 1), toDay: num(x.toDay ?? x.to, 31) };
    case "weekday": return { kind, days: numList(x.days).map((d) => Math.round(d)).filter((d) => d >= 0 && d <= 6) };
    case "months": return { kind, months: numList(x.months).map((d) => Math.round(d)).filter((d) => d >= 1 && d <= 12) };
    case "category": return { kind, categoryIds: strList(x.categoryIds), none: x.none === true };
    case "group": return { kind, groupIds: strList(x.groupIds) };
    case "label": return { kind, labels: strList(x.labels) };
    case "owner": return { kind, owners: strList(x.owners) };
    default: return null;
  }
}

export function parseAction(x: unknown): RuleAction | null {
  if (!isRecord(x)) return null;
  const kind = str(x.kind);
  switch (kind) {
    case "category": return str(x.categoryId) ? { kind, categoryId: str(x.categoryId) } : null;
    case "rename": return { kind, newName: str(x.newName ?? x.name).slice(0, 120) };
    case "labels": return { kind, labels: strList(x.labels) };
    case "note": return { kind, noteText: str(x.noteText ?? x.text).slice(0, 300) };
    case "split_pct": {
      const parts = Array.isArray(x.parts)
        ? x.parts.filter(isRecord).map((p) => ({ categoryId: str(p.categoryId), pct: num(p.pct) })).filter((p) => p.categoryId)
        : [];
      return parts.length >= 2 ? { kind, parts } : null;
    }
    case "split_fixed": {
      const parts = Array.isArray(x.parts)
        ? x.parts.filter(isRecord).map((p) => ({ categoryId: str(p.categoryId), cents: num(p.cents) })).filter((p) => p.categoryId)
        : [];
      return parts.length >= 1 && str(x.restCategoryId) ? { kind, parts, restCategoryId: str(x.restCategoryId) } : null;
    }
    case "transfer": return { kind };
    case "goal": return str(x.goalId) ? { kind, goalId: str(x.goalId), mode: x.mode === "pct" ? "pct" : "amount", cents: num(x.cents), pct: num(x.pct) } : null;
    case "income": return { kind, sourceId: str(x.sourceId), sourceName: str(x.sourceName).slice(0, 80) };
    case "bill": return str(x.recurringId) ? { kind, recurringId: str(x.recurringId) } : null;
    case "exclude": return { kind };
    case "reviewed": return { kind };
    case "ask": return { kind };
    default: return null;
  }
}

export interface StoredRuleJson {
  combine: "all" | "any";
  startsOn: string;
  endsOn: string;
  conditions: RuleCondition[];
  actions: RuleAction[];
}

/** Parse the appended columns. Returns null when the row is a legacy
 *  rule (no conditions stored) or the stored text is unusable — the
 *  caller then falls back to the legacy reading, never a guess. */
export function parseStoredRule(conditionsJson: string, actionsJson: string): StoredRuleJson | null {
  if (!conditionsJson.trim() && !actionsJson.trim()) return null;
  try {
    const c = JSON.parse(conditionsJson || "{}") as unknown;
    const a = JSON.parse(actionsJson || "[]") as unknown;
    if (!isRecord(c) || !Array.isArray(a)) return null;
    const conditions = (Array.isArray(c.conditions) ? c.conditions : []).map(parseCondition).filter((x): x is RuleCondition => x !== null);
    const actions = a.map(parseAction).filter((x): x is RuleAction => x !== null);
    if (actions.length === 0) return null;
    return {
      combine: c.combine === "any" ? "any" : "all",
      startsOn: /^\d{4}-\d{2}-\d{2}$/.test(str(c.startsOn)) ? str(c.startsOn) : "",
      endsOn: /^\d{4}-\d{2}-\d{2}$/.test(str(c.endsOn)) ? str(c.endsOn) : "",
      conditions, actions,
    };
  } catch {
    return null;
  }
}

export function serializeRule(rule: Pick<RuleDef, "combine" | "startsOn" | "endsOn" | "conditions" | "actions">): { conditionsJson: string; actionsJson: string } {
  return {
    conditionsJson: JSON.stringify({ combine: rule.combine, startsOn: rule.startsOn, endsOn: rule.endsOn, conditions: rule.conditions }),
    actionsJson: JSON.stringify(rule.actions),
  };
}

/** Build the working def for a stored row: the builder JSON when the
 *  row has it, the legacy reading otherwise. */
export function defFromRow(
  row: LegacyRuleRow & { conditionsJson: string; actionsJson: string; sentence: string },
  categoryIdByName: ReadonlyMap<string, string>,
): RuleDef {
  const stored = parseStoredRule(row.conditionsJson, row.actionsJson);
  if (!stored) {
    const def = legacyToDef(row, categoryIdByName);
    def.sentence = row.sentence || "";
    return def;
  }
  return {
    ruleId: row.ruleId, name: row.name, priority: row.priority, active: row.active,
    combine: stored.combine, startsOn: stored.startsOn, endsOn: stored.endsOn,
    conditions: stored.conditions, actions: stored.actions,
    sentence: row.sentence || "", legacy: false,
  };
}

// ---------------------------------------------------------------------------
// The plain sentence (C115): one line a person can read, also stored
// in the sheet so the sheet itself says what the rule does.
// ---------------------------------------------------------------------------

export interface RuleNames {
  category: (id: string) => string;
  group: (id: string) => string;
  account: (id: string) => string;
  goal: (id: string) => string;
  bill: (recurringId: string) => string;
  currency: string; // the household's main currency, for amounts
}

const moneyText = (cents: number, currency: string): string => formatCcy(Math.round(cents), currency, { cents: true });

function textOpWords(op: TextOp): string {
  switch (op) {
    case "is": return "is";
    case "is_not": return "is not";
    case "contains": return "contains";
    case "not_contains": return "does not contain";
    case "starts_with": return "starts with";
    case "ends_with": return "ends with";
    case "one_of": return "is one of";
  }
}

export function conditionSentence(c: RuleCondition, names: RuleNames): string {
  switch (c.kind) {
    // C126: an unfinished text condition shows "…" for the words not
    // typed yet — "the shop contains …", never "the shop contains ,".
    case "merchant": {
      const words = c.values.map((v) => v.trim()).filter(Boolean);
      return `the shop ${textOpWords(c.op)} ${words.length > 0 ? words.join(", ") : "…"}`;
    }
    case "statement": {
      const words = c.values.map((v) => v.trim()).filter(Boolean);
      return `the bank text ${textOpWords(c.op)} ${words.length > 0 ? words.join(", ") : "…"}`;
    }
    case "amount": {
      const a = moneyText(c.cents, names.currency);
      switch (c.op) {
        case "eq": return `the amount is exactly ${a}`;
        case "ne": return `the amount is not ${a}`;
        case "gt": return `the amount is over ${a}`;
        case "lt": return `the amount is under ${a}`;
        case "between": return `the amount is ${a} to ${moneyText(c.cents2, names.currency)}`;
        case "about": return `the amount is about ${a} (within ${c.pct}%)`;
      }
      return "";
    }
    case "direction": return c.dir === "out" ? "money goes out" : c.dir === "in" ? "money comes in" : "it's a transfer";
    case "account": {
      const list = [...c.accountIds.map((id) => names.account(id)), ...c.accountNames].filter(Boolean).join(", ");
      return c.op === "one_of" ? `the account is ${list}` : `the account is not ${list}`;
    }
    case "other_account": {
      const parts = [...c.accountIds.map((id) => names.account(id)), ...c.last4.map((t) => `an account ending ${t}`)];
      return `the other account is ${parts.join(", ")}`;
    }
    case "day_of_month": return `the day is ${c.fromDay} to ${c.toDay}`;
    case "weekday": return `the day is a ${c.days.map((d) => WEEKDAY_NAMES[d] ?? "").filter(Boolean).join(" or ")}`;
    case "months": return `the month is ${c.months.map((m) => MONTH_SHORT[m - 1] ?? "").filter(Boolean).join(", ")}`;
    case "category": return c.none ? "there's no category yet" : `the category is ${c.categoryIds.map((id) => names.category(id)).join(", ")}`;
    case "group": return `the group is ${c.groupIds.map((id) => names.group(id)).join(", ")}`;
    case "label": return `it has the label ${c.labels.map((l) => `“${l}”`).join(", ")}`;
    case "owner": return `the account is ${c.owners.map((o) => `${o}'s`).join(", ")}`;
  }
}

export function actionSentence(a: RuleAction, names: RuleNames): string {
  switch (a.kind) {
    case "category": return `set ${names.category(a.categoryId)}`;
    case "rename": return `rename the shop to ${a.newName}`;
    case "labels": return `add the label ${a.labels.map((l) => `“${l}”`).join(", ")}`;
    case "note": return `add a note`;
    case "split_pct": return `split ${a.parts.map((p) => `${p.pct}% ${names.category(p.categoryId)}`).join(", ")}`;
    case "split_fixed": return `split ${a.parts.map((p) => `${moneyText(p.cents, names.currency)} to ${names.category(p.categoryId)}`).join(", ")} and the rest to ${names.category(a.restCategoryId)}`;
    case "transfer": return "mark as a transfer";
    case "goal": return a.mode === "amount"
      ? `count ${moneyText(a.cents, names.currency)} toward ${names.goal(a.goalId)}`
      : `count ${a.pct}% toward ${names.goal(a.goalId)}`;
    case "income": return `count it as pay from ${a.sourceName}`;
    case "bill": return `link it to the ${names.bill(a.recurringId)} recurring charge`;
    case "exclude": return "leave it out of the budget";
    case "reviewed": return "mark it reviewed";
    case "ask": return "always ask me";
  }
}

export function ruleSentence(rule: Pick<RuleDef, "conditions" | "actions" | "combine" | "startsOn" | "endsOn">, names: RuleNames): string {
  const conds = rule.conditions.map((c) => conditionSentence(c, names));
  const acts = rule.actions.map((a) => actionSentence(a, names));
  const when = conds.length === 0
    ? "For every purchase"
    : `If ${conds.join(rule.combine === "any" ? " or " : " and ")}`;
  const window = [
    rule.startsOn ? `from ${rule.startsOn}` : "",
    rule.endsOn ? `until ${rule.endsOn}` : "",
  ].filter(Boolean).join(" ");
  return `${when}${window ? ` (${window})` : ""}, ${acts.join(", then ")}`;
}

// ---------------------------------------------------------------------------
// Save-time warnings (C114): warn, never block.
// ---------------------------------------------------------------------------

export interface RuleWarning { ruleId: string; text: string }

/** The warnings for one rule against the whole rule set and a set of
 *  purchases: no conditions, matches nothing, matches more than a
 *  quarter of all purchases, shadowed by a rule above, or broken. */
/** A condition in a shape whose keys are sorted and whose words are
 *  normalized, so two conditions that MEAN the same compare equal
 *  however they were written (a legacy rule's columns vs the
 *  builder's JSON, "Harbor" vs "harbor"). Ids are compared as-is. */
function canonCond(c: RuleCondition): string {
  const sort = (v: unknown, key: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => sort(x, key));
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, sort(x, k)]),
      );
    }
    if (typeof v === "string" && (key === "values" || key === "labels" || key === "owners" || key === "accountNames")) return normText(v);
    return v;
  };
  return JSON.stringify(sort(c, ""));
}

const textOf = (c: RuleCondition): { op: TextOp; values: string[] } | null =>
  c.kind === "merchant" || c.kind === "statement" ? { op: c.op, values: c.values } : null;

/** Every string MINE's text condition fits, OTHER's fits too — mine
 *  is the narrower one. Only the plain positive ops can be reasoned
 *  about this way ("starts with Harbor" fits inside "contains
 *  Harbor"); the negative ops need an exact match, which the caller
 *  tries separately. */
function textCondInside(mine: { op: TextOp; values: string[] }, other: { op: TextOp; values: string[] }): boolean {
  const mv = mine.values.map(normText).filter(Boolean);
  const ov = other.values.map(normText).filter(Boolean);
  if (mv.length === 0 || ov.length === 0) return false;
  switch (other.op) {
    case "contains": return mv.every((w) => w.includes(ov[0]!));
    case "starts_with": return (mine.op === "starts_with" || mine.op === "is") && mv.every((w) => w.startsWith(ov[0]!));
    case "ends_with": return (mine.op === "ends_with" || mine.op === "is") && mv.every((w) => w.endsWith(ov[0]!));
    case "is": return mine.op === "is" && mv.every((w) => w === ov[0]);
    case "one_of": {
      const set = new Set(ov);
      return (mine.op === "is" || mine.op === "one_of") && mv.every((w) => set.has(w));
    }
    default: return false;
  }
}

/** OTHER (a rule above) fits everything MINE fits when every one of
 *  OTHER's conditions is implied by one of MINE's — OTHER asks for
 *  the same or less on every dimension it mentions, and its date
 *  window is no narrower. (C124: this used to compare the
 *  conditions' raw JSON, so a legacy "shop contains Harbor" never
 *  covered a builder's "shop starts with Harbor, more than $50" —
 *  and the can-never-run warning simply never showed.) */
export function ruleCovers(other: RuleDef, mine: RuleDef): boolean {
  if (other.combine !== "all" || mine.combine !== "all") {
    // With "any" on either side, subset reasoning does not hold —
    // only the same conditions, in any order, cover.
    const a = other.conditions.map(canonCond).sort();
    const b = mine.conditions.map(canonCond).sort();
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }
  if (other.startsOn && (!mine.startsOn || mine.startsOn < other.startsOn)) return false;
  if (other.endsOn && (!mine.endsOn || mine.endsOn > other.endsOn)) return false;
  for (const oc of other.conditions) {
    const ot = textOf(oc);
    if (ot) {
      const hit = mine.conditions.some((mc) => {
        const mt = textOf(mc);
        return mt !== null && mc.kind === oc.kind && (textCondInside(mt, ot) || canonCond(mc) === canonCond(oc));
      });
      if (!hit) return false;
    } else if (!mine.conditions.some((mc) => mc.kind === oc.kind && canonCond(mc) === canonCond(oc))) {
      return false;
    }
  }
  return true;
}

export function ruleWarnings(
  rule: RuleDef,
  allRules: RuleDef[],
  purchases: RulePurchase[],
  ctx: RuleContext,
): string[] {
  const out: string[] = [];
  const broken = ruleBrokenReason(rule, ctx);
  if (broken) out.push(`This rule is paused: ${broken}.`);
  if (rule.conditions.length === 0) out.push("This rule has no conditions — it fits every purchase.");
  let matched = 0;
  for (const p of purchases) if (ruleMatches(rule, p)) matched += 1;
  if (purchases.length > 0 && matched === 0) out.push("No purchases fit this rule yet.");
  if (purchases.length >= 4 && matched > purchases.length / 4) {
    out.push(`This rule fits ${matched} of ${purchases.length} purchases — more than a quarter of everything.`);
  }
  // Shadowed: an active rule above that fits everything this rule
  // fits (ruleCovers) and already sets everything this rule sets.
  const fieldsOf = (r: RuleDef): Set<string> => new Set(r.actions.map((a) => a.kind === "labels" || a.kind === "note" ? "" : a.kind).filter(Boolean));
  const mine = fieldsOf(rule);
  if (mine.size > 0) {
    for (const other of allRules) {
      if (other.ruleId === rule.ruleId || !other.active || other.priority >= rule.priority) continue;
      if (ruleBrokenReason(other, ctx)) continue;
      if (!ruleCovers(other, rule)) continue;
      const otherFields = fieldsOf(other);
      if ([...mine].every((f) => otherFields.has(f))) {
        // C126: the rule above decides the same KINDS of things
        // first — not necessarily the same values (its category can
        // differ from this one's), so the sentence says "decides
        // first", never "does what it does".
        out.push("A rule above fits everything this one fits and decides the same things first — this one can never run.");
        break;
      }
    }
  }
  return out;
}
