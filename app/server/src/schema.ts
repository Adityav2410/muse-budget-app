// Drizzle schema for Budget v2.
//
// The app is a fast layer over one Google Sheets workbook ("Household budget").
// These tables are the local snapshot the screens read in milliseconds, plus
// the durable write outbox. Sheets stays the record: a refresh replaces the
// snapshot from the workbooks, and every user edit is applied here at once
// and queued in pending_writes for the drainer to land in the Sheets.
//
// Amounts in the snapshot are dollars as stored in the Sheets; the client
// converts to whole cents once, in adapter.ts (guide §4.6).

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One row (id = 1): the workbook ids this deployment is bound to. Written
 *  only by the setup/bootstrap flow — never a code default (guide X3). */
export const deploymentConfig = sqliteTable("deployment_config", {
  id: integer("id").primaryKey(),
  ledgerId: text("ledger_id").notNull().default(""),
  planId: text("plan_id").notNull().default(""),
});

/** One row (id = 1): when the current snapshot was saved and how big it is. */
export const snapshotMeta = sqliteTable("snapshot_meta", {
  id: integer("id").primaryKey(),
  savedAt: integer("saved_at", { mode: "timestamp_ms" }).notNull(),
  txnCount: integer("txn_count").notNull().default(0),
});

/** Ledger TRANSACTIONS rows (29 columns A–AC, read by header name).
 *  Amount convention: positive = money out, negative = money in. */
export const transactions = sqliteTable("txns", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  txnId: text("txn_id").notNull(),
  date: text("date").notNull(), // YYYY-MM-DD
  month: text("month").notNull(), // YYYY-MM
  accountId: text("account_id").notNull(),
  accountName: text("account_name").notNull(),
  merchant: text("merchant").notNull(),
  description: text("description").notNull(),
  amount: real("amount").notNull(),
  category: text("category").notNull(),
  categoryId: text("category_id").notNull().default(""),
  grp: text("grp").notNull(),
  categorySource: text("category_source").notNull(),
  isTransfer: integer("is_transfer").notNull().default(0),
  transferPairId: text("transfer_pair_id").notNull().default(""),
  excludeFromReports: integer("exclude_from_reports").notNull().default(0),
  needsReview: integer("needs_review").notNull().default(0),
  reviewReason: text("review_reason").notNull().default(""),
  note: text("note").notNull().default(""),
  source: text("source").notNull().default(""),
  sourceRef: text("source_ref").notNull().default(""),
  splitParentId: text("split_parent_id").notNull().default(""),
  isSplitChild: integer("is_split_child").notNull().default(0),
  tags: text("tags").notNull().default(""),
  reviewed: integer("reviewed").notNull().default(0),
  pending: integer("pending").notNull().default(0),
  pendingSourceRef: text("pending_source_ref").notNull().default(""),
  paidFromGoalId: text("paid_from_goal_id").notNull().default(""),
  confirmedBy: text("confirmed_by").notNull().default(""),
  importId: text("import_id").notNull().default(""),
  deletedAt: text("deleted_at").notNull().default(""),
});

/** Staging copy of txns: a refresh fills this, then swaps it into txns in
 *  one batch, so a half-finished refresh never shows partial data. */
export const stagingTransactions = sqliteTable("staging_txns", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  txnId: text("txn_id").notNull(),
  date: text("date").notNull(),
  month: text("month").notNull(),
  accountId: text("account_id").notNull(),
  accountName: text("account_name").notNull(),
  merchant: text("merchant").notNull(),
  description: text("description").notNull(),
  amount: real("amount").notNull(),
  category: text("category").notNull(),
  categoryId: text("category_id").notNull().default(""),
  grp: text("grp").notNull(),
  categorySource: text("category_source").notNull(),
  isTransfer: integer("is_transfer").notNull().default(0),
  transferPairId: text("transfer_pair_id").notNull().default(""),
  excludeFromReports: integer("exclude_from_reports").notNull().default(0),
  needsReview: integer("needs_review").notNull().default(0),
  reviewReason: text("review_reason").notNull().default(""),
  note: text("note").notNull().default(""),
  source: text("source").notNull().default(""),
  sourceRef: text("source_ref").notNull().default(""),
  splitParentId: text("split_parent_id").notNull().default(""),
  isSplitChild: integer("is_split_child").notNull().default(0),
  tags: text("tags").notNull().default(""),
  reviewed: integer("reviewed").notNull().default(0),
  pending: integer("pending").notNull().default(0),
  pendingSourceRef: text("pending_source_ref").notNull().default(""),
  paidFromGoalId: text("paid_from_goal_id").notNull().default(""),
  confirmedBy: text("confirmed_by").notNull().default(""),
  importId: text("import_id").notNull().default(""),
  deletedAt: text("deleted_at").notNull().default(""),
});

/** CATEGORIES rows, including the Phase-2 columns: kind, sort_order,
 *  rollover_start_month, rollover_opening. */
export const categoryMeta = sqliteTable("category_meta", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  categoryId: text("category_id").notNull().default(""),
  name: text("name").notNull(),
  grp: text("grp").notNull().default(""),
  type: text("type").notNull().default("expense"), // income | expense | transfer
  rollover: integer("rollover").notNull().default(0),
  excludeFromBudget: integer("exclude_from_budget").notNull().default(0),
  active: integer("active").notNull().default(1),
  notes: text("notes").notNull().default(""),
  budgetType: text("budget_type").notNull().default("monthly"),
  baseMonthlyAmount: real("base_monthly_amount"),
  annualAmount: real("annual_amount"),
  kind: text("kind").notNull().default(""), // bill | everyday | irregular | saving | income | transfer
  sortOrder: integer("sort_order").notNull().default(0),
  rolloverStartMonth: text("rollover_start_month").notNull().default(""), // YYYY-MM
  rolloverOpening: real("rollover_opening").notNull().default(0),
  icon: text("icon").notNull().default(""),
  /** Annual (phase 3): the CATEGORIES tab's appended columns — yearly_amount,
   *  annual_type, due_month, read by header name. annual_type set ("once" |
   *  "through") ⇒ the category belongs to the Annual group; yearly_amount is
   *  the stored truth and the monthly amount is always derived from it. */
  yearlyAmount: real("yearly_amount"),
  annualType: text("annual_type").notNull().default(""), // "" | once | through
  dueMonth: integer("due_month"), // 1–12, paid-once only
  /** C75: how the amount was entered — "year" (the stored yearly amount
   *  is the truth) or "month" (the months are the truth and the yearly
   *  figure is their sum). "" = unset: Annual categories read as "year",
   *  the rest of the merged group as "month". Appended CATEGORIES
   *  columns entry_basis / set_aside_monthly, read by header name. */
  entryBasis: text("entry_basis").notNull().default(""), // "" | year | month
  /** C75: a paid-once category's own monthly set-aside (dollars), when
   *  the person typed one instead of the automatic amount. Null = the
   *  set-aside is automatic. */
  setAsideMonthly: real("set_aside_monthly"),
  /** C104: the currency this category's amounts are typed in ("" =
   *  the main currency). The typed amounts stay stored in it; totals
   *  convert on read. Appended CATEGORIES column `currency`. */
  currency: text("currency").notNull().default(""),
  /** C141: the id of the category's GROUP (what it is about — Housing,
   *  Food, Car and transport), separate from its kind (how it is
   *  planned). Appended CATEGORIES column `group_id`, read by header
   *  name; "" = no group stored yet, and the client falls back to the
   *  default set by name, then by kind. The group list itself (names,
   *  colours, order, the whole-group budget switch) lives in the
   *  SETTINGS value `category_groups`, so renaming a group touches no
   *  category row, and rules/items/history follow this id, never a
   *  name. */
  groupId: text("group_id").notNull().default(""),
});

/** One row per (month, category) from the Plan workbook's YYYY_MONTHLY_BUDGET
 *  tabs, linked to categories through the PLAN_LINES tab (category_id), never
 *  by name (B7/B8). monthly = the Monthly cell; override = the Ovr cell for
 *  that month when set. Net budget moves are applied on read (B5). */
export const planLines = sqliteTable("plan_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull(), // YYYY-MM
  categoryId: text("category_id").notNull().default(""),
  line: text("line").notNull(), // plan-tab label (display only)
  section: text("section").notNull().default(""),
  monthly: real("monthly").notNull().default(0),
  override: real("override"),
  planRow: integer("plan_row").notNull().default(0), // 1-based row in the year tab
});

/** Per-source planned income rows from the Plan workbook's YYYY_INCOME tabs. */
export const incomeLines = sqliteTable("income_lines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull(),
  line: text("line").notNull(),
  planned: real("planned").notNull().default(0),
  planRow: integer("plan_row").notNull().default(0),
});

/** GOALS rows (new model): progress is never read from current_amount —
 *  it is calculated from GOAL_ENTRIES and GOAL_ACCOUNTS (guide Part 2). */
export const goals = sqliteTable("goals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  goalId: text("goal_id").notNull(),
  name: text("name").notNull(),
  targetAmount: real("target_amount").notNull().default(0),
  monthlyPlanned: real("monthly_planned"),
  targetDate: text("target_date"),
  status: text("status").notNull().default("active"),
  notes: text("notes").notNull().default(""),
  goalType: text("goal_type").notNull().default("save_up"), // save_up | pay_down
  active: integer("active").notNull().default(1),
  priority: integer("priority").notNull().default(0),
  spendingReducesProgress: integer("spending_reduces_progress").notNull().default(0),
  debtAccountId: text("debt_account_id").notNull().default(""),
  startingDebt: real("starting_debt"),
  planCategoryId: text("plan_category_id").notNull().default(""),
  refill: integer("refill").notNull().default(0),
  keepIn: text("keep_in").notNull().default(""),
  /** C119b: the currency the goal's TARGET is written in — a new
   *  column at the END of the Goals tab, read by header name. "" =
   *  the row predates the column: it means the currency the household
   *  had when the goal was saved (USD for existing rows), never
   *  today's main currency. New saves stamp a code. */
  currency: text("currency").notNull().default(""),
});

/** GOAL_ACCOUNTS rows: mode whole = the account's whole balance counts for
 *  the goal; part = entries count, capped at fixed_amount when set. */
export const goalAccounts = sqliteTable("goal_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  goalId: text("goal_id").notNull(),
  accountId: text("account_id").notNull(),
  mode: text("mode").notNull().default("part"), // whole | part
  fixedAmount: real("fixed_amount"),
});

/** GOAL_ENTRIES rows: a goal's saved amount is the sum of its entries
 *  (plus whole-account balances). kind: opening | contribution | transfer |
 *  withdrawal | spend | move | adjustment. Negative amount takes money away. */
export const goalEntries = sqliteTable("goal_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  entryId: text("entry_id").notNull(),
  goalId: text("goal_id").notNull(),
  date: text("date").notNull().default(""),
  amount: real("amount").notNull().default(0),
  kind: text("kind").notNull().default("contribution"),
  txnId: text("txn_id").notNull().default(""),
  accountId: text("account_id").notNull().default(""),
  note: text("note").notNull().default(""),
  createdBy: text("created_by").notNull().default(""),
  state: text("state").notNull().default("moved"), // set_aside | moved
  matchTxnId: text("match_txn_id").notNull().default(""),
});

/** ACCOUNTS rows. The two old budget switches are merged on read into one
 *  "Show in budget" value (M13): include_in_budget = Yes and
 *  hide_from_budget = No. */
export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  accountId: text("account_id").notNull(),
  name: text("name").notNull(),
  institution: text("institution").notNull().default(""),
  last4: text("last4").notNull().default(""),
  acctType: text("acct_type").notNull().default(""),
  owner: text("owner").notNull().default(""),
  ingestionMode: text("ingestion_mode").notNull().default(""),
  includeInBudget: integer("include_in_budget").notNull().default(1),
  active: integer("active").notNull().default(1),
  notes: text("notes").notNull().default(""),
  currentBalance: real("current_balance"),
  balanceUpdatedAt: text("balance_updated_at").notNull().default(""),
  apy: real("apy"),
  hideFromBudget: integer("hide_from_budget").notNull().default(0),
  hideFromNetWorth: integer("hide_from_net_worth").notNull().default(0),
  connectionStatus: text("connection_status").notNull().default(""),
  creditLimit: real("credit_limit"),
  plaidAccountId: text("plaid_account_id").notNull().default(""),
  balanceAsOf: text("balance_as_of").notNull().default(""),
  /** Per-account import preference (S6): 1 = statement amounts are flipped
   *  for this account. Local-only convenience, kept with the snapshot. */
  flipSigns: integer("flip_signs").notNull().default(0),
  currency: text("currency").notNull().default("USD"),
  acctKind: text("acct_kind").notNull().default(""),
  sentBy: text("sent_by").notNull().default(""),
  counted: integer("counted"), // null = not recorded in the sheet; fall back to hide_from_net_worth
  valueChangedAt: text("value_changed_at").notNull().default(""),
  endsOn: text("ends_on").notNull().default(""),
  interestPct: real("interest_pct"),
  remindMonths: integer("remind_months"),
  dueDay: integer("due_day"),
  /** C133: where the account or thing is (a country name, "" = not
   *  set — never guessed from the currency). Appended ACCOUNTS
   *  columns country / share_pct / loan_link_id / ended_on /
   *  paid_amount / paid_date, read by header name. */
  country: text("country").notNull().default(""),
  /** C133: your share of a thing you own, in percent (100 = all of
   *  it). Null = 100. Only the share counts in net worth. */
  sharePct: real("share_pct"),
  /** C133: the account_id of the loan on this thing, "" = none. The
   *  loan still stands once as its own row and is counted once. */
  loanLinkId: text("loan_link_id").notNull().default(""),
  /** C133: the date this was sold or went away (YYYY-MM-DD, "" =
   *  still held). It leaves net worth from that date; its past stays. */
  endedOn: text("ended_on").notNull().default(""),
  /** C133: what you paid for a thing you own, in its own currency —
   *  with paid_date it becomes the first dated value line. */
  paidAmount: real("paid_amount"),
  paidDate: text("paid_date").notNull().default(""),
});

/** REVIEW_QUEUE rows, with assigned_to + question for Ask partner (F10). */
export const reviewItems = sqliteTable("review_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: text("item_id").notNull(),
  createdAt: text("created_at").notNull().default(""),
  txnId: text("txn_id").notNull().default(""),
  date: text("date").notNull().default(""),
  accountName: text("account_name").notNull().default(""),
  merchant: text("merchant").notNull().default(""),
  amount: real("amount").notNull().default(0),
  issue: text("issue").notNull().default(""),
  options: text("options").notNull().default(""),
  status: text("status").notNull().default("open"),
  suggestedAction: text("suggested_action").notNull().default(""),
  suggestedCategory: text("suggested_category").notNull().default(""),
  suggestionReason: text("suggestion_reason").notNull().default(""),
  suggestionConfidence: text("suggestion_confidence").notNull().default(""),
  assignedTo: text("assigned_to").notNull().default(""),
  question: text("question").notNull().default(""),
});

/** RECURRING rows: bills and subscriptions. due_day + paid_txn_id +
 *  payday_override are the Phase-2 columns (F4/F8). */
export const recurringItems = sqliteTable("recurring_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  recurringId: text("recurring_id").notNull(),
  merchant: text("merchant").notNull(),
  accountId: text("account_id").notNull().default(""),
  category: text("category").notNull().default(""),
  categoryId: text("category_id").notNull().default(""),
  cadence: text("cadence").notNull().default(""),
  typicalAmount: real("typical_amount").notNull().default(0),
  amountVariancePct: real("amount_variance_pct").notNull().default(0),
  lastDate: text("last_date").notNull().default(""),
  nextExpectedDate: text("next_expected_date").notNull().default(""),
  status: text("status").notNull().default("to_review"),
  isIncome: integer("is_income").notNull().default(0),
  dueDay: integer("due_day"),
  paidTxnId: text("paid_txn_id").notNull().default(""),
  paydayOverride: text("payday_override").notNull().default(""),
});

/** BUDGET_MOVES rows (append-only). A month's amount is recalculated on
 *  read as (this-month edit or monthly amount) + net moves (B5). */
export const budgetMoves = sqliteTable("budget_moves", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  moveId: text("move_id").notNull(),
  createdAt: text("created_at").notNull().default(""),
  effectiveMonth: text("effective_month").notNull(),
  fromCategory: text("from_category").notNull().default(""), // category_id or "unassigned"
  toCategory: text("to_category").notNull().default(""),
  amount: real("amount").notNull().default(0),
  moveType: text("move_type").notNull().default(""),
  reason: text("reason").notNull().default(""),
  requestedBy: text("requested_by").notNull().default(""),
  status: text("status").notNull().default("applied"),
  reversesMoveId: text("reverses_move_id").notNull().default(""),
});

/** BUDGET_HISTORY rows: base changes, month edits and resets. */
export const budgetHistory = sqliteTable("budget_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  historyId: text("history_id").notNull(),
  recordedAt: text("recorded_at").notNull().default(""),
  category: text("category").notNull().default(""),
  effectiveMonth: text("effective_month").notNull().default(""),
  changeType: text("change_type").notNull().default(""),
  oldAmount: real("old_amount"),
  newAmount: real("new_amount"),
  reason: text("reason").notNull().default(""),
  source: text("source").notNull().default(""),
});

/** ACTION_LOG rows (F1): one per user action, with the payload undo needs.
 *  payload holds JSON: { before, after, meta } in sheet terms. */
export const actionLog = sqliteTable("action_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actionId: text("action_id").notNull(),
  at: text("at").notNull().default(""),
  actor: text("actor").notNull().default(""),
  action: text("action").notNull().default(""),
  summary: text("summary").notNull().default(""),
  undoOf: text("undo_of").notNull().default(""),
  undoneBy: text("undone_by").notNull().default(""),
  payload: text("payload").notNull().default("{}"),
});

/** RULES rows in priority order. */
export const rules = sqliteTable("rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleId: text("rule_id").notNull(),
  priority: integer("priority").notNull().default(0),
  name: text("name").notNull().default(""),
  matchType: text("match_type").notNull().default(""),
  matchValue: text("match_value").notNull().default(""),
  accountScope: text("account_scope").notNull().default(""),
  amountCondition: text("amount_condition").notNull().default(""),
  actionCategory: text("action_category").notNull().default(""),
  actionNotes: text("action_notes").notNull().default(""),
  source: text("source").notNull().default(""),
  active: integer("active").notNull().default(1),
  /** Rule builder (C116): columns APPENDED at the end of the RULES tab
   *  — the builder's conditions and actions as JSON text (data only,
   *  never a formula or code) and the rule's plain sentence. Empty =
   *  a legacy rule read from the old columns alone. */
  conditionsJson: text("conditions_json").notNull().default(""),
  actionsJson: text("actions_json").notNull().default(""),
  sentence: text("sentence").notNull().default(""),
});

/** MERCHANTS rows: merchant → default category history. */
export const merchantMappings = sqliteTable("merchant_mappings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  merchant: text("merchant").notNull().default(""),
  totalTxns: integer("total_txns").notNull().default(0),
  sampledRecent: integer("sampled_recent").notNull().default(0),
  defaultCategory: text("default_category").notNull().default(""),
  defaultShare: real("default_share").notNull().default(0),
  mix: text("mix").notNull().default(""),
  treatment: text("treatment").notNull().default(""),
  notes: text("notes").notNull().default(""),
});

/** MONTHLY_MERCHANT rollup rows (engine-written; read-only here). */
export const monthlyMerchant = sqliteTable("monthly_merchant", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull(),
  merchant: text("merchant").notNull().default(""),
  spentOut: real("spent_out").notNull().default(0),
  receivedIn: real("received_in").notNull().default(0),
  txnCount: integer("txn_count").notNull().default(0),
  excludedFromBudget: integer("excluded_from_budget").notNull().default(0),
});

/** NET_WORTH holdings (Plan workbook). One net-worth calculation is shared
 *  by the Accounts screen and the reports (M14). */
export const netWorthHoldings = sqliteTable("net_worth_holdings", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  holdingId: text("holding_id").notNull(),
  section: text("section").notNull().default(""),
  name: text("name").notNull().default(""),
  kind: text("kind").notNull().default("asset"),
  source: text("source").notNull().default("manual"),
  accountId: text("account_id").notNull().default(""),
  currency: text("currency").notNull().default("USD"),
  balanceNative: real("balance_native"),
  overrideBalance: real("override_balance"),
  asOf: text("as_of").notNull().default(""),
  notes: text("notes").notNull().default(""),
});

export const netWorthSnapshots = sqliteTable("net_worth_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  totalUsd: real("total_usd").notNull().default(0),
  assetsUsd: real("assets_usd").notNull().default(0),
  liabilitiesUsd: real("liabilities_usd").notNull().default(0),
  fxUsdInr: real("fx_usd_inr").notNull().default(0),
});

/** BALANCE_SNAPSHOTS rows: one balance per priced account per day. Also
 *  where an imported statement's closing balance lands, dated at the
 *  statement's closing date (S5). */
export const balanceSnapshots = sqliteTable("balance_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  date: text("date").notNull(),
  accountId: text("account_id").notNull(),
  balance: real("balance").notNull(),
  source: text("source").notNull().default(""),
  /** C133: the note typed with a dated value update ("" = none).
   *  Appended BALANCE_SNAPSHOTS column `note`, read by header name. */
  note: text("note").notNull().default(""),
});

/** STATEMENT_IMPORTS rows: one per committed (or previewed) import. */
export const statementImports = sqliteTable("statement_imports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  importId: text("import_id").notNull(),
  createdAt: text("created_at").notNull().default(""),
  accountId: text("account_id").notNull().default(""),
  fileName: text("file_name").notNull().default(""),
  rowCount: integer("row_count").notNull().default(0),
  status: text("status").notNull().default(""),
  note: text("note").notNull().default(""),
});

/** TAGS vocabulary rows. */
export const tagDefs = sqliteTable("tag_defs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tagId: text("tag_id").notNull(),
  name: text("name").notNull(),
  color: text("color").notNull().default(""),
});

/** SPLIT_TEMPLATES rows. */
export const splitTemplates = sqliteTable("split_templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  templateId: text("template_id").notNull(),
  merchant: text("merchant").notNull().default(""),
  name: text("name").notNull().default(""),
  partsJson: text("parts_json").notNull().default("[]"),
  active: integer("active").notNull().default(1),
});

/** SETTINGS key/value rows from the Ledger SETTINGS tab (schema_version,
 *  time_zone, currency, budget_mode, alert thresholds, fx, …). */
export const settingsKv = sqliteTable("settings_kv", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull(),
  value: text("value").notNull().default(""),
  notes: text("notes").notNull().default(""),
});

/** The Plan workbook's tabs as discovered on refresh (title + gid), so tab
 *  numbers are always looked up by name, never assumed (X3). */
export const workbookTabs = sqliteTable("workbook_tabs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workbook: text("workbook").notNull(), // ledger | plan
  name: text("name").notNull().default(""),
  gid: integer("gid").notNull().default(0),
});

/** The durable write outbox (design §14). Every user action applies to the
 *  snapshot at once and records its Sheets writes here as ordered primitive
 *  ops. The drainer replays them: batchable cell writes coalesce per cell
 *  and flush as one batchUpdate per workbook (~2 s quiet, 10 s max, ~50
 *  writes); appends and structural ops are the immediate lane and run at
 *  once, flushing the batchable lane first when order touches the same
 *  entity. Appends are appendOnce: before adding a row the drainer checks
 *  whether a row with that ID already landed (C5/A1/A2), and a retried
 *  action completes only its remaining steps (steps_done). */
export const pendingWrites = sqliteTable("pending_writes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  writeId: text("write_id").notNull(),
  actionId: text("action_id").notNull().default(""),
  label: text("label").notNull().default(""),
  entityKey: text("entity_key").notNull().default(""),
  lane: text("lane").notNull().default("batch"), // batch | now
  opsJson: text("ops_json").notNull().default("[]"),
  stepsDone: integer("steps_done").notNull().default(0),
  status: text("status").notNull().default("pending"), // pending | syncing | failed
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error").notNull().default(""),
  createdAt: text("created_at").notNull().default(""),
  nextRetryAt: integer("next_retry_at").notNull().default(0),
  claimedAt: integer("claimed_at").notNull().default(0),
});

/** OWED rows (hidden tab): money owed to the household — a split share or an
 *  expected refund. Open rows are not in net worth and are not income when
 *  they arrive. */
export const owedItems = sqliteTable("owed_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  owedId: text("owed_id").notNull(),
  kind: text("kind").notNull().default("person"), // person | refund
  name: text("name").notNull().default(""),
  what: text("what").notNull().default(""),
  amount: real("amount").notNull().default(0),
  currency: text("currency").notNull().default("USD"),
  due: text("due").notNull().default(""),
  txnId: text("txn_id").notNull().default(""),
  status: text("status").notNull().default("open"), // open | arrived | dropped
  arrivedTxnId: text("arrived_txn_id").notNull().default(""),
  createdBy: text("created_by").notNull().default(""),
});

/** RATES rows (hidden tab): the conversion rate for one currency in one
 *  month. Past months keep the rate they had. rate = units of the currency
 *  per 1 unit of the main currency (e.g. INR per USD). */
export const fxRates = sqliteTable("fx_rates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull(), // YYYY-MM
  currency: text("currency").notNull(),
  rate: real("rate").notNull().default(0),
  source: text("source").notNull().default(""),
});

/** CHECKINS rows (hidden tab): the shared weekly check-in, four steps. */
export const checkins = sqliteTable("checkins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  weekStart: text("week_start").notNull(),
  step: text("step").notNull(),
  doneBy: text("done_by").notNull().default(""),
  doneAt: text("done_at").notNull().default(""),
});

/** Sync tab rows as last seen: one per (writer, tab). checkChanges compares
 *  the sheet's versions against these to decide what to re-read. */
export const syncVersions = sqliteTable("sync_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  writer: text("writer").notNull(),
  tab: text("tab").notNull(),
  version: integer("version").notNull().default(0),
  changedAt: text("changed_at").notNull().default(""),
});

/** One row per drained batch: when it ran, what it held, how it ended. The
 *  Google Sheet screen reads these as "past batches". */
export const batchLog = sqliteTable("batch_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  batchId: text("batch_id").notNull(),
  at: text("at").notNull().default(""),
  label: text("label").notNull().default(""),
  result: text("result").notNull().default(""),
  tabs: text("tabs").notNull().default(""),
});

/** ITEMS rows (C41): the item lists inside budget categories. An item is
 *  a named part of a category's total — the total itself stays in the
 *  plan (or, for an Annual category, in the category's yearly amount),
 *  and "Everything else" is worked out on read, never stored. amount is
 *  the stored amount in dollars: per month when period is "monthly",
 *  per year when "yearly". first_month/last_month bound the months the
 *  item counts in (last_month "" = runs on), which is how "just this
 *  month" vs "this and future months" is stored. */
export const budgetItems = sqliteTable("budget_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  itemId: text("item_id").notNull(),
  categoryId: text("category_id").notNull().default(""),
  name: text("name").notNull().default(""),
  amount: real("amount").notNull().default(0),
  period: text("period").notNull().default("monthly"), // monthly | yearly
  dueMonth: integer("due_month"), // 1–12, yearly items only
  firstMonth: text("first_month").notNull().default(""), // YYYY-MM
  lastMonth: text("last_month").notNull().default(""), // YYYY-MM or ""
  /** C104: the currency this item's amount is typed in ("" = the
   *  category's currency). Appended ITEMS column `currency`. */
  currency: text("currency").notNull().default(""),
  /** C131: charged automatically — the charge comes back by itself.
   *  Appended ITEMS columns charged_automatically / charge_day /
   *  charge_month, read by header name; a sheet without them reads
   *  as off. */
  autoCharge: integer("auto_charge").notNull().default(0),
  chargeDay: integer("charge_day"),
  chargeMonth: integer("charge_month"),
  /** C135: the item's full rhythm spec (the serialized Rhythm from
   *  client/src/rhythm.ts) when it repeats on a rhythm the monthly /
   *  yearly period alone cannot say — every 2 weeks, twice a month,
   *  every 3 months, an end date. Appended ITEMS column `rhythm`,
   *  read by header name; "" = the plain period rhythm. */
  rhythm: text("rhythm").notNull().default(""),
});

/** Small local key/value state that is not household data: this app's sync
 *  writer id and the last successful check time. Never written to the sheet
 *  as bookkeeping (the check time stays in the app, per the sync design). */
export const appState = sqliteTable("app_state", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull(),
  value: text("value").notNull().default(""),
});

/** Each tab's cells as last read from or written to the sheet, so an action
 *  can work out its change without waiting for Google. Rebuilt by every
 *  refresh; never the record itself. `tab` is the logical tab name. */
export const sheetMirror = sqliteTable("sheet_mirror", {
  tab: text("tab").primaryKey(),
  rowsJson: text("rows_json").notNull(),
});
