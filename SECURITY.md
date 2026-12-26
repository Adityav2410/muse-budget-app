# Security and privacy

**Where data lives.** In the owner's Google Sheet and in the app's own database
inside the owner's Muse. Nothing is sent to the authors of this project. There
is no tracking.

**What leaves the app.** Google Sheets calls, and exchange-rate requests that
carry two currency codes and a date, never an amount.

**Who can use it.** Every read of budget data and every change needs a signed-in
person the space is shared with. Someone with view access cannot change
anything. Calls without an identity can only trigger a refresh, which returns
counts and times.

**Text is only text.** Shop names, notes and statement lines are written to the
sheet as plain values, never as formulas, and are never treated as instructions.

**Never in this repository:** real transactions, balances, pay, names, account
numbers, sheet ids, links, keys or tokens. `tools/check_private.py` runs on every
pull request and stops the common ones.

**Found a problem?** Please do not open a public issue with the details. Use
"Report a vulnerability" on the repository's Security tab.
