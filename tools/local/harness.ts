// Runs the app's real server actions against a throw-away database and the
// in-memory sheet. Used by the dev server and by the saving tests.
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeSheets } from "./fake-sheets";

export async function makeHarness(appDir: string, viewer: unknown = { source: "owner", role: "edit" }) {
  const sqlite = new Database(":memory:");
  const dir = join(appDir, "drizzle");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  const { Actions } = await import(join(appDir, "server/src/actions.ts"));
  const schema = await import(join(appDir, "server/src/schema.ts"));
  const db = drizzle(sqlite, { schema });
  const sheets = new FakeSheets();
  const state = { invalidations: 0 };
  const ctx = {
    viewer,
    db: () => db,
    executePrivileged: async (contract: { contractName: string; request: { parse(x: unknown): unknown }; response: { parse(x: unknown): unknown } }, args: unknown) =>
      contract.response.parse(await sheets.call(contract.contractName, contract.request.parse(args))),
    invalidateQueries: () => { state.invalidations++; },
  };
  const run = async (action: string, args: unknown = {}, asViewer: unknown = ctx.viewer) => {
    const def = Actions[action];
    if (!def) throw new Error(`No action called ${action}`);
    const out = await def.handler({ ...ctx, viewer: asViewer }, def.request.parse(args));
    return def.response.parse(out);
  };
  return { run, sheets, sqlite, db, state, Actions, schema };
}
