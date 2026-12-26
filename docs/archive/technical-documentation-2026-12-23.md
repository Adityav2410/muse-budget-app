# Budget App — Complete Technical Documentation

**Purpose of this document.** This is the exhaustive technical reference for the
Budget App: a household budgeting platform that replaces a commercial budgeting
subscription (Monarch) with a user-owned stack — Google Sheets as the database,
a Python sync engine, and a web app ("space") as the UI. It documents the
product **as implemented**: every workbook tab and column, every engine
algorithm, every screen, button and navigation path, the synchronization
architecture, the deployment model, and the security model. A competent
engineering team should be able to reimplement the product from this document
alone, and a reviewer should be able to answer any question about its behavior
from it.

**Audience.** External reviewers (security review, product-design review) and
engineers reimplementing or extending the platform.

**Conventions used in this document.**

- All examples are invented and use round numbers (e.g. "a $2,000 rent payment
  to *Example Apartments*"). No data from any real deployment appears here.
- "The legacy app" means the commercial budgeting product the reference
  deployment migrated away from (Monarch). Third-party names that are part of
  the stack (Google Sheets, Plaid, Monarch, frankfurter.app) are architecture,
  not deployment data, and are named as such.
- Amounts in the ledger use one sign convention everywhere: **positive =
  money out, negative = money in** (Plaid's convention). The legacy app uses
  the opposite convention; imports from it are sign-flipped on the way in.
- "Sheet-first" and "optimistic" write contracts are both defined precisely in
  §9; the current contract is the optimistic one (§9.4), which superseded the
  original sheet-first contract by explicit product decision.

**Contents**

1. Product overview & design principles
2. System architecture
3. Data model
4. Core engine logic
5. Statement import pipeline
6. Budget model
7. Goals model
8. UI specification
9. Fast layer & synchronization
10. Scheduling
11. Deployment & generic platform
12. Security & privacy model
13. Known limitations & open design items
14. Glossary
Appendix A. Source precedence and resolved spec-vs-implementation discrepancies

---

## 1. Product overview & design principles

### 1.1 What the product is

A personal/household budgeting application for a small household (one or two
adults, merged finances). It provides:

- Automatic transaction ingestion from linked bank/card/brokerage accounts
  (via Plaid), plus a credential-free ingestion path from uploaded bank
  statements (PDF/CSV).
- Rule-based automatic categorization with a human review queue for anything
  the machine cannot decide, and a learning loop that converts human decisions
  into future automation.
- A monthly budget with per-category planned amounts, one-month overrides,
  resets, zero-sum reallocations, rollover (sinking-fund) semantics, and a
  complete audit history of every planning change.
- Income planning (planned vs received per source, per month and per year).
- Savings goals funded by *earmarking* balances inside accounts, including
  earmarking specific transfers.
- Net-worth tracking across bank-linked and manually maintained holdings,
  including holdings in a second currency converted at a stored FX rate.
- Recurring-bill/subscription detection with human confirmation.
- A complete, inspectable audit trail: every number in the UI can be traced to
  rows in a spreadsheet the user owns.

The product deliberately does **not** move money, pay bills, provide credit
scores, analyze investment holdings/performance (a separate app owns that),
scan receipt photos, or send push notifications.

### 1.2 Design principles

**P1 — The sheet is the database (the founding invariant).** Every piece of
data and configuration the app depends on lives in the user's Google Sheets
workbooks — categories, rules, goals, allocations, accounts and their
settings, tags, recurring series, split templates, thresholds, feedback — and
nowhere else. The web app is a renderer + editor over the sheet; its local
snapshot is a disposable cache, regenerable from the sheet at any time. The
sync engine executes against the sheet. Consequences:

- The user can inspect or edit anything directly in the spreadsheet.
- The spreadsheet can be shared with a second household member whose own app
  instance renders the same backend (§2.4, §12.2).
- **No feature is considered designed until its storage is a named sheet
  tab/column.** Every feature spec in this document names its tab first.

**P2 — The plan is the source of truth for budgeted amounts.** Numbers flow
plan → actuals, never the reverse. Actuals are always *derived* from the
transaction ledger; they are never edited directly.

**P3 — No silent guessing.** Mixed-merchant purchases (warehouse stores,
marketplaces) are split only with itemized evidence — never guessed.
Categorization ambiguity goes to a review queue with a machine-generated
suggestion and stated reasoning; a suggestion may honestly be "no suggestion."

**P4 — Provenance on every automated decision.** Every auto-categorization
records which decision level decided it (`category_source`, §4.3) and, where
evidence drove it, a note describing the evidence.

**P5 — Append-only logs for money semantics.** Budget moves, budget-history
changes, and goal activity are append-only logs. Undo is always a reversing
entry, never an edit or a deletion.

**P6 — Exclusion by flag, not by name.** Transfers and card payments are
excluded from income/spending totals by an explicit flag on each transaction
row (`exclude_from_reports`), and categories carry their own
`exclude_from_budget` flag — so renaming a category can never silently break
a total.

**P7 — Categories classify flows; goals earmark balances; the two never
mix.** A category answers "what did this money do?" (spent on groceries,
earned as salary). A goal answers "what is this money *for*?" A transfer
between the user's own accounts is therefore always categorized as a transfer
— never as a goal — even when the transfer was made *for* a goal. Goal
funding is recorded in the goals layer (§7), not in the category layer. This
principle was adopted after a concrete design question ("should the receiving
leg of a savings transfer be categorized as the goal?") and the answer is a
hard rule of the data model.

**P8 — No money ever moves.** This is a read-and-record system. "Budget
moves" move *planned* amounts between categories, never funds. There is no
payment execution anywhere in the system.

**P9 — Failed writes are loud, never silent.** Under the current (optimistic)
write contract, a change whose backing sheet write ultimately fails stays
visibly flagged in the UI as not-yet-saved, is listed in a Sync issue queue
with a plain-language explanation, and can be retried or discarded by the
user. The app never presents an unsynced change as saved (§9.4–§9.6).

**P10 — Density and low cognitive load in the UI.** Lists are single compact
rows, not cards. Creation/editing happens in modals or inline editors, never
in always-open forms. Percentages appear wherever amounts are compared. No
view may present arithmetic it is not actually computing (e.g. rollover
carry-forward is shown only for categories whose rollover flag is on, and
only where the computation exists).

**P11 — Read-friendly sheets.** Every tab ships with a bold, shaded, frozen
header row, wrapped top-aligned text, and columns/rows sized so content is
never hidden. Dates are `YYYY-MM-DD`; money displays as `$#,##0.00`; IDs are
text.

**P12 — Generic platform, not a one-off.** The reference deployment is one
instance of a general design. Workbook IDs, currency pair, thresholds, and
policies are configuration (environment, a config file, or the SETTINGS tab),
never constants. Household-specific quirks live in an optional side module
(`instance_rules.py`) that a fresh deployment simply does not ship (§11).

### 1.3 Decision log (D1–D13, in substance)

| # | Question | Ruling |
|---|---|---|
| D1 | Workbook layout | Two workbooks in a shared Drive folder: **Ledger** (machine state) and **Plan** (human-facing plan/income/net-worth). (An intermediate one-workbook consolidation was reversed; see Appendix A.) |
| D2 | Backfill start | Historical backfill begins at the most recent January 1 (start of the current calendar year at migration time). |
| D3 | Seed clean-up | Unused/business categories from the legacy app are seeded **inactive**, not deleted. |
| D4 | Hard-to-link accounts | Store cards: try Plaid, else manual. HSA: CSV/manual by design. |
| D5 | Sync cadence | Daily full sync in the early morning + a lighter periodic sync (originally hourly; reduced to every 4 hours in operation) + a weekly review. |
| D6 | Second member's app | A twin app instance for the second household member, pointed at the same workbooks, built after the primary instance stabilizes. Until then, the shared sheet itself is their view. |
| D7 | Legacy subscription renewal | The legacy app's plan, price, and next-charge date were established so cancellation could be timed deliberately (see D13). |
| D8 | Statement commit rule | A statement import auto-commits **only** on an exact reconciliation tie; anything else requires explicit human approval (`--commit`). Amended for CSV: CSV exports carry no printed closing balance and can never tie, so approval is their only commit path (§5.4). |
| D9 | Statement intake | A shared Drive "Statements Inbox" folder + uploads via chat; both feed the same pipeline. |
| D10 | Balance snapshots | Daily, one row per account per day, same-day replace (never duplicate). |
| D11 | Recurring detections | New detections wait for human confirmation (status `to_review`); the machine never silently activates a series. |
| D12 | Productization timing | The export/deployment bundle is produced once the core app is stable; the engine + sheet template are the portable layers (§11). |
| D13 | Legacy cancellation timing | Decided at a monthly close, against a strict gate (two full monthly closes matching the legacy app within tolerance — §13.4). Never cancelled early. |

Additional standing rulings adopted during the build (all in force):

- **Income is counted once, at the account where pay first lands.** If a
  paycheck lands in a personal account and is later swept to a joint account,
  the sweep is a transfer, never income again (§4.4).
- **A named "Exclude from budget" category** exists for flows that must be
  recorded but never counted (e.g. bank interest credits the household chose
  not to treat as budget income); a standing rule files the recurring
  "monthly interest paid" credits there.
- **Future-year plan lines are generated from category configuration only as
  a proposal with human approval** — never a silent overwrite of a
  hand-built plan (§6.5).
- **The assistant may propose budget moves but never applies its own
  proposals unapproved** (§6.4).
- **Refresh = data pull + re-render only**, never a UI rebuild; UI changes
  happen only on requested edits.

---

## 2. System architecture

### 2.1 Components

| Component | Technology | Responsibility |
|---|---|---|
| **Web app ("space")** | Hosted full-stack web artifact (React + a privileged server layer) | The entire UI (§8). Renders a local snapshot of the workbooks; executes user edits through server actions; owns the write outbox and refresh machinery (§9). |
| **Space server actions** | Server-side functions in the space | All sheet reads/writes on behalf of the UI; snapshot refresh (`refreshbudget`, `refreshbudgetlight`); the sync-status and pending-write actions; deployment configuration lookup. |
| **Snapshot store** | The space's server-side database | Holds the current rendered snapshot (a disposable cache of both workbooks), the refresh-status row, the durable pending-writes outbox, and the deployment-config record. Contains no data that is not regenerable from the sheets, except the outbox (which holds *in-flight* user changes until they land in the sheet — §9.5). |
| **Sync engine** | Python 3, three modules + one optional module (§2.5) | Pulls bank data, categorizes, pairs transfers, maintains rollups, detects recurring series, suggests review resolutions, learns merchant history, maintains balances/snapshots/FX/net worth, imports statements, seeds new deployments. |
| **Google Sheets workbooks** | Two workbooks: **Ledger** and **Plan** | The system of record (§3). |
| **Plaid** | Plaid API via a local CLI connector | Read-only transaction and balance retrieval. Plaid can never be written to. |
| **Statement files** | PDF/CSV files in a shared Drive "Statements Inbox" folder, or uploaded in chat | The credential-free ingestion path (§5). |
| **Scheduled jobs ("crons")** | The assistant platform's scheduler | Run the engine and refreshes on cadences (§10), work the feedback queue, and produce reviews/reports. |
| **Legacy app (Monarch)** | Its official API/MCP only | Migration source (one-time history/rules import) and parallel-run reference until the cancellation gate (§13.4) is met. Never accessed via its website UI. |

### 2.2 Architecture diagram

```
                        ┌────────────────────────────────────────────┐
                        │              GOOGLE DRIVE                   │
                        │  Budget folder (shared with household)      │
                        │   ├── Ledger workbook  (machine state)      │
                        │   ├── Plan workbook    (human-facing)       │
                        │   └── Statements Inbox folder (PDF/CSV)     │
                        └───────▲───────────────────────▲────────────┘
                                │ Sheets API             │ Sheets API
                                │ (batchGet / batchUpdate)│ (values get/update/append/clear)
                        ┌───────┴────────────┐   ┌───────┴─────────────┐
                        │  SPACE SERVER       │   │  SYNC ENGINE        │
                        │  - snapshot store   │   │  (Python, cron-run) │
                        │  - write outbox     │   │  engine.py          │
                        │  - refresh actions  │   │  statements.py      │
                        │  - deployment cfg   │   │  sheets_io.py       │
                        └───────▲────────────┘   └──▲──────────▲───────┘
                                │ actions           │          │
                        ┌───────┴────────────┐      │          │
                        │  WEB UI (browser)   │   Plaid CLI   Statement
                        │  13 tabs + detail   │   (read-only)  files
                        │  pages (§8)         │      │          │
                        └─────────────────────┘   ┌──┴───────────┴───┐
                                                  │ Banks / cards /  │
                                                  │ brokerages       │
                                                  └──────────────────┘

   Scheduled jobs (§10): daily sync ──► engine sync (14-day window)
                         4-hourly sync ─► engine sync (3-day window) + light refresh
                         daily ~06:35 ──► full space refresh
                         weekly review ─► report-only analysis + move proposals
```

### 2.3 The two workbooks

- **Plan** — human-facing. Exactly four tabs: the current year's
  `YYYY_MONTHLY_BUDGET` and `YYYY_INCOME` (further years added by the
  Start-next-year action), `NET_WORTH`, and `NET_WORTH_SNAPSHOTS`. Users are
  expected to look at and occasionally edit this workbook directly.
- **Ledger** — internal machine state: transactions, accounts, categories,
  rules, merchants, goals and their ledgers, review queue, recurring series,
  rollups, settings, feedback, statement staging, and more (§3). Users do not
  work here, though nothing prevents inspection.
- A third, older personal-finance workbook from before this app exists in the
  reference deployment but is **not referenced** by the engine or the app.

### 2.4 Two app instances, one backend

The primary user's space is the reference build. A second household member
gets a **twin space in their own assistant account**, built from the same
specification, pointed at the *same* two workbooks (each deployment's
workbook IDs are configuration, §11.2). Both instances render identical
numbers because both render the same sheets; each instance has its own
snapshot and outbox, and the refresh machinery (§9) is what keeps an instance
aware of changes made through the other instance or directly in the sheet.
There is no shared login and no app-level user system: access control is
Google Drive sharing on the workbooks (§12.2).

### 2.5 Engine modules

| File | Contents |
|---|---|
| `engine.py` | All sync/categorization/pairing/rollup/recurring/suggestion/learning/net-worth/seed logic; CLI entry point with modes: `sync`, `backfill`, `detect-recurring`, `suggest-review`, `networth`, `learn-merchants`, `backfill-category-config`, `seed`. |
| `statements.py` | The statement import pipeline (§5): CSV/PDF parsing, reconciliation gate, staging, commit. |
| `sheets_io.py` | Thin wrapper over the Sheets CLI: `get_values`, `update_values`, `append_values`, `clear_values`, `list_tabs`, `ensure_tab`; resolves the deployment's workbook IDs (§11.2). |
| `instance_rules.py` | *Optional.* Deployment-specific explanations for unpaired transfer legs (§4.4). Imported defensively; absence is normal. A fresh deployment ships without it. |
| `test_cold_start.py` | In-memory simulation of a fresh statement-only deployment (§11.4); mocks `sheets_io`, touches no live workbook; must pass after any engine change to the cold-start path. |
| `state.json` | The engine's local run record (last run summary). Operational scratch, not product data. |

### 2.6 Data-flow walkthroughs

**2.6.1 A bank transaction arrives.**

1. A scheduled job runs `engine.py sync --days N` (§10).
2. The engine pulls transactions and account balances from Plaid for the
   window (14 days on the daily run, 3 days on the 4-hourly run).
3. Each pulled transaction whose `source_ref` (the Plaid transaction ID) is
   already in TRANSACTIONS is skipped — sync is idempotent (§4.2).
4. New transactions are categorized by the decision chain (§4.3); transfer
   pairing runs over the new batch (§4.4); account assignment is by matching
   the Plaid account mask to ACCOUNTS.
5. New rows are appended to TRANSACTIONS (batches of 200). Transactions that
   a human must decide on (`uncategorized`, `unpaired_transfer`) also get
   REVIEW_QUEUE rows; a suggestion pass then fills suggestion fields for all
   open queue items (§4.7).
6. Account balances are updated and daily balance snapshots written (§4.9).
7. If (and only if) the run changed data — or it is the daily wide-window
   run — the engine regenerates the ACTUALS and MONTHLY_MERCHANT rollups,
   refreshes FX, upserts today's net-worth snapshot, and runs merchant
   learning (§4.5, §4.6, §4.8, §4.9). These steps are individually guarded: a
   failure in any one is recorded in the run summary's `errors` and never
   fails the sync.
8. The job then triggers a space refresh (light after 4-hourly syncs, full
   after the daily sync), so the UI picks the new rows up into its snapshot.

**2.6.2 A user edit in the app.**

1. The user acts (e.g. recategorizes a transaction). The UI applies the change
   to its local store immediately and re-renders (optimistic write, §9.4).
2. A pending-write record describing the exact sheet mutation is appended to
   the durable outbox in the space's server store.
3. The drainer sends the write to Sheets — immediately for structural writes,
   or via the batching policy for plain cell writes (§9.5) — with row-level
   conflict guards and retries.
4. The header sync pill shows Synced / Syncing… / Sync issue accordingly
   (§8.2). On confirmed success the pending record is removed; on permanent
   failure it moves to the Sync issue list, and the local change stays
   visible and flagged.
5. Because the sheet is the record, the change is then visible to the engine,
   to direct sheet edits, and to the second household member's instance on
   its next refresh.

**2.6.3 A statement upload.**

1. A statement file lands in the Statements Inbox folder (or is uploaded in
   chat). The daily job (or an on-demand run) invokes
   `statements.py process <file>`.
2. The file is parsed (CSV header detection, or PDF text extraction); every
   row is staged in STAGING and the import is recorded in STATEMENT_IMPORTS
   (§5.2–§5.3).
3. The reconciliation gate runs: printed opening balance − Σ(parsed amounts)
   must equal the printed closing balance to the cent (§5.4).
4. Exact tie → the import auto-commits. No tie (including all CSVs, which
   have no printed closing balance) → the import waits; a human approves with
   `--commit`, or it never enters the ledger.
5. On commit, rows are deduplicated by fingerprint against existing
   `source_ref`s, categorized through the same decision chain as bank sync,
   appended to TRANSACTIONS with `source = statement`, and undecidable rows
   are queued for Review. If the statement printed a closing balance, the
   account's current balance is set to it (a committed statement is that
   account's balance truth) and a balance snapshot is recorded (§5.5).

---

## 3. Data model

### 3.0 Global conventions

- **Row 1 of every tab is the header.** No tab relies on row order for
  meaning; every row carries its own keys. (One exception: TRANSACTIONS is
  maintained newest-first by the sync append path, and the light refresh's
  window merge relies on that ordering — §9.3.)
- **Column order is positional and load-bearing.** The engine writes
  TRANSACTIONS positionally from a fixed column list; the space reads several
  tabs positionally. New columns are only ever appended at the end of a tab;
  columns are never inserted mid-tab. Ranges are widened, never restructured.
- **Category identity is the display-name string** everywhere it is
  referenced (TRANSACTIONS.category, RULES.action_category,
  MERCHANTS.default_category, plan lines). `category_id` is a stable slug
  used at seed time; renames cascade by name (§3.4).
- **Sign convention:** TRANSACTIONS.amount positive = money out, negative =
  money in.
- **Yes/No strings** are stored literally as `Yes` / `No` in flag columns.
- Dates are ISO `YYYY-MM-DD` strings. Month keys in rollups are `YYYY-MM`
  strings written with a leading apostrophe so spreadsheet auto-parsing can
  never mangle them (e.g. `2026-04` becoming a date).
- Money cells are plain numbers in the account's currency unit (dollars);
  display formatting is a presentation concern.

### 3.1 Ledger workbook — tab inventory

| Tab | Purpose in one line | Primary writer |
|---|---|---|
| HOME | Human readme for the workbook | Setup |
| TRANSACTIONS | The core ledger: one row per transaction, all years | Engine, space, statements |
| ACCOUNTS | One row per financial account + live balance | Engine, space, user |
| CATEGORIES | Category configuration (the budget model's per-category settings) | Space, user, seed |
| RULES | Categorization rules incl. standing rulings | Space, user, seed/import |
| MERCHANTS | Merchant → default-category map (imported, curated, or learned) | Engine (learning), space, import |
| GOALS | Goal definitions and headline figures | Space, user |
| GOAL_ALLOCATIONS | Per-(goal, account) earmarks | Space |
| GOAL_ACTIVITY | Append-only goal event log | Space |
| GOAL_ELIGIBLE_ACCOUNTS | Which accounts may fund which goal; `*` = global pool | Space |
| TRANSFER_GOAL_RECIPES | Standing auto-attribution recipes for transfers | Space |
| SPLITS | One row per piece of a split transaction | Space |
| SPLIT_TEMPLATES | Reusable split definitions per merchant | Space |
| BUDGET_MOVES | Append-only zero-sum planned-money move log | Space |
| BUDGET_HISTORY | Append-only audit trail of base/override/reset changes | Space |
| REVIEW_QUEUE | Human decision queue for undecidable transactions | Engine, space |
| RECURRING | Detected recurring series + human decisions | Engine (detection), space (decisions) |
| ACTUALS | Engine-regenerated month × category rollup | Engine only |
| MONTHLY_MERCHANT | Engine-regenerated month × merchant rollup | Engine only |
| BALANCE_SNAPSHOTS | Daily per-account balance history | Engine, statements |
| NET_WORTH_SNAPSHOTS | *(in Plan — see §3.3)* | — |
| STATEMENT_IMPORTS | One row per statement file processed | Statements pipeline |
| STAGING | Parsed statement rows awaiting the gate/commit | Statements pipeline |
| SETTINGS | Key/value deployment configuration | Engine, space, user |
| FEEDBACK | In-app feedback queue worked by the sync jobs | Space (write), jobs (work) |
| TAGS | Tag vocabulary | Space, seed |

### 3.2 Ledger tabs in detail

#### 3.2.1 TRANSACTIONS (columns A–V)

The single core ledger for all years. One row per transaction, including both
legs of every internal transfer and every split child.

| # | Column | Meaning / invariants |
|---|---|---|
| A | `txn_id` | Primary key, text. Plaid rows: `pl_` + last 12 chars of the Plaid transaction ID. Statement rows: `st_` + 16-hex fingerprint (§5.3). Manual rows created in the app carry app-generated IDs. Sync never creates a second row for an existing source reference. |
| B | `date` | Posted date, ISO. All month logic slices `date[:7]`. |
| C | `account_id` | → ACCOUNTS.account_id. |
| D | `account_name` | Denormalized display name (e.g. "Everyday Checking") so rows stay readable if accounts are renamed. |
| E | `merchant_clean` | Display merchant name after cleanup/learning. May be empty for some imported rows. Merchant rules must also match the raw description (column F) — matching only the clean name once caused paychecks to be missed. |
| F | `description_raw` | Exactly what the bank sent. Never edited; the audit original for the row. |
| G | `amount` | Signed per §3.0 (positive = out). |
| H | `category` | → CATEGORIES.name. Never blank after ingestion: undecidable rows get the uncategorized sentinel category (below). |
| I | `group` | The category's group, denormalized for reporting. |
| J | `category_source` | Which decision level decided: `standing_ruling` / `monarch_rule` (imported-app rule) / `monarch_history` (imported or learned merchant history) / `plaid_map` / `transfer_pair` / `manual` (human edit in the app) / `none`. Full semantics in §4.3. |
| K | `split_parent_id` | For split children: the parent's txn_id. Blank otherwise. |
| L | `is_split_child` | Yes/No. Split children carry the reporting amounts; the parent stays whole and is excluded from report sums (§3.2.2). |
| M | `transfer_pair_id` | Links the two legs of an internal transfer (`TP-0001`, …). Blank otherwise. |
| N | `exclude_from_reports` | Yes = excluded from every income/spending total. Set when the category's `exclude_from_budget` is Yes, or the category type is transfer, or the row is a paired Transfer / Credit Card Payment leg. Reports filter on this flag, never on category names (P6). |
| O | `needs_review` | Machine flag: `uncategorized`, `unpaired_transfer`, `split_candidate`, or blank. Only the first two create REVIEW_QUEUE rows (§4.7). |
| P | `note` | Free-text note; mandatory in spirit whenever automation categorizes or splits on evidence — it records the evidence. |
| Q | `source` | `plaid` / `statement` / `manual` / `monarch_import` (migration rows). |
| R | `source_ref` | The idempotency key: the Plaid transaction ID for Plaid rows; `monarch:<id>` for migration rows; the statement fingerprint for statement rows. Dedupe is by exact match on this column (§4.2). |
| S | `created_at` | Date the row entered the ledger. |
| T | `updated_at` | Date of last write. |
| U | `tags` | Tag names (comma-separated) from the TAGS vocabulary. |
| V | `reviewed` | Yes/No — the row's reviewed status, distinct from the review *queue*. Set to No only for rows a human must decide (`uncategorized`, `unpaired_transfer`); Yes otherwise, including auto-categorized rows. Merchant learning only trusts `reviewed = Yes` rows (§4.8). |

Key invariants:

- **The uncategorized sentinel.** A transaction the chain cannot decide is
  stored with category `Uncategorized: Excluded from budget` (a real category
  whose `exclude_from_budget` is Yes), `category_source = none`,
  `needs_review = uncategorized`, `reviewed = No`. It is visible, counted
  nowhere, and queued for a human. Categories are never left blank.
- **Split representation.** Splitting a transaction in the app keeps the
  parent row whole and adds child rows (K/L above) plus SPLITS rows
  (§3.2.2). Reports count the children in place of the parent, never both.
  Children must sum to the parent to the cent — the editor enforces this
  before saving.
- **Transfer legs are never deleted.** Both legs stay; see §4.4.
- **Append discipline.** The engine appends new rows in batches of 200;
  edits by the space are targeted cell writes by row lookup on `txn_id`.

Writers: engine (Plaid sync, migration import), statements pipeline
(commits), space (manual add, recategorize, note, split/unsplit, tags,
reviewed toggles). Readers: everything.

#### 3.2.2 SPLITS (columns A–H)

One row per piece of a split transaction, mirroring the child rows in
TRANSACTIONS.

| Column | Meaning |
|---|---|
| `split_id` | Unique ID of the split piece. |
| `parent_txn_id` | → TRANSACTIONS.txn_id of the parent. |
| `date` | Denormalized parent date. |
| `account_name` | Denormalized parent account name. |
| `merchant` | Denormalized parent merchant. |
| `amount` | This piece's amount (positive = out). Pieces sum to the parent amount to the cent. |
| `category` | This piece's category. |
| `note` | The items in this piece (the evidence text, e.g. which items from a receipt belong to this piece). |

Unsplit deletes the SPLITS rows and the child TRANSACTIONS rows and restores
the parent as the sole reporting row.

#### 3.2.3 SPLIT_TEMPLATES (columns A–G)

Reusable split definitions: `template_id, merchant, name, parts_json,
created_at, updated_at, active`. `parts_json` is `[{category, pct}]` with
percentages summing to exactly 100. Saved from the transaction editor's split
UI, keyed to the transaction's merchant; one-tap apply on later transactions
from that merchant (percent-mode application converts to cents with the
remainder on the largest part so the exact-sum rule holds); deactivation
from the editor's manage list.

#### 3.2.4 ACCOUNTS (columns A–Q)

One row per financial account.

| # | Column | Meaning |
|---|---|---|
| A | `account_id` | Short stable key owned by the app (e.g. `chk_main`, `cd_1001`). |
| B | `name` | Display name. |
| C | `institution` | Bank/brokerage name. |
| D | `last4` | Last 4 digits only — never a full account number, anywhere in the system. |
| E | `type` | checking / savings / credit card / cd / brokerage / ira / hsa / cash / … (free text in practice; behavior keys off substrings such as `credit`, `brokerage`, `ira`, `hsa`, `cd` in transfer handling, §4.4). |
| F | `owner` | Display/filter label for household member or Joint. |
| G | `ingestion_mode` | `plaid` / `statement` / `hybrid` / `manual` — how this account's data arrives (§5.1). |
| H | `include_in_budget` | Yes/No — whether the account participates in budget flow views. |
| I | `active` | Yes/No. |
| J | `notes` | Free text. |
| K | `current_balance` | Last known balance (Plaid pull, statement closing balance, or manual edit). Balances are last-reported figures, never presented as real-time. |
| L | `balance_updated_at` | Date column K was set. |
| M | `apy` | Annual percentage yield where relevant (savings/CDs). |
| N | `hide_from_budget` | Yes/No — user toggle; takes effect in every budget total. |
| O | `hide_from_net_worth` | Yes/No — user toggle; takes effect in net-worth totals. |
| P | `connection_status` | e.g. `connected` / `pending_link` / `statement` / `manual`. Shown as a chip in the UI; statement/manual accounts show their mode instead of a fake "connected". |
| Q | `credit_limit` | Cards only; drives the utilization meter. |

Sync joins Plaid accounts to ACCOUNTS rows **by mask** (the last-4 in column
D): the engine builds a mask → account map from this tab and assigns pulled
transactions to the matching row. Known quirk: if one institution is linked
twice in Plaid with slightly different balances, the engine dedupes by mask,
last occurrence wins.

#### 3.2.5 CATEGORIES (columns A–K)

The budget model's per-category configuration. This tab — not the plan
workbook — is where a category's behavior lives.

| # | Column | Meaning |
|---|---|---|
| A | `category_id` | Stable slug (identity in references is the name, §3.0). |
| B | `name` | Display name; the join key everywhere. |
| C | `group` | Display group (e.g. Housing, Food & Dining, Income, Transfers). |
| D | `type` | `income` / `expense` / `transfer`. Transfer-typed categories force `exclude_from_reports = Yes` on their transactions. |
| E | `rollover` | Yes/No — §6.2. |
| F | `exclude_from_budget` | Yes/No — transactions in this category count in **no** budget or income total. |
| G | `active` | Yes/No — inactive categories are hidden from pickers but retain history. |
| H | `notes` | Free text. |
| I | `budget_type` | `Monthly` / `Non-Monthly` — §6.2. (Seed writes `Monthly`; the engine's one-time backfill also wrote lowercase `monthly` — readers treat the value case-insensitively in effect; see Appendix A.) |
| J | `base_monthly_amount` | For Monthly categories: the base monthly planned amount. Blank = no plan line. |
| K | `annual_amount` | For Non-Monthly categories: the annual amount; monthly set-aside = annual ÷ 12. |

Invariants: `budget_type` × `rollover` are independent; all four combinations
are valid; defaults for new categories are Monthly + Rollover = Yes. The
Categories UI (§8.12) shows **no budget-amount fields** — amounts are managed
in Expense Budget / category detail; this tab's amounts are edited through
those surfaces, which write here and to BUDGET_HISTORY.

**Rename cascade:** renaming a category rewrites TRANSACTIONS (category +
group), RULES.action_category, MERCHANTS.default_category, and
RECURRING.category. Merging a category into another does all of that and
also moves the plan lines and any goal whose plan_category_id pointed at
the merged-away category. Plan-workbook line labels are **not** rewritten
(flagged in the rename confirmation). Renaming into an existing name is
blocked. (Corrected 2026-12-23: before the second-review fixes, renames
and merges did not touch RECURRING, and merges left rules, learned shops
and goal links pointing at the dead category; see the appendix.)

#### 3.2.6 RULES (columns A–K)

Categorization rules, evaluated in ascending `priority`; first full match
wins.

| # | Column | Meaning |
|---|---|---|
| A | `rule_id` | e.g. `SR-01` (standing rulings), or an import/app ID. |
| B | `priority` | Integer; lower runs first. Standing rulings occupy 1–11. |
| C | `name` | Human label. |
| D | `match_type` | `merchant_contains`, `merchant_eq`, `statement_contains`, `statement_eq` (the engine accepts any type starting with `merchant` or `statement`; `_eq` suffix = exact match, otherwise substring). |
| E | `match_value` | One or more values separated by `\|`; matched case-insensitively against the merchant name and/or the raw bank description (both are always tried for merchant types; statement types match the raw description only). |
| F | `account_scope` | Optional comma-separated account *names*; blank = all accounts. |
| G | `amount_condition` | Optional, grammar: `(gt\|lt\|eq) <number> (expense\|income)` — e.g. `eq 0.99 (expense)`. Direction is judged on the ledger sign convention. |
| H | `action_category` | Category to assign on match. |
| I | `action_notes` | Why this rule exists (standing rulings carry their provenance here). |
| J | `source` | `standing_ruling` / `monarch_rule` (imported from the legacy app) / `ui_rule` or `user` (created in the app) / `learned`. Determines the `category_source` stamped on transactions it decides and its section in the Rules UI (§8.13). |
| K | `active` | Yes/No — the engine loads only `active = Yes` rules. |

Standing rulings are ordinary rows with `source = standing_ruling` and
priorities 1–11; they are **not** hard-coded in the engine (they were migrated
out of code into this tab deliberately, per P1). Retargeting a standing
ruling's `action_category` is the supported way to change a standing
behavior.

#### 3.2.7 MERCHANTS (columns A–H)

Merchant → default-category map: the "merchant history" level of the
categorization chain.

| # | Column | Meaning |
|---|---|---|
| A | `merchant` | Merchant name as matched (matching is on the normalized name — lowercase, punctuation stripped, whitespace collapsed — with exact or word-boundary prefix matching, longest key wins; §4.3). |
| B | `monarch_txns_total` | For imported rows: total transactions the legacy app had for this merchant. For learned rows: the number of confirming ledger rows. |
| C | `sampled_recent` | Sample size behind the default (imported rows: recent sample; learned rows: same as B). |
| D | `default_category` | The category this merchant defaults to — or the literal sentinel `MIXED — review/split`, which is **not a category**: it means "genuinely mixed; never auto-file; assign a provisional bank-map category and flag `split_candidate`" (§4.3). |
| E | `default_share` | Fraction (0–1) of sampled transactions in the default category. Drives suggestion confidence (§4.7). |
| F | `recent_category_mix` | Human-readable mix, e.g. `Groceries 14, Shopping 3` (learned rows use `Category: n; …`). Cited as evidence in review suggestions. |
| G | `treatment` | Provenance of the row: `learned` for engine-learned rows; import/curated markers for others. The Rules UI shows this as the origin tag (§8.13). |
| H | `notes` | Free text (learned rows record the learning date). |

A small built-in skip list in the engine (bank/broker pseudo-merchants such
as "payment", "automatic payment", "interest paid") is never used as a
merchant-map key — those rows are transfers/payments/fees handled by pairing
and rules. Learning (§4.8) only ever **appends** rows for merchants not
already present: a curated or imported row always wins over a learned one.

#### 3.2.8 GOALS (columns A–J)

`goal_id, name, current_amount, target_amount, monthly_planned, target_date,
status, notes, type, active`.

- `type` is `save_up` or `pay_down`.
- `current_amount` is the headline figure stored on the row; the
  authoritative funded amount is *computed* from GOAL_ALLOCATIONS +
  contribution earmarks under the no-double-counting rule (§7.2), and the
  space keeps the stored figure in step with its writes.
- Goal edits from the space must be range-scoped or supply all 10 columns
  (the tab is written positionally).
- Deactivation is a status change (`active = No`), never a deletion.
  Resetting a goal clears its allocations only; its activity log survives.

#### 3.2.9 GOAL_ALLOCATIONS (columns A–E)

`goal_id, account_id, allocated_amount, updated_at, mode`.

- One row per (goal, account) earmark. A goal's allocated total is the sum of
  its rows.
- `mode` distinguishes a **fixed** earmark (`allocated_amount` is the dollar
  figure) from a **percentage** earmark: `mode` records the percentage
  directive (the shipped case is 100% = "all"), and the effective earmarked
  amount is computed from the account's *current* balance — if the balance
  grows, the earmark grows; if it falls, the earmark shrinks (§7.4).
- **Hard cap (enforced in the space's allocation action as well as the
  UI):** the sum of all earmarks on one account across all goals may not
  exceed that account's current balance. Violations are blocked with the
  unallocated remainder shown — this replaced an earlier warn-only behavior
  (§7.3).

#### 3.2.10 GOAL_ACTIVITY (columns A–G)

Append-only goal event log: `activity_id, created_at, goal_id, type,
account_id, amount, note`.

- `type` values include allocation changes, manual contributions, and
  `transfer_contribution` (a transfer marked "Count toward a goal", §7.5).
- Transfer-contribution entries record the source transfer's identity in
  their note (date and from → to accounts), which is how the goal page
  labels them; there is no separate foreign-key column (see Appendix A).
- Powers the goal detail page's contributions-per-month chart and the
  "contributed this month vs planned" figure (§7.6).

#### 3.2.11 GOAL_ELIGIBLE_ACCOUNTS (columns A–C)

`goal_id, account_id, added_at`.

- Rows with `goal_id = *` are the **global goal-accounts pool**: the set of
  accounts allowed to fund any goal, configured once at the top of the Goals
  tab. Only asset accounts may enter the pool — never liabilities (credit
  cards are not allocation candidates, not even at $0).
- Rows with a specific goal_id are that goal's own eligibility set.
- Effective candidates for a goal's Manage-allocation UI = pool ∩ the goal's
  own eligibility rows (if the goal has any). If the pool is empty, all asset
  accounts are candidates, with a visible "not configured" hint in the UI.
- Removing eligibility never deletes existing allocations; an ineligible
  account's existing rows stay visible but cannot receive new allocations
  until re-eligible.

#### 3.2.12 TRANSFER_GOAL_RECIPES (columns A–G)

Standing recipes for automatic goal attribution of transfers (§7.7):
`recipe_id, dest_account_id, mode, lines_json, active, created_at,
updated_at`. `mode` is a fixed-amount waterfall or a percentage split;
`lines_json` is the ordered list of `{goal_id, amount|pct}` lines. Keyed by
destination account (a recipe may additionally be scoped to an account pair,
recorded in the lines/scope data). Written by the space when a user chooses
"remember this split"; applied by the space's transfer handling, not by the
Python engine.

#### 3.2.13 BUDGET_MOVES (columns A–O)

Append-only log of planned-money moves (§6.4):
`move_id, created_at, applied_at, effective_month, from_category,
to_category, amount, move_type, from_remaining_before, to_remaining_before,
reason, requested_by, status, reverses_move_id, sheet_ref`.

- `move_type`: `planned_reallocation` / `cover_overspend` / `rollover_move` /
  `goal_reallocation`. Source or destination may be the pseudo-line `BUFFER`
  (unassigned money).
- `status`: `applied` / `proposed` (assistant-proposed, inert until a human
  approves) / reversing states via a new row whose `reverses_move_id` points
  at the original. **No row is ever edited or deleted; undo is a reversing
  entry.**
- `sheet_ref` records where the move landed in the plan tab (the two lines'
  Override cells + `MV-####` note, §6.4).

#### 3.2.14 BUDGET_HISTORY (columns A–I)

Append-only audit trail of category budget-configuration changes (§6.3):
`history_id, recorded_at, category, effective_month, change_type, old_amount,
new_amount, reason, source`. `change_type` ∈ `base_set`, `month_override`,
`reset_from_month`. Every base change, one-month override, and
reset-from-month appends exactly one row per affected category.

#### 3.2.15 REVIEW_QUEUE (columns A–P)

The human decision queue. One row per undecidable transaction.

| # | Column | Meaning |
|---|---|---|
| A | `item_id` | `RQ-<date>-<seq>` as minted by the engine/statements. |
| B | `created_at` | Date queued. |
| C | `txn_id` | → TRANSACTIONS. |
| D–G | `date, account_name, merchant, amount` | Denormalized from the transaction for list rendering. |
| H | `issue` | `uncategorized` or `unpaired_transfer` (the only two issues that queue; §4.7). |
| I | `options` | Reserved for option payloads; unused by the engine's append path. |
| J | `status` | `open` / resolved states. Only `open` items are worked by the suggestion pass and shown in the UI. |
| K–L | `resolved_at, resolution` | Filled when a human (or an accepted suggestion) resolves the item. |
| M–P | `suggested_action, suggested_category, suggestion_reason, suggestion_confidence` | The machine suggestion (§4.7). `suggested_action` ∈ `set_category`, `mark_transfer`, `none`. Confidence ∈ `high` / `medium` / `low`. Filled only for open items that lack them; resolved items are never touched by the suggestion pass. |

#### 3.2.16 RECURRING (columns A–K)

Detected recurring series: `recurring_id, merchant, account_id, category,
cadence, typical_amount, amount_variance_pct, last_date, next_expected_date,
status, is_income`.

- `recurring_id` is `REC-<n>`, stable across detection runs.
- `cadence` ∈ weekly / biweekly / monthly / quarterly / yearly (derived from
  the median interval, §4.6).
- `status` is exactly one of the lowercase strings `to_review`, `active`,
  `ignored`. **Decided rows (`active`/`ignored`) are preserved verbatim by
  the detector forever** — re-detection refreshes only still-`to_review`
  rows in place and never duplicates a (merchant, account) pair (§4.6).
- Series are per (merchant, account): the same merchant on three accounts is
  three series, by design.

#### 3.2.17 ACTUALS (columns A–H) — engine-regenerated

`month, category, group, spent_out, received_in, txn_count,
excluded_from_budget, note`. One row per (month, category, group,
excluded-flag) aggregated from TRANSACTIONS: `spent_out` = Σ positive
amounts, `received_in` = Σ |negative amounts|, plus a transaction count.
Row 2 is a fixed engine note. The tab is **fully regenerated** on each
qualifying sync (§4.5) by writing the new table at A1 and *clearing* any
stale tail via the Sheets clear API (writing blank cells does not remove
stale rows — a learned failure mode, §9.7). Read by: Expense Budget,
Overview, Charts, category pages. Written by: the engine only. Humans never
edit it.

#### 3.2.18 MONTHLY_MERCHANT (columns A–G) — engine-regenerated

`month, merchant, spent_out, received_in, txn_count, excluded_from_budget,
note`. One row per (month, merchant, excluded-flag), aggregated like ACTUALS
except that **transfer legs are skipped** (paired transfers are not merchant
activity) and rows with an empty merchant are skipped. Powers the Merchants
tab, merchant pages, and merchant charts, so history views never need raw
rows (§9.2). Regenerated alongside ACTUALS under the same conditions.

#### 3.2.19 BALANCE_SNAPSHOTS (columns A–D)

`date, account_id, balance, source` (`source` = `plaid` or `statement`). One
row per account per day; a same-day re-run **replaces** that day's rows for
the accounts it prices, never duplicates (D10). Feeds account balance-history
charts. Net-worth history is *not* derived from this tab (§3.3).

#### 3.2.20 STATEMENT_IMPORTS (columns A–O)

One row per statement file processed: `import_id, received_at, file_name,
institution, account_id, period_start, period_end, opening_balance,
closing_balance_printed, closing_balance_computed, tie_status, rows_parsed,
rows_committed, status, notes`. `tie_status` is `exact` or `no-tie/unparsed`;
`status` flows `ready_auto_commit` / `awaiting_approval_or_unparsed` →
`committed`. The daily job uses this tab to know which Inbox files are
already processed.

#### 3.2.21 STAGING (columns A–I)

Parsed statement rows, staged before any commit: `staging_id, import_id,
date, description_raw, amount, running_balance, confidence, matched_txn_id,
status`. `confidence` is `high` when the row parsed with an amount, else
`low`. `status` starts `staged`. Nothing enters TRANSACTIONS except through
the commit path (§5.4).

#### 3.2.22 SETTINGS (columns A–C)

Key/value configuration: `key, value, notes`. Keys in use:

| Key | Meaning |
|---|---|
| `large_transaction_alert_usd` | Single-transaction alert threshold (default 1000). Used by the sync jobs' exception reporting. |
| `sync_window_days` | Daily sync window (14). |
| `hourly_sync_window_days` | Light sync window (3). (Key name predates the 4-hour cadence; see Appendix A.) |
| `feedback_policy` | `act_on_clear` — jobs act on clear, unambiguous feedback; anything ambiguous or approval-requiring waits (§10.2). |
| `fx_pair` | The deployment's FX pair, e.g. `USD/INR` (default). Never hard-coded (§4.9). |
| `fx_usd_inr` | The applied FX rate for the USD/INR pair (for other pairs the rate is stored under `fx_rate`). |
| `fx_rate` | The applied FX rate for non-USD/INR pairs. |
| `fx_as_of` | The FX reference's own date for the applied rate. |
| `fx_pinned` | Yes = the rate is user-pinned; the daily refresh skips it until unpinned. |

#### 3.2.23 FEEDBACK (columns A–H)

`feedback_id, created_at, context_type, context_id, channel, raw_text,
status, resolution_note`. Written by the app's dictate-or-type composers
(header, transaction editor, review items) with the context attached
(`context_type`/`context_id` identify what the user was looking at).
`channel` records voice vs text. Worked by the sync jobs under
`feedback_policy` (§10.2): clear items are acted on through the same sheet
writes the app uses, then marked processed/resolved with a `resolution_note`
saying exactly what was done; ambiguous items — and anything asking for a
budget move, a plan change, or a deletion — stay open and are surfaced to
the user as a question. `raw_text` is never edited.

#### 3.2.24 TAGS (columns A–C)

`tag_id, name, color`. The tag vocabulary; TRANSACTIONS stores tag *names*.

#### 3.2.25 HOME

A one-cell human readme explaining the workbook. Not machine-read.

### 3.3 Plan workbook — tab inventory

| Tab | Purpose | Primary writer |
|---|---|---|
| `YYYY_MONTHLY_BUDGET` | The monthly plan, one tab per year (wide layout, §3.4) | Space, user |
| `YYYY_INCOME` | Planned income lines, one tab per year (same wide layout family) | Space, user |
| `NET_WORTH` | Holdings list (§3.5) | Space, engine (reads), user |
| `NET_WORTH_SNAPSHOTS` | Daily net-worth history (§3.6) | Engine |

**Year-pattern discovery (important):** plan and income tabs are discovered
by regex — `^\d{4}_INCOME$` and `^\d{4}_MONTHLY_BUDGET$` — never hardcoded to
a year. A year switcher in the UI lists every year found; all reads/writes
target the selected year. (One legacy engine utility, the one-time
category-config backfill, reads a fixed year's tab by name; see Appendix A.)

### 3.4 The wide plan layout (`YYYY_MONTHLY_BUDGET`, `YYYY_INCOME`)

Both tabs share a layout family inherited from the household's pre-app
spreadsheet:

- Column A = line label. Column B is a display/spacer column.
- Each month is a **4-column block** starting at column C:
  `[Monthly, Total Salary %, Ovr, Notes]`. Month *m*'s block starts at
  0-based column index `2 + 4·(m−1)`; its Monthly cell is at that index, its
  Override ("Ovr") cell at index +2.
- **Effective planned for a month = the Ovr cell when set, else the Monthly
  cell.** This one rule drives every planned figure in the app.
- In `YYYY_MONTHLY_BUDGET`, category lines are the rows under the five
  section headers — **Retirement, Goals, Fixed Costs, Flexible Costs,
  NonMonthly** — beginning at row 25. Parsing stops before the `SubCategory:`
  detail block, which duplicates its parent lines and is excluded from all
  totals.
- Section membership is display organization. Behavior (limit vs set-aside,
  rollover) comes from CATEGORIES (§3.2.5), not from the section a line sits
  in. Note the deliberate distinction between the plan's *section* named
  "NonMonthly" and a category's *budget_type* of Non-Monthly: the two are
  independent, and conflating them is a known source of confusion (§6.2).
- `YYYY_INCOME` uses the same block layout for planned income lines (one row
  per income source). Received income is never written here — it is computed
  from TRANSACTIONS/ACTUALS (§8.4).
- A category may map to a plan line whose label differs from the category
  name; the mapping is maintained in the app/engine configuration (e.g. a
  category for vehicle fuel maps to a plan line labeled for car charging +
  fuel combined). Combined plan lines are assigned to their dominant category
  only — never split by invented proportions.

### 3.5 NET_WORTH (Plan; columns A–K)

One row per holding: `holding_id, section, name, kind, source, account_id,
currency, balance_native, override_balance, as_of, notes`.

- `kind` ∈ asset / liability. `source` ∈ plaid / manual.
- `currency` is the holding's native currency (the FX pair's base or quote,
  §4.9).
- **Effective balance = `override_balance` if present, else the live Plaid
  balance (ACCOUNTS.current_balance) for `source = plaid` rows, else
  `balance_native`.** This precedence is used identically by the engine's
  net-worth computation and the UI.
- `as_of` dates the manual figure; the UI flags a holding **Stale** when
  `as_of` is more than 45 days old.
- Goal money held inside accounts is **not** a holding (P7): an envelope
  earmarked for a goal must not also appear as a net-worth line, or it would
  double-count. Envelope *lumps* that the household's own model carries as
  holdings are imported as disjoint lump holdings with explanatory notes,
  under the linking rule: never link both an underlying account *and* its
  envelope to the same dollars.

### 3.6 NET_WORTH_SNAPSHOTS (Plan; columns A–E)

`date, total_usd, assets_usd, liabilities_usd, fx_usd_inr`. One row per day
from the daily sync (same-day replace), each recording the FX rate it was
computed with, so a rate change never rewrites history. The December 31
snapshot is the year's official number. Feeds the Net Worth trend chart.

---

## 4. Core engine logic

The engine is a batch program, not a service. Every mode is idempotent and
safe to re-run. All sheet access goes through `sheets_io.py` (§2.5), which
shells out to a Sheets CLI with `USER_ENTERED` value semantics for writes.

### 4.1 Sync modes and windows

| Invocation | Window | Used by |
|---|---|---|
| `engine.py sync --days 14` | Trailing 14 days (`sync_window_days`) | Daily job |
| `engine.py sync --days 3 --json` | Trailing 3 days (`hourly_sync_window_days`) | 4-hourly job; `--json` prints one compact summary object |
| `engine.py backfill <YYYY-MM-DD>` | From the given date to today | Initial load / gap repair |
| `engine.py detect-recurring` | Whole ledger | Recurring detection (§4.6) |
| `engine.py suggest-review` | Open queue items | Suggestion pass (§4.7) |
| `engine.py networth [--snapshot]` | Current | Net-worth computation; `--snapshot` also upserts today's snapshot row |
| `engine.py learn-merchants [--dry-run]` | Whole ledger | Merchant learning (§4.8) |
| `engine.py backfill-category-config` | Current plan year | One-time migration utility (§6.6) |
| `engine.py seed --ledger <id> --plan <id>` | — | New-deployment seeding (§11.3) |

`sync` and `backfill` share one pipeline (`run(start, end, mode)`):

1. Load references: CATEGORIES (all rows), RULES (active only, sorted by
   priority), MERCHANTS (keyed by normalized merchant), ACCOUNTS (mask →
   account map). Reference reads are sized generously (thousands of rows) so
   they do not silently truncate as a deployment grows.
2. Pull the Plaid payload (`transactions-get` for the window; timeout
   300 s). The payload includes account balances, reused by §4.9.
3. For each pulled transaction: skip if its ID is already a `source_ref` in
   TRANSACTIONS (§4.2); otherwise map its account by mask, categorize it
   (§4.3), and build the ledger row.
4. Run transfer pairing over the new batch (§4.4).
5. Post-process: paired Transfer / Credit Card Payment rows get
   `exclude_from_reports = Yes`; each row's `reviewed` is set to No exactly
   when its `needs_review` is `uncategorized` or `unpaired_transfer`.
6. Sort new rows newest-first and append to TRANSACTIONS in batches of 200.
7. Append REVIEW_QUEUE rows for the two queueing issues (§4.7).
8. Run the suggestion pass (guarded — its failure is recorded, never fatal).
8a. When the run added or changed rows, run recurring detection
    (§4.8): preserved series are kept (their due day, paid marker and
    payday override travel with the row), series dates advance, and new
    series land as `to_review`. Guarded — a detection failure is
    recorded, never fatal. (Added 2026-12-23: before the second-review
    fixes this step did not run in sync at all, so bills were only ever
    found by hand; see the appendix.)
9. Refresh balances and balance snapshots from the payload (§4.9).
10. **Quota gate:** if the run added rows or paired transfers, *or* the
    window is ≥ 14 days (the daily run always reconciles fully), then:
    regenerate ACTUALS (§4.5), regenerate MONTHLY_MERCHANT (§4.5), refresh FX
    and upsert the net-worth snapshot (§4.9). Each step is individually
    guarded; failures append to the run's `errors` list.
11. If the run added rows, run merchant learning (guarded) (§4.8).
12. Write the run summary to `state.json` and print it (compact with
    `--json`): `pulled, added, skipped_existing, pairs, review_items,
    open_items_with_suggestions, balances_updated, snapshots_written,
    net_worth_usd, fx_usd_inr, fx_note, errors`.

**Failure behavior.** A failed data source never blocks the others in the
wider job system; partial coverage is reported explicitly (e.g. an
institution that did not refresh is named, and totals are understood to
exclude it) rather than presenting partial totals as complete. An account
whose bank connection needs re-authentication surfaces the same day in the
job report with its reconnect path.

**Manual accounts** (cash, and any account that cannot link) are first-class:
their rows are created by the user (in the app, by telling the assistant, or
by statement/CSV import) and are never overwritten by sync.

### 4.2 Dedupe and idempotency

- **Primary mechanism: exact `source_ref` match.** Before appending, the
  engine loads every existing `source_ref` from TRANSACTIONS. A pulled
  transaction whose Plaid ID is in that set is skipped. Re-running any window
  is therefore a no-op for already-loaded rows.
- **Statement rows** dedupe by fingerprint (§5.3) stored in `source_ref`.
- **Migration rows** dedupe by `monarch:<legacy-id>`.
- **Archive awareness (specced, §13.2):** if yearly archival is ever
  activated, the archived years' `source_ref` sets are recorded in an
  archive index so dedupe still sees them after the rows leave the live tab.
- Pending→posted transitions and bank-side removals are *not* specially
  reconciled by the as-built engine: the windowed pull plus `source_ref`
  dedupe means a transaction that changes ID or amount at the bank can
  appear as a new row; the weekly review's validation pass (split sums,
  duplicate IDs, balance movement) is the backstop that surfaces such
  anomalies (§10.3).

### 4.3 The categorization decision chain

Every ingested transaction — from Plaid, from a statement commit, or from a
migration import — is categorized by the **first level that can decide**.
The order is fixed:

1. **Sheet rules in priority order** — standing rulings first (they are
   simply the lowest priority numbers), then user/imported rules. A rule
   matches per §3.2.6 (match type/value against merchant name *and* raw
   description, optional account scope, optional amount condition). On a
   match the transaction gets the rule's `action_category`;
   `category_source` is stamped `standing_ruling` if the rule's source is
   `standing_ruling`, else `monarch_rule`.
2. **Merchant history** — the MERCHANTS map (§3.2.7). Matching is on the
   normalized merchant name: exact match, or a word-boundary prefix match in
   either direction; the longest matching key wins. Bank/broker
   pseudo-merchants on the skip list never match. Outcomes:
   - The merchant has a real `default_category` → that category,
     `category_source = monarch_history`.
   - The merchant's default is the **MIXED sentinel** (`MIXED —
     review/split`) → the transaction gets a provisional category from the
     bank map (level 3), `category_source = plaid_map`, and
     `needs_review = split_candidate`. Split candidates are **not** queued
     in REVIEW_QUEUE (a single mixed merchant would flood it); they stay
     flagged in the ledger and are counted in the weekly review.
   - Independently of the map, a merchant whose normalized name contains a
     built-in mixed token (the code's list covers the big marketplace /
     warehouse / EV-charging names of the reference deployment) is treated
     the same way: provisional bank-map category + `split_candidate`.
3. **Bank category map** — a mapping from the bank's own category taxonomy
   (Plaid Personal Finance Category, primary + detailed) to app categories,
   with merchant-name refinements inside it: e.g. food-and-drink rows whose
   merchant matches a grocery word list become Groceries, coffee-word
   merchants become the coffee category, fuel-station names become Gas,
   rideshare names become Taxi & Ride Shares, utility names are split into
   Gas & Electric / Internet & Cable / Phone / Water / Rent by description
   keywords, income rows become Paychecks or Interest by detail, loan
   payments split card vs other by detail. For rows with **no** bank
   category (statement/manual rows), the same function applies generic
   keyword fallbacks (grocery words, coffee words, payroll/salary/direct-
   deposit words) so a statement-only deployment still auto-categorizes the
   obvious merchants. Returns empty when nothing matches.
4. **Review queue** — if no level decided: category = `Uncategorized:
   Excluded from budget`, `category_source = none`,
   `needs_review = uncategorized`, and a REVIEW_QUEUE row is created
   (§4.7).

**Category-name safety net (cold-start aliasing).** The chain speaks the
reference deployment's category names. After the chain answers, if that
category does not exist in *this* deployment's CATEGORIES, the engine checks
a built-in alias table mapping reference names to generic starter-pack
equivalents (e.g. the reference coffee category → the starter pack's coffee
category; the reference fuel category → the starter fuel category). If the
alias exists in this deployment it is used; otherwise the transaction falls
to the uncategorized sentinel. The chain never invents a category.

**Provenance values (`category_source`)**, summarized: `standing_ruling`,
`monarch_rule`, `monarch_history`, `plaid_map`, `transfer_pair` (§4.4),
`manual` (human edits in the app), `none`. User-facing suggestion copy says
"merchant history" / "rule", never a vendor name; the stored values above
remain valid history-level labels.

### 4.4 Transfer detection and pairing

**Principle.** Money moving between the household's own tracked accounts is
never income and never an expense. Both legs stay in the ledger, linked, and
excluded from every total — otherwise card spend double-counts (once as
purchases, once as the payment) and savings look like spending. Movements to
accounts the system does *not* track are not internal transfers: they keep
their purpose category, because that money actually left the household
budget.

**Pairing algorithm** (runs over each newly ingested batch):

1. A row "looks like a transfer" if its bank category primary starts with
   `TRANSFER`, or its normalized raw description contains any of: `payment`,
   `transfer`, `online pymt`, `withdrawal to`, `deposit from`.
2. Group the batch by absolute amount (to the cent). Within a group, two
   rows pair when: they are in **different accounts**, have **opposite
   signs**, their dates are within **±3 days**, and at least one side looks
   like a transfer. Each row pairs at most once (first match wins, scanning
   in order).
3. A pair gets `transfer_pair_id = TP-<seq>` (sequence restarts per run —
   the ID is a link, not a global counter). Both legs' category becomes
   **Credit Card Payment** if either account's type contains `credit`, else
   **Transfer**; `category_source = transfer_pair`; `needs_review` cleared;
   `exclude_from_reports = Yes`.

**Unpaired legs.** After pairing, a row that looks like a transfer, has a
bank TRANSFER category, and did not pair is handled in this exact order:

1. The optional `instance_rules.explain_unpaired(row)` hook is consulted
   (§2.5). If it returns an explanation (category/source/note), it is
   applied. This is where deployment-specific knowledge lives — the
   reference deployment's instance rule explains one member's
   paycheck-sweep leg (pay lands in a personal account; the sweep to joint
   often has no visible counterpart yet) as a Transfer with an explanatory
   note.
2. Generic pattern: a raw description containing `statement credit` is filed
   as Credit Card Payment with `category_source = transfer_pair`.
3. **Guard:** if the decision chain already assigned a category from a rule
   or merchant history (`standing_ruling` / `monarch_rule` /
   `monarch_history`), or a non-trivial bank-map category, the fallback
   **never overwrites it**. (This guard exists because the fallback once
   threatened human-meaningful categorizations of transfer-ish rows.)
4. Otherwise the leg is filed as Transfer / `transfer_pair`, and: if the
   account type contains any of `brokerage`, `ira`, `roth`, `hsa`, `cd`,
   it is treated as a routine internal sweep (money-market movement with no
   separate counterpart expected) — no review flag, explanatory note
   attached. Otherwise `needs_review = unpaired_transfer` and a
   REVIEW_QUEUE row is created.

**Income-counted-once rule.** Where a paycheck lands in a personal account
and is later swept to a joint account, the *credit in the personal account*
is the income event (category Paychecks, at that account, on that date); the
sweep is a transfer pair (or an explained unpaired leg), never income again.
Any report that counted both would overstate household income by the full
salary.

**Monthly-close gate.** The monthly close does not sign off unless: zero
unpaired transfer legs older than 7 days, and total Transfer-in equals total
Transfer-out across the ledger for the month, to the cent. A mismatch means
a missing leg somewhere and is investigated or explicitly ruled external.

**Partial/split transfers.** Amounts that do not match exactly (fees
skimmed, FX) pair only with evidence or human confirmation; one-to-many
sweeps pair as a group under one `transfer_pair_id` with the legs listed in
the note. (The automatic algorithm pairs 1:1 only; group pairing is a human
action.)

### 4.5 Rollup regeneration (ACTUALS and MONTHLY_MERCHANT)

Both rollups are **fully regenerated from TRANSACTIONS** — never
incrementally patched — under the quota gate of §4.1 step 10.

- **ACTUALS:** group all ledger rows by (month = `date[:7]`, category,
  group, exclude flag); sum positive amounts into `spent_out`, absolute
  negative amounts into `received_in`, count rows. Sort by key. Write the
  table at A1 with a fixed engine-note row, month keys apostrophe-prefixed,
  and clear any stale tail rows with the Sheets clear API (§3.2.17).
- **MONTHLY_MERCHANT:** same aggregation by (month, merchant, exclude flag),
  skipping rows with a `transfer_pair_id` and rows with an empty merchant.
- Regeneration is deterministic: given the same TRANSACTIONS, the rollups
  are byte-identical. Any view discrepancy is therefore a ledger question,
  never a rollup question.
- A rollup failure is caught, recorded in the run's `errors`, and never
  fails the sync (the previous rollup remains in place).

### 4.6 Recurring-series detection

`detect_recurring()` groups the whole ledger by (merchant_clean, account_id)
and qualifies series as follows:

1. At least **3 occurrences** with a parseable date and a non-zero amount.
2. For **income series** (median amount negative): same-day credits from the
   same merchant+account are first **merged into a single pay event** (a
   payday split into a regular + top-up credit is one occurrence); if
   merging drops the count below 3, the series does not qualify.
3. Amount stability: maximum deviation from the median amount, as a
   percentage of the median, must be ≤ **25% for expense series** and
   ≤ **60% for income series** (the income relaxation exists because pay
   varies — e.g. leave top-up structures; income series are judged mainly
   on timing).
4. Timing: median interval must be **6–400 days**; interval jitter,
   `(max − min) / median`, must be ≤ **0.35**.
5. Cadence from the median interval: ≤10 d weekly, ≤18 d biweekly, ≤45 d
   monthly, ≤100 d quarterly, else yearly. The series' category is its modal
   category; `next_expected_date` = last date + median interval.

**Write-back rules (D11).** Detection results merge into RECURRING by
(merchant, account_id): rows whose status is `active` or `ignored` are
**preserved verbatim and never overwritten or duplicated**; a still-
qualifying `to_review` row keeps its ID and status with refreshed
statistics; a brand-new series gets the next `REC-<n>` ID and status
`to_review`. Trailing rows left over from a shrink are blanked. New
detections therefore always wait for a human Confirm/Ignore in the app
(§8.11), and a human decision is permanent against re-detection.

The weekly review additionally flags price increases, duplicate series, and
a series that has stopped (possible failed payment) (§10.3). Some real
outflows are correctly *not* series (irregular amounts/cadence — e.g.
pay-per-visit childcare) and the detector is expected to leave them alone.

### 4.7 Review-queue suggestion pass

`suggest_review()` fills columns M–P (§3.2.15) for every **open** queue item
that lacks them. It is idempotent, never touches resolved items, and runs
inside every sync (guarded) as well as standalone. If the M–P headers are
missing it writes them first.

**For `unpaired_transfer` items**, evidence is evaluated in this order:

1. **Matching leg search:** an opposite-sign, equal-|amount| (within half a
   cent) transaction in a *different* account within ±3 days → suggest
   `mark_transfer`, confidence **high**, reason quoting the leg's amount,
   account, date, and description.
2. **Same-account offset:** an offsetting entry in the *same* account →
   suggest `none`, confidence low, with reasoning that money going out and
   coming back in one account looks like a return, not a transfer — the
   human must decide.
3. **Known unreachable-counterpart patterns:** descriptions naming a
   brokerage that is not among the linked accounts feeding the ledger →
   `mark_transfer`, confidence medium, reason explaining the receiving side
   never arrives. (Pattern texts are written generically — "the receiving
   account is not linked, so its side never reaches the ledger".)
4. **Cashed paper check** (description indicates a check with no payee) →
   `none`, low: a cashed check has no electronic counterpart and names no
   payee; it needs a category from the human.
5. **Transfer-by-description** (`deposit from` / `withdrawal to` present but
   no leg found) → `mark_transfer`, low.
6. **Default:** `none`, low, stating that all accounts were searched for an
   opposite leg within 3 days and none was found.

**For `uncategorized` items**, evidence in this order:

1. **Merchant map entry:** if the merchant has a real default → `set_category`
   to it; confidence high when default share ≥ 0.8 with ≥ 5 samples, medium
   when share ≥ 0.5 with ≥ 3 samples, else low; the reason cites the mix
   ("history shows *k* of *n* sampled transactions as *Category*"). If the
   default is the MIXED sentinel → `none`, low, citing the genuine mix.
2. **The ledger's own categorized history** for the same merchant/description
   (rows still awaiting review are not precedent). Strongest sub-case: an
   exact-amount, opposite-sign entry in the same account under the same bank
   description within 31 days → almost certainly a refund of it →
   `set_category` to that entry's category (confidence low, reason spells
   out the refund logic). If all other rows under the name share one
   category → `set_category` to it; confidence medium when the precedent was
   set by a rule/history, low when set by the bank map. If the ledger's own
   history disagrees, that disagreement is noted and no precedent is claimed.
3. **A sheet rule that covers it now** (standing rulings checked first, then
   other rules) → `set_category`, medium.
4. **Concrete situational evidence:** a same-account offset from the same
   merchant (likely a returned payment, not income) → `none` with the
   reasoning; or ≥ 2 credits of exactly the same amount from different
   people within a week (looks like a shared expense being split) → `none`
   with that observation.
5. **Default:** `none`, low — "no history for this merchant yet; your
   decision sets the precedent."

Note the deliberate honesty: `none` is a first-class suggestion. The queue
exists because the machine could not decide; the suggestion pass's job is to
marshal evidence, not to manufacture confidence. The app-side Accept action
(§8.3) applies a suggestion through the normal write paths; nothing in the
suggestion pass itself changes any transaction.

### 4.8 Merchant self-learning

`learn_merchants()` derives MERCHANTS defaults from the deployment's own
confirmed ledger rows — this is what frees a fresh deployment from needing
any imported history (§11.4).

- **Eligible evidence rows:** category not in the skip set (blank,
  uncategorized sentinel, Transfer, Credit Card Payment);
  `exclude_from_reports` ≠ Yes; not a split child; `needs_review` ≠
  `split_candidate`; and `reviewed = Yes`.
- Group by normalized merchant name. A merchant qualifies with **≥ 2**
  eligible rows.
- Its default is the **modal category when that category covers ≥ 60%** of
  its rows; otherwise the **MIXED sentinel**.
- The learned row records: display name, row count (in both count columns),
  the default, the modal share (2 dp), the mix (`Category: n; …`, top 4),
  treatment `learned`, and a dated note.
- **Append-only:** merchants already present in MERCHANTS are never
  overwritten — a curated or imported row always wins. Learning only adds
  new merchants.
- Sync runs learning (quietly, guarded) whenever a sync added rows, so every
  Review resolution and recategorization makes the next import smarter.

### 4.9 Balances, snapshots, FX, and net worth

**Balances.** Each sync's Plaid payload carries account balances. The engine
maps them by mask onto ACCOUNTS (last occurrence wins when an institution is
linked twice), writes `current_balance` / `balance_updated_at`, and upserts
today's BALANCE_SNAPSHOTS rows for the priced accounts (same-day replace,
§3.2.19). A committed statement also sets its account's balance to the
printed closing balance (§5.5).

**FX.** The deployment's pair is the SETTINGS value `fx_pair` (default
`USD/INR`) — never hard-coded. Unless `fx_pinned = Yes`, each qualifying
daily sync refreshes the rate from frankfurter.app
(`https://api.frankfurter.app/latest?from=<base>&to=<quote>`, no API key),
stores it under `fx_usd_inr` for the USD/INR pair (else `fx_rate`), and
stamps `fx_as_of` with the reference's own date. On fetch failure the last
rate is kept and the fact is noted in the run summary. A change smaller than
0.00005 is treated as unchanged (no writes). Pinning (via the sheet or the
app's FX card, which pins on save) freezes the rate until unpinned.

**Net-worth computation** (`compute_net_worth`): for each NET_WORTH holding,
effective balance = override → live Plaid balance (for `source = plaid`) →
`balance_native` (§3.5). Holdings priced in the pair's quote currency are
converted at the stored rate (native ÷ rate); others are taken as base
currency. Assets and liabilities are summed separately; total = assets −
liabilities. A missing/zero FX rate is a hard error for this computation
(and only this computation). `snapshot_net_worth` upserts today's
NET_WORTH_SNAPSHOTS row (same-day replace) with the rate used.

---

## 5. Statement import pipeline

### 5.1 Ingestion modes

Every account has an `ingestion_mode` (§3.2.4):

- `plaid` — daily polling via Plaid.
- `statement` — uploaded PDF/CSV parsed into the ledger; monthly freshness,
  zero credential sharing.
- `hybrid` — Plaid for timeliness + statements as the monthly reconciliation
  truth.
- `manual` — rows entered by hand; never overwritten by sync.

Statement mode is the fallback for any institution that cannot link, and the
only path for institutions with no Plaid coverage. A deployment can run
entirely on statements (§11.4). Format priority in principle: CSV/OFX/QFX
export > text PDF > scanned PDF (OCR, lower confidence by default). **As
implemented**, the pipeline supports CSV and text-based PDF (via
`pdftotext -layout`); OFX/QFX and OCR are not implemented (Appendix A).

### 5.2 Intake

Two doors, one pipeline (D9): files dropped into the shared Drive
**Statements Inbox** folder (either household member can drop files; the
daily job stages any file not already in STATEMENT_IMPORTS), and files
uploaded in chat (processed on the spot). The account a statement belongs to
is identified from its header/mask; **if the mask does not match a known
account, the import stops and asks** — a statement is never filed to a
guessed account.

### 5.3 Parsing

**CSV** (`parse_csv`): the header row is found within the first 15 rows by
requiring a date column plus an amount-or-debit column plus a
description/name/transaction column. Column roles are then located by
substring: transaction/posting date, description/name/merchant, amount, or
split debit/credit columns, and an optional running-balance column. Rows
with an unparseable date or amount are skipped. Amounts are parsed with a
money parser handling `$`, thousands separators, parentheses-negatives, and
a trailing `CR` (which flips sign). The sign is normalized to the ledger
convention (positive = money out); where a file uses split debit/credit
columns, debits are money out and credits money in.

**PDF** (`parse_pdf`): text is extracted with `pdftotext -layout`. Metadata
is regex-extracted: the account mask ("ending in NNNN"), opening balance
(previous/beginning/opening balance), closing balance (new/ending/closing
balance), payment due date, and minimum payment. Transaction lines are
matched by a line regex — a leading `M/D` or `M/D/YY(YY)` date, a
description, and a trailing money amount separated by ≥ 2 spaces.

**Date normalization (critical).** Every parsed date passes through
`norm_date`, which tries, in order: `YYYY-MM-DD`, `MM/DD/YYYY`, `MM/DD/YY`,
`MM-DD-YYYY`, `D Mon YYYY`, `Mon D, YYYY`, `YYYY/MM/DD`; yearless `M/D`
dates take the current year. Output is always ISO. This is load-bearing:
the rollups slice `date[:7]` for the month key, so an un-normalized
`MM/DD/YYYY` date would silently corrupt monthly aggregation.

**Fingerprint.** Each parsed row's dedupe fingerprint is
`sha256(account_id | ISO-date | amount(2dp) | normalized-description[:40])`,
truncated to 16 hex chars. Committed rows store it in `source_ref` and get
`txn_id = st_<fingerprint>`.

**Staging.** Parsed rows are appended to STAGING with `confidence = high`
when the row has an amount (the as-built confidence rule — see Appendix A)
and the import is recorded in STATEMENT_IMPORTS with parsed counts, opening/
closing figures, and the computed closing balance (§5.4). Nothing has
entered TRANSACTIONS yet.

### 5.4 The reconciliation gate (D8, as amended)

The gate is computed as: `closing_computed = opening − Σ(amounts)` (amounts
are money-out positive), and the import **ties** iff
`|closing_computed − closing_printed| < 0.005` — half a cent.

- **Exact tie → auto-commit.** The import may enter the ledger with no human
  in the loop.
- **No tie → nothing is committed.** The import report shows the gap; a
  human approves with `statements.py process <file> --commit`, or the rows
  never leave STAGING.
- **CSV amendment:** CSV exports carry no printed closing balance, so `tie`
  is undefined and can never be exact — approval is the *only* commit path
  for CSVs. (Before this amendment, the gate as originally specified —
  exact tie + all rows high-confidence — made CSV statements uncommittable;
  the cold-start test caught this, §11.4.)
- The daily job never passes `--commit`: Inbox files are staged and gated
  only, so unattended runs can auto-commit exact ties but can never force a
  non-tying import into the ledger.
- The original D8 formulation also required "all rows high-confidence" for
  auto-commit; the as-built gate commits on an exact tie alone (the tie
  itself is the strong check — a misparsed row would break the arithmetic).
  See Appendix A.

### 5.5 Commit

On commit (tie or `--commit`):

1. Load existing `source_ref`s; skip rows whose fingerprint is already
   present (re-importing the same file commits 0 new rows — proven by the
   cold-start test).
2. Categorize each new row through the **same decision chain as bank sync**
   (§4.3), with the account's name resolved from ACCOUNTS. (Before the
   cold-start fixes, statement commits bypassed categorization entirely and
   landed with blank categories; §11.4.)
3. Append rows to TRANSACTIONS with `source = statement`, the fingerprint in
   `source_ref`, exclusion flags derived from the decided category, and
   `reviewed = No` exactly for rows flagged `uncategorized` /
   `unpaired_transfer` — which also get REVIEW_QUEUE rows.
4. If the statement printed a closing balance and the account is known: set
   ACCOUNTS.current_balance to it and upsert today's BALANCE_SNAPSHOTS row
   with `source = statement`. A committed statement is that account's
   balance truth until a newer figure arrives.

### 5.6 Gap detection

The weekly review checks each statement-mode account's STATEMENT_IMPORTS
history: if a period is missing (e.g. no statement for last month by
mid-month), it names the gap rather than letting the ledger silently go
stale (§10.3).

### 5.7 Honest tradeoffs of statement mode

Delayed, not live (complete only to the last statement close; pending
transactions never appear; mid-month pace is approximate); the user's effort
is the sync (mitigated only by the gap detector); parser maintenance when
banks redesign layouts (a layout change fails the gate loudly — safe — but
needs a parser fix).

---

## 6. Budget model

### 6.1 Where the numbers live

Three stores interact:

- **CATEGORIES** (§3.2.5) holds each category's *configuration*: budget_type,
  rollover, base monthly amount, annual amount.
- **The plan tab** (`YYYY_MONTHLY_BUDGET`, §3.4) holds each category line's
  *per-month planned figures* (Monthly cell + optional Ovr cell per month).
- **ACTUALS** (§3.2.17) holds derived per-month spent/received per category.

A category's **effective planned** for a month = Ovr if set, else Monthly
(§3.4). A category's **spent** for a month = its ACTUALS `spent_out` for that
month (with split children counted in place of parents, and excluded rows
never included). **Remaining** = effective planned − spent (modified by
rollover, §6.2). **Left to Budget** for a month = planned income − planned
allocations, shown in the Expense Budget header and red when negative.

### 6.2 The two independent settings: budget_type × rollover

Every category carries two fully independent settings, both stored in
CATEGORIES and editable at any time:

| Setting | Values | Meaning |
|---|---|---|
| `budget_type` | **Monthly** | The planned number is a monthly spending *limit* on every-month spending (groceries, restaurants). |
| | **Non-Monthly** | The planned number is a monthly *set-aside* toward irregular lumps (an annual premium, travel, registration) — money piles up until the bill lands. The category has an **annual amount**; the monthly set-aside is annual ÷ 12. |
| `rollover` | **Yes** | Unspent planned carries into the next month (sinking-fund behavior). |
| | **No** | The category resets every month; unspent planned evaporates. |

All four combinations are valid. Defaults for new categories: Monthly +
Rollover = Yes.

**Rollover arithmetic** (computed for display in Expense Budget and the
category page, only for rollover = Yes categories): **Carried in** =
cumulative (planned − spent) from the plan's first January through the prior
month (may be negative); **Effective budget** = this month's planned +
carried in; **Remaining** is judged against the effective budget. No view
shows carry-forward for a category whose flag is off (P10).

**Section vs type warning.** The plan tab's five sections (§3.4) include one
*named* "NonMonthly", a display grouping inherited from the household's
original spreadsheet. It is **not** the same thing as `budget_type =
Non-Monthly`. Categories sitting in that section are not automatically
Non-Monthly-typed; flipping them is an explicit per-category decision in the
app, and until flipped they behave as Monthly categories that happen to be
grouped together.

### 6.3 Base amounts, one-month overrides, resets, and BUDGET_HISTORY

- **Base amount.** Every category has one: for Monthly categories, the base
  monthly amount (CATEGORIES.base_monthly_amount); for Non-Monthly, the
  annual amount (CATEGORIES.annual_amount; monthly = annual ÷ 12). The base
  is the default for future plan generation and the source for resets. **A
  base change alone never rewrites existing plan lines.**
- **One-month override.** A user may override one month's planned amount
  without touching the base: the app writes that month's Ovr cell in the
  plan tab plus an explanatory note in the month's Notes cell. The base
  resumes the next month. Inline planned-amount editing in the Expense
  Budget table is exactly this operation.
- **Reset-from-month.** Pick a category, a starting month, and (implicitly)
  its base: the app rewrites that category's plan lines from the chosen
  month onward to the base (Monthly cell = base, or annual ÷ 12; Ovr
  cleared; Notes tagged), leaving earlier months untouched. A "Reset all
  categories" variant exists at the Budget header. The confirmation dialog
  shows before/after per affected month and the **total delta** before
  anything is written. A reset is **not zero-sum** — total planned changes
  by the delta, and Left to Budget reflects it immediately. If the category
  has rollover on, the reset month also restarts its rollover accumulation
  from the new baseline — stated on the confirmation screen, never silently.
- **BUDGET_HISTORY.** Every base change, monthly override, and
  reset-from-month appends a row (§3.2.14) with old/new amounts, reason, and
  source. The category detail page shows the base, the current month's
  effective amount, and this history — the audit trail lives in the sheet
  (P1, P5).

### 6.4 BUDGET_MOVES — moving planned money, with a log

The "roll with the punches" mechanic, formalized. A move transfers *planned*
money between two categories for a month (or to/from `BUFFER`, the
unassigned-money pseudo-line). No funds move (P8).

- **Zero-sum by construction:** a category → category move changes neither
  the month's total budget nor the Buffer; only BUFFER-sided moves change
  the Buffer.
- **How an applied move lands:** the move writes that month's **Override**
  values in the plan tab for the two lines (source planned − amount,
  destination planned + amount) and puts `MV-####` + the reason in each
  line's Notes cell. The plan therefore always shows the *effective* plan,
  and the sheet alone can explain it. A BUDGET_MOVES row (§3.2.13) records
  both sides' remaining-before balances, the reason, and who requested it.
- **Undo** is a new reversing move referencing the original
  (`reverses_move_id`). The original row is never edited.
- **Guardrails:** the transfer modal enforces a source floor — an amount
  exceeding the source's effective planned is blocked with a clear message,
  never silently clipped. A move can't take a source category's remaining
  below $0 unless it is explicitly a `cover_overspend` recorded in reverse
  (flagged; reports show it). Rollover moves adjust the destination's
  effective available in the month they take effect, computed from
  BUDGET_MOVES — rollover balances are derived, never hand-edited.
- **Who can move:** either household member, in one line in chat or via the
  Expense Budget transfer action / category page. **The assistant may
  propose moves** (the weekly review does — e.g. "Category X is over;
  Category Y has remaining — move the difference?") — a proposed move sits
  in `proposed` status and changes nothing until a human approves. The
  assistant never applies its own proposals unapproved; this also binds
  feedback-driven changes (§10.2).
- **Timing:** moves apply to the current or a future month; fixing a past
  month is allowed only as a move with that effective month, and reports
  re-derive — the timestamps make it obvious it was recorded later.
- **Visibility:** the Budget tab shows each category's moves in/out for the
  month next to its planned/actual/remaining; a Moves view shows full
  history filterable by month, category, or person — so "why is this
  category's budget different this month?" always has a one-click answer.
- **Month-end sweep (optional):** leftover flexible money may be offered
  three ways — sweep to Buffer, roll into a named sinking-fund category, or
  top up a goal — each landing as logged moves when picked. Proposed by the
  weekly review, never automatic.

### 6.5 Year view and future-year generation

- The Expense Budget Month/Year toggle's **Year view** is a table: per
  category, annual planned (= Σ of the year's monthly effective amounts;
  for Non-Monthly categories anchored on `annual_amount`), actual
  year-to-date, % of annual budget used vs % of the year elapsed
  (over-pace categories flagged), and the monthly set-aside for Non-Monthly
  categories. The current year's view is computed from the existing monthly
  plan lines — no regeneration.
- **Future years:** a new year's monthly lines are *generated* from category
  configuration (base/annual amounts + resets) by a step proposed to the
  user at year-end and run only with approval — generation never silently
  overwrites a hand-built plan.
- The app's **"Start \<next year\>"** action (Income tab, §8.4) is the
  mechanical counterpart: it duplicates the current year's INCOME +
  MONTHLY_BUDGET tabs under the next year's names as the starting point
  (fallback: create structurally identical zeroed tabs). Because the new
  tabs' sheet IDs don't exist until the queued creation lands, they appear
  in the year switcher only after the next refresh (§9.5).

### 6.6 One-time migration utility: category-config backfill

`engine.py backfill-category-config` seeded CATEGORIES' budget columns from
an existing plan: for each category, a built-in mapping table assigns plan
lines to categories (combined lines go to their dominant category only);
`base_monthly_amount` = the *mode* of the category's monthly planned values
(the median if there is no unique mode; blank if no plan lines);
`annual_amount` = their sum; `budget_type` = Monthly for every category
(non-monthly assignments are the user's call in the UI, never guessed). The
utility fills only empty cells — idempotent, never overwrites. It is a
migration tool, not part of steady-state operation.

### 6.7 Method borrowings (for design reviewers)

Kept from the household's own practice: plan in the sheet by income source;
Fixed/Flexible/NonMonthly section blocks; Buffer as the month's truth; goals
funded as first-class lines, not leftovers. From Monarch: per-category
rollover for non-monthly categories; a single "flexible money left" glance
number. From YNAB: the zero-based check (every planned dollar has a line;
Buffer < 0 months are flagged); cover-overspend moves instead of broken
budgets. From EveryDollar-style planning: a paycheck-planning view (which
paycheck covers which fixed bills, generated from the INCOME tab + RECURRING
due dates) — specced, partially realized via the Income tab and Recurring.
An **Unbudgeted section** (categories with actuals but no plan line) appears
in Expense Budget, collapsed by default.

---

## 7. Goals model

### 7.1 Definitions

A **goal** (GOALS, §3.2.8) is a named savings/paydown target: target amount,
optional target date, optional monthly planned contribution, type
(`save_up` / `pay_down`), status. Goals are funded by **earmarks**: amounts
of specific accounts' balances reserved for the goal (GOAL_ALLOCATIONS),
plus **contributions**: recorded funding events (GOAL_ACTIVITY). Per P7, a
goal is never a category and never a transaction classification.

The app computes for each goal: % funded, months remaining to the target
date, required/month to hit the date, forecast completion at the recent
3-month contribution pace, and a status chip (At risk / On track /
Completed).

### 7.2 The funded amount and the no-double-counting rule

A goal's funded amount is:

```
funded(goal) = Σ over accounts of min( account's total earmarks for this goal,
                                       that account's current balance )
```

where an account's earmarks for the goal comprise (a) its whole-account /
fixed / percentage allocations (§7.3–§7.4) and (b) its transfer-contribution
earmarks (§7.5). The per-account `min(·, balance)` cap is the
no-double-counting rule: if an account is allocated wholesale to a goal
*and* individual transfers into it are also counted toward the same goal,
the goal can never claim more than the account actually holds. (An earlier
formulation summed allocations + contributions and capped the total per
account at the balance; the rule as implemented caps the combined claim per
account identically.)

### 7.3 Allocations

- An **allocation** earmarks money *already in* an account — no transfer is
  required or implied. Any asset account type is assignable, including CDs.
- Candidate accounts for a goal = the global goal-accounts pool
  (`goal_id = *` rows) ∩ the goal's own eligibility rows, per §3.2.11.
  Liabilities never appear as candidates.
- **Hard cap (current behavior):** Σ earmarks on one account across all
  goals ≤ that account's current balance, enforced inside the space's
  `setgoalallocation` action as well as in the UI, with the unallocated
  remainder shown in the block message. (This replaced an earlier
  warn-only/flag-red behavior; see Appendix A.)
- The goal page shows allocations as **one table** — Account · Allocated ·
  Balance · Share — with inline allocated-amount editing and the
  unallocated/over-allocation math.
- **Allocate more (incremental allocation):** an "Allocate more" form takes
  just the additional amount (e.g. +$1,000 on an existing $8,000 earmark)
  and increments the (goal, account) earmark, showing the new total; the
  hard cap applies to the increment. Set-total editing remains as the
  secondary path; a symmetric reduce-by-amount action exists alongside it.
- **Move allocation:** a single action — account + source goal + destination
  goal + amount — applied atomically: decrease the source earmark, increase
  the destination earmark, write activity entries on **both** goals. The
  amount may not exceed the source goal's allocation in that account.
  Same-account moves leave the account total unchanged, so the hard cap is
  inherently satisfied. Cross-account moves for the same goal are a
  secondary option, with the destination account's cap check applied.
- **Eligibility editing:** in a goal's Manage accounts, once eligible
  accounts have been selected and saved, the section shows a collapsed
  summary of the chosen accounts with an Edit affordance — it does not
  re-present the full picker by default.

### 7.4 Percentage ("allocate all") allocations

Alongside a fixed dollar amount, the user can choose **100% (all)** for an
(account, goal) pair, stored as a percentage directive in
GOAL_ALLOCATIONS.mode (§3.2.9). A percentage allocation is **dynamic**: the
earmarked amount is computed from the account's *current* balance, so if
the balance grows by $1,000 the goal's allocated amount grows automatically,
and it shrinks if the balance falls. Fixed-dollar allocations are unchanged
by balance movements. A 100%-allocated destination account also drives
auto-attribution of incoming transfers (§7.7).

### 7.5 Contributions on transfers

The bridge between the transaction world and the goals world — designed so
the transaction itself is never touched (P7):

1. A transfer between the user's own accounts is categorized Transfer on
   both legs, paired, excluded from totals (§4.4). Full stop.
2. From either leg's editor (or from a transfer's review item), the user
   chooses **"Count toward a goal"**, picks a goal, and confirms an amount
   (default: the transfer amount).
3. The app writes a GOAL_ACTIVITY entry of type `transfer_contribution`
   referencing the transfer (its date and from → to accounts are recorded
   in the entry and shown on the goal page) and an earmark of that amount
   inside the transfer's **destination account** (GOAL_ALLOCATIONS), raising
   the goal's funded amount under the §7.2 rule.
4. Constraints: at most **one active contribution per transaction per
   goal**; counting the same transfer from the other leg is refused;
   contributions respect the goal-accounts pool exactly like manual
   allocations (destination account must be pool ∩ eligible); the transfer's
   category, pairing, and every budget figure are untouched.
5. **Removal** reverses the earmark and is recorded; the goal's activity
   list labels each contribution with its source transfer and offers the
   same Remove.

Worked example (invented): a $3,500 transfer from checking to a brokerage
account that is earmarked to a relocation goal — the $3,500 credit counts
toward that goal via "Count toward a goal"; the transfer stays a Transfer.
Second example: a $1,000 transfer into a savings account shared by several
goals — "Count toward a goal" earmarks that specific $1,000 to the one
chosen goal inside that account, independent of the other goals sharing it.

### 7.6 Split contributions

One transfer's "Count toward a goal" can **split across multiple goals** in
a single action:

- Lines may not exceed the transfer amount in total; any remainder is shown
  explicitly as "not earmarked".
- Each line earmarks in the destination account with its **own**
  GOAL_ACTIVITY entry.
- Removal reverses per line.

### 7.7 Standing recipes and auto-attribution

- A **recipe** (TRANSFER_GOAL_RECIPES, §3.2.12) is a saved default split for
  transfers into a destination account (scoped to an account pair /
  destination account): either a fixed-amount waterfall or a percentage
  split.
- A matching incoming transfer applies the recipe **automatically**; the
  applied attribution appears in Review as done, **with Undo**.
- A destination account allocated 100% to one goal (§7.4) **auto-attributes**
  incoming transfers to that goal.
- With no recipe and multiple eligible goals, the user is prompted once;
  choosing "remember this split" creates the recipe from that split.
- **Planned vs contributed:** the goal view shows the current month's
  contributions total (from GOAL_ACTIVITY) next to the goal's planned
  $/month, so funding discipline is visible month by month.

### 7.8 Discoverability contract

Goal allocation controls must be reachable in **≤ 2 taps** from both the
Overview and the Review tab: "Count toward a goal" appears on transfer
review items; the Overview goals card carries an Allocate / Manage
allocations action; the goal page has one clearly labeled path to its
allocation controls. (This contract exists because the feature's first
placement failed exactly this test in user review.)

### 7.9 What goals deliberately do not do

- No automatic transfers between accounts for goals (undecided by the
  product owner; manual allocation is the mechanism).
- Moving money *between goals* for planning purposes goes through
  BUDGET_MOVES `goal_reallocation` (§6.4) — one audit trail — distinct from
  moving an *earmark* between goals in one account (§7.3), which is an
  allocation operation with activity entries on both goals.

---

## 8. UI specification

The UI is a single web app ("space") with a tabbed top level. This section
specifies every tab in its final order, every detail page, and the global
interaction rules. Unless a tab says otherwise, everything renders from the
local snapshot (§9) and every mutation follows the write contract of §9.4.

### 8.1 Global chrome

- **Header:** app title; a **Refresh button** with the last-refreshed time;
  the **sync status pill** (§8.2); sheet links labeled "In the Budget
  folder: Plan · Ledger" (deep links to the two workbooks); a **feedback
  composer** button (§8.17).
- **Tab bar, in order:** Overview · Income · Expense Budget · Goals ·
  Transactions · Merchants · Accounts · Net Worth · Categories · Recurring ·
  Review · Rules · Charts. The Review tab carries a badge with the open-item
  count.
- **Layout system (one system, every tab):** a single full-width container
  with identical side padding on every tab (the Accounts tab is the
  reference framing); content blocks are **slim cards** — bordered, lightly
  shaded containers with thin padding, a compact header row (title +
  optional count/action), and compact content. No tab invents its own
  narrower container. **No page-level horizontal scrolling at any width.**
- **Density:** lists are single compact rows; percentages appear wherever
  amounts are compared; long homepage lists live in fixed-height scroll
  cards with internal scrollbars (no show-all expansions on the homepage).
- **Mobile:** wide tables become stacked two-line rows (specified per tab);
  columns drop in a defined priority order; nothing scrolls sideways.
- **Numbers:** money formats as $X,XXX in lists (cents in detail views);
  negative amounts (money in) are visually distinct from positive (money
  out) per the ledger sign convention.

### 8.2 The sync status pill

A small header indicator with three states (full mechanics in §9.4–§9.6):

- **Synced** — the write outbox is empty and the last write is confirmed in
  the sheet.
- **Syncing… (n)** — *n* writes are queued or in flight, including while a
  batch window (§9.5) is open. Tapping the pill flushes the queue
  immediately.
- **Sync issue** — at least one write failed permanently (after retries) or
  hit a sheet-side conflict. Tapping opens a plain-language list of the
  pending/failed changes, each with **Retry** and **Discard**. A failed
  change remains visible in the UI, flagged as not-yet-in-the-sheet; the app
  never presents it as saved.

### 8.3 Overview

Purpose: everything actionable without leaving the homepage. Sections, in
order, each in its own card:

1. **Month summary strip** — income received this month, spending vs plan,
   remaining-to-plan.
2. **Review Inbox** (scroll card, header shows the open count) — deliberately
   the first action card, above Needs Attention, and tall enough to show
   ~7–8 items before scrolling. Each open REVIEW_QUEUE item is **one compact
   line**: short date · merchant (truncated) · amount · suggestion chip
   (e.g. "→ Groceries" / "Transfer") · **Accept** button inline. Expanding an
   item reveals the suggestion's reasoning, its confidence, and the
   secondary actions: Assign category, Mark as transfer, Keep as-is, Full
   editor, Feedback (§8.17). This is the same item component as the Review
   tab (§8.14), unabridged there. Accept applies the suggestion through the
   normal write paths and the item disappears.
3. **Needs Attention** (scroll card, directly below the Review Inbox) — one
   line per category that needs attention: name · "$spent / $planned" · a
   status figure at the right edge (over amount, or % used). A category is
   flagged when **spent > planned**, OR **projected month-end spend**
   (spent ÷ day-of-month × days-in-month) **> planned**, OR **≥ 85% of
   planned used** with month remaining. Only categories with planned > 0.
   Sorted worst first (largest projected overage). On narrow screens the
   spent/planned segment drops before anything wraps. Click → that
   category's detail page (§8.17).
4. **Income vs spending chart** — the same chart as on Charts (§8.16):
   monthly income (green) vs spending (red) bars/lines. (An earlier
   expenses-by-category chart in this slot was removed by product decision;
   it remains on Charts.)
5. **Top Categories** — top spending categories for the month, with
   per-category show/hide toggles and a show-more expansion inside the card.
6. **Goals card** — slim goal progress rows (name, current/target, progress
   bar with % beside the bar) plus an **Allocate / Manage allocations**
   action (the ≤ 2-taps discoverability contract, §7.8).
7. **Net-worth mini-summary** — current net worth with a short trend, as
   space allows. No text blobs anywhere on this tab.

### 8.4 Income

Data: the selected year's `YYYY_INCOME` tab (planned) + TRANSACTIONS/ACTUALS
(received) — the same data summarized in Expense Budget's summary strip and
Income section; one source of truth, two presentations.

- **Planned vs received line chart** (top card): two lines — Planned (from
  the INCOME tab's monthly lines) and Received (actual income for the month)
  — over a **trailing 12-month window**. A hover/tap tooltip shows month,
  planned, received, and the difference (received − planned). **‹ › arrow
  buttons** in the card header shift the window one month at a time,
  disabling at the earliest/latest month with data; the **keyboard
  left/right arrows** do the same while the card is focused (the card is
  focusable, with a visible focus ring). The window clamps to available data
  (months are included only if they have income lines or income-category
  actuals — no phantom $0 months).
- **Per-source table:** one row per income source: Planned vs Received vs
  difference for the selected month, with a totals row (planned, received,
  ahead/behind). A **month pager** (prev/next) and a **year view** (per-
  source monthly rows for the year) are both available.
- **Editing (write-through):** planned amounts are inline-editable per
  source per month (writes the INCOME tab's Monthly cell); sources can be
  **added** (appends a row in the tab's layout) and **deleted**
  (confirm-gated). Direct edits in Google Sheets flow back on refresh — the
  sheet is the only store.
- **Year switcher:** lists every year discovered by the `^\d{4}_INCOME$`
  pattern (§3.3); all reads/writes target the selected year.
- **"Start \<next year\>" action:** duplicates the current year's INCOME +
  MONTHLY_BUDGET tabs under the next year's names as the starting point
  (fallback: structurally identical zeroed tabs). New tabs appear in the
  year switcher after the next refresh (§6.5).
- **"Open in Google Sheets ↗"** deep link in the tab header, opening the
  Plan workbook at the selected year's INCOME tab.
- Excluded categories (e.g. Exclude from budget) never appear as income.

### 8.5 Expense Budget

Tab label is exactly "Expense Budget".

- **Summary strip** (top): planned income, total planned, spent,
  remaining-to-plan (Left to Budget; red when negative).
- **Search bar** above the category table: typing filters the table live to
  categories whose name matches (case-insensitive substring), across all
  sections; sections with matches stay expanded. Filtered rows remain fully
  clickable and their inline planned-amount editing works unchanged. The
  summary strip and donuts are **not** filtered — they always show the full
  month. Clearing restores the full table.
- **Allocation card — three donuts:** (1) Planned allocation (% by section);
  (2) Actual expenses (% of spent by section); (3) Actual expenses **by
  category** — every category with spending this month, from ACTUALS,
  transfers and excluded categories out; slices < 1% group into "Other" in
  the donut only. The category donut's legend is a scrollable fixed-height
  list showing **all** categories individually — name · amount · % of total
  spent, sorted descending. All three donuts follow the month pager.
  **Tooltips** (hover and tap) show the hovered slice's own label + amount +
  % — never just the chart's title.
- **Table (desktop default):** full width of the standard container
  (Category column flexes; numeric columns right-aligned). Sections in plan
  order — Retirement → Goals → Fixed Costs → Flexible Costs → Non-Monthly —
  each a **collapsible header row** showing section totals even when
  collapsed; within a section, the parent/group total row comes first and
  sub-items follow indented; default sort within a section is planned amount
  descending. Columns: Category · Planned · Spent · Remaining (+ Carried in /
  Effective for rollover = Yes categories; % of plan). **Planned cells are
  inline-editable** = a one-month override (Ovr cell + Notes note +
  BUDGET_HISTORY row, §6.3).
- **Mobile:** each category is a two-line stacked row (line 1: name +
  remaining; line 2: planned · spent · thin progress bar); sections stay
  collapsible; Category · Planned · Spent · Remaining always fit without
  horizontal scroll.
- **Income section** (below the expense sections): per income source,
  Planned vs Received vs difference, with a section total. Read-only here
  (editing lives on the Income tab).
- **Transfer button** → the BUDGET_MOVES modal (§6.4): from category, to
  category, amount, month, reason; the source floor is enforced with a clear
  blocking message.
- **Month/Year toggle:** the Year view of §6.5.
- **"Open in Google Sheets ↗"** deep link to the Plan workbook at the
  selected year's MONTHLY_BUDGET tab.
- **Category click → that category's own detail page** (§8.17) — always,
  including categories with zero transactions in the selected month; never
  the Categories list.
- An **Unbudgeted section** (categories with actuals but no plan line) sits
  collapsed by default.

### 8.6 Goals

- **Goal accounts card (top of tab):** the global pool (§3.2.11) — a
  checklist of **asset accounts only** (never credit cards/liabilities),
  stored as `goal_id = *` rows. This is the single place goal accounts are
  configured.
- **Goals home / selector:** the tab lists all goals; each goal's page is
  where its accounts are selected (eligibility + allocations).
- **Goal cards — exactly two rows:** Row 1 = goal name (left) +
  "$X/mo planned" (right-aligned) + **Manage allocations** / **Contribute**
  as small inline buttons on the same row (actions never get their own row).
  Row 2 = current vs target + progress bar with the % beside the bar. No
  balance repeats, no allocation summaries, no "not set" notices, no
  per-card account buttons.
- **Goal detail page** (click a goal): contributions-per-month bar chart
  (from GOAL_ACTIVITY); the allocations table (§7.3) with inline editing,
  Allocate more, Move allocation, and percentage/100% controls (§7.3–§7.4);
  the eligibility editor (collapsed summary + Edit once set, §7.3);
  contributions list — including transfer contributions labeled with their
  source transfer (date, from → to accounts) with per-line Remove (§7.5–
  §7.6); this month's contributions total beside planned $/mo (§7.7); goal
  settings (name, target, monthly planned, target date, type); Contribute
  action (records a GOAL_ACTIVITY contribution); reset (clears allocations
  only, confirm copy says so) and deactivate (status change, never delete).
- **Manage allocation** candidate list = pool ∩ per-goal eligibility; if the
  pool is empty, all asset accounts with a visible hint. Non-pool and
  liability accounts never appear — not even at $0. The hard cap (§7.3) is
  enforced on every allocation write, including increments.

### 8.7 Transactions

- **Compact single-line table** in the standard full-width slim-card
  framing: exactly one line per transaction, no wrapping (long names
  truncate with ellipsis). Columns in order: **Date** (short form) ·
  **Merchant** · **Category** · **Account** (short name) · **Amount**
  (right-aligned, always visible at the table's right edge). No horizontal
  scrolling at any width — on very narrow screens the Account column drops
  first; Date · Merchant · Category · Amount never drop. Transfers are
  muted; needs-review / split-candidate rows are shown distinctly.
- **Filters:** month, category, account, text search (plus, in the fuller
  filter set: merchant, tag, review-only, splits-only, show-hidden). Counts
  and totals update with the filters.
- **Category cell = inline dropdown:** click the category cell, pick any
  active category, and the transaction recategorizes immediately (under the
  §9.4 write contract; a failed write reverts/flags per §9.6). A **↗ button**
  (32×32) beside it navigates to that category's detail page. Dropdown/arrow
  clicks never trigger the row editor. The same control is reused in the
  merchant, category, and account transaction lists.
- **Merchant name click** → the merchant page (§8.8). **Account cell click**
  → the account transactions page (§8.10). Both affordances show a pointer
  cursor and enlarged click targets.
- **Row click opens the editor modal:** edit note; recategorize (any active
  category; stamps `category_source = manual`) with an optional **"apply to
  all from this merchant"** (appends a RULES `merchant_contains` row with
  source `ui_rule`); **split** into ≥ 2 parts that must sum exactly to the
  parent (writes SPLITS rows + child transactions; percent splits via
  templates, §3.2.3); **unsplit**; tags multi-select; mark reviewed toggle;
  hide toggle (`exclude_from_reports`); **"Count toward a goal"** on
  transfer rows (§7.5–§7.6); a feedback composer (§8.17); prev/next
  navigation between transactions.
- **Manual add:** create a transaction by hand (`source = manual`,
  `category_source = manual`).
- **Split templates:** from the split UI, save the current split as a
  template keyed to the merchant (percent parts summing to exactly 100);
  one-tap apply on later transactions from that merchant; manage/deactivate
  from the editor's template list.
- **Bulk edit and CSV download of the filtered view** are specced (Phase B)
  and were not part of the verified build at documentation time (§13.3).

### 8.8 Merchants tab and merchant page

- **Merchants tab** (after Transactions): a **year switcher**; merchants
  sorted by total spent that year, descending. Each row: merchant name ·
  total spent in the year · transaction count · top category (when
  available). Derived entirely from MONTHLY_MERCHANT — no raw-row scans.
  Click → the merchant page.
- **Merchant page** (a full page, not a modal): header with all-time and
  this-month totals; a **monthly totals bar chart** across all months (from
  MONTHLY_MERCHANT); the merchant's full transaction list with
  recategorization (row editor + inline category dropdown, §8.7). Clicking
  a chart bar filters the list below to that month in place; clicking again
  clears the filter; the active month is shown as a clearable chip.

### 8.9 Accounts

- First-class tab (not hidden behind Net Worth). Per account: name,
  institution, last4, type, owner, live balance + updated-at, connection
  status chip (`connected` / `pending_link` / `statement` / `manual`), APY,
  and credit limit/utilization for cards. Accounts are grouped (Cash,
  Credit Cards, Savings & CDs, Investments, Loans, Other) with collapsible
  group totals.
- **Header:** priced-accounts net worth with an explicit **coverage label**
  — "based on N of M accounts with live balances" — so a partial total is
  never presented as complete.
- **Account detail (tap a row):** balance-history chart (BALANCE_SNAPSHOTS);
  the account's transactions (the §8.7 list component, pre-filtered); APY /
  limit / ingestion-mode facts; a notes field (writes to ACCOUNTS);
  visibility toggles (hide from budget / hide from net worth) that write
  through and take effect in every total. Accounts themselves are not
  editable beyond notes/toggles (no account-cell editing in transaction
  lists).

### 8.10 Net Worth

- **Headline:** total in USD plus the equivalent in the FX pair's quote
  currency at the current rate; assets − liabilities subtotals; a trend
  chart from NET_WORTH_SNAPSHOTS (historical seed points are labeled
  honestly as such).
- **FX card:** current rate, its as-of date, pinned state. Editing the rate
  **pins on save**; an Unpin control releases it back to daily auto-refresh
  (§4.9).
- **Holdings table**, grouped by section, with per-section Eq USD subtotals:
  name, kind, currency, native balance, an override indicator, Eq USD,
  as_of, a source badge (Live / Manual / Override), and a **Stale** flag
  when as_of > 45 days.
- **Actions (all write-through; destructive ones confirm-gated):** create
  holding; edit balance (stamps as_of = today); set/clear override;
  link/unlink a Plaid account (unlink keeps the last effective balance as
  the manual value); delete (named confirmation).

### 8.11 Categories

- A **search bar** at the top filters categories live by name; while a query
  is active, matching groups show expanded with only their matches.
  **Groups are collapsible sections** (chevron/header click); search
  overrides collapse state.
- **One compact row per category:** name, group, type, the two config badges
  (Monthly/Non-Monthly, Rollover on/off), active state, and an
  edit/settings icon opening the editor modal. **No budget-amount fields
  here** — amounts live in Expense Budget / category detail (§6.3).
- **Create** is a wide "Create a category" button → modal; nothing is open
  by default. The editor covers create / edit / activate-deactivate and
  **rename with cascade** (§3.2.5), including the warning that plan-line
  labels are not rewritten.
- Clicking a category opens its **category detail page** (§8.17), not an
  editor.

### 8.12 Recurring

- **Pending list shows only series with status exactly `to_review`.** Each
  row: merchant, account, cadence, typical amount, last/next expected
  dates, category — with a **category reassignment control**: changing it
  updates the series, writes a merchant rule so future transactions follow,
  and recategorizes that merchant's existing transactions (a default-on
  option in the control). **Confirm** writes status `active`; **Ignore**
  writes `ignored` (exact lowercase strings, §3.2.16) and the row drops from
  the UI immediately on write success.
- A month switcher and summary (expected income, expected expenses, card
  payments) and an upcoming list sorted by next date ("in N days") frame
  the tab; confirmed/ignored series may be listed read-only in a decided
  view, never in the pending list.
- Series are per (merchant, account) — the same merchant on three accounts
  shows as three rows, by design.

### 8.13 Review

- The full list of open REVIEW_QUEUE items — the same one-line component as
  the Overview Review Inbox (§8.3), unabridged: short date · merchant ·
  amount · suggestion chip · **Accept** inline; reasoning, confidence, and
  secondary actions (Assign category / Mark as transfer / Keep as-is / Full
  editor / Feedback) behind a per-item expand, collapsed by default.
- Transfer items additionally offer **"Count toward a goal"** (§7.8).
  Recipe-applied auto-attributions (§7.7) appear here as done, with Undo.
- Resolving an item writes the resolution back (status, resolved_at,
  resolution) and updates the underlying transaction through the normal
  paths; the transaction's `reviewed` flag follows.
- A "mark all as reviewed" bulk action exists per filter view.

### 8.14 Rules

Two stacked sections with a visible precedence contract:

- **Precedence note** at the top: "Your rules always win. Auto-learned rules
  apply only when no rule of yours matches." (This is the engine's actual
  decision order, §4.3.)
- **Your rules** — RULES rows a person created explicitly, including standing
  rulings. One-line rows: priority · name · match → target category ·
  source badge · Active toggle · edit/delete icons. **Create** (typed or
  voice) only behind a "Create a rule" button → modal, with category-name
  matching and a **mandatory confirmation** before save; unparseable
  dictation can be filed to FEEDBACK as a `rule_request`. Edit inline via
  the editor modal; delete is confirm-gated. Nothing renders expanded by
  default.
- **Auto-learned rules** — the MERCHANTS mappings (§3.2.7), each row showing:
  merchant → category, an **origin tag** (`learned` / `imported`), and its
  **evidence** (transaction count + modal share, e.g. "24 txns · 92%"). A
  search box filters the list. Per-row actions, all write-through:
  **Make it a rule** (promotes the mapping into RULES with source `user` and
  removes the MERCHANTS row — one source of truth), **Change category**
  (rewrites the MERCHANTS default in place), **Forget** (deletes the
  MERCHANTS row; the merchant returns to unmapped).
- **Deployment indicator:** a read-only footer line showing which Ledger /
  Plan workbook IDs this instance is bound to (§11.2), so a copied
  deployment can be verified at a glance.

### 8.15 Charts

All charts share the drill-down contract of §8.17. Spending is drawn **red**
and income **green** wherever the two are compared.

- **Income vs spending by month** — monthly income vs spending (also on
  Overview, §8.3).
- **Expenses per month by category** — a category dropdown (alphabetical,
  §8.16) selects the category; bars show that category's expenses per month;
  the window **pans left/right** across months and shows **12 months by
  default**; clicking a bar opens that category's page filtered to that
  month.
- **Top Categories** — expandable beyond the default top set (show more),
  with a per-category show/hide toggle on every listed category.
- **Spending by merchant — \<year\>** — bars/rows open the merchant page.
- **Expenses per month by merchant** — a merchant picker (alphabetical) plus
  pan controls, analogous to the by-category chart.
- Percentages wherever a chart compares parts of a whole; tooltips carry
  amount + %.
- Specced Phase-B additions not in the verified build: cash-flow stacked
  bars with Monthly/Quarterly/Yearly granularity + net line + savings-rate
  card; a Sankey for a selected month; saved views (§13.3).

### 8.16 Global interaction rules

- **Dropdown sorting:** month dropdowns are **chronological**; every other
  dropdown (categories, merchants, accounts, goals, and all entity pickers)
  is **alphabetical A–Z, case-insensitive**. Ranked lists that are not
  pickers (Merchants by spend, learned rules by evidence) stay ranked.
- **Search boxes** (Categories, Expense Budget, Rules' learned section,
  Transactions) all behave identically: live filter as you type, clearing
  restores the full list exactly.
- **Inline editors** save on confirm/blur per their control's existing
  pattern, show percentages/totals recomputed in place, and surface write
  failures per §9.6 — never as silent local state.
- **Modals over forms:** creation and multi-field editing happen in modals;
  no always-open forms anywhere.
- **Confirm gates:** deletions, goal resets/deactivations, holding deletes,
  source deletions (income), rule deletes, and reset-from-month all require
  an explicit confirmation, several showing before/after figures first
  (§6.3).
- **Write feedback:** edits land in the app's working copy instantly and
  are written to the sheets by a durable outbox that drains in batches
  (about two seconds after things go quiet, ten seconds at the latest,
  up to roughly fifty writes at a time); the sync pill (§8.2) reports
  their sheet status until the outbox is empty. The older pattern —
  controls reverting on a failed sheet-first write — survives only inside
  the Sync issue flow, where a discarded change is what reverts.
  (Corrected 2026-12-23: an earlier version of this section said edits
  write to the sheet in one call, instantly. They never did under the
  shipped design; see the appendix "Corrections (second review)".)

### 8.17 Detail pages and the navigation model

Detail pages exist for **category**, **merchant** (§8.8), **account**, and
**goal** (§8.6). The navigation model is uniform:

- **History-aware Back:** every detail page's Back returns to the page the
  user actually came from (e.g. Transactions → category page → Back lands
  on Transactions), not to a fixed parent list. "All categories"-style
  links may exist additionally, but never as the only way back.
- **Category page:** a monthly bar chart of the category's spend; **the bars
  select the month** — the transaction list, heading, and pager follow.
  Beside the pager, a **month+year dropdown** lists every month with data
  for the category (newest first) and jumps straight to it. Bars, pager,
  and dropdown drive **one shared month state**. When the selected month
  has no transactions, the page shows an explicit empty state: "No
  transactions in \<Month Year\> for this category." The page also shows
  carry-forward figures for rollover categories and a settings area (base
  amount, one-month override, reset-from-month, transfer — §6.3–§6.4) and
  the category's BUDGET_HISTORY entries.
- **Drill-down summary:** Charts bars → the corresponding detail page at
  that month; Expense Budget rows → category pages (always); Income chart
  interactions → the Income month view; merchant-page bars → in-place list
  filter; Overview Needs Attention rows → category pages; Merchants rows →
  merchant pages; Accounts rows → account pages.
- **Affordances:** anything clickable shows a pointer cursor and a
  generously sized target (the category ↗ button is 32×32); small or
  ambiguous click targets were treated as defects in user review and fixed
  as such.

### 8.18 Feedback composers

Dictate-or-type feedback exists in three places: the header, the
transaction editor, and each review item. A submission writes a FEEDBACK row
(§3.2.23) with its context attached (what the user was looking at) and its
channel (voice/text). Where the browser speech API is absent, the composer
falls back to text. Submissions are worked by the sync jobs under the
`act_on_clear` policy (§10.2) — the composer is a genuine work queue, not a
suggestion box.

---

## 9. Fast layer & synchronization

Google Sheets is the system of record, but its API latency (typically
~0.3–1 s per call, and ~15 s per call during throttled episodes) is far too
slow to sit in the UI's critical path. The fast layer is the set of
mechanisms that keep Sheets as the record while making the app feel like a
real product. It is part of the platform, not an instance hack: every
deployment gets the same layer over its own workbooks.

### 9.1 The snapshot model

- The space's server maintains a **snapshot**: a complete, structured copy
  of both workbooks' relevant tabs in the space's own store. The UI renders
  **only** from the snapshot/local store — no tab ever blocks on a Sheets
  read to render.
- The snapshot is a **disposable cache**: it can be regenerated from the
  sheets at any time by a refresh, and no product data exists only in it
  (the single exception is the write outbox, §9.4, which holds in-flight
  changes until they land in the sheet).
- Snapshot consumers never know which refresh tier produced the current
  snapshot; it is always complete (§9.3).

### 9.2 Read batching

- Refreshes fetch each workbook's tabs with **one `values.batchGet` call per
  workbook** (Ledger, Plan) instead of one `values.get` per tab: a full
  refresh costs ~3 Sheets calls, a light refresh ~4, down from ~25. This
  was the structural fix for a quota incident in which the platform's daily
  Sheets-connector request cap was exhausted by build-day volume, freezing
  refreshes until the next day's reset (§9.7).
- Rollups (§4.5) exist so history questions never need raw rows: merchant
  monthly views read MONTHLY_MERCHANT (~300 rows/year) instead of the raw
  ledger.

### 9.3 Full vs light refresh

| | Full refresh (`refreshbudget`) | Light refresh (`refreshbudgetlight`) |
|---|---|---|
| Triggered by | The daily refresh job; the manual Refresh button | The 4-hourly sync job; focus/visibility auto-refresh (§9.6) |
| Reads | Every tab of both workbooks, all history | All small/mutable tabs in full **plus** the trailing-60-day TRANSACTIONS window, merged into the stored snapshot |
| Merge semantics | Snapshot replaced wholesale | The window slice is replaced; older history is untouched |
| Deliberately not re-read | — | MERCHANTS and FEEDBACK (MERCHANTS is served from the snapshot's merchant-mappings data; FEEDBACK is read directly by the jobs that work it) |

- **Window merge safety:** TRANSACTIONS is newest-first, so the 60-day
  window sits at the sheet's head. The window read takes head+tail segments
  **with coverage verification** and falls back to a full read rather than
  ever merging a partial window.
- **Refresh execution rules (hardened):** reads run with up to 3 attempts
  and backoff; the server-side refresh budget is 300 s; **keep-last-good-
  snapshot on failure** — a failed refresh never overwrites displayed data.
- **The recorded-status rule:** every refresh records a status row
  (`asOf`, `attemptedAt`, `running`, `error` — the *real* underlying error,
  persisted, with a friendly one-line message shown to users). Callers
  routinely time out at ~180 s while a refresh legitimately completes
  server-side; **success is judged only by the status row** (fresh `asOf` +
  empty `error`), never by whether the invoking call returned.

### 9.4 Optimistic writes (the current write contract)

Supersedes the original sheet-first contract (in which the UI applied a
change only after its sheet write succeeded) by explicit product decision
(§14 of the design record; the trade-off was presented and chosen).

For **every** mutating action (recategorize / note / split / unsplit /
manual add, review resolutions, rule create/edit/deactivate and learned-rule
promote/change/forget, category config edits, plan + income edits including
overrides and Start-next-year, goal allocations / allocate-more / move /
contributions, net-worth holding edits, recurring confirm/ignore, feedback
submit):

1. The change is applied to the app's local store **immediately** and the UI
   updates in the same interaction. Derived numbers (spent/planned, goal
   funded amounts, rollups as displayed) update locally with the change,
   exactly as they would after the sheet round-trip.
2. A pending-write record describing the **exact same sheet mutation the
   action has always performed** (same tabs, same cells, same history/move
   log entries) is appended to the durable outbox. Only *when the UI waits*
   changed — not what is written.
3. The drainer (§9.5) executes the write to Sheets in the background.
4. On confirmed success the pending record is removed. On failure: §9.6.

### 9.5 The durable outbox and two-lane batched draining

- **Durability:** the outbox lives in the space's server store and survives
  app reloads. A change the user made is never held only in browser memory.
- **Two lanes:**
  - *Batchable lane* — plain cell-value sets: recategorizes, note edits,
    amount/plan/income cell edits, toggles, review-resolution cell writes,
    config cell edits.
  - *Immediate lane* — structural or depended-upon operations: appending
    rows that later edits reference, splits/unsplits (delete + insert), row
    deletions, tab creation (Start-next-year). These execute right away;
    before executing, they flush the batchable lane **if any pending
    batchable write touches the same entity/rows** (ordering safety);
    otherwise they proceed without waiting for unrelated batchable writes.
- **Batch window (batchable lane):** a flush fires when **any** of these
  occurs: (a) ~2 seconds of quiet since the last queued batchable write
  (debounce); (b) **10 seconds** elapsed since the first currently-queued
  batchable write (max wait); (c) the coalesced write count reaches **~50**
  cell/range writes; (d) the app is backgrounded/hidden
  (`visibilitychange`) — an immediate flush is attempted; (e) the user taps
  the sync pill.
- **Coalescing:** before flushing, queued writes to the same cell/range
  collapse to the last value (a cell edited three times in one window sends
  only its final value). Per-entity FIFO order is otherwise preserved.
- **One API call per flush:** the coalesced batch is sent as a single
  `values.batchUpdate` per workbook via a privileged server contract.
  Verified behavior: an 11-edit burst (8 recategorizes + 3 same-cell edits,
  18 cell writes after coalescing) landed via one drain, with every final
  value correct on direct sheet read-back.
- Parameter rationale: beyond ~10 s of max wait, call savings flatten while
  the sheet-staleness/conflict window keeps growing; the cap counts
  *coalesced* writes (~50), not raw actions, because one action can touch
  many cells.
- **Known edge:** Start-next-year's new tabs appear in the year switcher
  only after the next refresh, because their sheet IDs do not exist until
  the queued duplication lands (§6.5).

### 9.6 Conflicts, failures, and the Sync issue flow

- **Row-level conflict guards:** each queued write carries the expectation
  of the sheet state it was made against. If the sheet changed underneath
  it (row edited by the other household member's instance, by a direct
  sheet edit, or by the engine; or the row is gone), the write is **not**
  blindly applied over the newer state.
- **Retries:** a failed write retries automatically with backoff.
- **Per-write failure isolation:** if one write inside a batch fails its
  guard or errors, **that write alone** lands in the failed state with a
  plain-language explanation; the rest of the batch still lands. (Verified:
  a deliberately conflicted write inside a multi-write batch went to Sync
  issue while its batch-mates succeeded and the sheet's newer value was not
  overwritten.)
- **Sync issue UI:** the pill (§8.2) flips to "Sync issue"; the list shows
  each failed change in plain language with **Retry** and **Discard**. A
  permanently failed write whose local change is later overwritten by a
  refresh stays listed until retried or dismissed.
- **The honesty rule (P9):** the app never presents an unsynced change as
  saved.

### 9.7 UI state rule and auto-refresh

- **Overlay rule:** UI state = last sheet snapshot **plus** the pending
  queue overlaid on top. Every refresh merge (light/full, background or
  manual) re-applies every unconfirmed queue entry over the refreshed
  snapshot, so the UI can never flicker backwards while a batch is waiting
  or in flight.
- **Auto-refresh:** when the app regains focus/visibility, and at most once
  every **2 minutes** while it stays open, a background light refresh runs
  and merges in place — preserving scroll position and any open editor
  (editors hold their form state independently of the refresh path).
- **Quota discipline (standing rules):** count connector calls before
  scheduling anything; batch reads per workbook; tier refreshes (light by
  default, full rarely); skip no-change writes (the engine's rollup/snapshot
  gate, §4.1 step 10); judge refreshes by the recorded status row; on a
  rate-limit stop, do not retry through another endpoint in the same run;
  surface a stale snapshot once, with its timestamp and what restores it.

---

## 10. Scheduling

All jobs run on the assistant platform's scheduler and report into the
household's budget chat(s). Times are America/Los_Angeles.

### 10.1 Job inventory

| Job | Cadence | What it runs |
|---|---|---|
| `budget-app-daily-sync` | Daily ~06:10 | Full engine sync (14-day window) + Statements Inbox staging + FEEDBACK pass + rollups/FX/net-worth snapshot (inside the sync) |
| `budget-app-hourly-sync` | Every 4 hours (title retained from its hourly era) | Light engine sync (3-day window, `--json`) + light space refresh + FEEDBACK check |
| `budget-space-daily-refresh` | Daily ~06:35 | Full space refresh (`refreshbudget`) after the daily sync |
| Weekly budget review | Sundays ~10:11 | Report-only review (§10.3) |
| Evidence scan (companion job) | Daily, morning | Scans mail/order evidence for exact-match categorization/split evidence used by the weekly review's automation rules (§10.3) |
| December-close decision (one-off) | Early January, once | Prepares the ledger-vs-legacy-app December comparison + the D13 cancellation recommendation |
| Start-next-year check-in (one-off) | Late December, once | Checks whether next year's plan/income tabs exist; if not, prompts with suggested adjustments rather than copying the old year blindly. Creates nothing without approval |

### 10.2 The daily sync job (detail)

1. Runs `engine.py sync --days 14` and captures the JSON summary (§4.1).
2. Checks the Statements Inbox folder for files not yet in
   STATEMENT_IMPORTS; for each, runs `statements.py process <file>`
   (staging + gate; **never** `--commit` — §5.4).
3. Works the FEEDBACK tab (§3.2.23) under `feedback_policy = act_on_clear`:
   clear, unambiguous items (recategorize a named transaction, create a rule
   as described, resolve a named review item) are carried out through the
   same sheet writes the space uses, verified by read-back, and marked
   processed/resolved with a resolution note. Ambiguous items — and anything
   asking for a budget move, a plan/baseline change, or a deletion — are
   left open, noted with the decision needed, and surfaced in the report as
   a question. Resolved items are never reprocessed; `raw_text` is never
   edited.
4. Reports a compact summary to the chat every run: transactions added,
   transfer pairs, new review items (merchants/issues briefly), statement
   imports and their gate status, feedback acted on or awaiting a decision,
   and any failure stated plainly. If nothing was added and nothing is
   pending, the report is one line saying so.
5. Logs the run as an activity entry on the project's tracked goal.

### 10.3 The 4-hourly light sync job (detail)

Token-minimal by design: the script does the work; the job reads only its
summary.

1. Runs `engine.py sync --days 3 --json`.
2. Invokes the space's `refreshbudgetlight` action; success is judged by
   the refresh **status row** (§9.3) — snapshot `asOf` advanced past the
   run's start with an empty error. A caller timeout is not a failure.
3. Checks FEEDBACK for `new` rows and works them per §10.2 step 3.
4. **Exception-only reporting.** The job reports to the chat **only** if at
   least one holds: the sync errored; new review-queue items were created; a
   single newly added transaction is ≥ `large_transaction_alert_usd`
   (SETTINGS, default $1,000); or feedback was acted on or is waiting on a
   decision. Otherwise it ends silently. It never duplicates the daily
   job's morning summary (a run landing in the 06:00–06:59 hour stays silent
   absent an error).

### 10.4 The weekly review (detail)

Report-only with respect to the plan and the legacy app: it never edits
either; it proposes changes and waits for approval. Contents: plan vs
actuals for the week; rollover balances; goal pace; subscription changes
(price increases, duplicates, stopped series — §4.6); duplicate-charge
checks; a review-queue digest; the transfer-pairing check (unpaired legs,
the §4.4 gate); the statement-gap check (§5.6); sync health; and budget-move
proposals (§6.4), each of which lands only on human approval. A standing,
narrowly-scoped automation exception exists for the *legacy* system during
the parallel run: transaction notes/categorizations/splits in the legacy app
may be applied automatically when email, receipt, or order-history evidence
matches exactly and uniquely — evidence-driven changes only, under the same
no-guessing principle (P3).

### 10.5 Monthly close

A checklist run monthly, whose hard gate is §4.4's transfer gate (zero
unpaired legs older than 7 days; Transfer-in = Transfer-out to the cent),
plus review-queue age and the parallel-run comparison criteria while the
legacy app is still live (§13.4).

---

## 11. Deployment & generic platform

### 11.1 The deployment bundle

The distributable package (the "export bundle") contains: a README setup
guide (§11.5), the full design specification, and the engine
(`engine.py`, `statements.py`, `sheets_io.py`). The bundle copy of the
engine is **sanitized** (§12.4): it contains no workbook IDs (not even as
defaults — it refuses to run unconfigured), no names, no figures.

### 11.2 Configuration, not code

- **Engine workbook IDs** resolve in order: environment variables
  `BUDGET_LEDGER_ID` / `BUDGET_PLAN_ID` → an engine-side `config.json`
  (`{"ledger_id": …, "plan_id": …}`) → built-in defaults. In the *reference*
  deployment the defaults are that deployment's workbooks so its existing
  jobs keep working untouched; in the *bundle* copy there are no defaults
  and an unconfigured run fails with a clear setup error.
- **Space workbook IDs** live in the space's **deployment configuration**
  (a server-side config record read at runtime), defaulting to the reference
  deployment's IDs; the Rules tab footer shows the bound IDs read-only
  (§8.14).
- **Everything else is SETTINGS** (§3.2.22): FX pair, alert threshold, sync
  windows, feedback policy. Household-specific behavior lives in the
  optional `instance_rules.py` (§2.5), never in the core.

### 11.3 Seeding a new deployment

```
python3 engine.py seed --ledger <ledger-workbook-id> --plan <plan-workbook-id>
```

1. **Safety refusal:** seed refuses to run against the reference
   deployment's own workbook IDs.
2. For each expected Ledger tab (the full §3.1 list): verify the tab exists
   (headers come from the Drive template copy), and clear all data rows
   below the header.
3. For the Plan workbook: year tabs (`YYYY_MONTHLY_BUDGET` / `YYYY_INCOME`)
   keep their **label structure** but every amount/override/note cell (from
   column C on) is cleared, so no source-household figures survive the copy;
   all other Plan tabs are cleared below their headers.
4. Write the **starter category pack: 33 generic categories** (name, group,
   type; income rows typed `income`; the exclude-from-budget and
   uncategorized rows flagged `exclude_from_budget = Yes`; all
   `budget_type = Monthly`; **no amounts and no personal categories**).
5. Write default SETTINGS: `large_transaction_alert_usd = 1000`,
   `sync_window_days = 14`, `feedback_policy = act_on_clear`,
   `fx_pair = USD/INR`, `fx_pinned = No`.

Year plan/income tabs for the deployment's first year are created by the
app's Start-next-year action or by hand; seed only verifies the Plan
workbook is reachable.

### 11.4 Cold start: a statement-only user with no history

A fresh deployment has no imported history, no learned merchants, and
typically no bank link. The designed flow: (1) copy the two template
workbooks; (2) seed (§11.3); (3) create accounts in the app or sheet;
(4) upload statements (or optionally connect a bank); (5) resolve the first
Review items — each resolution feeds learning (§4.8), and within a statement
or two most recurring merchants categorize themselves. Importing another
app's history is an optional one-time accelerator that fills the same
MERCHANTS/RULES tabs; it is never a requirement. Bank sync is an optional
accelerator; **a manual account + statement imports is a complete
deployment.**

**The cold-start stress test** (`test_cold_start.py`, in-memory, touches no
live workbook) simulates exactly this user and caught **four real blockers,
all fixed**, now covered by 14 passing checks:

1. **Statement commits bypassed categorization entirely** (blank category,
   never reached Review). *Fix:* commits run the same decision chain as bank
   sync (§5.5).
2. **CSV statements could never commit** — the D8 gate required an exact
   tie, but CSVs have no printed closing balance. *Fix:* exact tie
   auto-commits; explicit approval commits without one (§5.4). The daily
   job still never passes `--commit`.
3. **Statement dates weren't normalized** — `MM/DD/YYYY` would have
   corrupted month rollups (which slice the date string). *Fix:* all dates
   land ISO (§5.3).
4. **Seed leaked personal data** — copied Plan year tabs kept the source
   household's amounts/income, and Ledger STAGING/SPLITS weren't cleared.
   *Fix:* seed strips every amount/override/note cell (keeping label
   structure) and clears those tabs (§11.3).

The test also proves: seed refuses the live workbooks; a CSV commits on
approval with ISO dates; learned merchant history categorizes a repeat
merchant; the keyword fallback categorizes an obvious coffee purchase; an
undecidable row queues for Review instead of landing blank; re-importing
the same file commits 0 rows.

### 11.5 Setup walkthrough (what a new user does)

1. Copy the template Ledger and Plan workbooks into their own Drive (into a
   folder shared with their partner, if applicable).
2. Run `seed` (§11.3) against the copies.
3. Point the engine at the copies (env vars or `config.json`).
4. Point the space at the copies (deployment configuration, §11.2).
5. Create accounts (name, institution, type, ingestion mode).
6. Bring in data: statements to the Inbox or via chat (the gate governs
   commits), or connect banks.
7. Resolve the first Review items; learning takes it from there.

---

## 12. Security & privacy model

### 12.1 Data ownership and where data lives

- **All product data lives in the user's own Google Sheets workbooks**, in
  the user's own Google Drive, under the user's own Google account. The
  platform operator stores no copy of the ledger. The app snapshot (§9.1) is
  a regenerable cache held in the app's runtime store for performance; the
  write outbox (§9.5) additionally holds *in-flight* user changes until they
  land in the sheet — the only data that exists outside the sheet at any
  moment, and only transiently.
- The engine runs in the user's own assistant environment, reading and
  writing the workbooks through the user's own authorized Google Sheets
  connector/CLI.
- Bank data transits Plaid (read-only) into the sheet. Statement files the
  user uploads are processed from the user's Drive/chat into the same sheet.

### 12.2 Sharing model

- Access control **is** Google Drive sharing. The workbooks live in a folder
  shared with the second household member; anyone with edit access to the
  sheet is a **trusted writer** (§12.5).
- The second member's app instance (§2.4) runs under *their* assistant
  account against the same workbooks. There is no app-level authentication,
  user table, or session system to attack or to leak: the trust boundary is
  the Google account + Drive ACL.
- Nothing in the app is ever published to a public link by default. Any
  export or share is a deliberate, audited act (§12.4).

### 12.3 What the app never stores

- **No bank credentials, ever.** Bank access is Plaid's OAuth-style linking
  flow; the app and engine handle only Plaid tokens managed by the Plaid
  connector. Statement ingestion needs no credentials at all.
- **No full account numbers.** ACCOUNTS stores last-4 only; statement
  parsing extracts the mask and discards the rest; the PDF's full text is
  not retained after parsing (parsed rows + the original file the user
  themselves filed are what persist).
- **No passwords, no payment instruments, no government IDs** anywhere in
  the workbooks, the engine, or the app. The system cannot move money (P8),
  so there is no payment surface at all.
- **No secrets in the bundle** (§12.4) and no credentials in code:
  `sheets_io.py` contains workbook *IDs* in the reference deployment only
  (IDs are locators, not credentials — access still requires the holder's
  authorized Google session), and the bundle copy removes even those.

### 12.4 Sanitization rules for anything exported

Anything that leaves the deployment (the export bundle, shared documents,
public repos) must be audited **before** copying, for: workbook/folder/file
IDs, personal names, employer/compensation details, account fragments
(last-4s), balances and figures, and household-specific payee names —
including inside code comments and design docs. The rule, learned from a
real catch (§14 of the design record: the first bundle copy carried live
workbook IDs as engine defaults, household names, an account last-4, a named
payee in a comment, and verification figures), is: **never re-copy the live
engine or design doc into the bundle verbatim; re-audit after every bundle
refresh.** The sanitized bundle engine refuses to run unconfigured rather
than defaulting to anyone's real workbooks. Example data in shared material
is synthetic and fully fake.

### 12.5 Trust boundaries and write-path guarantees

- **Sheet editors are trusted writers.** Anyone who can edit the workbooks
  can change any number the app shows; the app does not defend against a
  malicious editor with legitimate access. The mitigations are structural:
  append-only logs (moves, history, activity) make changes attributable and
  reversible; the sheet's own version history is the audit trail; sync never
  overwrites a human-set category without flagging it (the §4.4 guard).
- **The write path is the integrity boundary the app does control:**
  optimistic application is always paired with a durable, retried,
  conflict-guarded write-through (§9.4–§9.6); failures are loud (P9);
  structural operations keep their ordering guarantees (immediate lane);
  allocation writes enforce the hard cap server-side (§7.3), not just in
  the UI; statement imports cannot enter the ledger without an exact tie or
  explicit human approval (§5.4).
- **Automation is bounded:** the engine's unattended actions are limited to
  ingestion, categorization by the chain, rollups, snapshots, learning
  (append-only), and suggestions (inert text). Anything that changes a plan,
  moves budgeted money, deletes data, or commits a non-tying statement
  requires a human decision (§6.4, §10.2).
- **Third parties:** Plaid (bank data, read-only), Google (storage +
  Sheets API), frankfurter.app (public FX rates; no user data sent — the
  request contains only a currency pair), and, during the parallel run, the
  legacy app via its official API. No data is sold or shared with analytics
  or advertising parties; there are no trackers in the app.
- **Known residual risks** are listed honestly in §13 (partial-feed totals
  are labeled, balances are last-reported, the sheet is a single point of
  failure mitigated by Drive version history and periodic CSV snapshots of
  TRANSACTIONS archived by the weekly job).

---

## 13. Known limitations & open design items

### 13.1 Ingestion coverage limits

- **Plaid coverage is partial by institution.** Some institutions link
  incompletely (a notable reference-deployment case: one bank's link omitted
  a personal checking account, which silently removed a whole income stream
  until a reconciliation against the legacy app found it — the fix is a
  re-link selecting all accounts, plus backfilling the gap from the legacy
  app). Per-institution kill criterion: an institution blocks the deployment
  only if Plaid fails **and** a test statement parse fails.
- **Some accounts can never feed the API:** certain store cards and HSAs are
  statement/manual by design (D4). Their data is exactly as fresh as the
  last statement/manual entry.
- **Legacy-app blind spot:** a class of the legacy app's connections
  (Finicity-backed) returns **no transactions through its API at all** —
  those accounts are invisible to both sides of a reconciliation and can
  only be compared via a manual CSV export from the legacy app.
- **First real statement PDF test:** the CSV parser is built and
  self-tested, and the cold-start simulation passes; at documentation time
  a real bank PDF through the full gate on the reference deployment was
  still pending (the pipeline had been exercised on synthetic files).
- Balances are last-reported, not live; pending bank transactions can shift
  or vanish at the source, and the engine's dedupe (§4.2) does not specially
  reconcile a bank-side amount change under a changed ID — the weekly
  validation pass is the backstop.

### 13.2 Scale thresholds and the specced scale design

The bottleneck is never row count; it is per-call Sheets latency × number of
calls. Reference scale: ~800 transactions/year for the reference household
(~2,500 rows at 3 years); TRANSACTIONS is read as `A1:V20000`, comfortable
for a decade at that rate. A heavy household (5,000/year) hits ~15,000 rows
in 3 years. Specced, trigger-based responses (design §7 of the design
record):

- **TRANSACTIONS > 10,000 rows → windowed raw data:** full refresh loads raw
  transactions for the trailing 24 months only; older months are represented
  by ACTUALS + MONTHLY_MERCHANT aggregates. Charts, merchant bars, year
  views, and budgets are unaffected (they read rollups/plan tabs). The
  Transactions tab and merchant lists show the trailing 24 months; older
  rows load on demand via a per-month fetch action (the sheet remains the
  complete archive — nothing is deleted or moved). Category detail's
  current-month list is always inside the window.
- **TRANSACTIONS > 25,000 rows → yearly archival:** at year-end, copy the
  closed year's rows into a `Ledger Archive YYYY` workbook (read-only),
  record the year's `source_ref` set in an `ARCHIVE_INDEX` tab so dedupe
  still sees them, verify (row count + totals tie to ACTUALS), and only then
  remove the rows from the live tab.
- **Explicitly rejected:** splitting the live ledger into monthly
  workbooks/tabs (categorization, pairing, and dedupe need cross-month
  visibility, and every split multiplies refresh read count); caching in the
  UI beyond the snapshot.

### 13.3 Deferred / not-yet-built items

- **Phase B remainder:** Sankey diagram; saved views; CSV downloads; bulk
  edit; receipt attachments (Drive links); split-by-percent as a direct
  editor toggle (percent splits exist via templates).
- **Phase C remainder:** goal projections/timeline chart (required-monthly
  and pace forecasts exist as figures); the alert set as in-app alerts
  (alerts currently arrive via the daily report: category over plan, single
  transaction ≥ threshold, card payment due ≤ 5 days from statement data,
  connection stale > 3 days, review items older than 7 days); dashboard
  widget customization (reorder/hide, preferences in SETTINGS).
- **Phase D:** net-worth forecasting with scenario sliders; optional
  in-space ask (question box routed to the assistant with the snapshot as
  context).
- **Goal-detail cleanups deferred by the product owner:** further unifying
  the goal page's tables; stripping residual verbose text/internal labels;
  the contributions zero-state presentation.
- **Automatic transfers between accounts for goals:** undecided (§7.9).
- **The Non-Monthly flip:** the plan section's ~20 set-aside-style
  categories (§6.2) await the owner's per-category decision to flip their
  `budget_type`; until then they behave as Monthly.
- **The second member's twin space** (D6): pending stabilization of the
  primary instance.
- **Duplicate bank link cleanup:** where one institution is linked twice in
  Plaid, the engine dedupes by mask (last wins); removing the duplicate link
  is the user's optional action.

### 13.4 The parallel run and the legacy-cancellation gate

The reference deployment runs both systems for **two full monthly closes**
before the legacy subscription may be cancelled. All criteria must hold in
both months: per-account transaction counts match within explained
pending-timing differences; monthly totals per mapped category match within
$10 or 1% (larger diffs explained); categorization agreement ≥ 98% on
covered accounts; goal balances match to the dollar; net worth matches
within explained balance-lag differences; review-queue median age < 3 days;
and the §4.4 transfer gate holds. Before cancelling, the legacy app's
transactions and budgets are exported to CSV and archived in Drive — the
CSVs are the record. The decision is taken at a monthly close (D13), never
early.

A full reconciliation performed during the run is instructive about where
differences actually come from: the migration-import months matched to
within ~$25/month (month-boundary dating, split-vs-single representation);
the later gaps were **coverage** problems, not categorization problems — an
unlinked account's income, a 12-day seam between the import's end and the
bank feed's start, cash/ATM treatment policy (the legacy app counts ATM
withdrawals as spending, and also double-represents one cash payee via
manual entries *and* withdrawals; the ledger counts the withdrawals zero
times under its exclusion policy — a policy decision, not a bug), two
classification judgment calls (a savings drawdown the legacy app calls
income vs the ledger's Transfer; securities-sale proceeds as income vs
transfer), and no-feed accounts (HSA, a store card, CD interest, small
dividends). Fixes are mechanical imports for the coverage gaps and explicit
human rulings for the policy items; none are applied without approval.

---

## 14. Glossary

- **ACTUALS** — the engine-regenerated month × category rollup tab; the only
  source of "spent/received" figures in the app.
- **Auto-learned rule** — a MERCHANTS mapping derived by the engine from the
  deployment's own confirmed transactions (§4.8), shown in the Rules tab's
  lower section; promotable to a user rule.
- **Base amount** — a category's standing planned amount (monthly, or annual
  for Non-Monthly), from which overrides deviate and resets restore (§6.3).
- **Batchable / immediate lane** — the two classes of queued sheet writes in
  the outbox (§9.5).
- **BUFFER** — the pseudo-line representing unassigned planned money in
  budget moves (§6.4).
- **Cold start** — a fresh deployment with no imported history and no bank
  link, running on statements + learning (§11.4).
- **Contribution** — a recorded funding event for a goal (GOAL_ACTIVITY);
  on a transfer, an earmark of the transferred amount inside the destination
  account (§7.5).
- **Earmark** — an amount of a specific account's balance reserved for a
  goal (GOAL_ALLOCATIONS). The money does not move; the reservation is the
  record.
- **Full / light refresh** — the two snapshot refresh tiers (§9.3).
- **Learned merchant history** — MERCHANTS rows with treatment `learned`.
- **MIXED sentinel** — the literal MERCHANTS default `MIXED — review/split`,
  meaning "genuinely mixed merchant; never auto-file" (§4.3). Not a
  category.
- **Outbox** — the durable server-side queue of pending sheet writes created
  by optimistic UI actions (§9.5).
- **Overlay rule** — UI state = snapshot + pending-queue overlay (§9.7).
- **Rollup** — a fully regenerated aggregate tab (ACTUALS,
  MONTHLY_MERCHANT) derived from TRANSACTIONS (§4.5).
- **Seam** — a coverage gap between two ingestion sources (e.g. between an
  import's end date and a bank feed's start date) in which transactions
  exist in neither.
- **Snapshot** — the space's disposable, complete local copy of the
  workbooks (§9.1); also, in the net-worth context, a dated balance record
  (BALANCE_SNAPSHOTS / NET_WORTH_SNAPSHOTS).
- **Split candidate** — a transaction from a genuinely mixed merchant,
  provisionally categorized by the bank map and flagged for a possible
  evidence-based split; deliberately not queued in REVIEW_QUEUE (§4.3).
- **Standing ruling** — a RULES row with source `standing_ruling` and a
  top-range priority: a household law that outranks all other
  categorization levels (§4.3).
- **Standing recipe** — a saved default split for auto-attributing transfers
  to goals (§7.7).
- **Sync issue** — the state/list of writes that failed permanently or hit a
  conflict, awaiting user Retry/Discard (§9.6).
- **Transfer pair** — the two legs of an internal transfer, linked by
  `transfer_pair_id` and excluded from all totals (§4.4).
- **Write-through** — the guarantee that every UI change is ultimately
  written to the sheet; under the current contract the write is queued and
  drained in the background (§9.4), under the original contract it preceded
  the UI update.

---

## Appendix A. Source precedence and resolved discrepancies

This document was synthesized from the product's design record, its
consolidated specification, its amendments, the deployment bundle, and the
engine source code. Where sources disagreed, **the code and the live schema
win**, then the dated design record, then the older consolidated spec. The
material resolutions:

1. **Workbook topology.** The consolidated spec (§2.3 there) describes a
   one-workbook consolidation with plan tabs inside the ledger workbook and
   a dual-write of ACTUALS to a legacy workbook. A later dated amendment
   reversed this: two workbooks (Ledger + Plan) in a shared Budget folder,
   the legacy workbook unreferenced. The code confirms the two-workbook
   state (ACTUALS is written to the Ledger only; plan reads hit the Plan
   workbook). This document describes the two-workbook state.
2. **Write contract.** Older sources state an absolute sheet-first contract
   ("a failed write changes nothing locally"). The fast-layer decision
   (§9.4) superseded it with optimistic writes + a durable outbox, at the
   product owner's explicit direction. This document describes the current
   contract and preserves the old one only as history.
3. **Tab schemas.** The consolidated spec's schema tables for ACCOUNTS,
   RULES, MERCHANTS, SPLITS, and TRANSACTIONS include aspirational columns
   that were never built (e.g. per-account Plaid IDs and statement-day
   fields in ACCOUNTS; `match_merchant`-style rule columns; a
   `match_patterns` column in MERCHANTS; `evidence_ref` in SPLITS;
   currency/pending/deleted columns in TRANSACTIONS). §3 documents the
   **as-built headers**, verified against the live workbooks. Notable
   as-built additions the older spec lacks: TRANSACTIONS' split-child
   columns (K–L), GOAL_ALLOCATIONS.mode, TRANSFER_GOAL_RECIPES, and
   GOAL_ACTIVITY's lack of a transaction foreign key (the transfer link is
   carried in the activity note).
4. **SYNC_STATE / SYNC_LOG tabs** (specced) do not exist in the live Ledger;
   the engine keeps its run record in a local `state.json`, and sync health
   is surfaced through the job reports (§10). Documented as-built.
5. **Statement parsers.** The spec describes per-institution parsers and an
   OFX/QFX/OCR format ladder. As built, `statements.py` has one generic CSV
   parser (header detection) and one generic PDF text parser; no
   per-institution code, no OFX/QFX, no OCR (§5.1, §5.3).
6. **D8 gate.** The original D8 required an exact tie **and** all rows
   high-confidence for auto-commit. The as-built gate auto-commits on an
   exact tie alone, and statement-row confidence is a parse artifact (high
   iff an amount parsed), not an independent check (§5.4).
7. **Goal allocation cap.** The spec describes over-allocation as allowed
   but flagged. A later amendment made the per-account cap a **hard block**
   enforced in the allocation action (§7.3). Documented as current.
8. **Recurring cadence of detection.** The spec places detection inside the
   weekly review; the engine exposes it as its own mode invoked by the
   job/agent layer. The algorithm and write-back rules (§4.6) are as coded.
9. **`budget_type` casing.** Seed writes `Monthly`; the one-time backfill
   utility wrote lowercase `monthly`. Values are interpreted equivalently;
   documented in §3.2.5.
10. **Engine plan-year reference.** The engine's one-time
    category-config backfill reads a fixed year's plan tab by name; the
    app itself discovers year tabs by pattern (§3.3). The backfill is a
    migration utility, not steady-state code.
11. **Sync cadence naming.** The light-sync job and its SETTINGS key retain
    "hourly" names from their original cadence; the job has run every 4
    hours since shortly after launch (D5 note, §10.1).
12. **December verification figures** in older sources are deployment data
    from specific dates and are deliberately not reproduced in this
    document (§12.4); the *method* — planned/spent/net-worth figures must
    reproduce from Plan + Ledger after any build — is the durable content.

## Appendix — Corrections (second review, 2026-12-23)

Four claims in earlier versions of this document were wrong about the
shipped app. Each is corrected in place above; this appendix records what
was claimed, what was true, and what changed.

1. **"Edits apply instantly" (§8.16).** Claimed: a save writes to the
   sheet in one call, instantly. True: saves land in the app's working
   copy instantly and reach the sheet through a durable, batched outbox
   (the latency design shipped 2026-12-23). The section now says so.
2. **Recurring detection "runs in sync" (§4.1).** Claimed by the pipeline
   description's silence: detection was part of the steady state. True:
   `detect_recurring()` existed but no sync path called it, so the
   Bills list only ever held hand-added or migrated series, and the
   RECURRING due_day / paid_txn_id / payday_override columns (L–N) were
   written by nobody. Now: sync runs detection when a run changes rows,
   preserved series keep their L–N values, and new series land as
   `to_review` for the confirm/ignore surface on the Bills screen.
3. **Import balance check (§5).** §5 describes the *engine* statement
   pipeline, which does reconcile against the printed closing balance
   (D8). The *app's* own statement import ran no balance check at all:
   it recorded a closing balance if one was passed and never compared
   it. Now: the import screen asks for the statement's opening and
   closing balances, shows the computed difference before saving, and
   the commit records `tie_status` ("tie" or "off by X.XX") on the
   STATEMENT_IMPORTS row.
4. **Rename/merge cascade (§3.2.5).** Claimed: renames rewrite rules and
   learned shops. True before the fix: RECURRING.category was left
   behind by renames, and merges moved purchases but left rules, learned
   shops, recurring series and goal plan links pointing at the dead
   category. Now: renames also rewrite RECURRING.category, and merges
   run the full cascade including plan lines and goal plan_category_id.

*End of document.*
