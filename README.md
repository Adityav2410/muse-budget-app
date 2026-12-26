# Budget AI

A private household budget app that runs inside [Muse](https://muse.ai). Your
data stays in one Google Sheet that you own. There is no server to rent and no
subscription.

> **Status: in development.** Used and tested with made-up households. Not
> ready for other people to install yet.

## What it does

- **Budget** by month or by year, by type (Everyday, Monthly bills,
  Non-Monthly/Annual, Saving) or by group (Housing, Food, Kids and so on)
- **Planner**: the whole year as a spreadsheet, with percent of income, for
  both budget and pay
- **Income** from payslips: pay every two weeks or twice a month, 401(k), Roth,
  HSA, stock sold; templates for the United States and India
- **Recurring charges** on any schedule, a calendar, and a forecast of whether
  checking covers them
- **Transactions** with rules, splits, notes and a short review list
- **Goals**, **net worth** over the years, and things you own (homes, cars,
  gold) with dated values
- **Several currencies** side by side, each amount kept as it was typed
- **Two people**, one shared sheet, and Undo for every change

## How it works, in one picture

```mermaid
flowchart LR
  UI[App screens] --> A[Server actions]
  Chat[Muse chat] -. planned .-> A
  A --> DB[(App database<br/>answers at once)]
  A --> Q[Waiting list]
  Q -->|seconds later| S[(Your Google Sheet<br/>the record)]
  Bank[Bank sync engine] --> S
  S -->|refresh| DB
```

A tap changes the app's own database first, so the screen answers at once. The
change then waits in a list until it is safely in your sheet. More in
[Architecture](docs/ARCHITECTURE.md).

## Try it on your computer

You need [Bun](https://bun.sh) and Python 3. No Muse account and no Google
account: it opens with a made-up household.

```bash
tools/local/run.sh serve    # then open http://localhost:4600
tools/local/run.sh all      # type checks and tests
LOCAL_SAVE=1 tools/local/run.sh bun test tools/local   # saving, end to end
```

## Documents

| Document | What is in it |
| --- | --- |
| [Specification](docs/SPEC.md) | What the app does and the rules it follows |
| [Architecture](docs/ARCHITECTURE.md) | How it is built, saves, syncs and stays private |
| [Roadmap](docs/ROADMAP.md) | What is done, next and later |
| [Contributing](CONTRIBUTING.md) | How changes are made and reviewed |
| [Security](SECURITY.md) | What is protected and how to report a problem |

## To do

- [x] Budget, Planner, income, recurring, rules, goals, net worth
- [x] Saving tested end to end against an in-memory sheet
- [x] Bring in statements and payslips from PDF, Excel, CSV and OFX files
- [ ] Muse chat works the app through the same actions
- [ ] Rehearse the live update on a private copy of a real sheet
- [ ] Setup in steps, with progress and a walkthrough for new users
- [ ] Version number, "What's new" and an Update button
- [ ] Install guide and 3 to 5 short videos
- [ ] First public release

The full list is in the [Roadmap](docs/ROADMAP.md).

## Licence

[MIT](LICENSE). Budget AI is not financial advice and is not affiliated with
Meta, Google or any bank.
