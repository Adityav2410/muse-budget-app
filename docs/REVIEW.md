# Review of the code

What was checked, what was found and where it stands. New findings are added on top of
their table. A fault that could harm someone who runs the app is reported as described in
[SECURITY.md](../SECURITY.md), and written here after it is fixed.

## Security

| # | Found | Weight | State |
| --- | --- | --- | --- |
| X1 | The Python engine wrote text to the sheet so that `=…` could run as a formula | High | Fixed, #8 |
| X2 | The first connection of a sheet needed no identity | Medium | Fixed, #8 |
| X3 | The daily message gave shop names and amounts to a caller without an identity | Medium | Fixed, #8 |
| X4 | The start-up call gave the waiting list to such a caller | Low | Fixed, #8 |
| X5 | A sheet id was in a database step | Low | Removed, #2; still in the history. A new public repository starts without it |

Checked and fine: all 77 actions check who is asking; six may run without an identity and
return only counts, times or a mark. View access can't change anything. The app writes
plain values. The sheet id never leaves the server except to its owner. Files, words and
passwords from PDFs are not stored or logged.

## Saving and sums

| # | Found | State |
| --- | --- | --- |
| Y1 | Every tap waited one to two seconds for Google | Fixed, #2 |
| Y2 | A second quick edit of the same record failed | Fixed, #2 |
| Y3 | A purchase added a moment ago couldn't be edited | Fixed, #2 |
| Y4 | A new category never got a line in the plan | Fixed, #2 |
| Y5 | A new household started with an invented income | Fixed, #2 |
| Y6 | The Planner counted retirement twice and dropped a second account of the same name | Fixed, #2 |
| Y7 | A statement with doubles was recorded as not adding up | Fixed, #3 |
| Y8 | Dates could be a day early east of Greenwich | Fixed, #5 |
| Y9 | Rules made in the app never touched new bank purchases | Fixed, #6 |
| Y10 | The payslip form saved lines while its menu said nothing was chosen | Fixed, #7 |

## Bank feed (the Python engine)

| # | Found | State |
| --- | --- | --- |
| Z1 | It never tells the app that new purchases arrived, so they wait for a full refresh | Open: moves into the app |
| Z2 | It was written for an older layout with two sheets; a new household doesn't get it | Open: moves into the app |
| Z3 | It rewrites whole tables, which can undo what the app just saved | Open: moves into the app |
| Z4 | It doesn't handle a pending purchase that changes when it becomes final | Open: moves into the app |

## Looked at, still to improve

- `actions.ts` has about 9,000 lines and should be split by topic.
- `getData` sends every purchase on each read. Fine for a few years of data; measure with
  20,000 purchases.
- Not measured on the platform yet: setup time, memory, the largest request.
