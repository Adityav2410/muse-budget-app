# For Claude and other coding agents

Read `CONTRIBUTING.md` and `docs/ARCHITECTURE.md` first; `docs/SPEC.md` has the
rules for the numbers.

- Check with `tools/local/run.sh all`, then
  `LOCAL_SAVE=1 tools/local/run.sh bun test tools/local`, then
  `python3 tools/check_private.py`.
- An action reads the sheet with `readTab` (mirror plus waiting changes). Only the
  drain, the refresh and setup use `readTabLive`.
- A queued cell write to a record carries `row`, so the drain finds the record by id.
- Never put real household data, a sheet id or a key in any file.
