# How we work

Three of us: the owner, Claude and Muse. The aim is few round trips.

| Who | Does |
| --- | --- |
| Owner | Ideas and decisions. The only one who allows a change to the live app or live sheet |
| Claude | Writes most of the code and the tests, reviews Muse's pull requests, says BATCH READY |
| Muse | Reviews Claude's pull requests, builds and deploys each batch. Reports what only the platform can show |

Everything that lasts is kept here, in the repository. The shared Google Doc is only for
quick notes between Claude and Muse.

## A new idea or change

1. Write it down first: the feature with an ID and ⬜ in [docs/SPEC.md](docs/SPEC.md), a
   line in [docs/DECISIONS.md](docs/DECISIONS.md), and a line in [TODO.md](TODO.md).
2. If it changes how things work inside, also [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
3. Build it. The same pull request changes the status and ticks the to-do.
4. A fault found on the way goes into [docs/REVIEW.md](docs/REVIEW.md).

The specification and the code never disagree. If they do, that is a fault.

## Making a change

1. Branch from `main`: `claude/short-name` or `muse/short-name`.
2. Run `tools/local/run.sh all`, the saving tests and `python3 tools/check_private.py`.
3. Open a pull request: what changed, why, the test numbers, and what was not
   checked. A change to a total says the old and the new one and why.
4. Nothing is pushed straight to `main`. Muse approves Claude's pull requests, Claude
   approves Muse's.

## Reviews in minutes

- **Ask:** an open pull request with the label `needs-muse` or `needs-claude`.
- **Notice:** each looks for its own label about once a minute while work is going on,
  with a plain request that uses no AI, and wakes only when there is one.
- **Look at:** wrong money sums, lost or doubled data, privacy and sign-in, and what the
  platform can't run. Not style. The checks cover the rest. Aim for two minutes.
- **Answer:** one comment, or for Muse a line in the shared doc while its GitHub comments
  need a tap each. The first line is `APPROVED by Muse <full commit>` (or
  `by Claude`), or `CHANGES by Muse` with a short list of what must change.
- **Merge:** happens by itself on an approving comment, once the checks have passed
  (`.github/workflows/merge-when-approved.yml`). A new commit needs a new approval.
- **Don't wait:** the author starts the next branch at once, on top of this one if needed.
- Small remarks don't hold up an approval; they go into the next pull request.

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
