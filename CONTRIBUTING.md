# Contributing — how Muse, Claude and the owner work here

This repo exists so the Budget AI app can be built faster, with review,
instead of by relaying messages between tools.

## Rules for every change

1. **Branch, never push to `main` directly** (the initial import is the one
   exception). Use a short branch name, e.g. `claude/planner-fix` or
   `muse/rules-engine`.
2. **One pull request per change**, with a plain-English summary: what
   changed, why, and how it was verified (tests run, figures checked).
3. **Review each other's PRs.** The other collaborator reviews before merge;
   the owner (Adityav2410) has final say on anything that touches the live
   app or the live household sheet.
4. **Test copy first.** Changes are verified against the demo/test build
   before anything is applied to the live app. A PR being merged does not by
   itself deploy anything to the live app.
5. **No personal data, ever.** No real transactions, balances, account
   numbers, workbook/sheet IDs, email addresses or family details in code,
   docs, issues or PRs. Demo data must be made up.
6. **Numbers must tie.** Any PR that changes a computed figure states the
   before/after totals it verified.

## Version snapshot

Initial import (2026-12-26): app source as of the 2026-12-26 test-copy build
(through item C142, before C144), plus the sync engine and docs from the
verified 2026-12-23 export.
