DROP TABLE IF EXISTS entries;
--> statement-breakpoint
DROP TABLE IF EXISTS entry_details;
--> statement-breakpoint
ALTER TABLE category_meta ADD COLUMN icon TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE goals ADD COLUMN refill INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE goals ADD COLUMN keep_in TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE goal_entries ADD COLUMN state TEXT NOT NULL DEFAULT 'moved';
--> statement-breakpoint
ALTER TABLE goal_entries ADD COLUMN match_txn_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN acct_kind TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN sent_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN counted INTEGER;
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN value_changed_at TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN ends_on TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN interest_pct REAL;
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN remind_months INTEGER;
--> statement-breakpoint
ALTER TABLE accounts ADD COLUMN due_day INTEGER;
--> statement-breakpoint
CREATE TABLE owed_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owed_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'person',
  name TEXT NOT NULL DEFAULT '',
  what TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  due TEXT NOT NULL DEFAULT '',
  txn_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  arrived_txn_id TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE fx_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL,
  currency TEXT NOT NULL,
  rate REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL,
  step TEXT NOT NULL,
  done_by TEXT NOT NULL DEFAULT '',
  done_at TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE sync_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  writer TEXT NOT NULL,
  tab TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  changed_at TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE batch_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',
  tabs TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT ''
);
