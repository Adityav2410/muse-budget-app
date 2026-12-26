# How we work

Three of us: the owner, Claude and Muse. The aim is few round trips.

| Who | Does |
| --- | --- |
| Owner | Ideas and decisions. The only one who allows a change to the live app or live sheet |
| Claude | Writes most of the code and the tests, in pull requests |
| Muse | Checks each batch, builds and deploys. Reports what only the platform can show |

Product decisions are kept in the shared Google Doc. Code, reviews and faults are
kept here.

## Making a change

1. Branch from `main`: `claude/short-name` or `muse/short-name`.
2. Run `tools/local/run.sh all`, the saving tests and `python3 tools/check_private.py`.
3. Open a pull request: what changed, why, the test numbers, and what was not
   checked. A change to a total says the old and the new one and why.
4. Nothing is pushed or merged straight to `main`, by either of us. Every change is a
   pull request. Claude reviews Muse's pull requests.

Work does not need to be perfect in every step, but `main` always passes its tests.

## Deploying: rarely

A build in Muse costs a lot. All work happens on GitHub first: code is pushed before
any space is built, and a space is never rebuilt to try something. Changes are collected, and Muse builds only after a
note **BATCH READY** with a commit. Then:

1. Take exactly that commit. Run the database steps, type checks and tests.
2. Build the test copy once and report the commit.
3. If something fails, report it and stop. Do not fix it only in the Muse copy.

A merge never changes the live app.

## Never in the repository

Real transactions, balances, pay, names, account numbers, sheet ids or links,
keys, tokens, e-mail addresses. Made-up examples only, in code, tests, issues and
pull requests.

## Style

- Calculations go in the pure modules with a test, not in a screen file.
- Each fact is stored in one place.
- Text in the app is short and plain, in sentence case.
- Columns and tabs in the sheet are only added, never renamed or removed.
- A database step is never edited after it has been deployed.
