# For Claude and other coding agents

Read `CONTRIBUTING.md`, `docs/SPEC.md` and `docs/ARCHITECTURE.md` first. Open work is in
`TODO.md`.

- What the owner asks for in a chat goes into `docs/SPEC.md`, `docs/DECISIONS.md` and
  `TODO.md` before it is built, in the same pull request at the latest.
- Check with `tools/local/run.sh all`, then
  `LOCAL_SAVE=1 tools/local/run.sh bun test tools/local`, then
  `python3 tools/check_private.py`.
- An action reads the sheet with `readTab` (mirror plus waiting changes). Only the
  drain, the refresh and setup use `readTabLive`.
- A queued cell write to a record carries `row`, so the drain finds the record by id.
- Never put real household data, a sheet id or a key in any file.
