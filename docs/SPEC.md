# Specification

What Budget AI does, and the rules its numbers follow. Example amounts are made
up. "C141" and the like are the item numbers used while it was being built.

## 1. Purpose

A household should be able to answer four questions without a spreadsheet and
without a subscription:

1. Can we afford this now?
2. Where did the money go?
3. What is the plan for the year?
4. Are we getting anywhere?

**Principles**

- The person owns the data. It is one Google Sheet in their own Drive.
- People never need to open that sheet. Every job has a screen.
- A tap answers at once and can be undone.
- Never guess with money. If a rate, a balance or a match is missing, say so.
- Every total is worked out in one place and is the same on every page.
- Plain words. No jargon that needs a glossary.

## 2. People

- **A household of one or two.** Partners each open the app in their own Muse
  and share one sheet. The app shows who changed what.
- **Any country.** The country decides the payslip type and first guesses only.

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

## 4. Screens

| Screen | Main content |
| --- | --- |
| Home | Left for everyday spending and a daily amount, warnings with a fix, net worth, goals, what is coming up |
| Budget | Month: planned, spent, left. Year: twelve months in one table |
| Planner | The year as an editable grid; Budget and Income tabs |
| Transactions | Search, filters, details, split, rules, review |
| Accounts | Balances and things owned, in groups; add and update by hand |
| Goals | Target, saved, monthly amount, expected date |
| Recurring | Charges found in spending, what is due, once a year, paycheck plan, calendar, forecast |
| Reports | Spending, Cash flow, Trends, Year, Net worth |
| Income | Paychecks, extra paychecks, other income |
| Weekly check-in, Close a month, Owed to you, Settings | |

Desktop has a sidebar that folds to icons. The phone has a bottom bar, and a
swipe left or right changes the page at once. Light and dark. Hide amounts.

## 5. Rules for the numbers

### 5.1 Income
- A normal month counts the paychecks that are always there: two when pay comes
  every two weeks. A third paycheck in a month is shown as extra.
- Each paycheck may instead be **evened out**: the paychecks that fall in the
  year, shared over twelve months. A full year is the same both ways.
- The bank forecast and money received always use real dates.
- 401(k), Roth, HSA and employer HSA count as income and as saving. Taxes and
  insurance do not. The app never works out a tax.
- Vested stock on a payslip that is not paid in cash is never income. Stock
  counts when it is sold and the money arrives.

### 5.2 Budget
- A changed amount applies to that month, or to that month and later. Past
  months never change by themselves.
- Items add up to at most the category's amount. The rest is Everything else.
- A cost paid once a year counts as twelve equal parts, and the year costs
  exactly the yearly amount.
- A plan amount may be below zero only in Non-Monthly/Annual, for money coming
  back.
- View by Type and view by Group always give the same total.

### 5.3 Spending
- A purchase counts once. Transfers, card payments and split originals do not.
- A refund lowers what was spent.
- A purchase paid from a goal does not count against the month.
- Money promised to an item that is charged automatically is held back from
  "left to spend" until it is paid.

### 5.4 Recurring
- Every week, every 2 weeks, twice a month, monthly, every 3 or 6 months,
  yearly, or every N weeks or months, with an optional end date.
- Charges land on their real dates. A month with three payments of a two-week
  charge plans three.
- Nothing becomes recurring without a yes.

### 5.5 Rules
- When all or any conditions are true, do the actions. Conditions see the
  purchase as the bank sent it.
- The upper rule wins. What a person set by hand is never overwritten.
- Order: by hand, then rules, then what was learned, then the bank's guess.

### 5.6 Currencies
- Each amount keeps the currency it was typed in. Totals convert it.
- Rates are saved for each month, so past months do not move. A rate can be
  fixed by hand. Without a rate, the amount is shown and left out of the total,
  and the page says so.

### 5.7 Net worth
- Assets minus debts, from the last known value on or before the date.
- Every value has a date. An older date adds history and does not change today.
- Nothing is guessed between two values. A new thing is marked on the chart.
- A loan linked to a car or a home counts once.

## 6. Categories

A new household starts with a set of groups and categories, no amounts, and four
quick questions (rent or own, car, kids, pets) that switch the fitting ones on.
Everything can be renamed, moved, coloured, merged or switched off. Rules and
history follow the hidden id, not the name.

## 7. Saving, undo and sharing

- A change shows at once and is saved to the sheet within seconds.
- Every change is logged with who made it, and can be undone.
- If two people change the same cell, nothing is overwritten. The app keeps the
  person's change on screen and asks.
- If Google cannot be reached, changes wait and nothing is lost.

## 8. Bringing files in

- Statements: CSV, Excel (.xlsx), OFX/QFX and PDF with printed text. Several at
  once, dropped on the page or chosen. CSV, Excel and OFX are read in the page, a PDF by the
  app's own server. The file is never kept.
- Every way in ends in the same check: opening balance, plus and minus every row,
  is the closing balance. Rows left out as doubles count in that sum. If it does
  not add up, the difference is shown and nothing is saved without a clear yes.
- The statement's own balances decide which way the signs go. Without them the
  account's remembered choice is used and can be turned around.
- A row already here (same amount, within three days, a like name) is left out.
  One booked purchase answers for one row only.
- "Use only the closing balance" sets the account's value and adds no purchases.
- One Undo takes a whole import back; the same file can then come in again.
- A locked PDF asks for its password each time. A scan or photo goes to the Muse
  chat, which sends the rows and both balances to `previewImport` for the same check.
- A payslip PDF gives this paycheck's amounts, never the year so far.

## 9. Muse chat (planned, C137)

- The chat calls the same actions as the screens. It never writes to the sheet
  or the database directly.
- It finds first. With two matches it asks which one.
- One small change happens at once with Undo. More than ten changes, a closed
  month or a deletion waits for a yes.
- It never connects accounts, shares anything or moves real money.
- An app cannot open the chat or put text in it today, so there is no "Ask Muse"
  button.

## 10. Quality bar

- A tap makes no call to Google before it answers.
- A year with 60 categories scrolls smoothly.
- Works at 390 px and at 1,440 px, by keyboard, and with a screen reader.
- No change is merged with a failing test or a total that moved without a reason.
