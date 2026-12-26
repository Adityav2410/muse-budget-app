# Budget — Design System & Screen Specification

A household budget app for two people who share one budget. It replaces
Monarch. Phone-first (design at 375 px wide), usable on desktop from 768 px.
The data lives in the couple's own Google Sheet; this document covers only
the design: look, voice, components, and what every screen contains.

**The one idea:** the app talks about your month. It should feel like a
sensible friend who keeps the household book — not a bank, not a dashboard.
Every main screen opens with a plain sentence that answers the question the
person came with. Lists and charts follow the sentence, never the other way
round.

All names and amounts in examples are invented.

---

## 1. Why people open the app

| Moment | Question | Time to answer | Where |
| --- | --- | --- | --- |
| In a shop | Can I afford this? | 2 seconds | Home, top number |
| Once a day | What did we spend, and is it filed right? | 30 seconds | Review |
| Something went wrong | What went over, and how do I fix it? | 3 taps | Home, then Cover |
| Payday or month start | Where should this money go? | 5 minutes | Budget |
| Once a month | Are we getting anywhere? | 10 minutes | Goals, Accounts, Close month |

**Principles**

1. **Talk first.** Each main screen opens with a plain sentence.
2. **Say what to do.** Every problem shown comes with its fix.
3. **Act now, undo easily.** Never ask "Are you sure?" for anything that can
   be undone. Confirm only what cannot be undone.
4. **Plain words.** If a term needs a glossary, change it.
5. **Show doubt.** If data is late or unsorted, say so beside the number.
6. **Calm.** Red means a problem. Ordinary spending is never red.
7. **Built for two.** Show who did what. Never let one partner silently undo
   the other.

---

## 2. Color palette

Plum ink on plain white, with one marigold highlighter. The highlighter
marks **one** amount per screen: the one the user came for. Status colors
appear only when something is wrong or done; normal spending is ink.

### Light theme

| Token | Hex | Role |
| --- | --- | --- |
| `--page` | `#ffffff` | Page background |
| `--ink` | `#2a1a3a` | Plum: body text, headings, main (filled) buttons |
| `--ink-2` | `#675975` | Secondary text, captions |
| `--wash` | `#f4f1f7` | Pressed rows, quiet buttons, inputs inside sheets |
| `--rule` | `#ddd6e4` | Hairlines, empty progress bars |
| `--mark` | `#ffcf4d` | Marigold highlighter — one use per screen |
| `--good` | `#1c7048` | Done, paid, on track, money in |
| `--soon` | `#8a5200` | Due soon, needs attention soon |
| `--over` | `#b0203f` | Over budget, a problem. Never for ordinary spending |

### Dark theme

| Token | Hex |
| --- | --- |
| `--page` | `#1b1325` |
| `--ink` | `#f5f0fa` |
| `--ink-2` | `#b9abc8` |
| `--wash` | `#2a2036` |
| `--rule` | `#43364f` |
| `--mark` | `#7d5c0c` |
| `--good` | `#7ad9a6` |
| `--soon` | `#ffc16b` |
| `--over` | `#ff8ea3` |

All text colors meet 4.5:1 contrast in both themes. Dialog backdrop is the
plum ink at 55% (`rgb(42 26 58 / 0.55)`).

The highlighter is a stroke behind the amount, not a filled box:

```css
.mark {
  background: linear-gradient(transparent 55%, var(--mark) 55% 92%, transparent 92%);
  padding-inline: 0.08em;
}
```

It is the only gradient in the app.

---

## 3. Typography

- **Typeface:** Schibsted Grotesk (variable), bundled with the app — never
  loaded from a CDN. Fallback: system-ui, sans-serif.
- **Body:** 400 weight, 17 px / 26 px line height.
- **Scale** (contrast comes from size and weight, not color):

| Size | Used for |
| --- | --- |
| 36 px, bold | The opening sentence; page titles |
| 24 px | Sheet titles |
| 20 px | Section headings |
| 17 px | Body text, list rows |
| 14 px | Captions, secondary lines |
| 11 px | Month-strip bar labels only |

- **Numbers:** whole dollars in summaries; cents on transactions. In lists,
  money in shows a `+`. Use the font's normal (proportional) figures — its
  tabular figures spread commas out.
- Left-align everything. Only very short messages inside a dialog may be
  centered. No tiny capital-letter labels above headings — the heading is
  enough.

---

## 4. Space, shape, motion

- 40 px between groups; 20 px page edges.
- Rows are 48 px or taller.
- Text and lists stay about 670 px wide, left-aligned beside the sidebar.
  Reports may use 1,100 px.
- A 2 px ink line under group headings; a 1 px `--rule` line between rows.
- Buttons are solid with an 8 px radius. **No shadows. No gradients** except
  the highlighter stroke. No glass effects.
- Content sits on the open page, grouped by a heading, a line, and space —
  not inside rounded bordered cards.
- Sheets slide up in 200 ms. A changed number counts to its new value in
  300 ms. Nothing else moves; nothing fades in on scroll.
- Focus ring: 3 px solid ink outline, 3 px offset, 4 px radius.
  `prefers-reduced-motion` turns all animation off.
- Pages work at 200% text size and 320 px wide with no sideways scrolling.

---

## 5. Voice — the app speaks in sentences

Screens are built from sentences written by a dedicated wording layer
(`say.ts`), never generated live. Every sentence states a fact the user can
check, then what it means. Rules:

- Contractions are fine. **No exclamation marks.** No jokes about money.
- At most two short sentences together.
- No praise ("Great job!"), no "Oops!", no "Let's get started!", no
  "AI insights". Be warm by being useful.
- Every number in a sentence must match the same number everywhere else —
  all screens share one calculation, so they can never disagree.
- Put the answer on the button: "Groceries", not "Accept"; "Take it from
  Groceries", not "Resolve".
- Count like a person up to five: "Two things need you".
- Use the household's own names and words. If they call it "the house",
  never print "House Fund Goal".
- Explain a suggestion by shared history: "You've filed this shop here
  14 times."
- Admit doubt beside the number: "That already counts $64 you haven't
  sorted yet."
- Go quiet when all is well. If nothing needs attention, the section is
  gone — no "All good!" banner.
- Mark real moments once, plainly: "You did it. $3,000 for the trip,
  14 months after you started." No confetti.
- Be gentle about overspending: say what happened and offer the fix.

### Say it like this

| Situation | Not this | This |
| --- | --- | --- |
| Over budget | Budget exceeded: Dining 112% | Dining out went $41 over. Groceries still has $288. |
| Bill rose | Recurring variance detected | Internet went up $6 this month, to $56. |
| Nothing to do | You're all set! | *(show nothing)* |
| Behind on a goal | At risk | $150 a month short of getting there by June. |
| Empty list | No data available | New purchases will turn up here as they come in. |
| Goal account short | −$200 not promised to anything | Joint Savings has $200 less than your goals count on. **Sort it out** |

### Dates the way people say them

today · yesterday · tomorrow · last Friday · January 4. Write transaction
context out in words, never as "A · B · C" strings:

- "Yesterday on the Everyday Visa" — not "yesterday · Everyday Visa · note".

### Wording for controls (final)

| Never write | Write instead |
| --- | --- |
| Transfer (moving planned money) | **Move budget** |
| Mark as transfer | **I just moved money** |
| Contribute / Allocate more | **Add money** |
| Reduce / Remove contribution | **Use money** (or **Undo**) |
| Manage allocations | **Where the money is** |
| Keep as-is | **Category is right** |
| Full editor | **More options** |
| Accept / Assign category | The category's own name, or **Something else** |
| Ovr / base / reset-from-month | **Just December** / **December and every month after** |
| Buffer / Left to Budget | "$640 doesn't have a place yet" |
| MIXED — review/split | **Different each time** |
| Forget (a merchant rule) | **Stop auto-categorizing** |
| Discard (Sheet changed too) | **Keep the Sheet's version** |
| Retry (Sheet changed too) | **Use my version** |

### Messages

| Moment | Write |
| --- | --- |
| Saved | "Filed under Groceries" with **Undo** |
| Offline | "You're offline. Changes will save when you're back." |
| Bank needs attention | "Visa needs you to sign in again. **Reconnect**" |
| Wrong input | "Enter an amount of $0 or more." |
| Large deletion | "Delete 42 imported transactions? You can undo this for 30 days." |

Never write "Error", "Invalid", "Oops" or "Successfully". Say "we" only
when the app did something.

### Money and the two key figures

- **Left to spend** = what remains in everyday categories − purchases with
  no category yet − overspending on bills and now-and-then items. Paying
  rent never changes it. Rollover amounts count.
- **Left to assign** = planned income − everything planned, including
  savings. When it is negative, Budget says "You've planned $120 more than
  you expect to earn."
- **Sync status** is one word everywhere: **Saved**, **Saving**, or
  **Needs attention**. Edits apply instantly on screen and save in the
  background; a change that cannot be saved is flagged, never silently
  dropped, and never presented as saved.

---

## 6. Navigation

Five places, plus Review and Settings. A bar at the bottom on phones; a
sidebar from 768 px wide.

```
Home                Budget               Transactions         Goals             Accounts
 ├ Review            ├ Category           ├ Review             └ Goal            ├ Account
 ├ Settings          ├ Bills              ├ Transaction           ├ Add money    │  └ Import
 │  ├ Categories     │  └ Paycheck plan   │  ├ Split             ├ Use money    ├ Net worth
 │  ├ Rules          ├ Reports            │  └ Merchant          └ History      └ Add account
 │  ├ Household      ├ Assign money       ├ Add
 │  ├ Backup         └ Close month        └ Import
 │  └ Activity log
 └ Alerts
```

Rules:

1. Tapping a tab always opens its first screen.
2. Back returns to where the user came from, at the same scroll position.
   The phone's back gesture works.
3. The bar stays visible on every page; it hides only behind an open sheet.
4. One badge only: items to review, on Transactions.
5. A **page** for something with its own history; a **sheet** for a quick
   change. Never open a sheet on top of a sheet — swap its contents.
6. Any daily task is at most two taps from Home.

---

## 7. Category kinds — each kind looks different

Each kind of money is a different question, so each gets a different row
shape. Never force all four into one repeated row.

| Kind | Shown as | Judged by | Row shows |
| --- | --- | --- | --- |
| `everyday` | **Everyday** | Pace, after day 7 | A bar with a notch for today; "$288 left" |
| `bill` | **Bills** | Paid or not; higher than planned | ✓ Paid, or the day due |
| `irregular` | **Now and then** | Money saved up for it | "$1,150 put by" |
| `saving` | **Saving** | What has been added | "$1,000 still to set aside" |

`income` and `transfer` exist but never appear as spending. Group headings
use exactly these names: **Everyday**, **Bills**, **Now and then**,
**Saving** — never "Irregular" or "Everyday spending". There is only ever
one section called Bills.

---

## 8. Components

### The month strip (the one memorable element)

One small bar per real day of the month: days gone by filled, bills ahead
shown in outline, a circle for each payday. It is the household's actual
month, so no two homes ever look the same. Keep everything around it quiet.
Tapping it opens Reports for this month. On Home, Home Screen widgets use
the same strip; when Hide amounts is on, every bar is the same height.

### Pace bar

For everyday categories: a bar of spent vs planned with a notch marking
where today falls, so "ahead of pace" reads at a glance. Screen readers
hear the words instead: "Groceries, 288 dollars left of 800, on pace". The
bar itself is hidden from screen readers.

### Sheets (bottom sheets)

For every quick change: change an amount, assign money, cover
overspending, something-didn't-save. 24 px title. A sheet never opens on
top of another sheet. Escape closes a sheet and returns focus.

### Buttons

- One filled (plum) button per screen. Everything else is a plain
  underlined word or lives in the ⋯ menu. (Final decision: underlined words
  replaced pill buttons on Transactions, Reports, Close month and Settings,
  and the pattern applies app-wide.)
- Start with a verb and name the thing: "Delete rule", not "Confirm".
- Buttons on Home's attention items sit **under** the sentence, never
  trailing off the right edge at 375 px.
- Touch targets at least 44 × 44 px, 8 px between separate actions.

### Charts

Ink bars with direct labels. No legends if a label fits, no grids, no
donuts. Tapping a bar opens the transactions (or the month) behind it.
Every chart has a table view. Spending is drawn in `--over` red only in
the income-vs-spending comparison; income is `--good` green.

### Sync pill

One status in the header — **Saved** / **Saving** / **Needs attention**.
Tapping "Needs attention" lists the changes that didn't save in plain
language, each with its fix (e.g. "Sam changed it to $900 in the Sheet at
3:12 PM. **Keep $900** · **Use $850**"). Never show a raw error message.

---

## 9. Screens

### 9.1 Home

Opens with the sentence as the title — 36 px bold — with the date as a
small line above it ("Wednesday, December 23"). The one key amount carries
the marigold highlight.

```
Wednesday, December 23              Settings

You have $385 left
for everyday things.
About $43 a day until January.
That already counts $64 you
haven't sorted yet.

[ month strip: 1 ····· today ····· 31 ]

Two things need you
──────────────────────────────
Fresh Fields Market, $64.20
yesterday. What was it for?
[Groceries]   Something else

Dining out went $41 over.
Groceries still has $288.
[Take it from Groceries]
Not from there

Coming up                     All bills
Friday      Phone               $90
Monday      Gym                 $45

Saving for                    All goals
The house      $18,000 of $60,000
On track for June 2030
```

- Tapping the opening sentence opens a sheet that adds it up, line by line.
- **What needs you:** at most five things, most urgent first — a failed
  payment, a bill due with too little cash, overspending, items to sort, a
  bank to reconnect. Each is one sentence with the answer on its button,
  said once (no repeating summary section below). With nothing to do, the
  section is not there.
- **Coming up:** the next seven days of bills and paydays (paydays green).
- **Saving for:** up to three goals by priority, always as "$18,000 of
  $60,000" with its date line — never the target alone.
- Late data gets one line under the sentence: "Not counting the Visa since
  Saturday. **Reconnect**".
- First week of a month: "November isn't closed yet. **Finish it**" joins
  the things that need you.
- Only unusual spending is surfaced as notable — a paycheck or a card
  payment is never called "a large purchase".
- No budget yet: "Let's see what a normal month looks like for you." and
  one button, **Start**.

### 9.2 Review

One purchase at a time, asked as a question:

```
Back                          2 to sort

Yesterday on the Everyday Visa
Fresh Fields Market, $64.20

What was it for?
Groceries
  You've filed this shop here 14 times.
──────────────────────────────
Dining out
──────────────────────────────
Kids
──────────────────────────────
Something else

I just moved money        Not now
```

- Up to three likely categories as full-width tap rows, best first, each
  with its reason ("You've filed this shop here 14 times."). Then
  **Something else**, **I just moved money**, **Not now**.
- One tap files it and brings the next. **Undo** shows for eight seconds
  after each answer. Bulk accept, where offered, takes only high-confidence
  suggestions and is one action with one Undo.
- Swipe right picks the first answer; swipe left means not now. Every swipe
  has a button. Swiping is off when there is no good guess.
- After the second matching choice, ask once: "Always put Fresh Fields
  Market under Groceries?" **Always** · **Just this time**.
- **Something else** opens the category list; at its end: Split it, Paid
  from a goal, Ask partner, Add a note, Leave out of the budget. A note
  never clears an item.
- **Ask partner** moves the item to their list with your question; yours
  says "Waiting for Sam".
- **I just moved money:** if a likely other side exists, show both sides
  and ask "Are these the same money?"
- Many from one shop group together: "Six from Fresh Fields Market, $312
  in all. **All Groceries**" · "One by one".
- When finished: "Everything is sorted." If something went over, offer the
  fix there.

### 9.3 Budget

```
December                          ‹ ›
Every dollar has a place.

Everyday                      $385 left
═══════════════════════════════════
Not sorted yet                    $64
Groceries      $288 left       $800
Dining out     $41 over        $350

Bills                           2 to go
═══════════════════════════════════
✓ Rent              Paid     $2,400
  Phone           Friday       $90

Now and then
═══════════════════════════════════
Travel                         $250
$1,150 put by              a month

Saving
═══════════════════════════════════
House fund                   $1,000
$1,000 still to set aside

Income   Paycheck plan   Reports
```

- The line under the month is a sentence: "Every dollar has a place.", or
  "$640 doesn't have a place yet." (opens **Assign money**), or "You've
  planned $120 more than you expect to earn."
- Rows follow their kind (§7): everyday rows get the pace bar; bills show
  ✓ Paid or the due day; now-and-then rows show what is put by; saving
  rows show what is still to set aside. Tap a **name** to open the category
  page; tap an **amount** to change it (the underline shows it can change).
- "Not sorted yet" is a row in Everyday, so group totals add up.
- Order: largest first; the household can switch to their own order
  (drag, with up/down buttons for keyboard users).
- Spending with no budget sits in its group: "Pets, $38 so far. **Give it
  a budget**". Search appears only with more than 15 categories.
- Wide screens: Bills, Now and then, and Saving move to a second column.
- Past months can be read; changing one needs **Change this past month**
  first.
- A bill counts as paid when a payment matched it, even if it came in
  lower than planned.

**Change an amount (sheet):** "How much for December?", the amount,
"You've spent $512 so far.", then **Just December** or **December and
every month after**, plus shortcuts "Same as last month, $790" and "Your
usual, $812". Saving shows "Groceries is now $850 · **Undo**".

**Assign money (sheet):** starts from the unassigned money itself —
"$640 doesn't have a place yet." — lists what is still short with **Add**
beside each, then "Put the rest in House fund", "Do what we did last
month", "Go by our usual spending". Every option previews before and after
before saving; the whole change is one Undo.

**Cover overspending (sheet):** "Dining out went $41 over. Where should it
come from?" Suggest the everyday category with the most left that is not
spending fast; allow taking a bit from each. Never suggest bills or goals
(they sit under "More choices", with "This lowers House fund this month").
One tap moves it: "Moved $41 from Groceries" with **Undo**; both rows
update at once; one activity-log entry.

**Category page:** opens with a sentence — "$288 left for groceries, about
$32 a day." Then the pace bar, **Change budget** and **Move budget**, a
12-month bar chart with a line at the budget (tap a bar for that month;
split parts are included so the list adds up to the total), then this
month's transactions. In ⋯: Rename, Change kind, Rollover, History,
Archive. Now-and-then categories show "$1,150 put by", the next expected
date, and the amount needed per month. Rollover is one switch — "Carry
what's left into next month" — and resetting it says plainly what changes
this month. Archive hides a category from new choices and keeps its past;
never delete a category with history. Renaming or merging a category
carries its rules, learned shops and bills with it.

**Bills** (from Budget): List and Calendar views.

```
December           $2,540 of $2,630
Due soon
  Phone      Fri 25          $90
Paid
  Rent       Dec 1        $2,400 ✓
Is this a bill?
  Stream Box  monthly $15.99
  [It's a bill]  Not a bill
```

- Detected bills are shown for the household to confirm or ignore
  ("Is this a bill?").
- Paid is set by a matching transaction (same merchant, within five days
  and 15% of the amount) or marked by hand. A bill paid late is next due
  next month, on its usual day.
- Alerts: price went up, due in three days, expected but not seen, two
  charges in one month.
- Bill sheet: amount, due day, account, category, price history, **Stop
  tracking**. Calendar: a dot per bill, a triangle per payday; tap a day
  for its list.

**Paycheck plan** (from Budget): paydays and due bills laid out by date so
the household can see the low point of the cash balance before it happens.

### 9.4 Transactions

```
Search                            [+]
December   Any account   Any category
Two to sort                      Start
Today, Dec 23
  Corner Coffee              −$5.40
  Dining out · Visa
Yesterday
  Payroll                  +$2,795.00
  Income · Checking
```

- Month switcher, search across every month, and filters by account and
  category live on this screen. Search also covers note, tag and amount
  (`>100`, `50-80`).
- Rows grouped by day with people-words for the day. Money in shows `+`
  and cents.
- Tap the row for the transaction page; tap the category for the picker.
  Nothing else in the row is a target.
- Pending rows are lighter, with the word "Pending". They count, and
  update in place when they post. A pending charge that never posts is
  eventually asked about in Review: "Did this go through?"
- Transfers show as one row, "Checking → Savings", not two.
- Split purchases show once, with their parts beneath; tapping opens the
  original.
- Select mode (⋯ or press-and-hold): Categorize, Tag, Hide, Mark reviewed;
  the bar shows count and total.
- **[+]** offers Add transaction and Import file. Filters show totals in
  and out for the current filter.

**Transaction page:** merchant, amount, date, account at the top; then
rows to tap: **Category**, **Tags**, **Note**, **Goal**. Then **Split**,
**Always file this merchant as…**, and ⋯ with Hide, It's a transfer, It's
a bill, Delete (manual entries only). At the bottom, why it is here: "From
your bank: FRESH FIELDS #221" and "Filed by a rule: Fresh Fields →
Groceries. **Edit rule**".

**Split:** rows of category, amount and note; the last row fills with what
is left; "Left to split: $12.40" stays visible and **Save** works only at
$0. Shortcuts: **Split evenly**, **By percent**, **Use last split**. The
original note is kept.

**Add transaction:** amount first, then merchant (with past names),
category (filled from history), account (last used), date (today, in the
household's own time zone). A **Spent / Received** switch. **Save and add
another**. The form starts empty each time; aim for under 10 seconds.

**Import:** Choose file → Choose account → Check → Import → Done. Check
shows the first rows as they will be saved, the opening and closing
balance with the difference, and one question: "Are these purchases?
Corner Coffee −$5.40" with a **Flip signs** button — worded "This bank
shows purchases as negative numbers, so we flip them". Imports file rows
by the same rules as bank sync, including the household's own rules. Then
counts: "42 new, 3 already here, 2 need a look", and "Matches the closing
balance ✓" or the difference. After: "Added 42 · **Undo import**".

### 9.5 Goals

```
You're putting $1,150 a month
toward two things.

(family photo)
The house
$18,000 of $60,000
On track for June 2030

Vacation
$1,200 of $3,000
$150 a month short of June

Paying off
Car loan               $8,400 left

Joint Savings has $400 less than
your goals count on.  Sort it out

[ Save for something new ]
```

- Progress always equals what the user can add up in History.
- A goal may carry a photo the family chooses. With no photo, show just
  the name — never a stock picture or an empty box.
- **Sort it out** shows the account balance, each goal's share, and lets
  the user lower one or more.
- Finished goals move to a "Done" group with the date. Goals can be
  finished or archived from the goal page.

**Goal page:**

```
Back                              ⋯
(family photo)
$18,000 saved for the house.
$1,000 a month gets you there
by June 2030.
▁▁▂▂▃▃▄▄▅▅▆▆▇   (saved, by month)
[ Add money ]    Use money
Where the money is
  Joint Savings            $18,000
History
  Dec 15  From Checking    +$1,000
  Nov 15  From Checking    +$1,000
```

- **New goal**, four steps: "What are you saving for?", "How much, and by
  when?", "Where will the money sit?", "How much each month?" — the needed
  monthly amount shows as they type.
- **Where the money is:** "This whole account" or "Part of an account",
  and a goal can sit in more than one account. Editing a goal never
  silently changes where its money is.
- **Add money:** amount and the account it is in, showing "$2,200 free in
  Checking". Recent transfers are offered first: "Count the $1,000
  transfer from Dec 15" — including transfers from the past.
- **Use money:** "Spend it on this goal" (choose a purchase — searchable,
  not just the last few; the money leaves the goal's own account, whatever
  card paid) or "Take it back" (returns it to the account's free money).
- Tap a history row to edit or undo it; undoing goal money restores the
  budget, the transfer, and the progress.
- Behind: say how much, and offer two fixes — "Add $150 a month" or "Move
  the date to December 2027".
- **Debt goals** show what is left to pay, payments made, and the payoff
  date at the current pace.

### 9.6 Accounts

```
Altogether, you have $147,760.
Up $1,850 this month.
(12-month net worth line, no box or grid)
Cash                        $21,000
  Checking                   $2,200
  Joint Savings             $18,800
  Your goals count on $400 more
Cards                      −$1,240
Investments                $128,000
  Not updated since Dec 19
  Reconnect
+ Add account
```

- One net worth figure, the same everywhere it appears. A 12-month net
  worth chart sits at the top; tap the line to see a date; gaps are marked
  instead of drawn through.
- Accounts group as Cash, Cards, Investments. An account can be left out
  of net worth, and out of the budget, from its page.
- Manual accounts get "Update balance" right in the row.
- A second currency shows only if an account uses one, with the rate and
  its date.

**Account page:** balance and date, balance history, transactions, and
**Import**. In ⋯: Rename, Update balance, Leave out of budget, Leave out
of net worth, Reconnect, Close account.

### 9.7 Reports

Four reports, each answering one question. The period is picked once, for
all of them. Reports always agree with Budget and Home for the same month,
because all three share one calculation.

| Report | Question | Form |
| --- | --- | --- |
| Spending | Where does the money go? | Sorted bars by category, with change from last period. Switch to merchants |
| Cash flow | Do we spend less than we earn? | Monthly bars, in and out, with a net line and savings rate |
| Trends | Is this category growing? | 12-month bars for one category or merchant |
| Year | How does this year compare to plan? | Table: planned, spent, left, per category |

Tapping any bar opens the transactions behind it. Each report has
**Download CSV**.

### 9.8 Close month

Five steps, about five minutes. Progress is saved, and the screen
remembers where the user stopped and which months are closed.

1. **Finish review:** items left for that month.
2. **Check accounts:** compare balances, and fix gaps.
3. **Settle overspending:** cover each one, or accept it.
4. **Decide leftovers:** keep in the category, add to a goal, or start
   fresh.
5. **Plan the new month:** start from last month. Show bills that changed
   and events ahead.

Ends with a short summary: earned, spent, saved, and the three biggest
changes. Later edits to a closed month are allowed, but show "This changes
November".

### 9.9 Settings

Categories · Rules · Household · Connections · Currency and time zone ·
Backup and restore · Activity log · Hide amounts · Google Sheets · Send
feedback · Delete my data. Also: the interface switch (see §10), Start
next year, and Disconnect.

- **Categories:** grouped by kind. Drag to reorder. Merge two categories,
  with a preview of what moves; the monthly amount set here is the amount
  the budget uses.
- **Rules:** written as sentences — "When merchant contains *Fresh
  Fields*, file as Groceries". Each shows how many it matched and has a
  **Test** button. Yours first, then "Learned from you" (the shops the app
  files automatically). Renames and merges carry rules, learned shops and
  bills along.
- **Activity log:** who did what, when — each change shows the name of the
  person who made it, with **Undo** where possible.
- **Household:** each person's name and color, and who can see the app.
- **Backup and restore:** a backup covers everything — purchases, goals,
  accounts, categories, rules and the plan — and restoring it into an
  empty budget reproduces the same totals.
- **Start next year:** copies this year's plan and income into the new
  year — names and monthly amounts only, one-off changes and notes left
  behind, every line linked so January amounts can be edited — and leaves
  this year's rollover exactly as it is. A started year can be removed
  while it is still unedited.
- **Access:** the app answers only signed-in people it knows. A caller
  with no identity gets no data.

### 9.10 First run

1. **Welcome:** "Explore with sample data" or "Set up mine".
2. **Connect Google.** Say exactly what the app can and cannot see.
3. **Basics:** currency, time zone, who shares this budget.
4. **First account:** import a CSV, link a bank, or type a balance.
5. **Sort the top 10 merchants.** One tap each.
6. **Suggested budget** from the past three months. Edit it, or accept.
7. **First goal**, or skip.

Every step can be skipped and finished later. Sample data is clearly
invented, labeled "Sample" on every screen, and removed completely by one
action.

### 9.11 Home Screen widget

Small: "$385 left for everyday things" and "about $43 a day". Medium adds
the month strip and how many items need sorting. It uses the same
calculation as the app. When **Hide amounts** is on, show only the strip,
with every bar the same height.

### 9.12 Something didn't save (sheet)

```
1 change didn't save
Groceries budget, $850
Sam changed it to $900 in the
Sheet at 3:12 PM.
[ Keep $900 ]     [ Use $850 ]
```

For a connection problem: "We'll keep trying" and **Try now**. Never a raw
error message.

---

## 10. The classic interface

The previous thirteen-tab interface (Overview · Income · Expense Budget ·
Goals · Transactions · Merchants · Accounts · Net Worth · Categories ·
Recurring · Review · Rules · Charts) remains available behind a switch in
Settings ("Interface: Classic"). It reads the same data through the same
calculation. The five-tab interface in this document is the design
direction; new design work targets it.

---

## 11. States every screen needs

| State | Rule |
| --- | --- |
| Loading | Show the last saved data at once. Skeletons only on the first load |
| Empty | One sentence and one button |
| Out of date | Keep showing data, with its date |
| Failed | Say what failed, what is safe, and what to do |
| Offline | Allow edits, queue them, and show "Saving when online" |
| Partial | Name what is missing: "Not counting Visa, last updated Dec 19" |

If loading fails, the screen never sits on a spinner forever: it shows the
last saved data, or says it failed with **Try again**.

## 12. Accessibility

- Touch targets at least 44 × 44 px, 8 px between separate actions.
- Text 4.5:1 contrast; bars and icons 3:1.
- Every status has words, not only color.
- Everything works by keyboard, with a visible focus ring. Escape closes
  sheets and returns focus.
- Every swipe has a button; every drag has up and down buttons.
- Screen readers hear sentences ("Groceries, 288 dollars left of 800, on
  pace"); bars are hidden from them.
- Works at 200% text size and 320 px wide, no sideways scrolling.
- Charts have a table view.

## 13. Design DON'Ts — before calling any screen finished

The habits that make a screen look machine-made, and what to do instead:

| The habit | Do this instead |
| --- | --- |
| Everything inside rounded, bordered cards | Content on the open page; group with a heading, a line and space |
| A grid of small boxes, each with a label and a big number | One sentence with the number in it |
| Every list row the same shape | Let the kind of money decide the shape (§7) |
| Pill buttons, soft shadows, gradients, glass effects | Solid 8 px buttons; underlined words; no shadows; the highlighter is the only gradient |
| A colored icon beside every heading | Words. Icons only in the main bar |
| Emoji as decoration, or sparkle icons for "AI" | None. People may choose an emoji for their own category |
| Purple-to-blue, or beige with a serif font | The plum-and-marigold palette in §2 |
| Everything centered | Align left |
| Tiny capital-letter labels above headings | Drop them. The heading is enough |
| "A · B · C" strings | Write it out: "Yesterday on the Everyday Visa" |
| "Great job!", "Oops!", "Let's get started!" | State what happened. Be warm by being useful |
| "AI insights" panels | Put the useful fact where it applies |
| Fake, tidy sample data | Test with real lengths, odd amounts, and empty and overloaded months |
| Things fading in as you scroll | Movement only answers a tap |

Then answer these five questions honestly, with a screenshot at 375 px and
real-looking data:

1. Cover the app's name. Could this be any finance app? If yes, it is not
   done.
2. Read every word aloud. Would you say it to your partner?
3. Is anything in a box that does not need one? Remove the box.
4. Do two sections look the same but mean different things? Change one.
5. Remove one thing. Is the screen better? Leave it out.
