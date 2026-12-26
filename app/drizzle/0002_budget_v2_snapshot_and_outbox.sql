DROP TABLE IF EXISTS entries;
--> statement-breakpoint
DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
CREATE TABLE deployment_config (
  id INTEGER PRIMARY KEY,
  ledger_id TEXT NOT NULL DEFAULT '',
  plan_id TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE snapshot_meta (
  id INTEGER PRIMARY KEY,
  saved_at INTEGER NOT NULL,
  txn_count INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE txns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  txn_id TEXT NOT NULL,
  date TEXT NOT NULL,
  month TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  merchant TEXT NOT NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  category TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  grp TEXT NOT NULL,
  category_source TEXT NOT NULL,
  is_transfer INTEGER NOT NULL DEFAULT 0,
  transfer_pair_id TEXT NOT NULL DEFAULT '',
  exclude_from_reports INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  review_reason TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  source_ref TEXT NOT NULL DEFAULT '',
  split_parent_id TEXT NOT NULL DEFAULT '',
  is_split_child INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '',
  reviewed INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  pending_source_ref TEXT NOT NULL DEFAULT '',
  paid_from_goal_id TEXT NOT NULL DEFAULT '',
  confirmed_by TEXT NOT NULL DEFAULT '',
  import_id TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE staging_txns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  txn_id TEXT NOT NULL,
  date TEXT NOT NULL,
  month TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  merchant TEXT NOT NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  category TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  grp TEXT NOT NULL,
  category_source TEXT NOT NULL,
  is_transfer INTEGER NOT NULL DEFAULT 0,
  transfer_pair_id TEXT NOT NULL DEFAULT '',
  exclude_from_reports INTEGER NOT NULL DEFAULT 0,
  needs_review INTEGER NOT NULL DEFAULT 0,
  review_reason TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  source_ref TEXT NOT NULL DEFAULT '',
  split_parent_id TEXT NOT NULL DEFAULT '',
  is_split_child INTEGER NOT NULL DEFAULT 0,
  tags TEXT NOT NULL DEFAULT '',
  reviewed INTEGER NOT NULL DEFAULT 0,
  pending INTEGER NOT NULL DEFAULT 0,
  pending_source_ref TEXT NOT NULL DEFAULT '',
  paid_from_goal_id TEXT NOT NULL DEFAULT '',
  confirmed_by TEXT NOT NULL DEFAULT '',
  import_id TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE category_meta (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  grp TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'expense',
  rollover INTEGER NOT NULL DEFAULT 0,
  exclude_from_budget INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  budget_type TEXT NOT NULL DEFAULT 'monthly',
  base_monthly_amount REAL,
  annual_amount REAL,
  kind TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  rollover_start_month TEXT NOT NULL DEFAULT '',
  rollover_opening REAL NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE plan_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  line TEXT NOT NULL,
  section TEXT NOT NULL DEFAULT '',
  monthly REAL NOT NULL DEFAULT 0,
  override REAL,
  plan_row INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE income_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  line TEXT NOT NULL,
  planned REAL NOT NULL DEFAULT 0,
  plan_row INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id TEXT NOT NULL,
  name TEXT NOT NULL,
  target_amount REAL NOT NULL DEFAULT 0,
  monthly_planned REAL,
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  notes TEXT NOT NULL DEFAULT '',
  goal_type TEXT NOT NULL DEFAULT 'save_up',
  active INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  spending_reduces_progress INTEGER NOT NULL DEFAULT 0,
  debt_account_id TEXT NOT NULL DEFAULT '',
  starting_debt REAL,
  plan_category_id TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE goal_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'part',
  fixed_amount REAL
);
--> statement-breakpoint
CREATE TABLE goal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  date TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'contribution',
  txn_id TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  name TEXT NOT NULL,
  institution TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '',
  acct_type TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  ingestion_mode TEXT NOT NULL DEFAULT '',
  include_in_budget INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  current_balance REAL,
  balance_updated_at TEXT NOT NULL DEFAULT '',
  apy REAL,
  hide_from_budget INTEGER NOT NULL DEFAULT 0,
  hide_from_net_worth INTEGER NOT NULL DEFAULT 0,
  connection_status TEXT NOT NULL DEFAULT '',
  credit_limit REAL,
  plaid_account_id TEXT NOT NULL DEFAULT '',
  balance_as_of TEXT NOT NULL DEFAULT '',
  flip_signs INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE review_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  txn_id TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  merchant TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  issue TEXT NOT NULL DEFAULT '',
  options TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  suggested_action TEXT NOT NULL DEFAULT '',
  suggested_category TEXT NOT NULL DEFAULT '',
  suggestion_reason TEXT NOT NULL DEFAULT '',
  suggestion_confidence TEXT NOT NULL DEFAULT '',
  assigned_to TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE recurring_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recurring_id TEXT NOT NULL,
  merchant TEXT NOT NULL,
  account_id TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  category_id TEXT NOT NULL DEFAULT '',
  cadence TEXT NOT NULL DEFAULT '',
  typical_amount REAL NOT NULL DEFAULT 0,
  amount_variance_pct REAL NOT NULL DEFAULT 0,
  last_date TEXT NOT NULL DEFAULT '',
  next_expected_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'to_review',
  is_income INTEGER NOT NULL DEFAULT 0,
  due_day INTEGER,
  paid_txn_id TEXT NOT NULL DEFAULT '',
  payday_override TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE budget_moves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  move_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  effective_month TEXT NOT NULL,
  from_category TEXT NOT NULL DEFAULT '',
  to_category TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  move_type TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  requested_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'applied',
  reverses_move_id TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE budget_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  history_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  effective_month TEXT NOT NULL DEFAULT '',
  change_type TEXT NOT NULL DEFAULT '',
  old_amount REAL,
  new_amount REAL,
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE action_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  undo_of TEXT NOT NULL DEFAULT '',
  undone_by TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE TABLE rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  match_type TEXT NOT NULL DEFAULT '',
  match_value TEXT NOT NULL DEFAULT '',
  account_scope TEXT NOT NULL DEFAULT '',
  amount_condition TEXT NOT NULL DEFAULT '',
  action_category TEXT NOT NULL DEFAULT '',
  action_notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE merchant_mappings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant TEXT NOT NULL DEFAULT '',
  total_txns INTEGER NOT NULL DEFAULT 0,
  sampled_recent INTEGER NOT NULL DEFAULT 0,
  default_category TEXT NOT NULL DEFAULT '',
  default_share REAL NOT NULL DEFAULT 0,
  mix TEXT NOT NULL DEFAULT '',
  treatment TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE monthly_merchant (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  merchant TEXT NOT NULL DEFAULT '',
  spent_out REAL NOT NULL DEFAULT 0,
  received_in REAL NOT NULL DEFAULT 0,
  txn_count INTEGER NOT NULL DEFAULT 0,
  excluded_from_budget INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE net_worth_holdings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  holding_id TEXT NOT NULL,
  section TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'asset',
  source TEXT NOT NULL DEFAULT 'manual',
  account_id TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  balance_native REAL,
  override_balance REAL,
  as_of TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE net_worth_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  total_usd REAL NOT NULL DEFAULT 0,
  assets_usd REAL NOT NULL DEFAULT 0,
  liabilities_usd REAL NOT NULL DEFAULT 0,
  fx_usd_inr REAL NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE balance_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  account_id TEXT NOT NULL,
  balance REAL NOT NULL,
  source TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE statement_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL DEFAULT '',
  row_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE tag_defs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tag_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE split_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id TEXT NOT NULL,
  merchant TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  parts_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE settings_kv (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE workbook_tabs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workbook TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  gid INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE pending_writes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  write_id TEXT NOT NULL,
  action_id TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  entity_key TEXT NOT NULL DEFAULT '',
  lane TEXT NOT NULL DEFAULT 'batch',
  ops_json TEXT NOT NULL DEFAULT '[]',
  steps_done INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  next_retry_at INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER NOT NULL DEFAULT 0
);
