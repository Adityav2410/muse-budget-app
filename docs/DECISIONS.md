# Decisions and requests

Why things are the way they are. The newest is on top. A request from a chat gets a line
here, and its feature in [SPEC.md](SPEC.md), before it is built. "C" numbers are the
items in the shared planning document.

| Date | Decision or request | Where |
| --- | --- | --- |
| 2026-12-26 | Every new idea goes into the specification first; one to-do file | this file, CONTRIBUTING |
| 2026-12-26 | The bank feed moves from the Python engine into the app, so a new household gets it too and there is one rule function | Architecture 7 |
| 2026-12-26 | A demo or a real budget follows from the space's name; one code for both | Architecture 9 |
| 2026-12-26 | Claude and Muse approve each other's pull requests; an approved one merges by itself; the owner doesn't review code | CONTRIBUTING |
| 2026-12-26 | GitHub first. A space is built only after BATCH READY, to save tokens | CONTRIBUTING |
| 2026-12-26 | MIT licence | LICENSE |
| 2026-12-26 | PDFs are opened by the app's server: the library is larger than the whole app and the build can't load it later | Architecture 6 |
| 2026-12-26 | Statements: every kind of file ends in one balance check (C144, C147) | S1 to S6 |
| 2026-12-26 | No "Ask Muse" button: an app can't open the chat (C145) | M6 |
| 2026-12-26 | Category groups beside types; a starting set based on what households really use (C141) | B5, U5 |
| 2026-12-26 | Extra paycheck separate or evened out is the person's choice in Paycheck setup (C139) | I2 |
| 2026-12-26 | Planner like a spreadsheet, for budget and income, with percentages (C134, C138) | P1 to P7 |
| 2026-12-26 | Recurring charges have a frequency (C135); automatic and one-off items in one category (C131) | C2, B8 |
| 2026-12-26 | Things owned with dated values; accounts with only a balance; net worth over the years (C133) | A2, A3, N2 |
| 2026-12-26 | Exact numbers on every chart (C130) | N3 |
| 2026-12-26 | "Bills" was unclear: the page is Recurring, the type is Monthly bills (C129) | section 3 |
| 2026-12-26 | Swipe between pages on a phone, with no sliding effect (C125, C128) | U7 |
| 2026-12-25 | A flexible rule builder; order decides (C111 to C116) | R1 to R7 |
| 2026-12-25 | Any country and currency; country rules are data files (C103 to C107) | U1, I3 |
| 2026-12-25 | 401(k), Roth and HSA count as income and as saving (C102) | I4 |
| 2026-12-25 | Annual and Non-monthly become one type, "Non-Monthly/Annual" (C78) | section 3 |
| 2026-12-25 | Items inside a category instead of more categories (C33 to C43) | B6 |
| 2026-12-22 | The Google Sheet is the record; the app's database is a fast copy that can be rebuilt | Architecture 2 |

## Turned down for now

| Idea | Reason |
| --- | --- |
| Our own server or database service | Costs money, and the data would leave the household |
| Counting users from inside the app | It would send something about people; the platform's own counts are enough |
| Letting the chat write to the sheet directly | No undo, no log, no checks |
