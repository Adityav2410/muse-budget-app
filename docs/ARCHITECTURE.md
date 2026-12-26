# Technical architecture

How Budget AI is built. What it does is in [SPEC.md](SPEC.md).

## 1. The parts

| Part | Where | Language | Job |
| --- | --- | --- | --- |
| Client | `app/client/src` | TypeScript, React | Screens and all calculations shown on them |
| Server actions | `app/server/src/actions.ts` | TypeScript | About 75 checked functions; the only way to read or change data |
| Sheet access | `app/server/src/privileged.ts` | TypeScript | The few calls to Google Sheets and the exchange-rate service |
| App database | `app/server/src/schema.ts`, `app/drizzle` | SQLite | A fast copy of the sheet, and the waiting list |
| Bank engine | `engine/` | Python | Bank feed on a schedule; moves into the app (section 7) |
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

## 3. The queue: how a change is saved

### 3.1 From a tap to the sheet

1. **The action** checks who is asking and the input (`zod`). It works out the cell
   changes from `sheet_mirror` plus everything still waiting (`readTab`). So two quick
   edits build on each other, and a record added a second ago can be edited.
2. It updates the snapshot, writes the `action_log` row and adds one entry to
   `pending_writes`, then answers. No call to Google has been made.
3. **The drain** (`drainQueue`) sends waiting entries. The open app asks for it every two
   seconds while something waits; the change check does it when the app is closed.
4. Landed changes go into `sheet_mirror`, and the writer's line in the Sync tab goes up
   by one, so other copies know which tabs to read.

### 3.2 An entry in the waiting list

```mermaid
stateDiagram-v2
  [*] --> pending: an action adds it
  pending --> syncing: a drain claims it
  syncing --> [*]: every step landed, entry removed
  syncing --> failed: Google unreachable, or the cell was changed by somebody else
  syncing --> pending: the drain died, after 2 minutes
  failed --> syncing: the wait is over, or the person taps Try again
  failed --> [*]: the person taps Discard
```

| Field (`pending_writes`) | Use |
| --- | --- |
| `ops_json` | The steps: set cells, or append rows |
| `steps_done` | A stop halfway continues at the next step |
| `entity_key` | The record it is about. A failed entry holds back only later ones for the same record |
| `lane` | `now`, or `batch`: changes to amounts travel together, and a cell changed three times is sent once |
| `last_error`, `next_retry_at` | 15 seconds, then double each time, at most 5 minutes |
| `claimed_at` | Frees an entry whose drain never finished |

### 3.3 Why nothing is lost or doubled

- **One sender:** a drain claims an entry before it sends it, so two never send the same.
- **Rows move:** a cell change carries the record's id. The drain finds the row again by id.
- **Somebody else changed it:** the drain compares the cells with the values the change was
  based on. The same: write. Already the new value: fine. Different: write nothing, keep
  the entry, let the person decide.
- **Tried twice:** an append looks for its ids first and adds only what is missing.
- **A refresh in between:** it sends the list first, then draws what still waits on top of
  what it read.
- **Undo** is a new change that puts the old values back, on the same path.

## 4. Several writers

Each app copy writes only its own lines in the Sync tab: writer, tab, version, time. A
copy looks for higher numbers from others and re-reads only those tabs (`checkChanges`).

A change made through the same copy, by a partner or the Muse chat, shows within about two
seconds: the open page asks for a short mark (`changeMark`, from the app's own database,
never the sheet) and reads its data again when it moved. It asks less often after two
quiet minutes and not at all while hidden.

| What runs | How often | AI tokens |
| --- | --- | --- |
| Change mark, while the app is open | 2 s, then 15 s when quiet | None |
| Change check (`checkChanges`) | Every 30 minutes, app closed | None |
| Bank feed | On a schedule | None (planned: inside the app) |
| Daily message | Once a day | The chat's own run |

## 5. Calculations

They live in small modules without screens or network, each with tests, and are
used by the client and the server: `adapter`, `annual`, `forecast`, `groups`,
`items`, `money`, `currency`, `paychecks`, `planner`, `rhythm`, `rules`. A figure is
never worked out in a screen file. Money is whole cents between client and server.

Country rules are data files in `client/src/countries`. A new country is a new
file, not a change to the screens.

## 6. Files

Statement files are read by `app/client/src/statement.ts`, used by the page and by the
server alike. Workbooks are unzipped with `fflate`. A PDF goes to the `readPdf` action,
which takes out the printed words with `unpdf` (Mozilla's PDF.js) and keeps nothing: that
library is larger than the rest of the app, and the platform's build can't load it later.

## 7. Bank feed

**Today** a Python program (`engine/`) runs on a schedule, reads the bank connection that
Muse keeps, sorts purchases into categories and writes them to the sheet. It has the
faults Z1 to Z4 in [REVIEW.md](REVIEW.md).

**Decided:** the same work moves into the app as one action, `syncBank`:

1. A privileged step asks Muse's bank connection for accounts and purchases. No bank
   password or key is ever seen by the app.
2. A pure module turns them into changes: new purchases, pending ones that became final,
   removed ones, new balances. It has tests with made-up bank answers.
3. Each new purchase gets its category in the order of the specification, 5.5, with the
   same `applyRules` as everywhere. Transfers between own accounts are paired.
4. The result goes through the queue like a tap: one log line, one Undo, Sync raised.

It takes no input and returns only counts, so a schedule can call it without an identity.

**Rules on new purchases.** When a refresh or a change check brings bank purchases that
were not here before, the app runs `applyRules` over them and queues the result as one
action with one Undo. Purchases older than 45 days, connecting another sheet and the first
load are left alone. Ids of split parts follow from the purchase, so two copies of the app
can't split it twice.

## 8. Privacy and access

See [SECURITY.md](../SECURITY.md). In short: actions refuse by default, a viewer is
always checked, view-only people cannot change anything, and values are written
raw so text can never become a formula.

The Muse chat acts through the platform's own action tool, which presents the owner
as the verified viewer. Calls that arrive without an identity (direct or scheduled
ones) are refused for every read of household data and every change.

## 9. Copies of the app

One and the same code runs in every copy. `app/space.json` belongs to the space: its name,
its slug, the platform's version. A slug that ends in `-demo` (and the shared test copy)
shows a made-up household and refuses every write to a sheet. Any other is a real budget.

| Copy | Sheet | Use |
| --- | --- | --- |
| On a computer, `tools/local` | In memory | Tests and looking at screens |
| Test copy in Muse | None, demo | What the platform does; first build of each batch |
| Rehearsal | Private copy of the real sheet | Before a live update |
| Live | The real sheet | Only with the owner's yes |

## 10. Tests

| Command | What it proves |
| --- | --- |
| `tools/local/run.sh types` | Client and server agree on every shape |
| `tools/local/run.sh test` | The calculations and page logic |
| `LOCAL_SAVE=1 tools/local/run.sh bun test tools/local` | Real actions, a real database and an in-memory sheet: setup, saving, refresh, undo, outages, clashes |
| `python3 engine/test_cold_start.py` | The sync engine from an empty sheet |
| `python3 tools/check_private.py` | No private details in the repository |

The local kit has a small stand-in for Muse's library (`tools/local/sdk`). It is
never deployed.

## 11. Deploying

Muse builds the app from a named commit of `main`. See
[CONTRIBUTING.md](../CONTRIBUTING.md). Database steps in `app/drizzle` run in order,
are never edited after release and never contain a sheet id.

## 12. Known limits

- An app cannot open the Muse chat, fill in text there or hand it a file.
- A chat call has about 30 seconds. Setup makes fewer than 12 Google calls to stay
  under it; the real time still has to be measured on Muse.
- Google allows a limited number of calls a minute, so changes are sent together.
- The Python engine categorizes first, with the old rule format and the shops it has
  learned. The app then runs its own rules over the new purchases.
- `actions.ts` is very long and should be split by topic.
