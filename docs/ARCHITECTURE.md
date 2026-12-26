# Architecture

## 1. The parts

| Part | Where | Language | Job |
| --- | --- | --- | --- |
| Client | `app/client/src` | TypeScript, React | Screens and all calculations shown on them |
| Server actions | `app/server/src/actions.ts` | TypeScript | About 75 checked functions; the only way to read or change data |
| Sheet access | `app/server/src/privileged.ts` | TypeScript | The few calls to Google Sheets and the exchange-rate service |
| App database | `app/server/src/schema.ts`, `app/drizzle` | SQLite | A fast copy of the sheet, and the waiting list |
| Sync engine | `engine/` | Python | Bank feed, categorizing, PDF and CSV statements, on a schedule |
| Local kit | `tools/local` | TypeScript | Runs everything without Muse, for tests |

Muse hosts the app as a "space", runs the server actions, keeps the bank
connections and gives access to Google.

## 2. Where the truth is

The **Google Sheet is the record**. The database can be thrown away and rebuilt
from it. The database exists because reading Google takes about a second.

```mermaid
sequenceDiagram
  participant P as Person
  participant A as Action
  participant D as App database
  participant G as Google Sheet
  P->>A: change a note
  A->>D: update the row, add to the waiting list
  A-->>P: done (no call to Google)
  Note over A,G: a moment later
  A->>G: find the record by id, check the old value
  A->>G: write
  A->>D: remove from the waiting list
```

### 2.1 The sheet

Tabs a person may look at: Transactions, Accounts, Goals, Goal money, Rules,
Changes, Sync, Plan (year), Income (year), Net worth (year). Others are hidden:
CATEGORIES, ITEMS, RECURRING, RATES, SETTINGS and so on. Columns are read by their
header, so new ones are added at the end and old versions keep working.
`TAB_MAP` in `actions.ts` is the one place where tab names live.

`SETTINGS.schema_version` protects old apps: an app that meets a newer sheet
shows its last data and saves nothing.

### 2.2 The database

- **Snapshot tables**, one for each kind of record, used to draw the screens
- **`sheet_mirror`**: each tab's cells as last read or written
- **`pending_writes`**: the waiting list
- **`action_log`**: every change with what is needed to undo it
- `app_state`, `deployment_config`: this copy's own settings, such as its sheet

## 3. How a change is saved

1. **The action** checks who is asking and the input. It works out the cell
   changes from `sheet_mirror` plus everything still waiting. So two quick edits
   build on each other, and a record added a second ago can be edited.
2. It updates the snapshot, writes the log row and adds one entry to
   `pending_writes`, all before it answers.
3. **The drain** claims waiting entries, so two drains never send the same one.
   For each it finds the record's row **again, by id**, because rows may have
   moved. It compares the cells with the values the change was based on.
   - Same: write.
   - Already the new value: fine, a retry is harmless.
   - Different: somebody else changed it. Nothing is written; the entry is kept
     and the person decides.
4. New rows are added only when their id is not there yet.
5. Landed changes go into `sheet_mirror`, and the writer's row in Sync goes up by
   one.

A failure is retried after 15 seconds, then longer, up to 5 minutes. It holds back
only later changes to the same record. A refresh sends the waiting list first and
draws anything still waiting on top, so nothing disappears from the screen.

**Undo** is a new change that puts the old values back, through the same path.

A change made elsewhere through the app shows within about two seconds: the open
page asks for a short mark (`changeMark`, from the app's own database, never the
sheet) and reads its data again when the mark moved. It asks less often after two
quiet minutes and not at all while hidden.

## 4. Two people

Each app copy and the bank engine write only their own rows in Sync. A copy looks
for higher numbers from others and re-reads only the tabs that moved.

## 5. Calculations

They live in small modules without screens or network, each with tests, and are
used by the client and the server: `adapter`, `annual`, `forecast`, `groups`,
`items`, `money`, `currency`, `paychecks`, `planner`, `rhythm`, `rules`. A figure is
never worked out in a screen file. Money is whole cents between client and server.

Country rules are data files in `client/src/countries`. A new country is a new
file, not a change to the screens.

Statement files are read by `app/client/src/statement.ts`, used by the page and by the
server alike. Workbooks are unzipped with `fflate`. A PDF goes to the `readPdf` action,
which takes out the printed words with `unpdf` (Mozilla's PDF.js) and keeps nothing: that
library is larger than the rest of the app, and the platform's build can't load it later.

**Rules on new purchases.** When a refresh or a change check brings bank purchases that
were not here before, the app runs `applyRules` over them and queues the result as one
action with one Undo. Purchases older than 45 days, connecting another sheet and the first
load are left alone. Ids of split parts follow from the purchase, so two copies of the app
can't split it twice.

## 6. Privacy and access

See [SECURITY.md](../SECURITY.md). In short: actions refuse by default, a viewer is
always checked, view-only people cannot change anything, and values are written
raw so text can never become a formula.

The Muse chat acts through the platform's own action tool, which presents the owner
as the verified viewer. Calls that arrive without an identity (direct or scheduled
ones) are refused for every read of household data and every change.

## 7. Tests

| Command | What it proves |
| --- | --- |
| `tools/local/run.sh types` | Client and server agree on every shape |
| `tools/local/run.sh test` | The calculations and page logic |
| `LOCAL_SAVE=1 tools/local/run.sh bun test tools/local` | Real actions, a real database and an in-memory sheet: setup, saving, refresh, undo, outages, clashes |
| `python3 engine/test_cold_start.py` | The sync engine from an empty sheet |
| `python3 tools/check_private.py` | No private details in the repository |

The local kit has a small stand-in for Muse's library (`tools/local/sdk`). It is
never deployed.

## 8. Deploying

Muse builds the app from a named commit of `main`. See
[CONTRIBUTING.md](../CONTRIBUTING.md). Database steps in `app/drizzle` run in order,
are never edited after release and never contain a sheet id.

## 9. Known limits

- An app cannot open the Muse chat, fill in text there or hand it a file.
- A chat call has about 30 seconds. Setup makes fewer than 12 Google calls to stay
  under it; the real time still has to be measured on Muse.
- Google allows a limited number of calls a minute, so changes are sent together.
- The Python engine categorizes first, with the old rule format and the shops it has
  learned. The app then runs its own rules over the new purchases.
- `actions.ts` is very long and should be split by topic.
