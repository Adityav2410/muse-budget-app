# Budget App — Sanitized Source Export Manifest

Export built 2026-12-23 from the live sources (engine folder, the `budget`
space source tree, and the live scheduler definitions). All copies were
sanitized in a staging tree; the originals were never modified.

## Files included (60)

### engine/ (5)
- engine/engine.py
- engine/instance_rules.py
- engine/sheets_io.py
- engine/statements.py
- engine/test_cold_start.py

### jobs/ (4)
- jobs/budget-app-daily-sync.md — daily 06:10 PT agent job (engine sync + Statements Inbox + FEEDBACK pass)
- jobs/budget-app-hourly-sync.md — interval@4h light sync job (title retains the historical "hourly" id)
- jobs/budget-space-daily-refresh.md — daily 06:35 PT space_action job invoking the space's refreshBudget action
- jobs/budget-december-close-monarch-decision.md — one-off 2027-01-05 decision-prep job

Job files are the scheduler's own definition files (frontmatter: id, title,
owner, schedule, delivery; body: the full prompt), cross-checked against the
live `cron.view` output for each job.

### space/ (51)
- space/AGENTS.md
- space/DATA-PLAN.md
- space/bun.lock
- space/bunfig.toml
- space/package.json
- space/space.json
- space/tsconfig.base.json
- space/client/build.mjs
- space/client/index.html
- space/client/tsconfig.json
- space/client/src/App.tsx
- space/client/src/Widget.tsx
- space/client/src/api.ts
- space/client/src/globals.d.ts
- space/client/src/main.tsx
- space/client/src/spaceTarget.ts
- space/client/src/theme.css
- space/client/src/widget-kit/WidgetFrame.tsx
- space/client/src/widget-kit/host.ts
- space/client/src/widget-kit/index.ts
- space/client/src/widget-kit/layouts.tsx
- space/client/src/widget-kit/primitives.tsx
- space/client/src/widget-kit/widget.css
- space/server/tsconfig.json
- space/server/src/actions.ts
- space/server/src/privileged.ts
- space/server/src/schema.ts
- space/drizzle/0001_initial.sql … space/drizzle/0018_add_pending_writes_sync_queue.sql (18 migration files, the full DB schema history)
- space/drizzle/meta/_journal.json

## Sanitization replacements (counts across the export)

| Category | Count | Placeholder style |
|---|---|---|
| Google workbook IDs | 19 | YOUR_LEDGER_WORKBOOK_ID, YOUR_PLAN_WORKBOOK_ID, LEGACY_FINANCIAL_WORKBOOK_ID |
| Google Drive folder IDs | 1 | YOUR_STATEMENTS_INBOX_FOLDER_ID |
| Chat UUIDs | 7 | CHAT_ID |
| Device UUIDs | 2 | DEVICE_ID |
| Tracked-goal IDs | 2 | GOAL_ID |
| Plaid transaction IDs | 5 | EXAMPLE_PLAID_TXN_ID |
| Personal names (user, spouse, child, family members, household-specific merchant/landlord name, shared-folder name, a family goal name) | 44 | role words ("the user", "the spouse", "the child", "a family member"), "Example Apartments", "Shared Household", "Family Savings" |
| Account last-4 fragments (in account-id slugs and in `...XXXX` / `(...XXXX)` notations) | 12 | LAST4 |
| Sheet tab gid numbers in DATA-PLAN.md | 34 | GID |
| Financial figures in DATA-PLAN.md (balances, monthly totals, net-worth values, goal balances/targets, FX rates quoted from the live deployment) | 142 | $AMOUNT, ₹AMOUNT, AMOUNT, AMOUNT/TARGET, FX_RATE |
| Geographic token in a bank-description keyword set (engine.py) | 1 | "example county debit" |
| Email addresses | 0 | none present in the sources (two regex false positives — a Google Fonts URL parameter and the `bun@1.3.10` package-manager string — were restored verbatim) |
| API keys / tokens / secrets | 0 | none present in the sources; see audit notes |

Placeholders keep syntax valid: string literals stay string literals and
identifiers stay valid identifiers. All Python files pass
`python3 -m py_compile` and all JSON files parse after sanitization.

## Audit performed (on the staged copies)

Greps run over the whole staging tree; every hit was fixed or is justified
below:
- Household first/last names, spouse/child/family names, the landlord
  merchant name, shared-folder name fragments: **clean**.
- Email-domain and email-pattern scan: **clean** (no real addresses
  existed in the sources).
- Known workbook/folder IDs, chat/goal/device UUIDs: **clean**.
- Account last-4 fragments (17 distinct real values checked, including all
  fragments appearing in account slugs): **clean**.
- ID-shaped strings (`[A-Za-z0-9_-]{25,}`): every remaining hit reviewed —
  all are code identifiers, CSS custom-property names, file names, or the
  placeholders themselves.
- Dollar amounts with cents: three remaining hits, all justified —
  (1) $99.99 in the December-close job is the Monarch Core subscription's
  public list price, not personal data; (2) "$1,154.75" in
  widget-kit/primitives.tsx is a number-formatting example in a doc comment;
  (3) $1,000 in the hourly-sync job is the generic
  `large_transaction_alert_usd` SETTINGS default threshold.
- Secret-pattern scan (api_key / secret / bearer / token / password): one
  hit — the string `"secret_holding"` in engine/test_cold_start.py is a
  test-fixture holding name in the cold-start self-test, not a credential.
- DATA-PLAN.md retains build-history dates and operational row counts
  (engineering telemetry from the build log) but no financial figures,
  balances, or account identifiers.

## Excluded, and why

- engine/state.json — engine runtime state (sync watermarks); runtime data,
  never source.
- engine/config.json — not present in the source tree (the engine resolves
  config from env vars, then this optional file, then built-in defaults;
  the defaults in sheets_io.py were placeholder-replaced).
- engine/__pycache__/ — compiled bytecode.
- space/app.db, app.db-shm, app.db-wal — the space's live SQLite database
  (snapshot of the household's sheet data + pending-write outbox). Contents
  never exported; the schema is fully covered by space/server/src/schema.ts
  and space/drizzle/*.sql.
- space/node_modules/ — third-party dependencies (see bun.lock).
- space/client/dist/, space/client/dist-cvm/, space/server/dist/ — build
  output.
- space/.space-build/, .space-build-cloudflare/, .space-build-cvm/ —
  platform build/deploy bundles.
- space/.harness/ — builder harness state (build progress, audit records).
- space/audits/ — 47 runtime audit folders from builder verification runs;
  they contain screenshots and captures of live household data.
- space/server/.generated/ — generated privileged-contract code (build
  artifact; the hand-written contracts are in server/src/privileged.ts).
- space/client/.tsbuildinfo.client, space/server/.tsbuildinfo.server —
  TypeScript incremental build info.
- space/icon.webp, space/.xmds-icon — binary brand assets, not source.
- No .git directory exists in the space tree; nothing to exclude.
- Other budget-related scheduled jobs exist (a weekly review and a Monarch
  evidence scan) but were outside the requested export scope; only the four
  jobs listed above are included.

## Could not be exported (platform internals outside the source trees)

- The Muse platform runtime that hosts the space: the server-action
  dispatcher, the widget host bridge (the client-side shims in
  space/client/src/widget-kit/ are included; the host implementation is
  platform code), and the artifact build/publish pipeline.
- The privileged-contract implementations behind
  space/server/src/privileged.ts (the space declares contracts there; the
  platform fulfills them), including the Google Sheets CLI
  (`hatch_gws_cli`) the engine and refreshes shell out to.
- Connector internals: Plaid (the engine reads Plaid through the platform
  connector), the Google Sheets/Drive connectors, and the Monarch MCP
  client (a separate custom connector under
  ~/workspace/custom-connectors/custom.monarch/, not part of this app's
  source).
- The cron scheduler runtime itself (job definitions are exported under
  jobs/; the scheduler is platform code).
- The second household member's twin space: it renders the same sheets but
  is a separate artifact with its own source tree, not part of this export.
