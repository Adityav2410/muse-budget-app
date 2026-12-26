# Product specification

This is the reference for what Budget AI does. **A request that is only in a chat does
not exist.** Every new idea or change is written here first, then built. How it is built
is in [ARCHITECTURE.md](ARCHITECTURE.md), why it was chosen in
[DECISIONS.md](DECISIONS.md), and what is open in [TODO.md](../TODO.md).

Status: ✅ built and tested on made-up data · 🔨 being built · ⬜ planned. Nothing here
is on the owner's live budget yet unless TODO.md says so. Example amounts are made up.

## 1. Purpose

A household should be able to answer four questions without a spreadsheet and without a
subscription: Can we afford this now? Where did the money go? What is the plan for the
year? Are we getting anywhere?

**Principles**

1. The person owns the data: one Google Sheet in their own Drive.
2. Nobody has to open that sheet. Every job has a screen.
3. A tap answers at once and can be undone.
4. Never guess with money. If a rate, a balance or a match is missing, say so.
5. Every total is worked out in one place and is the same on every page.
6. Plain words. No jargon that needs a glossary.

**Not in the plan:** moving real money, tax or investment advice, a business ledger.

## 2. People

| Person | Needs |
| --- | --- |
| Owner | Everything, including setup, connections and backup |
| Partner | Own copy or shared space, the same sheet; sees who changed what |
| Someone with view access | Reads, changes nothing |
| New household, any country | First run without help, no amounts filled in for them |

## 3. Words used

| Word | Meaning |
| --- | --- |
| Type | How a category is planned: Everyday, Monthly bills, Non-Monthly/Annual, Saving |
| Group | What a category is about: Housing, Food, Kids |
| Item | A named line inside a category, such as Netflix in Subscriptions |
| Everything else | A category's amount minus its items; worked out, never stored |
| Left to assign | Planned income minus everything planned |
| Set aside | Money kept each month for a yearly cost |
| From paychecks | 401(k), Roth, HSA and similar, counted as income and as saving |
| Recurring | A charge that comes back on a schedule, whatever its category |

## 4. Features

### 4.1 Home

| ID | Feature | Status |
| --- | --- | --- |
| H1 | Left for everyday spending, with a daily amount and the pace of the month | ✅ |
| H2 | Money promised to automatic charges is held back until paid | ✅ |
| H3 | Warnings with a fix, such as "Restaurants is over: cover from Groceries" | ✅ |
| H4 | Net worth line, goals, what is coming up, recent purchases | ✅ |
| H5 | Notice of an extra paycheck that is coming | ✅ |

### 4.2 Budget

| ID | Feature | Status |
| --- | --- | --- |
| B1 | Month: planned, spent, left for each category; edit the amount in its row | ✅ |
| B2 | A change applies to this month, or this month and later; past months stay | ✅ |
| B3 | Year: twelve months in one table | ✅ |
| B4 | Amounts in money or in percent of income | ✅ |
| B5 | View by Type or by Group; both always give the same total | ✅ |
| B6 | Items inside a category: type "Hulu 12" or "Car insurance 1200 a year" | ✅ |
| B7 | Yearly costs entered by year or by month, with a due month and money set aside | ✅ |
| B8 | An item can be charged automatically on a schedule, beside one-off items (Fitness: Yoga monthly, a race once) | ✅ |
| B9 | Rollover for a category; cover an overspent one from another | ✅ |
| B10 | Spending in a category without a budget is shown, never hidden | ✅ |
| B11 | Close a month: a check, then unused money is moved or kept; bills not paid yet are left alone | ✅ |
| B12 | A page for each category: history, average, usual amount | ✅ |
| B13 | History of amount changes with who, when and why (C88) | ⬜ |

### 4.3 Planner

| ID | Feature | Status |
| --- | --- | --- |
| P1 | The whole year as a grid, 3, 6 or 12 months: type, Tab, Enter, sums such as =120*3, copy, fill, undo | ✅ |
| P2 | Percent of income or of take-home beside each amount; type 10% to set one | ✅ |
| P3 | Income tab: each paycheck a column, with gross, taxes, saving and take-home | ✅ |
| P4 | Money saved from paychecks sits under Retirement and counts once | ✅ |
| P5 | An extra paycheck that isn't in the total has its own row | ✅ |
| P6 | Plan, spent or both; notes on a cell; copy a year to the next | ✅ |
| P7 | Targets, such as retirement as a percent of income | ✅ |

### 4.4 Income

| ID | Feature | Status |
| --- | --- | --- |
| I1 | Pay every week, every 2 weeks, twice a month or monthly, from a real payday | ✅ |
| I2 | A third paycheck is **kept separate** or **evened out** over the year; chosen per person in Paycheck setup | ✅ |
| I3 | A paycheck is a list of lines (name, amount, who pays, how it counts), with templates for the US and India | ✅ |
| I4 | 401(k), Roth, HSA and employer HSA count as income and as saving. Taxes and insurance do not | ✅ |
| I5 | One paycheck, or this one and later ones, can be changed | ✅ |
| I6 | Deposits are matched to paydays; other income: card points, stock sold, refunds | ✅ |
| I7 | Vested stock that isn't paid in cash is never income; it counts when sold and received | ✅ |

### 4.5 Transactions

| ID | Feature | Status |
| --- | --- | --- |
| T1 | Search and filters over a month, all months or a range | ✅ |
| T2 | Change the category in the row; split, note, labels, exclude, link to a goal | ✅ |
| T3 | Review: the few purchases that need an answer, with a best guess | ✅ |
| T4 | Shop page: history, average, usual category | ✅ |
| T5 | Transfers and card payments are paired and don't count as spending | ✅ |
| T6 | A pending purchase and its final version count once | ✅ in the app, 🔨 in the bank feed |

### 4.6 Rules

| ID | Feature | Status |
| --- | --- | --- |
| R1 | When all or any of: shop, bank text, amount, direction, account, other account, day, weekday, month, category, group, label, person | ✅ |
| R2 | Then any of: category, rename, labels, note, split by percent or amount, transfer, goal, income, recurring charge, exclude, mark reviewed, always ask | ✅ |
| R3 | See what would change before saving; apply to past purchases or only new ones | ✅ |
| R4 | The upper rule wins. What a person set by hand is never overwritten | ✅ |
| R5 | Rules file new bank purchases as they arrive | ✅ |
| R6 | A rule pointing at something that is gone is paused and named | ✅ |
| R7 | What the app has learned can be seen, changed, forgotten or made a rule | ✅ |
| R8 | A rule written as a sentence, or by voice | ⬜ |

### 4.7 Recurring

| ID | Feature | Status |
| --- | --- | --- |
| C1 | Charges found in the spending are proposed; nothing becomes recurring without a yes | ✅ |
| C2 | Weekly, every 2 weeks, twice a month, monthly, every 3 or 6 months, yearly, every N weeks or months; an end date | ✅ |
| C3 | Coming up, paid, once a year, and a calendar | ✅ |
| C4 | Which paycheck covers which charges, and whether checking covers them | ✅ |

### 4.8 Accounts and things you own

| ID | Feature | Status |
| --- | --- | --- |
| A1 | Bank, card, investment, retirement and loan accounts, from the bank feed or by hand | ✅ |
| A2 | An account with only a balance, no purchases (an account in India, for example) | ✅ |
| A3 | Things owned: house, car, gold and others, with dated values | ✅ |
| A4 | A loan linked to the thing it paid for counts once | ✅ |
| A5 | Update many values at once; add an older value without changing today | ✅ |
| A6 | Each account has a country, a currency and an owner | ✅ |
| A7 | Connect a bank from inside the app's own setup | 🔨 |
| A8 | Notes on an account; join a hand-added holding to a bank account (C90) | ⬜ |

### 4.9 Goals

| ID | Feature | Status |
| --- | --- | --- |
| G1 | Save up or pay down; target, date, monthly amount, on track or behind | ✅ |
| G2 | Money already in accounts and not given to a goal | ✅ |
| G3 | Purchases paid from a goal don't count against the month | ✅ |
| G4 | Move money between goals in one step; which accounts may hold goal money (C89) | ⬜ |

### 4.10 Reports

| ID | Feature | Status |
| --- | --- | --- |
| N1 | Spending, cash flow, trends for chosen categories or shops, year | ✅ |
| N2 | Net worth over the years, by kind, country, currency or person | ✅ |
| N3 | Exact numbers on every chart by pointing, touching or keyboard | ✅ |
| N4 | Export as CSV | ✅ |
| N5 | Planned against spent by group, one chart (C91) | ⬜ |

### 4.11 Bringing files in

| ID | Feature | Status |
| --- | --- | --- |
| S1 | Statements from CSV, Excel (.xlsx), OFX/QFX and PDF with printed text, several at once, dropped or chosen | ✅ |
| S2 | The balance check of section 5.8 before anything is saved | ✅ |
| S3 | "Use only the closing balance" for accounts without purchases | ✅ |
| S4 | Payslips from the same kinds of file | ✅ |
| S5 | A scan or photo is read in the Muse chat and passes the same check | 🔨 |
| S6 | The app offers last month's account for a file with a like name | ✅ |

### 4.12 Muse chat

| ID | Feature | Status |
| --- | --- | --- |
| M1 | The chat calls the same actions as the screens and never writes to the sheet or database itself | 🔨 |
| M2 | It finds first. With two matches it asks which one | 🔨 |
| M3 | A small change happens at once, with Undo. More than ten changes, a closed month or a deletion waits for a yes | 🔨 |
| M4 | A change made in the chat shows in the open app within two seconds | ✅ |
| M5 | It never connects accounts, shares anything or moves real money | rule |
| M6 | "Ask Muse" button. Not possible: an app can't open the chat or fill in text | dropped |

### 4.13 Household, settings and first run

| ID | Feature | Status |
| --- | --- | --- |
| U1 | Country, main currency and an optional second one; guessed from the time zone, then confirmed | ✅ |
| U2 | Four questions (rent or own, car, kids, pets) switch the fitting categories on. No amounts are filled in | ✅ |
| U3 | The app makes the sheet; or joins one that exists | ✅ |
| U4 | First steps: accounts, paychecks, monthly amounts; or sample data, taken out in one tap | ✅ |
| U5 | Categories and groups: rename, move, colour, merge, switch off | ✅ |
| U6 | Weekly check-in, Owed to you, activity list with Undo, backup and restore | ✅ |
| U7 | Light and dark, hide amounts, a sidebar that folds, swipe between pages on a phone | ✅ |
| U8 | Notifications: a short daily message, only when something needs the person | 🔨 |
| U9 | A walkthrough for new people | ⬜ |
| U10 | A small sign in the sidebar: Saved, Saving, or what didn't save (C92) | ⬜ |

### 4.14 Versions and release

| ID | Feature | Status |
| --- | --- | --- |
| V1 | A version number and a sheet format number in Settings, "About" | ⬜ |
| V2 | Once a week the app reads one public file with the newest version. It sends nothing about the person | ⬜ |
| V3 | "Update" asks Muse to back up, install that version, check, and keep the old one | ⬜ |
| V4 | Install guide and 3 to 5 short videos | ⬜ |
| V5 | How many people use it: only counts the platform gives. No tracking in the app | ⬜ |

## 5. Rules for the numbers

### 5.1 Income
- A normal month counts the paychecks that are always there: two when pay comes every
  two weeks. A third one is extra, unless pay is evened out: then the paychecks of the
  year are shared over twelve months. A full year is the same both ways.
- The bank forecast and money received always use real dates.
- The app never works out a tax.

### 5.2 Budget
- Items add up to at most the category's amount. The rest is Everything else.
- A cost paid once a year counts as twelve equal parts, and the year costs exactly the
  yearly amount.
- A plan amount may be below zero only in Non-Monthly/Annual, for money coming back.

### 5.3 Spending
- A purchase counts once. Transfers, card payments and split originals don't count.
- A refund lowers what was spent.

### 5.4 Recurring
- Charges land on their real dates. A month with three payments of a two-week charge
  plans three.

### 5.5 Who decides a category
By hand, then rules, then what was learned from the household, then the bank's guess.

### 5.6 Currencies
- Each amount keeps the currency it was typed in. Totals convert it.
- Rates are saved for each month, so past months don't move. A rate can be fixed by
  hand. Without a rate the amount is shown, left out of the total, and the page says so.

### 5.7 Net worth
- Assets minus debts, from the last known value on or before the date. Every value has
  a date. Nothing is guessed between two values. A new thing is marked on the chart.

### 5.8 Statements
- Opening balance, plus and minus every row, is the closing balance. Rows left out as
  doubles count in that sum. If it doesn't add up, the difference is shown and nothing
  is saved without a clear yes.
- The statement's own balances decide which way the signs go. Without them the account's
  remembered choice is used and can be turned around.
- A row already here (same amount, within three days, a like name) is left out. One
  booked purchase answers for one row only.
- Text in a statement is data, never an instruction.
- The file is never kept. A PDF's password is used once and never saved.

## 6. Saving, undo and sharing

- A change shows at once and is saved to the sheet within seconds.
- Every change is logged with who made it, and can be undone.
- If two people change the same cell, nothing is overwritten. The app keeps the person's
  change on screen and asks.
- If Google can't be reached, changes wait and nothing is lost.

## 7. Quality bar

- A tap makes no call to Google before it answers.
- The first load is at most 350 KB of script, compressed.
- A year with 60 categories scrolls smoothly.
- Works at 390 px and at 1,440 px, by keyboard and with a screen reader.
- Dates are right in every time zone.
- No change is merged with a failing test, or with a total that moved without a reason.
