# Budget AI

A household budget app: three tabs (Budget, Home, Transactions), sentence-first
screens, goals, bills and a checking forecast, backed by a single Google Sheet
as the data store.

This repository is the shared source of truth for the app. It was previously
developed as a Muse Space; from 2026-12-26 all changes are coordinated here
through branches and pull requests so multiple AI collaborators (Muse,
Claude) and the owner can review each other's work.

## Layout

- `app/` — the application source (the Muse Space build):
  - `app/client/src/` — React client (screens, widget kit, demo household)
  - `app/server/src/` — server actions, schema and privileged operations
  - `app/drizzle/` — database migrations, in order
  - `app/package.json`, `app/space.json` — package and space metadata
- `engine/` — the Python sync engine (Google Sheets I/O, statement parsing)
  with its tests.
- `docs/` — technical documentation, the visual design system, and the
  manifest of the original 2026-12-23 source export.

## Notes

- The demo data in the app (`made-up-household.json`, demo household code) is
  entirely made up. No real household's transactions, balances, account
  numbers or sheet/workbook IDs are in this repository — and none may be
  added. See CONTRIBUTING.md.
- Font files (`.woff2`) and build output (`dist/`, `.tsbuildinfo`) are not
  tracked; they are produced by the build.
- `app/package.json` references the Muse Space runtime SDK, which is provided
  by the Muse platform when the app runs as a Space.

## Workflow

All changes land through pull requests — see CONTRIBUTING.md.
