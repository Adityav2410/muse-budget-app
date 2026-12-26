# Local kit

Runs the app without Muse and without Google. It copies `app/` to `.local/`, adds a
small stand-in for Muse's library (`sdk/`) and an in-memory sheet
(`fake-sheets.ts`). Nothing here is deployed.

- `run.sh serve` opens the demo on http://localhost:4600
- `run.sh types`, `run.sh test`, `run.sh all`
- `LOCAL_SAVE=1 run.sh bun test tools/local` runs `saving.test.ts` with the demo
  switched off, so changes really go through the waiting list to the sheet

The real library also puts length limits on form fields; the stand-in does not.
