// Budget v2 server actions.
//
// Sheets is the record; this server keeps a local snapshot for millisecond
// reads and a durable outbox for writes (design §14). Every read and action
// first checks the caller is a viewer of this space and refuses by default
// otherwise (guide X2). Amounts cross the client boundary as whole cents;
// the snapshot stores dollars exactly as the Sheets hold them.
//
// One category-change path (guide §3.1): `categorize` sets category +
// category_id together, clears needs_review, sets exclude_from_reports from
// the category, sets reviewed=Yes and confirmed_by. A note-only change never
// resolves a review item (C8). Rows are found by ID before writing, never by
// remembered position (A3); rows are never deleted, only marked deleted_at.

import {
  defineAction,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { privileged } from "@space/privileged";
import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import * as schema from "./schema";
import { DEMO_MODE, DEMO_MESSAGE, assertNotDemo, buildDemoData, demoCloseMonthProblems, demoDailyMessage, demoToday } from "./demo";
// The item-list rules live once, in the client's pure calc module (the
// same functions the screens and the checks use): month splits, the
// total rules, the yearly schedule. The server applies them to the
// snapshot and the sheet rows; it does not re-derive them.
import {
  applyItemRemove, applyItemSave, itemsTotalCents, itemsYearlyTotalCents, totalAfterItemChange, totalGuardError,
  type Item as CalcItem,
} from "../../client/src/items";
// The rhythm rules live once, in the client's pure module (C135): the
// same parse/step functions decide the next due date here.
import { addDaysTo, parseRhythm, rhythmDueDay, stepAfter } from "../../client/src/rhythm";
import { checkBalance, matchBooked, readCsv, readOfx } from "../../client/src/statement";
// The rule engine lives once, in the client's pure module (C116): the
// same applyRules decides for the statement import here, the save-time
// preview, Review and "Why this category?" — the preview is the truth.
import {
  applyRules, defFromRow, last4InText, normText, parseStoredRule, ruleSentence,
  type RuleContext, type RuleDef, type RuleNames, type RulePurchase,
} from "../../client/src/rules";
// Category groups (C141) resolve once, in the client's groups module:
// the same stored-group → default-name → type-home steps decide here.
import { DEFAULT_GROUPS, parseGroupsSetting, resolveGroupId, serializeGroups, type GroupDef } from "../../client/src/groups";

function dbOf(ctx: Ctx) {
  return ctx.db<typeof schema>();
}
type Db = ReturnType<typeof dbOf>;
type CellValue = string | number;
type Wb = "ledger" | "plan";
/** A record's id column (1-based) and its id. */
interface RowRef { col: number; id: string }
/** One cell range to put back on Undo; `row` as in SheetOp. */
interface UndoCell { wb: Wb; range: string; values: CellValue[][]; row?: RowRef }

/** One primitive Sheets write inside a queued action. `set` may carry a
 *  guard: the cells it expects to find, compared numerically when both
 *  sides look numeric (C10), so a partner's or the Sheet's own newer value
 *  is never silently overwritten. */
type SetOp = Extract<SheetOp, { kind: "set" }>;
type SheetOp =
  | {
      kind: "set"; wb: Wb; range: string; values: CellValue[][];
      guard?: { range: string; expect: CellValue[] };
      /** Which record this row is. A queued write may wait, and rows can
       *  move meanwhile (a sort, a deleted row, someone else's insert), so
       *  the row is found again by this id at the moment of writing. */
      row?: RowRef;
      /** With `row`: quietly skip when the record is not in the sheet. */
      optional?: boolean;
    }
  | { kind: "append"; wb: Wb; range: string; values: CellValue[][]; keyCols: number };

const PRIVILEGED = [
  privileged.readSheetValues,
  privileged.batchGetSheetValues,
  privileged.updateSheetValues,
  privileged.batchUpdateSheetValues,
  privileged.appendSheetValues,
  privileged.clearSheetValues,
  privileged.readSpreadsheetMeta,
  privileged.duplicateSheet,
  privileged.createSheet,
  privileged.deleteSheet,
  privileged.createSpreadsheet,
  privileged.applySpreadsheetRequests,
  privileged.fetchFxRate,
  privileged.fetchFxCurrencies,
];

// ---------------------------------------------------------------------------
// Caller checks (X2) and small helpers
// ---------------------------------------------------------------------------

/**
 * Caller check (guide X2 + second-review Q15), shaped by how this platform
 * actually presents callers: the shell presents a verified viewer for every
 * person on the page — the owner, or a peer the budget is shared with. A
 * caller with NO identity is refused: before this fix it was treated as the
 * owner, so anything that could reach the server without an identity could
 * read the whole budget. The owner's agent keeps its own narrow route: the
 * three refresh/bootstrap actions below expose no budget data (counts and
 * timestamps only) and stay open to identity-less calls, because the
 * scheduled sync jobs invoke them that way. Everything else — every read of
 * budget data and every write — needs a verified viewer. A verified
 * view-only peer is refused writes in requireWriter. Nothing here trusts a
 * caller-supplied identity.
 */
function requireViewer(ctx: Ctx) {
  const viewer = ctx.viewer ?? null;
  if (!viewer) {
    throw new Error("This budget is private. Sign in as someone it is shared with and try again.");
  }
  return viewer;
}

/** The agent's own route (Q15): refresh and bootstrap only, no budget data. */
function requireViewerOrAgent(ctx: Ctx) {
  return ctx.viewer ?? null;
}

function requireWriter(ctx: Ctx) {
  // Demo mode (test copy only): every write refuses, whoever asks — nothing
  // is queued and nothing reaches any Google Sheet while the demo is on.
  assertNotDemo();
  const viewer = requireViewer(ctx);
  if (viewer.source === "peer" && viewer.role === "view") {
    throw new Error("You can look at this budget, but not change it.");
  }
  return viewer;
}

/** Who made a change, for ACTION_LOG and confirmed_by (X10). */
function actorOf(ctx: Ctx): string {
  const viewer = ctx.viewer;
  if (viewer?.source === "peer") return viewer.name ?? "Partner";
  return "Owner";
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

const YES = "Yes";
const NO = "No";
const yes = (v: string) => v.trim().toLowerCase() === "yes" || v.trim() === "1" || v.trim().toLowerCase() === "true";
const num = (v: string | number | null | undefined): number | null => {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = v.replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1");
  if (t === "" || t.startsWith("#")) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const money = (v: string): number => num(v) ?? 0;

/** Frankfurter's currency list as published on 2026-12-26
 *  (https://api.frankfurter.dev/v1/currencies, read that day):
 *  the fallback for getFxCurrencies when the source cannot be
 *  reached, and the floor its live answer is merged over. */
const FRANKFURTER_CURRENCIES: { code: string; name: string }[] = [
  { code: "AUD", name: "Australian Dollar" }, { code: "BRL", name: "Brazilian Real" },
  { code: "CAD", name: "Canadian Dollar" }, { code: "CHF", name: "Swiss Franc" },
  { code: "CNY", name: "Chinese Renminbi Yuan" }, { code: "CZK", name: "Czech Koruna" },
  { code: "DKK", name: "Danish Krone" }, { code: "EUR", name: "Euro" },
  { code: "GBP", name: "British Pound" }, { code: "HKD", name: "Hong Kong Dollar" },
  { code: "HUF", name: "Hungarian Forint" }, { code: "IDR", name: "Indonesian Rupiah" },
  { code: "ILS", name: "Israeli New Shekel" }, { code: "INR", name: "Indian Rupee" },
  { code: "ISK", name: "Icelandic Króna" }, { code: "JPY", name: "Japanese Yen" },
  { code: "KRW", name: "South Korean Won" }, { code: "MXN", name: "Mexican Peso" },
  { code: "MYR", name: "Malaysian Ringgit" }, { code: "NOK", name: "Norwegian Krone" },
  { code: "NZD", name: "New Zealand Dollar" }, { code: "PHP", name: "Philippine Peso" },
  { code: "PLN", name: "Polish Złoty" }, { code: "RON", name: "Romanian Leu" },
  { code: "SEK", name: "Swedish Krona" }, { code: "SGD", name: "Singapore Dollar" },
  { code: "THB", name: "Thai Baht" }, { code: "TRY", name: "Turkish Lira" },
  { code: "USD", name: "United States Dollar" }, { code: "ZAR", name: "South African Rand" },
];

function todayInTz(tz: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function colLetter(index1: number): string {
  let n = index1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Escape a tab title for use in an A1 range. */
const rng = (tab: string, a1: string) => `'${tab.replace(/'/g, "''")}'!${a1}`;

// ---------------------------------------------------------------------------
// TAB MAP — the one place tab names live (final design, Part 2). The single
// workbook's visible tabs have people-friendly names; hidden tabs keep the
// names they already had. Code everywhere uses the logical names on the
// left; the physical names on the right are applied at the Sheets boundary
// (readTab, batchRead, and the op executors), so every range — including
// ranges stored in old undo payloads — is translated on its way out.
// ---------------------------------------------------------------------------
export const TAB_MAP: Record<string, string> = {
  TRANSACTIONS: "Transactions",
  ACCOUNTS: "Accounts",
  GOALS: "Goals",
  GOAL_ENTRIES: "Goal money",
  RULES: "Rules",
  ACTION_LOG: "Changes",
};

/** Logical tab name → the name the tab has in the one workbook. */
function physTab(tab: string): string {
  const mapped = TAB_MAP[tab];
  if (mapped) return mapped;
  const budget = /^(\d{4})_MONTHLY_BUDGET$/.exec(tab);
  if (budget) return `Plan ${budget[1]}`;
  const income = /^(\d{4})_INCOME$/.exec(tab);
  if (income) return `Income ${income[1]}`;
  return tab;
}

/** A tab title found in the workbook → its logical name, or null. */
function logicalTab(title: string): string | null {
  for (const [logical, physical] of Object.entries(TAB_MAP)) if (physical === title) return logical;
  const plan = /^Plan (\d{4})$/.exec(title);
  if (plan) return `${plan[1]}_MONTHLY_BUDGET`;
  const income = /^Income (\d{4})$/.exec(title);
  if (income) return `${income[1]}_INCOME`;
  const nw = /^Net worth (\d{4})$/.exec(title);
  if (nw) return `NET_WORTH_YEAR_${nw[1]}`;
  return null;
}

/** Translates the tab part of an A1 range ('TAB'!A1:B2, TAB!A1, or a bare
 *  tab name) to the physical tab name. Cell parts pass through untouched. */
function physRange(range: string): string {
  const quoted = /^'((?:[^']|'')+)'(?:!(.*))?$/.exec(range);
  if (quoted) {
    const tab = quoted[1]!.replace(/''/g, "'");
    const phys = physTab(tab);
    return quoted[2] != null ? rng(phys, quoted[2]) : phys;
  }
  const bang = range.indexOf("!");
  if (bang > 0) {
    const tab = range.slice(0, bang);
    if (/^[A-Za-z0-9_ ]+$/.test(tab)) return rng(physTab(tab), range.slice(bang + 1));
    return range;
  }
  if (!range.includes(":") && !range.includes("$")) return physTab(range);
  return range;
}

/** The tab a range writes to, in physical terms — for Sync bookkeeping. */
function tabOfRange(range: string): string {
  const quoted = /^'((?:[^']|'')+)'/.exec(range);
  if (quoted) return physTab(quoted[1]!.replace(/''/g, "'"));
  const bang = range.indexOf("!");
  if (bang > 0) return physTab(range.slice(0, bang));
  return physTab(range);
}

// ---------------------------------------------------------------------------
// Deployment config + workbook access
// ---------------------------------------------------------------------------

async function deployment(ctx: Ctx): Promise<{ ledgerId: string; planId: string } | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.deploymentConfig).where(eq(schema.deploymentConfig.id, 1));
  if (!row || !row.ledgerId || !row.planId) return null;
  return { ledgerId: row.ledgerId, planId: row.planId };
}

async function requireDeployment(ctx: Ctx) {
  const dep = await deployment(ctx);
  if (!dep) throw new Error("This budget is not connected to its workbooks yet. Finish setup first.");
  return dep;
}

const wbId = (dep: { ledgerId: string; planId: string }, wb: Wb) => (wb === "ledger" ? dep.ledgerId : dep.planId);

/** Reads a tab from Google now. Only the drain, the refresh and setup need
 *  this; an action uses readTab, which answers at once. */
async function readTabLive(ctx: Ctx, dep: { ledgerId: string; planId: string }, wb: Wb, tab: string, a1 = ""): Promise<string[][]> {
  const { values } = await ctx.executePrivileged(privileged.readSheetValues, {
    spreadsheetId: wbId(dep, wb),
    range: a1 ? rng(physTab(tab), a1) : physTab(tab),
  });
  return values;
}

// ---------------------------------------------------------------------------
// The sheet mirror: each tab's cells as last read or written, kept in the
// app's own database. An action works out its cell changes against
// "mirror + changes still waiting", so a tap never waits for Google, two
// quick edits to one record build on each other, and a record added a moment
// ago can be edited before it has reached the sheet. The drain still checks
// the real cells before it writes, so a partner's change is never lost.
// ---------------------------------------------------------------------------

/** Long logs keep only their header row here; nothing edits their rows by
 *  position. */
const HEADER_ONLY_TABS = new Set(["ACTION_LOG", "BUDGET_HISTORY", "MONTHLY_MERCHANT"]);

async function mirrorPut(db: Db, tab: string, rows: string[][]): Promise<void> {
  const kept = HEADER_ONLY_TABS.has(tab) ? rows.slice(0, 1) : rows;
  const rowsJson = JSON.stringify(kept);
  await db.insert(schema.sheetMirror).values({ tab, rowsJson })
    .onConflictDoUpdate({ target: schema.sheetMirror.tab, set: { rowsJson } });
}

async function mirrorGet(db: Db, tab: string): Promise<string[][] | null> {
  const [row] = await db.select().from(schema.sheetMirror).where(eq(schema.sheetMirror.tab, tab));
  return row ? (JSON.parse(row.rowsJson) as string[][]) : null;
}

async function mirrorDrop(db: Db, tabs?: string[]): Promise<void> {
  if (tabs) await db.delete(schema.sheetMirror).where(inArray(schema.sheetMirror.tab, tabs));
  else await db.delete(schema.sheetMirror);
}

/** The logical name of the tab an op writes to. */
function opTab(op: SheetOp): string {
  const phys = op.kind === "append" ? physTab(op.range) : tabOfRange(op.range);
  return logicalTab(phys) ?? phys;
}

/** "B12:F12" → where it starts. Every queued cell write is a plain A1 block. */
function a1Start(range: string): { col: number; row: number } {
  const a1 = range.slice(range.lastIndexOf("!") + 1);
  const m = /^\$?([A-Z]+)\$?(\d+)/.exec(a1);
  if (!m) throw new Error(`Cannot read the cell range ${range}.`);
  let col = 0;
  for (const c of m[1]!) col = col * 26 + c.charCodeAt(0) - 64;
  return { col, row: Number(m[2]) };
}

/** Moves a one-row range to another row. */
function atRow(range: string, row: number): string {
  const cut = range.lastIndexOf("!") + 1;
  return range.slice(0, cut) + range.slice(cut).replace(/([A-Z]+)\d+/g, `$1${row}`);
}

/** 1-based row holding a record, or 0. */
function rowOf(rows: string[][], ref: RowRef): number {
  for (let i = 1; i < rows.length; i++) if ((rows[i]?.[ref.col - 1] ?? "").trim() === ref.id) return i + 1;
  return 0;
}

/** Applies queued ops to a tab's rows, in order, exactly as the drain will. */
function applyOps(rows: string[][], ops: SheetOp[]): string[][] {
  const out = rows.map((r) => [...r]);
  const text = (v: CellValue | undefined) => String(v ?? "");
  for (const op of ops) {
    if (op.kind === "append") {
      const keyOf = (r: CellValue[]) => r.slice(0, op.keyCols).map((c) => text(c).trim()).join("|");
      const seen = new Set(out.slice(1).map(keyOf));
      for (const r of op.values) if (!seen.has(keyOf(r))) out.push(r.map(text));
      continue;
    }
    const start = a1Start(op.range);
    const first = op.row ? rowOf(out, op.row) : start.row;
    if (!first) continue;
    op.values.forEach((cells, i) => {
      const y = first - 1 + i;
      while (out.length <= y) out.push([]);
      const target = out[y]!;
      cells.forEach((v, j) => {
        const x = start.col - 1 + j;
        while (target.length <= x) target.push("");
        target[x] = text(v);
      });
    });
  }
  return out;
}

/** The changes to one tab that have not reached the sheet yet, oldest first. */
async function waitingOps(db: Db, tab: string): Promise<SheetOp[]> {
  const writes = await db.select().from(schema.pendingWrites).orderBy(asc(schema.pendingWrites.id));
  return writes.flatMap((w) => (JSON.parse(w.opsJson) as SheetOp[]).slice(w.stepsDone)).filter((op) => opTab(op) === tab);
}

/** A tab as it will be once every waiting change has landed. Answers from the
 *  mirror; reads Google only for a tab the mirror does not hold. */
async function readTab(ctx: Ctx, dep: { ledgerId: string; planId: string }, wb: Wb, tab: string, a1 = ""): Promise<string[][]> {
  const db = ctx.db<typeof schema>();
  const headerOnly = HEADER_ONLY_TABS.has(tab);
  let rows = headerOnly && a1 !== "1:1" ? null : await mirrorGet(db, tab);
  if (!rows) {
    rows = await readTabLive(ctx, dep, wb, tab);
    await mirrorPut(db, tab, rows);
  }
  if (!headerOnly) rows = applyOps(rows, await waitingOps(db, tab));
  if (a1 === "") return rows;
  const span = /^(\d+):(\d+)$/.exec(a1);
  if (!span) throw new Error(`readTab takes whole rows, not ${a1}.`);
  return rows.slice(Number(span[1]) - 1, Number(span[2]));
}

/** Header name → 1-based column index for a tab, from its first row. */
function headerMap(rows: string[][]): Map<string, number> {
  const map = new Map<string, number>();
  (rows[0] ?? []).forEach((h, i) => {
    const key = h.trim();
    if (key && !map.has(key)) map.set(key, i + 1);
  });
  return map;
}

const cell = (row: string[] | undefined, headers: Map<string, number>, name: string): string => {
  if (!row) return "";
  const idx = headers.get(name);
  return idx ? (row[idx - 1] ?? "") : "";
};

/** Finds a row by the value of its ID column: its row number, its values
 *  with every waiting change applied, and the reference the drain uses to
 *  find it again when it writes (A3). */
async function findRowById(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  wb: Wb,
  tab: string,
  idColumn: string,
  id: string,
): Promise<Found | null> {
  const rows = await readTab(ctx, dep, wb, tab);
  if (rows.length === 0) return null;
  const headers = headerMap(rows);
  const col = headers.get(idColumn);
  if (!col) return null;
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i]?.[col - 1] ?? "").trim() === id) {
      return { rowNumber: i + 1, row: rows[i] ?? [], headers, ref: { col, id } };
    }
  }
  return null;
}

/** One read of a tab, then any number of lookups by ID. */
async function indexTab(ctx: Ctx, dep: { ledgerId: string; planId: string }, tab: string, idColumn: string) {
  const rows = await readTab(ctx, dep, "ledger", tab);
  const headers = headerMap(rows);
  const col = headers.get(idColumn) ?? 1;
  const at = new Map(rows.map((r, i) => [(r[col - 1] ?? "").trim(), i] as const));
  return (id: string): Found | null => {
    const i = at.get(id);
    return i ? { rowNumber: i + 1, row: rows[i] ?? [], headers, ref: { col, id } } : null;
  };
}

// ---------------------------------------------------------------------------
// The outbox: enqueue, appendOnce, runSteps, drain (guide §3.2, design §14)
// ---------------------------------------------------------------------------

interface QueuedResult {
  actionId: string;
  writeId: string;
}

async function enqueue(
  ctx: Ctx,
  opts: {
    actionId: string;
    label: string;
    entityKey: string;
    lane: "batch" | "now";
    ops: SheetOp[];
    logRow: CellValue[] | null;
    /** Budget-change detail for the Changes tab's what/month/before/after/
     *  why/carry_forward columns (design Part 4.1). */
    change?: { what?: string; month?: string; before?: string; after?: string; why?: string; carryForward?: string };
    summary: string;
    action: string;
    undoOf?: string;
    payload: unknown;
  },
): Promise<QueuedResult> {
  // Part 3.5: no write is even queued while the sheet is on a newer
  // schema than the app knows (see assertSchemaWritable).
  await assertSchemaWritable(ctx);
  const db = ctx.db<typeof schema>();
  const writeId = newId("W");
  const ops = [...opts.ops];
  if (opts.logRow) {
    // The Changes tab has batch_id and the change-detail columns after the
    // eight ACTION_LOG columns: every row this write creates carries the
    // write's id as its batch_id.
    const row = [...opts.logRow];
    while (row.length < 8) row.push("");
    row.push(writeId);
    if (opts.change) {
      row.push(opts.change.what ?? "", opts.change.month ?? "", opts.change.before ?? "", opts.change.after ?? "", opts.change.why ?? "", opts.change.carryForward ?? "");
    }
    ops.push({ kind: "append", wb: "ledger", range: "ACTION_LOG", values: [row], keyCols: 1 });
  }
  await db.insert(schema.pendingWrites).values({
    writeId,
    actionId: opts.actionId,
    label: opts.label,
    entityKey: opts.entityKey,
    lane: opts.lane,
    opsJson: JSON.stringify(ops),
    stepsDone: 0,
    status: "pending",
    createdAt: new Date().toISOString(),
  });
  await db.insert(schema.actionLog).values({
    actionId: opts.actionId,
    at: new Date().toISOString(),
    actor: actorOf(ctx),
    action: opts.action,
    summary: opts.summary,
    undoOf: opts.undoOf ?? "",
    payload: JSON.stringify(opts.payload ?? {}),
  });
  return { actionId: opts.actionId, writeId };
}

/** Google Sheets refuses a cell over 50,000 characters. A change too big for
 *  one cell is still logged; its Undo then works from this app's own copy. */
function actionLogRow(actionId: string, ctx: Ctx, action: string, summary: string, undoOf: string, payload: unknown): CellValue[] {
  const text = JSON.stringify(payload ?? {});
  return [actionId, new Date().toISOString(), actorOf(ctx), action, summary, undoOf, "", text.length < 45_000 ? text : JSON.stringify({ tooBig: true })];
}

/** Adds only rows whose key is not already in the tab, so a retry is
 *  harmless (A2). Reads the live tab, never a cached copy. */
async function appendOnce(ctx: Ctx, dep: { ledgerId: string; planId: string }, op: Extract<SheetOp, { kind: "append" }>): Promise<void> {
  const tab = op.range;
  const keyOf = (row: CellValue[]) => row.slice(0, op.keyCols).map((c) => String(c ?? "").trim()).join("|");
  const existing = await readTabLive(ctx, dep, op.wb, tab, `A2:${colLetter(Math.max(1, op.keyCols))}`);
  const seen = new Set(existing.map((r) => keyOf(r)));
  const missing = op.values.filter((row) => !seen.has(keyOf(row)));
  if (missing.length > 0) {
    await ctx.executePrivileged(privileged.appendSheetValues, {
      spreadsheetId: wbId(dep, op.wb),
      range: physTab(tab),
      values: missing,
    });
  }
}

class StepsLeft extends Error {
  constructor(
    readonly reason: unknown,
    readonly done: number,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
  }
}

function valuesEqual(a: CellValue | undefined, b: CellValue | undefined): boolean {
  const na = num(a ?? "");
  const nb = num(b ?? "");
  if (na != null && nb != null) return Math.abs(na - nb) < 0.005;
  return String(a ?? "").trim() === String(b ?? "").trim();
}

/** Puts each op on the row its record is on right now: one read of the id
 *  column for the lot. A record that is gone is an error, except when the op
 *  only clears it (a retry after the clearing landed) or is optional. */
async function locate(ctx: Ctx, dep: { ledgerId: string; planId: string }, ops: SetOp[]): Promise<SetOp[]> {
  const columns = new Map<string, string[][]>();
  const out: SetOp[] = [];
  for (const op of ops) {
    if (!op.row) { out.push(op); continue; }
    const tab = tabOfRange(op.range);
    const letter = colLetter(op.row.col);
    const key = `${tab}|${letter}`;
    let ids = columns.get(key);
    if (!ids) {
      const { values } = await ctx.executePrivileged(privileged.readSheetValues, {
        spreadsheetId: wbId(dep, op.wb), range: rng(tab, `${letter}1:${letter}`),
      });
      ids = values;
      columns.set(key, ids);
    }
    const at = rowOf(ids, { col: 1, id: op.row.id });
    if (!at) {
      if (op.optional || op.values.every((r) => r.every((v) => v === ""))) continue;
      throw new Error("That record is no longer in the sheet. Your change was kept here, but not written.");
    }
    out.push({
      ...op, range: atRow(op.range, at),
      ...(op.guard ? { guard: { ...op.guard, range: atRow(op.guard.range, at) } } : {}),
    });
  }
  return out;
}

async function executeOp(ctx: Ctx, dep: { ledgerId: string; planId: string }, queued: SheetOp): Promise<void> {
  if (queued.kind === "append") return appendOnce(ctx, dep, queued);
  const [op] = await locate(ctx, dep, [queued]);
  if (!op) return;
  if (op.guard) {
    const { values: current } = await ctx.executePrivileged(privileged.readSheetValues, {
      spreadsheetId: wbId(dep, op.wb),
      range: physRange(op.guard.range),
    });
    const flat = (current[0] ?? []).map((v) => v as CellValue);
    const same = (want: CellValue[]) => want.every((v, i) => valuesEqual(flat[i], v));
    if (!same(op.guard.expect) && !same(op.values[0] ?? [])) {
      throw new Error(
        `The sheet has a different value now (${flat.join(", ") || "blank"}). Your change was kept here, but not written over it.`,
      );
    }
  }
  await ctx.executePrivileged(privileged.updateSheetValues, {
    spreadsheetId: wbId(dep, op.wb),
    range: physRange(op.range),
    values: op.values,
  });
}

/** Several cell writes at once: read every guard in one call, stop if any
 *  cell has changed, then write them all in one call. A cell that already
 *  holds the new value is fine, so a retry is harmless. */
async function executeSets(ctx: Ctx, dep: { ledgerId: string; planId: string }, queued: SetOp[]): Promise<void> {
  const ops = await locate(ctx, dep, queued);
  if (ops.length === 0) return;
  const spreadsheetId = wbId(dep, ops[0]!.wb);
  const guarded = ops.filter((op) => op.guard);
  if (guarded.length > 0) {
    const { valueRanges } = await ctx.executePrivileged(privileged.batchGetSheetValues, {
      spreadsheetId, ranges: guarded.map((op) => physRange(op.guard!.range)),
    });
    guarded.forEach((op, i) => {
      const now = valueRanges[i]?.values[0] ?? [];
      const same = (want: CellValue[]) => want.every((v, k) => valuesEqual(now[k], v));
      if (!same(op.guard!.expect) && !same(op.values[0] ?? [])) {
        throw new Error(`The sheet has a different value now (${now.join(", ") || "blank"}). Your change was kept here, but not written over it.`);
      }
    });
  }
  await ctx.executePrivileged(privileged.batchUpdateSheetValues, {
    spreadsheetId, data: ops.map((op) => ({ range: physRange(op.range), values: op.values })),
  });
}

/** Executes one queued write's remaining ops. Batch-lane writes first have
 *  their plain cell writes coalesced with the other pending batch writes
 *  for the same workbook by the drainer; here each op still runs in order
 *  and steps_done advances per op, so a retry never repeats finished work
 *  (C5). */
async function runWriteOps(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  write: typeof schema.pendingWrites.$inferSelect,
  preExecuted?: Map<string, number>,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const ops = JSON.parse(write.opsJson) as SheetOp[];
  let done = write.stepsDone;
  const skip = preExecuted?.get(write.writeId) ?? 0;
  if (skip > done) {
    done = skip;
    await db.update(schema.pendingWrites).set({ stepsDone: done }).where(eq(schema.pendingWrites.id, write.id));
  }
  for (let i = done; i < ops.length; i++) {
    try {
      // A run of cell writes to one workbook goes as one check and one write.
      const run: Extract<SheetOp, { kind: "set" }>[] = [];
      for (let j = i; j < ops.length && run.length < 100; j++) {
        const op = ops[j]!;
        if (op.kind !== "set" || op.wb !== ops[i]!.wb) break;
        run.push(op);
      }
      if (run.length > 1) {
        await executeSets(ctx, dep, run);
        i += run.length - 1;
        await db.update(schema.pendingWrites).set({ stepsDone: i + 1 }).where(eq(schema.pendingWrites.id, write.id));
        continue;
      }
      await executeOp(ctx, dep, ops[i]!);
    } catch (err) {
      throw new StepsLeft(err, i);
    }
    await db.update(schema.pendingWrites).set({ stepsDone: i + 1 }).where(eq(schema.pendingWrites.id, write.id));
  }
}

/** Coalescing key for a set op: workbook + range. Later writes to the same
 *  cells win; guards are still checked per write in runWriteOps. */
function coalesceKey(op: Extract<SheetOp, { kind: "set" }>): string {
  return `${op.wb}|${op.range}`;
}

const APP_VERSION = "3.0";

async function appStateGet(ctx: Ctx, key: string): Promise<string> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.appState).where(eq(schema.appState.key, key));
  return row?.value ?? "";
}

async function appStateSet(ctx: Ctx, key: string, value: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db.delete(schema.appState).where(eq(schema.appState.key, key));
  await db.insert(schema.appState).values({ key, value });
}

/** This app's Sync writer id: a per-person setting (Settings → "Your sync
 *  name"), defaulting to the viewer's first name lowercased + "-app". The
 *  bank engine's writer is "<name>-bank"; a writer only ever writes its own
 *  Sync rows. */
async function writerIdOf(ctx: Ctx): Promise<string> {
  const saved = await appStateGet(ctx, "writer_id");
  if (saved) return saved;
  const viewer = ctx.viewer;
  if (viewer?.source === "peer" && viewer.name) return `${viewer.name.trim().split(/\s+/)[0]!.toLowerCase()}-app`;
  return "owner-app";
}

/** After a drain lands changes, add 1 to this writer's Sync row for each
 *  tab that changed — in one batchUpdate where rows already exist, with
 *  appends for new rows. Never touches another writer's rows. Failures are
 *  swallowed: the data already landed, and the next full check repairs the
 *  bookkeeping. */
async function bumpSyncVersions(ctx: Ctx, dep: { ledgerId: string; planId: string }, tabs: Set<string>): Promise<void> {
  const real = [...tabs].filter((t) => t !== "Sync");
  if (real.length === 0) return;
  try {
    const writer = await writerIdOf(ctx);
    const rows = await readTabLive(ctx, dep, "ledger", "Sync");
    const headers = headerMap(rows);
    const wCol = headers.get("writer") ?? 1;
    const tCol = headers.get("tab") ?? 2;
    const vCol = headers.get("version") ?? 3;
    const now = new Date().toISOString();
    const updates: { range: string; values: CellValue[][] }[] = [];
    const appends: CellValue[][] = [];
    for (const tab of real) {
      let found = -1;
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i] ?? [];
        if ((row[wCol - 1] ?? "").trim() === writer && (row[tCol - 1] ?? "").trim() === tab) { found = i; break; }
      }
      if (found >= 0) {
        const current = Math.round(money((rows[found]?.[vCol - 1] ?? "").trim())) || 0;
        updates.push({ range: rng("Sync", `${colLetter(vCol)}${found + 1}:${colLetter(vCol + 2)}${found + 1}`), values: [[current + 1, now, APP_VERSION]] });
      } else {
        appends.push([writer, tab, 1, now, APP_VERSION]);
      }
    }
    if (updates.length > 0) {
      await ctx.executePrivileged(privileged.batchUpdateSheetValues, { spreadsheetId: dep.ledgerId, data: updates });
    }
    if (appends.length > 0) {
      await ctx.executePrivileged(privileged.appendSheetValues, { spreadsheetId: dep.ledgerId, range: "Sync", values: appends });
    }
    // Mirror the new versions into the local snapshot so checkChanges does
    // not mistake this app's own save for someone else's change.
    const db = ctx.db<typeof schema>();
    const mine = await db.select().from(schema.syncVersions).where(eq(schema.syncVersions.writer, writer));
    for (const tab of real) {
      const row = mine.find((r) => r.tab === tab);
      if (row) await db.update(schema.syncVersions).set({ version: row.version + 1, changedAt: now }).where(eq(schema.syncVersions.id, row.id));
      else await db.insert(schema.syncVersions).values({ writer, tab, version: 1, changedAt: now });
    }
  } catch {
    // Sync bookkeeping must never fail a save that already landed.
  }
}

/** A write reached the sheet: the mirror now holds it too. */
async function mirrorLanded(db: Db, ops: SheetOp[]): Promise<void> {
  for (const tab of new Set(ops.map(opTab))) {
    if (HEADER_ONLY_TABS.has(tab)) continue;
    const rows = await mirrorGet(db, tab);
    if (rows) await mirrorPut(db, tab, applyOps(rows, ops.filter((op) => opTab(op) === tab)));
  }
}

async function drainQueue(ctx: Ctx): Promise<{ drained: number; failed: number }> {
  // Part 3.5: the drain is a write path too — while the sheet is on a
  // newer schema, queued changes stay queued and nothing lands.
  await assertSchemaWritable(ctx);
  const dep = await requireDeployment(ctx);
  const db = ctx.db<typeof schema>();
  // Unstick claims older than two minutes (a drain that died mid-flight).
  const stale = Date.now() - 120_000;
  const stuck = await db
    .select()
    .from(schema.pendingWrites)
    .where(and(eq(schema.pendingWrites.status, "syncing")));
  for (const w of stuck) {
    if (w.claimedAt > 0 && w.claimedAt < stale) {
      await db.update(schema.pendingWrites).set({ status: "pending", claimedAt: 0 }).where(eq(schema.pendingWrites.id, w.id));
    }
  }
  const pending = await db
    .select()
    .from(schema.pendingWrites)
    .where(inArray(schema.pendingWrites.status, ["pending", "failed"]))
    .orderBy(asc(schema.pendingWrites.id));
  // Atomic claim: each candidate is claimed in ONE conditional update —
  // status flips to "syncing" (with claimedAt and attempts+1) only while
  // the row is still claimable (pending, or failed whose retry time has
  // passed) — and this drain runs the write only when that update actually
  // changed the row (RETURNING). Two drains at once can never both claim,
  // and therefore never both send, the same write. Only writes claimed by
  // THIS drain run below — including in the coalescing pass, which used to
  // flush batch ops for writes nobody had claimed.
  const claimNow = Date.now();
  const runnable: (typeof schema.pendingWrites.$inferSelect)[] = [];
  for (const w of pending) {
    if (w.status === "failed" && w.nextRetryAt > claimNow) continue;
    const claimable = w.status === "pending"
      ? and(eq(schema.pendingWrites.id, w.id), eq(schema.pendingWrites.status, "pending"))
      : and(
          eq(schema.pendingWrites.id, w.id),
          eq(schema.pendingWrites.status, "failed"),
          lte(schema.pendingWrites.nextRetryAt, claimNow),
        );
    const got = await db
      .update(schema.pendingWrites)
      .set({ status: "syncing", claimedAt: claimNow, attempts: w.attempts + 1 })
      .where(claimable)
      .returning({ id: schema.pendingWrites.id });
    if (got.length > 0) runnable.push(w);
  }
  let drained = 0;
  let failed = 0;
  const blockedEntities = new Set<string>();

  // Pass 1: coalesce batch-lane set ops (no guard) across this drain's
  // claimed writes — the same cell edited three times sends only its
  // final value (§14).
  const coalesced = new Map<string, { op: Extract<SheetOp, { kind: "set" }>; writeIds: string[] }>();
  for (const w of runnable) {
    if (w.lane !== "batch" || blockedEntities.has(w.entityKey)) continue;
    const ops = JSON.parse(w.opsJson) as SheetOp[];
    ops.forEach((op, idx) => {
      if (idx < w.stepsDone || op.kind !== "set" || op.guard || op.row) return;
      const key = coalesceKey(op);
      const prev = coalesced.get(key);
      if (prev) {
        prev.op = op;
        if (!prev.writeIds.includes(w.writeId)) prev.writeIds.push(w.writeId);
      } else {
        coalesced.set(key, { op, writeIds: [w.writeId] });
      }
    });
  }
  const preExecuted = new Map<string, number>();
  if (coalesced.size > 0) {
    const byWb = new Map<Wb, { range: string; values: CellValue[][] }[]>();
    for (const { op } of coalesced.values()) {
      const list = byWb.get(op.wb) ?? [];
      list.push({ range: op.range, values: op.values });
      byWb.set(op.wb, list);
    }
    try {
      for (const [wb, data] of byWb) {
        for (let i = 0; i < data.length; i += 200) {
          await ctx.executePrivileged(privileged.batchUpdateSheetValues, {
            spreadsheetId: wbId(dep, wb),
            data: data.slice(i, i + 200).map((d) => ({ range: physRange(d.range), values: d.values })),
          });
        }
      }
      // Mark every op that was part of the coalesced flush as done, per write.
      for (const w of runnable) {
        if (w.lane !== "batch") continue;
        const ops = JSON.parse(w.opsJson) as SheetOp[];
        let done = w.stepsDone;
        while (done < ops.length) {
          const op = ops[done]!;
          if (op.kind === "set" && !op.guard && !op.row && coalesced.has(coalesceKey(op))) done++;
          else break;
        }
        if (done > w.stepsDone) preExecuted.set(w.writeId, done);
      }
    } catch {
      // The batch flush failed; fall through and run ops one by one, which
      // records the real error against the write that caused it.
      preExecuted.clear();
    }
  }

  // Pass 2: run every claimed write's remaining ops in order. A failure
  // blocks later writes for the same entity only.
  for (const w of runnable) {
    if (blockedEntities.has(w.entityKey)) {
      // Claimed above but not running in this drain: hand the claim back
      // so the next drain can take it at once, not after the stale-claim
      // unstick.
      await db
        .update(schema.pendingWrites)
        .set({ status: "pending", claimedAt: 0 })
        .where(and(eq(schema.pendingWrites.id, w.id), eq(schema.pendingWrites.status, "syncing")));
      continue;
    }
    // Already claimed atomically above: this drain owns the write.
    try {
      await runWriteOps(ctx, dep, w, preExecuted);
      await mirrorLanded(db, JSON.parse(w.opsJson) as SheetOp[]);
      await db.delete(schema.pendingWrites).where(eq(schema.pendingWrites.id, w.id));
      drained++;
    } catch (err) {
      failed++;
      blockedEntities.add(w.entityKey);
      const done = err instanceof StepsLeft ? err.done : w.stepsDone;
      await db
        .update(schema.pendingWrites)
        .set({
          status: "failed",
          stepsDone: done,
          lastError: err instanceof Error ? err.message : String(err),
          nextRetryAt: Date.now() + Math.min(300_000, 15_000 * 2 ** Math.min(w.attempts, 4)),
          claimedAt: 0,
        })
        .where(eq(schema.pendingWrites.id, w.id));
    }
  }
  if (drained > 0) {
    const touched = new Set<string>();
    const labels: string[] = [];
    for (const w of runnable) {
      try {
        const ops = JSON.parse(w.opsJson) as SheetOp[];
        for (const op of ops) touched.add(op.kind === "append" ? physTab(op.range) : tabOfRange(op.range));
        if (w.label) labels.push(w.label);
      } catch { /* a write whose ops do not parse still drained */ }
    }
    await bumpSyncVersions(ctx, dep, touched);
    await db.insert(schema.batchLog).values({
      batchId: newId("B"),
      at: new Date().toISOString(),
      label: labels.slice(0, 3).join("; ").slice(0, 300),
      result: failed > 0 ? `${drained} saved, ${failed} failed` : `${drained} saved`,
      tabs: [...touched].join(", "),
    }).catch(() => undefined);
  }
  if (drained > 0 || failed > 0) ctx.invalidateQueries();
  return { drained, failed };
}

/** Moves when an action is logged, a change is queued, saved or fails, or the
 *  data is read again from the sheet. */
async function changeMarkOf(db: Db): Promise<string> {
  const [log] = await db.select({ n: sql<number>`coalesce(max(${schema.actionLog.id}), 0)`, undone: sql<number>`count(nullif(${schema.actionLog.undoneBy}, ''))` }).from(schema.actionLog);
  const [q] = await db.select({
    n: sql<number>`count(*)`, last: sql<number>`coalesce(max(${schema.pendingWrites.id}), 0)`,
    failed: sql<number>`coalesce(sum(${schema.pendingWrites.status} = 'failed'), 0)`,
  }).from(schema.pendingWrites);
  const [meta] = await db.select({ at: schema.snapshotMeta.savedAt }).from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1));
  return [log?.n ?? 0, log?.undone ?? 0, q?.n ?? 0, q?.last ?? 0, q?.failed ?? 0, meta?.at?.getTime() ?? 0].join(".");
}

async function syncStatus(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.pendingWrites).orderBy(asc(schema.pendingWrites.id));
  return {
    pending: rows.filter((r) => r.status !== "failed").length,
    failed: rows.filter((r) => r.status === "failed").length,
    items: rows.map((r) => ({
      writeId: r.writeId,
      actionId: r.actionId,
      label: r.label,
      status: r.status,
      error: r.lastError,
      createdAt: r.createdAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Refresh: rebuild the local snapshot from the two workbooks.
// Reads are by header name and go to the last used row (C7). An empty
// ledger is a valid ledger (C16) — it leads to the first-run flow.
// ---------------------------------------------------------------------------

type Row = Record<string, string>;

function objectsOf(values: string[][]): { headers: Map<string, number>; rows: Row[] } {
  const headers = headerMap(values);
  const rows: Row[] = [];
  for (let i = 1; i < values.length; i++) {
    const raw = values[i] ?? [];
    const obj: Row = {};
    for (const [name, idx] of headers) obj[name] = raw[idx - 1] ?? "";
    rows.push(obj);
  }
  return { headers, rows };
}

/** Month labels as they appear in the household's plan tabs: full names for
 *  the first half of the year, abbreviations (AUG, SEPT, OCT, NOV, DEC) for
 *  the second, and February misspelled "FEBUARY". Each block is matched to
 *  its month BY NAME — never by position, which silently shifted every
 *  month after January and dropped July–December entirely (gate test,
 *  2026-12-23). */
const MONTH_LOOKUP: Record<string, number> = {
  JANUARY: 1, JAN: 1, FEBRUARY: 2, FEBUARY: 2, FEB: 2, MARCH: 3, MAR: 3,
  APRIL: 4, APR: 4, MAY: 5, JUNE: 6, JUN: 6, JULY: 7, JUL: 7,
  AUGUST: 8, AUG: 8, SEPTEMBER: 9, SEPT: 9, SEP: 9,
  OCTOBER: 10, OCT: 10, NOVEMBER: 11, NOV: 11, DECEMBER: 12, DEC: 12,
};

/** Month blocks in a plan tab: a row of month names, each block starting
 *  with the Monthly column and the Ovr column two later. */
function monthBlocks(values: string[][]): { month: number; monthlyCol: number; ovrCol: number }[] {
  for (let r = 0; r < Math.min(values.length, 8); r++) {
    const row = values[r] ?? [];
    const byMonth = new Map<number, number>();
    row.forEach((c, i) => {
      const month = MONTH_LOOKUP[c.trim().toUpperCase()];
      if (month && !byMonth.has(month)) byMonth.set(month, i);
    });
    if (byMonth.size >= 6) {
      return [...byMonth.entries()]
        .map(([month, start]) => ({ month, monthlyCol: start, ovrCol: start + 2 }))
        .sort((a, b) => a.monthlyCol - b.monthlyCol);
    }
  }
  return [];
}

const SECTION_NAMES = ["Retirement", "Goals", "Fixed Costs", "Flexible Costs", "NonMonthly", "Fixed", "Flexible"];

function parsePlanTab(
  values: string[][],
  year: number,
  rowToCategory: Map<number, string>,
  mode: "budget" | "income",
): { lines: (typeof schema.planLines.$inferInsert)[]; income: (typeof schema.incomeLines.$inferInsert)[]; incomeTotal: { month: string; total: number }[] } {
  const blocks = monthBlocks(values);
  const lines: (typeof schema.planLines.$inferInsert)[] = [];
  const income: (typeof schema.incomeLines.$inferInsert)[] = [];
  const incomeTotal: { month: string; total: number }[] = [];
  let section = "";
  const isBudget = mode === "budget";
  for (let r = 0; r < values.length; r++) {
    const row = values[r] ?? [];
    const label = (row[0] ?? "").trim();
    if (!label) continue;
    if (SECTION_NAMES.includes(label)) section = label;
    const rowNumber = r + 1;
    for (const b of blocks) {
      const month = `${year}-${String(b.month).padStart(2, "0")}`;
      const monthlyVal = money(row[b.monthlyCol] ?? "");
      if (isBudget) {
        const categoryId = rowToCategory.get(rowNumber);
        if (categoryId) {
          lines.push({
            month,
            categoryId,
            line: label,
            section,
            monthly: monthlyVal,
            override: num(row[b.ovrCol] ?? ""),
            planRow: rowNumber,
          });
        }
      } else {
        if (label === "Salaried Total Income" || label === "Month Budget") {
          if (label === "Salaried Total Income") incomeTotal.push({ month, total: monthlyVal });
        } else if (num(row[b.monthlyCol] ?? "") != null) {
          income.push({ month, line: label, planned: monthlyVal, planRow: rowNumber });
        }
      }
    }
  }
  if (!isBudget && incomeTotal.length === 0) {
    // Fall back to the Month Budget row when no Salaried Total Income row exists.
    for (let r = 0; r < values.length; r++) {
      const row = values[r] ?? [];
      if ((row[0] ?? "").trim() !== "Month Budget") continue;
      for (const b of blocks) {
        incomeTotal.push({ month: `${year}-${String(b.month).padStart(2, "0")}`, total: money(row[b.monthlyCol] ?? "") });
      }
    }
  }
  return { lines, income, incomeTotal };
}

async function batchRead(
  ctx: Ctx,
  spreadsheetId: string,
  tabs: string[],
): Promise<Map<string, string[][]>> {
  const out = new Map<string, string[][]>();
  for (let i = 0; i < tabs.length; i += 20) {
    const chunk = tabs.slice(i, i + 20);
    const { valueRanges } = await ctx.executePrivileged(privileged.batchGetSheetValues, {
      spreadsheetId,
      ranges: chunk.map((t) => physTab(t)),
    });
    chunk.forEach((tab, j) => out.set(tab, valueRanges[j]?.values ?? []));
  }
  return out;
}

const LEDGER_TABS = [
  "TRANSACTIONS", "ACCOUNTS", "CATEGORIES", "RULES", "MERCHANTS", "GOALS",
  "GOAL_ACCOUNTS", "GOAL_ENTRIES", "ACTION_LOG", "REVIEW_QUEUE", "RECURRING",
  "BUDGET_MOVES", "BUDGET_HISTORY", "SETTINGS", "BALANCE_SNAPSHOTS",
  "STATEMENT_IMPORTS", "TAGS", "SPLIT_TEMPLATES", "MONTHLY_MERCHANT",
  "OWED", "RATES", "CHECKINS", "ITEMS", "Sync",
];

async function runRefresh(ctx: Ctx, light: boolean, only?: Set<string>): Promise<{ txnCount: number; savedAt: string }> {
  const dep = await requireDeployment(ctx);
  const db = ctx.db<typeof schema>();

  // A targeted refresh (Part 3.3 case 3, used by checkChanges when another
  // writer's Sync version moved for specific tabs) reads ONLY those tabs
  // and swaps only their tables into the snapshot; every other table keeps
  // its rows. `only` holds logical tab names. Without it, this is the
  // usual full (or light) refresh.
  const targeted = only != null;
  const readSet = new Set<string>(only ?? []);
  if (targeted) {
    // Plan lines are parsed jointly — PLAN_LINES links the year tabs'
    // rows to categories — so a move in any plan tab re-reads the plan
    // group together (the moved year tabs plus their link tab), and no
    // other tab. Year tabs are only added when the workbook is known to
    // have them, so a read never asks for a tab that does not exist.
    const planish = (t: string) => t === "PLAN_LINES" || /^\d{4}_(MONTHLY_BUDGET|INCOME)$/.test(t);
    if ([...readSet].some(planish)) {
      readSet.add("PLAN_LINES");
      const knownLogical = new Set<string>(readSet);
      for (const row of await db.select().from(schema.workbookTabs)) {
        const logical = logicalTab(row.name);
        if (logical) knownLogical.add(logical);
        knownLogical.add(row.name);
      }
      const years = new Set<number>();
      for (const t of readSet) {
        const m = /^(\d{4})_/.exec(t);
        if (m) years.add(Number(m[1]));
      }
      for (const line of await db.select().from(schema.planLines)) years.add(Number(line.month.slice(0, 4)));
      for (const y of years) {
        if (knownLogical.has(`${y}_MONTHLY_BUDGET`)) readSet.add(`${y}_MONTHLY_BUDGET`);
        if (knownLogical.has(`${y}_INCOME`)) readSet.add(`${y}_INCOME`);
      }
    }
  }
  const readsTab = (tab: string) => !targeted || readSet.has(tab);

  // Drain first, so a refresh never paints over a change that has not
  // reached the sheet yet. A write that still fails stays in the queue and
  // is reported on the Google Sheet screen — it no longer blocks the
  // refresh of everything else (final design, Part 3.3 step 7).
  const before = await syncStatus(ctx);
  if (before.pending > 0 || before.failed > 0) {
    await drainQueue(ctx).catch(() => undefined);
  }

  // One workbook now: ledgerId and planId are the same file, so one meta
  // read serves both sides of the old two-workbook code. A targeted
  // refresh skips the meta read — it reads only the moved tabs.
  const ledgerMeta = targeted ? null : await ctx.executePrivileged(privileged.readSpreadsheetMeta, { spreadsheetId: dep.ledgerId });
  // The workbook's own name, exactly as the file calls itself — screens
  // show this, never an assumed name.
  if (ledgerMeta?.title) await appStateSet(ctx, "workbook_title", ledgerMeta.title);
  const ledgerTabNames = ledgerMeta ? ledgerMeta.sheets.map((s) => s.title) : [];
  const planTabNames = ledgerTabNames;
  const ledgerTabs = targeted
    ? LEDGER_TABS.filter((t) => readSet.has(t))
    : LEDGER_TABS.filter((t) => ledgerTabNames.includes(physTab(t)));
  if (light && !targeted) {
    const skip = new Set(["MONTHLY_MERCHANT", "ACTION_LOG", "BUDGET_HISTORY"]);
    for (let i = ledgerTabs.length - 1; i >= 0; i--) if (skip.has(ledgerTabs[i]!)) ledgerTabs.splice(i, 1);
  }
  const yearTabs = targeted
    ? [...readSet].filter((t) => /^\d{4}_(MONTHLY_BUDGET|INCOME)$/.test(t))
    : planTabNames.map((t) => logicalTab(t)).filter((t): t is string => t != null && /^\d{4}_(MONTHLY_BUDGET|INCOME)$/.test(t));
  const planTabs = ["NET_WORTH", "NET_WORTH_SNAPSHOTS", "PLAN_LINES"].filter((t) => (targeted ? readSet.has(t) : planTabNames.includes(t)));

  const [ledger, plan] = await Promise.all([
    batchRead(ctx, dep.ledgerId, ledgerTabs),
    batchRead(ctx, dep.planId, [...planTabs, ...yearTabs]),
  ]);

  if (!targeted && !light) await mirrorDrop(db);
  for (const [tab, rows] of [...ledger, ...plan]) if (tab !== "Sync") await mirrorPut(db, tab, rows);
  // A change still waiting (Sheets was unreachable, or it clashed and needs
  // the person) stays on screen: what is shown is always their latest word.
  for (const side of [ledger, plan]) {
    for (const [tab, rows] of side) {
      const waiting = await waitingOps(db, tab);
      if (waiting.length > 0) side.set(tab, applyOps(rows, waiting));
    }
  }

  const get = (m: Map<string, string[][]>, tab: string) => objectsOf(m.get(tab) ?? []);
  const settingsRows = get(ledger, "SETTINGS").rows;
  const settingsMap = new Map(settingsRows.map((r) => [r.key ?? "", r.value ?? ""]));
  const schemaVersion = Number(settingsMap.get("schema_version") ?? "0");
  // A targeted refresh that did not read SETTINGS knows nothing new about
  // the version; only a refresh that read it records what it saw.
  const settingsRead = readsTab("SETTINGS");
  if (schemaVersion > KNOWN_SCHEMA_VERSION) {
    // A newer sheet than the app knows: show the last data, save nothing,
    // and say the app needs an update. Record the version seen, so the
    // write path (assertSchemaWritable) knows it too — this refresh
    // refuses before swapping the snapshot, which would otherwise keep
    // the old version and let writes land.
    if (settingsRead) await appStateSet(ctx, "schema_version_seen", String(schemaVersion));
    throw new Error(SCHEMA_UPDATE_MESSAGE);
  }
  if (settingsRead) await appStateSet(ctx, "schema_version_seen", String(schemaVersion));

  // ---- transactions → staging -------------------------------------------
  const txnRows = get(ledger, "TRANSACTIONS").rows;
  const txnInserts: (typeof schema.stagingTransactions.$inferInsert)[] = [];
  for (const r of txnRows) {
    const txnId = (r.txn_id ?? "").trim();
    if (!txnId) continue;
    const date = (r.date ?? "").slice(0, 10);
    txnInserts.push({
      txnId,
      date,
      month: date.slice(0, 7),
      accountId: r.account_id ?? "",
      accountName: r.account_name ?? "",
      merchant: r.merchant_clean ?? "",
      description: r.description_raw ?? "",
      amount: money(r.amount ?? ""),
      category: r.category ?? "",
      categoryId: r.category_id ?? "",
      grp: r.group ?? "",
      categorySource: r.category_source ?? "",
      isTransfer: (r.category ?? "") === "Transfer" || (r.transfer_pair_id ?? "") !== "" ? 1 : 0,
      transferPairId: r.transfer_pair_id ?? "",
      excludeFromReports: yes(r.exclude_from_reports ?? "") ? 1 : 0,
      needsReview: (r.needs_review ?? "").trim() !== "" ? 1 : 0,
      reviewReason: r.needs_review ?? "",
      note: r.note ?? "",
      source: r.source ?? "",
      sourceRef: r.source_ref ?? "",
      splitParentId: r.split_parent_id ?? "",
      isSplitChild: yes(r.is_split_child ?? "") ? 1 : 0,
      tags: r.tags ?? "",
      reviewed: yes(r.reviewed ?? "") ? 1 : 0,
      pending: yes(r.pending ?? "") ? 1 : 0,
      pendingSourceRef: r.pending_source_ref ?? "",
      paidFromGoalId: r.paid_from_goal_id ?? "",
      confirmedBy: r.confirmed_by ?? "",
      importId: r.import_id ?? "",
      deletedAt: r.deleted_at ?? "",
    });
  }

  // ---- the rest ----------------------------------------------------------
  const catRows = get(ledger, "CATEGORIES").rows;
  const catInserts = catRows
    .filter((r) => (r.name ?? "").trim() !== "")
    .map((r) => ({
      categoryId: r.category_id ?? "",
      name: r.name ?? "",
      grp: r.group ?? "",
      type: r.type ?? "expense",
      rollover: yes(r.rollover ?? "") ? 1 : 0,
      excludeFromBudget: yes(r.exclude_from_budget ?? "") ? 1 : 0,
      active: (r.active ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
      notes: r.notes ?? "",
      budgetType: r.budget_type ?? "monthly",
      baseMonthlyAmount: num(r.base_monthly_amount ?? ""),
      annualAmount: num(r.annual_amount ?? ""),
      kind: r.kind ?? "",
      sortOrder: Math.round(money(r.sort_order ?? "")),
      rolloverStartMonth: r.rollover_start_month ?? "",
      rolloverOpening: money(r.rollover_opening ?? ""),
      icon: r.icon ?? "",
      // Annual (phase 3): appended CATEGORIES columns, read by header name.
      yearlyAmount: num(r.yearly_amount ?? ""),
      annualType: (r.annual_type ?? "").trim() === "once" || (r.annual_type ?? "").trim() === "through" ? (r.annual_type ?? "").trim() : "",
      dueMonth: (() => { const d = Math.round(money(r.due_month ?? "")); return d >= 1 && d <= 12 ? d : null; })(),
      // C75: how the amount was entered, and a paid-once category's own
      // monthly set-aside — appended columns again, read by header name;
      // a sheet without them simply reads as unset (year / automatic).
      entryBasis: (r.entry_basis ?? "").trim() === "month" ? "month" : (r.entry_basis ?? "").trim() === "year" ? "year" : "",
      setAsideMonthly: num(r.set_aside_monthly ?? ""),
      // C104/C119b: the currency the category's amounts are typed
      // in — appended column, read by header name. "" stays "": the
      // client reads a codeless row as the currency the household had
      // when it was saved (USD for existing rows), never today's main
      // currency; new categories are stamped at creation.
      currency: (r.currency ?? "").trim().toUpperCase(),
      // C141: the category's group id — appended column, read by
      // header name; a sheet without it reads as "" and the client
      // falls back to the default set by name, then by kind.
      groupId: (r.group_id ?? "").trim(),
    }));

  const prevAccounts = await db.select().from(schema.accounts);
  const prevFlip = new Map(prevAccounts.map((a) => [a.accountId, a.flipSigns]));
  const acctInserts = get(ledger, "ACCOUNTS").rows
    .filter((r) => (r.account_id ?? "").trim() !== "")
    .map((r) => ({
      accountId: r.account_id ?? "",
      name: r.name ?? "",
      institution: r.institution ?? "",
      last4: r.last4 ?? "",
      acctType: r.type ?? "",
      owner: r.owner ?? "",
      ingestionMode: r.ingestion_mode ?? "",
      includeInBudget: (r.include_in_budget ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
      active: (r.active ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
      notes: r.notes ?? "",
      currentBalance: num(r.current_balance ?? ""),
      balanceUpdatedAt: r.balance_updated_at ?? "",
      apy: num(r.apy ?? ""),
      hideFromBudget: yes(r.hide_from_budget ?? "") ? 1 : 0,
      hideFromNetWorth: yes(r.hide_from_net_worth ?? "") ? 1 : 0,
      connectionStatus: r.connection_status ?? "",
      creditLimit: num(r.credit_limit ?? ""),
      plaidAccountId: r.plaid_account_id ?? "",
      balanceAsOf: r.balance_as_of ?? "",
      flipSigns: prevFlip.get(r.account_id ?? "") ?? 0,
      currency: (r.currency ?? "").trim() || "USD",
      acctKind: r.kind ?? "",
      sentBy: r.sent_by ?? "",
      counted: (r.counted ?? "").trim() === "" ? null : (yes(r.counted ?? "") ? 1 : 0),
      valueChangedAt: r.value_changed_at ?? "",
      endsOn: (r.ends_on ?? "").slice(0, 10),
      interestPct: num(r.interest_pct ?? ""),
      remindMonths: num(r.remind_months ?? "") != null ? Math.round(num(r.remind_months ?? "")!) : null,
      dueDay: num(r.due_day ?? "") != null ? Math.round(num(r.due_day ?? "")!) : null,
      // C133: appended ACCOUNTS columns, read by header name; a sheet
      // without them reads as unset (country "", share null = 100%).
      country: (r.country ?? "").trim(),
      sharePct: num(r.share_pct ?? ""),
      loanLinkId: (r.loan_link_id ?? "").trim(),
      endedOn: (r.ended_on ?? "").slice(0, 10),
      paidAmount: num(r.paid_amount ?? ""),
      paidDate: (r.paid_date ?? "").slice(0, 10),
    }));

  const goalInserts = get(ledger, "GOALS").rows
    .filter((r) => (r.goal_id ?? "").trim() !== "")
    .map((r) => ({
      goalId: r.goal_id ?? "",
      name: r.name ?? "",
      targetAmount: money(r.target_amount ?? ""),
      monthlyPlanned: num(r.monthly_planned ?? ""),
      targetDate: (r.target_date ?? "").slice(0, 10) || null,
      status: r.status ?? "active",
      notes: r.notes ?? "",
      goalType: r.type ?? "save_up",
      active: (r.active ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
      priority: Math.round(money(r.priority ?? "")),
      spendingReducesProgress: yes(r.spending_reduces_progress ?? "") ? 1 : 0,
      debtAccountId: r.debt_account_id ?? "",
      startingDebt: num(r.starting_debt ?? ""),
      planCategoryId: r.plan_category_id ?? "",
      refill: yes(r.refill ?? "") ? 1 : 0,
      keepIn: r.keep_in ?? "",
      // C119b: the goal target's own currency (appended GOALS column,
      // read by header name; absent on older workbooks = "").
      currency: (r.currency ?? "").trim().toUpperCase(),
    }));

  const goalAccountInserts = get(ledger, "GOAL_ACCOUNTS").rows
    .filter((r) => (r.goal_id ?? "").trim() !== "")
    .map((r) => ({
      goalId: r.goal_id ?? "",
      accountId: r.account_id ?? "",
      mode: (r.mode ?? "part") === "whole" ? "whole" : "part",
      fixedAmount: num(r.fixed_amount ?? ""),
    }));

  const goalEntryInserts = get(ledger, "GOAL_ENTRIES").rows
    .filter((r) => (r.entry_id ?? "").trim() !== "")
    .map((r) => ({
      entryId: r.entry_id ?? "",
      goalId: r.goal_id ?? "",
      date: (r.date ?? "").slice(0, 10),
      amount: money(r.amount ?? ""),
      kind: r.kind ?? "contribution",
      txnId: r.txn_id ?? "",
      accountId: r.account_id ?? "",
      note: r.note ?? "",
      createdBy: r.created_by ?? "",
      state: (r.state ?? "").trim() === "set_aside" ? "set_aside" : "moved",
      matchTxnId: r.match_txn_id ?? "",
    }));

  const reviewInserts = get(ledger, "REVIEW_QUEUE").rows
    .filter((r) => (r.item_id ?? "").trim() !== "")
    .map((r) => ({
      itemId: r.item_id ?? "",
      createdAt: r.created_at ?? "",
      txnId: r.txn_id ?? "",
      date: (r.date ?? "").slice(0, 10),
      accountName: r.account_name ?? "",
      merchant: r.merchant ?? "",
      amount: money(r.amount ?? ""),
      issue: r.issue ?? "",
      options: r.options ?? "",
      status: r.status ?? "open",
      suggestedAction: r.suggested_action ?? "",
      suggestedCategory: r.suggested_category ?? "",
      suggestionReason: r.suggestion_reason ?? "",
      suggestionConfidence: r.suggestion_confidence ?? "",
      assignedTo: r.assigned_to ?? "",
      question: r.question ?? "",
    }));

  // A targeted refresh that re-reads RECURRING without CATEGORIES maps
  // category names through the snapshot's categories instead of an empty
  // read, so the rows keep their category ids.
  const catLookup = targeted && !readSet.has("CATEGORIES")
    ? (await db.select().from(schema.categoryMeta)).map((c) => ({ categoryId: c.categoryId, name: c.name }))
    : catInserts;
  const recurringInserts = get(ledger, "RECURRING").rows
    .filter((r) => (r.recurring_id ?? "").trim() !== "")
    .map((r) => {
      const cat = catLookup.find((c) => c.name === (r.category ?? ""));
      return {
        recurringId: r.recurring_id ?? "",
        merchant: r.merchant ?? "",
        accountId: r.account_id ?? "",
        category: r.category ?? "",
        categoryId: cat?.categoryId ?? "",
        cadence: r.cadence ?? "",
        typicalAmount: money(r.typical_amount ?? ""),
        amountVariancePct: money(r.amount_variance_pct ?? ""),
        lastDate: (r.last_date ?? "").slice(0, 10),
        nextExpectedDate: (r.next_expected_date ?? "").slice(0, 10),
        status: r.status ?? "to_review",
        isIncome: yes(r.is_income ?? "") ? 1 : 0,
        dueDay: num(r.due_day ?? "") != null ? Math.round(num(r.due_day ?? "")!) : null,
        paidTxnId: r.paid_txn_id ?? "",
        paydayOverride: r.payday_override ?? "",
      };
    });

  const moveInserts = get(ledger, "BUDGET_MOVES").rows
    .filter((r) => (r.move_id ?? "").trim() !== "")
    .map((r) => ({
      moveId: r.move_id ?? "",
      createdAt: r.created_at ?? "",
      effectiveMonth: r.effective_month ?? "",
      fromCategory: r.from_category ?? "",
      toCategory: r.to_category ?? "",
      amount: money(r.amount ?? ""),
      moveType: r.move_type ?? "",
      reason: r.reason ?? "",
      requestedBy: r.requested_by ?? "",
      status: r.status ?? "applied",
      reversesMoveId: r.reverses_move_id ?? "",
    }));

  const historyInserts = get(ledger, "BUDGET_HISTORY").rows
    .filter((r) => (r.history_id ?? "").trim() !== "")
    .map((r) => ({
      historyId: r.history_id ?? "",
      recordedAt: r.recorded_at ?? "",
      category: r.category ?? "",
      effectiveMonth: r.effective_month ?? "",
      changeType: r.change_type ?? "",
      oldAmount: num(r.old_amount ?? ""),
      newAmount: num(r.new_amount ?? ""),
      reason: r.reason ?? "",
      source: r.source ?? "",
    }));

  const logInserts = get(ledger, "ACTION_LOG").rows
    .filter((r) => (r.action_id ?? "").trim() !== "")
    .map((r) => ({
      actionId: r.action_id ?? "",
      at: r.at ?? "",
      actor: r.actor ?? "",
      action: r.action ?? "",
      summary: r.summary ?? "",
      undoOf: r.undo_of ?? "",
      undoneBy: r.undone_by ?? "",
      payload: r.payload ?? "{}",
    }));

  const ruleInserts = get(ledger, "RULES").rows
    .filter((r) => (r.rule_id ?? "").trim() !== "")
    .map((r) => ({
      ruleId: r.rule_id ?? "",
      priority: Math.round(money(r.priority ?? "")),
      name: r.name ?? "",
      matchType: r.match_type ?? "",
      matchValue: r.match_value ?? "",
      accountScope: r.account_scope ?? "",
      amountCondition: r.amount_condition ?? "",
      actionCategory: r.action_category ?? "",
      actionNotes: r.action_notes ?? "",
      source: r.source ?? "",
      active: (r.active ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
      conditionsJson: r.conditions_json ?? "",
      actionsJson: r.actions_json ?? "",
      sentence: r.sentence ?? "",
    }));

  const merchantInserts = get(ledger, "MERCHANTS").rows
    .filter((r) => (r.merchant ?? "").trim() !== "")
    .map((r) => ({
      merchant: r.merchant ?? "",
      totalTxns: Math.round(money(r.monarch_txns_total ?? r.total_txns ?? "")),
      sampledRecent: Math.round(money(r.sampled_recent ?? "")),
      defaultCategory: r.default_category ?? "",
      defaultShare: money(r.default_share ?? ""),
      mix: r.recent_category_mix ?? r.mix ?? "",
      treatment: r.treatment ?? "",
      notes: r.notes ?? "",
    }));

  const mmInserts = light && !targeted
    ? null
    : get(ledger, "MONTHLY_MERCHANT").rows
        .filter((r) => (r.month ?? "").trim() !== "")
        .map((r) => ({
          month: r.month ?? "",
          merchant: r.merchant ?? "",
          spentOut: money(r.spent_out ?? ""),
          receivedIn: money(r.received_in ?? ""),
          txnCount: Math.round(money(r.txn_count ?? "")),
          excludedFromBudget: yes(r.excluded_from_budget ?? "") ? 1 : 0,
        }));

  const balanceInserts = get(ledger, "BALANCE_SNAPSHOTS").rows
    .filter((r) => (r.date ?? "").trim() !== "" && (r.account_id ?? "").trim() !== "")
    .map((r) => ({
      date: (r.date ?? "").slice(0, 10),
      accountId: r.account_id ?? "",
      balance: money(r.balance ?? ""),
      source: r.source ?? "",
      note: r.note ?? "",
    }));

  const importInserts = get(ledger, "STATEMENT_IMPORTS").rows
    .filter((r) => (r.import_id ?? "").trim() !== "")
    .map((r) => ({
      importId: r.import_id ?? "",
      createdAt: r.received_at ?? r.created_at ?? "",
      accountId: r.account_id ?? "",
      fileName: r.file_name ?? "",
      rowCount: Math.round(money(r.rows_committed ?? r.rows_parsed ?? r.row_count ?? "")),
      status: r.status ?? "",
      note: r.notes ?? r.note ?? "",
    }));

  const tagInserts = get(ledger, "TAGS").rows
    .filter((r) => (r.tag_id ?? "").trim() !== "")
    .map((r) => ({ tagId: r.tag_id ?? "", name: r.name ?? "", color: r.color ?? "" }));

  const templateInserts = get(ledger, "SPLIT_TEMPLATES").rows
    .filter((r) => (r.template_id ?? "").trim() !== "")
    .map((r) => ({
      templateId: r.template_id ?? "",
      merchant: r.merchant ?? "",
      name: r.name ?? "",
      partsJson: r.parts_json ?? "[]",
      active: (r.active ?? "Yes").trim().toLowerCase() !== "no" ? 1 : 0,
    }));

  const owedInserts = get(ledger, "OWED").rows
    .filter((r) => (r.owed_id ?? "").trim() !== "")
    .map((r) => ({
      owedId: r.owed_id ?? "",
      kind: (r.kind ?? "").trim() === "refund" ? "refund" : "person",
      name: r.name ?? "",
      what: r.what ?? "",
      amount: money(r.amount ?? ""),
      currency: (r.currency ?? "").trim() || "USD",
      due: (r.due ?? "").slice(0, 10),
      txnId: r.txn_id ?? "",
      status: ["open", "arrived", "dropped"].includes((r.status ?? "").trim()) ? (r.status ?? "").trim() : "open",
      arrivedTxnId: r.arrived_txn_id ?? "",
      createdBy: r.created_by ?? "",
    }));

  const rateInserts = get(ledger, "RATES").rows
    .filter((r) => (r.month ?? "").trim() !== "" && (r.currency ?? "").trim() !== "")
    .map((r) => ({
      month: (r.month ?? "").slice(0, 7),
      currency: (r.currency ?? "").trim().toUpperCase(),
      rate: money(r.rate ?? ""),
      source: r.source ?? "",
    }));

  const checkinInserts = get(ledger, "CHECKINS").rows
    .filter((r) => (r.week_start ?? "").trim() !== "" && (r.step ?? "").trim() !== "")
    .map((r) => ({
      weekStart: (r.week_start ?? "").slice(0, 10),
      step: r.step ?? "",
      doneBy: r.done_by ?? "",
      doneAt: r.done_at ?? "",
    }));

  // Item lists (C41): a workbook without the ITEMS tab yet simply has
  // no items — the tab is read by header name like every other tab.
  const itemInserts = get(ledger, "ITEMS").rows
    .filter((r) => (r.item_id ?? "").trim() !== "")
    .map((r) => ({
      itemId: r.item_id ?? "",
      categoryId: r.category_id ?? "",
      name: r.name ?? "",
      amount: money(r.amount ?? ""),
      period: (r.period ?? "").trim() === "yearly" ? "yearly" : "monthly",
      dueMonth: num(r.due_month ?? ""),
      firstMonth: (r.first_month ?? "").slice(0, 7),
      lastMonth: (r.last_month ?? "").slice(0, 7),
      currency: (r.currency ?? "").trim().toUpperCase(),
      autoCharge: ((r.charged_automatically ?? "").trim().toLowerCase() === "yes" || (r.charged_automatically ?? "").trim() === "1") ? 1 : 0,
      chargeDay: num(r.charge_day ?? ""),
      chargeMonth: num(r.charge_month ?? ""),
      rhythm: (r.rhythm ?? "").trim(),
    }));

  const syncInserts = get(ledger, "Sync").rows
    .filter((r) => (r.writer ?? "").trim() !== "" && (r.tab ?? "").trim() !== "")
    .map((r) => ({
      writer: r.writer ?? "",
      tab: r.tab ?? "",
      version: Math.round(money(r.version ?? "")),
      changedAt: r.changed_at ?? "",
    }));

  const holdingInserts = get(plan, "NET_WORTH").rows
    .filter((r) => (r.holding_id ?? "").trim() !== "")
    .map((r) => ({
      holdingId: r.holding_id ?? "",
      section: r.section ?? "",
      name: r.name ?? "",
      kind: r.kind ?? "asset",
      source: r.source ?? "manual",
      accountId: r.account_id ?? "",
      currency: r.currency ?? "USD",
      balanceNative: num(r.balance_native ?? ""),
      overrideBalance: num(r.override_balance ?? ""),
      asOf: (r.as_of ?? "").slice(0, 10),
      notes: r.notes ?? "",
    }));

  const nwInserts = get(plan, "NET_WORTH_SNAPSHOTS").rows
    .filter((r) => (r.date ?? "").trim() !== "")
    .map((r) => ({
      date: (r.date ?? "").slice(0, 10),
      totalUsd: money(r.total_usd ?? ""),
      assetsUsd: money(r.assets_usd ?? ""),
      liabilitiesUsd: money(r.liabilities_usd ?? ""),
      fxUsdInr: money(r.fx_usd_inr ?? ""),
    }));

  // Plan lines link plan-tab rows to categories by category_id (B7/B8).
  const planLineLinks = get(plan, "PLAN_LINES").rows;
  const planLineInserts: (typeof schema.planLines.$inferInsert)[] = [];
  const incomeLineInserts: (typeof schema.incomeLines.$inferInsert)[] = [];
  const incomeTotals = new Map<string, number>();
  const years = [...new Set(yearTabs.map((t) => Number(t.slice(0, 4))))].sort();
  for (const year of years) {
    const rowToCategory = new Map<number, string>();
    for (const link of planLineLinks) {
      if (Number(link.year ?? "") === year) {
        const row = Math.round(money(link.plan_row ?? ""));
        if (row > 0 && (link.category_id ?? "") !== "") rowToCategory.set(row, link.category_id ?? "");
      }
    }
    const budgetValues = plan.get(`${year}_MONTHLY_BUDGET`);
    if (budgetValues) planLineInserts.push(...parsePlanTab(budgetValues, year, rowToCategory, "budget").lines);
    const incomeValues = plan.get(`${year}_INCOME`);
    if (incomeValues) {
      const parsed = parsePlanTab(incomeValues, year, new Map(), "income");
      incomeLineInserts.push(...parsed.income);
      for (const t of parsed.incomeTotal) incomeTotals.set(t.month, t.total);
    }
  }

  const settingsInserts = settingsRows
    .filter((r) => (r.key ?? "").trim() !== "")
    .map((r) => ({ key: r.key ?? "", value: r.value ?? "", notes: r.notes ?? "" }));

  const tabInserts = ledgerMeta ? ledgerMeta.sheets.map((s) => ({ workbook: "workbook", name: s.title, gid: s.sheetId })) : [];

  // ---- swap the snapshot --------------------------------------------------
  const chunk = <T,>(arr: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  };
  // A targeted refresh swaps ONLY the tables whose tabs it read; every
  // other table keeps its snapshot rows untouched.
  const planRead = readsTab("PLAN_LINES");
  if (readsTab("TRANSACTIONS")) {
    await db.delete(schema.stagingTransactions);
    for (const part of chunk(txnInserts, 400)) await db.insert(schema.stagingTransactions).values(part);
    await db.delete(schema.transactions);
    if (txnInserts.length > 0) {
      await db.run(sql`INSERT INTO txns (txn_id, date, month, account_id, account_name, merchant, description, amount, category, category_id, grp, category_source, is_transfer, transfer_pair_id, exclude_from_reports, needs_review, review_reason, note, source, source_ref, split_parent_id, is_split_child, tags, reviewed, pending, pending_source_ref, paid_from_goal_id, confirmed_by, import_id, deleted_at)
        SELECT txn_id, date, month, account_id, account_name, merchant, description, amount, category, category_id, grp, category_source, is_transfer, transfer_pair_id, exclude_from_reports, needs_review, review_reason, note, source, source_ref, split_parent_id, is_split_child, tags, reviewed, pending, pending_source_ref, paid_from_goal_id, confirmed_by, import_id, deleted_at FROM staging_txns`);
    }
    await db.delete(schema.stagingTransactions);
  }

  const swap = async (table: unknown, rows: unknown[]): Promise<void> => {
    await db.delete(table as never);
    for (const part of chunk(rows, 400)) {
      if (part.length > 0) await db.insert(table as never).values(part as never);
    }
  };
  if (readsTab("CATEGORIES")) await swap(schema.categoryMeta, catInserts);
  if (readsTab("ACCOUNTS")) await swap(schema.accounts, acctInserts);
  if (readsTab("GOALS")) await swap(schema.goals, goalInserts);
  if (readsTab("GOAL_ACCOUNTS")) await swap(schema.goalAccounts, goalAccountInserts);
  if (readsTab("GOAL_ENTRIES")) await swap(schema.goalEntries, goalEntryInserts);
  if (readsTab("REVIEW_QUEUE")) await swap(schema.reviewItems, reviewInserts);
  if (readsTab("RECURRING")) await swap(schema.recurringItems, recurringInserts);
  if (readsTab("BUDGET_MOVES")) await swap(schema.budgetMoves, moveInserts);
  if (planRead) {
    await swap(schema.planLines, planLineInserts);
    await swap(schema.incomeLines, incomeLineInserts);
  }
  if (readsTab("RULES")) await swap(schema.rules, ruleInserts);
  if (readsTab("MERCHANTS")) await swap(schema.merchantMappings, merchantInserts);
  if (readsTab("BALANCE_SNAPSHOTS")) await swap(schema.balanceSnapshots, balanceInserts);
  if (readsTab("STATEMENT_IMPORTS")) await swap(schema.statementImports, importInserts);
  if (readsTab("TAGS")) await swap(schema.tagDefs, tagInserts);
  if (readsTab("SPLIT_TEMPLATES")) await swap(schema.splitTemplates, templateInserts);
  if (readsTab("NET_WORTH")) await swap(schema.netWorthHoldings, holdingInserts);
  if (readsTab("NET_WORTH_SNAPSHOTS")) await swap(schema.netWorthSnapshots, nwInserts);
  // The synthetic __income_totals row lives in settings_kv but comes from
  // the plan tabs, not SETTINGS: a targeted refresh that swaps SETTINGS
  // without re-reading the plan must not lose it.
  const keptIncomeTotals = targeted && !planRead
    ? (await db.select().from(schema.settingsKv).where(eq(schema.settingsKv.key, "__income_totals")))[0]
    : undefined;
  if (readsTab("SETTINGS")) await swap(schema.settingsKv, settingsInserts);
  if (keptIncomeTotals && readsTab("SETTINGS")) {
    await db.insert(schema.settingsKv).values({ key: keptIncomeTotals.key, value: keptIncomeTotals.value, notes: keptIncomeTotals.notes });
  }
  if (!targeted) await swap(schema.workbookTabs, tabInserts);
  if (readsTab("OWED")) await swap(schema.owedItems, owedInserts);
  if (readsTab("RATES")) await swap(schema.fxRates, rateInserts);
  if (readsTab("CHECKINS")) await swap(schema.checkins, checkinInserts);
  if (readsTab("ITEMS")) await swap(schema.budgetItems, itemInserts);
  if (readsTab("Sync")) await swap(schema.syncVersions, syncInserts);
  if (!light || targeted) {
    if (readsTab("BUDGET_HISTORY")) await swap(schema.budgetHistory, historyInserts);
    if (readsTab("ACTION_LOG")) {
      const kept = new Map((await db.select().from(schema.actionLog)).map((l) => [l.actionId, l.payload]));
      await swap(schema.actionLog, logInserts.map((l) => (l.payload.includes("tooBig") ? { ...l, payload: kept.get(l.actionId) ?? "{}" } : l)));
    }
    if (mmInserts && readsTab("MONTHLY_MERCHANT")) await swap(schema.monthlyMerchant, mmInserts);
  }
  // Income month totals ride in income_lines' sibling map; store as rows in
  // a synthetic pass through settings-independent table: reuse plan_lines is
  // wrong, so totals are recomputed by the client from income lines when the
  // total row is absent. We persist them in settings_kv under a reserved key.
  if (planRead) {
    await db.delete(schema.settingsKv).where(eq(schema.settingsKv.key, "__income_totals"));
    if (incomeTotals.size > 0) {
      await db.insert(schema.settingsKv).values({
        key: "__income_totals",
        value: JSON.stringify(Object.fromEntries(incomeTotals)),
        notes: "",
      });
    }
  }

  // Set-aside → moved (Part 4.3): a transfer of the same amount INTO the
  // entry's account within 7 days flips the SAME entry to moved and records
  // the transfer — never a second entry. An entry already marked moved by
  // hand, with no match recorded yet, gets the same treatment when its
  // transfer arrives: the match is recorded (the state is already moved),
  // which is what stops the Checking forecast deducting it — the balance
  // that arrives with the transfer already reflects the move. Entries
  // that already name the transfer they count (txn_id set) are left
  // alone, so a transfer is never matched twice. Best-effort: a failure
  // leaves the entry unmatched and the next refresh tries again.
  try {
    const asides = goalEntryInserts.filter((e) =>
      e.state === "set_aside" ||
      (e.state === "moved" && !(e.matchTxnId ?? "").trim() && !(e.txnId ?? "").trim() && e.amount > 0));
    const usedMatches = new Set(goalEntryInserts.map((e) => e.matchTxnId).filter(Boolean));
    for (const e of asides) {
      if (!e.date) continue;
      const endStr = addDaysTo(e.date, 7);
      const match = txnInserts.find((t) =>
        t.accountId === e.accountId && t.isTransfer === 1 && t.deletedAt === "" &&
        !usedMatches.has(t.txnId) &&
        Math.abs(t.amount + e.amount) < 0.005 && t.date >= e.date && t.date <= endStr);
      if (!match) continue;
      usedMatches.add(match.txnId);
      await db.update(schema.goalEntries).set({ state: "moved", matchTxnId: match.txnId })
        .where(eq(schema.goalEntries.entryId, e.entryId));
      const found = await findRowById(ctx, dep, "ledger", "GOAL_ENTRIES", "entry_id", e.entryId);
      if (found) {
        const edit = new RowEdit(found, "GOAL_ENTRIES", "ledger");
        edit.set("state", "moved");
        edit.set("match_txn_id", match.txnId);
        for (const op of edit.ops()) {
          if (op.kind === "set") await executeOp(ctx, dep, { ...op, guard: undefined });
        }
      }
    }
  } catch { /* matching is best-effort; entries stay set_aside */ }

  const savedAt = new Date();
  // A targeted refresh that did not re-read TRANSACTIONS keeps the count
  // it already had; its return value reports that same count.
  const prevMeta = targeted && !readSet.has("TRANSACTIONS")
    ? (await db.select().from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1)))[0]
    : undefined;
  const txnCount = prevMeta ? prevMeta.txnCount : txnInserts.length;
  await db.delete(schema.snapshotMeta);
  await db.insert(schema.snapshotMeta).values({ id: 1, savedAt, txnCount });
  ctx.invalidateQueries();
  return { txnCount, savedAt: savedAt.toISOString() };
}

// ---------------------------------------------------------------------------
// Domain helpers shared by the actions
// ---------------------------------------------------------------------------

interface Found {
  rowNumber: number;
  row: string[];
  headers: Map<string, number>;
  /** Absent only where a tab has no single id column (then the guard on the
   *  old values is what keeps a write off the wrong row). */
  ref?: RowRef;
}

/** Accumulates cell changes to one sheet row, grouping contiguous columns
 *  into single set ops, each guarded by the values found at edit time. */
class RowEdit {
  private changes = new Map<number, CellValue>();
  constructor(
    private found: Found,
    private tab: string,
    private wb: Wb,
  ) {}
  set(col: string, value: CellValue): this {
    const idx = this.found.headers.get(col);
    if (idx) this.changes.set(idx, value);
    return this;
  }
  get size() {
    return this.changes.size;
  }
  private groups(values: Map<number, CellValue>): { start: number; cells: CellValue[] }[] {
    const keys = [...values.keys()].sort((a, b) => a - b);
    const out: { start: number; cells: CellValue[] }[] = [];
    let current: { start: number; cells: CellValue[] } | null = null;
    let prev = -2;
    for (const k of keys) {
      if (!current || k !== prev + 1) {
        current = { start: k, cells: [] };
        out.push(current);
      }
      current.cells.push(values.get(k)!);
      prev = k;
    }
    return out;
  }
  private rangeFor(start: number, count: number): string {
    return rng(this.tab, `${colLetter(start)}${this.found.rowNumber}:${colLetter(start + count - 1)}${this.found.rowNumber}`);
  }
  ops(): SheetOp[] {
    // "updated_at" is bookkeeping: another writer touching the same record
    // today must not make a change to a different cell look like a clash.
    const stamp = this.found.headers.get("updated_at");
    const main = new Map(this.changes);
    const stamped = stamp != null && this.found.ref && main.size > 1 && main.has(stamp) ? main.get(stamp) : undefined;
    if (stamped !== undefined) main.delete(stamp!);
    const ops = this.guarded(main);
    if (stamped !== undefined) {
      ops.push({ kind: "set", wb: this.wb, range: this.rangeFor(stamp!, 1), values: [[stamped]], row: this.found.ref });
    }
    return ops;
  }
  private guarded(changes: Map<number, CellValue>): SheetOp[] {
    return this.groups(changes).map((g) => {
      const expect: CellValue[] = [];
      for (let i = 0; i < g.cells.length; i++) expect.push(this.found.row[g.start + i - 1] ?? "");
      return {
        kind: "set" as const,
        wb: this.wb,
        range: this.rangeFor(g.start, g.cells.length),
        values: [g.cells],
        guard: { range: this.rangeFor(g.start, g.cells.length), expect },
        ...(this.found.ref ? { row: this.found.ref } : {}),
      };
    });
  }
  /** The writes that put the row back as it was. */
  undoCells(): UndoCell[] {
    const before = new Map<number, CellValue>();
    for (const idx of this.changes.keys()) before.set(idx, this.found.row[idx - 1] ?? "");
    return this.groups(before).map((g) => ({
      wb: this.wb, range: this.rangeFor(g.start, g.cells.length), values: [g.cells],
      ...(this.found.ref ? { row: this.found.ref } : {}),
    }));
  }
}

/** Builds a full sheet row in header order from a name → value map. */
function fullRow(headers: Map<string, number>, values: Record<string, CellValue>): CellValue[] {
  const size = Math.max(...headers.values(), 1);
  const row: CellValue[] = new Array(size).fill("");
  for (const [name, idx] of headers) {
    if (name in values) row[idx - 1] = values[name]!;
  }
  return row;
}

async function tabHeaders(ctx: Ctx, dep: { ledgerId: string; planId: string }, wb: Wb, tab: string): Promise<Map<string, number>> {
  const rows = await readTab(ctx, dep, wb, tab, "1:1");
  return headerMap(rows);
}

type CatRow = typeof schema.categoryMeta.$inferSelect;
type TxnRow = typeof schema.transactions.$inferSelect;

const UNCATEGORIZED_NAMES = new Set(["", "Uncategorized", "Uncategorized: Excluded from budget"]);

/** The §3.1 category-change cells for one transaction row, as a RowEdit. */
function applyCategoryToEdit(edit: RowEdit, cat: CatRow, actor: string, today: string): void {
  const uncategorized = cat.name === "Uncategorized";
  const excluded = cat.type === "transfer" || cat.excludeFromBudget === 1 ? YES : NO;
  edit.set("category", cat.name);
  edit.set("group", cat.grp);
  edit.set("category_source", "manual");
  edit.set("exclude_from_reports", excluded);
  edit.set("needs_review", uncategorized ? "uncategorized" : "");
  edit.set("updated_at", today);
  edit.set("reviewed", uncategorized ? NO : YES);
  edit.set("category_id", cat.categoryId);
  edit.set("confirmed_by", uncategorized ? "" : actor);
}

/** Local mirror of applyCategoryToEdit on a snapshot row. */
function applyCategoryLocal(_txn: TxnRow, cat: CatRow, actor: string): Partial<TxnRow> {
  const uncategorized = cat.name === "Uncategorized";
  return {
    category: cat.name,
    categoryId: cat.categoryId,
    grp: cat.grp,
    categorySource: "manual",
    isTransfer: cat.type === "transfer" ? 1 : 0,
    excludeFromReports: cat.type === "transfer" || cat.excludeFromBudget === 1 ? 1 : 0,
    needsReview: uncategorized ? 1 : 0,
    reviewReason: uncategorized ? "uncategorized" : "",
    reviewed: uncategorized ? 0 : 1,
    confirmedBy: uncategorized ? "" : actor,
  };
}

interface CategorizeOutcome {
  ops: SheetOp[];
  undoCells: UndoCell[];
  updatedTxnIds: string[];
  resolvedItemIds: string[];
}

/** The single category-change path (guide §3.1). Builds the sheet ops and
 *  updates the snapshot; the caller enqueues the ops as one action. */
async function categorizeCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  txnIds: string[],
  cat: CatRow,
  actor: string,
  today: string,
  resolveReview: boolean,
): Promise<CategorizeOutcome> {
  const db = ctx.db<typeof schema>();
  const ops: SheetOp[] = [];
  const undoCells: CategorizeOutcome["undoCells"] = [];
  const updatedTxnIds: string[] = [];
  const resolvedItemIds: string[] = [];
  const children = await db.select().from(schema.transactions).where(inArray(schema.transactions.splitParentId, txnIds));
  const parentIds = new Set(children.filter((c) => !c.deletedAt).map((c) => c.splitParentId));
  // Read each tab once, however many purchases are being filed.
  const txnIndex = await indexTab(ctx, dep, "TRANSACTIONS", "txn_id");
  const reviewIndex = resolveReview ? await indexTab(ctx, dep, "REVIEW_QUEUE", "item_id") : null;
  for (const txnId of txnIds) {
    if (parentIds.has(txnId)) {
      throw new Error("One of those purchases is split. Change the category of its parts instead.");
    }
    const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, txnId));
    if (!txn || txn.deletedAt) throw new Error("That transaction is no longer in the books.");
    const found = txnIndex(txnId);
    if (!found) throw new Error("That transaction is no longer in the sheet.");
    const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
    applyCategoryToEdit(edit, cat, actor, today);
    ops.push(...edit.ops());
    undoCells.push(...edit.undoCells());
    await db.update(schema.transactions).set(applyCategoryLocal(txn, cat, actor)).where(eq(schema.transactions.txnId, txnId));
    updatedTxnIds.push(txnId);
    if (resolveReview) {
      const open = await db
        .select()
        .from(schema.reviewItems)
        .where(and(eq(schema.reviewItems.txnId, txnId), eq(schema.reviewItems.status, "open")));
      for (const item of open) {
        const itemFound = reviewIndex?.(item.itemId);
        if (!itemFound) continue;
        const itemEdit = new RowEdit(itemFound, "REVIEW_QUEUE", "ledger");
        itemEdit.set("status", "resolved");
        itemEdit.set("resolved_at", today);
        itemEdit.set("resolution", `Filed under ${cat.name} in the app`);
        ops.push(...itemEdit.ops());
        undoCells.push(...itemEdit.undoCells());
        await db
          .update(schema.reviewItems)
          .set({ status: "resolved" })
          .where(eq(schema.reviewItems.itemId, item.itemId));
        resolvedItemIds.push(item.itemId);
      }
    }
  }
  return { ops, undoCells, updatedTxnIds, resolvedItemIds };
}

/** Spent per category for one month, from TRANSACTIONS only (M2), signed so
 *  refunds reduce spent (M1). Mirrors the client's adapter rules. */
async function spentByCategory(db: Db, month: string): Promise<Map<string, number>> {
  const txns = await db.select().from(schema.transactions).where(eq(schema.transactions.month, month));
  const cats = await db.select().from(schema.categoryMeta);
  const kindById = new Map(cats.map((c) => [c.categoryId, c.kind]));
  const accounts = await db.select().from(schema.accounts);
  const hiddenAccounts = new Set(
    accounts.filter((a) => !(a.includeInBudget === 1 && a.hideFromBudget === 0)).map((a) => a.accountId),
  );
  const parents = new Set(txns.filter((t) => t.splitParentId === "" && txns.some((c) => c.splitParentId === t.txnId)).map((t) => t.txnId));
  const out = new Map<string, number>();
  for (const t of txns) {
    if (t.deletedAt || parents.has(t.txnId) || t.paidFromGoalId) continue;
    if (hiddenAccounts.has(t.accountId)) continue;
    const uncategorized = UNCATEGORIZED_NAMES.has(t.category);
    if (uncategorized) continue;
    if (t.excludeFromReports && !t.isSplitChild) {
      // Excluded rows count only when their category is a normal spending
      // category whose exclusion came from the split-parent rule; the
      // adapter's rule: hidden = exclude flag unless uncategorized/split.
      continue;
    }
    const kind = kindById.get(t.categoryId) ?? "";
    if (kind === "transfer" || kind === "income") continue;
    if (!t.categoryId) continue;
    out.set(t.categoryId, (out.get(t.categoryId) ?? 0) + t.amount);
  }
  return out;
}

/** A category's amount for a month before moves: this-month edit, or the
 *  monthly amount (B5). */
async function basePlanned(db: Db, categoryId: string, month: string): Promise<number> {
  const [line] = await db
    .select()
    .from(schema.planLines)
    .where(and(eq(schema.planLines.categoryId, categoryId), eq(schema.planLines.month, month)));
  if (!line) {
    const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, categoryId));
    return cat?.baseMonthlyAmount ?? 0;
  }
  return line.override ?? line.monthly;
}

async function netMoves(db: Db, categoryId: string, month: string): Promise<number> {
  const moves = await db
    .select()
    .from(schema.budgetMoves)
    .where(and(eq(schema.budgetMoves.effectiveMonth, month), eq(schema.budgetMoves.status, "applied")));
  let net = 0;
  for (const m of moves) {
    if (m.toCategory === categoryId) net += m.amount;
    if (m.fromCategory === categoryId) net -= m.amount;
  }
  return net;
}

/** Goal figures from entries + account links (guide Part 2 goals model). */
function goalFigures(
  goal: typeof schema.goals.$inferSelect,
  entries: (typeof schema.goalEntries.$inferSelect)[],
  links: (typeof schema.goalAccounts.$inferSelect)[],
  accounts: (typeof schema.accounts.$inferSelect)[],
) {
  const balances = new Map(accounts.map((a) => [a.accountId, a.currentBalance ?? 0]));
  const whole = links.filter((l) => l.goalId === goal.goalId && l.mode === "whole").map((l) => l.accountId);
  const fromWhole = whole.reduce((s, id) => s + Math.max(0, balances.get(id) ?? 0), 0);
  const mine = entries.filter((e) => e.goalId === goal.goalId);
  // Set aside for a whole-account goal adds ON TOP of the balance until
  // the transfer arrives (Part 4.3); once the entry flips to moved, the
  // balance includes it and the entry adds nothing — same rule as the
  // client's goalSaved in money.ts.
  const wholeSetAside = mine
    .filter((e) => whole.includes(e.accountId) && e.state === "set_aside")
    .reduce((s, e) => s + e.amount, 0);
  // Part-mode entries count per account, capped at the link's fixed_amount
  // when one is set.
  const perAccount = new Map<string, number>();
  for (const e of mine) {
    if (whole.includes(e.accountId)) continue;
    perAccount.set(e.accountId, (perAccount.get(e.accountId) ?? 0) + e.amount);
  }
  let saved = fromWhole + wholeSetAside;
  for (const [accountId, sum] of perAccount) {
    const link = links.find((l) => l.goalId === goal.goalId && l.accountId === accountId);
    saved += link?.fixedAmount != null ? Math.min(sum, link.fixedAmount) : sum;
  }
  const spentFromGoal = mine.filter((e) => e.kind === "spend").reduce((s, e) => s - e.amount, 0);
  const progress = goal.spendingReducesProgress === 1 ? saved : saved + spentFromGoal;
  return { saved, progress };
}

/** Free money in an account: balance − all goal money in it (G1). A whole
 *  account has nothing free. */
function accountFreeCents(
  accountId: string,
  accounts: (typeof schema.accounts.$inferSelect)[],
  entries: (typeof schema.goalEntries.$inferSelect)[],
  links: (typeof schema.goalAccounts.$inferSelect)[],
): number | null {
  const account = accounts.find((a) => a.accountId === accountId);
  if (!account || account.currentBalance == null) return null;
  if (links.some((l) => l.accountId === accountId && l.mode === "whole")) return 0;
  const used = entries.filter((e) => e.accountId === accountId).reduce((s, e) => s + e.amount, 0);
  return Math.round((account.currentBalance - used) * 100);
}

async function settingsMap(db: Db): Promise<Map<string, string>> {
  const rows = await db.select().from(schema.settingsKv);
  return new Map(rows.filter((r) => !r.key.startsWith("__")).map((r) => [r.key, r.value]));
}

/** The schema_version this app knows (SETTINGS in the workbook). */
const KNOWN_SCHEMA_VERSION = 3;

export const SCHEMA_UPDATE_MESSAGE =
  "This sheet uses a newer layout than this app understands, so nothing was changed. The app needs an update before it can save again.";

/** Part 3.5 write-side guard: when the sheet's schema_version is newer
 *  than the app knows, the app "shows its last data, saves nothing and
 *  says it needs an update." Refresh already refuses (runRefresh); this
 *  guard covers the write path — every mutating action (through its
 *  handler and through enqueue) and the outbox drain — while reads
 *  continue from the last snapshot. The known version is the newest one
 *  the app has actually seen: the snapshot's SETTINGS rows, plus the
 *  version a refused refresh recorded in app_state (a refused refresh
 *  never swaps the snapshot, so without that record the app would go on
 *  believing the old version and keep writing). */
async function assertSchemaWritable(ctx: Ctx): Promise<void> {
  const db = ctx.db<typeof schema>();
  const map = await settingsMap(db);
  const snapshotVersion = Number(map.get("schema_version") ?? "0");
  const seenVersion = Number(await appStateGet(ctx, "schema_version_seen"));
  const version = Math.max(
    Number.isFinite(snapshotVersion) ? snapshotVersion : 0,
    Number.isFinite(seenVersion) ? seenVersion : 0,
  );
  if (version > KNOWN_SCHEMA_VERSION) {
    throw new Error(SCHEMA_UPDATE_MESSAGE);
  }
}

async function tzOf(db: Db): Promise<string> {
  const map = await settingsMap(db);
  return map.get("time_zone") ?? "America/Los_Angeles";
}

// ---------------------------------------------------------------------------
// Undo (F1): every action's payload says how to reverse it. Undo writes the
// old values back only where they are written as fresh ops, appends
// reversing rows for append-only logs, and marks rows deleted — it never
// removes a row (A3).
// ---------------------------------------------------------------------------

interface UndoPayload {
  kind: "cells" | "moves" | "goalEntry" | "import" | "split" | "addTxn" | "categoryDeactivate" | "goalDeactivate" | "owedBlank" | "items" | "ruleRow" | "ruleApply" | "ruleSaveApply" | "ruleRestore" | "promoteMerchant" | "none";
  /** promoteMerchant: the shop whose learned habit was promoted, and
   *  the usual category it had — undo restores the habit from these
   *  (its sheet cells ride in cells) and removes the rule it made. */
  merchant?: string;
  merchantDefault?: string;
  /** ruleRestore: the whole RULES row a deleteRule blanked, re-appended
   *  whole by undo. */
  ruleRow?: {
    ruleId: string; priority: number; name: string; matchType: string; matchValue: string;
    accountScope: string; amountCondition: string; actionCategory: string; actionNotes: string;
    source: string; active: number; conditionsJson: string; actionsJson: string; sentence: string;
  };
  /** ruleRow: a rule row this action appended (undo blanks it, or
   *  strips the append from the still-queued write — the owedBlank
   *  pattern). ruleApply: one "apply a rule to past purchases" step —
   *  its cells ride in cells above; splits, goal entries and review
   *  items it created are reversed from the fields below.
   *  ruleSaveApply (C126): ONE save that did up to three things — the
   *  rule itself (a new row rides in ruleId, an edit's old cells ride
   *  in cells), a "put above" reorder (its old priorities ride in
   *  cells) and an apply to past purchases (the ruleApply fields) —
   *  so ONE Undo takes back all of it. Before this kind, saveRuleV2
   *  with applyToPast returned only the apply's action id, and the
   *  toast's Undo left the rule standing in the list. */
  ruleId?: string;
  splits?: { parentTxnId: string; childIds: string[]; parentExcludeBefore: string }[];
  /** ruleApply: review items the application created (undo resolves them). */
  reviewItemIds?: string[];
  cells?: UndoCell[];
  /** addOwed: the appended row is found by this id at undo time (the fast
   *  save path returns before the append lands, so the row number is only
   *  known then — the same pattern as addTxn). */
  owedId?: string;
  /** saveItem/removeItem: the item rows the change appended (undo blanks
   *  them, or strips the append from the still-queued write) and the
   *  item rows it blanked (undo re-appends them whole). Row edits — to
   *  item rows, the plan, or a yearly amount — ride in cells above. */
  blankItemIds?: string[];
  restoreItems?: { itemId: string; categoryId: string; name: string; amount: number; period: string; dueMonth: number | null; firstMonth: string; lastMonth: string; currency?: string; autoCharge?: boolean; chargeDay?: number | null; chargeMonth?: number | null; rhythm?: string }[];
  moveIds?: string[];
  entry?: { entryId: string; goalId: string; accountId: string; amount: number; kind: string; txnId: string; state?: string; matchTxnId?: string };
  /** Set-aside goal entries created alongside a budget move (a give to a
   *  goal through moveBudget): undoing the move reverses these too. */
  goalEntries?: { entryId: string; goalId: string; accountId: string; amount: number; kind: string; txnId: string; state?: string; matchTxnId?: string }[];
  importId?: string;
  split?: { parentTxnId: string; childIds: string[]; parentExcludeBefore: string };
  txnId?: string;
  categoryId?: string;
  goalId?: string;
}

async function markUndone(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  original: typeof schema.actionLog.$inferSelect,
  undoActionId: string,
): Promise<SheetOp[]> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.actionLog)
    .set({ undoneBy: undoActionId })
    .where(eq(schema.actionLog.actionId, original.actionId));
  const headers = await tabHeaders(ctx, dep, "ledger", "ACTION_LOG");
  const col = headers.get("undone_by");
  if (!col) return [];
  return [{
    kind: "set", wb: "ledger", range: rng("ACTION_LOG", `${colLetter(col)}2`), values: [[undoActionId]],
    row: { col: headers.get("action_id") ?? 1, id: original.actionId }, optional: true,
  }];
}

/** One reversing goal entry (sheet op + local row) for an entry being
 *  undone. The reversal MIRRORS the original entry's state and match: the
 *  Checking forecast reads state and match_txn_id, so a reversal written
 *  as a plain moved entry never cancelled a set-aside in the forecast —
 *  undoing a set-aside left the forecast low. Mirroring makes the two
 *  entries net to exactly zero in the forecast, in goal progress, and in
 *  the account's free money. The original row in the snapshot is the
 *  source of truth for state/match (older payloads do not carry them). */
async function reversalEntryOp(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  entry: { entryId: string; goalId: string; accountId: string; amount: number; kind: string; txnId: string; state?: string; matchTxnId?: string },
  actor: string,
  today: string,
): Promise<SheetOp> {
  const db = ctx.db<typeof schema>();
  const [orig] = await db.select().from(schema.goalEntries).where(eq(schema.goalEntries.entryId, entry.entryId));
  const state = orig?.state ?? entry.state ?? "moved";
  const matchTxnId = orig?.matchTxnId ?? entry.matchTxnId ?? "";
  const headers = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");
  const reversalId = newId("GE");
  await db.insert(schema.goalEntries).values({
    entryId: reversalId,
    goalId: entry.goalId,
    date: today,
    amount: -entry.amount,
    kind: entry.kind,
    txnId: entry.txnId,
    accountId: entry.accountId,
    note: `Undoes ${entry.entryId}`,
    createdBy: actor,
    state,
    matchTxnId,
  });
  return {
    kind: "append",
    wb: "ledger",
    range: "GOAL_ENTRIES",
    values: [
      fullRow(headers, {
        entry_id: reversalId,
        goal_id: entry.goalId,
        date: today,
        amount: -entry.amount,
        kind: entry.kind,
        txn_id: entry.txnId,
        account_id: entry.accountId,
        note: `Undoes ${entry.entryId}`,
        created_by: actor,
        state,
        match_txn_id: matchTxnId,
      }),
    ],
    keyCols: 1,
  };
}

async function applyUndo(ctx: Ctx, original: typeof schema.actionLog.$inferSelect): Promise<QueuedResult> {
  const dep = await requireDeployment(ctx);
  const db = ctx.db<typeof schema>();
  if (original.undoneBy) throw new Error("That change was already undone.");
  const payload = JSON.parse(original.payload || "{}") as { undo?: UndoPayload };
  const undo = payload.undo ?? { kind: "none" as const };
  const actor = actorOf(ctx);
  const tz = await tzOf(db);
  const today = todayInTz(tz);
  const actionId = newId("ACT");
  const ops: SheetOp[] = [];
  let summary = `Undid: ${original.summary}`;

  if (undo.kind === "cells") {
    for (const c of undo.cells ?? []) ops.push({ kind: "set", ...c });
  } else if (undo.kind === "moves") {
    const headers = await tabHeaders(ctx, dep, "ledger", "BUDGET_MOVES");
    const rows: CellValue[][] = [];
    for (const moveId of undo.moveIds ?? []) {
      const [m] = await db.select().from(schema.budgetMoves).where(eq(schema.budgetMoves.moveId, moveId));
      if (!m) continue;
      const reversalId = newId("MV");
      rows.push(
        fullRow(headers, {
          move_id: reversalId,
          created_at: new Date().toISOString(),
          applied_at: new Date().toISOString(),
          effective_month: m.effectiveMonth,
          from_category: m.toCategory,
          to_category: m.fromCategory,
          amount: m.amount,
          move_type: "reversal",
          from_remaining_before: "",
          to_remaining_before: "",
          reason: `Undoes move ${m.moveId}`,
          requested_by: actor,
          status: "applied",
          reverses_move_id: m.moveId,
          sheet_ref: "",
        }),
      );
      await db.insert(schema.budgetMoves).values({
        moveId: reversalId,
        createdAt: new Date().toISOString(),
        effectiveMonth: m.effectiveMonth,
        fromCategory: m.toCategory,
        toCategory: m.fromCategory,
        amount: m.amount,
        moveType: "reversal",
        reason: `Undoes move ${m.moveId}`,
        requestedBy: actor,
        status: "applied",
        reversesMoveId: m.moveId,
      });
    }
    if (rows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "BUDGET_MOVES", values: rows, keyCols: 1 });
    // A give to a goal through these moves also set money aside for the
    // goal: reverse those entries too, or the goal would keep money the
    // budget no longer gives it and the forecast would stay low.
    for (const entry of undo.goalEntries ?? []) {
      ops.push(await reversalEntryOp(ctx, dep, entry, actor, today));
    }
  } else if (undo.kind === "goalEntry" && undo.entry) {
    ops.push(await reversalEntryOp(ctx, dep, undo.entry, actor, today));
    if (undo.entry.kind === "spend" && undo.entry.txnId) {
      const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", undo.entry.txnId);
      if (found) {
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("paid_from_goal_id", "");
        ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
        await db
          .update(schema.transactions)
          .set({ paidFromGoalId: "" })
          .where(eq(schema.transactions.txnId, undo.entry.txnId));
      }
    }
  } else if (undo.kind === "import" && undo.importId) {
    const result = await undoImportCore(ctx, dep, undo.importId, true);
    summary = `Undid the import of ${result.count} purchases`;
    // undoImportCore enqueued its own write; still log this undo below.
    ops.push(...result.extraOps);
  } else if (undo.kind === "split" && undo.split) {
    for (const childId of undo.split.childIds) {
      const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", childId);
      if (!found) continue;
      const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
      edit.set("deleted_at", new Date().toISOString());
      ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      await db.update(schema.transactions).set({ deletedAt: new Date().toISOString() }).where(eq(schema.transactions.txnId, childId));
    }
    const parent = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", undo.split.parentTxnId);
    if (parent) {
      const edit = new RowEdit(parent, "TRANSACTIONS", "ledger");
      edit.set("exclude_from_reports", undo.split.parentExcludeBefore);
      ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      await db
        .update(schema.transactions)
        .set({ excludeFromReports: undo.split.parentExcludeBefore === YES ? 1 : 0 })
        .where(eq(schema.transactions.txnId, undo.split.parentTxnId));
    }
  } else if (undo.kind === "addTxn" && undo.txnId) {
    const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", undo.txnId);
    if (found) {
      const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
      edit.set("deleted_at", new Date().toISOString());
      ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      await db.update(schema.transactions).set({ deletedAt: new Date().toISOString() }).where(eq(schema.transactions.txnId, undo.txnId));
    }
  } else if (undo.kind === "owedBlank" && undo.owedId) {
    // The append may not have landed yet (fast save path): if this
    // action's write is still queued untouched, drop the OWED append from
    // it so the row never lands. Otherwise blank the landed row in place,
    // exactly the row the old post-drain lookup used to name.
    const [queuedWrite] = await db.select().from(schema.pendingWrites).where(eq(schema.pendingWrites.actionId, original.actionId));
    let cancelled = false;
    if (queuedWrite && queuedWrite.status === "pending" && queuedWrite.stepsDone === 0) {
      const queuedOps = JSON.parse(queuedWrite.opsJson) as SheetOp[];
      const kept = queuedOps.filter((op) => !(op.kind === "append" && op.range === "OWED"));
      if (kept.length !== queuedOps.length) {
        await db.update(schema.pendingWrites).set({ opsJson: JSON.stringify(kept) }).where(eq(schema.pendingWrites.id, queuedWrite.id));
        cancelled = true;
      }
    }
    if (!cancelled) {
      const found = await findRowById(ctx, dep, "ledger", "OWED", "owed_id", undo.owedId);
      if (found) {
        ops.push({
          kind: "set",
          wb: "ledger",
          range: rng("OWED", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
          values: [found.row.map(() => "")],
        });
      }
    }
    await db.delete(schema.owedItems).where(eq(schema.owedItems.owedId, undo.owedId));
  } else if (undo.kind === "items") {
    for (const c of undo.cells ?? []) ops.push({ kind: "set", ...c });
    // Rows the change appended: if its write is still queued untouched,
    // strip the ITEMS appends from it so they never land (the owedBlank
    // pattern); otherwise blank the landed rows in place.
    const [queuedWrite] = await db.select().from(schema.pendingWrites).where(eq(schema.pendingWrites.actionId, original.actionId));
    let cancelled = false;
    if (queuedWrite && queuedWrite.status === "pending" && queuedWrite.stepsDone === 0) {
      const queuedOps = JSON.parse(queuedWrite.opsJson) as SheetOp[];
      const kept = queuedOps.filter((op) => !(op.kind === "append" && op.range === "ITEMS"));
      if (kept.length !== queuedOps.length) {
        await db.update(schema.pendingWrites).set({ opsJson: JSON.stringify(kept) }).where(eq(schema.pendingWrites.id, queuedWrite.id));
        cancelled = true;
      }
    }
    if (!cancelled) {
      for (const itemId of undo.blankItemIds ?? []) {
        const found = await findRowById(ctx, dep, "ledger", "ITEMS", "item_id", itemId);
        if (found) {
          ops.push({
            kind: "set",
            wb: "ledger",
            range: rng("ITEMS", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
            values: [found.row.map(() => "")],
          });
        }
      }
    }
    for (const itemId of undo.blankItemIds ?? []) {
      await db.delete(schema.budgetItems).where(eq(schema.budgetItems.itemId, itemId));
    }
    // Rows the change blanked come back whole.
    const restored = undo.restoreItems ?? [];
    if (restored.length > 0) {
      const headers = await tabHeaders(ctx, dep, "ledger", "ITEMS");
      ops.push({
        kind: "append", wb: "ledger", range: "ITEMS", keyCols: 1,
        values: restored.map((r) => fullRow(headers, {
          charged_automatically: r.autoCharge === true ? "yes" : "no",
          charge_day: r.chargeDay ?? "", charge_month: r.chargeMonth ?? "",
          item_id: r.itemId, category_id: r.categoryId, name: r.name, amount: r.amount,
          period: r.period, due_month: r.dueMonth ?? "", first_month: r.firstMonth, last_month: r.lastMonth,
          currency: r.currency ?? "", rhythm: r.rhythm ?? "",
        })),
      });
      for (const r of restored) {
        await db.insert(schema.budgetItems).values({
          itemId: r.itemId, categoryId: r.categoryId, name: r.name, amount: r.amount,
          period: r.period, dueMonth: r.dueMonth, firstMonth: r.firstMonth, lastMonth: r.lastMonth,
          currency: r.currency ?? "",
          autoCharge: r.autoCharge === true ? 1 : 0, chargeDay: r.chargeDay ?? null, chargeMonth: r.chargeMonth ?? null,
          rhythm: r.rhythm ?? "",
        });
      }
    }
  } else if (undo.kind === "categoryDeactivate" && undo.categoryId) {
    const found = await findRowById(ctx, dep, "ledger", "CATEGORIES", "category_id", undo.categoryId);
    if (found) {
      const edit = new RowEdit(found, "CATEGORIES", "ledger");
      edit.set("active", NO);
      ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      await db.update(schema.categoryMeta).set({ active: 0 }).where(eq(schema.categoryMeta.categoryId, undo.categoryId));
    }
  } else if (undo.kind === "goalDeactivate" && undo.goalId) {
    const found = await findRowById(ctx, dep, "ledger", "GOALS", "goal_id", undo.goalId);
    if (found) {
      const edit = new RowEdit(found, "GOALS", "ledger");
      edit.set("active", NO);
      edit.set("status", "archived");
      ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      await db.update(schema.goals).set({ active: 0, status: "archived" }).where(eq(schema.goals.goalId, undo.goalId));
    }
  } else if (undo.kind === "ruleRow" && undo.ruleId) {
    // A rule this action added: strip its RULES append from the queued
    // write when it has not landed yet, else blank the landed row.
    const [queuedWrite] = await db.select().from(schema.pendingWrites).where(eq(schema.pendingWrites.actionId, original.actionId));
    let cancelled = false;
    if (queuedWrite && queuedWrite.status === "pending" && queuedWrite.stepsDone === 0) {
      const queuedOps = JSON.parse(queuedWrite.opsJson) as SheetOp[];
      const kept = queuedOps.filter((op) => !(op.kind === "append" && op.range === "RULES"));
      if (kept.length !== queuedOps.length) {
        await db.update(schema.pendingWrites).set({ opsJson: JSON.stringify(kept) }).where(eq(schema.pendingWrites.id, queuedWrite.id));
        cancelled = true;
      }
    }
    if (!cancelled) {
      const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", undo.ruleId);
      if (found) {
        ops.push({
          kind: "set",
          wb: "ledger",
          range: rng("RULES", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
          values: [found.row.map(() => "")],
        });
      }
    }
    await db.delete(schema.rules).where(eq(schema.rules.ruleId, undo.ruleId));
  } else if (undo.kind === "ruleRestore" && undo.ruleRow) {
    const r = undo.ruleRow;
    const headers = await tabHeaders(ctx, dep, "ledger", "RULES");
    ops.push({
      kind: "append", wb: "ledger", range: "RULES", keyCols: 1,
      values: [fullRow(headers, {
        rule_id: r.ruleId, priority: r.priority, name: r.name, match_type: r.matchType, match_value: r.matchValue,
        account_scope: r.accountScope, amount_condition: r.amountCondition, action_category: r.actionCategory,
        action_notes: r.actionNotes, source: r.source, active: r.active === 1 ? YES : NO,
        conditions_json: r.conditionsJson, actions_json: r.actionsJson, sentence: r.sentence,
      })],
    });
    await db.insert(schema.rules).values({
      ruleId: r.ruleId, priority: r.priority, name: r.name, matchType: r.matchType, matchValue: r.matchValue,
      accountScope: r.accountScope, amountCondition: r.amountCondition, actionCategory: r.actionCategory,
      actionNotes: r.actionNotes, source: r.source, active: r.active,
      conditionsJson: r.conditionsJson, actionsJson: r.actionsJson, sentence: r.sentence,
    });
  } else if (undo.kind === "ruleApply" || undo.kind === "ruleSaveApply") {
    for (const c of undo.cells ?? []) ops.push({ kind: "set", ...c });
    for (const s of undo.splits ?? []) {
      for (const childId of s.childIds) {
        const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", childId);
        if (!found) continue;
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("deleted_at", new Date().toISOString());
        ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
        await db.update(schema.transactions).set({ deletedAt: new Date().toISOString() }).where(eq(schema.transactions.txnId, childId));
      }
      const parent = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", s.parentTxnId);
      if (parent) {
        const edit = new RowEdit(parent, "TRANSACTIONS", "ledger");
        edit.set("exclude_from_reports", s.parentExcludeBefore);
        ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
        await db
          .update(schema.transactions)
          .set({ excludeFromReports: s.parentExcludeBefore === YES ? 1 : 0 })
          .where(eq(schema.transactions.txnId, s.parentTxnId));
      }
    }
    for (const entry of undo.goalEntries ?? []) {
      ops.push(await reversalEntryOp(ctx, dep, entry, actor, today));
    }
    for (const itemId of undo.reviewItemIds ?? []) {
      const found = await findRowById(ctx, dep, "ledger", "REVIEW_QUEUE", "item_id", itemId);
      if (found) {
        const edit = new RowEdit(found, "REVIEW_QUEUE", "ledger");
        edit.set("status", "resolved");
        edit.set("resolved_at", today);
        edit.set("resolution", "The rule change was undone");
        ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
      }
      await db.update(schema.reviewItems).set({ status: "resolved" }).where(eq(schema.reviewItems.itemId, itemId));
    }
    // C126: the combined save also made (or remade) a rule — taking
    // the application back is only half the Undo; the rule itself
    // goes too, by the ruleRow pattern (promoteMerchant's shape).
    if (undo.kind === "ruleSaveApply" && undo.ruleId) {
      const [queuedWrite] = await db.select().from(schema.pendingWrites).where(eq(schema.pendingWrites.actionId, original.actionId));
      let cancelled = false;
      if (queuedWrite && queuedWrite.status === "pending" && queuedWrite.stepsDone === 0) {
        const queuedOps = JSON.parse(queuedWrite.opsJson) as SheetOp[];
        const kept = queuedOps.filter((op) => !(op.kind === "append" && op.range === "RULES"));
        if (kept.length !== queuedOps.length) {
          await db.update(schema.pendingWrites).set({ opsJson: JSON.stringify(kept) }).where(eq(schema.pendingWrites.id, queuedWrite.id));
          cancelled = true;
        }
      }
      if (!cancelled) {
        const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", undo.ruleId);
        if (found) {
          ops.push({
            kind: "set",
            wb: "ledger",
            range: rng("RULES", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
            values: [found.row.map(() => "")],
          });
        }
      }
      await db.delete(schema.rules).where(eq(schema.rules.ruleId, undo.ruleId));
    }
  } else if (undo.kind === "promoteMerchant" && undo.ruleId) {
    // The habit comes back (the cells the promotion cleared, restored)
    // and the rule it made goes away — the ruleRow pattern: strip its
    // RULES append from the still-queued write when it has not landed
    // yet, else blank the landed row.
    for (const c of undo.cells ?? []) ops.push({ kind: "set", ...c });
    if (undo.merchant) {
      await db
        .update(schema.merchantMappings)
        .set({ defaultCategory: undo.merchantDefault ?? "" })
        .where(eq(schema.merchantMappings.merchant, undo.merchant));
    }
    const [queuedWrite] = await db.select().from(schema.pendingWrites).where(eq(schema.pendingWrites.actionId, original.actionId));
    let cancelled = false;
    if (queuedWrite && queuedWrite.status === "pending" && queuedWrite.stepsDone === 0) {
      const queuedOps = JSON.parse(queuedWrite.opsJson) as SheetOp[];
      const kept = queuedOps.filter((op) => !(op.kind === "append" && op.range === "RULES"));
      if (kept.length !== queuedOps.length) {
        await db.update(schema.pendingWrites).set({ opsJson: JSON.stringify(kept) }).where(eq(schema.pendingWrites.id, queuedWrite.id));
        cancelled = true;
      }
    }
    if (!cancelled) {
      const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", undo.ruleId);
      if (found) {
        ops.push({
          kind: "set",
          wb: "ledger",
          range: rng("RULES", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
          values: [found.row.map(() => "")],
        });
      }
    }
    await db.delete(schema.rules).where(eq(schema.rules.ruleId, undo.ruleId));
  } else if (undo.kind === "none") {
    throw new Error("That change cannot be undone from here.");
  }

  ops.push(...(await markUndone(ctx, dep, original, actionId)));
  const queued = await enqueue(ctx, {
    actionId,
    label: summary,
    entityKey: `undo:${original.actionId}`,
    lane: "now",
    ops,
    logRow: actionLogRow(actionId, ctx, "undo", summary, original.actionId, {}),
    summary,
    action: "undo",
    undoOf: original.actionId,
    payload: {},
  });
  await drainQueue(ctx).catch(() => undefined);
  await runRefresh(ctx, true).catch(() => undefined);
  return queued;
}

// ---------------------------------------------------------------------------
/**
 * Q5 + C116: an import in the app follows the same steps as the bank
 * sync — the household's rules first (priority order), then learned
 * shops. The deciding function is the ONE shared rule engine
 * (client/src/rules.ts applyRules): legacy rows are read through
 * legacyToDef, which reproduces the old matching exactly (merchant_eq /
 * merchant_contains test the merchant and the raw text, statement_*
 * test the raw text only, an account scope list must name the account,
 * and an amount condition reads "(gt|lt|eq) N (expense|income)" with
 * money out positive).
 */
type RuleRow = typeof schema.rules.$inferSelect;
type CatRowForRules = typeof schema.categoryMeta.$inferSelect;

/** The engine's view of the household, from snapshot rows. */
function ruleContextOf(
  cats: CatRowForRules[],
  accounts: (typeof schema.accounts.$inferSelect)[],
  goals: (typeof schema.goals.$inferSelect)[],
  recurring: (typeof schema.recurringItems.$inferSelect)[],
  groups: GroupDef[] = DEFAULT_GROUPS,
): RuleContext {
  const incomeCategoryIdBySource = new Map<string, string>();
  for (const c of cats) {
    if (c.type === "income" || c.kind === "income") incomeCategoryIdBySource.set(normText(c.name), c.categoryId);
  }
  return {
    categoryIds: new Set(cats.filter((c) => c.categoryId).map((c) => c.categoryId)),
    categoryNameById: new Map(cats.map((c) => [c.categoryId, c.name])),
    groupIds: new Set(groups.map((g) => g.id)),
    groupNameById: new Map(groups.map((g) => [g.id, g.name])),
    accountIds: new Set(accounts.map((a) => a.accountId)),
    accountNameById: new Map(accounts.map((a) => [a.accountId, a.name])),
    goalIds: new Set(goals.map((g) => g.goalId)),
    recurringIds: new Set(recurring.map((r) => r.recurringId)),
    transferCategoryId: cats.find((c) => c.type === "transfer" || c.kind === "transfer")?.categoryId ?? "",
    incomeCategoryIdBySource,
  };
}

/** Working defs for stored rule rows (builder JSON when present, the
 *  legacy reading otherwise), in priority order. */
function ruleDefsOf(rows: RuleRow[], cats: CatRowForRules[]): RuleDef[] {
  const byName = new Map(cats.map((c) => [normText(c.name), c.categoryId]));
  return rows
    .map((r) => defFromRow({ ...r, active: r.active === 1 }, byName))
    .sort((a, b) => a.priority - b.priority);
}

/** Display names for a rule's plain sentence. */
function ruleNamesOf(
  cats: CatRowForRules[],
  accounts: (typeof schema.accounts.$inferSelect)[],
  goals: (typeof schema.goals.$inferSelect)[],
  recurring: (typeof schema.recurringItems.$inferSelect)[],
  currency: string,
  groups: GroupDef[] = DEFAULT_GROUPS,
): RuleNames {
  const catName = new Map(cats.map((c) => [c.categoryId, c.name]));
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const acctName = new Map(accounts.map((a) => [a.accountId, a.name]));
  const goalName = new Map(goals.map((g) => [g.goalId, g.name]));
  const billName = new Map(recurring.map((r) => [r.recurringId, r.merchant]));
  return {
    category: (id) => catName.get(id) ?? "a category",
    group: (id) => groupName.get(id) ?? "a group",
    account: (id) => acctName.get(id) ?? "an account",
    goal: (id) => goalName.get(id) ?? "a goal",
    bill: (id) => billName.get(id) ?? "a recurring charge",
    currency,
  };
}

interface RuleWorld {
  cats: CatRowForRules[];
  accounts: (typeof schema.accounts.$inferSelect)[];
  goals: (typeof schema.goals.$inferSelect)[];
  recurring: (typeof schema.recurringItems.$inferSelect)[];
  ruleRows: RuleRow[];
  defs: RuleDef[];
  rctx: RuleContext;
  names: RuleNames;
  currency: string;
  /** C141: each category's resolved group id, for rule purchases. */
  groupIdByCatId: Map<string, string>;
}

async function loadRuleWorld(db: Db): Promise<RuleWorld> {
  const [cats, accounts, goals, recurring, ruleRows, settings] = await Promise.all([
    db.select().from(schema.categoryMeta),
    db.select().from(schema.accounts),
    db.select().from(schema.goals),
    db.select().from(schema.recurringItems),
    db.select().from(schema.rules),
    db.select().from(schema.settingsKv),
  ]);
  const currency = settings.find((s) => s.key === "currency")?.value || "USD";
  const groups = parseGroupsSetting(settings.find((s) => s.key === "category_groups")?.value);
  const countryId = settings.find((s) => s.key === "country")?.value || null;
  const groupIdByCatId = new Map(cats.map((c) => [c.categoryId, resolveGroupId(groups, countryId, c)]));
  const rctx = ruleContextOf(cats, accounts, goals, recurring, groups);
  return {
    cats, accounts, goals, recurring, ruleRows,
    defs: ruleDefsOf(ruleRows, cats),
    rctx,
    names: ruleNamesOf(cats, accounts, goals, recurring, currency, groups),
    currency,
    groupIdByCatId,
  };
}

/** The category cells a RULE files a purchase under: like the §3.1
 *  hand path, but the decider is a rule — category_source "rule" and
 *  nobody's name in confirmed_by. */
function applyRuleCategoryToEdit(edit: RowEdit, cat: CatRowForRules, today: string): void {
  const uncategorized = cat.name === "Uncategorized";
  const excluded = cat.type === "transfer" || cat.excludeFromBudget === 1 ? YES : NO;
  edit.set("category", cat.name);
  edit.set("group", cat.grp);
  edit.set("category_source", "rule");
  edit.set("exclude_from_reports", excluded);
  edit.set("needs_review", uncategorized ? "uncategorized" : "");
  edit.set("updated_at", today);
  edit.set("reviewed", uncategorized ? NO : YES);
  edit.set("category_id", cat.categoryId);
  edit.set("confirmed_by", "");
}

/**
 * Apply the whole rule set to past purchases (C114): one action, one
 * Activity entry, one Undo. Closed months are skipped unless asked
 * for. A hand-set category is never overwritten (the engine already
 * withholds category, split, transfer and income outcomes from
 * hand-set purchases). Running it twice changes nothing the second
 * time: every effect is checked against the purchase as it now stands
 * (the note is not added twice, a goal is never counted twice, a
 * split parent is no longer a candidate).
 */
/** The apply itself, without its Activity step: the sheet ops and
 *  the undo payload that reverses them. applyRulesToPast wraps this
 *  in its own action; saveRuleV2 (C126) folds it into the save's ONE
 *  action so a single Undo takes back the rule and the application
 *  together. */
async function applyRulesToPastCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  world: RuleWorld,
  opts: { includeClosedMonths: boolean; arrivals?: ReadonlySet<string> },
): Promise<{ ops: SheetOp[]; undo: UndoPayload; count: number }> {
  const db = ctx.db<typeof schema>();
  const actor = actorOf(ctx);
  const today = todayInTz(await tzOf(db));
  const { rctx, defs } = world;
  const catById = new Map(world.cats.map((c) => [c.categoryId, c]));
  const settings = await db.select().from(schema.settingsKv);
  const closedMonths = new Set(
    settings.filter((s) => s.key.startsWith("closed:") && s.value).map((s) => s.key.slice("closed:".length)),
  );
  const allTxns = await db.select().from(schema.transactions);
  const live = allTxns.filter((t) => !t.deletedAt);
  const pairById = new Map<string, typeof schema.transactions.$inferSelect>();
  for (const t of live) if (t.transferPairId) pairById.set(t.transferPairId, t);
  const ownerByAccount = new Map(world.accounts.map((a) => [a.accountId, a.owner]));
  const parentIds = new Set(live.filter((t) => t.splitParentId).map((t) => t.splitParentId));
  const existingGoalKeys = new Set(
    (await db.select().from(schema.goalEntries)).map((e) => `${e.goalId}|${e.txnId}`),
  );
  const openReviews = (await db.select().from(schema.reviewItems)).filter((r) => r.status === "open");
  const openReviewTxnIds = new Set(openReviews.map((r) => r.txnId));
  const reviewIndex = openReviews.length > 0 ? await indexTab(ctx, dep, "REVIEW_QUEUE", "item_id") : null;
  // For purchases that just arrived, ids follow from the purchase: if two
  // copies of the app file the same one, the second append finds the row
  // already there and adds nothing.
  const idFor = (prefix: string, txnId: string, part: string): string => (opts.arrivals ? `${prefix}_${txnId}_${part}` : newId(prefix));
  const txnIndex = await indexTab(ctx, dep, "TRANSACTIONS", "txn_id");
  const txnHeaders = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
  const rqHeaders = await tabHeaders(ctx, dep, "ledger", "REVIEW_QUEUE");
  const geHeaders = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");

  const ops: SheetOp[] = [];
  const undoCells: NonNullable<UndoPayload["cells"]> = [];
  const splits: NonNullable<UndoPayload["splits"]> = [];
  const goalEntryPayloads: NonNullable<UndoPayload["goalEntries"]> = [];
  const reviewItemIds: string[] = [];
  const childRows: CellValue[][] = [];
  const rqRows: CellValue[][] = [];
  const geRows: CellValue[][] = [];
  let changedCount = 0;

  for (const t of live) {
    if (t.isSplitChild || parentIds.has(t.txnId)) continue;
    if (opts.arrivals && !opts.arrivals.has(t.txnId)) continue;
    if (!opts.includeClosedMonths && closedMonths.has(t.month)) continue;
    // The bank sync already used the old-format rules, and then matched the
    // two sides of a transfer. That match stands: only a rule made in the
    // builder may change an arriving transfer.
    const mine = opts.arrivals && t.transferPairId ? defs.filter((d) => !d.legacy) : defs;
    const outcome = applyRules(mine, rulePurchaseOf(t, pairById, ownerByAccount, world.groupIdByCatId), rctx);
    if (outcome.matchedRuleIds.length === 0) continue;
    const found = txnIndex(t.txnId);
    if (!found) continue;
    const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
    const local: Partial<typeof schema.transactions.$inferSelect> = {};
    let changed = false;

    // Split first: it replaces the purchase's own category entirely.
    if (outcome.split) {
      const childIds: string[] = [];
      for (const [n, part] of outcome.split.parts.entries()) {
        const partCat = catById.get(part.categoryId);
        if (!partCat) continue;
        const childId = idFor("TX", t.txnId, String(n + 1));
        childIds.push(childId);
        const partAmount = part.cents / 100;
        childRows.push(fullRow(txnHeaders, {
          txn_id: childId, date: t.date, account_id: t.accountId, account_name: t.accountName,
          merchant_clean: outcome.renameTo ?? t.merchant, description_raw: t.description, amount: partAmount,
          category: partCat.name, group: partCat.grp, category_source: "rule",
          split_parent_id: t.txnId, is_split_child: YES, transfer_pair_id: "",
          exclude_from_reports: partCat.type === "transfer" || partCat.excludeFromBudget === 1 ? YES : NO,
          needs_review: "", note: "", source: "split", source_ref: childId,
          created_at: today, updated_at: today, tags: t.tags, reviewed: YES,
          category_id: partCat.categoryId, pending: t.pending ? YES : NO, pending_source_ref: t.pendingSourceRef,
          paid_from_goal_id: "", confirmed_by: "", import_id: "", deleted_at: "",
        }));
        await db.insert(schema.transactions).values({
          txnId: childId, date: t.date, month: t.month, accountId: t.accountId, accountName: t.accountName,
          merchant: outcome.renameTo ?? t.merchant, description: t.description, amount: partAmount,
          category: partCat.name, categoryId: partCat.categoryId, grp: partCat.grp, categorySource: "rule",
          excludeFromReports: partCat.type === "transfer" || partCat.excludeFromBudget === 1 ? 1 : 0,
          note: "", source: "split", sourceRef: childId, splitParentId: t.txnId, isSplitChild: 1,
          tags: t.tags, reviewed: 1, pending: t.pending,
        });
      }
      if (childIds.length > 0) {
        const parentExcludeBefore = cell(found.row, found.headers, "exclude_from_reports") || NO;
        edit.set("exclude_from_reports", YES);
        edit.set("updated_at", today);
        if (outcome.renameTo && outcome.renameTo !== t.merchant) {
          edit.set("merchant_clean", outcome.renameTo);
          local.merchant = outcome.renameTo;
        }
        local.excludeFromReports = 1;
        splits.push({ parentTxnId: t.txnId, childIds, parentExcludeBefore });
        changed = true;
      }
    } else {
      // Category: the winning category action, a transfer mark, or an
      // income mark (which files under the pay source's category).
      let targetCat: CatRowForRules | undefined;
      if (outcome.categoryId) targetCat = catById.get(outcome.categoryId);
      else if (outcome.transfer && rctx.transferCategoryId) targetCat = catById.get(rctx.transferCategoryId);
      else if (outcome.income) {
        const id = rctx.incomeCategoryIdBySource.get(normText(outcome.income.sourceName));
        if (id) targetCat = catById.get(id);
      }
      if (targetCat && targetCat.categoryId !== t.categoryId) {
        applyRuleCategoryToEdit(edit, targetCat, today);
        Object.assign(local, {
          category: targetCat.name, categoryId: targetCat.categoryId, grp: targetCat.grp,
          categorySource: "rule",
          isTransfer: targetCat.type === "transfer" ? 1 : 0,
          excludeFromReports: targetCat.type === "transfer" || targetCat.excludeFromBudget === 1 ? 1 : 0,
          needsReview: targetCat.name === "Uncategorized" ? 1 : 0,
          reviewReason: targetCat.name === "Uncategorized" ? "uncategorized" : "",
          reviewed: targetCat.name === "Uncategorized" ? 0 : 1,
          confirmedBy: "",
        });
        changed = true;
      }
      if (outcome.renameTo && outcome.renameTo !== t.merchant) {
        edit.set("merchant_clean", outcome.renameTo);
        local.merchant = outcome.renameTo;
        changed = true;
      }
      if (outcome.exclude && !t.excludeFromReports) {
        edit.set("exclude_from_reports", YES);
        local.excludeFromReports = 1;
        changed = true;
      }
      if (outcome.reviewed && (t.needsReview === 1 || t.reviewed === 0)) {
        edit.set("reviewed", YES);
        edit.set("needs_review", "");
        local.reviewed = 1;
        local.needsReview = 0;
        local.reviewReason = "";
        changed = true;
      }
    }

    // Labels add up; a note is appended, never replacing a person's.
    const haveLabels = new Set((t.tags ?? "").split(",").map((x) => normText(x)));
    const newLabels = outcome.labels.filter((l) => !haveLabels.has(normText(l)));
    if (newLabels.length > 0) {
      const merged = [...(t.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean), ...newLabels].join(", ");
      edit.set("tags", merged);
      local.tags = merged;
      changed = true;
    }
    if (outcome.noteText && !(t.note ?? "").includes(outcome.noteText)) {
      const merged = t.note ? `${t.note}\n${outcome.noteText}` : outcome.noteText;
      edit.set("note", merged);
      local.note = merged;
      changed = true;
    }

    // Filed or split now, so the question "which category?" is answered.
    if (local.categoryId || outcome.split) {
      for (const item of openReviews) {
        if (item.txnId !== t.txnId || item.issue !== "uncategorized") continue;
        const row = reviewIndex?.(item.itemId);
        if (!row) continue;
        const itemEdit = new RowEdit(row, "REVIEW_QUEUE", "ledger");
        itemEdit.set("status", "resolved");
        itemEdit.set("resolved_at", today);
        itemEdit.set("resolution", "Filed by a rule");
        ops.push(...itemEdit.ops());
        undoCells.push(...itemEdit.undoCells());
        await db.update(schema.reviewItems).set({ status: "resolved" }).where(eq(schema.reviewItems.itemId, item.itemId));
        openReviewTxnIds.delete(t.txnId);
      }
    }

    if (edit.size > 0) {
      ops.push(...edit.ops());
      undoCells.push(...edit.undoCells());
      await db.update(schema.transactions).set(local).where(eq(schema.transactions.txnId, t.txnId));
    }

    // Count toward a goal — never twice for the same purchase.
    if (outcome.goal && !existingGoalKeys.has(`${outcome.goal.goalId}|${t.txnId}`)) {
      const entryId = idFor("GE", t.txnId, outcome.goal.goalId);
      const ruleName = defs.find((d) => d.ruleId === outcome.goal!.ruleId)?.name ?? "a rule";
      geRows.push(fullRow(geHeaders, {
        entry_id: entryId, goal_id: outcome.goal.goalId, date: today, amount: outcome.goal.cents / 100,
        kind: "contribution", txn_id: t.txnId, account_id: t.accountId,
        note: `Counted by the rule “${ruleName}”`, created_by: actor, state: "moved", match_txn_id: "",
      }));
      await db.insert(schema.goalEntries).values({
        entryId, goalId: outcome.goal.goalId, date: today, amount: outcome.goal.cents / 100,
        kind: "contribution", txnId: t.txnId, accountId: t.accountId,
        note: `Counted by the rule “${ruleName}”`, createdBy: actor, state: "moved", matchTxnId: "",
      });
      goalEntryPayloads.push({
        entryId, goalId: outcome.goal.goalId, accountId: t.accountId,
        amount: outcome.goal.cents / 100, kind: "contribution", txnId: t.txnId, state: "moved", matchTxnId: "",
      });
      existingGoalKeys.add(`${outcome.goal.goalId}|${t.txnId}`);
      changed = true;
    }

    // Link to a bill: the bill's row names this purchase as its payment.
    if (outcome.billRecurringId) {
      const rec = world.recurring.find((r) => r.recurringId === outcome.billRecurringId);
      if (rec && rec.paidTxnId !== t.txnId) {
        const recFound = await findRowById(ctx, dep, "ledger", "RECURRING", "recurring_id", rec.recurringId);
        if (recFound) {
          const recEdit = new RowEdit(recFound, "RECURRING", "ledger");
          recEdit.set("paid_txn_id", t.txnId);
          ops.push(...recEdit.ops());
          undoCells.push(...recEdit.undoCells());
          await db.update(schema.recurringItems).set({ paidTxnId: t.txnId }).where(eq(schema.recurringItems.recurringId, rec.recurringId));
          changed = true;
        }
      }
    }

    // "Always ask me", or a split that didn't fit: a Review item.
    const askIssue = outcome.splitFailedRuleId
      ? "A rule's split didn't fit this purchase"
      : outcome.ask
        ? "A rule asked for a look"
        : "";
    if (askIssue && !openReviewTxnIds.has(t.txnId)) {
      const itemId = idFor("RQ", t.txnId, "rule");
      reviewItemIds.push(itemId);
      rqRows.push(fullRow(rqHeaders, {
        item_id: itemId, created_at: today, txn_id: t.txnId, date: t.date, account_name: t.accountName,
        merchant: t.merchant, amount: t.amount, issue: askIssue, options: "", status: "open",
        resolved_at: "", resolution: "", suggested_action: "", suggested_category: "",
        suggestion_reason: "", suggestion_confidence: "", assigned_to: "", question: "",
      }));
      await db.insert(schema.reviewItems).values({
        itemId, createdAt: today, txnId: t.txnId, date: t.date, accountName: t.accountName,
        merchant: t.merchant, amount: t.amount, issue: askIssue, status: "open",
      });
      openReviewTxnIds.add(t.txnId);
      changed = true;
    }

    if (changed) changedCount += 1;
  }

  if (childRows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "TRANSACTIONS", values: childRows, keyCols: 1 });
  if (geRows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "GOAL_ENTRIES", values: geRows, keyCols: 1 });
  if (rqRows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "REVIEW_QUEUE", values: rqRows, keyCols: 1 });

  const undo: UndoPayload = { kind: "ruleApply", cells: undoCells, splits, goalEntries: goalEntryPayloads, reviewItemIds };
  return { ops, undo, count: changedCount };
}

async function applyRulesToPast(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  world: RuleWorld,
  opts: { includeClosedMonths: boolean },
): Promise<{ actionId: string; writeId: string; count: number }> {
  const { ops, undo, count } = await applyRulesToPastCore(ctx, dep, world, opts);
  const actionId = newId("ACT");
  const summary = count === 0
    ? "Rules applied to past purchases — nothing needed to change"
    : `Rules applied to ${count} past purchase${count === 1 ? "" : "s"}`;
  const payload: { undo: UndoPayload } = { undo };
  const queued = await enqueue(ctx, {
    actionId, label: summary, entityKey: "rules:apply", lane: "now",
    ops,
    logRow: actionLogRow(actionId, ctx, "applyRuleToPast", summary, "", payload),
    summary, action: "applyRuleToPast", payload,
  });
  return { actionId: queued.actionId, writeId: queued.writeId, count };
}

/** Reads the sheet again, then runs the household's rules over bank purchases
 *  that were not here before. The bank sync only knows the old rule format, so
 *  a rule made in the builder is applied here, by the same one function that
 *  the preview and Review use. One Undo takes it all back. */
async function refreshAndFile(ctx: Ctx, light: boolean, only?: Set<string>): Promise<{ txnCount: number; savedAt: string }> {
  const db = ctx.db<typeof schema>();
  const [loadedBefore] = await db.select().from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1));
  const known = new Set((await db.select({ id: schema.transactions.txnId }).from(schema.transactions)).map((t) => t.id));
  const result = await runRefresh(ctx, light, only);
  if (!loadedBefore) return result;
  // A purchase from long ago that turns up now is history being filled in,
  // not a new arrival. "Apply rules to past purchases" is there for that.
  const oldest = addDaysTo(todayInTz(await tzOf(db)), -45);
  const arrivals = new Set((await db.select().from(schema.transactions))
    .filter((t) => !known.has(t.txnId) && t.source === "plaid" && !t.deletedAt && t.date >= oldest).map((t) => t.txnId));
  if (arrivals.size === 0) return result;
  try {
    await assertSchemaWritable(ctx);
    const dep = await requireDeployment(ctx);
    const { ops, undo, count } = await applyRulesToPastCore(ctx, dep, await loadRuleWorld(db), { includeClosedMonths: false, arrivals });
    if (count === 0) return result;
    const actionId = newId("ACT");
    const summary = `Rules filed ${count} new purchase${count === 1 ? "" : "s"}`;
    const payload: { undo: UndoPayload } = { undo };
    await enqueue(ctx, {
      actionId, label: summary, entityKey: "rules:arrivals", lane: "now", ops,
      logRow: actionLogRow(actionId, ctx, "applyRuleToPast", summary, "", payload),
      summary, action: "applyRuleToPast", payload,
    });
    ctx.invalidateQueries();
  } catch (e) {
    // The new purchases are in either way; they can still be filed by hand.
    console.error(`rules on new purchases: ${e instanceof Error ? e.message : String(e)}`);
  }
  return result;
}

/** The engine's view of one stored purchase, as it came from the bank.
 *  Transfer pairs give the other account; the bank text gives its last
 *  4 digits when it shows them. */
function rulePurchaseOf(
  t: typeof schema.transactions.$inferSelect,
  pairById: Map<string, typeof schema.transactions.$inferSelect>,
  ownerByAccount: Map<string, string>,
  groupByCatId: Map<string, string>,
): RulePurchase {
  const pair = t.transferPairId ? pairById.get(t.transferPairId) : undefined;
  const other = pair && pair.txnId !== t.txnId ? pair : undefined;
  return {
    txnId: t.txnId,
    merchant: t.merchant,
    bankText: t.description,
    amountCents: Math.round(t.amount * 100),
    date: t.date,
    accountId: t.accountId,
    accountName: t.accountName,
    accountOwner: ownerByAccount.get(t.accountId) ?? "",
    isTransfer: t.isTransfer === 1,
    categoryId: t.categoryId,
    categoryName: t.category,
    groupId: groupByCatId.get(t.categoryId) ?? "",
    labels: (t.tags ?? "").split(",").map((x) => x.trim()).filter(Boolean),
    categoryManual: t.categorySource === "manual",
    note: t.note,
    pending: t.pending === 1,
    otherAccountId: other?.accountId ?? "",
    otherLast4: last4InText(t.description),
  };
}

// Import core (shared by commitImport, undoImport and undo)
// ---------------------------------------------------------------------------

async function undoImportCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  importId: string,
  force: boolean,
): Promise<{ count: number; edited: string[]; extraOps: SheetOp[] }> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.transactions).where(eq(schema.transactions.importId, importId));
  const live = rows.filter((r) => !r.deletedAt);
  const edited = live
    .filter((r) => r.categorySource === "manual" || r.note !== "" || r.tags !== "")
    .map((r) => r.txnId);
  if (edited.length > 0 && !force) return { count: 0, edited, extraOps: [] };
  const ops: SheetOp[] = [];
  const stamp = new Date().toISOString();
  for (const t of live) {
    const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", t.txnId);
    if (!found) continue;
    const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
    edit.set("deleted_at", stamp);
    ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
    await db.update(schema.transactions).set({ deletedAt: stamp }).where(eq(schema.transactions.txnId, t.txnId));
  }
  const impFound = await findRowById(ctx, dep, "ledger", "STATEMENT_IMPORTS", "import_id", importId);
  if (impFound) {
    const edit = new RowEdit(impFound, "STATEMENT_IMPORTS", "ledger");
    edit.set("status", "undone");
    ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
  }
  await db.update(schema.statementImports).set({ status: "undone" }).where(eq(schema.statementImports.importId, importId));
  return { count: live.length, edited: [], extraOps: ops };
}

// ---------------------------------------------------------------------------
// New-workbook structure — the complete sheet a fresh budget starts from.
// Header rows are exactly the ones this app reads and writes (copied from
// the live workbook's own first rows), including the newest columns.
// Visible tabs come first, in the order people see them; the rest are
// hidden. The year tabs are built for the current year.
// ---------------------------------------------------------------------------

type NewTab = { title: string; hidden?: boolean; rows: CellValue[][] };

const MONTH_NAMES = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];

/** The three header rows of a Plan/Income year tab, in the shape the plan
 *  parser reads: month names on row 2 (each block four columns wide,
 *  Monthly first and Ovr two later), subheaders on row 3. */
function yearTabRows(): CellValue[][] {
  const months: CellValue[] = ["", ""];
  const subs: CellValue[] = ["", ""];
  for (const name of MONTH_NAMES) {
    months.push(name, "", "", "");
    subs.push("Monthly", "Total Salary %", "Ovr", "Notes");
  }
  return [["Neighboring Months to Show"], months, subs];
}

// ---------------------------------------------------------------------------
// Starter content for a newly created workbook (create-new only). These are
// ordinary sheet rows the create flow writes once; afterwards they are the
// household's own data — renamable, deletable, and nothing in the app reads
// them back from code or depends on them. The reuse path never seeds.
// ---------------------------------------------------------------------------

/** The default category set for a new household (C141 point 6):
 *  [category_id, name, group name, group_id, type, rollover,
 *  exclude_from_budget, active, kind, sort_order]. Group is what a
 *  category is ABOUT (Housing, Food, Car and transport); kind is how
 *  it is planned (Everyday, Monthly bills, Non-Monthly/Annual,
 *  Saving) — the two are separate, and a group holds categories of
 *  different kinds. "On" categories are shown at first; the rest are
 *  there but off, and are found when typed in the picker. The group
 *  NAME goes to the sheet's group column (a display label) and the
 *  group_id to its own appended column — rules, items and history
 *  follow the ids, never the names. This list mirrors the client
 *  default set in client/src/groups.ts; the two are kept in step by
 *  hand. The remaining CATEGORIES columns are fixed: notes "",
 *  budget_type "monthly", base_monthly_amount "", annual_amount "",
 *  rollover_start_month "", rollover_opening "", icon "", and the
 *  appended Annual/currency columns "". */
const STARTER_CATEGORIES: [string, string, string, string, string, string, string, string, string, number][] = [
  ["paychecks", "Paychecks", "Income", "income", "income", "No", "No", "Yes", "income", 10],
  ["bonus", "Bonus", "Income", "income", "income", "No", "No", "Yes", "income", 20],
  ["stock_sold", "Stock sold", "Income", "income", "income", "No", "No", "Yes", "income", 30],
  ["interest_and_dividends", "Interest and dividends", "Income", "income", "income", "No", "No", "Yes", "income", 40],
  ["card_rewards", "Card rewards", "Income", "income", "income", "No", "No", "Yes", "income", 50],
  ["refunds", "Refunds", "Income", "income", "income", "No", "No", "Yes", "income", 60],
  ["other_income", "Other income", "Income", "income", "income", "No", "No", "Yes", "income", 70],
  ["business_income", "Business income", "Income", "income", "income", "No", "No", "No", "income", 80],
  ["rental_income", "Rental income", "Income", "income", "income", "No", "No", "No", "income", 90],
  ["gifts_received", "Gifts received", "Income", "income", "income", "No", "No", "No", "income", 100],
  ["rent_or_mortgage", "Rent or mortgage", "Housing", "housing", "expense", "No", "No", "Yes", "bill", 110],
  ["home_or_renters_insurance", "Home or renters insurance", "Housing", "housing", "expense", "No", "No", "Yes", "bill", 120],
  ["repairs_and_improvements", "Repairs and improvements", "Housing", "housing", "expense", "Yes", "No", "Yes", "irregular", 130],
  ["furniture_and_decor", "Furniture and decor", "Housing", "housing", "expense", "No", "No", "Yes", "irregular", 140],
  ["property_tax", "Property tax", "Housing", "housing", "expense", "No", "No", "No", "irregular", 150],
  ["hoa_fees", "HOA fees", "Housing", "housing", "expense", "No", "No", "No", "bill", 160],
  ["electricity_and_gas", "Electricity and gas", "Bills and utilities", "bills", "expense", "No", "No", "Yes", "bill", 170],
  ["water_and_trash", "Water and trash", "Bills and utilities", "bills", "expense", "No", "No", "Yes", "bill", 180],
  ["internet", "Internet", "Bills and utilities", "bills", "expense", "No", "No", "Yes", "bill", 190],
  ["phone", "Phone", "Bills and utilities", "bills", "expense", "No", "No", "Yes", "bill", 200],
  ["subscriptions", "Subscriptions", "Bills and utilities", "bills", "expense", "No", "No", "Yes", "bill", 210],
  ["groceries", "Groceries", "Food", "food", "expense", "Yes", "No", "Yes", "everyday", 220],
  ["restaurants", "Restaurants", "Food", "food", "expense", "No", "No", "Yes", "everyday", 230],
  ["coffee", "Coffee", "Food", "food", "expense", "No", "No", "No", "everyday", 240],
  ["food_delivery", "Food delivery", "Food", "food", "expense", "No", "No", "No", "everyday", 250],
  ["car_payment", "Car payment", "Car and transport", "car", "expense", "No", "No", "Yes", "bill", 260],
  ["car_insurance", "Car insurance", "Car and transport", "car", "expense", "No", "No", "Yes", "bill", 270],
  ["gas_and_charging", "Gas and charging", "Car and transport", "car", "expense", "Yes", "No", "Yes", "everyday", 280],
  ["parking_and_tolls", "Parking and tolls", "Car and transport", "car", "expense", "No", "No", "Yes", "everyday", 290],
  ["taxi_and_rideshare", "Taxi and rideshare", "Car and transport", "car", "expense", "No", "No", "Yes", "everyday", 300],
  ["car_maintenance", "Car maintenance", "Car and transport", "car", "expense", "Yes", "No", "Yes", "irregular", 310],
  ["registration", "Registration", "Car and transport", "car", "expense", "No", "No", "No", "irregular", 320],
  ["public_transit", "Public transit", "Car and transport", "car", "expense", "No", "No", "No", "everyday", 330],
  ["childcare", "Childcare", "Kids", "kids", "expense", "No", "No", "Yes", "bill", 340],
  ["baby_and_kids_supplies", "Baby and kids supplies", "Kids", "kids", "expense", "No", "No", "Yes", "everyday", 350],
  ["activities_and_toys", "Activities and toys", "Kids", "kids", "expense", "No", "No", "No", "everyday", 360],
  ["school", "School", "Kids", "kids", "expense", "No", "No", "No", "irregular", 370],
  ["medical_and_dental", "Medical and dental", "Health and personal", "health", "expense", "Yes", "No", "Yes", "irregular", 380],
  ["fitness", "Fitness", "Health and personal", "health", "expense", "No", "No", "Yes", "everyday", 390],
  ["personal_care", "Personal care", "Health and personal", "health", "expense", "No", "No", "Yes", "everyday", 400],
  ["pharmacy", "Pharmacy", "Health and personal", "health", "expense", "No", "No", "No", "everyday", 410],
  ["health_insurance", "Health insurance", "Health and personal", "health", "expense", "No", "No", "No", "bill", 420],
  ["therapy", "Therapy", "Health and personal", "health", "expense", "No", "No", "No", "irregular", 430],
  ["sports_equipment", "Sports equipment", "Health and personal", "health", "expense", "No", "No", "No", "irregular", 435],
  ["household_supplies", "Household supplies", "Shopping", "shopping", "expense", "Yes", "No", "Yes", "everyday", 440],
  ["clothes", "Clothes", "Shopping", "shopping", "expense", "Yes", "No", "Yes", "irregular", 450],
  ["general_shopping", "General shopping", "Shopping", "shopping", "expense", "Yes", "No", "Yes", "irregular", 460],
  ["electronics", "Electronics", "Shopping", "shopping", "expense", "No", "No", "No", "irregular", 470],
  ["jewelry", "Jewelry", "Shopping", "shopping", "expense", "No", "No", "No", "irregular", 475],
  ["travel", "Travel", "Travel and fun", "travel", "expense", "Yes", "No", "Yes", "irregular", 480],
  ["entertainment", "Entertainment", "Travel and fun", "travel", "expense", "No", "No", "Yes", "everyday", 490],
  ["hobbies", "Hobbies", "Travel and fun", "travel", "expense", "No", "No", "No", "irregular", 500],
  ["events_and_tickets", "Events and tickets", "Travel and fun", "travel", "expense", "No", "No", "No", "irregular", 510],
  ["gifts", "Gifts", "Gifts and giving", "gifts", "expense", "Yes", "No", "Yes", "irregular", 520],
  ["donations", "Donations", "Gifts and giving", "gifts", "expense", "No", "No", "Yes", "irregular", 530],
  ["support_for_family", "Support for family", "Gifts and giving", "gifts", "expense", "No", "No", "No", "bill", 540],
  ["courses_and_books", "Courses and books", "Education", "education", "expense", "Yes", "No", "Yes", "irregular", 550],
  ["tuition", "Tuition", "Education", "education", "expense", "No", "No", "No", "irregular", 560],
  ["student_loan", "Student loan", "Education", "education", "expense", "No", "No", "No", "bill", 570],
  ["taxes", "Taxes", "Money and legal", "money", "expense", "Yes", "No", "Yes", "irregular", 580],
  ["legal_and_financial_services", "Legal and financial services", "Money and legal", "money", "expense", "Yes", "No", "Yes", "irregular", 590],
  ["bank_fees", "Bank fees", "Money and legal", "money", "expense", "No", "No", "No", "everyday", 600],
  ["loan_payment", "Loan payment", "Money and legal", "money", "expense", "No", "No", "No", "bill", 610],
  ["cash_withdrawn", "Cash withdrawn", "Money and legal", "money", "expense", "No", "No", "No", "everyday", 620],
  ["pet_food_and_supplies", "Pet food and supplies", "Pets", "pets", "expense", "No", "No", "No", "everyday", 630],
  ["vet", "Vet", "Pets", "pets", "expense", "No", "No", "No", "irregular", 640],
  ["miscellaneous", "Miscellaneous", "Other", "other", "expense", "Yes", "No", "Yes", "everyday", 650],
  ["retirement", "Retirement", "Saving", "saving", "expense", "No", "No", "Yes", "saving", 660],
  ["investments", "Investments", "Saving", "saving", "expense", "No", "No", "Yes", "saving", 670],
  ["goals", "Goals", "Saving", "saving", "expense", "No", "No", "Yes", "saving", 680],
  ["transfer_between_accounts", "Transfer between accounts", "Outside the budget", "outside", "transfer", "No", "Yes", "Yes", "transfer", 690],
  ["credit_card_payment", "Credit card payment", "Outside the budget", "outside", "transfer", "No", "Yes", "Yes", "transfer", 700],
  ["balance_correction", "Balance correction", "Outside the budget", "outside", "transfer", "No", "Yes", "Yes", "transfer", 710],
];

/** C141 point 6: first setup's four quick questions (rent or own, a
 *  car, kids, pets) settle which starter categories start switched
 *  on — the same rules the client's applySetupAnswers states, applied
 *  to the starter tuples by name and group id. Unanswered questions
 *  change nothing. */
export interface StarterSetupAnswers { home: "rent" | "own" | null; car: boolean | null; kids: boolean | null; pets: boolean | null }

function effectiveStarters(answers?: StarterSetupAnswers | null): typeof STARTER_CATEGORIES {
  if (!answers) return STARTER_CATEGORIES;
  return STARTER_CATEGORIES.map((t) => {
    let active = t[7];
    if (answers.home === "rent") {
      if (t[1] === "Rent or mortgage") active = "Yes";
      if (t[1] === "Property tax" || t[1] === "HOA fees") active = "No";
    } else if (answers.home === "own") {
      if (t[1] === "Property tax") active = "Yes";
    }
    if (answers.car === false && t[3] === "car") active = "No";
    if (answers.kids === false && t[3] === "kids") active = "No";
    if (answers.pets === true && t[3] === "pets") active = "Yes";
    return [t[0], t[1], t[2], t[3], t[4], t[5], t[6], active, t[8], t[9]] as (typeof STARTER_CATEGORIES)[number];
  });
}

function starterCategoryRows(answers?: StarterSetupAnswers | null): CellValue[][] {
  return effectiveStarters(answers).map(([id, name, group, groupId, type, rollover, exclude, active, kind, sortOrder]) => [
    id, name, group, type, rollover, exclude, active, "", "monthly", "", "", kind, sortOrder, "", "", "", "", "", "", "", "", "", groupId,
  ]);
}

/** The starter plan: the three sections the plan parser recognizes,
 *  holding the default set's switched-on expense categories with no
 *  amounts yet — a new household fills in its own numbers, so nothing
 *  here invents a budget. Saving categories join the plan when a goal
 *  links to them, as everywhere else. */
function starterPlan(answers?: StarterSetupAnswers | null): { section: string; entries: [string, string, number | null][] }[] {
  const cats = effectiveStarters(answers);
  return [
    { section: "Fixed Costs", entries: cats.filter((c) => c[8] === "bill" && c[7] === "Yes").map((c) => [c[0], c[1], null] as [string, string, number | null]) },
    { section: "Flexible Costs", entries: cats.filter((c) => c[8] === "everyday" && c[7] === "Yes").map((c) => [c[0], c[1], null] as [string, string, number | null]) },
    { section: "NonMonthly", entries: cats.filter((c) => c[8] === "irregular" && c[7] === "Yes").map((c) => [c[0], c[1], null] as [string, string, number | null]) },
  ];
}


/** One year-tab data row: the label in column A and, when an amount is
 *  given, that amount in the Monthly column of every month block (blocks
 *  start at column C and are four columns wide, matching yearTabRows). */
function yearAmountRow(label: string, amount: number | null): CellValue[] {
  const row: CellValue[] = new Array<CellValue>(50).fill("");
  row[0] = label;
  if (amount != null) {
    for (let m = 0; m < 12; m++) row[2 + m * 4] = amount;
  }
  return row;
}

/** The Plan <year> tab's full row set: the three header rows, then the
 *  section rows and starter category rows in STARTER_PLAN order. */
function starterPlanRows(answers?: StarterSetupAnswers | null): CellValue[][] {
  const rows: CellValue[][] = [...yearTabRows()];
  for (const { section, entries } of starterPlan(answers)) {
    rows.push([section]);
    for (const [, name, amount] of entries) rows.push(yearAmountRow(name, amount));
  }
  return rows;
}

/** PLAN_LINES rows linking each starter plan row to its category: the
 *  1-based sheet row number in the Plan <year> tab (three header rows,
 *  then section and category rows in the same order starterPlanRows
 *  lays out), the category_id, and the year. */
function starterPlanLineRows(year: number, answers?: StarterSetupAnswers | null): CellValue[][] {
  const rows: CellValue[][] = [];
  let rowNumber = 3; // the three header rows come first
  for (const { entries } of starterPlan(answers)) {
    rowNumber += 1; // the section row
    for (const [categoryId] of entries) {
      rowNumber += 1;
      rows.push([rowNumber, categoryId, year]);
    }
  }
  return rows;
}

/** The Income <year> tab's full row set: the three header rows, then the
 *  usual lines with no amounts. A new household starts at zero and enters
 *  its own pay in Paycheck setup — nothing here invents an income. */
function starterIncomeRows(): CellValue[][] {
  return [
    ...yearTabRows(),
    yearAmountRow("Gross pay", null),
    yearAmountRow("401(k) contribution", null),
    yearAmountRow("Roth IRA contribution", null),
    yearAmountRow("Salaried Total Income", null),
  ];
}

function newWorkbookTabs(year: number, answers?: StarterSetupAnswers | null): NewTab[] {
  const nwMonths: CellValue[] = ["account_id", "account_name"];
  for (let m = 1; m <= 12; m++) nwMonths.push(`${year}-${String(m).padStart(2, "0")}`);
  return [
    { title: "Transactions", rows: [["txn_id", "date", "account_id", "account_name", "merchant_clean", "description_raw", "amount", "category", "group", "category_source", "split_parent_id", "is_split_child", "transfer_pair_id", "exclude_from_reports", "needs_review", "note", "source", "source_ref", "created_at", "updated_at", "tags", "reviewed", "category_id", "pending", "pending_source_ref", "paid_from_goal_id", "confirmed_by", "import_id", "deleted_at"]] },
    { title: "Accounts", rows: [["account_id", "name", "institution", "last4", "type", "owner", "ingestion_mode", "include_in_budget", "active", "notes", "current_balance", "balance_updated_at", "apy", "hide_from_budget", "hide_from_net_worth", "connection_status", "credit_limit", "plaid_account_id", "balance_as_of", "currency", "kind", "sent_by", "counted", "value_changed_at", "ends_on", "interest_pct", "remind_months", "due_day", "country", "share_pct", "loan_link_id", "ended_on", "paid_amount", "paid_date"]] },
    { title: "Goals", rows: [["goal_id", "name", "current_amount", "target_amount", "monthly_planned", "target_date", "status", "notes", "type", "active", "priority", "spending_reduces_progress", "debt_account_id", "starting_debt", "plan_category_id", "refill", "keep_in", "currency"]] },
    { title: "Goal money", rows: [["entry_id", "goal_id", "date", "amount", "kind", "txn_id", "account_id", "note", "created_by", "state", "match_txn_id"]] },
    { title: "Rules", rows: [["rule_id", "priority", "name", "match_type", "match_value", "account_scope", "amount_condition", "action_category", "action_notes", "source", "active", "conditions_json", "actions_json", "sentence"]] },
    { title: "Changes", rows: [["action_id", "at", "actor", "action", "summary", "undo_of", "undone_by", "payload", "batch_id", "what", "month", "before", "after", "why", "carry_forward"]] },
    { title: "Sync", rows: [["writer", "tab", "version", "changed_at", "app_version"]] },
    { title: `Plan ${year}`, rows: starterPlanRows(answers) },
    { title: `Income ${year}`, rows: starterIncomeRows() },
    { title: `Net worth ${year}`, rows: [nwMonths] },
    { title: "CATEGORIES", hidden: true, rows: [["category_id", "name", "group", "type", "rollover", "exclude_from_budget", "active", "notes", "budget_type", "base_monthly_amount", "annual_amount", "kind", "sort_order", "rollover_start_month", "rollover_opening", "icon", "yearly_amount", "annual_type", "due_month", "entry_basis", "set_aside_monthly", "currency", "group_id"], ...starterCategoryRows(answers)] },
    { title: "MERCHANTS", hidden: true, rows: [["merchant", "monarch_txns_total", "sampled_recent", "default_category", "default_share", "recent_category_mix", "treatment", "notes"]] },
    { title: "REVIEW_QUEUE", hidden: true, rows: [["item_id", "created_at", "txn_id", "date", "account_name", "merchant", "amount", "issue", "options", "status", "resolved_at", "resolution", "suggested_action", "suggested_category", "suggestion_reason", "suggestion_confidence", "assigned_to", "question"]] },
    { title: "RECURRING", hidden: true, rows: [["recurring_id", "merchant", "account_id", "category", "cadence", "typical_amount", "amount_variance_pct", "last_date", "next_expected_date", "status", "is_income", "due_day", "paid_txn_id", "payday_override"]] },
    { title: "BUDGET_MOVES", hidden: true, rows: [["move_id", "created_at", "applied_at", "effective_month", "from_category", "to_category", "amount", "move_type", "from_remaining_before", "to_remaining_before", "reason", "requested_by", "status", "reverses_move_id", "sheet_ref"]] },
    { title: "BUDGET_HISTORY", hidden: true, rows: [["history_id", "recorded_at", "category", "effective_month", "change_type", "old_amount", "new_amount", "reason", "source"]] },
    {
      title: "SETTINGS", hidden: true, rows: [
        ["key", "value", "notes"],
        ["schema_version", 3, ""],
        ["time_zone", "America/Los_Angeles", ""],
        ["currency", "USD", ""],
        ["budget_mode", "simple", ""],
        // C141: pets at home switches the Pets group on from the
        // start — the group list is written once, with that one flag.
        ...(answers?.pets === true
          ? [["category_groups", serializeGroups(DEFAULT_GROUPS.map((g) => (g.id === "pets" ? { ...g, on: true } : g))), ""] as CellValue[]]
          : []),
      ],
    },
    { title: "BALANCE_SNAPSHOTS", hidden: true, rows: [["date", "account_id", "balance", "source", "note"]] },
    { title: "STATEMENT_IMPORTS", hidden: true, rows: [["import_id", "received_at", "file_name", "institution", "account_id", "period_start", "period_end", "opening_balance", "closing_balance_printed", "closing_balance_computed", "tie_status", "rows_parsed", "rows_committed", "status", "notes"]] },
    { title: "FEEDBACK", hidden: true, rows: [["feedback_id", "created_at", "context_type", "context_id", "channel", "raw_text", "status", "resolution_note"]] },
    { title: "GOAL_ACCOUNTS", hidden: true, rows: [["goal_id", "account_id", "mode", "fixed_amount"]] },
    { title: "PLAN_LINES", hidden: true, rows: [["plan_row", "category_id", "year"], ...starterPlanLineRows(year, answers)] },
    { title: "MONTHLY_MERCHANT", hidden: true, rows: [["month", "merchant", "spent_out", "received_in", "txn_count", "excluded_from_budget", "note"]] },
    { title: "NET_WORTH", hidden: true, rows: [["holding_id", "section", "name", "kind", "source", "account_id", "currency", "balance_native", "override_balance", "as_of", "notes"]] },
    { title: "NET_WORTH_SNAPSHOTS", hidden: true, rows: [["date", "total_usd", "assets_usd", "liabilities_usd", "fx_usd_inr"]] },
    { title: "OWED", hidden: true, rows: [["owed_id", "kind", "name", "what", "amount", "currency", "due", "txn_id", "status", "arrived_txn_id", "created_by"]] },
    { title: "ITEMS", hidden: true, rows: [["item_id", "category_id", "name", "amount", "period", "due_month", "first_month", "last_month", "currency", "charged_automatically", "charge_day", "charge_month", "rhythm"]] },
    { title: "RATES", hidden: true, rows: [["month", "currency", "rate", "source"]] },
    { title: "CHECKINS", hidden: true, rows: [["week_start", "step", "done_by", "done_at"]] },
    { title: "TAGS", hidden: true, rows: [["tag_id", "name", "color"]] },
    { title: "SPLIT_TEMPLATES", hidden: true, rows: [["template_id", "merchant", "name", "parts_json", "created_at", "updated_at", "active"]] },
  ];
}

/** Creates the workbook, lays out every tab, writes the headers, saves it
 *  as the deployment config and loads it. The new workbook's id is stored
 *  in app_state the moment it exists, so a second tap (or a retry after a
 *  failure halfway through) reconnects to that same workbook instead of
 *  making another one. */
async function createAndConnectWorkbook(ctx: Ctx, name: string, answers?: StarterSetupAnswers | null): Promise<{ workbookId: string; created: boolean }> {
  const db = ctx.db<typeof schema>();
  let workbookId = await appStateGet(ctx, "created_workbook_id");
  let created = false;
  if (!workbookId) {
    const made = await ctx.executePrivileged(privileged.createSpreadsheet, { title: name });
    workbookId = made.spreadsheetId;
    await appStateSet(ctx, "created_workbook_id", workbookId);
    await appStateSet(ctx, "workbook_title", name);
    created = true;
  }
  const year = Number(todayInTz("America/Los_Angeles").slice(0, 4)) || new Date().getFullYear();
  const tabs = newWorkbookTabs(year, answers);
  const meta = await ctx.executePrivileged(privileged.readSpreadsheetMeta, { spreadsheetId: workbookId });
  const existing = new Set(meta.sheets.map((s) => s.title));
  const requests: Record<string, unknown>[] = [];
  if (created || meta.sheets.length === 1) {
    // A brand-new spreadsheet has one default tab: it becomes Transactions.
    const first = meta.sheets[0];
    if (first && first.title !== "Transactions") {
      requests.push({
        updateSheetProperties: {
          properties: { sheetId: first.sheetId, title: "Transactions", index: 0 },
          fields: "title,index",
        },
      });
    }
  }
  tabs.forEach((tab, i) => {
    if (i === 0 || existing.has(tab.title)) return;
    requests.push({
      addSheet: { properties: { title: tab.title, index: i, hidden: tab.hidden === true } },
    });
  });
  const alreadyHidden = new Set(meta.sheets.map((s) => s.title));
  for (const tab of tabs) {
    if (!tab.hidden || !alreadyHidden.has(tab.title)) continue;
    const sheet = meta.sheets.find((s) => s.title === tab.title);
    if (sheet) {
      requests.push({
        updateSheetProperties: {
          properties: { sheetId: sheet.sheetId, hidden: true },
          fields: "hidden",
        },
      });
    }
  }
  if (requests.length > 0) {
    await ctx.executePrivileged(privileged.applySpreadsheetRequests, { spreadsheetId: workbookId, requests });
  }
  // Headers (and the SETTINGS starter rows) in batched RAW writes. A tab
  // that already holds its header row is left exactly as it is, so a retry
  // never overwrites data.
  // Only tabs that were there before can hold anything, and they are read in
  // one call: one read for each of the 30-odd tabs made setup take longer than
  // a chat call may last.
  const logicalOf = (title: string): string => logicalTab(title) ?? title;
  const before = await batchRead(ctx, workbookId, tabs.filter((t) => existing.has(t.title)).map((t) => logicalOf(t.title)));
  const writes: { range: string; values: CellValue[][] }[] = [];
  for (const tab of tabs) {
    const current = before.get(logicalOf(tab.title)) ?? [];
    const firstCell = (current[0]?.[0] ?? "").trim();
    const expectedFirst = String(tab.rows[0]?.[0] ?? "");
    if (firstCell === expectedFirst && current.length >= tab.rows.length) continue;
    writes.push({ range: rng(tab.title, `A1:${colLetter(Math.max(...tab.rows.map((r) => r.length), 1))}${tab.rows.length}`), values: tab.rows });
  }
  for (let i = 0; i < writes.length; i += 100) {
    await ctx.executePrivileged(privileged.batchUpdateSheetValues, {
      spreadsheetId: workbookId,
      data: writes.slice(i, i + 100),
    });
  }
  await db.delete(schema.deploymentConfig);
  await db.insert(schema.deploymentConfig).values({ id: 1, ledgerId: workbookId, planId: workbookId });
  await runRefresh(ctx, false);
  ctx.invalidateQueries();
  return { workbookId, created };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const cents = z.number().int();

const queuedResponse = z.object({ actionId: z.string(), writeId: z.string() });
const okResponse = z.object({ ok: z.literal(true) });

const syncSchema = z.object({
  pending: z.number(),
  failed: z.number(),
  /** See changeMark: what the data was when it was read. */
  mark: z.string().optional(),
  items: z.array(
    z.object({
      writeId: z.string(),
      actionId: z.string(),
      label: z.string(),
      status: z.string(),
      error: z.string(),
      createdAt: z.string(),
    }),
  ),
});

export const Actions = {
  getBootstrap: defineAction({
    description: "Reports whether this budget is connected to its workbook, whether any data has loaded, and today's date in the household's time zone.",
    request: z.object({}),
    response: z.object({
      configured: z.boolean(),
      hasData: z.boolean(),
      today: z.string(),
      timeZone: z.string(),
      sync: syncSchema,
      demo: z.boolean(),
    }),
    async handler(ctx) {
      // Demo mode (test copy only): a configured budget with data, for any
      // caller — the made-up household, never a workbook.
      if (DEMO_MODE) {
        return {
          configured: true,
          hasData: true,
          today: demoToday(),
          timeZone: "America/Los_Angeles",
          sync: { pending: 0, failed: 0, items: [] },
          demo: true,
        };
      }
      requireViewerOrAgent(ctx);
      const db = ctx.db<typeof schema>();
      const dep = await deployment(ctx);
      const [meta] = await db.select().from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1));
      const tz = await tzOf(db);
      return {
        configured: dep != null,
        hasData: meta != null,
        today: todayInTz(tz),
        timeZone: tz,
        // The waiting list names shops and people; only a known person sees it.
        sync: ctx.viewer ? await syncStatus(ctx) : { pending: 0, failed: 0, items: [] },
        demo: DEMO_MODE,
      };
    },
  }),

  saveDeploymentConfig: defineAction({
    description: "Connects this budget to a workbook the person already has — accepts a Google Sheets id or a full Sheets link, whatever the workbook is called; the name is never checked — checks it can be read and holds every tab the app expects (the full created-workbook structure, including OWED, RATES, CHECKINS, Sync, Goal money, Changes and the current year's Plan/Income/Net worth tabs), refusing with every missing tab named and leaving the deployment unconfigured, then saves the connection and loads the data. Used by the setup screen; there are no built-in workbook ids.",
    request: z.object({ workbook: z.string().min(10).max(500) }),
    response: z.object({ ok: z.literal(true), txnCount: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args): Promise<{ ok: true; txnCount: number }> {
      assertNotDemo();
      const db = ctx.db<typeof schema>();
      // Also for the very first connection: otherwise a stranger could point a
      // fresh copy at a sheet of their own and read all that is entered later.
      // The owner's Muse chat arrives as the owner, so it can still set up.
      requireWriter(ctx);
      const link = /spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(args.workbook.trim());
      const workbookId = link ? link[1]! : args.workbook.trim();
      const meta = await ctx.executePrivileged(privileged.readSpreadsheetMeta, { spreadsheetId: workbookId });
      const tabs = meta.sheets.map((sh) => sh.title);
      // Every tab the app expects must be there — the full structure a
      // created workbook gets (newWorkbookTabs): every visible and hidden
      // tab, including OWED, RATES, CHECKINS, Sync, Goal money and
      // Changes, plus the current year's Plan, Income and Net worth tabs.
      // A workbook missing any of them is refused, with every missing tab
      // named, and the deployment stays unconfigured.
      const year = Number(todayInTz("America/Los_Angeles").slice(0, 4)) || new Date().getFullYear();
      const expected = newWorkbookTabs(year).map((t) => t.title);
      const missing = expected.filter((t) => !tabs.includes(t));
      if (missing.length > 0) {
        throw new Error(
          `That sheet is missing ${missing.length === 1 ? "a tab" : `${missing.length} tabs`} this app needs: ${missing.map((t) => `“${t}”`).join(", ")}. It doesn't look like a complete budget sheet yet. Check the link, or go back and create a new sheet instead.`,
        );
      }
      await db.delete(schema.deploymentConfig);
      await db.insert(schema.deploymentConfig).values({ id: 1, ledgerId: workbookId, planId: workbookId });
      const result = await runRefresh(ctx, false);
      ctx.invalidateQueries();
      return { ok: true, txnCount: result.txnCount };
    },
  }),

  createWorkbook: defineAction({
    description: "Creates a brand-new Google Sheet — under the name the person typed (\"Household budget\" is only the pre-filled suggestion) — with every tab and header row this app expects, saves it as the deployment config, and loads it, so setup never needs a sheet address or id. Tapping again reconnects to the workbook this setup already created instead of making a second one. With replaceExisting, creates a fresh sheet and points the app at it (Settings → Connections). setupAnswers carries first setup's four quick questions (rent or own, car, kids, pets) and settles which starter categories — and the Pets group — start switched on.",
    request: z.object({
      name: z.string().max(200).default("Household budget"),
      replaceExisting: z.boolean().default(false),
      // C141 point 6: first setup's four quick questions — they only
      // settle which starter categories (and the Pets group) start
      // switched on in the new workbook.
      setupAnswers: z.object({
        home: z.enum(["rent", "own"]).nullable().default(null),
        car: z.boolean().nullable().default(null),
        kids: z.boolean().nullable().default(null),
        pets: z.boolean().nullable().default(null),
      }).nullable().default(null),
    }),
    response: z.object({ ok: z.literal(true), workbookId: z.string(), created: z.boolean(), txnCount: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args): Promise<{ ok: true; workbookId: string; created: boolean; txnCount: number }> {
      requireWriter(ctx);
      const name = args.name.trim() || "Household budget";
      const dep = await deployment(ctx);
      if (dep && !args.replaceExisting) {
        return { ok: true, workbookId: dep.ledgerId, created: false, txnCount: 0 };
      }
      if (args.replaceExisting) {
        // Pointing the app at a fresh sheet on purpose (Settings →
        // Connections): forget the stored id so a genuinely new workbook
        // is made, whichever sheet the app is connected to now.
        await appStateSet(ctx, "created_workbook_id", "");
      }
      const result = await createAndConnectWorkbook(ctx, name, args.setupAnswers);
      const [meta] = await dbOf(ctx).select().from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1));
      return { ok: true, workbookId: result.workbookId, created: result.created, txnCount: meta?.txnCount ?? 0 };
    },
  }),

  refreshData: defineAction({
    description: "Re-reads the workbook in full and rebuilds the local snapshot. Queued changes are saved to the sheet first; a change that cannot be saved stays queued and no longer blocks the refresh.",
    request: z.object({}),
    response: z.object({ txnCount: z.number(), savedAt: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx) {
      assertNotDemo();
      requireViewerOrAgent(ctx);
      return refreshAndFile(ctx, false);
    },
  }),

  refreshLight: defineAction({
    description: "A lighter re-read of the workbook (small tabs in full, transactions in full, rollups kept) used when the app comes back into view.",
    request: z.object({}),
    response: z.object({ txnCount: z.number(), savedAt: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx) {
      assertNotDemo();
      requireViewerOrAgent(ctx);
      return refreshAndFile(ctx, true);
    },
  }),

  changeMark: defineAction({
    description: "A short mark that is different after any change saved through this app: by a person, their partner or the Muse chat. The open app asks every two seconds and re-reads its data only when the mark moved. It reads this app's own database, never the sheet, and carries no household data.",
    request: z.object({}),
    response: z.object({ mark: z.string() }),
    async handler(ctx) {
      if (DEMO_MODE) return { mark: "demo" };
      requireViewerOrAgent(ctx);
      return { mark: await changeMarkOf(ctx.db<typeof schema>()) };
    },
  }),

  checkChanges: defineAction({
    description: "The scheduled-friendly sync check: reads only the Sync tab, compares every writer's version with the last check, and — only when another writer's version moved — re-reads just the tabs that moved and swaps them in. Returns counts and status only — never household data rows. Suitable for a plain-action run every 30 minutes while the app is closed.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(), changed: z.boolean(), changedTabs: z.array(z.string()),
      checkedAt: z.string(), txnCount: z.number().nullable(), note: z.string(),
    }),
    privileged: PRIVILEGED,
    async handler(ctx): Promise<{ ok: boolean; changed: boolean; changedTabs: string[]; checkedAt: string; txnCount: number | null; note: string }> {
      // Demo mode: no workbook exists to check — a quiet no-op, so the
      // app's periodic check never disturbs the demo screens.
      if (DEMO_MODE) {
        return { ok: true, changed: false, changedTabs: [], checkedAt: new Date().toISOString(), txnCount: null, note: DEMO_MESSAGE };
      }
      requireViewerOrAgent(ctx);
      const checkedAt = new Date().toISOString();
      const dep = await deployment(ctx);
      if (!dep) return { ok: true, changed: false, changedTabs: [], checkedAt, txnCount: null, note: "not connected" };
      const db = ctx.db<typeof schema>();
      const writer = await writerIdOf(ctx);
      // Closed-app pickup: send anything still queued (a change saved by
      // an app that then closed) BEFORE the Sync-tab comparison, so the
      // scheduled check sends it even with nobody in the app. drainQueue
      // itself skips failed writes whose retry time has not come.
      const queuedStatus = await syncStatus(ctx);
      if (queuedStatus.pending > 0 || queuedStatus.failed > 0) {
        await drainQueue(ctx).catch(() => undefined);
      }
      // The Drive file modifiedTime is not available through this app's
      // Sheets contracts, so the check runs on the Sync tab alone (the
      // design's stated fallback); edits typed straight into the sheet are
      // caught by the nightly/manual full read instead.
      const { rows } = objectsOf(await readTabLive(ctx, dep, "ledger", "Sync"));
      const stored = await db.select().from(schema.syncVersions);
      const storedMap = new Map(stored.map((r) => [`${r.writer}|${r.tab}`, r.version]));
      const otherMoved: string[] = [];
      let ownMoved = false;
      for (const r of rows) {
        const w = (r.writer ?? "").trim();
        const t = (r.tab ?? "").trim();
        if (!w || !t) continue;
        const v = Math.round(money(r.version ?? ""));
        if (storedMap.get(`${w}|${t}`) === v) continue;
        if (w === writer) ownMoved = true;
        else otherMoved.push(t);
      }
      await appStateSet(ctx, "last_check_at", checkedAt);
      if (otherMoved.length === 0) {
        return {
          ok: true, changed: false, changedTabs: [], checkedAt, txnCount: null,
          note: ownMoved ? "only this app's own saves moved" : "nothing moved",
        };
      }
      // Part 3.3 case 3: read ONLY the tabs that moved and swap them in —
      // not the light full refresh. Sync rows carry the tabs' physical
      // names; logicalTab maps them back (hidden tabs are their own
      // logical names). The full/light refresh remains for the manual
      // "Check for changes" and file-moved cases, which call refreshData /
      // refreshLight directly.
      const movedLogical = [...new Set(otherMoved.map((t) => logicalTab(t) ?? t))];
      const result = await refreshAndFile(ctx, true, new Set(movedLogical));
      // With the app closed nobody else would send what the rules just filed.
      if ((await syncStatus(ctx)).pending > 0) await drainQueue(ctx).catch(() => undefined);
      await appStateSet(ctx, "last_check_at", new Date().toISOString());
      return {
        ok: true, changed: true, changedTabs: [...new Set(otherMoved)],
        checkedAt, txnCount: result.txnCount, note: "another writer's version moved; only the moved tabs were re-read",
      };
    },
  }),

  getDailyMessage: defineAction({
    description: "Builds today's one short message from the data — only when something needs the person: a recurring charge due tomorrow, a category over or close to its budget, a large purchase, an account that stopped updating, late money owed, or a hand-added account nearing its end date. The words are built by the app, never by an AI. Returns message text and a count only.",
    request: z.object({ household: z.enum(["us", "india"]).optional() }),
    response: z.object({ text: z.string(), count: z.number() }),
    async handler(ctx, args) {
      // Demo mode: the same rules run over the made-up household (C54),
      // so the message agrees with what the demo's Home screen shows.
      if (DEMO_MODE) return demoDailyMessage(args.household ?? "us");
      requireViewerOrAgent(ctx);
      const db = ctx.db<typeof schema>();
      const settings = await settingsMap(db);
      const tz = settings.get("time_zone") ?? "America/Los_Angeles";
      const today = todayInTz(tz);
      const month = today.slice(0, 7);
      const tomorrow = addDaysTo(today, 1);
      const parts: string[] = [];
      const fmt = (dollars: number) => `$${Math.abs(dollars).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      // Dates in the message read as a person says them — "Dec 14",
      // never the stored ISO form (C71).
      const fmtDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

      const recurring = await db.select().from(schema.recurringItems);
      for (const r of recurring) {
        if (r.isIncome === 1 || r.paidTxnId) continue;
        if (r.nextExpectedDate === tomorrow) parts.push(`${r.merchant} is due tomorrow (${fmt(r.typicalAmount)}).`);
      }

      const threshold = Number(settings.get("large_transaction_alert_usd") ?? "1000") || 1000;
      const txns = await db.select().from(schema.transactions);
      const yesterday = addDaysTo(today, -1);
      for (const t of txns) {
        if (t.deletedAt || t.isTransfer === 1) continue;
        if (t.amount >= threshold && t.date >= yesterday && t.date <= today) {
          parts.push(`A large purchase: ${t.merchant || t.description} for ${fmt(t.amount)}.`);
        }
      }

      const cats = await db.select().from(schema.categoryMeta);
      const spent = await spentByCategory(db, month);
      for (const c of cats) {
        if (!c.active || !c.categoryId || c.kind === "saving" || c.kind === "income" || c.kind === "transfer") continue;
        const planned = (await basePlanned(db, c.categoryId, month)) + (await netMoves(db, c.categoryId, month));
        const used = spent.get(c.categoryId) ?? 0;
        const overCents = Math.round((used - planned) * 100);
        if (planned > 0 && overCents >= 1) parts.push(`${c.name} is over its budget by ${fmt(used - planned)}.`);
        // A category spent to exactly its plan is paid, not "close":
        // it must still have at least a cent left to be worth a
        // warning, or the message cries "$0.00 left" over every paid
        // bill (Rent, Internet) (C71).
        else if (planned > 0 && used >= planned * 0.9 && overCents <= -1) parts.push(`${c.name} is close to its budget — ${fmt(planned - used)} left.`);
      }

      const accounts = await db.select().from(schema.accounts);
      const weekAgo = addDaysTo(today, -7);
      for (const a of accounts) {
        if (a.active !== 1) continue;
        const asOf = a.balanceAsOf || a.balanceUpdatedAt.slice(0, 10);
        if (a.sentBy && asOf && asOf < weekAgo) parts.push(`${a.name} has not updated since ${fmtDate(asOf)}.`);
        if (!a.sentBy && a.endsOn) {
          if (today >= addMonths(a.endsOn, -(a.remindMonths ?? 3)) && a.endsOn >= today) {
            parts.push(`${a.name} ends on ${fmtDate(a.endsOn)} — check its value.`);
          }
        }
      }

      const owed = await db.select().from(schema.owedItems);
      for (const o of owed) {
        if (o.status === "open" && o.due && o.due < today) {
          parts.push(`${o.name} still owes ${fmt(o.amount)} for ${o.what || "a purchase"} (due ${fmtDate(o.due)}).`);
        }
      }

      // A scheduled run has no identity. It learns that there is something to
      // look at, never what: the words name shops, people and amounts.
      if (!ctx.viewer && parts.length > 0) {
        return { text: `Your budget has ${parts.length} ${parts.length === 1 ? "thing" : "things"} to look at.`, count: parts.length };
      }
      return { text: parts.join(" "), count: parts.length };
    },
  }),

  addOwed: defineAction({
    description: "Adds an 'owed to you' row: someone will pay the household back (a split share or an expected refund). The amount leaves the budget, is not in net worth while open, and the deposit that later arrives is not income.",
    request: z.object({
      kind: z.enum(["person", "refund"]),
      name: z.string().min(1).max(120),
      what: z.string().max(200).default(""),
      cents: cents.positive(),
      currency: z.string().min(3).max(3).default("USD"),
      due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(""),
      txnId: z.string().default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const actor = actorOf(ctx);
      const owedId = newId("OW");
      const headers = await tabHeaders(ctx, dep, "ledger", "OWED");
      const row = fullRow(headers, {
        owed_id: owedId, kind: args.kind, name: args.name, what: args.what,
        amount: args.cents / 100, currency: args.currency, due: args.due,
        txn_id: args.txnId, status: "open", arrived_txn_id: "", created_by: actor,
      });
      await db.insert(schema.owedItems).values({
        owedId, kind: args.kind, name: args.name, what: args.what, amount: args.cents / 100,
        currency: args.currency, due: args.due, txnId: args.txnId, status: "open",
        arrivedTxnId: "", createdBy: actor,
      });
      const actionId = newId("ACT");
      const summary = `${args.name} will pay back $${(args.cents / 100).toFixed(2)}${args.what ? ` for ${args.what}` : ""}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "owedBlank", owedId } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `owed:${owedId}`, lane: "now",
        ops: [{ kind: "append", wb: "ledger", range: "OWED", values: [row], keyCols: 1 }],
        logRow: actionLogRow(actionId, ctx, "addOwed", summary, "", payload),
        summary, action: "addOwed", payload,
      });
      // Fast save: the row is in the local copy and queued; it lands in
      // the sheet on the next drain (~2s). Undo stays possible without
      // waiting for the landing: the owedBlank payload names the row by
      // id, and applyUndo either strips the append from this still-queued
      // write or blanks the landed row (see applyUndo).
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setOwedStatus: defineAction({
    description: "Crosses an owed-to-you row off (arrived — optionally naming the deposit that paid it, which is then not income), drops it, or reopens it.",
    request: z.object({
      owedId: z.string().min(1),
      status: z.enum(["open", "arrived", "dropped"]),
      arrivedTxnId: z.string().default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "OWED", "owed_id", args.owedId);
      if (!found) throw new Error("That owed-to-you row is no longer in the sheet.");
      const edit = new RowEdit(found, "OWED", "ledger");
      edit.set("status", args.status);
      if (args.status === "arrived") edit.set("arrived_txn_id", args.arrivedTxnId);
      if (args.status === "open") edit.set("arrived_txn_id", "");
      await db.update(schema.owedItems)
        .set({ status: args.status, arrivedTxnId: args.status === "arrived" ? args.arrivedTxnId : "" })
        .where(eq(schema.owedItems.owedId, args.owedId));
      const actionId = newId("ACT");
      const summary = args.status === "arrived" ? "Crossed off money owed to you" : args.status === "dropped" ? "Dropped money owed to you" : "Reopened money owed to you";
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `owed:${args.owedId}`, lane: "now",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setOwedStatus", summary, "", payload),
        summary, action: "setOwedStatus", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  markGoalEntryMoved: defineAction({
    description: "Marks a set-aside goal entry as moved, optionally naming the transfer that arrived for it. The entry itself is flipped — no second entry is ever created.",
    request: z.object({ entryId: z.string().min(1), txnId: z.string().default("") }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "GOAL_ENTRIES", "entry_id", args.entryId);
      if (!found) throw new Error("That goal entry is no longer in the sheet.");
      const edit = new RowEdit(found, "GOAL_ENTRIES", "ledger");
      edit.set("state", "moved");
      edit.set("match_txn_id", args.txnId);
      await db.update(schema.goalEntries).set({ state: "moved", matchTxnId: args.txnId })
        .where(eq(schema.goalEntries.entryId, args.entryId));
      const actionId = newId("ACT");
      const summary = "Marked goal money as moved";
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `goal-entry:${args.entryId}`, lane: "now",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "markGoalEntryMoved", summary, "", payload),
        summary, action: "markGoalEntryMoved", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveCheckinStep: defineAction({
    description: "Marks one step of the shared weekly check-in done (or not done) for a week. Both people see the same progress through the CHECKINS tab.",
    request: z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      step: z.string().min(1).max(60),
      done: z.boolean(),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const actor = actorOf(ctx);
      const now = new Date().toISOString();
      const rows = await readTab(ctx, dep, "ledger", "CHECKINS");
      const headers = headerMap(rows);
      const wCol = headers.get("week_start") ?? 1;
      const sCol = headers.get("step") ?? 2;
      let found: { rowNumber: number; row: string[]; headers: Map<string, number> } | null = null;
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i] ?? [];
        if ((row[wCol - 1] ?? "").slice(0, 10) === args.weekStart && (row[sCol - 1] ?? "") === args.step) {
          found = { rowNumber: i + 1, row, headers };
          break;
        }
      }
      const actionId = newId("ACT");
      const summary = args.done ? `Weekly check-in: ${args.step} done` : `Weekly check-in: ${args.step} reopened`;
      let ops: SheetOp[];
      let payload: { undo: UndoPayload };
      if (found) {
        const edit = new RowEdit(found, "CHECKINS", "ledger");
        edit.set("done_by", args.done ? actor : "");
        edit.set("done_at", args.done ? now : "");
        ops = edit.ops();
        payload = { undo: { kind: "cells", cells: edit.undoCells() } };
      } else {
        const h = await tabHeaders(ctx, dep, "ledger", "CHECKINS");
        ops = [{
          kind: "append", wb: "ledger", range: "CHECKINS", keyCols: 2,
          values: [fullRow(h, { week_start: args.weekStart, step: args.step, done_by: args.done ? actor : "", done_at: args.done ? now : "" })],
        }];
        payload = { undo: { kind: "none" } };
      }
      await db.delete(schema.checkins).where(and(eq(schema.checkins.weekStart, args.weekStart), eq(schema.checkins.step, args.step)));
      await db.insert(schema.checkins).values({
        weekStart: args.weekStart, step: args.step,
        doneBy: args.done ? actor : "", doneAt: args.done ? now : "",
      });
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `checkin:${args.weekStart}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "saveCheckinStep", summary, "", payload),
        summary, action: "saveCheckinStep", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setWriterId: defineAction({
    description: "Sets this app's sync writer name (stored in the app only, never the sheet): Sync versions are bumped under this name after each save. Default is the viewer's first name lowercased plus '-app'.",
    request: z.object({ writerId: z.string().min(1).max(40) }),
    response: okResponse,
    async handler(ctx, args): Promise<{ ok: true }> {
      requireWriter(ctx);
      const cleaned = args.writerId.trim().toLowerCase().replace(/\s+/g, "-");
      if (!cleaned) throw new Error("Give the writer a name first.");
      await appStateSet(ctx, "writer_id", cleaned);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  drainWrites: defineAction({
    description: "Saves every queued change to the workbooks now: batchable cell writes coalesced into one call per workbook, appends checked by id so retries never duplicate.",
    request: z.object({}),
    response: z.object({ drained: z.number(), failed: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx) {
      requireWriter(ctx);
      return drainQueue(ctx);
    },
  }),

  retryWrite: defineAction({
    description: "Tries one failed queued change again, completing only the steps that have not landed yet.",
    request: z.object({ writeId: z.string().min(1) }),
    response: z.object({ drained: z.number(), failed: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.pendingWrites)
        .set({ status: "pending", nextRetryAt: 0 })
        .where(eq(schema.pendingWrites.writeId, args.writeId));
      return drainQueue(ctx);
    },
  }),

  discardWrite: defineAction({
    description: "Drops one failed queued change, keeping the sheet's version. The screen refreshes from the sheet afterwards.",
    request: z.object({ writeId: z.string().min(1) }),
    response: okResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args): Promise<{ ok: true }> {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.pendingWrites).where(eq(schema.pendingWrites.writeId, args.writeId));
      await runRefresh(ctx, true).catch(() => undefined);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getData: defineAction({
    description: "Returns everything the screens render: settings, categories, accounts, all transactions, plan and income lines, goals with their entries and account links, budget moves, review items, bills, rules, merchant history, net-worth holdings and snapshots, balance history, the recent activity log, imports, and the saving status. In demo mode only, `household` picks which made-up household to show (\"us\" or \"india\", C108); a real budget ignores it.",
    request: z.object({ household: z.enum(["us", "india"]).optional() }),
    response: z.object({
      configured: z.boolean(),
      savedAt: z.string().nullable(),
      today: z.string(),
      settings: z.record(z.string(), z.string()),
      incomeTotals: z.record(z.string(), z.number()),
      categories: z.array(z.object({
        categoryId: z.string(), name: z.string(), grp: z.string(), type: z.string(), kind: z.string(),
        rollover: z.boolean(), excludeFromBudget: z.boolean(), active: z.boolean(), budgetType: z.string(),
        baseMonthlyAmount: z.number().nullable(), annualAmount: z.number().nullable(),
        sortOrder: z.number(), rolloverStartMonth: z.string(), rolloverOpening: z.number(), icon: z.string(),
        yearlyAmount: z.number().nullable(), annualType: z.string(), dueMonth: z.number().nullable(),
        entryBasis: z.string(), setAsideMonthly: z.number().nullable(), currency: z.string(),
        groupId: z.string(),
      })),
      accounts: z.array(z.object({
        accountId: z.string(), name: z.string(), institution: z.string(), last4: z.string(), acctType: z.string(),
        owner: z.string(), currentBalance: z.number().nullable(), balanceAsOf: z.string(), balanceUpdatedAt: z.string(),
        showInBudget: z.boolean(), hideFromNetWorth: z.boolean(), active: z.boolean(),
        connectionStatus: z.string(), creditLimit: z.number().nullable(), apy: z.number().nullable(),
        ingestionMode: z.string(), flipSigns: z.boolean(),
        currency: z.string(), kind: z.string(), sentBy: z.string(), counted: z.boolean().nullable(),
        valueChangedAt: z.string(), endsOn: z.string(), interestPct: z.number().nullable(),
        remindMonths: z.number().nullable(), dueDay: z.number().nullable(),
        country: z.string(), sharePct: z.number().nullable(), loanLinkId: z.string(),
        endedOn: z.string(), paidAmount: z.number().nullable(), paidDate: z.string(),
      })),
      transactions: z.array(z.object({
        txnId: z.string(), date: z.string(), month: z.string(), accountId: z.string(), accountName: z.string(),
        merchant: z.string(), description: z.string(), amount: z.number(), category: z.string(), categoryId: z.string(),
        grp: z.string(), categorySource: z.string(), isTransfer: z.boolean(), transferPairId: z.string(),
        excludeFromReports: z.boolean(), needsReview: z.boolean(), reviewReason: z.string(), note: z.string(),
        tags: z.string(), reviewed: z.boolean(), pending: z.boolean(), paidFromGoalId: z.string(),
        importId: z.string(), splitParentId: z.string(), isSplitChild: z.boolean(), source: z.string(),
        confirmedBy: z.string(), deletedAt: z.string(),
      })),
      planLines: z.array(z.object({
        month: z.string(), categoryId: z.string(), line: z.string(), section: z.string(),
        monthly: z.number(), override: z.number().nullable(),
      })),
      incomeLines: z.array(z.object({ month: z.string(), line: z.string(), planned: z.number() })),
      goals: z.array(z.object({
        goalId: z.string(), name: z.string(), targetAmount: z.number(), monthlyPlanned: z.number().nullable(),
        targetDate: z.string().nullable(), status: z.string(), notes: z.string(), goalType: z.string(),
        active: z.boolean(), priority: z.number(), spendingReducesProgress: z.boolean(),
        debtAccountId: z.string(), startingDebt: z.number().nullable(), planCategoryId: z.string(),
        refill: z.boolean(), keepIn: z.string(), currency: z.string(),
      })),
      goalAccounts: z.array(z.object({
        goalId: z.string(), accountId: z.string(), mode: z.string(), fixedAmount: z.number().nullable(),
      })),
      goalEntries: z.array(z.object({
        entryId: z.string(), goalId: z.string(), date: z.string(), amount: z.number(), kind: z.string(),
        txnId: z.string(), accountId: z.string(), note: z.string(), createdBy: z.string(),
        state: z.string(), matchTxnId: z.string(),
      })),
      owed: z.array(z.object({
        owedId: z.string(), kind: z.string(), name: z.string(), what: z.string(), amount: z.number(),
        currency: z.string(), due: z.string(), txnId: z.string(), status: z.string(),
        arrivedTxnId: z.string(), createdBy: z.string(),
      })),
      rates: z.array(z.object({ month: z.string(), currency: z.string(), rate: z.number(), source: z.string() })),
      checkins: z.array(z.object({ weekStart: z.string(), step: z.string(), doneBy: z.string(), doneAt: z.string() })),
      syncVersions: z.array(z.object({ writer: z.string(), tab: z.string(), version: z.number(), changedAt: z.string() })),
      batches: z.array(z.object({ batchId: z.string(), at: z.string(), label: z.string(), result: z.string(), tabs: z.string() })),
      lastCheckAt: z.string(),
      writerId: z.string(),
      workbookTitle: z.string(),
      visibleTabs: z.array(z.string()),
      moves: z.array(z.object({
        moveId: z.string(), createdAt: z.string(), effectiveMonth: z.string(), fromCategory: z.string(),
        toCategory: z.string(), amount: z.number(), moveType: z.string(), reason: z.string(),
        requestedBy: z.string(), status: z.string(), reversesMoveId: z.string(),
      })),
      reviewItems: z.array(z.object({
        itemId: z.string(), txnId: z.string(), date: z.string(), accountName: z.string(), merchant: z.string(),
        amount: z.number(), issue: z.string(), status: z.string(), suggestedAction: z.string(),
        suggestedCategory: z.string(), suggestionReason: z.string(), suggestionConfidence: z.string(),
        assignedTo: z.string(), question: z.string(), createdAt: z.string(),
      })),
      recurring: z.array(z.object({
        recurringId: z.string(), merchant: z.string(), accountId: z.string(), category: z.string(), categoryId: z.string(),
        cadence: z.string(), typicalAmount: z.number(), lastDate: z.string(), nextExpectedDate: z.string(),
        status: z.string(), isIncome: z.boolean(), dueDay: z.number().nullable(), paidTxnId: z.string(),
      })),
      rules: z.array(z.object({
        ruleId: z.string(), priority: z.number(), name: z.string(), matchType: z.string(), matchValue: z.string(),
        accountScope: z.string(), amountCondition: z.string(), actionCategory: z.string(), source: z.string(), active: z.boolean(),
        conditionsJson: z.string(), actionsJson: z.string(), sentence: z.string(),
      })),
      merchants: z.array(z.object({
        merchant: z.string(), defaultCategory: z.string(), defaultShare: z.number(), totalTxns: z.number(), treatment: z.string(),
      })),
      monthlyMerchant: z.array(z.object({
        month: z.string(), merchant: z.string(), spentOut: z.number(), receivedIn: z.number(), txnCount: z.number(),
      })),
      holdings: z.array(z.object({
        holdingId: z.string(), section: z.string(), name: z.string(), kind: z.string(), source: z.string(),
        accountId: z.string(), currency: z.string(), balanceNative: z.number().nullable(),
        overrideBalance: z.number().nullable(), asOf: z.string(),
      })),
      nwSnapshots: z.array(z.object({
        date: z.string(), totalUsd: z.number(), assetsUsd: z.number(), liabilitiesUsd: z.number(), fxUsdInr: z.number(),
      })),
      balanceSnapshots: z.array(z.object({ date: z.string(), accountId: z.string(), balance: z.number(), source: z.string(), note: z.string() })),
      actionLog: z.array(z.object({
        actionId: z.string(), at: z.string(), actor: z.string(), action: z.string(), summary: z.string(),
        undoOf: z.string(), undoneBy: z.string(), canUndo: z.boolean(), entryId: z.string(),
      })),
      imports: z.array(z.object({
        importId: z.string(), createdAt: z.string(), accountId: z.string(), fileName: z.string(),
        rowCount: z.number(), status: z.string(),
      })),
      tags: z.array(z.object({ tagId: z.string(), name: z.string() })),
      items: z.array(z.object({
        itemId: z.string(), categoryId: z.string(), name: z.string(), amount: z.number(),
        period: z.enum(["monthly", "yearly"]), dueMonth: z.number().nullable(), firstMonth: z.string(), lastMonth: z.string(),
        currency: z.string(),
        autoCharge: z.boolean(), chargeDay: z.number().nullable(), chargeMonth: z.number().nullable(),
        rhythm: z.string(),
      })),
      planYears: z.array(z.number()),
      sync: syncSchema,
    }),
    async handler(ctx, args) {
      // Demo mode (test copy only): the made-up household's dataset, for
      // any caller — no identity check, no workbook, no real data. With
      // the flag off, the identity guard below is exactly as it was.
      if (DEMO_MODE) return buildDemoData(args.household ?? "us");
      requireViewer(ctx);
      const db = ctx.db<typeof schema>();
      // Taken before anything is read, so a change made meanwhile is noticed.
      const mark = await changeMarkOf(db);
      const dep = await deployment(ctx);
      const [meta] = await db.select().from(schema.snapshotMeta).where(eq(schema.snapshotMeta.id, 1));
      const settings = await settingsMap(db);
      const tz = settings.get("time_zone") ?? "America/Los_Angeles";
      const [totalsRow] = await db.select().from(schema.settingsKv).where(eq(schema.settingsKv.key, "__income_totals"));
      let incomeTotals: Record<string, number> = {};
      try {
        incomeTotals = JSON.parse(totalsRow?.value ?? "{}") as Record<string, number>;
      } catch {
        incomeTotals = {};
      }
      const categories = await db.select().from(schema.categoryMeta).orderBy(asc(schema.categoryMeta.sortOrder), asc(schema.categoryMeta.name));
      const accounts = await db.select().from(schema.accounts).orderBy(asc(schema.accounts.name));
      const transactions = await db.select().from(schema.transactions).orderBy(desc(schema.transactions.date), desc(schema.transactions.id));
      const planLines = await db.select().from(schema.planLines);
      const incomeLines = await db.select().from(schema.incomeLines);
      const goals = await db.select().from(schema.goals);
      const goalAccounts = await db.select().from(schema.goalAccounts);
      const goalEntries = await db.select().from(schema.goalEntries).orderBy(desc(schema.goalEntries.date));
      const moves = await db.select().from(schema.budgetMoves).orderBy(desc(schema.budgetMoves.createdAt));
      const reviewItems = await db.select().from(schema.reviewItems).orderBy(asc(schema.reviewItems.date));
      const recurring = await db.select().from(schema.recurringItems);
      const rules = await db.select().from(schema.rules).orderBy(asc(schema.rules.priority));
      const merchants = await db.select().from(schema.merchantMappings);
      const monthlyMerchant = await db.select().from(schema.monthlyMerchant);
      const holdings = await db.select().from(schema.netWorthHoldings);
      const nwSnapshots = await db.select().from(schema.netWorthSnapshots).orderBy(asc(schema.netWorthSnapshots.date));
      const balanceSnapshots = await db.select().from(schema.balanceSnapshots).orderBy(asc(schema.balanceSnapshots.date));
      const log = await db.select().from(schema.actionLog).orderBy(desc(schema.actionLog.id)).limit(150);
      const imports = await db.select().from(schema.statementImports).orderBy(desc(schema.statementImports.id));
      const tags = await db.select().from(schema.tagDefs);
      const itemRows = await db.select().from(schema.budgetItems);
      const tabs = await db.select().from(schema.workbookTabs);
      const planYears = [...new Set(tabs.map((t) => /^(?:Plan|Income) (\d{4})$/.exec(t.name)?.[1]).filter(Boolean).map(Number))].sort();
      const owedRows = await db.select().from(schema.owedItems).orderBy(asc(schema.owedItems.due));
      const rateRows = await db.select().from(schema.fxRates);
      const checkinRows = await db.select().from(schema.checkins);
      const syncVersionRows = await db.select().from(schema.syncVersions);
      const batchRows = await db.select().from(schema.batchLog).orderBy(desc(schema.batchLog.id)).limit(20);
      const lastCheckAt = await appStateGet(ctx, "last_check_at");
      const myWriterId = await writerIdOf(ctx);
      const visibleTabs = tabs.map((t) => t.name).filter((name) => !/^[A-Z][A-Z_0-9]*$/.test(name) || name === "Sync");
      const undoable = new Set(["categorize", "acceptSuggestions", "answerStalePending", "setPlan", "moveBudget", "saveCategory", "mergeCategories", "saveGoal", "setGoalStatus", "setBillStatus", "addGoalMoney", "useGoalMoney", "commitImport", "saveBill", "markBillPaid", "assignReview", "setNote", "setTags", "setExcluded", "split", "addTransaction", "setSetting", "setAccountBudget", "setAccountNetWorth", "updateBalance", "saveRule", "addOwed", "setOwedStatus", "markGoalEntryMoved", "saveCheckinStep", "saveItem", "removeItem", "leaveReviewItem"]);
      return {
        configured: dep != null,
        savedAt: meta ? meta.savedAt.toISOString() : null,
        today: todayInTz(tz),
        settings: Object.fromEntries(settings),
        incomeTotals,
        categories: categories.map((c) => ({
          categoryId: c.categoryId, name: c.name, grp: c.grp, type: c.type, kind: c.kind,
          rollover: c.rollover === 1, excludeFromBudget: c.excludeFromBudget === 1, active: c.active === 1,
          budgetType: c.budgetType, baseMonthlyAmount: c.baseMonthlyAmount, annualAmount: c.annualAmount,
          sortOrder: c.sortOrder, rolloverStartMonth: c.rolloverStartMonth, rolloverOpening: c.rolloverOpening, icon: c.icon,
          yearlyAmount: c.yearlyAmount, annualType: c.annualType, dueMonth: c.dueMonth,
          entryBasis: c.entryBasis, setAsideMonthly: c.setAsideMonthly, currency: c.currency,
          groupId: c.groupId,
        })),
        accounts: accounts.map((a) => ({
          accountId: a.accountId, name: a.name, institution: a.institution, last4: a.last4, acctType: a.acctType,
          owner: a.owner, currentBalance: a.currentBalance, balanceAsOf: a.balanceAsOf, balanceUpdatedAt: a.balanceUpdatedAt,
          showInBudget: a.includeInBudget === 1 && a.hideFromBudget === 0,
          hideFromNetWorth: a.hideFromNetWorth === 1, active: a.active === 1,
          connectionStatus: a.connectionStatus, creditLimit: a.creditLimit, apy: a.apy,
          ingestionMode: a.ingestionMode, flipSigns: a.flipSigns === 1,
          currency: a.currency, kind: a.acctKind, sentBy: a.sentBy,
          counted: a.counted == null ? null : a.counted === 1,
          valueChangedAt: a.valueChangedAt, endsOn: a.endsOn, interestPct: a.interestPct,
          remindMonths: a.remindMonths, dueDay: a.dueDay,
          country: a.country, sharePct: a.sharePct, loanLinkId: a.loanLinkId,
          endedOn: a.endedOn, paidAmount: a.paidAmount, paidDate: a.paidDate,
        })),
        transactions: transactions.map((t) => ({
          txnId: t.txnId, date: t.date, month: t.month, accountId: t.accountId, accountName: t.accountName,
          merchant: t.merchant, description: t.description, amount: t.amount, category: t.category, categoryId: t.categoryId,
          grp: t.grp, categorySource: t.categorySource, isTransfer: t.isTransfer === 1, transferPairId: t.transferPairId,
          excludeFromReports: t.excludeFromReports === 1, needsReview: t.needsReview === 1, reviewReason: t.reviewReason,
          note: t.note, tags: t.tags, reviewed: t.reviewed === 1, pending: t.pending === 1,
          paidFromGoalId: t.paidFromGoalId, importId: t.importId, splitParentId: t.splitParentId,
          isSplitChild: t.isSplitChild === 1, source: t.source, confirmedBy: t.confirmedBy, deletedAt: t.deletedAt,
        })),
        planLines: planLines.map((p) => ({
          month: p.month, categoryId: p.categoryId, line: p.line, section: p.section, monthly: p.monthly, override: p.override,
        })),
        incomeLines: incomeLines.map((p) => ({ month: p.month, line: p.line, planned: p.planned })),
        goals: goals.map((g) => ({
          goalId: g.goalId, name: g.name, targetAmount: g.targetAmount, monthlyPlanned: g.monthlyPlanned,
          targetDate: g.targetDate, status: g.status, notes: g.notes, goalType: g.goalType,
          active: g.active === 1, priority: g.priority, spendingReducesProgress: g.spendingReducesProgress === 1,
          debtAccountId: g.debtAccountId, startingDebt: g.startingDebt, planCategoryId: g.planCategoryId,
          refill: g.refill === 1, keepIn: g.keepIn, currency: g.currency,
        })),
        goalAccounts: goalAccounts.map((g) => ({ goalId: g.goalId, accountId: g.accountId, mode: g.mode, fixedAmount: g.fixedAmount })),
        goalEntries: goalEntries.map((e) => ({
          entryId: e.entryId, goalId: e.goalId, date: e.date, amount: e.amount, kind: e.kind,
          txnId: e.txnId, accountId: e.accountId, note: e.note, createdBy: e.createdBy,
          state: e.state, matchTxnId: e.matchTxnId,
        })),
        owed: owedRows.map((o) => ({
          owedId: o.owedId, kind: o.kind, name: o.name, what: o.what, amount: o.amount,
          currency: o.currency, due: o.due, txnId: o.txnId, status: o.status,
          arrivedTxnId: o.arrivedTxnId, createdBy: o.createdBy,
        })),
        rates: rateRows.map((r) => ({ month: r.month, currency: r.currency, rate: r.rate, source: r.source })),
        checkins: checkinRows.map((c) => ({ weekStart: c.weekStart, step: c.step, doneBy: c.doneBy, doneAt: c.doneAt })),
        syncVersions: syncVersionRows.map((v) => ({ writer: v.writer, tab: v.tab, version: v.version, changedAt: v.changedAt })),
        batches: batchRows.map((b) => ({ batchId: b.batchId, at: b.at, label: b.label, result: b.result, tabs: b.tabs })),
        lastCheckAt,
        writerId: myWriterId,
        workbookTitle: await appStateGet(ctx, "workbook_title"),
        visibleTabs,
        moves: moves.map((m) => ({
          moveId: m.moveId, createdAt: m.createdAt, effectiveMonth: m.effectiveMonth, fromCategory: m.fromCategory,
          toCategory: m.toCategory, amount: m.amount, moveType: m.moveType, reason: m.reason,
          requestedBy: m.requestedBy, status: m.status, reversesMoveId: m.reversesMoveId,
        })),
        reviewItems: reviewItems.map((r) => ({
          itemId: r.itemId, txnId: r.txnId, date: r.date, accountName: r.accountName, merchant: r.merchant,
          amount: r.amount, issue: r.issue, status: r.status, suggestedAction: r.suggestedAction,
          suggestedCategory: r.suggestedCategory, suggestionReason: r.suggestionReason,
          suggestionConfidence: r.suggestionConfidence, assignedTo: r.assignedTo, question: r.question, createdAt: r.createdAt,
        })),
        recurring: recurring.map((r) => ({
          recurringId: r.recurringId, merchant: r.merchant, accountId: r.accountId, category: r.category, categoryId: r.categoryId,
          cadence: r.cadence, typicalAmount: r.typicalAmount, lastDate: r.lastDate, nextExpectedDate: r.nextExpectedDate,
          status: r.status, isIncome: r.isIncome === 1, dueDay: r.dueDay, paidTxnId: r.paidTxnId,
        })),
        rules: rules.map((r) => ({
          ruleId: r.ruleId, priority: r.priority, name: r.name, matchType: r.matchType, matchValue: r.matchValue,
          accountScope: r.accountScope, amountCondition: r.amountCondition, actionCategory: r.actionCategory,
          source: r.source, active: r.active === 1,
          conditionsJson: r.conditionsJson, actionsJson: r.actionsJson, sentence: r.sentence,
        })),
        merchants: merchants.map((m) => ({
          merchant: m.merchant, defaultCategory: m.defaultCategory, defaultShare: m.defaultShare,
          totalTxns: m.totalTxns, treatment: m.treatment,
        })),
        monthlyMerchant: monthlyMerchant.map((m) => ({
          month: m.month, merchant: m.merchant, spentOut: m.spentOut, receivedIn: m.receivedIn, txnCount: m.txnCount,
        })),
        holdings: holdings.map((h) => ({
          holdingId: h.holdingId, section: h.section, name: h.name, kind: h.kind, source: h.source,
          accountId: h.accountId, currency: h.currency, balanceNative: h.balanceNative,
          overrideBalance: h.overrideBalance, asOf: h.asOf,
        })),
        nwSnapshots: nwSnapshots.map((s) => ({
          date: s.date, totalUsd: s.totalUsd, assetsUsd: s.assetsUsd, liabilitiesUsd: s.liabilitiesUsd, fxUsdInr: s.fxUsdInr,
        })),
        balanceSnapshots: balanceSnapshots.map((s) => ({ date: s.date, accountId: s.accountId, balance: s.balance, source: s.source, note: s.note })),
        actionLog: log.map((l) => {
          // Goal history offers Undo on the entry itself (Part 5.2): the
          // entry id rides in the undo payload of goal-money actions.
          let entryId = "";
          try {
            const p = JSON.parse(l.payload) as { undo?: { kind?: string; entry?: { entryId?: string }; goalEntries?: { entryId?: string }[] } };
            if (p.undo?.kind === "goalEntry") entryId = p.undo.entry?.entryId ?? "";
            // A give through moveBudget rides in that action's payload:
            // undoing from the goal's history undoes the whole give.
            if (!entryId && p.undo?.kind === "moves") entryId = p.undo.goalEntries?.[0]?.entryId ?? "";
          } catch { /* a payload that does not parse carries no entry */ }
          return {
            actionId: l.actionId, at: l.at, actor: l.actor, action: l.action, summary: l.summary,
            undoOf: l.undoOf, undoneBy: l.undoneBy,
            canUndo: l.undoneBy === "" && l.undoOf === "" && undoable.has(l.action),
            entryId,
          };
        }),
        imports: imports.map((i) => ({
          importId: i.importId, createdAt: i.createdAt, accountId: i.accountId, fileName: i.fileName,
          rowCount: i.rowCount, status: i.status,
        })),
        tags: tags.map((t) => ({ tagId: t.tagId, name: t.name })),
        items: itemRows.map((i) => ({
          itemId: i.itemId, categoryId: i.categoryId, name: i.name, amount: i.amount,
          period: i.period === "yearly" ? ("yearly" as const) : ("monthly" as const),
          dueMonth: i.dueMonth, firstMonth: i.firstMonth, lastMonth: i.lastMonth,
          currency: i.currency,
          autoCharge: i.autoCharge === 1, chargeDay: i.chargeDay, chargeMonth: i.chargeMonth,
          rhythm: i.rhythm,
        })),
        planYears,
        sync: { ...(await syncStatus(ctx)), mark },
      };
    },
  }),

  categorize: defineAction({
    description: "Files one or more transactions under a category — the single category-change path: sets category and category_id together, clears the review flag, sets whether it counts from the category, marks it reviewed and who decided, and resolves any open review items for those purchases. Optionally also saves an always-file-this-merchant rule.",
    request: z.object({
      txnIds: z.array(z.string().min(1)).min(1).max(200),
      categoryId: z.string().min(1),
      always: z.boolean().default(false),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
      if (!cat) throw new Error("That category is no longer in the books.");
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const outcome = await categorizeCore(ctx, dep, args.txnIds, cat, actor, today, true);
      const ops = [...outcome.ops];
      if (args.always && args.txnIds.length > 0) {
        const [first] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, args.txnIds[0]!));
        if (first && first.merchant) {
          const headers = await tabHeaders(ctx, dep, "ledger", "RULES");
          const ruleId = newId("RULE");
          const allRules = await db.select().from(schema.rules);
          const priority = Math.max(0, ...allRules.map((r) => r.priority)) + 1;
          ops.push({
            kind: "append",
            wb: "ledger",
            range: "RULES",
            values: [fullRow(headers, {
              rule_id: ruleId, priority, name: `${first.merchant} → ${cat.name}`, match_type: "merchant_contains",
              match_value: first.merchant, account_scope: "", amount_condition: "",
              action_category: cat.name, action_notes: "", source: "ui_rule", active: YES,
            })],
            keyCols: 1,
          });
          await db.insert(schema.rules).values({
            ruleId, priority, name: `${first.merchant} → ${cat.name}`, matchType: "merchant_contains",
            matchValue: first.merchant, actionCategory: cat.name, source: "ui_rule", active: 1,
          });
        }
      }
      const actionId = newId("ACT");
      const summary = args.txnIds.length === 1 ? `Filed under ${cat.name}` : `Filed ${args.txnIds.length} purchases under ${cat.name}`;
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `txn:${args.txnIds[0]}`,
        lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "categorize", summary, "", { undo: { kind: "cells", cells: outcome.undoCells } }),
        summary,
        action: "categorize",
        payload: { undo: { kind: "cells", cells: outcome.undoCells } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  acceptSuggestions: defineAction({
    description: "Files every open review item whose engine suggestion is high-confidence, each under its suggested category — as ONE action with ONE undo (Q3). Items with weaker guesses, or no guess, are left waiting.",
    request: z.object({}),
    response: queuedResponse.extend({ accepted: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      void args;
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const cats = await db.select().from(schema.categoryMeta);
      const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c]));
      const open = await db.select().from(schema.reviewItems).where(eq(schema.reviewItems.status, "open"));
      const byCat = new Map<string, string[]>();
      for (const item of open) {
        if (!item.suggestedCategory || (item.suggestionConfidence ?? "").toLowerCase() !== "high") continue;
        const cat = catByName.get(item.suggestedCategory.toLowerCase());
        if (!cat) continue;
        byCat.set(cat.categoryId, [...(byCat.get(cat.categoryId) ?? []), item.txnId]);
      }
      const ops: SheetOp[] = [];
      const undoCells: CategorizeOutcome["undoCells"] = [];
      let accepted = 0;
      for (const [categoryId, txnIds] of byCat) {
        const cat = cats.find((c) => c.categoryId === categoryId)!;
        const outcome = await categorizeCore(ctx, dep, txnIds, cat, actor, today, true);
        ops.push(...outcome.ops);
        undoCells.push(...outcome.undoCells);
        accepted += outcome.updatedTxnIds.length;
      }
      if (accepted === 0) throw new Error("There are no high-confidence guesses to accept right now.");
      const actionId = newId("ACT");
      const summary = `Accepted ${accepted} high-confidence ${accepted === 1 ? "guess" : "guesses"}`;
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: "review:bulk",
        lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "acceptSuggestions", summary, "", { undo: { kind: "cells", cells: undoCells } }),
        summary,
        action: "acceptSuggestions",
        payload: { undo: { kind: "cells", cells: undoCells } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return { ...queued, accepted };
    },
  }),

  answerStalePending: defineAction({
    description: "Answers a stale pending charge's 'Did this go through?' (Q10). If it did not, the charge is marked deleted (rows are never removed) so it stops counting; either way the review item is resolved with the answer recorded. One action, one undo.",
    request: z.object({ itemId: z.string().min(1), wentThrough: z.boolean() }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      const [item] = await db.select().from(schema.reviewItems).where(eq(schema.reviewItems.itemId, args.itemId));
      if (!item || item.status !== "open") throw new Error("That question has already been answered.");
      const ops: SheetOp[] = [];
      const undoCells: CategorizeOutcome["undoCells"] = [];
      if (!args.wentThrough) {
        const txnIndex = await indexTab(ctx, dep, "TRANSACTIONS", "txn_id");
        const found = txnIndex(item.txnId);
        if (!found) throw new Error("That charge is no longer in the sheet.");
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("deleted_at", new Date().toISOString());
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.transactions)
          .set({ deletedAt: new Date().toISOString() })
          .where(eq(schema.transactions.txnId, item.txnId));
      }
      const reviewIndex = await indexTab(ctx, dep, "REVIEW_QUEUE", "item_id");
      const itemFound = reviewIndex(item.itemId);
      if (itemFound) {
        const itemEdit = new RowEdit(itemFound, "REVIEW_QUEUE", "ledger");
        itemEdit.set("status", "resolved");
        itemEdit.set("resolved_at", today);
        itemEdit.set("resolution", args.wentThrough ? "Went through" : "Did not go through — taken out");
        ops.push(...itemEdit.ops());
        undoCells.push(...itemEdit.undoCells());
      }
      await db.update(schema.reviewItems).set({ status: "resolved" }).where(eq(schema.reviewItems.itemId, item.itemId));
      const actionId = newId("ACT");
      const summary = args.wentThrough ? "Pending charge went through" : "Pending charge taken out — it did not go through";
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `txn:${item.txnId}`,
        lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "answerStalePending", summary, "", { undo: { kind: "cells", cells: undoCells } }),
        summary,
        action: "answerStalePending",
        payload: { undo: { kind: "cells", cells: undoCells } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setTxnNote: defineAction({
    description: "Changes only a transaction's note. A note never resolves a review item and never changes any total.",
    request: z.object({ txnId: z.string().min(1), note: z.string().max(500) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", args.txnId);
      if (!found) throw new Error("That transaction is no longer in the sheet.");
      const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
      edit.set("note", args.note);
      edit.set("updated_at", todayInTz(await tzOf(db)));
      await db.update(schema.transactions).set({ note: args.note }).where(eq(schema.transactions.txnId, args.txnId));
      const actionId = newId("ACT");
      const queued = await enqueue(ctx, {
        actionId,
        label: "Note changed",
        entityKey: `txn:${args.txnId}`,
        lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setNote", "Changed a note", "", { undo: { kind: "cells", cells: edit.undoCells() } }),
        summary: "Changed a note",
        action: "setNote",
        payload: { undo: { kind: "cells", cells: edit.undoCells() } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setTxnTags: defineAction({
    description: "Sets the tags on one or more transactions (comma-separated names).",
    request: z.object({ txnIds: z.array(z.string().min(1)).min(1).max(200), tags: z.string().max(300) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      for (const txnId of args.txnIds) {
        const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", txnId);
        if (!found) continue;
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("tags", args.tags);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.transactions).set({ tags: args.tags }).where(eq(schema.transactions.txnId, txnId));
      }
      const actionId = newId("ACT");
      const queued = await enqueue(ctx, {
        actionId,
        label: "Tags changed",
        entityKey: `txn:${args.txnIds[0]}`,
        lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "setTags", "Changed tags", "", { undo: { kind: "cells", cells: undoCells } }),
        summary: "Changed tags",
        action: "setTags",
        payload: { undo: { kind: "cells", cells: undoCells } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setTxnExcluded: defineAction({
    description: "Leaves one transaction out of the budget totals, or brings it back, without changing its category.",
    request: z.object({ txnId: z.string().min(1), excluded: z.boolean() }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", args.txnId);
      if (!found) throw new Error("That transaction is no longer in the sheet.");
      const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
      edit.set("exclude_from_reports", args.excluded ? YES : NO);
      edit.set("updated_at", todayInTz(await tzOf(db)));
      await db
        .update(schema.transactions)
        .set({ excludeFromReports: args.excluded ? 1 : 0 })
        .where(eq(schema.transactions.txnId, args.txnId));
      const actionId = newId("ACT");
      const summary = args.excluded ? "Left out of the budget" : "Back in the budget";
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `txn:${args.txnId}`,
        lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setExcluded", summary, "", { undo: { kind: "cells", cells: edit.undoCells() } }),
        summary,
        action: "setExcluded",
        payload: { undo: { kind: "cells", cells: edit.undoCells() } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  addTransaction: defineAction({
    description: "Adds a purchase or money received by hand. Amount is whole cents, always positive; direction says which way the money went. With no category it lands in Review like any unsorted purchase.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      merchant: z.string().min(1).max(120),
      amountCents: cents.positive(),
      direction: z.enum(["spent", "received"]),
      accountId: z.string().min(1),
      categoryId: z.string().default(""),
      note: z.string().max(500).default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      if (!account) throw new Error("That account is no longer in the books.");
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const headers = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
      const txnId = newId("TX");
      const amount = (args.direction === "spent" ? 1 : -1) * (args.amountCents / 100);
      let cat: CatRow | undefined;
      if (args.categoryId) {
        [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
      }
      const uncategorized = !cat;
      const values: Record<string, CellValue> = {
        txn_id: txnId,
        date: args.date,
        account_id: account.accountId,
        account_name: account.name,
        merchant_clean: args.merchant,
        description_raw: args.merchant,
        amount,
        category: cat?.name ?? "Uncategorized",
        group: cat?.grp ?? "",
        category_source: "manual",
        split_parent_id: "",
        is_split_child: NO,
        transfer_pair_id: "",
        exclude_from_reports: uncategorized ? YES : cat!.type === "transfer" || cat!.excludeFromBudget === 1 ? YES : NO,
        needs_review: uncategorized ? "uncategorized" : "",
        note: args.note,
        source: "manual",
        source_ref: txnId,
        created_at: today,
        updated_at: today,
        tags: "",
        reviewed: uncategorized ? NO : YES,
        category_id: cat?.categoryId ?? "",
        pending: NO,
        pending_source_ref: "",
        paid_from_goal_id: "",
        confirmed_by: uncategorized ? "" : actor,
        import_id: "",
        deleted_at: "",
      };
      const ops: SheetOp[] = [
        { kind: "append", wb: "ledger", range: "TRANSACTIONS", values: [fullRow(headers, values)], keyCols: 1 },
      ];
      await db.insert(schema.transactions).values({
        txnId, date: args.date, month: args.date.slice(0, 7), accountId: account.accountId, accountName: account.name,
        merchant: args.merchant, description: args.merchant, amount,
        category: cat?.name ?? "Uncategorized", categoryId: cat?.categoryId ?? "", grp: cat?.grp ?? "",
        categorySource: "manual", isTransfer: cat?.type === "transfer" ? 1 : 0,
        excludeFromReports: values.exclude_from_reports === YES ? 1 : 0,
        needsReview: uncategorized ? 1 : 0, reviewReason: uncategorized ? "uncategorized" : "",
        note: args.note, source: "manual", sourceRef: txnId, reviewed: uncategorized ? 0 : 1,
        confirmedBy: uncategorized ? "" : actor,
      });
      if (uncategorized) {
        const rqHeaders = await tabHeaders(ctx, dep, "ledger", "REVIEW_QUEUE");
        const itemId = newId("RQ");
        ops.push({
          kind: "append",
          wb: "ledger",
          range: "REVIEW_QUEUE",
          values: [fullRow(rqHeaders, {
            item_id: itemId, created_at: today, txn_id: txnId, date: args.date, account_name: account.name,
            merchant: args.merchant, amount, issue: "uncategorized", options: "", status: "open",
            resolved_at: "", resolution: "", suggested_action: "", suggested_category: "",
            suggestion_reason: "", suggestion_confidence: "", assigned_to: "", question: "",
          })],
          keyCols: 1,
        });
        await db.insert(schema.reviewItems).values({
          itemId, createdAt: today, txnId, date: args.date, accountName: account.name,
          merchant: args.merchant, amount, issue: "uncategorized", status: "open",
        });
      }
      const actionId = newId("ACT");
      const summary = `Added ${args.merchant}`;
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `txn:${txnId}`,
        lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "addTransaction", summary, "", { undo: { kind: "addTxn", txnId } }),
        summary,
        action: "addTransaction",
        payload: { undo: { kind: "addTxn", txnId } satisfies UndoPayload },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  splitTransaction: defineAction({
    description: "Splits one purchase into parts that must add up to the original amount. The original stops counting and its parts count instead; the original note is kept untouched.",
    request: z.object({
      txnId: z.string().min(1),
      parts: z.array(z.object({ categoryId: z.string().min(1), amountCents: cents.positive(), note: z.string().max(300).default("") })).min(2).max(10),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [parent] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, args.txnId));
      if (!parent || parent.deletedAt) throw new Error("That purchase is no longer in the books.");
      const total = args.parts.reduce((s, p) => s + p.amountCents, 0);
      if (total !== Math.round(parent.amount * 100)) {
        throw new Error("The parts must add up to the whole purchase. They are a little off — check the amounts.");
      }
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const headers = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
      const childIds: string[] = [];
      const childRows: CellValue[][] = [];
      for (const part of args.parts) {
        const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, part.categoryId));
        if (!cat) throw new Error("One of those categories is no longer in the books.");
        const childId = newId("TX");
        childIds.push(childId);
        const amount = part.amountCents / 100;
        childRows.push(fullRow(headers, {
          txn_id: childId, date: parent.date, account_id: parent.accountId, account_name: parent.accountName,
          merchant_clean: parent.merchant, description_raw: parent.description, amount,
          category: cat.name, group: cat.grp, category_source: "manual",
          split_parent_id: parent.txnId, is_split_child: YES, transfer_pair_id: "",
          exclude_from_reports: cat.type === "transfer" || cat.excludeFromBudget === 1 ? YES : NO,
          needs_review: "", note: part.note, source: "split", source_ref: childId,
          created_at: today, updated_at: today, tags: parent.tags, reviewed: YES,
          category_id: cat.categoryId, pending: NO, pending_source_ref: "", paid_from_goal_id: "",
          confirmed_by: actor, import_id: "", deleted_at: "",
        }));
        await db.insert(schema.transactions).values({
          txnId: childId, date: parent.date, month: parent.month, accountId: parent.accountId, accountName: parent.accountName,
          merchant: parent.merchant, description: parent.description, amount,
          category: cat.name, categoryId: cat.categoryId, grp: cat.grp, categorySource: "manual",
          excludeFromReports: cat.type === "transfer" || cat.excludeFromBudget === 1 ? 1 : 0,
          note: part.note, source: "split", sourceRef: childId, splitParentId: parent.txnId, isSplitChild: 1,
          tags: parent.tags, reviewed: 1, confirmedBy: actor,
        });
      }
      const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", parent.txnId);
      if (!found) throw new Error("That purchase is no longer in the sheet.");
      const parentExcludeBefore = cell(found.row, found.headers, "exclude_from_reports") || NO;
      const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
      edit.set("exclude_from_reports", YES);
      edit.set("updated_at", today);
      const ops: SheetOp[] = [
        { kind: "append", wb: "ledger", range: "TRANSACTIONS", values: childRows, keyCols: 1 },
        ...edit.ops(),
      ];
      await db.update(schema.transactions).set({ excludeFromReports: 1 }).where(eq(schema.transactions.txnId, parent.txnId));
      const actionId = newId("ACT");
      const summary = `Split ${parent.merchant} into ${args.parts.length} parts`;
      const payload: { undo: UndoPayload } = {
        undo: { kind: "split", split: { parentTxnId: parent.txnId, childIds, parentExcludeBefore } },
      };
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `txn:${parent.txnId}`,
        lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "split", summary, "", payload),
        summary,
        action: "split",
        payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  unsplitTransaction: defineAction({
    description: "Puts a split purchase back together: the parts are marked deleted (never removed) and the original counts again, with its original note.",
    request: z.object({ txnId: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [parent] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, args.txnId));
      if (!parent) throw new Error("That purchase is no longer in the books.");
      const children = await db.select().from(schema.transactions).where(eq(schema.transactions.splitParentId, args.txnId));
      const live = children.filter((c) => !c.deletedAt);
      if (live.length === 0) throw new Error("That purchase is not split.");
      const [cat] = parent.categoryId
        ? await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, parent.categoryId))
        : [undefined];
      const parentExclude = cat && (cat.type === "transfer" || cat.excludeFromBudget === 1) ? YES : NO;
      const fakeOriginal: typeof schema.actionLog.$inferSelect = {
        id: 0, actionId: "", at: "", actor: "", action: "split", summary: `Split ${parent.merchant}`,
        undoOf: "", undoneBy: "", payload: JSON.stringify({ undo: { kind: "split", split: { parentTxnId: parent.txnId, childIds: live.map((c) => c.txnId), parentExcludeBefore: parentExclude } } }),
      };
      const result = await applyUndoLike(ctx, dep, fakeOriginal);
      ctx.invalidateQueries();
      return result;
    },
  }),

  undo: defineAction({
    description: "Undoes one logged change by its activity-log id: writes the old values back, appends a reversing entry for money moves and goal entries, or marks added rows deleted. Refuses when the change was already undone.",
    request: z.object({ actionId: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const db = ctx.db<typeof schema>();
      const [original] = await db.select().from(schema.actionLog).where(eq(schema.actionLog.actionId, args.actionId));
      if (!original) throw new Error("That change is not in the activity log.");
      const stillQueued = await db
        .select()
        .from(schema.pendingWrites)
        .where(and(eq(schema.pendingWrites.actionId, args.actionId), eq(schema.pendingWrites.status, "failed")));
      if (stillQueued.length > 0) {
        throw new Error("That change has not saved to the sheet yet. Fix it from the saving status first, then undo.");
      }
      return applyUndo(ctx, original);
    },
  }),

  setPlan: defineAction({
    description: "Changes one category's planned amount. Scope 'month' changes just that month; scope 'onwards' changes that month and every month after. The amount for a month is always worked out on read as (this-month edit or monthly amount) plus net moves, never stored stale.",
    request: z.object({
      categoryId: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      // C138.8: a negative plan amount is allowed — money coming back
      // — but only in a Non-Monthly/Annual category (checked in the
      // handler, where the category is known). Bounded either way.
      cents: cents.min(-100_000_000).max(100_000_000),
      scope: z.enum(["month", "onwards"]),
      reason: z.string().max(300).default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      if (args.cents < 0) {
        const db0 = ctx.db<typeof schema>();
        const catRows = await db0.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
        const cat = catRows[0];
        const isNonMonthly = !!cat && (cat.kind === "irregular" || cat.annualType !== "");
        if (!isNonMonthly) {
          throw new Error("A negative plan amount is only for a Non-Monthly/Annual category — it means money coming back.");
        }
      }
      // C35: a typed total may not drop below the category's items for
      // the month — "Everything else" takes the difference, and it
      // cannot go below zero. (Checked for the month being set; the
      // item actions keep every other month consistent themselves.)
      const db = ctx.db<typeof schema>();
      const itemRows = await db.select().from(schema.budgetItems).where(eq(schema.budgetItems.categoryId, args.categoryId));
      if (itemRows.length > 0) {
        const calc: CalcItem[] = itemRows.map((r) => ({
          itemId: r.itemId, categoryId: r.categoryId, name: r.name,
          amountCents: Math.round(r.amount * 100),
          period: r.period === "yearly" ? "yearly" : "monthly",
          dueMonth: r.dueMonth, firstMonth: r.firstMonth, lastMonth: r.lastMonth,
        }));
        const itemsCents = itemsTotalCents(calc, args.categoryId, args.month);
        const movesCents = Math.round((await netMoves(db, args.categoryId, args.month)) * 100);
        const guard = totalGuardError(args.cents + movesCents, itemsCents);
        if (guard) throw new Error(guard);
      }
      const result = await setPlanCore(ctx, dep, args);
      ctx.invalidateQueries();
      return result;
    },
  }),

  saveItem: defineAction({
    description: "Adds an item to a category's list, or changes one (itemId empty = add). An item is a named part of the category's total: adding draws on the unlisted 'Everything else' part first and raises the total only past that; changing an item moves the total by the same amount. Scope 'month' makes the change live for that month only, 'onwards' from that month on; past months never change. A yearly item stores its yearly amount and counts one twelfth a month (the Annual schedule). The total itself stays in the plan (or the yearly amount), so older code still reads the right number.",
    request: z.object({
      itemId: z.string().default(""),
      categoryId: z.string().min(1),
      name: z.string().min(1).max(80),
      cents: cents.positive(),
      period: z.enum(["monthly", "yearly"]),
      dueMonth: z.number().int().min(1).max(12).nullable().default(null),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      scope: z.enum(["month", "onwards"]),
      // C104: the currency the item's amount is typed in ("" = the
      // category's currency). The typed amount is stored as typed.
      currency: z.string().max(3).default(""),
      // C131: charged automatically — the charge comes back by itself.
      autoCharge: z.boolean().default(false),
      chargeDay: z.number().int().min(1).max(31).nullable().default(null),
      chargeMonth: z.number().int().min(1).max(12).nullable().default(null),
      // C135: the serialized rhythm spec for a non-plain rhythm.
      rhythm: z.string().max(400).default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const code = args.currency.trim().toUpperCase();
      if (code !== "" && !/^[A-Z]{3}$/.test(code)) throw new Error("That currency code doesn't read as a three-letter code.");
      const { ops, undo, summary } = await itemChangeCore(ctx, dep, {
        categoryId: args.categoryId, month: args.month, scope: args.scope,
        itemId: args.itemId, remove: false,
        values: {
          name: args.name, amountCents: args.cents, period: args.period,
          dueMonth: args.period === "yearly" ? args.dueMonth : null,
          currency: code,
          autoCharge: args.autoCharge,
          chargeDay: args.autoCharge ? args.chargeDay : null,
          chargeMonth: args.autoCharge && args.period === "yearly" ? (args.chargeMonth ?? args.dueMonth) : null,
          rhythm: args.autoCharge ? args.rhythm : "",
        },
      });
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `items:${args.categoryId}`, lane: "now",
        ops, logRow: actionLogRow(actionId, ctx, "saveItem", summary, "", payload),
        summary, action: "saveItem", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  removeItem: defineAction({
    description: "Removes an item from a category's list, for one month only or from a month on (past months never change). The category's total falls by the item's amount for the months the removal covers. Removing the last item leaves the total as an ordinary typed number.",
    request: z.object({
      itemId: z.string().min(1),
      month: z.string().regex(/^\d{4}-\d{2}$/),
      scope: z.enum(["month", "onwards"]),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.budgetItems).where(eq(schema.budgetItems.itemId, args.itemId));
      if (!row) throw new Error("That item is no longer in the list.");
      const { ops, undo, summary } = await itemChangeCore(ctx, dep, {
        categoryId: row.categoryId, month: args.month, scope: args.scope,
        itemId: args.itemId, remove: true, values: null,
      });
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `items:${row.categoryId}`, lane: "now",
        ops, logRow: actionLogRow(actionId, ctx, "removeItem", summary, "", payload),
        summary, action: "removeItem", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  leaveReviewItem: defineAction({
    description: "Closes a review item with 'Leave as it is' (C85): the purchase keeps the category it has (usually none) and stops asking. Nothing is filed and no total changes.",
    request: z.object({ itemId: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [item] = await db.select().from(schema.reviewItems).where(eq(schema.reviewItems.itemId, args.itemId));
      if (!item || item.status !== "open") throw new Error("That one has already been decided.");
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      const today = todayInTz(await tzOf(db));
      const reviewFound = await findRowById(ctx, dep, "ledger", "REVIEW_QUEUE", "item_id", args.itemId);
      if (reviewFound) {
        const edit = new RowEdit(reviewFound, "REVIEW_QUEUE", "ledger");
        edit.set("status", "resolved");
        edit.set("resolved_at", today);
        edit.set("resolution", "Left as it is");
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
      }
      await db.update(schema.reviewItems).set({ status: "resolved" }).where(eq(schema.reviewItems.itemId, args.itemId));
      if (item.txnId) {
        const txnFound = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", item.txnId);
        if (txnFound) {
          const edit = new RowEdit(txnFound, "TRANSACTIONS", "ledger");
          edit.set("needs_review", "No");
          edit.set("review_reason", "");
          ops.push(...edit.ops());
          undoCells.push(...edit.undoCells());
        }
        await db.update(schema.transactions).set({ needsReview: 0, reviewReason: "" })
          .where(eq(schema.transactions.txnId, item.txnId));
      }
      const actionId = newId("ACT");
      const summary = "Left as it is";
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `txn:${item.txnId}`, lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "leaveReviewItem", summary, "", payload),
        summary, action: "leaveReviewItem", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  moveBudget: defineAction({
    description: "Moves planned money between categories for one month (also how overspending is covered and spare money is assigned; 'unassigned' is a valid end). All moves save as one action with one undo. A move is refused, with the amount left named, when it is more than the source has left. When a move for the current month lands in a goal's linked saving category, the same action also sets that money aside for the goal (a set-aside goal entry in the goal's keep-in account), and undoing the move reverses the entry too.",
    request: z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      moves: z.array(z.object({ from: z.string().min(1), to: z.string().min(1), cents: cents.positive() })).min(1).max(20),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const actor = actorOf(ctx);
      const cats = await db.select().from(schema.categoryMeta);
      const catName = (id: string) => (id === "unassigned" ? "money with no place yet" : cats.find((c) => c.categoryId === id)?.name ?? id);
      const spent = await spentByCategory(db, args.month);
      const runningNet = new Map<string, number>();
      const netOf = async (id: string) => (await netMoves(db, id, args.month)) + (runningNet.get(id) ?? 0);
      for (const m of args.moves) {
        if (m.from === m.to) throw new Error("Pick two different places for a move.");
        if (m.from !== "unassigned") {
          const fromCat = cats.find((c) => c.categoryId === m.from);
          const carried = fromCat?.rollover === 1 ? await carriedInto(db, fromCat, args.month) : 0;
          const planned = carried + (await basePlanned(db, m.from, args.month)) + (await netOf(m.from));
          const left = Math.round((planned - (spent.get(m.from) ?? 0)) * 100);
          if (m.cents > Math.max(0, left)) {
            throw new Error(
              `${catName(m.from)} only has ${left > 0 ? `$${(left / 100).toFixed(2)}` : "nothing"} left in that month. Move that much or less, or take it from somewhere else.`,
            );
          }
        }
        runningNet.set(m.from, (runningNet.get(m.from) ?? 0) - m.cents / 100);
        runningNet.set(m.to, (runningNet.get(m.to) ?? 0) + m.cents / 100);
      }
      const headers = await tabHeaders(ctx, dep, "ledger", "BUDGET_MOVES");
      const rows: CellValue[][] = [];
      const moveIds: string[] = [];
      // Giving money to a goal through the budget sets it aside (Part 4.3):
      // when a move for the CURRENT month lands in a goal's linked saving
      // category, the same action records a set-aside goal entry for that
      // goal, dated today, in the goal's keep-in account — so the Checking
      // forecast falls by the gift as well as To assign. Moves for other
      // months, and moves between non-goal categories, create no entry.
      const today = todayInTz(await tzOf(db));
      const isCurrentMonth = args.month === today.slice(0, 7);
      const goalsAll = isCurrentMonth ? await db.select().from(schema.goals) : [];
      const goalLinksAll = isCurrentMonth ? await db.select().from(schema.goalAccounts) : [];
      const accountsAll = isCurrentMonth ? await db.select().from(schema.accounts) : [];
      const entryHeaders = isCurrentMonth ? await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES") : null;
      const goalEntryRows: CellValue[][] = [];
      const createdEntries: NonNullable<UndoPayload["goalEntries"]> = [];
      const keepInAccountId = (goal: (typeof goalsAll)[number]): string => {
        const keep = (goal.keepIn ?? "").trim();
        if (keep) {
          const byId = accountsAll.find((a) => a.accountId === keep);
          if (byId) return byId.accountId;
          const byName = accountsAll.find((a) => a.name === keep);
          if (byName) return byName.accountId;
          return keep;
        }
        return goalLinksAll.find((l) => l.goalId === goal.goalId)?.accountId ?? "";
      };
      for (const m of args.moves) {
        const moveId = newId("MV");
        moveIds.push(moveId);
        const toSpent = m.to !== "unassigned" ? (spent.get(m.to) ?? 0) : 0;
        const toPlanned = m.to !== "unassigned" ? (await basePlanned(db, m.to, args.month)) + (await netMoves(db, m.to, args.month)) : 0;
        const moveType = m.to !== "unassigned" && toSpent > toPlanned ? "cover_overspend" : "planned_reallocation";
        rows.push(fullRow(headers, {
          move_id: moveId, created_at: new Date().toISOString(), applied_at: new Date().toISOString(),
          effective_month: args.month, from_category: m.from, to_category: m.to, amount: m.cents / 100,
          move_type: moveType, from_remaining_before: "", to_remaining_before: "", reason: "",
          requested_by: actor, status: "applied", reverses_move_id: "", sheet_ref: "",
        }));
        await db.insert(schema.budgetMoves).values({
          moveId, createdAt: new Date().toISOString(), effectiveMonth: args.month,
          fromCategory: m.from, toCategory: m.to, amount: m.cents / 100, moveType,
          requestedBy: actor, status: "applied",
        });
        if (isCurrentMonth && entryHeaders && m.to !== "unassigned") {
          const goal = goalsAll.find((g) => g.active === 1 && g.planCategoryId === m.to);
          const accountId = goal ? keepInAccountId(goal) : "";
          if (goal && accountId) {
            const entryId = newId("GE");
            goalEntryRows.push(fullRow(entryHeaders, {
              entry_id: entryId, goal_id: goal.goalId, date: today, amount: m.cents / 100,
              kind: "contribution", txn_id: "", account_id: accountId, note: "",
              created_by: actor, state: "set_aside", match_txn_id: "",
            }));
            createdEntries.push({
              entryId, goalId: goal.goalId, accountId, amount: m.cents / 100,
              kind: "contribution", txnId: "", state: "set_aside", matchTxnId: "",
            });
            await db.insert(schema.goalEntries).values({
              entryId, goalId: goal.goalId, date: today, amount: m.cents / 100,
              kind: "contribution", txnId: "", accountId, note: "", createdBy: actor,
              state: "set_aside", matchTxnId: "",
            });
          }
        }
      }
      const actionId = newId("ACT");
      const summary = args.moves
        .map((m) => `Moved $${(m.cents / 100).toFixed(2)} from ${catName(m.from)} to ${catName(m.to)}`)
        .join("; ");
      const payload: { undo: UndoPayload } = { undo: { kind: "moves", moveIds, goalEntries: createdEntries } };
      const moveOps: SheetOp[] = [{ kind: "append", wb: "ledger", range: "BUDGET_MOVES", values: rows, keyCols: 1 }];
      if (goalEntryRows.length > 0) {
        moveOps.push({ kind: "append", wb: "ledger", range: "GOAL_ENTRIES", values: goalEntryRows, keyCols: 1 });
      }
      const queued = await enqueue(ctx, {
        actionId,
        label: summary,
        entityKey: `plan:${args.month}`,
        lane: "now",
        ops: moveOps,
        logRow: actionLogRow(actionId, ctx, "moveBudget", summary, "", payload),
        summary,
        action: "moveBudget",
        payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveCategory: defineAction({
    description: "Creates or edits a category. Creating one asks for its monthly amount and adds its line to the plan, linked by category_id. Editing can rename it, change its kind, or restart what it carries over (a new start month and opening amount). It also carries the Non-Monthly/Annual switch: annualType 'once' (paid once a year, with a due month) or 'through' (spent through the year) puts the category in the merged Non-Monthly/Annual group; annualType '' clears the annual fields and returns it to monthly planning. entryBasis says how the amount was entered — 'year' (the yearly amount is the truth) or 'month' (the months are the truth and the year is their sum); switching the basis never changes any month's money. setAsideCents sets a paid-once category's own monthly set-aside and setAsideAuto returns it to the automatic amount; a typed set-aside is always accepted, even when it will fall short of the bill. Switching only sets or clears these fields — transactions and past plan values are untouched.",
    request: z.object({
      id: z.string().default(""),
      name: z.string().min(1).max(80),
      kind: z.enum(["bill", "everyday", "irregular", "saving", "income", "transfer"]),
      group: z.string().max(80).default(""),
      monthlyCents: cents.min(0).nullable().default(null),
      rollover: z.boolean().nullable().default(null),
      rolloverStartMonth: z.string().default(""),
      rolloverOpeningCents: cents.nullable().default(null),
      // Annual (phase 3): null = leave the annual fields as they are;
      // "once"/"through" = set them from yearlyCents/dueMonth; "" = clear.
      yearlyCents: cents.min(0).nullable().default(null),
      annualType: z.enum(["once", "through", ""]).nullable().default(null),
      dueMonth: z.number().int().min(1).max(12).nullable().default(null),
      // C75: how the amount was entered — null = leave as is. "year" =
      // the yearly amount is the truth; "month" = the months are.
      entryBasis: z.enum(["year", "month"]).nullable().default(null),
      // C75: a paid-once category's own monthly set-aside. Null = leave
      // as is; setAsideAuto true = back to the automatic amount (clears
      // any typed one). A typed amount never blocks saving, however
      // short of the bill it falls.
      setAsideCents: cents.min(0).nullable().default(null),
      setAsideAuto: z.boolean().default(false),
      // C104/C119b: the currency the category's amounts are typed
      // in. Null = leave as is; a code = that currency, stored as
      // chosen (the main currency included — the client no longer
      // sends "" for it, since a codeless row reads as a legacy USD
      // row). Only the display basis changes — stored amounts are
      // never converted or rewritten by this.
      currency: z.string().max(3).nullable().default(null),
      // C141: the category's group (what it is about), by group id.
      // Null = leave as is; a value ("" included) = store it in the
      // appended group_id column. Renaming a group never touches this
      // — the group list lives in the category_groups setting.
      groupId: z.string().max(60).nullable().default(null),
      // C141: switch a category off or on. Off hides it from the
      // lists; its purchases, plan and history stay exactly as they
      // are. Null = leave as is.
      active: z.boolean().nullable().default(null),
    }),
    response: queuedResponse.extend({ categoryId: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      if (args.id) {
        const found = await findRowById(ctx, dep, "ledger", "CATEGORIES", "category_id", args.id);
        if (!found) throw new Error("That category is no longer in the sheet.");
        const edit = new RowEdit(found, "CATEGORIES", "ledger");
        edit.set("name", args.name);
        edit.set("kind", args.kind);
        edit.set("type", args.kind === "income" ? "income" : args.kind === "transfer" ? "transfer" : "expense");
        if (args.group) edit.set("group", args.group);
        if (args.rollover != null) edit.set("rollover", args.rollover ? YES : NO);
        if (args.rolloverStartMonth) edit.set("rollover_start_month", args.rolloverStartMonth);
        if (args.rolloverOpeningCents != null) edit.set("rollover_opening", args.rolloverOpeningCents / 100);
        // Annual switch: set or clear ONLY the appended annual columns —
        // history, transactions and past plan values stay exactly as they are.
        const annualSet = args.annualType === "once" || args.annualType === "through"
          ? {
              yearlyAmount: (args.yearlyCents ?? 0) / 100,
              annualType: args.annualType,
              dueMonth: args.annualType === "once" ? (args.dueMonth ?? null) : null,
            }
          : args.annualType === ""
            ? { yearlyAmount: null, annualType: "", dueMonth: null }
            : null;
        if (annualSet) {
          if (annualSet.annualType) {
            edit.set("yearly_amount", annualSet.yearlyAmount ?? "");
            edit.set("annual_type", annualSet.annualType);
            edit.set("due_month", annualSet.dueMonth ?? "");
            if (args.group === "" ) edit.set("group", "Annual");
          } else {
            edit.set("yearly_amount", "");
            edit.set("annual_type", "");
            edit.set("due_month", "");
            // Leaving the group clears how it was entered and any own
            // set-aside with it — the fields belong to the group.
            edit.set("entry_basis", "");
            edit.set("set_aside_monthly", "");
          }
        }
        // C75: the entry basis and a paid-once category's own set-aside
        // ride in the same appended columns. Setting the annual fields
        // without a basis keeps the basis already stored (an Annual
        // category with none reads as "year").
        if (args.entryBasis != null && annualSet?.annualType !== "") {
          edit.set("entry_basis", args.entryBasis);
        }
        if (args.setAsideAuto) {
          edit.set("set_aside_monthly", "");
        } else if (args.setAsideCents != null) {
          edit.set("set_aside_monthly", args.setAsideCents / 100);
        }
        if (args.currency != null) {
          const code = args.currency.trim().toUpperCase();
          if (code !== "" && !/^[A-Z]{3}$/.test(code)) throw new Error("That currency code doesn't read as a three-letter code.");
          edit.set("currency", code);
        }
        if (args.groupId != null) edit.set("group_id", args.groupId.trim());
        if (args.active != null) edit.set("active", args.active ? YES : NO);
        await db
          .update(schema.categoryMeta)
          .set({
            name: args.name,
            kind: args.kind,
            type: args.kind === "income" ? "income" : args.kind === "transfer" ? "transfer" : "expense",
            grp: args.group || undefined,
            rollover: args.rollover == null ? undefined : args.rollover ? 1 : 0,
            rolloverStartMonth: args.rolloverStartMonth || undefined,
            rolloverOpening: args.rolloverOpeningCents == null ? undefined : args.rolloverOpeningCents / 100,
            ...(annualSet ? { yearlyAmount: annualSet.yearlyAmount, annualType: annualSet.annualType, dueMonth: annualSet.dueMonth, ...(annualSet.annualType && !args.group ? { grp: "Annual" } : {}), ...(annualSet.annualType === "" ? { entryBasis: "", setAsideMonthly: null } : {}) } : {}),
            ...(args.entryBasis != null && annualSet?.annualType !== "" ? { entryBasis: args.entryBasis } : {}),
            ...(args.setAsideAuto ? { setAsideMonthly: null } : args.setAsideCents != null ? { setAsideMonthly: args.setAsideCents / 100 } : {}),
            ...(args.currency != null ? { currency: args.currency.trim().toUpperCase() } : {}),
            ...(args.groupId != null ? { groupId: args.groupId.trim() } : {}),
            ...(args.active != null ? { active: args.active ? 1 : 0 } : {}),
          })
          .where(eq(schema.categoryMeta.categoryId, args.id));
        const more: SheetOp[] = [];
        const moreUndo: UndoCell[] = [];
        const oldName = cell(found.row, found.headers, "name");
        if (oldName && oldName !== args.name) {
          const renamed = await renameCategoryUses(ctx, dep, oldName, args.name);
          more.push(...renamed.ops);
          moreUndo.push(...renamed.undoCells);
        }
        const month = today.slice(0, 7);
        const planLine = (await db.select().from(schema.planLines)
          .where(and(eq(schema.planLines.categoryId, args.id), eq(schema.planLines.month, month))))[0];
        if (args.monthlyCents != null && planLine && args.monthlyCents !== Math.round(planLine.monthly * 100)) {
          const plan = await setPlanCore(ctx, dep, { categoryId: args.id, month, cents: args.monthlyCents, scope: "onwards" }, false);
          more.push(...plan.ops);
          moreUndo.push(...plan.undoCells);
        }
        const actionId = newId("ACT");
        const summary = `Changed ${args.name}`;
        const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: [...edit.undoCells(), ...moreUndo] } };
        const queued = await enqueue(ctx, {
          actionId, label: summary, entityKey: `category:${args.id}`, lane: "batch",
          ops: [...edit.ops(), ...more],
          logRow: actionLogRow(actionId, ctx, "saveCategory", summary, "", payload),
          summary, action: "saveCategory", payload,
        });
        ctx.invalidateQueries();
        return { ...queued, categoryId: args.id };
      }
      // Create. An annual category's plan line carries the derived monthly
      // amount; the yearly amount is the stored truth.
      const isAnnualCreate = args.annualType === "once" || args.annualType === "through";
      const created = await createCategoryCore(ctx, dep, {
        name: args.name,
        kind: args.kind,
        group: isAnnualCreate && !args.group ? "Annual" : args.group,
        monthlyCents: isAnnualCreate ? Math.round((args.yearlyCents ?? 0) / 12) : (args.monthlyCents ?? 0),
        rollover: args.rollover ?? args.kind === "irregular",
        today,
        yearlyCents: isAnnualCreate ? (args.yearlyCents ?? 0) : null,
        annualType: args.annualType === "once" || args.annualType === "through" ? args.annualType : "",
        dueMonth: isAnnualCreate && args.annualType === "once" ? (args.dueMonth ?? null) : null,
        entryBasis: isAnnualCreate ? (args.entryBasis ?? "year") : "",
        setAsideCents: isAnnualCreate && args.annualType === "once" ? args.setAsideCents : null,
        currency: (args.currency ?? "").trim().toUpperCase(),
        groupId: (args.groupId ?? "").trim(),
      });
      const actionId = newId("ACT");
      const summary = `Added ${args.name}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "categoryDeactivate", categoryId: created.categoryId } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `category:${created.categoryId}`, lane: "now",
        ops: created.ops,
        logRow: actionLogRow(actionId, ctx, "saveCategory", summary, "", payload),
        summary, action: "saveCategory", payload,
      });
      ctx.invalidateQueries();
      return { ...queued, categoryId: created.categoryId };
    },
  }),

  mergeCategories: defineAction({
    description: "Moves every purchase from one category into another, links the old plan lines to the surviving category by id, and retires the old category. Plan lines that cannot be linked are reported as skipped, never silently dropped.",
    request: z.object({ fromId: z.string().min(1), intoId: z.string().min(1) }),
    response: queuedResponse.extend({ movedCount: z.number(), relinkedLines: z.number(), skippedLines: z.array(z.string()) }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      if (args.fromId === args.intoId) throw new Error("Pick two different categories to merge.");
      const [into] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.intoId));
      const [from] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.fromId));
      if (!into || !from) throw new Error("One of those categories is no longer in the books.");
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const all = await db.select().from(schema.transactions).where(eq(schema.transactions.categoryId, args.fromId));
      const live = all.filter((t) => !t.deletedAt);
      const children = await db.select().from(schema.transactions).where(inArray(schema.transactions.splitParentId, live.map((t) => t.txnId)));
      const parentIds = new Set(children.filter((c) => !c.deletedAt).map((c) => c.splitParentId));
      const normal = live.filter((t) => !parentIds.has(t.txnId));
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      if (normal.length > 0) {
        const outcome = await categorizeCore(ctx, dep, normal.map((t) => t.txnId), into, actor, today, false);
        ops.push(...outcome.ops);
        undoCells.push(...outcome.undoCells);
      }
      for (const parent of live.filter((t) => parentIds.has(t.txnId))) {
        const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", parent.txnId);
        if (!found) continue;
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("category", into.name);
        edit.set("group", into.grp);
        edit.set("category_id", into.categoryId);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db
          .update(schema.transactions)
          .set({ category: into.name, grp: into.grp, categoryId: into.categoryId })
          .where(eq(schema.transactions.txnId, parent.txnId));
      }
      // Plan lines: relink by category_id, reporting skips (C9).
      const skippedLines: string[] = [];
      let relinked = 0;
      const planRows = await readTab(ctx, dep, "plan", "PLAN_LINES");
      const planHeaders = headerMap(planRows);
      const intoYears = new Set(
        (await db.select().from(schema.planLines).where(eq(schema.planLines.categoryId, args.intoId))).map((l) => l.month.slice(0, 4)),
      );
      for (let i = 1; i < planRows.length; i++) {
        const row = planRows[i] ?? [];
        if (cell(row, planHeaders, "category_id") !== args.fromId) continue;
        const year = cell(row, planHeaders, "year");
        const planRow = cell(row, planHeaders, "plan_row");
        if (intoYears.has(year)) {
          skippedLines.push(`Plan line row ${planRow} for ${year} — ${into.name} already has a line that year`);
          continue;
        }
        const edit = new RowEdit({ rowNumber: i + 1, row, headers: planHeaders }, "PLAN_LINES", "plan");
        edit.set("category_id", args.intoId);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        relinked++;
        await db
          .update(schema.planLines)
          .set({ categoryId: args.intoId })
          .where(and(eq(schema.planLines.categoryId, args.fromId), eq(schema.planLines.planRow, Math.round(money(planRow)))));
      }
      const renamed = await renameCategoryUses(ctx, dep, from.name, into.name);
      ops.push(...renamed.ops);
      undoCells.push(...renamed.undoCells);
      const catFound = await findRowById(ctx, dep, "ledger", "CATEGORIES", "category_id", args.fromId);
      if (catFound) {
        const edit = new RowEdit(catFound, "CATEGORIES", "ledger");
        edit.set("active", NO);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.categoryMeta).set({ active: 0 }).where(eq(schema.categoryMeta.categoryId, args.fromId));
      }
      const actionId = newId("ACT");
      const summary = `Merged ${from.name} into ${into.name}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `category:${args.fromId}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "mergeCategories", summary, "", payload),
        summary, action: "mergeCategories", payload,
      });
      ctx.invalidateQueries();
      return { ...queued, movedCount: live.length, relinkedLines: relinked, skippedLines };
    },
  }),

  saveGoal: defineAction({
    description: "Creates or edits a goal: name, target (in the goal's own currency — the GOALS tab's last column; a new goal without one is stamped with the household's currency of the day), optional date, where the money sits (whole account or part of one), and its planned monthly amount, which lives in the budget's Saving section through a linked category. Debt goals link the account whose balance is the progress.",
    request: z.object({
      id: z.string().default(""),
      name: z.string().min(1).max(80),
      goalType: z.enum(["save_up", "pay_down"]).default("save_up"),
      targetCents: cents.min(0),
      targetDate: z.string().default(""),
      monthlyCents: cents.min(0).nullable().default(null),
      planCategoryId: z.string().default(""),
      spendingReducesProgress: z.boolean().default(false),
      debtAccountId: z.string().default(""),
      startingDebtCents: cents.min(0).nullable().default(null),
      priority: z.number().int().min(0).max(99).default(0),
      // C119b: the currency the target is written in (the GOALS tab's
      // last column). "" on a create = stamp the household's currency
      // of the day, so the row keeps meaning what it meant when it was
      // saved even if the main currency changes later; "" on an edit
      // leaves the stored code alone.
      currency: z.string().max(3).default(""),
      accounts: z.array(z.object({
        accountId: z.string().min(1),
        mode: z.enum(["whole", "part"]),
        fixedCents: cents.min(0).nullable().default(null),
      })).max(10).optional(), // left out = leave the goal's accounts alone
    }),
    response: queuedResponse.extend({ goalId: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      let goalId = args.id;
      let planCategoryId = args.planCategoryId;
      // C119b: the target's currency — the caller's code, or the
      // household's main currency of the day stamped at creation.
      const settings = await settingsMap(db);
      const householdCcy = (settings.get("currency") ?? "USD").trim().toUpperCase() || "USD";
      const newGoalCcy = args.currency.trim().toUpperCase() || householdCcy;
      const editGoalCcy = args.currency.trim().toUpperCase();

      if (!goalId) {
        goalId = `${args.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "goal"}_${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
        // A new goal with a monthly amount gets its own saving category so
        // the plan lives in one place: the budget (G2).
        if (args.monthlyCents != null && !planCategoryId) {
          const created = await createCategoryCore(ctx, dep, {
            name: args.name, kind: "saving", group: "Goals", monthlyCents: args.monthlyCents, rollover: false, today,
          });
          planCategoryId = created.categoryId;
          ops.push(...created.ops);
        }
        const headers = await tabHeaders(ctx, dep, "ledger", "GOALS");
        ops.push({
          kind: "append", wb: "ledger", range: "GOALS",
          values: [fullRow(headers, {
            goal_id: goalId, name: args.name, current_amount: 0, target_amount: args.targetCents / 100,
            monthly_planned: planCategoryId ? "" : args.monthlyCents != null ? args.monthlyCents / 100 : "",
            target_date: args.targetDate, status: "active", notes: "", type: args.goalType, active: YES,
            priority: args.priority, spending_reduces_progress: args.spendingReducesProgress ? YES : NO,
            debt_account_id: args.debtAccountId,
            starting_debt: args.startingDebtCents != null ? args.startingDebtCents / 100 : "",
            plan_category_id: planCategoryId,
            currency: newGoalCcy,
          })],
          keyCols: 1,
        });
        await db.insert(schema.goals).values({
          goalId, name: args.name, targetAmount: args.targetCents / 100,
          monthlyPlanned: planCategoryId ? null : args.monthlyCents != null ? args.monthlyCents / 100 : null,
          targetDate: args.targetDate || null, status: "active", goalType: args.goalType, active: 1,
          priority: args.priority, spendingReducesProgress: args.spendingReducesProgress ? 1 : 0,
          debtAccountId: args.debtAccountId,
          startingDebt: args.startingDebtCents != null ? args.startingDebtCents / 100 : null,
          planCategoryId,
          currency: newGoalCcy,
        });
      } else {
        const found = await findRowById(ctx, dep, "ledger", "GOALS", "goal_id", goalId);
        if (!found) throw new Error("That goal is no longer in the sheet.");
        const edit = new RowEdit(found, "GOALS", "ledger");
        edit.set("name", args.name);
        edit.set("target_amount", args.targetCents / 100);
        edit.set("target_date", args.targetDate);
        edit.set("type", args.goalType);
        edit.set("priority", args.priority);
        edit.set("spending_reduces_progress", args.spendingReducesProgress ? YES : NO);
        edit.set("debt_account_id", args.debtAccountId);
        if (editGoalCcy) edit.set("currency", editGoalCcy);
        if (args.startingDebtCents != null) edit.set("starting_debt", args.startingDebtCents / 100);
        if (planCategoryId) edit.set("plan_category_id", planCategoryId);
        if (!planCategoryId && args.monthlyCents != null) edit.set("monthly_planned", args.monthlyCents / 100);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        const [existing] = await db.select().from(schema.goals).where(eq(schema.goals.goalId, goalId));
        planCategoryId = planCategoryId || existing?.planCategoryId || "";
        await db
          .update(schema.goals)
          .set({
            name: args.name, targetAmount: args.targetCents / 100, targetDate: args.targetDate || null,
            goalType: args.goalType, priority: args.priority,
            spendingReducesProgress: args.spendingReducesProgress ? 1 : 0,
            debtAccountId: args.debtAccountId,
            startingDebt: args.startingDebtCents != null ? args.startingDebtCents / 100 : undefined,
            planCategoryId: planCategoryId || undefined,
            currency: editGoalCcy || undefined,
            monthlyPlanned: !planCategoryId && args.monthlyCents != null ? args.monthlyCents / 100 : undefined,
          })
          .where(eq(schema.goals.goalId, goalId));
      }

      // Where the money sits. Only touched when the caller says where.
      if (args.accounts) {
      const linkHeaders = await tabHeaders(ctx, dep, "ledger", "GOAL_ACCOUNTS");
      const linkRows = await readTab(ctx, dep, "ledger", "GOAL_ACCOUNTS");
      const linkHeaderMap = headerMap(linkRows);
      const wanted = new Map(args.accounts.map((a) => [a.accountId, a]));
      for (let i = 1; i < linkRows.length; i++) {
        const row = linkRows[i] ?? [];
        if (cell(row, linkHeaderMap, "goal_id") !== goalId) continue;
        const accountId = cell(row, linkHeaderMap, "account_id");
        const want = wanted.get(accountId);
        const edit = new RowEdit({ rowNumber: i + 1, row, headers: linkHeaderMap }, "GOAL_ACCOUNTS", "ledger");
        if (want) {
          edit.set("mode", want.mode);
          edit.set("fixed_amount", want.fixedCents != null ? want.fixedCents / 100 : "");
          wanted.delete(accountId);
        } else {
          // No way to remove a link row; a part link of $0 counts nothing.
          edit.set("mode", "part");
          edit.set("fixed_amount", 0);
        }
        if (edit.size > 0) {
          ops.push(...edit.ops());
          undoCells.push(...edit.undoCells());
        }
      }
      await db.delete(schema.goalAccounts).where(eq(schema.goalAccounts.goalId, goalId));
      for (const a of args.accounts) {
        await db.insert(schema.goalAccounts).values({
          goalId, accountId: a.accountId, mode: a.mode,
          fixedAmount: a.fixedCents != null ? a.fixedCents / 100 : null,
        });
      }
      for (const a of wanted.values()) {
        ops.push({
          kind: "append", wb: "ledger", range: "GOAL_ACCOUNTS",
          values: [fullRow(linkHeaders, {
            goal_id: goalId, account_id: a.accountId, mode: a.mode,
            fixed_amount: a.fixedCents != null ? a.fixedCents / 100 : "",
          })],
          keyCols: 2,
        });
      }
      }

      // The monthly plan lives in the budget when there is a linked category.
      if (planCategoryId && args.monthlyCents != null) {
        const month = today.slice(0, 7);
        const planResult = await setPlanCore(ctx, dep, { categoryId: planCategoryId, month, cents: args.monthlyCents, scope: "onwards" }, false);
        ops.push(...planResult.ops);
      }

      const actionId = newId("ACT");
      const summary = args.id ? `Changed ${args.name}` : `Started saving for ${args.name}`;
      const payload: { undo: UndoPayload } = {
        undo: args.id ? { kind: "cells", cells: undoCells } : { kind: "goalDeactivate", goalId },
      };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `goal:${goalId}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "saveGoal", summary, "", payload),
        summary, action: "saveGoal", payload,
      });
      void actor;
      ctx.invalidateQueries();
      return { ...queued, goalId };
    },
  }),

  setBillStatus: defineAction({
    description: "Confirms a detected recurring series as a recurring charge (status active) or dismisses it (status ignored — the detector keeps the row but the app stops suggesting it). Part 5.4.",
    request: z.object({
      billId: z.string().min(1),
      decision: z.enum(["confirm", "ignore"]),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [bill] = await db.select().from(schema.recurringItems).where(eq(schema.recurringItems.recurringId, args.billId));
      if (!bill) throw new Error("That series is no longer in the books.");
      const found = await findRowById(ctx, dep, "ledger", "RECURRING", "recurring_id", args.billId);
      if (!found) throw new Error("That series is no longer in the sheet.");
      const status = args.decision === "confirm" ? "active" : "ignored";
      const edit = new RowEdit(found, "RECURRING", "ledger");
      edit.set("status", status);
      const ops = [...edit.ops()];
      const undoCells = [...edit.undoCells()];
      await db.update(schema.recurringItems).set({ status }).where(eq(schema.recurringItems.recurringId, args.billId));
      const actionId = newId("ACT");
      const summary = args.decision === "confirm" ? `Confirmed the ${bill.merchant} recurring charge` : `Not a recurring charge: ${bill.merchant}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `bill:${args.billId}`, lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "setBillStatus", summary, "", { undo: { kind: "cells", cells: undoCells } }),
        summary, action: "setBillStatus", payload: { undo: { kind: "cells", cells: undoCells } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setGoalStatus: defineAction({
    description: "Finishes a goal (status complete — it stays visible as done) or archives it (no longer active, kept in the books), or brings an archived/finished goal back to active. Part 5.2: the goals screens offer all three.",
    request: z.object({
      goalId: z.string().min(1),
      status: z.enum(["active", "complete", "archived"]),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [goal] = await db.select().from(schema.goals).where(eq(schema.goals.goalId, args.goalId));
      if (!goal) throw new Error("That goal is no longer in the books.");
      const found = await findRowById(ctx, dep, "ledger", "GOALS", "goal_id", args.goalId);
      if (!found) throw new Error("That goal is no longer in the sheet.");
      const edit = new RowEdit(found, "GOALS", "ledger");
      edit.set("status", args.status);
      edit.set("active", args.status === "archived" ? NO : YES);
      const ops = [...edit.ops()];
      const undoCells = [...edit.undoCells()];
      await db.update(schema.goals)
        .set({ status: args.status, active: args.status === "archived" ? 0 : 1 })
        .where(eq(schema.goals.goalId, args.goalId));
      const actionId = newId("ACT");
      const summary = args.status === "complete"
        ? `Finished ${goal.name}`
        : args.status === "archived" ? `Archived ${goal.name}` : `Brought ${goal.name} back`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `goal:${args.goalId}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "setGoalStatus", summary, "", { undo: { kind: "cells", cells: undoCells } }),
        summary, action: "setGoalStatus", payload: { undo: { kind: "cells", cells: undoCells } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  addGoalMoney: defineAction({
    description: "Adds money to a goal in one account, optionally counting a specific transfer toward it. Refused, with the shortfall named, when the account does not have that much free — goal money is never quietly shrunk. A transfer can count toward goals only up to its own amount, across all goals. For a goal linked to the account as a whole account, a set-aside is always allowed: the entry adds on top of the balance until the transfer arrives.",
    request: z.object({
      goalId: z.string().min(1),
      accountId: z.string().min(1),
      cents: cents.positive(),
      sourceTxnId: z.string().default(""),
      note: z.string().max(300).default(""),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(""),
      state: z.enum(["set_aside", "moved"]).default("set_aside"),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [goal] = await db.select().from(schema.goals).where(eq(schema.goals.goalId, args.goalId));
      if (!goal || goal.active !== 1) throw new Error("That goal is no longer in the books.");
      const accounts = await db.select().from(schema.accounts);
      const account = accounts.find((a) => a.accountId === args.accountId);
      if (!account) throw new Error("That account is no longer in the books.");
      const entries = await db.select().from(schema.goalEntries);
      const links = await db.select().from(schema.goalAccounts);
      if (args.sourceTxnId) {
        const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, args.sourceTxnId));
        if (!txn) throw new Error("That transfer is no longer in the books.");
        const used = entries
          .filter((e) => e.txnId === args.sourceTxnId)
          .reduce((s, e) => s + Math.round(e.amount * 100), 0);
        if (used + args.cents > Math.round(Math.abs(txn.amount) * 100)) {
          throw new Error("That transfer already counts in full toward goals, so it cannot count again here.");
        }
      } else if (!links.some((l) => l.goalId === args.goalId && l.accountId === args.accountId && l.mode === "whole")) {
        // The free-money guard applies to the account the money leaves.
        // For a goal linked to this account as a WHOLE account it does
        // not (Part 4.3): the accountFreeCents answer for a whole-linked
        // account is always 0, which used to refuse every set-aside. A
        // set-aside entry for a whole-account goal adds on top of the
        // balance until the transfer arrives, then drops — the money
        // itself leaves the spending account, not this one. Part-account
        // goals keep the guard exactly as before.
        const free = accountFreeCents(args.accountId, accounts, entries, links);
        if (free != null && args.cents > free) {
          throw new Error(
            `${account.name} has ${free > 0 ? `$${(free / 100).toFixed(2)}` : "nothing"} free — the rest is already counted toward goals. Add that much, or pick another account.`,
          );
        }
      }
      const actor = actorOf(ctx);
      const today = args.date || todayInTz(await tzOf(db));
      const entryState = args.sourceTxnId ? "moved" : args.state;
      const entryId = newId("GE");
      const headers = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");
      const kind = args.sourceTxnId ? "transfer" : "contribution";
      const row = fullRow(headers, {
        entry_id: entryId, goal_id: args.goalId, date: today, amount: args.cents / 100, kind,
        txn_id: args.sourceTxnId, account_id: args.accountId, note: args.note, created_by: actor,
        state: entryState, match_txn_id: "",
      });
      await db.insert(schema.goalEntries).values({
        entryId, goalId: args.goalId, date: today, amount: args.cents / 100, kind,
        txnId: args.sourceTxnId, accountId: args.accountId, note: args.note, createdBy: actor,
        state: entryState, matchTxnId: "",
      });
      const actionId = newId("ACT");
      const summary = `Added $${(args.cents / 100).toFixed(2)} to ${goal.name}`;
      const payload: { undo: UndoPayload } = {
        undo: { kind: "goalEntry", entry: { entryId, goalId: args.goalId, accountId: args.accountId, amount: args.cents / 100, kind, txnId: args.sourceTxnId, state: entryState, matchTxnId: "" } },
      };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `goal:${args.goalId}`, lane: "now",
        ops: [{ kind: "append", wb: "ledger", range: "GOAL_ENTRIES", values: [row], keyCols: 1 }],
        logRow: actionLogRow(actionId, ctx, "addGoalMoney", summary, "", payload),
        summary, action: "addGoalMoney", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  useGoalMoney: defineAction({
    description: "Takes money out of a goal: either spent on the goal (link a purchase and it stops using this month's budget, keeping its category) or taken back to the account's free money.",
    request: z.object({
      goalId: z.string().min(1),
      accountId: z.string().min(1),
      cents: cents.positive(),
      purchaseTxnId: z.string().default(""),
      note: z.string().max(300).default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [goal] = await db.select().from(schema.goals).where(eq(schema.goals.goalId, args.goalId));
      if (!goal || goal.active !== 1) throw new Error("That goal is no longer in the books.");
      const accounts = await db.select().from(schema.accounts);
      const entries = await db.select().from(schema.goalEntries);
      const links = await db.select().from(schema.goalAccounts);
      const figures = goalFigures(goal, entries, links, accounts);
      if (args.cents > Math.round(figures.saved * 100)) {
        throw new Error(`${goal.name} has $${figures.saved.toFixed(2)} saved. Use that much or less.`);
      }
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const entryId = newId("GE");
      const headers = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");
      const ops: SheetOp[] = [{
        kind: "append", wb: "ledger", range: "GOAL_ENTRIES",
        values: [fullRow(headers, {
          entry_id: entryId, goal_id: args.goalId, date: today, amount: -args.cents / 100,
          kind: args.purchaseTxnId ? "spend" : "withdrawal", txn_id: args.purchaseTxnId,
          account_id: args.accountId, note: args.note, created_by: actor,
        })],
        keyCols: 1,
      }];
      await db.insert(schema.goalEntries).values({
        entryId, goalId: args.goalId, date: today, amount: -args.cents / 100,
        kind: args.purchaseTxnId ? "spend" : "withdrawal", txnId: args.purchaseTxnId,
        accountId: args.accountId, note: args.note, createdBy: actor,
      });
      if (args.purchaseTxnId) {
        const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", args.purchaseTxnId);
        if (!found) throw new Error("That purchase is no longer in the sheet.");
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("paid_from_goal_id", args.goalId);
        edit.set("updated_at", today);
        ops.push(...edit.ops());
        await db
          .update(schema.transactions)
          .set({ paidFromGoalId: args.goalId })
          .where(eq(schema.transactions.txnId, args.purchaseTxnId));
      }
      const actionId = newId("ACT");
      const summary = args.purchaseTxnId
        ? `Paid $${(args.cents / 100).toFixed(2)} from ${goal.name}`
        : `Took $${(args.cents / 100).toFixed(2)} back from ${goal.name}`;
      const payload: { undo: UndoPayload } = {
        undo: { kind: "goalEntry", entry: { entryId, goalId: args.goalId, accountId: args.accountId, amount: -args.cents / 100, kind: args.purchaseTxnId ? "spend" : "withdrawal", txnId: args.purchaseTxnId } },
      };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `goal:${args.goalId}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "useGoalMoney", summary, "", payload),
        summary, action: "useGoalMoney", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveBill: defineAction({
    description: "Creates or edits a tracked recurring charge: name, amount in cents, how often it comes back (the cadence holds the serialized rhythm — plain monthly/weekly/biweekly/yearly, or the rhythm spec for twice a month, every N weeks or months, last-day and end dates), the day it lands and its next date, its category and account. A rhythm change applies from the next date on; past landings never change.",
    request: z.object({
      id: z.string().default(""),
      name: z.string().min(1).max(80),
      cents: cents.min(0),
      dueDay: z.number().int().min(1).max(31).nullable().default(null),
      categoryId: z.string().default(""),
      accountId: z.string().default(""),
      cadence: z.string().max(400).default("monthly"),
      // C135: the rhythm's next landing (YYYY-MM-DD); "" = work it
      // out from the due day, as before.
      nextDate: z.string().max(10).default(""),
    }),
    response: queuedResponse.extend({ billId: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      const [cat] = args.categoryId
        ? await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId))
        : [undefined];
      // C135: the rhythm decides the next landing. A stored spec
      // carries its own anchor; a plain cadence with a due day keeps
      // the old month-step. The due day stored is the rhythm's own.
      const rhythm = parseRhythm(args.cadence, args.dueDay, args.nextDate || "");
      const dueDayStored = rhythmDueDay(rhythm) ?? args.dueDay;
      const nextDue = args.nextDate && /^\d{4}-\d{2}-\d{2}$/.test(args.nextDate)
        ? args.nextDate
        : dueDayStored != null ? nextDueDate(today, dueDayStored) : "";
      if (args.id) {
        const found = await findRowById(ctx, dep, "ledger", "RECURRING", "recurring_id", args.id);
        if (!found) throw new Error("That recurring charge is no longer in the sheet.");
        const edit = new RowEdit(found, "RECURRING", "ledger");
        edit.set("merchant", args.name);
        edit.set("typical_amount", args.cents / 100);
        edit.set("due_day", dueDayStored ?? "");
        edit.set("cadence", args.cadence);
        if (cat) edit.set("category", cat.name);
        if (args.accountId) edit.set("account_id", args.accountId);
        edit.set("next_expected_date", nextDue);
        await db
          .update(schema.recurringItems)
          .set({
            merchant: args.name, typicalAmount: args.cents / 100, dueDay: dueDayStored, cadence: args.cadence,
            category: cat?.name, categoryId: cat?.categoryId, accountId: args.accountId || undefined, nextExpectedDate: nextDue,
          })
          .where(eq(schema.recurringItems.recurringId, args.id));
        const actionId = newId("ACT");
        const summary = `Changed the ${args.name} recurring charge`;
        const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
        const queued = await enqueue(ctx, {
          actionId, label: summary, entityKey: `bill:${args.id}`, lane: "batch",
          ops: edit.ops(),
          logRow: actionLogRow(actionId, ctx, "saveBill", summary, "", payload),
          summary, action: "saveBill", payload,
        });
        ctx.invalidateQueries();
        return { ...queued, billId: args.id };
      }
      const billId = newId("REC");
      const headers = await tabHeaders(ctx, dep, "ledger", "RECURRING");
      const row = fullRow(headers, {
        recurring_id: billId, merchant: args.name, account_id: args.accountId, category: cat?.name ?? "",
        cadence: args.cadence, typical_amount: args.cents / 100, amount_variance_pct: 0,
        last_date: "", next_expected_date: nextDue, status: "active", is_income: NO,
        due_day: dueDayStored ?? "", paid_txn_id: "", payday_override: "",
      });
      await db.insert(schema.recurringItems).values({
        recurringId: billId, merchant: args.name, accountId: args.accountId, category: cat?.name ?? "",
        categoryId: cat?.categoryId ?? "", cadence: args.cadence, typicalAmount: args.cents / 100,
        nextExpectedDate: nextDue, status: "active", dueDay: dueDayStored,
      });
      const actionId = newId("ACT");
      const summary = `Started tracking the ${args.name} recurring charge`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `bill:${billId}`, lane: "now",
        ops: [{ kind: "append", wb: "ledger", range: "RECURRING", values: [row], keyCols: 1 }],
        logRow: actionLogRow(actionId, ctx, "saveBill", summary, "", { undo: { kind: "none" } }),
        summary, action: "saveBill", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return { ...queued, billId };
    },
  }),

  markBillPaid: defineAction({
    description: "Marks a recurring charge paid, optionally by linking the purchase that paid it. A payment linked to a bank purchase moves the next due date on by one cycle; a hand tick leaves the due date where it is, so the Checking forecast keeps taking the charge off on its due day until the bank shows the payment.",
    request: z.object({ billId: z.string().min(1), txnId: z.string().default("") }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [bill] = await db.select().from(schema.recurringItems).where(eq(schema.recurringItems.recurringId, args.billId));
      if (!bill) throw new Error("That recurring charge is no longer in the books.");
      const today = todayInTz(await tzOf(db));
      let paidDate = today;
      if (args.txnId) {
        const [txn] = await db.select().from(schema.transactions).where(eq(schema.transactions.txnId, args.txnId));
        if (txn) paidDate = txn.date;
      }
      const found = await findRowById(ctx, dep, "ledger", "RECURRING", "recurring_id", args.billId);
      if (!found) throw new Error("That recurring charge is no longer in the sheet.");
      const edit = new RowEdit(found, "RECURRING", "ledger");
      edit.set("paid_txn_id", args.txnId || `manual:${today}`);
      edit.set("last_date", paidDate);
      // A hand tick (no bank transaction) must NOT advance the due date
      // (Part 4.4 step 1): the bill stays taken off in the Checking
      // forecast on its due day until the bank shows the payment. The
      // tick still marks the bill paid for the Bills screen's "to go"
      // state (paid_txn_id + last_date above). Only a payment matched to
      // a real bank transaction moves the next due date on.
      const isManualTick = !args.txnId;
      let next = "";
      if (!isManualTick) {
        // The next bill follows the one just paid, on the charge's own
        // rhythm (C135): a weekly charge steps a week, a quarterly one
        // three months. Plain monthly charges keep the old month-step.
        const rhythm = parseRhythm(bill.cadence, bill.dueDay, bill.nextExpectedDate);
        const isPlainMonthly = bill.cadence.trim() === "monthly" || bill.cadence.trim() === "";
        if (!isPlainMonthly && (rhythm.kind !== "monthly" || rhythm.day == null || rhythm.endsOn)) {
          const base = bill.nextExpectedDate && bill.nextExpectedDate <= addMonths(paidDate, 1) ? bill.nextExpectedDate : paidDate;
          next = stepAfter(rhythm, base > paidDate ? base : paidDate);
          if (next && next <= paidDate) next = stepAfter(rhythm, paidDate);
        } else {
          // Rent due the 1st and paid the 3rd is next due the 1st of next month.
          const cycle = bill.nextExpectedDate && bill.nextExpectedDate <= addMonths(paidDate, 1) ? bill.nextExpectedDate : paidDate;
          next = bill.dueDay ? nextDueDate(`${addMonths(`${cycle.slice(0, 7)}-01`, 1).slice(0, 7)}-01`, bill.dueDay) : "";
          if (next && next <= paidDate && bill.dueDay) next = nextDueDate(paidDate, bill.dueDay);
        }
        if (next) edit.set("next_expected_date", next);
      }
      await db
        .update(schema.recurringItems)
        .set({ paidTxnId: args.txnId || `manual:${today}`, lastDate: paidDate, nextExpectedDate: next || bill.nextExpectedDate })
        .where(eq(schema.recurringItems.recurringId, args.billId));
      const actionId = newId("ACT");
      const summary = `Marked ${bill.merchant} paid`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `bill:${args.billId}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "markBillPaid", summary, "", payload),
        summary, action: "markBillPaid", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  assignReview: defineAction({
    description: "Hands one review item to the other person with a question. It leaves your list and waits in theirs; a note alone never does this — the item stays undecided until they file it.",
    request: z.object({ itemId: z.string().min(1), person: z.string().min(1).max(60), question: z.string().max(300).default("") }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "REVIEW_QUEUE", "item_id", args.itemId);
      if (!found) throw new Error("That item is no longer in the sheet.");
      const edit = new RowEdit(found, "REVIEW_QUEUE", "ledger");
      edit.set("assigned_to", args.person);
      edit.set("question", args.question);
      await db
        .update(schema.reviewItems)
        .set({ assignedTo: args.person, question: args.question })
        .where(eq(schema.reviewItems.itemId, args.itemId));
      const actionId = newId("ACT");
      const summary = `Asked ${args.person} about one purchase`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `review:${args.itemId}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "assignReview", summary, "", payload),
        summary, action: "assignReview", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  readPdf: defineAction({
    description: "Opens a PDF statement or payslip the person chose and returns its printed words with their places on the page. Nothing is stored or logged: not the file, not the words, not the password.",
    request: z.object({ base64: z.string().min(8).max(11_000_000), password: z.string().max(200).default("") }),
    response: z.object({
      words: z.array(z.object({ text: z.string(), x0: z.number(), x1: z.number(), y: z.number(), page: z.number(), size: z.number() })),
      problem: z.enum(["", "password", "wrong-password", "scanned"]),
    }),
    async handler(ctx, args) {
      if (!DEMO_MODE) requireWriter(ctx);
      const { pdfWords } = await import("./pdf");
      return pdfWords(new Uint8Array(Buffer.from(args.base64, "base64")), args.password || undefined);
    },
  }),

  previewImport: defineAction({
    description: "Shows how a statement's rows would land in one account, and saves nothing. Send the file's text (CSV or OFX), or send the rows already read from any other file (a PDF, a scan, a photo) together with the opening and closing balance printed on it. The answer marks rows that are already here and says whether the balances add up. Amounts are money out positive, money in negative.",
    request: z.object({
      accountId: z.string().min(1),
      fileName: z.string().min(1).max(200),
      text: z.string().max(2_000_000).default(""),
      rows: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: z.string().min(1).max(200), amountCents: cents })).max(2000).optional(),
      openingBalanceCents: cents.nullable().default(null),
      closingBalanceCents: cents.nullable().default(null),
      flipSigns: z.boolean().default(false),
    }),
    response: z.object({
      rows: z.array(z.object({
        index: z.number(), date: z.string(), description: z.string(), amountCents: z.number(),
        duplicate: z.boolean(), duplicateTxnId: z.string(),
      })),
      newCount: z.number(),
      duplicateCount: z.number(),
      singleAmountColumn: z.boolean(),
      accountType: z.string(),
      balanceCheck: z.enum(["match", "off", "none"]),
      offByCents: z.number(),
    }),
    async handler(ctx, args) {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      if (!account) throw new Error("That account is no longer in the books.");
      const today = todayInTz(await tzOf(db));
      const isCard = (account.acctType ?? "").toLowerCase().includes("credit");
      const opt = { today, isCard, dayFirst: account.country !== "" && !/^(us|usa|united states)$/i.test(account.country) };
      const read = args.rows ? null : /<OFX>/i.test(args.text) ? readOfx(args.text, opt) : readCsv(args.text, opt);
      const list = args.rows ?? read!.rows.map((r) => ({ ...r, amountCents: args.flipSigns && read!.signsOpen ? -r.amountCents : r.amountCents }));
      if (list.length === 0) throw new Error("No purchases could be read from that file. Check it is the bank's statement, and try again.");
      const existing = await db.select().from(schema.transactions).where(eq(schema.transactions.accountId, args.accountId));
      const booked = matchBooked(list, existing.filter((t) => !t.deletedAt && t.isSplitChild !== 1)
        .map((t) => ({ txnId: t.txnId, date: t.date, amountCents: Math.round(t.amount * 100), text: `${t.merchant}\n${t.description}` })));
      const check = checkBalance(list, args.openingBalanceCents ?? read?.openingCents ?? null, args.closingBalanceCents ?? read?.closingCents ?? null, isCard);
      const rows = list.map((r, index) => ({
        index, date: r.date, description: r.description, amountCents: r.amountCents,
        duplicate: booked[index] !== "", duplicateTxnId: booked[index]!,
      }));
      return {
        rows,
        newCount: rows.filter((r) => !r.duplicate).length,
        duplicateCount: rows.filter((r) => r.duplicate).length,
        singleAmountColumn: read?.signsOpen ?? false,
        accountType: account.acctType,
        balanceCheck: check.result, offByCents: check.offCents,
      };
    },
  }),

  commitImport: defineAction({
    description: "Saves the checked rows from an import preview as transactions for one account, under one import id so the whole import can be undone together. Rows matched to bank-fed purchases are skipped, never duplicated. The closing balance, when given, is saved dated at the statement's closing date and only becomes the account's current balance when that date is the newest.",
    request: z.object({
      accountId: z.string().min(1),
      fileName: z.string().min(1).max(200),
      periodStart: z.string().default(""),
      periodEnd: z.string().default(""),
      openingBalanceCents: cents.nullable().default(null),
      closingBalanceCents: cents.nullable().default(null),
      closingDate: z.string().default(""),
      rows: z.array(z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        description: z.string().min(1).max(200),
        amountCents: cents,
        skip: z.boolean().default(false),
      })).min(1).max(2000),
    }),
    response: queuedResponse.extend({ importId: z.string(), committed: z.number(), needsReview: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      if (!account) throw new Error("That account is no longer in the books.");
      const actor = actorOf(ctx);
      const today = todayInTz(await tzOf(db));
      const importId = newId("IMP");
      const cats = await db.select().from(schema.categoryMeta);
      const catByName = new Map(cats.map((c) => [c.name.toLowerCase(), c]));
      const merchants = await db.select().from(schema.merchantMappings);
      // The ONE shared rule engine decides (C116): the same applyRules
      // the preview and Review use. Goal and bill effects are not
      // landed by an import (its undo deletes rows wholesale); applying
      // the rule to past purchases lands them with a full undo.
      const ruleRows = await db.select().from(schema.rules);
      const allAccountsForRules = await db.select().from(schema.accounts);
      const allGoalsForRules = await db.select().from(schema.goals);
      const allRecurringForRules = await db.select().from(schema.recurringItems);
      const settingsForRules = await db.select().from(schema.settingsKv);
      const groupsForRules = parseGroupsSetting(settingsForRules.find((s) => s.key === "category_groups")?.value);
      const rctx = ruleContextOf(cats, allAccountsForRules, allGoalsForRules, allRecurringForRules, groupsForRules);
      const defs = ruleDefsOf(ruleRows, cats);
      const catById = new Map(cats.map((c) => [c.categoryId, c]));
      const txnHeaders = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
      const rqHeaders = await tabHeaders(ctx, dep, "ledger", "REVIEW_QUEUE");
      const chosen = args.rows.filter((r) => !r.skip);
      const occurrences = new Map<string, number>();
      const txnRows: CellValue[][] = [];
      const rqRows: CellValue[][] = [];
      let needsReviewCount = 0;
      for (const r of chosen) {
        const base = `${args.accountId}|${r.date}|${r.amountCents}|${r.description.toLowerCase()}`;
        const occ = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, occ);
        const fingerprint = `${hashText(base)}${occ > 1 ? `-${occ}` : ""}`;
        // The import is part of the id: an undone import leaves its rows marked
        // deleted, and the same file must still be able to come back.
        const txnId = `st_${fingerprint}_${importId.slice(-6)}`;
        const mapping = merchants.find(
          (m) => m.merchant.toLowerCase() === r.description.toLowerCase() && m.defaultCategory && !m.defaultCategory.toUpperCase().startsWith("MIXED"),
        );
        // Rules first, like the bank sync (Q5); learned shops second.
        const purchase: RulePurchase = {
          txnId, merchant: r.description, bankText: r.description, amountCents: r.amountCents,
          date: r.date, accountId: account.accountId, accountName: account.name, accountOwner: account.owner,
          isTransfer: false, categoryId: "", categoryName: "", groupId: "", labels: [], categoryManual: false,
          note: "", pending: false, otherAccountId: "", otherLast4: last4InText(r.description),
        };
        const outcome = applyRules(defs, purchase, rctx);
        let ruleCat = outcome.categoryId ? catById.get(outcome.categoryId) : undefined;
        if (!ruleCat && outcome.transfer && rctx.transferCategoryId) ruleCat = catById.get(rctx.transferCategoryId);
        if (!ruleCat && outcome.income) {
          const id = rctx.incomeCategoryIdBySource.get(normText(outcome.income.sourceName));
          if (id) ruleCat = catById.get(id);
        }
        const cat = ruleCat ?? (mapping ? catByName.get(mapping.defaultCategory.toLowerCase()) : undefined);
        const catSource = ruleCat ? "rule" : cat ? "merchant_history" : "";
        const amount = r.amountCents / 100;
        const merchantClean = outcome.renameTo ?? r.description;
        const rowTags = outcome.labels.join(", ");
        const rowNote = outcome.noteText ?? "";
        const splitParts = outcome.split?.parts ?? null;
        const excluded = splitParts !== null || outcome.exclude
          ? true
          : cat ? (cat.type === "transfer" || cat.excludeFromBudget === 1) : true;
        const issue = !cat
          ? "uncategorized"
          : outcome.splitFailedRuleId
            ? "A rule's split didn't fit this purchase"
            : outcome.ask
              ? "A rule asked for a look"
              : "";
        txnRows.push(fullRow(txnHeaders, {
          txn_id: txnId, date: r.date, account_id: account.accountId, account_name: account.name,
          merchant_clean: merchantClean, description_raw: r.description, amount,
          category: cat?.name ?? "Uncategorized", group: cat?.grp ?? "", category_source: catSource,
          split_parent_id: "", is_split_child: NO, transfer_pair_id: "",
          exclude_from_reports: excluded ? YES : NO,
          needs_review: issue, note: rowNote, source: "statement", source_ref: fingerprint,
          created_at: today, updated_at: today, tags: rowTags, reviewed: cat && !issue ? YES : NO,
          category_id: cat?.categoryId ?? "", pending: NO, pending_source_ref: "", paid_from_goal_id: "",
          confirmed_by: "", import_id: importId, deleted_at: "",
        }));
        await db.insert(schema.transactions).values({
          txnId, date: r.date, month: r.date.slice(0, 7), accountId: account.accountId, accountName: account.name,
          merchant: merchantClean, description: r.description, amount,
          category: cat?.name ?? "Uncategorized", categoryId: cat?.categoryId ?? "", grp: cat?.grp ?? "",
          categorySource: catSource,
          isTransfer: outcome.transfer ? 1 : 0,
          excludeFromReports: excluded ? 1 : 0,
          needsReview: issue ? 1 : 0, reviewReason: issue,
          note: rowNote, tags: rowTags,
          source: "statement", sourceRef: fingerprint, reviewed: cat && !issue ? 1 : 0, importId,
        });
        if (splitParts) {
          for (const part of splitParts) {
            const partCat = catById.get(part.categoryId);
            if (!partCat) continue;
            const childId = newId("TX");
            const partAmount = part.cents / 100;
            txnRows.push(fullRow(txnHeaders, {
              txn_id: childId, date: r.date, account_id: account.accountId, account_name: account.name,
              merchant_clean: merchantClean, description_raw: r.description, amount: partAmount,
              category: partCat.name, group: partCat.grp, category_source: "rule",
              split_parent_id: txnId, is_split_child: YES, transfer_pair_id: "",
              exclude_from_reports: partCat.type === "transfer" || partCat.excludeFromBudget === 1 ? YES : NO,
              needs_review: "", note: "", source: "split", source_ref: childId,
              created_at: today, updated_at: today, tags: rowTags, reviewed: YES,
              category_id: partCat.categoryId, pending: NO, pending_source_ref: "", paid_from_goal_id: "",
              confirmed_by: "", import_id: importId, deleted_at: "",
            }));
            await db.insert(schema.transactions).values({
              txnId: childId, date: r.date, month: r.date.slice(0, 7), accountId: account.accountId, accountName: account.name,
              merchant: merchantClean, description: r.description, amount: partAmount,
              category: partCat.name, categoryId: partCat.categoryId, grp: partCat.grp, categorySource: "rule",
              excludeFromReports: partCat.type === "transfer" || partCat.excludeFromBudget === 1 ? 1 : 0,
              source: "split", sourceRef: childId, splitParentId: txnId, isSplitChild: 1,
              tags: rowTags, reviewed: 1, importId,
            });
          }
        }
        if (issue) {
          needsReviewCount++;
          const itemId = newId("RQ");
          rqRows.push(fullRow(rqHeaders, {
            item_id: itemId, created_at: today, txn_id: txnId, date: r.date, account_name: account.name,
            merchant: merchantClean, amount, issue, options: "", status: "open",
            resolved_at: "", resolution: "", suggested_action: "", suggested_category: "",
            suggestion_reason: "", suggestion_confidence: "", assigned_to: "", question: "",
          }));
          await db.insert(schema.reviewItems).values({
            itemId, createdAt: today, txnId, date: r.date, accountName: account.name,
            merchant: merchantClean, amount, issue, status: "open",
          });
        }
      }
      const ops: SheetOp[] = [];
      if (txnRows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "TRANSACTIONS", values: txnRows, keyCols: 1 });
      if (rqRows.length > 0) ops.push({ kind: "append", wb: "ledger", range: "REVIEW_QUEUE", values: rqRows, keyCols: 1 });
      // Q6: when the reader gave the statement's opening and closing
      // balances, work out the closing balance from the rows and record
      // whether they tie — the import page shows the same difference before
      // anything is saved. Money out is positive in the ledger, so a bank
      // account's balance falls by the rows' total; a card's owed balance
      // rises by it.
      // Every row counts here, also the ones left out because the bank feed
      // already brought them: they are on the statement all the same.
      const isCard = (account.acctType ?? "").toLowerCase().includes("credit");
      const tie = checkBalance(args.rows, args.openingBalanceCents, args.closingBalanceCents, isCard);
      const computedClosingCents = tie.computedCents;
      const tieStatus = tie.result === "none" ? "" : tie.result === "match" ? "tie" : `off by ${(tie.offCents / 100).toFixed(2)}`;
      const impHeaders = await tabHeaders(ctx, dep, "ledger", "STATEMENT_IMPORTS");
      ops.push({
        kind: "append", wb: "ledger", range: "STATEMENT_IMPORTS",
        values: [fullRow(impHeaders, {
          import_id: importId, received_at: new Date().toISOString(), file_name: args.fileName,
          institution: account.institution, account_id: account.accountId,
          period_start: args.periodStart, period_end: args.periodEnd,
          opening_balance: args.openingBalanceCents != null ? args.openingBalanceCents / 100 : "",
          closing_balance_printed: args.closingBalanceCents != null ? args.closingBalanceCents / 100 : "",
          closing_balance_computed: computedClosingCents != null ? computedClosingCents / 100 : "",
          tie_status: tieStatus, rows_parsed: args.rows.length,
          rows_committed: chosen.length, status: "committed", notes: "",
        })],
        keyCols: 1,
      });
      await db.insert(schema.statementImports).values({
        importId, createdAt: new Date().toISOString(), accountId: account.accountId,
        fileName: args.fileName, rowCount: chosen.length, status: "committed",
      });
      // The closing balance lands dated at the statement's closing date (S5).
      if (args.closingDate && args.closingBalanceCents != null) {
        const balHeaders = await tabHeaders(ctx, dep, "ledger", "BALANCE_SNAPSHOTS");
        ops.push({
          kind: "append", wb: "ledger", range: "BALANCE_SNAPSHOTS",
          values: [fullRow(balHeaders, {
            date: args.closingDate, account_id: account.accountId,
            balance: args.closingBalanceCents / 100, source: "statement",
          })],
          keyCols: 2,
        });
        await db.insert(schema.balanceSnapshots).values({
          date: args.closingDate, accountId: account.accountId, balance: args.closingBalanceCents / 100, source: "statement",
        });
        if (!account.balanceAsOf || args.closingDate >= account.balanceAsOf) {
          const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", account.accountId);
          if (found) {
            const edit = new RowEdit(found, "ACCOUNTS", "ledger");
            edit.set("current_balance", args.closingBalanceCents / 100);
            edit.set("balance_as_of", args.closingDate);
            edit.set("balance_updated_at", today);
            ops.push(...edit.ops());
            await db
              .update(schema.accounts)
              .set({ currentBalance: args.closingBalanceCents / 100, balanceAsOf: args.closingDate, balanceUpdatedAt: today })
              .where(eq(schema.accounts.accountId, account.accountId));
          }
        }
      }
      const actionId = newId("ACT");
      const summary = `Imported ${chosen.length} purchases from ${args.fileName}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "import", importId } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `import:${importId}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "commitImport", summary, "", payload),
        summary, action: "commitImport", payload,
      });
      void actor;
      ctx.invalidateQueries();
      return { ...queued, importId, committed: chosen.length, needsReview: needsReviewCount };
    },
  }),

  undoImport: defineAction({
    description: "Reverses one committed import: every purchase it added is marked deleted (never removed) and the import is marked undone. If any imported purchase has been edited since, their ids are returned and nothing changes unless forced.",
    request: z.object({ importId: z.string().min(1), force: z.boolean().default(false) }),
    response: z.object({ blocked: z.boolean(), editedTxnIds: z.array(z.string()), count: z.number(), actionId: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const result = await undoImportCore(ctx, dep, args.importId, args.force);
      if (result.edited.length > 0) {
        return { blocked: true, editedTxnIds: result.edited, count: 0, actionId: "" };
      }
      const actionId = newId("ACT");
      const summary = `Undid the import of ${result.count} purchases`;
      await enqueue(ctx, {
        actionId, label: summary, entityKey: `import:${args.importId}`, lane: "now",
        ops: result.extraOps,
        logRow: actionLogRow(actionId, ctx, "undoImport", summary, "", {}),
        summary, action: "undoImport", payload: {},
      });
      ctx.invalidateQueries();
      return { blocked: false, editedTxnIds: [], count: result.count, actionId };
    },
  }),

  saveRule: defineAction({
    description: "Creates or edits a filing rule written as a sentence: when the merchant contains this text, file under that category.",
    request: z.object({
      id: z.string().default(""),
      name: z.string().min(1).max(120),
      matchType: z.string().default("merchant_contains"),
      matchValue: z.string().min(1).max(120),
      actionCategory: z.string().min(1).max(80),
      active: z.boolean().default(true),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      if (args.id) {
        const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", args.id);
        if (!found) throw new Error("That rule is no longer in the sheet.");
        const edit = new RowEdit(found, "RULES", "ledger");
        edit.set("name", args.name);
        edit.set("match_type", args.matchType);
        edit.set("match_value", args.matchValue);
        edit.set("action_category", args.actionCategory);
        edit.set("active", args.active ? YES : NO);
        await db
          .update(schema.rules)
          .set({ name: args.name, matchType: args.matchType, matchValue: args.matchValue, actionCategory: args.actionCategory, active: args.active ? 1 : 0 })
          .where(eq(schema.rules.ruleId, args.id));
        const actionId = newId("ACT");
        const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
        const queued = await enqueue(ctx, {
          actionId, label: `Changed the rule for ${args.matchValue}`, entityKey: `rule:${args.id}`, lane: "batch",
          ops: edit.ops(),
          logRow: actionLogRow(actionId, ctx, "saveRule", `Changed the rule for ${args.matchValue}`, "", payload),
          summary: `Changed the rule for ${args.matchValue}`, action: "saveRule", payload,
        });
        ctx.invalidateQueries();
        return queued;
      }
      const ruleId = newId("RULE");
      const all = await db.select().from(schema.rules);
      const priority = Math.max(0, ...all.map((r) => r.priority)) + 1;
      const headers = await tabHeaders(ctx, dep, "ledger", "RULES");
      await db.insert(schema.rules).values({
        ruleId, priority, name: args.name, matchType: args.matchType, matchValue: args.matchValue,
        actionCategory: args.actionCategory, source: "user", active: args.active ? 1 : 0,
      });
      const actionId = newId("ACT");
      const queued = await enqueue(ctx, {
        actionId, label: `Added a rule for ${args.matchValue}`, entityKey: `rule:${ruleId}`, lane: "now",
        ops: [{
          kind: "append", wb: "ledger", range: "RULES",
          values: [fullRow(headers, {
            rule_id: ruleId, priority, name: args.name, match_type: args.matchType, match_value: args.matchValue,
            account_scope: "", amount_condition: "", action_category: args.actionCategory, action_notes: "",
            source: "user", active: args.active ? YES : NO,
          })],
          keyCols: 1,
        }],
        logRow: actionLogRow(actionId, ctx, "saveRule", `Added a rule for ${args.matchValue}`, "", { undo: { kind: "none" } }),
        summary: `Added a rule for ${args.matchValue}`, action: "saveRule", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveRuleV2: defineAction({
    description: "Creates or edits a builder rule (WHEN conditions + THEN actions, stored as text in the RULES tab's appended columns, with its plain sentence), and optionally applies it to past purchases as one undoable step.",
    request: z.object({
      id: z.string().default(""),
      name: z.string().min(1).max(120),
      conditionsJson: z.string().max(20000),
      actionsJson: z.string().max(20000),
      active: z.boolean().default(true),
      applyToPast: z.boolean().default(false),
      includeClosedMonths: z.boolean().default(false),
      /** C126: "Put this rule above it" — the rule this one is saved
       *  directly above. The reorder rides in the SAME action as the
       *  save (and the apply), so one Undo takes back all three. */
      aboveId: z.string().default(""),
    }),
    response: queuedResponse.extend({ appliedCount: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const world = await loadRuleWorld(db);
      const stored = parseStoredRule(args.conditionsJson, args.actionsJson);
      if (!stored) throw new Error("That rule couldn't be read. Check its conditions and actions, then try again.");
      const headers = await tabHeaders(ctx, dep, "ledger", "RULES");
      let ruleId = args.id;
      // The save's own parts, collected first and enqueued once below:
      // with an apply or a "put above" reorder in the same tap, all of
      // it is ONE action with ONE Undo (C126) — before, the apply was
      // a second action and the toast's Undo named only it, so the
      // rule itself survived its own Undo.
      let saveOps: SheetOp[] = [];
      let saveUndoCells: NonNullable<UndoPayload["cells"]> = [];
      let createdRuleId = "";
      let saveSummary = "";
      let saveLane: "batch" | "now" = "batch";
      if (args.id) {
        const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", args.id);
        if (!found) throw new Error("That rule is no longer in the sheet.");
        const def: RuleDef = {
          ruleId: args.id, name: args.name, priority: 0, active: args.active,
          combine: stored.combine, startsOn: stored.startsOn, endsOn: stored.endsOn,
          conditions: stored.conditions, actions: stored.actions, sentence: "", legacy: false,
        };
        const sentence = ruleSentence(def, world.names);
        const edit = new RowEdit(found, "RULES", "ledger");
        edit.set("name", args.name);
        edit.set("conditions_json", args.conditionsJson);
        edit.set("actions_json", args.actionsJson);
        edit.set("sentence", sentence);
        edit.set("active", args.active ? YES : NO);
        // The old columns stay the record for legacy readers: the
        // first category action, if any, is mirrored into
        // action_category; match columns are cleared only when the
        // builder rule has no legacy-shaped reading.
        const catAction = stored.actions.find((a) => a.kind === "category");
        const catName = catAction && catAction.kind === "category" ? world.rctx.categoryNameById.get(catAction.categoryId) ?? "" : "";
        edit.set("action_category", catName);
        await db.update(schema.rules).set({
          name: args.name, conditionsJson: args.conditionsJson, actionsJson: args.actionsJson,
          sentence, active: args.active ? 1 : 0, actionCategory: catName,
        }).where(eq(schema.rules.ruleId, args.id));
        saveOps = edit.ops();
        saveUndoCells = edit.undoCells();
        saveSummary = `Changed the rule “${args.name}”`;
      } else {
        ruleId = newId("RULE");
        createdRuleId = ruleId;
        const priority = Math.max(0, ...world.ruleRows.map((r) => r.priority)) + 1;
        const def: RuleDef = {
          ruleId, name: args.name, priority, active: args.active,
          combine: stored.combine, startsOn: stored.startsOn, endsOn: stored.endsOn,
          conditions: stored.conditions, actions: stored.actions, sentence: "", legacy: false,
        };
        const sentence = ruleSentence(def, world.names);
        const catAction = stored.actions.find((a) => a.kind === "category");
        const catName = catAction && catAction.kind === "category" ? world.rctx.categoryNameById.get(catAction.categoryId) ?? "" : "";
        await db.insert(schema.rules).values({
          ruleId, priority, name: args.name, matchType: "", matchValue: "",
          actionCategory: catName, source: "user", active: args.active ? 1 : 0,
          conditionsJson: args.conditionsJson, actionsJson: args.actionsJson, sentence,
        });
        saveOps = [{
          kind: "append", wb: "ledger", range: "RULES",
          values: [fullRow(headers, {
            rule_id: ruleId, priority, name: args.name, match_type: "", match_value: "",
            account_scope: "", amount_condition: "", action_category: catName, action_notes: "",
            source: "user", active: args.active ? YES : NO,
            conditions_json: args.conditionsJson, actions_json: args.actionsJson, sentence,
          })],
          keyCols: 1,
        }];
        saveSummary = `Added the rule “${args.name}”`;
        saveLane = "now";
      }
      if (!args.applyToPast && !args.aboveId) {
        const actionId = newId("ACT");
        const payload: { undo: UndoPayload } = createdRuleId
          ? { undo: { kind: "ruleRow", ruleId: createdRuleId } }
          : { undo: { kind: "cells", cells: saveUndoCells } };
        const saved = await enqueue(ctx, {
          actionId, label: saveSummary, entityKey: `rule:${ruleId}`, lane: saveLane,
          ops: saveOps,
          logRow: actionLogRow(actionId, ctx, "saveRuleV2", saveSummary, "", payload),
          summary: saveSummary, action: "saveRuleV2", payload,
        });
        ctx.invalidateQueries();
        return { ...saved, appliedCount: 0 };
      }
      // "Put this rule above it": renumber in place, the reorder's old
      // priorities joining the same undo payload (reorderRules' shape).
      const orderOps: SheetOp[] = [];
      const orderUndoCells: NonNullable<UndoPayload["cells"]> = [];
      if (args.aboveId && args.aboveId !== ruleId) {
        const rows = await db.select().from(schema.rules);
        const byId = new Map(rows.map((r) => [r.ruleId, r]));
        const ids = [...rows].sort((a, b) => a.priority - b.priority).map((r) => r.ruleId).filter((id) => id !== ruleId);
        const at = ids.indexOf(args.aboveId);
        if (at >= 0) {
          ids.splice(at, 0, ruleId);
          let n = 0;
          for (const id of ids) {
            n += 1;
            const row = byId.get(id);
            if (!row || row.priority === n) continue;
            const foundRow = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", id);
            if (!foundRow) continue;
            const edit = new RowEdit(foundRow, "RULES", "ledger");
            edit.set("priority", n);
            orderOps.push(...edit.ops());
            orderUndoCells.push(...edit.undoCells());
            await db.update(schema.rules).set({ priority: n }).where(eq(schema.rules.ruleId, id));
          }
        }
      }
      // Apply the whole rule set (this rule included, in its place) to
      // past purchases — folded into this same action (C126).
      let appliedCount = 0;
      let applyOps: SheetOp[] = [];
      let applyUndo: UndoPayload | null = null;
      if (args.applyToPast) {
        const fresh = await loadRuleWorld(db);
        const applied = await applyRulesToPastCore(ctx, dep, fresh, { includeClosedMonths: args.includeClosedMonths });
        appliedCount = applied.count;
        applyOps = applied.ops;
        applyUndo = applied.undo;
      }
      const actionId = newId("ACT");
      const summary = args.applyToPast ? `${saveSummary}, and applied it to past purchases` : saveSummary;
      const payload: { undo: UndoPayload } = {
        undo: {
          kind: "ruleSaveApply",
          cells: [...saveUndoCells, ...orderUndoCells, ...(applyUndo?.cells ?? [])],
          splits: applyUndo?.splits ?? [],
          goalEntries: applyUndo?.goalEntries ?? [],
          reviewItemIds: applyUndo?.reviewItemIds ?? [],
          ...(createdRuleId ? { ruleId: createdRuleId } : {}),
        },
      };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `rule:${ruleId}`, lane: "now",
        ops: [...saveOps, ...orderOps, ...applyOps],
        logRow: actionLogRow(actionId, ctx, "saveRuleV2", summary, "", payload),
        summary, action: "saveRuleV2", payload,
      });
      ctx.invalidateQueries();
      return { actionId: queued.actionId, writeId: queued.writeId, appliedCount };
    },
  }),

  deleteRule: defineAction({
    description: "Deletes a rule: its sheet row is blanked and its snapshot row removed. Undo restores the whole row from the copy kept in the action's payload.",
    request: z.object({ id: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", args.id);
      if (!found) throw new Error("That rule is no longer in the sheet.");
      const [row] = await db.select().from(schema.rules).where(eq(schema.rules.ruleId, args.id));
      if (!row) throw new Error("That rule is no longer in the books.");
      await db.delete(schema.rules).where(eq(schema.rules.ruleId, args.id));
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = {
        undo: {
          kind: "ruleRestore",
          ruleRow: {
            ruleId: row.ruleId, priority: row.priority, name: row.name, matchType: row.matchType,
            matchValue: row.matchValue, accountScope: row.accountScope, amountCondition: row.amountCondition,
            actionCategory: row.actionCategory, actionNotes: row.actionNotes, source: row.source,
            active: row.active, conditionsJson: row.conditionsJson, actionsJson: row.actionsJson, sentence: row.sentence,
          },
        },
      };
      const summary = `Deleted the rule “${row.name}”`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `rule:${args.id}`, lane: "now",
        ops: [{
          kind: "set", wb: "ledger",
          range: rng("RULES", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
          values: [found.row.map(() => "")],
        }],
        logRow: actionLogRow(actionId, ctx, "deleteRule", summary, "", payload),
        summary, action: "deleteRule", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  reorderRules: defineAction({
    description: "Sets the running order of the rules from a full ordered list of rule ids (drag, or Move up / Move down) — one undoable step.",
    request: z.object({ ids: z.array(z.string().min(1)).min(1).max(500) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.rules);
      const byId = new Map(rows.map((r) => [r.ruleId, r]));
      const ops: SheetOp[] = [];
      const undoCells: UndoPayload["cells"] = [];
      let n = 0;
      for (const id of args.ids) {
        n += 1;
        const row = byId.get(id);
        if (!row || row.priority === n) continue;
        const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", id);
        if (!found) continue;
        const edit = new RowEdit(found, "RULES", "ledger");
        edit.set("priority", n);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.rules).set({ priority: n }).where(eq(schema.rules.ruleId, id));
      }
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
      const summary = "Changed the order of the rules";
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: "rules:order", lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "reorderRules", summary, "", payload),
        summary, action: "reorderRules", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setRuleActive: defineAction({
    description: "Turns a rule on or off without deleting it.",
    request: z.object({ id: z.string().min(1), active: z.boolean() }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", args.id);
      if (!found) throw new Error("That rule is no longer in the sheet.");
      const [row] = await db.select().from(schema.rules).where(eq(schema.rules.ruleId, args.id));
      const edit = new RowEdit(found, "RULES", "ledger");
      edit.set("active", args.active ? YES : NO);
      await db.update(schema.rules).set({ active: args.active ? 1 : 0 }).where(eq(schema.rules.ruleId, args.id));
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const summary = `${args.active ? "Turned on" : "Turned off"} the rule “${row?.name ?? "rule"}”`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `rule:${args.id}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setRuleActive", summary, "", payload),
        summary, action: "setRuleActive", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  moveRule: defineAction({
    description: "Moves a rule one place up or down in the running order (rules run top to bottom; the upper one wins).",
    request: z.object({ id: z.string().min(1), dir: z.enum(["up", "down"]) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const rows = (await db.select().from(schema.rules)).sort((a, b) => a.priority - b.priority);
      const idx = rows.findIndex((r) => r.ruleId === args.id);
      const swapIdx = args.dir === "up" ? idx - 1 : idx + 1;
      if (idx < 0 || swapIdx < 0 || swapIdx >= rows.length) throw new Error("That rule can't move that way.");
      const a = rows[idx]!;
      const b = rows[swapIdx]!;
      const ops: SheetOp[] = [];
      const undoCells: UndoPayload["cells"] = [];
      for (const [row, priority] of [[a, b.priority], [b, a.priority]] as const) {
        const found = await findRowById(ctx, dep, "ledger", "RULES", "rule_id", row.ruleId);
        if (!found) throw new Error("That rule is no longer in the sheet.");
        const edit = new RowEdit(found, "RULES", "ledger");
        edit.set("priority", priority);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.rules).set({ priority }).where(eq(schema.rules.ruleId, row.ruleId));
      }
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
      const summary = `Moved the rule “${a.name}” ${args.dir}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `rule:${args.id}`, lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "moveRule", summary, "", payload),
        summary, action: "moveRule", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  applyRuleToPast: defineAction({
    description: "Applies the whole rule set to past purchases as one undoable step (optionally including closed months). Hand-set categories are never overwritten.",
    request: z.object({ includeClosedMonths: z.boolean().default(false) }),
    response: queuedResponse.extend({ appliedCount: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const world = await loadRuleWorld(db);
      const applied = await applyRulesToPast(ctx, dep, world, { includeClosedMonths: args.includeClosedMonths });
      ctx.invalidateQueries();
      return { actionId: applied.actionId, writeId: applied.writeId, appliedCount: applied.count };
    },
  }),

  saveMerchantDefault: defineAction({
    description: "Sets the category a shop is filed under by default, from what the household has chosen before. Used by the rules screen for learned shops.",
    request: z.object({ merchant: z.string().min(1).max(120), categoryId: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
      if (!cat) throw new Error("That category is no longer in the books.");
      const rows = await readTab(ctx, dep, "ledger", "MERCHANTS");
      const headers = headerMap(rows);
      const idx = rows.findIndex((r, i) => i > 0 && (r[0] ?? "") === args.merchant);
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      if (idx > 0) {
        const edit = new RowEdit({ rowNumber: idx + 1, row: rows[idx]!, headers, ref: { col: headers.get("merchant") ?? 1, id: (rows[idx]![(headers.get("merchant") ?? 1) - 1] ?? "").trim() } }, "MERCHANTS", "ledger");
        edit.set("default_category", cat.name);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
      } else {
        ops.push({
          kind: "append", wb: "ledger", range: "MERCHANTS",
          values: [fullRow(headers, {
            merchant: args.merchant, monarch_txns_total: 0, sampled_recent: 0, default_category: cat.name,
            default_share: "", recent_category_mix: "", treatment: "learned", notes: "",
          })],
          keyCols: 1,
        });
      }
      await db
        .update(schema.merchantMappings)
        .set({ defaultCategory: cat.name })
        .where(eq(schema.merchantMappings.merchant, args.merchant));
      const actionId = newId("ACT");
      const summary = `${args.merchant} now files under ${cat.name}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `merchant:${args.merchant}`, lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "saveMerchantDefault", summary, "", payload),
        summary, action: "saveMerchantDefault", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  forgetMerchant: defineAction({
    description: "Stops a shop being filed automatically: clears its learned default category.",
    request: z.object({ merchant: z.string().min(1).max(120) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await readTab(ctx, dep, "ledger", "MERCHANTS");
      const headers = headerMap(rows);
      const idx = rows.findIndex((r, i) => i > 0 && (r[0] ?? "") === args.merchant);
      if (idx < 0) throw new Error("That shop is not filed automatically.");
      const edit = new RowEdit({ rowNumber: idx + 1, row: rows[idx]!, headers, ref: { col: headers.get("merchant") ?? 1, id: (rows[idx]![(headers.get("merchant") ?? 1) - 1] ?? "").trim() } }, "MERCHANTS", "ledger");
      edit.set("default_category", "");
      await db.update(schema.merchantMappings).set({ defaultCategory: "" }).where(eq(schema.merchantMappings.merchant, args.merchant));
      const actionId = newId("ACT");
      const summary = `Stopped filing ${args.merchant} automatically`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `merchant:${args.merchant}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "forgetMerchant", summary, "", payload),
        summary, action: "forgetMerchant", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  promoteMerchantToRule: defineAction({
    description: "Turns a learned shop habit into a rule of yours, as one undoable step: adds a builder rule (shop contains the name, file under its usual category) and clears the learned habit, so the shop is filed by one source only.",
    request: z.object({ merchant: z.string().min(1).max(120), categoryId: z.string().min(1) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
      if (!cat) throw new Error("That category is no longer in the books.");
      const [mapping] = await db.select().from(schema.merchantMappings).where(eq(schema.merchantMappings.merchant, args.merchant));
      const oldDefault = mapping?.defaultCategory ?? "";
      // The learned habit is cleared in the sheet (when its row is
      // there) and in the snapshot; its old value rides in the undo
      // payload's cells, so Undo brings the habit back whole.
      const ops: SheetOp[] = [];
      const undoCells: UndoCell[] = [];
      const mRows = await readTab(ctx, dep, "ledger", "MERCHANTS");
      const mHeaders = headerMap(mRows);
      const mIdx = mRows.findIndex((r, i) => i > 0 && (r[0] ?? "") === args.merchant);
      if (mIdx > 0) {
        const edit = new RowEdit({ rowNumber: mIdx + 1, row: mRows[mIdx]!, headers: mHeaders, ref: { col: mHeaders.get("merchant") ?? 1, id: (mRows[mIdx]![(mHeaders.get("merchant") ?? 1) - 1] ?? "").trim() } }, "MERCHANTS", "ledger");
        edit.set("default_category", "");
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
      }
      if (mapping) {
        await db.update(schema.merchantMappings).set({ defaultCategory: "" }).where(eq(schema.merchantMappings.merchant, args.merchant));
      }
      // The rule itself, built exactly as the builder builds it: the
      // shop-contains condition and the category action, stored as
      // text in the appended columns with its plain sentence.
      const world = await loadRuleWorld(db);
      const ruleId = newId("RULE");
      const priority = Math.max(0, ...world.ruleRows.map((r) => r.priority)) + 1;
      const conditionsJson = JSON.stringify({
        combine: "all", startsOn: "", endsOn: "",
        conditions: [{ kind: "merchant", op: "contains", values: [args.merchant] }],
      });
      const actionsJson = JSON.stringify([{ kind: "category", categoryId: args.categoryId }]);
      const def: RuleDef = {
        ruleId, name: "", priority, active: true, combine: "all", startsOn: "", endsOn: "",
        conditions: [{ kind: "merchant", op: "contains", values: [args.merchant] }],
        actions: [{ kind: "category", categoryId: args.categoryId }], sentence: "", legacy: false,
      };
      const sentence = ruleSentence(def, world.names);
      const name = sentence.slice(0, 120);
      await db.insert(schema.rules).values({
        ruleId, priority, name, matchType: "", matchValue: "",
        actionCategory: cat.name, source: "user", active: 1,
        conditionsJson, actionsJson, sentence,
      });
      const headers = await tabHeaders(ctx, dep, "ledger", "RULES");
      ops.push({
        kind: "append", wb: "ledger", range: "RULES",
        values: [fullRow(headers, {
          rule_id: ruleId, priority, name, match_type: "", match_value: "",
          account_scope: "", amount_condition: "", action_category: cat.name, action_notes: "",
          source: "user", active: YES, conditions_json: conditionsJson, actions_json: actionsJson, sentence,
        })],
        keyCols: 1,
      });
      const actionId = newId("ACT");
      const summary = `${args.merchant} is a rule now — it files under ${cat.name}`;
      const payload: { undo: UndoPayload } = {
        undo: { kind: "promoteMerchant", ruleId, cells: undoCells, merchant: args.merchant, merchantDefault: oldDefault },
      };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `merchant:${args.merchant}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "promoteMerchantToRule", summary, "", payload),
        summary, action: "promoteMerchantToRule", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setAccountBudget: defineAction({
    description: "The one Show in budget switch for an account: when off, the account's purchases stop counting in every budget figure, everywhere (the two old switches are written together).",
    request: z.object({ accountId: z.string().min(1), show: z.boolean() }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", args.accountId);
      if (!found) throw new Error("That account is no longer in the sheet.");
      const edit = new RowEdit(found, "ACCOUNTS", "ledger");
      if (args.show) {
        edit.set("include_in_budget", YES);
        edit.set("hide_from_budget", NO);
      } else {
        edit.set("hide_from_budget", YES);
      }
      await db
        .update(schema.accounts)
        .set(args.show ? { includeInBudget: 1, hideFromBudget: 0 } : { hideFromBudget: 1 })
        .where(eq(schema.accounts.accountId, args.accountId));
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      const actionId = newId("ACT");
      const summary = args.show ? `${account?.name ?? "Account"} counts in the budget again` : `${account?.name ?? "Account"} no longer counts in the budget`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${args.accountId}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setAccountBudget", summary, "", payload),
        summary, action: "setAccountBudget", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  setAccountNetWorth: defineAction({
    description: "Leaves an account out of net worth (or brings it back) without touching whether it counts in the budget. Part 5.6.",
    request: z.object({ accountId: z.string().min(1), include: z.boolean() }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", args.accountId);
      if (!found) throw new Error("That account is no longer in the sheet.");
      const edit = new RowEdit(found, "ACCOUNTS", "ledger");
      edit.set("hide_from_net_worth", args.include ? NO : YES);
      await db.update(schema.accounts)
        .set({ hideFromNetWorth: args.include ? 0 : 1 })
        .where(eq(schema.accounts.accountId, args.accountId));
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      const actionId = newId("ACT");
      const summary = args.include
        ? `${account?.name ?? "Account"} counts in net worth again`
        : `${account?.name ?? "Account"} left out of net worth`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${args.accountId}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setAccountNetWorth", summary, "", payload),
        summary, action: "setAccountNetWorth", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  updateAccountBalance: defineAction({
    description: "Records one dated value line for a hand-kept account or thing you own (C133): the amount, an as-of date (today when omitted, never a future date) and an optional note. The same account on the same date replaces that line; a past date only adds to the history — the account's current balance moves only when the new line is the latest one.",
    request: z.object({
      accountId: z.string().min(1), cents: cents,
      asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(""),
      note: z.string().max(200).default(""),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      const asOf = args.asOf || today;
      if (asOf > today) throw new Error("The date can't be in the future.");
      const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", args.accountId);
      if (!found) throw new Error("That account is no longer in the sheet.");
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      if (!account) throw new Error("That account is no longer in the books.");
      // Same thing, same date: the new line replaces that date's line.
      await db.delete(schema.balanceSnapshots).where(and(
        eq(schema.balanceSnapshots.accountId, args.accountId),
        eq(schema.balanceSnapshots.date, asOf),
      ));
      await db.insert(schema.balanceSnapshots).values({
        date: asOf, accountId: args.accountId, balance: args.cents / 100, source: "manual", note: args.note,
      });
      // The current balance is the LATEST dated line: it moves only
      // when this line is at least as new as the one standing.
      const isLatest = asOf >= (account.balanceAsOf || "");
      const edit = new RowEdit(found, "ACCOUNTS", "ledger");
      if (isLatest) {
        edit.set("current_balance", args.cents / 100);
        edit.set("balance_as_of", asOf);
        edit.set("balance_updated_at", today);
        await db
          .update(schema.accounts)
          .set({ currentBalance: args.cents / 100, balanceAsOf: asOf, balanceUpdatedAt: today })
          .where(eq(schema.accounts.accountId, args.accountId));
      }
      const balHeaders = await tabHeaders(ctx, dep, "ledger", "BALANCE_SNAPSHOTS");
      const actionId = newId("ACT");
      const summary = `Updated the value of ${account.name} as of ${asOf}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${args.accountId}`, lane: "now",
        ops: [
          ...edit.ops(),
          { kind: "append", wb: "ledger", range: "BALANCE_SNAPSHOTS", values: [fullRow(balHeaders, { date: asOf, account_id: args.accountId, balance: args.cents / 100, source: "manual", note: args.note })], keyCols: 2 },
        ],
        logRow: actionLogRow(actionId, ctx, "updateBalance", summary, "", payload),
        summary, action: "updateBalance", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  createManualAccount: defineAction({
    description: "Adds an account, a thing you own, or money you owe, by hand (C133) — a real in-app form, never a trip to the sheet. Stores the row in ACCOUNTS (country, share, loan link and what-you-paid in the appended columns) and its first dated value in BALANCE_SNAPSHOTS; what you paid, when given, is the first dated line. Never stores an account number. A hand account counts in net worth and stays out of the budget unless showInBudget is set; things owned are never in the budget.",
    request: z.object({
      name: z.string().min(1).max(80),
      kind: z.string().min(1).max(30),
      acctType: z.string().max(40).default(""),
      country: z.string().max(60).default(""),
      currency: z.string().regex(/^[A-Za-z]{3}$/),
      cents: cents,
      asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      owner: z.string().max(60).default(""),
      sharePct: z.number().min(1).max(100).nullable().default(null),
      loanLinkId: z.string().max(80).default(""),
      paidCents: cents.nullable().default(null),
      paidDate: z.string().max(10).default(""),
      note: z.string().max(300).default(""),
      showInBudget: z.boolean().default(false),
      isDebt: z.boolean().default(false),
    }),
    response: queuedResponse.extend({ accountId: z.string() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      if (args.asOf > today) throw new Error("The date can't be in the future.");
      const existing = await db.select().from(schema.accounts);
      const clash = existing.some((a) => a.active === 1 && a.acctKind === args.kind && a.name.trim().toLowerCase() === args.name.trim().toLowerCase());
      if (clash) throw new Error(`There is already a ${args.name} of this kind. Give it a different name.`);
      const accountId = newId("ACCT");
      const balance = args.isDebt ? -Math.abs(args.cents) / 100 : args.cents / 100;
      const headers = await tabHeaders(ctx, dep, "ledger", "ACCOUNTS");
      const row = fullRow(headers, {
        account_id: accountId, name: args.name, institution: "", last4: "", type: args.acctType,
        owner: args.owner, ingestion_mode: "manual",
        include_in_budget: args.showInBudget ? YES : NO, active: YES, notes: args.note,
        current_balance: balance, balance_updated_at: today, apy: "", hide_from_budget: args.showInBudget ? NO : YES,
        hide_from_net_worth: NO, connection_status: "", credit_limit: "", plaid_account_id: "",
        balance_as_of: args.asOf, currency: args.currency.toUpperCase(), kind: args.kind, sent_by: "by hand",
        counted: YES, value_changed_at: "", ends_on: "", interest_pct: "", remind_months: "", due_day: "",
        country: args.country, share_pct: args.sharePct ?? "", loan_link_id: args.loanLinkId,
        ended_on: "", paid_amount: args.paidCents != null ? args.paidCents / 100 : "", paid_date: args.paidDate,
      });
      await db.insert(schema.accounts).values({
        accountId, name: args.name, institution: "", last4: "", acctType: args.acctType,
        owner: args.owner, ingestionMode: "manual",
        includeInBudget: args.showInBudget ? 1 : 0, active: 1, notes: args.note,
        currentBalance: balance, balanceUpdatedAt: today, hideFromBudget: args.showInBudget ? 0 : 1,
        hideFromNetWorth: 0, balanceAsOf: args.asOf, currency: args.currency.toUpperCase(),
        acctKind: args.kind, sentBy: "by hand", counted: 1,
        country: args.country, sharePct: args.sharePct, loanLinkId: args.loanLinkId,
        paidAmount: args.paidCents != null ? args.paidCents / 100 : null, paidDate: args.paidDate,
      });
      const balHeaders = await tabHeaders(ctx, dep, "ledger", "BALANCE_SNAPSHOTS");
      const snapRows: CellValue[][] = [];
      if (args.paidCents != null && args.paidDate && args.paidDate < args.asOf) {
        const paidBalance = args.isDebt ? -Math.abs(args.paidCents) / 100 : args.paidCents / 100;
        await db.insert(schema.balanceSnapshots).values({ date: args.paidDate, accountId, balance: paidBalance, source: "manual", note: "What you paid" });
        snapRows.push(fullRow(balHeaders, { date: args.paidDate, account_id: accountId, balance: paidBalance, source: "manual", note: "What you paid" }));
      }
      await db.insert(schema.balanceSnapshots).values({ date: args.asOf, accountId, balance, source: "manual", note: "" });
      snapRows.push(fullRow(balHeaders, { date: args.asOf, account_id: accountId, balance, source: "manual", note: "" }));
      const actionId = newId("ACT");
      const summary = `Added ${args.name}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${accountId}`, lane: "now",
        ops: [
          { kind: "append", wb: "ledger", range: "ACCOUNTS", values: [row], keyCols: 1 },
          { kind: "append", wb: "ledger", range: "BALANCE_SNAPSHOTS", values: snapRows, keyCols: 2 },
        ],
        logRow: actionLogRow(actionId, ctx, "createManualAccount", summary, "", { undo: { kind: "none" } }),
        summary, action: "createManualAccount", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return { ...queued, accountId };
    },
  }),

  bulkUpdateBalances: defineAction({
    description: "Saves new dated values for many hand-kept accounts and things at once (C133), all under one as-of date, as one step with one Undo. Empty entries are simply not sent by the client.",
    request: z.object({
      asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      entries: z.array(z.object({ accountId: z.string().min(1), cents: cents })).min(1).max(100),
    }),
    response: queuedResponse.extend({ saved: z.number() }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      if (args.asOf > today) throw new Error("The date can't be in the future.");
      const balHeaders = await tabHeaders(ctx, dep, "ledger", "BALANCE_SNAPSHOTS");
      const ops: SheetOp[] = [];
      let saved = 0;
      for (const e of args.entries) {
        const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, e.accountId));
        if (!account) continue;
        await db.delete(schema.balanceSnapshots).where(and(
          eq(schema.balanceSnapshots.accountId, e.accountId),
          eq(schema.balanceSnapshots.date, args.asOf),
        ));
        await db.insert(schema.balanceSnapshots).values({ date: args.asOf, accountId: e.accountId, balance: e.cents / 100, source: "manual", note: "" });
        if (args.asOf >= (account.balanceAsOf || "")) {
          const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", e.accountId);
          if (found) {
            const edit = new RowEdit(found, "ACCOUNTS", "ledger");
            edit.set("current_balance", e.cents / 100);
            edit.set("balance_as_of", args.asOf);
            edit.set("balance_updated_at", today);
            ops.push(...edit.ops());
          }
          await db.update(schema.accounts)
            .set({ currentBalance: e.cents / 100, balanceAsOf: args.asOf, balanceUpdatedAt: today })
            .where(eq(schema.accounts.accountId, e.accountId));
        }
        ops.push({ kind: "append", wb: "ledger", range: "BALANCE_SNAPSHOTS", values: [fullRow(balHeaders, { date: args.asOf, account_id: e.accountId, balance: e.cents / 100, source: "manual", note: "" })], keyCols: 2 });
        saved++;
      }
      const actionId = newId("ACT");
      const summary = `Updated ${saved} value${saved === 1 ? "" : "s"} as of ${args.asOf}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: "bulk-values", lane: "now", ops,
        logRow: actionLogRow(actionId, ctx, "bulkUpdateBalances", summary, "", { undo: { kind: "none" } }),
        summary, action: "bulkUpdateBalances", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return { ...queued, saved };
    },
  }),

  setAccountEnded: defineAction({
    description: "Marks an account or thing as sold or gone from a date (C133): it leaves net worth from that date and its past stays. An empty date brings it back.",
    request: z.object({ accountId: z.string().min(1), endedOn: z.string().max(10).default("") }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", args.accountId);
      if (!found) throw new Error("That account is no longer in the sheet.");
      const edit = new RowEdit(found, "ACCOUNTS", "ledger");
      edit.set("ended_on", args.endedOn);
      await db.update(schema.accounts).set({ endedOn: args.endedOn }).where(eq(schema.accounts.accountId, args.accountId));
      const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.accountId, args.accountId));
      const actionId = newId("ACT");
      const summary = args.endedOn ? `${account?.name ?? "Account"} marked as gone from ${args.endedOn}` : `${account?.name ?? "Account"} is back`;
      const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: edit.undoCells() } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${args.accountId}`, lane: "batch",
        ops: edit.ops(),
        logRow: actionLogRow(actionId, ctx, "setAccountEnded", summary, "", payload),
        summary, action: "setAccountEnded", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  removeBalanceSnapshot: defineAction({
    description: "Removes one dated value line from an account's history (C133); the current balance then falls back to the latest remaining line. Sheet history rows are append-only, so the removal lands in the app's snapshot and the line is not re-read as current.",
    request: z.object({ accountId: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.balanceSnapshots).where(and(
        eq(schema.balanceSnapshots.accountId, args.accountId),
        eq(schema.balanceSnapshots.date, args.date),
      ));
      const rest = await db.select().from(schema.balanceSnapshots)
        .where(eq(schema.balanceSnapshots.accountId, args.accountId))
        .orderBy(desc(schema.balanceSnapshots.date));
      const latest = rest[0];
      if (latest) {
        await db.update(schema.accounts)
          .set({ currentBalance: latest.balance, balanceAsOf: latest.date })
          .where(eq(schema.accounts.accountId, args.accountId));
      }
      const actionId = newId("ACT");
      const summary = `Removed a dated value from ${args.date}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `account:${args.accountId}`, lane: "batch", ops: [],
        logRow: actionLogRow(actionId, ctx, "removeBalanceSnapshot", summary, "", { undo: { kind: "none" } }),
        summary, action: "removeBalanceSnapshot", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveSetting: defineAction({
    description: "Saves one household setting (for example budget_mode, the large-purchase alert amount, or the exchange rate pin) to the settings in the record.",
    // The value limit is 20000 because the paycheck_sources setting
    // (C95–C105) stores the household's income sources as JSON in one
    // value — two sources with full payslip lines are ~1,600 chars,
    // and a household can add more lines and sources.
    request: z.object({ key: z.string().min(1).max(60), value: z.string().max(20000) }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const found = await findRowById(ctx, dep, "ledger", "SETTINGS", "key", args.key);
      const ops: SheetOp[] = [];
      let undo: UndoPayload = { kind: "none" };
      if (found) {
        const edit = new RowEdit(found, "SETTINGS", "ledger");
        edit.set("value", args.value);
        ops.push(...edit.ops());
        undo = { kind: "cells", cells: edit.undoCells() };
      } else {
        const headers = await tabHeaders(ctx, dep, "ledger", "SETTINGS");
        ops.push({
          kind: "append", wb: "ledger", range: "SETTINGS",
          values: [fullRow(headers, { key: args.key, value: args.value, notes: "" })],
          keyCols: 1,
        });
      }
      await db.delete(schema.settingsKv).where(eq(schema.settingsKv.key, args.key));
      await db.insert(schema.settingsKv).values({ key: args.key, value: args.value, notes: "" });
      const actionId = newId("ACT");
      const payload: { undo: UndoPayload } = { undo };
      const queued = await enqueue(ctx, {
        actionId, label: "Setting saved", entityKey: `setting:${args.key}`, lane: "batch",
        ops,
        logRow: actionLogRow(actionId, ctx, "setSetting", `Saved a setting (${args.key})`, "", payload),
        summary: `Saved a setting (${args.key})`, action: "setSetting", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  saveRate: defineAction({
    description: "Fixes an exchange rate by hand for one currency and one month: units of the currency per 1 USD, saved in the RATES tab with its source ('By hand'). A hand-fixed rate is never overwritten by the daily fetch. Past months keep the rate they had — this only sets the month named.",
    request: z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      currency: z.string().regex(/^[A-Za-z]{3}$/),
      rate: z.number().positive().max(1_000_000),
    }),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const currency = args.currency.toUpperCase();
      if (currency === "USD") throw new Error("USD is the rate every other currency is kept against — it needs no rate of its own.");
      const headers = await tabHeaders(ctx, dep, "ledger", "RATES");
      const row = fullRow(headers, { month: args.month, currency, rate: args.rate, source: "By hand" });
      await db.delete(schema.fxRates).where(and(eq(schema.fxRates.month, args.month), eq(schema.fxRates.currency, currency)));
      await db.insert(schema.fxRates).values({ month: args.month, currency, rate: args.rate, source: "By hand" });
      const actionId = newId("ACT");
      const summary = `Rate for ${currency} in ${args.month} fixed by hand at ${args.rate}`;
      const payload: { undo: UndoPayload } = { undo: { kind: "none" } };
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `rate:${currency}:${args.month}`, lane: "now",
        ops: [{ kind: "append", wb: "ledger", range: "RATES", values: [row], keyCols: 2 }],
        logRow: actionLogRow(actionId, ctx, "saveRate", summary, "", payload),
        summary, action: "saveRate", payload,
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  getFxCurrencies: defineAction({
    description: "Lists every currency the exchange-rate source (Frankfurter) offers, code and name, so the app's currency lists hold every one of them (C121.3). Read from Frankfurter itself; when it cannot be reached, the list Frankfurter published on 2026-12-26 is returned instead. In demo mode the published list is returned without any fetch. No household data is sent or read.",
    request: z.object({}),
    response: z.object({ currencies: z.array(z.object({ code: z.string(), name: z.string() })) }),
    privileged: PRIVILEGED,
    async handler(ctx): Promise<{ currencies: { code: string; name: string }[] }> {
      if (DEMO_MODE) return { currencies: FRANKFURTER_CURRENCIES };
      requireViewer(ctx);
      try {
        const { currencies } = await ctx.executePrivileged(privileged.fetchFxCurrencies, {});
        // The published floor stays in the list even if the source's
        // answer ever comes back shorter — a currency the source
        // priced yesterday must not vanish from the picker today.
        const byCode = new Map(FRANKFURTER_CURRENCIES.map((c) => [c.code, c]));
        for (const c of currencies) byCode.set(c.code, c);
        return { currencies: [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code)) };
      } catch {
        return { currencies: FRANKFURTER_CURRENCIES };
      }
    },
  }),

  refreshFxRates: defineAction({
    description: "Fetches exchange rates from Frankfurter (free, no key) and saves them in the RATES tab: today's rates for every currency the household actually holds — accounts, holdings, money owed, and the second currency — for the current month (at most once a day), AND, once each, the rate of any PAST month an existing entry belongs to when that month has no rate yet (C121.2: goal entries, purchases, balance snapshots, plan lines in a foreign currency, items) — Frankfurter has past dates, so an old entry's month is priced with that month's own rate and saved under that month. Only currency codes and dates are sent. Rates fixed by hand are never overwritten, a month/currency pair is fetched at most once even when the fetch fails, and no rate is ever invented: a currency Frankfurter cannot price stays unpriced and the screens say which rows are left out.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), fetched: z.number(), backfilled: z.number(), skipped: z.boolean() }),
    privileged: PRIVILEGED,
    async handler(ctx): Promise<{ ok: true; fetched: number; backfilled: number; skipped: boolean }> {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const today = todayInTz(await tzOf(db));
      const month = today.slice(0, 7);
      const settings = await settingsMap(db);
      const existing = await db.select().from(schema.fxRates);
      // The client's rateFor rule, server-side: a currency is priced
      // for a month when a row exists for that month or any earlier
      // one. USD is the pivot and always priced.
      const pricedFor = (currency: string, m: string): boolean =>
        currency === "USD" || existing.some((r) => r.currency === currency && r.rate > 0 && r.month <= m);

      // C121.2: every (currency, month) an existing row belongs to
      // whose month has no rate yet. An old goal entry in rupees
      // whose opening month predates the first saved rate is the
      // case this exists for: it was left out of the goal totals
      // with nothing saying why.
      const acctCcy = new Map((await db.select().from(schema.accounts)).map((a) => [a.accountId, (a.currency ?? "").trim().toUpperCase()]));
      const missing = new Map<string, { currency: string; month: string }>();
      const need = (rawCcy: string | null | undefined, m: string | null | undefined) => {
        const c = (rawCcy ?? "").trim().toUpperCase();
        const mm = (m ?? "").slice(0, 7);
        if (!/^[A-Z]{3}$/.test(c) || c === "USD" || !/^\d{4}-\d{2}$/.test(mm) || mm >= month) return;
        if (pricedFor(c, mm)) return;
        missing.set(`${c}:${mm}`, { currency: c, month: mm });
      };
      for (const e of await db.select().from(schema.goalEntries)) need(acctCcy.get(e.accountId), e.date);
      for (const t of await db.select().from(schema.transactions)) if (!t.deletedAt) need(acctCcy.get(t.accountId), t.month || t.date);
      for (const s of await db.select().from(schema.balanceSnapshots)) need(acctCcy.get(s.accountId), s.date);
      const catCcy = new Map((await db.select().from(schema.categoryMeta)).map((c) => [c.categoryId, (c.currency ?? "").trim().toUpperCase()]));
      for (const l of await db.select().from(schema.planLines)) need(catCcy.get(l.categoryId), l.month);
      for (const i of await db.select().from(schema.budgetItems)) need(i.currency || catCcy.get(i.categoryId), i.firstMonth);

      const alreadyFetchedToday = (await appStateGet(ctx, "fx_fetch_day")) === today;
      if (alreadyFetchedToday && missing.size === 0) {
        return { ok: true, fetched: 0, backfilled: 0, skipped: true };
      }

      const headers = await tabHeaders(ctx, dep, "ledger", "RATES");
      const rows: CellValue[][] = [];
      const saveRateRow = async (m: string, currency: string, rate: number, source: string) => {
        await db.delete(schema.fxRates).where(and(eq(schema.fxRates.month, m), eq(schema.fxRates.currency, currency)));
        await db.insert(schema.fxRates).values({ month: m, currency, rate, source });
        existing.push({ id: 0, month: m, currency, rate, source });
        rows.push(fullRow(headers, { month: m, currency, rate, source }));
      };

      let fetched = 0;
      if (!alreadyFetchedToday) {
        const wanted = new Set<string>();
        const add = (raw: string | null | undefined) => {
          const c = (raw ?? "").trim().toUpperCase();
          if (/^[A-Z]{3}$/.test(c) && c !== "USD") wanted.add(c);
        };
        for (const a of await db.select().from(schema.accounts)) add(a.currency);
        for (const h of await db.select().from(schema.netWorthHoldings)) add(h.currency);
        for (const o of await db.select().from(schema.owedItems)) if (o.status === "open") add(o.currency);
        add(settings.get("second_currency"));
        add(settings.get("currency"));
        for (const currency of wanted) {
          const prior = existing.filter((r) => r.month === month && r.currency === currency);
          if (prior.some((r) => r.source === "By hand")) continue; // a hand-fixed rate wins
          const { rate, date } = await ctx.executePrivileged(privileged.fetchFxRate, { base: "USD", symbol: currency, date: "" });
          await saveRateRow(month, currency, rate, `Frankfurter ${date}`);
          fetched++;
        }
        await appStateSet(ctx, "fx_fetch_day", today);
      }

      // Backfill, once per (currency, month): the attempt is recorded
      // whether it lands or not, so a month Frankfurter cannot price
      // is not fetched again on every tap — it stays unpriced, and
      // the screens name the rows left out.
      let attempted: string[] = [];
      try {
        const parsed = JSON.parse((await appStateGet(ctx, "fx_backfill_attempted")) || "[]") as unknown;
        if (Array.isArray(parsed)) attempted = parsed.filter((x): x is string => typeof x === "string");
      } catch { attempted = []; }
      const attemptedSet = new Set(attempted);
      let backfilled = 0;
      let attemptedChanged = false;
      for (const { currency, month: m } of missing.values()) {
        const key = `${currency}:${m}`;
        if (attemptedSet.has(key)) continue;
        if (existing.some((r) => r.month === m && r.currency === currency && r.source === "By hand")) {
          attemptedSet.add(key); attemptedChanged = true; continue; // a hand-fixed rate wins
        }
        attemptedSet.add(key); attemptedChanged = true;
        const [y = 1970, mo = 1] = m.split("-").map(Number);
        const lastDay = `${m}-${String(new Date(y, mo, 0).getDate()).padStart(2, "0")}`;
        try {
          const { rate, date } = await ctx.executePrivileged(privileged.fetchFxRate, { base: "USD", symbol: currency, date: lastDay });
          await saveRateRow(m, currency, rate, `Frankfurter ${date}`);
          backfilled++;
        } catch {
          // No rate for that month: the rows stay left out, counted
          // and named on the screens — never priced by a guess.
        }
      }
      if (attemptedChanged) await appStateSet(ctx, "fx_backfill_attempted", JSON.stringify([...attemptedSet]));

      if (rows.length > 0) {
        const actionId = newId("ACT");
        const summary = `Saved ${rows.length} exchange rate${rows.length === 1 ? "" : "s"} from Frankfurter`;
        const payload: { undo: UndoPayload } = { undo: { kind: "none" } };
        await enqueue(ctx, {
          actionId, label: summary, entityKey: "rates:fetch", lane: "now",
          ops: [{ kind: "append", wb: "ledger", range: "RATES", values: rows, keyCols: 2 }],
          logRow: actionLogRow(actionId, ctx, "refreshFxRates", summary, "", payload),
          summary, action: "refreshFxRates", payload,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, fetched, backfilled, skipped: false };
    },
  }),

  setFlipSigns: defineAction({
    description: "Remembers, for one account, whether its statement amounts need flipping at import. Kept with this app's own data, not in the workbooks.",
    request: z.object({ accountId: z.string().min(1), flip: z.boolean() }),
    response: okResponse,
    async handler(ctx, args): Promise<{ ok: true }> {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      await db.update(schema.accounts).set({ flipSigns: args.flip ? 1 : 0 }).where(eq(schema.accounts.accountId, args.accountId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  startNextYearPreview: defineAction({
    description: "Shows what starting the next year would copy: category names and monthly amounts only (one-off changes and notes are left behind), plus each rollover category's December balance to carry in as its opening amount on January 1.",
    request: z.object({ year: z.number().int().min(2020).max(2100) }),
    response: z.object({
      lines: z.array(z.object({ categoryId: z.string(), name: z.string(), monthlyCents: z.number() })),
      rollover: z.array(z.object({ categoryId: z.string(), name: z.string(), decemberLeftCents: z.number() })),
    }),
    async handler(ctx, args) {
      assertNotDemo();
      requireViewer(ctx);
      const db = ctx.db<typeof schema>();
      const cats = await db.select().from(schema.categoryMeta);
      const lines: { categoryId: string; name: string; monthlyCents: number }[] = [];
      const december = `${args.year}-12`;
      for (const cat of cats) {
        if (!cat.active || !cat.categoryId) continue;
        const yearLines = await db
          .select()
          .from(schema.planLines)
          .where(eq(schema.planLines.categoryId, cat.categoryId));
        const inYear = yearLines.filter((l) => l.month.startsWith(`${args.year}-`));
        if (inYear.length === 0) continue;
        const dec = inYear.find((l) => l.month === december) ?? inYear[inYear.length - 1]!;
        lines.push({ categoryId: cat.categoryId, name: cat.name, monthlyCents: Math.round(dec.monthly * 100) });
      }
      const rollover: { categoryId: string; name: string; decemberLeftCents: number }[] = [];
      for (const cat of cats) {
        if (!cat.active || cat.rollover !== 1 || !cat.categoryId) continue;
        const left = await rolloverLeft(db, cat, december);
        rollover.push({ categoryId: cat.categoryId, name: cat.name, decemberLeftCents: Math.round(left * 100) });
      }
      return { lines, rollover };
    },
  }),

  startNextYear: defineAction({
    description: "Starts the next year: copies this year's plan and income tabs under next year's names, clears every one-off change and note from the copy (names and monthly amounts only), links the new lines by category_id, and gives each rollover category its December balance as its opening amount on January 1.",
    request: z.object({ year: z.number().int().min(2020).max(2100) }),
    response: queuedResponse.extend({ createdTabs: z.array(z.string()) }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const next = args.year + 1;
      const meta = await ctx.executePrivileged(privileged.readSpreadsheetMeta, { spreadsheetId: dep.planId });
      const byTitle = new Map(meta.sheets.map((s) => [s.title, s.sheetId]));
      if (byTitle.has(physTab(`${next}_MONTHLY_BUDGET`))) throw new Error(`${next} is already set up.`);
      const srcBudget = byTitle.get(physTab(`${args.year}_MONTHLY_BUDGET`));
      if (srcBudget == null) throw new Error(`There is no plan for ${args.year} to copy.`);
      const createdTabs: string[] = [];
      await ctx.executePrivileged(privileged.duplicateSheet, {
        spreadsheetId: dep.planId, sourceSheetId: srcBudget, newTitle: physTab(`${next}_MONTHLY_BUDGET`),
      });
      createdTabs.push(physTab(`${next}_MONTHLY_BUDGET`));
      const srcIncome = byTitle.get(physTab(`${args.year}_INCOME`));
      if (srcIncome != null) {
        await ctx.executePrivileged(privileged.duplicateSheet, {
          spreadsheetId: dep.planId, sourceSheetId: srcIncome, newTitle: physTab(`${next}_INCOME`),
        });
        createdTabs.push(physTab(`${next}_INCOME`));
      }
      // Clear one-off changes and notes in the copy (N2). Only those two cells
      // are written, so amounts stay numbers and formulas stay formulas.
      const values = await readTab(ctx, dep, "plan", `${next}_MONTHLY_BUDGET`);
      const blocks = monthBlocks(values);
      const links = await db.select().from(schema.planLines);
      const rowsForYear = new Map<number, string>();
      const planLinkRows = await readTab(ctx, dep, "plan", "PLAN_LINES");
      const planLinkHeaders = headerMap(planLinkRows);
      for (let i = 1; i < planLinkRows.length; i++) {
        const row = planLinkRows[i] ?? [];
        if (Number(cell(row, planLinkHeaders, "year")) === args.year) {
          rowsForYear.set(Math.round(money(cell(row, planLinkHeaders, "plan_row"))), cell(row, planLinkHeaders, "category_id"));
        }
      }
      const ops: SheetOp[] = [];
      const linkHeaders = await tabHeaders(ctx, dep, "plan", "PLAN_LINES");
      const newLinkRows: CellValue[][] = [];
      for (const [planRow, categoryId] of rowsForYear) {
        for (const b of blocks) {
          const segment: CellValue[] = ["", ""];
          ops.push({
            kind: "set", wb: "plan",
            range: rng(`${next}_MONTHLY_BUDGET`, `${colLetter(b.ovrCol + 1)}${planRow}:${colLetter(b.ovrCol + 2)}${planRow}`),
            values: [segment],
          });
        }
        newLinkRows.push(fullRow(linkHeaders, { plan_row: planRow, category_id: categoryId, year: next }));
        const decLine = links.find((l) => l.categoryId === categoryId && l.month === `${args.year}-12`)
          ?? links.filter((l) => l.categoryId === categoryId && l.month.startsWith(`${args.year}-`)).at(-1);
        if (decLine) {
          for (let m = 1; m <= 12; m++) {
            await db.insert(schema.planLines).values({
              month: `${next}-${String(m).padStart(2, "0")}`, categoryId, line: decLine.line,
              section: decLine.section, monthly: decLine.monthly, override: null, planRow,
            });
          }
        }
      }
      if (newLinkRows.length > 0) {
        ops.push({ kind: "append", wb: "plan", range: "PLAN_LINES", values: newLinkRows, keyCols: 3 }); // the year is part of the key
      }
      // Rollover needs no write here: what is left is worked out month by month
      // across the year end. Moving the start month to January would wipe the
      // carried amount from every month of this year (N3).
      const actionId = newId("ACT");
      const summary = `Started ${next}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `year:${next}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "startNextYear", summary, "", { undo: { kind: "none" } }),
        summary, action: "startNextYear", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return { ...queued, createdTabs };
    },
  }),

  removeStartedYear: defineAction({
    description: "Removes a year that was started from the app, while none of its amounts have been edited since: deletes the year's plan and income tabs, unlinks its plan lines, and forgets the year's lines. Refuses when the year's budget history shows any edit after the year was started.",
    request: z.object({ year: z.number().int().min(2020).max(2100) }),
    response: z.object({ ok: z.literal(true), removedTabs: z.array(z.string()) }),
    privileged: [...PRIVILEGED, privileged.deleteSheet],
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const logs = await db.select().from(schema.actionLog);
      const started = logs.filter((l) => l.action === "startNextYear" && l.summary === `Started ${args.year}`);
      if (started.length === 0) {
        throw new Error(`${args.year} was not started from here, so it can't be taken back from here.`);
      }
      const history = await db.select().from(schema.budgetHistory);
      if (history.some((h) => h.effectiveMonth.startsWith(`${args.year}-`))) {
        throw new Error(`${args.year} has edited amounts already, so it can't be taken back. Keep it, or clear those months by hand in the sheet.`);
      }
      const meta = await ctx.executePrivileged(privileged.readSpreadsheetMeta, { spreadsheetId: dep.planId });
      const byTitle = new Map(meta.sheets.map((s) => [s.title, s.sheetId]));
      const removedTabs: string[] = [];
      for (const title of [physTab(`${args.year}_MONTHLY_BUDGET`), physTab(`${args.year}_INCOME`)]) {
        const sheetId = byTitle.get(title);
        if (sheetId != null) {
          await ctx.executePrivileged(privileged.deleteSheet, { spreadsheetId: dep.planId, sheetId });
          await mirrorDrop(dbOf(ctx), [logicalTab(title) ?? title]);
          removedTabs.push(title);
        }
      }
      if (removedTabs.length === 0) throw new Error(`There is no ${args.year} plan to take back.`);
      // Unlink the year's plan lines: rows are never deleted, so blank the
      // link rows; the refresh then no longer sees the year.
      const planLinkRows = await readTab(ctx, dep, "plan", "PLAN_LINES");
      const planLinkHeaders = headerMap(planLinkRows);
      const ops: SheetOp[] = [];
      for (let i = 1; i < planLinkRows.length; i++) {
        const row = planLinkRows[i] ?? [];
        if (Number(cell(row, planLinkHeaders, "year")) === args.year) {
          ops.push({
            kind: "set", wb: "plan",
            range: rng("PLAN_LINES", `A${i + 1}:${colLetter(Math.max(1, planLinkHeaders.size))}${i + 1}`),
            values: [planLinkRows[i]!.map(() => "")],
          });
        }
      }
      await db.delete(schema.planLines).where(sql`substr(${schema.planLines.month}, 1, 4) = ${String(args.year)}`);
      const actionId = newId("ACT");
      const summary = `Took back the start of ${args.year}`;
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: `year:${args.year}`, lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "removeStartedYear", summary, "", { undo: { kind: "none" } }),
        summary, action: "removeStartedYear", payload: { undo: { kind: "none" } },
      });
      void queued;
      ctx.invalidateQueries();
      return { ok: true as const, removedTabs };
    },
  }),

  closeMonthCheck: defineAction({
    description: "Checks a month's transfers the way the month close needs: every pair must add up to zero across months, whatever month each side falls in. Lists pairs that do not, and one-sided transfers with the reason each is one-sided.",
    request: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), household: z.enum(["us", "india"]).optional() }),
    response: z.object({
      problems: z.array(z.object({
        pairId: z.string(),
        reason: z.string(),
        legs: z.array(z.object({
          txnId: z.string(), date: z.string(), merchant: z.string(), accountName: z.string(), amountCents: z.number(),
        })),
      })),
    }),
    async handler(ctx, args) {
      // Demo mode: the same check, over the demo's transactions.
      if (DEMO_MODE) return demoCloseMonthProblems(args.month, args.household ?? "us");
      requireViewer(ctx);
      const db = ctx.db<typeof schema>();
      const txns = await db.select().from(schema.transactions);
      const live = txns.filter((t) => !t.deletedAt && (t.isTransfer === 1 || t.transferPairId !== ""));
      const touched = live.filter((t) => t.month === args.month);
      const pairIds = new Set(touched.map((t) => t.transferPairId).filter((p) => p !== ""));
      const problems: { pairId: string; reason: string; legs: { txnId: string; date: string; merchant: string; accountName: string; amountCents: number }[] }[] = [];
      const legOf = (t: TxnRow) => ({
        txnId: t.txnId, date: t.date, merchant: t.merchant, accountName: t.accountName,
        amountCents: Math.round(t.amount * 100),
      });
      for (const pairId of pairIds) {
        const legs = live.filter((t) => t.transferPairId === pairId);
        const total = legs.reduce((s, t) => s + Math.round(t.amount * 100), 0);
        if (legs.length === 1) {
          problems.push({ pairId, reason: "Only one side is in the books — the other side may be in an account that does not feed this record, or has not arrived yet.", legs: legs.map(legOf) });
        } else if (total !== 0) {
          problems.push({ pairId, reason: "The two sides do not add up to zero.", legs: legs.map(legOf) });
        }
      }
      for (const t of touched) {
        if (t.transferPairId === "") {
          problems.push({ pairId: "", reason: "Marked as moving your own money, but not linked to another side.", legs: [legOf(t)] });
        }
      }
      return { problems };
    },
  }),

  exportBackup: defineAction({
    description: "Exports everything in the two workbooks, as currently loaded, into one backup file's text: transactions, categories, accounts, goals and their entries and account links, moves, review items, bills, rules, merchants, tags, templates, balance snapshots, net-worth holdings and snapshots, budget history, statement imports, income lines and the plan lines.",
    request: z.object({}),
    response: z.object({ json: z.string(), exportedAt: z.string() }),
    async handler(ctx) {
      assertNotDemo();
      requireViewer(ctx);
      const db = ctx.db<typeof schema>();
      const data = {
        version: 2,
        exportedAt: new Date().toISOString(),
        transactions: await db.select().from(schema.transactions),
        categories: await db.select().from(schema.categoryMeta),
        accounts: await db.select().from(schema.accounts),
        goals: await db.select().from(schema.goals),
        goalAccounts: await db.select().from(schema.goalAccounts),
        goalEntries: await db.select().from(schema.goalEntries),
        moves: await db.select().from(schema.budgetMoves),
        reviewItems: await db.select().from(schema.reviewItems),
        recurring: await db.select().from(schema.recurringItems),
        rules: await db.select().from(schema.rules),
        planLines: await db.select().from(schema.planLines),
        incomeLines: await db.select().from(schema.incomeLines),
        merchants: await db.select().from(schema.merchantMappings),
        tags: await db.select().from(schema.tagDefs),
        splitTemplates: await db.select().from(schema.splitTemplates),
        balanceSnapshots: await db.select().from(schema.balanceSnapshots),
        netWorthHoldings: await db.select().from(schema.netWorthHoldings),
        netWorthSnapshots: await db.select().from(schema.netWorthSnapshots),
        budgetHistory: await db.select().from(schema.budgetHistory),
        statementImports: await db.select().from(schema.statementImports),
        settings: (await db.select().from(schema.settingsKv)).filter((s) => s.key !== "__income_totals"),
        // The month income totals live in the INCOME tab's total row, not in
        // any table of their own — without them a restore cannot reproduce
        // planned income (Q4, gate test 2026-12-23).
        incomeTotals: await (async () => {
          const [row] = await db.select().from(schema.settingsKv).where(eq(schema.settingsKv.key, "__income_totals"));
          try {
            return JSON.parse(row?.value ?? "{}") as Record<string, number>;
          } catch {
            return {} as Record<string, number>;
          }
        })(),
      };
      return { json: JSON.stringify(data), exportedAt: data.exportedAt };
    },
  }),

  importBackup: defineAction({
    description: "Restores a backup file: every table the backup holds is restored — rows whose ids are not already in the workbooks are added back; rows already there are left exactly as they are. Plan and income amounts go back into their year tabs cell by cell. Nothing is overwritten or removed.",
    request: z.object({ json: z.string().max(20_000_000) }),
    response: queuedResponse.extend({ counts: z.record(z.string(), z.number()) }),
    privileged: PRIVILEGED,
    async handler(ctx, args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(args.json) as Record<string, unknown>;
      } catch {
        throw new Error("That file could not be read as a backup. Nothing was changed.");
      }
      const ops: SheetOp[] = [];
      const counts: Record<string, number> = {};
      const txnHeaders = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
      const txnRows = ((data.transactions as Record<string, unknown>[] | undefined) ?? []).map((t) =>
        fullRow(txnHeaders, {
          txn_id: String(t.txnId ?? ""), date: String(t.date ?? ""), account_id: String(t.accountId ?? ""),
          account_name: String(t.accountName ?? ""), merchant_clean: String(t.merchant ?? ""),
          description_raw: String(t.description ?? ""), amount: Number(t.amount ?? 0),
          category: String(t.category ?? ""), group: String(t.grp ?? ""), category_source: String(t.categorySource ?? ""),
          split_parent_id: String(t.splitParentId ?? ""), is_split_child: t.isSplitChild ? YES : NO,
          transfer_pair_id: String(t.transferPairId ?? ""), exclude_from_reports: t.excludeFromReports ? YES : NO,
          needs_review: t.needsReview ? String(t.reviewReason ?? "uncategorized") : "", note: String(t.note ?? ""),
          source: String(t.source ?? ""), source_ref: String(t.sourceRef ?? ""),
          created_at: "", updated_at: "", tags: String(t.tags ?? ""), reviewed: t.reviewed ? YES : NO,
          category_id: String(t.categoryId ?? ""), pending: t.pending ? YES : NO,
          pending_source_ref: String(t.pendingSourceRef ?? ""), paid_from_goal_id: String(t.paidFromGoalId ?? ""),
          confirmed_by: String(t.confirmedBy ?? ""), import_id: String(t.importId ?? ""), deleted_at: String(t.deletedAt ?? ""),
        }),
      );
      if (txnRows.length > 0) {
        ops.push({ kind: "append", wb: "ledger", range: "TRANSACTIONS", values: txnRows, keyCols: 1 });
        counts.transactions = txnRows.length;
      }
      const entryHeaders = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");
      const entryRows = ((data.goalEntries as Record<string, unknown>[] | undefined) ?? []).map((e) =>
        fullRow(entryHeaders, {
          entry_id: String(e.entryId ?? ""), goal_id: String(e.goalId ?? ""), date: String(e.date ?? ""),
          amount: Number(e.amount ?? 0), kind: String(e.kind ?? ""), txn_id: String(e.txnId ?? ""),
          account_id: String(e.accountId ?? ""), note: String(e.note ?? ""), created_by: String(e.createdBy ?? ""),
        }),
      );
      if (entryRows.length > 0) {
        ops.push({ kind: "append", wb: "ledger", range: "GOAL_ENTRIES", values: entryRows, keyCols: 1 });
        counts.goalEntries = entryRows.length;
      }
      const moveHeaders = await tabHeaders(ctx, dep, "ledger", "BUDGET_MOVES");
      const moveRows = ((data.moves as Record<string, unknown>[] | undefined) ?? []).map((m) =>
        fullRow(moveHeaders, {
          move_id: String(m.moveId ?? ""), created_at: String(m.createdAt ?? ""), applied_at: String(m.createdAt ?? ""),
          effective_month: String(m.effectiveMonth ?? ""), from_category: String(m.fromCategory ?? ""),
          to_category: String(m.toCategory ?? ""), amount: Number(m.amount ?? 0), move_type: String(m.moveType ?? ""),
          from_remaining_before: "", to_remaining_before: "", reason: String(m.reason ?? ""),
          requested_by: String(m.requestedBy ?? ""), status: String(m.status ?? "applied"),
          reverses_move_id: String(m.reversesMoveId ?? ""), sheet_ref: "",
        }),
      );
      if (moveRows.length > 0) {
        ops.push({ kind: "append", wb: "ledger", range: "BUDGET_MOVES", values: moveRows, keyCols: 1 });
        counts.moves = moveRows.length;
      }
      // Q4: restore every other table the backup holds, with the same
      // add-what-is-missing rule. (The activity log is the one table left
      // out on purpose: its rows carry undo instructions for changes made
      // in the old copy, and replaying them here would point at the wrong
      // cells.)
      const yn = (v: unknown) => (v === 1 || v === true || v === "Yes" ? YES : NO);
      const restoreTab = async (
        name: string, wb: Wb, tab: string, keyCols: number,
        rows: Record<string, unknown>[] | undefined,
        build: (r: Record<string, unknown>) => Record<string, CellValue>,
      ) => {
        const list = (rows ?? []).filter((r) => r != null);
        if (list.length === 0) return;
        const headers = await tabHeaders(ctx, dep, wb, tab);
        ops.push({ kind: "append", wb, range: tab, values: list.map((r) => fullRow(headers, build(r))), keyCols });
        counts[name] = list.length;
      };
      await restoreTab("categories", "ledger", "CATEGORIES", 1, data.categories as Record<string, unknown>[], (c) => ({
        category_id: String(c.categoryId ?? ""), name: String(c.name ?? ""), group: String(c.grp ?? ""),
        type: String(c.type ?? "expense"), rollover: yn(c.rollover), exclude_from_budget: yn(c.excludeFromBudget),
        active: yn(c.active), notes: String(c.notes ?? ""), budget_type: String(c.budgetType ?? "monthly"),
        base_monthly_amount: c.baseMonthlyAmount == null ? "" : Number(c.baseMonthlyAmount),
        annual_amount: c.annualAmount == null ? "" : Number(c.annualAmount), kind: String(c.kind ?? ""),
        sort_order: Number(c.sortOrder ?? 0), rollover_start_month: String(c.rolloverStartMonth ?? ""),
        rollover_opening: Number(c.rolloverOpening ?? 0),
      }));
      await restoreTab("accounts", "ledger", "ACCOUNTS", 1, data.accounts as Record<string, unknown>[], (a) => ({
        account_id: String(a.accountId ?? ""), name: String(a.name ?? ""), institution: String(a.institution ?? ""),
        last4: String(a.last4 ?? ""), type: String(a.acctType ?? ""), owner: String(a.owner ?? ""),
        ingestion_mode: String(a.ingestionMode ?? ""), include_in_budget: yn(a.includeInBudget), active: yn(a.active),
        notes: String(a.notes ?? ""), current_balance: a.currentBalance == null ? "" : Number(a.currentBalance),
        balance_updated_at: String(a.balanceUpdatedAt ?? ""), apy: a.apy == null ? "" : Number(a.apy),
        hide_from_budget: yn(a.hideFromBudget), hide_from_net_worth: yn(a.hideFromNetWorth),
        connection_status: String(a.connectionStatus ?? ""), credit_limit: a.creditLimit == null ? "" : Number(a.creditLimit),
        plaid_account_id: String(a.plaidAccountId ?? ""), balance_as_of: String(a.balanceAsOf ?? ""),
      }));
      await restoreTab("goals", "ledger", "GOALS", 1, data.goals as Record<string, unknown>[], (g) => ({
        goal_id: String(g.goalId ?? ""), name: String(g.name ?? ""), current_amount: "",
        target_amount: Number(g.targetAmount ?? 0), monthly_planned: g.monthlyPlanned == null ? "" : Number(g.monthlyPlanned),
        target_date: String(g.targetDate ?? ""), status: String(g.status ?? "active"), notes: String(g.notes ?? ""),
        type: String(g.goalType ?? "save_up"), active: yn(g.active), priority: Number(g.priority ?? 0),
        spending_reduces_progress: yn(g.spendingReducesProgress), debt_account_id: String(g.debtAccountId ?? ""),
        starting_debt: g.startingDebt == null ? "" : Number(g.startingDebt), plan_category_id: String(g.planCategoryId ?? ""),
        refill: yn(g.refill), keep_in: String(g.keepIn ?? ""), currency: String(g.currency ?? ""),
      }));
      await restoreTab("goalAccounts", "ledger", "GOAL_ACCOUNTS", 2, data.goalAccounts as Record<string, unknown>[], (g) => ({
        goal_id: String(g.goalId ?? ""), account_id: String(g.accountId ?? ""), mode: String(g.mode ?? "part"),
        fixed_amount: g.fixedAmount == null ? "" : Number(g.fixedAmount),
      }));
      await restoreTab("reviewItems", "ledger", "REVIEW_QUEUE", 1, data.reviewItems as Record<string, unknown>[], (r) => ({
        item_id: String(r.itemId ?? ""), created_at: String(r.createdAt ?? ""), txn_id: String(r.txnId ?? ""),
        date: String(r.date ?? ""), account_name: String(r.accountName ?? ""), merchant: String(r.merchant ?? ""),
        amount: Number(r.amount ?? 0), issue: String(r.issue ?? ""), options: String(r.options ?? ""),
        status: String(r.status ?? "open"), resolved_at: "", resolution: "",
        suggested_action: String(r.suggestedAction ?? ""), suggested_category: String(r.suggestedCategory ?? ""),
        suggestion_reason: String(r.suggestionReason ?? ""), suggestion_confidence: String(r.suggestionConfidence ?? ""),
        assigned_to: String(r.assignedTo ?? ""), question: String(r.question ?? ""),
      }));
      await restoreTab("recurring", "ledger", "RECURRING", 1, data.recurring as Record<string, unknown>[], (r) => ({
        recurring_id: String(r.recurringId ?? ""), merchant: String(r.merchant ?? ""), account_id: String(r.accountId ?? ""),
        category: String(r.category ?? ""), cadence: String(r.cadence ?? ""), typical_amount: Number(r.typicalAmount ?? 0),
        amount_variance_pct: Number(r.amountVariancePct ?? 0), last_date: String(r.lastDate ?? ""),
        next_expected_date: String(r.nextExpectedDate ?? ""), status: String(r.status ?? "to_review"),
        is_income: yn(r.isIncome), due_day: r.dueDay == null ? "" : Number(r.dueDay),
        paid_txn_id: String(r.paidTxnId ?? ""), payday_override: String(r.paydayOverride ?? ""),
      }));
      await restoreTab("rules", "ledger", "RULES", 1, data.rules as Record<string, unknown>[], (r) => ({
        rule_id: String(r.ruleId ?? ""), priority: Number(r.priority ?? 0), name: String(r.name ?? ""),
        match_type: String(r.matchType ?? ""), match_value: String(r.matchValue ?? ""),
        account_scope: String(r.accountScope ?? ""), amount_condition: String(r.amountCondition ?? ""),
        action_category: String(r.actionCategory ?? ""), action_notes: String(r.actionNotes ?? ""),
        source: String(r.source ?? ""), active: yn(r.active),
        conditions_json: String(r.conditionsJson ?? ""), actions_json: String(r.actionsJson ?? ""),
        sentence: String(r.sentence ?? ""),
      }));
      await restoreTab("merchants", "ledger", "MERCHANTS", 1, data.merchants as Record<string, unknown>[], (m) => ({
        merchant: String(m.merchant ?? ""), total_txns: Number(m.totalTxns ?? 0), monarch_txns_total: Number(m.totalTxns ?? 0),
        sampled_recent: Number(m.sampledRecent ?? 0), default_category: String(m.defaultCategory ?? ""),
        default_share: Number(m.defaultShare ?? 0), recent_category_mix: String(m.mix ?? ""), mix: String(m.mix ?? ""),
        treatment: String(m.treatment ?? ""), notes: String(m.notes ?? ""),
      }));
      await restoreTab("tags", "ledger", "TAGS", 1, data.tags as Record<string, unknown>[], (t) => ({
        tag_id: String(t.tagId ?? ""), name: String(t.name ?? ""), color: String(t.color ?? ""),
      }));
      await restoreTab("splitTemplates", "ledger", "SPLIT_TEMPLATES", 1, data.splitTemplates as Record<string, unknown>[], (t) => ({
        template_id: String(t.templateId ?? ""), merchant: String(t.merchant ?? ""), name: String(t.name ?? ""),
        parts_json: String(t.partsJson ?? "[]"), active: yn(t.active),
      }));
      await restoreTab("balanceSnapshots", "ledger", "BALANCE_SNAPSHOTS", 2, data.balanceSnapshots as Record<string, unknown>[], (b) => ({
        date: String(b.date ?? ""), account_id: String(b.accountId ?? ""), balance: Number(b.balance ?? 0),
        source: String(b.source ?? ""),
      }));
      await restoreTab("budgetHistory", "ledger", "BUDGET_HISTORY", 1, data.budgetHistory as Record<string, unknown>[], (h) => ({
        history_id: String(h.historyId ?? ""), recorded_at: String(h.recordedAt ?? ""), category: String(h.category ?? ""),
        effective_month: String(h.effectiveMonth ?? ""), change_type: String(h.changeType ?? ""),
        old_amount: h.oldAmount == null ? "" : Number(h.oldAmount), new_amount: h.newAmount == null ? "" : Number(h.newAmount),
        reason: String(h.reason ?? ""), source: String(h.source ?? ""),
      }));
      await restoreTab("statementImports", "ledger", "STATEMENT_IMPORTS", 1, data.statementImports as Record<string, unknown>[], (i) => ({
        import_id: String(i.importId ?? ""), received_at: String(i.createdAt ?? ""), file_name: String(i.fileName ?? ""),
        account_id: String(i.accountId ?? ""), rows_committed: Number(i.rowCount ?? 0), status: String(i.status ?? ""),
        notes: String(i.note ?? ""),
      }));
      await restoreTab("netWorthHoldings", "plan", "NET_WORTH", 1, data.netWorthHoldings as Record<string, unknown>[], (h) => ({
        holding_id: String(h.holdingId ?? ""), section: String(h.section ?? ""), name: String(h.name ?? ""),
        kind: String(h.kind ?? "asset"), source: String(h.source ?? "manual"), account_id: String(h.accountId ?? ""),
        currency: String(h.currency ?? "USD"), balance_native: h.balanceNative == null ? "" : Number(h.balanceNative),
        override_balance: h.overrideBalance == null ? "" : Number(h.overrideBalance), as_of: String(h.asOf ?? ""),
        notes: String(h.notes ?? ""),
      }));
      await restoreTab("netWorthSnapshots", "plan", "NET_WORTH_SNAPSHOTS", 1, data.netWorthSnapshots as Record<string, unknown>[], (s) => ({
        date: String(s.date ?? ""), total_usd: Number(s.totalUsd ?? 0), assets_usd: Number(s.assetsUsd ?? 0),
        liabilities_usd: Number(s.liabilitiesUsd ?? 0), fx_usd_inr: Number(s.fxUsdInr ?? 0),
      }));
      await restoreTab("settings", "ledger", "SETTINGS", 1,
        ((data.settings as Record<string, unknown>[] | undefined) ?? []).filter((s) => String(s.key ?? "") !== "__income_totals"),
        (s) => ({ key: String(s.key ?? ""), value: String(s.value ?? ""), notes: String(s.notes ?? "") }));
      // Plan and income amounts live in the year tabs, not in a table of
      // their own: write each missing line's cells back (label first when
      // the row is blank), and re-link budget lines in PLAN_LINES.
      {
        const db = ctx.db<typeof schema>();
        const currentLines = await db.select().from(schema.planLines);
        const have = new Set(currentLines.map((l) => `${l.categoryId}|${l.month}`));
        const missing = ((data.planLines as Record<string, unknown>[] | undefined) ?? [])
          .filter((l) => !have.has(`${String(l.categoryId ?? "")}|${String(l.month ?? "")}`));
        if (missing.length > 0) {
          const linkHeaders = await tabHeaders(ctx, dep, "plan", "PLAN_LINES");
          const linkRows: CellValue[][] = [];
          const byYear = new Map<number, Record<string, unknown>[]>();
          for (const l of missing) {
            const y = Number(String(l.month ?? "").slice(0, 4));
            if (y) byYear.set(y, [...(byYear.get(y) ?? []), l]);
            linkRows.push(fullRow(linkHeaders, {
              plan_row: Number(l.planRow ?? 0), category_id: String(l.categoryId ?? ""), year: Number(String(l.month ?? "").slice(0, 4)),
            }));
          }
          if (linkRows.length > 0) {
            ops.push({ kind: "append", wb: "plan", range: "PLAN_LINES", values: linkRows, keyCols: 3 });
          }
          for (const [year, lines] of byYear) {
            const tab = `${year}_MONTHLY_BUDGET`;
            const values = await readTab(ctx, dep, "plan", tab);
            const blocks = monthBlocks(values);
            for (const l of lines) {
              const row = Number(l.planRow ?? 0);
              const block = blocks.find((b) => b.month === Number(String(l.month ?? "").slice(5, 7)));
              if (!row || !block) continue;
              if (((values[row - 1]?.[0] ?? "") as string).trim() === "" && String(l.line ?? "") !== "") {
                ops.push({ kind: "set", wb: "plan", range: rng(tab, `A${row}`), values: [[String(l.line)]] });
              }
              ops.push({ kind: "set", wb: "plan", range: rng(tab, `${colLetter(block.monthlyCol + 1)}${row}`), values: [[Number(l.monthly ?? 0)]] });
              ops.push({ kind: "set", wb: "plan", range: rng(tab, `${colLetter(block.ovrCol + 1)}${row}`), values: [[l.override == null ? "" : Number(l.override)]] });
            }
          }
          counts.planLines = missing.length;
        }
        const currentIncome = await db.select().from(schema.incomeLines);
        const haveInc = new Set(currentIncome.map((l) => `${l.line}|${l.month}`));
        const missingInc = ((data.incomeLines as Record<string, unknown>[] | undefined) ?? [])
          .filter((l) => !haveInc.has(`${String(l.line ?? "")}|${String(l.month ?? "")}`));
        if (missingInc.length > 0) {
          const byYear = new Map<number, Record<string, unknown>[]>();
          for (const l of missingInc) {
            const y = Number(String(l.month ?? "").slice(0, 4));
            if (y) byYear.set(y, [...(byYear.get(y) ?? []), l]);
          }
          for (const [year, lines] of byYear) {
            const tab = `${year}_INCOME`;
            const values = await readTab(ctx, dep, "plan", tab);
            const blocks = monthBlocks(values);
            for (const l of lines) {
              const row = Number(l.planRow ?? 0);
              const block = blocks.find((b) => b.month === Number(String(l.month ?? "").slice(5, 7)));
              if (!row || !block) continue;
              if (((values[row - 1]?.[0] ?? "") as string).trim() === "" && String(l.line ?? "") !== "") {
                ops.push({ kind: "set", wb: "plan", range: rng(tab, `A${row}`), values: [[String(l.line)]] });
              }
              ops.push({ kind: "set", wb: "plan", range: rng(tab, `${colLetter(block.monthlyCol + 1)}${row}`), values: [[Number(l.planned ?? 0)]] });
            }
          }
          counts.incomeLines = missingInc.length;
        }
        // The income totals are not lines: they sit in the INCOME tab's
        // total row, and the next refresh derives planned income from it.
        // Write them back into that row (Q4, gate test 2026-12-23).
        const totalsIn = (data.incomeTotals as Record<string, number> | undefined) ?? {};
        const totalsByYear = new Map<number, [string, number][]>();
        for (const [month, total] of Object.entries(totalsIn)) {
          const y = Number(String(month).slice(0, 4));
          if (y && typeof total === "number") totalsByYear.set(y, [...(totalsByYear.get(y) ?? []), [month, total]]);
        }
        for (const [year, monthTotals] of totalsByYear) {
          const tab = `${year}_INCOME`;
          const values = await readTab(ctx, dep, "plan", tab);
          if (values.length === 0) continue;
          const blocks = monthBlocks(values);
          let rowIdx = values.findIndex((r) => (r[0] ?? "").trim() === "Salaried Total Income");
          if (rowIdx < 0) rowIdx = values.findIndex((r) => (r[0] ?? "").trim() === "Month Budget");
          if (rowIdx < 0) continue;
          for (const [month, total] of monthTotals) {
            const block = blocks.find((b) => b.month === Number(String(month).slice(5, 7)));
            if (!block) continue;
            ops.push({ kind: "set", wb: "plan", range: rng(tab, `${colLetter(block.monthlyCol + 1)}${rowIdx + 1}`), values: [[total]] });
          }
        }
      }
      const actionId = newId("ACT");
      const summary = "Restored from a backup file";
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: "backup:restore", lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "importBackup", summary, "", { undo: { kind: "none" } }),
        summary, action: "importBackup", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return { ...queued, counts };
    },
  }),

  seedSampleData: defineAction({
    description: "Adds clearly invented sample data — a sample account, a handful of made-up purchases this month, and a small sample goal — so the app can be explored before any real data exists. Every sample row is marked, and one tap removes it all.",
    request: z.object({}),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, _args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.transactions).where(eq(schema.transactions.importId, "sample"));
      if (existing.some((t) => !t.deletedAt)) throw new Error("Sample data is already here. Remove it first if you want a fresh set.");
      const today = todayInTz(await tzOf(db));
      const month = today.slice(0, 7);
      const day = (d: number) => `${month}-${String(Math.min(d, 28)).padStart(2, "0")}`;
      const cats = await db.select().from(schema.categoryMeta);
      const byKind = (kind: string) => cats.find((c) => c.kind === kind && c.active === 1);
      const everyday = byKind("everyday");
      const bill = byKind("bill");
      const income = byKind("income");
      const actor = actorOf(ctx);
      const ops: SheetOp[] = [];
      const acctHeaders = await tabHeaders(ctx, dep, "ledger", "ACCOUNTS");
      const sampleAccountId = "sample_checking";
      const haveAccount = (await db.select().from(schema.accounts)).some((a) => a.accountId === sampleAccountId);
      if (!haveAccount) {
        ops.push({
          kind: "append", wb: "ledger", range: "ACCOUNTS",
          values: [fullRow(acctHeaders, {
            account_id: sampleAccountId, name: "Sample Checking", institution: "Sample Bank", last4: "0000",
            type: "Checking", owner: "", ingestion_mode: "manual", include_in_budget: YES, active: YES,
            notes: "Sample data", current_balance: 2500, balance_updated_at: today, apy: "",
            hide_from_budget: NO, hide_from_net_worth: NO, connection_status: "manual", credit_limit: "",
            plaid_account_id: "", balance_as_of: today,
          })],
          keyCols: 1,
        });
        await db.insert(schema.accounts).values({
          accountId: sampleAccountId, name: "Sample Checking", institution: "Sample Bank", last4: "0000",
          acctType: "Checking", ingestionMode: "manual", currentBalance: 2500, balanceAsOf: today, balanceUpdatedAt: today,
        });
      }
      const txnHeaders = await tabHeaders(ctx, dep, "ledger", "TRANSACTIONS");
      const samples: { merchant: string; amount: number; cat: CatRow | undefined; date: string }[] = [
        { merchant: "Fresh Fields Market", amount: 64.2, cat: everyday, date: day(2) },
        { merchant: "Corner Coffee", amount: 5.4, cat: everyday, date: day(3) },
        { merchant: "City Power", amount: 92.15, cat: bill, date: day(4) },
        { merchant: "Sample Paycheck", amount: -1500, cat: income, date: day(1) },
        { merchant: "Book Nook", amount: 23.99, cat: everyday, date: day(5) },
        { merchant: "Metro Fare", amount: 3.0, cat: everyday, date: day(5) },
        { merchant: "Metro Fare", amount: 3.0, cat: everyday, date: day(5) },
      ];
      const txnRows: CellValue[][] = [];
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]!;
        const txnId = `sample_tx_${i + 1}_${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
        txnRows.push(fullRow(txnHeaders, {
          txn_id: txnId, date: s.date, account_id: sampleAccountId, account_name: "Sample Checking",
          merchant_clean: s.merchant, description_raw: s.merchant, amount: s.amount,
          category: s.cat?.name ?? "Uncategorized", group: s.cat?.grp ?? "", category_source: "manual",
          split_parent_id: "", is_split_child: NO, transfer_pair_id: "",
          exclude_from_reports: s.cat ? (s.cat.type === "transfer" || s.cat.excludeFromBudget === 1 ? YES : NO) : YES,
          needs_review: s.cat ? "" : "uncategorized", note: "Sample data", source: "sample", source_ref: txnId,
          created_at: today, updated_at: today, tags: "", reviewed: s.cat ? YES : NO,
          category_id: s.cat?.categoryId ?? "", pending: NO, pending_source_ref: "", paid_from_goal_id: "",
          confirmed_by: actor, import_id: "sample", deleted_at: "",
        }));
        await db.insert(schema.transactions).values({
          txnId, date: s.date, month, accountId: sampleAccountId, accountName: "Sample Checking",
          merchant: s.merchant, description: s.merchant, amount: s.amount,
          category: s.cat?.name ?? "Uncategorized", categoryId: s.cat?.categoryId ?? "", grp: s.cat?.grp ?? "",
          categorySource: "manual", excludeFromReports: s.cat ? (s.cat.type === "transfer" || s.cat.excludeFromBudget === 1 ? 1 : 0) : 1,
          needsReview: s.cat ? 0 : 1, reviewReason: s.cat ? "" : "uncategorized",
          note: "Sample data", source: "sample", sourceRef: txnId, reviewed: s.cat ? 1 : 0,
          confirmedBy: actor, importId: "sample",
        });
      }
      ops.push({ kind: "append", wb: "ledger", range: "TRANSACTIONS", values: txnRows, keyCols: 1 });
      const goalHeaders = await tabHeaders(ctx, dep, "ledger", "GOALS");
      const sampleGoalId = "sample_weekend_trip";
      const haveGoal = (await db.select().from(schema.goals)).some((g) => g.goalId === sampleGoalId);
      if (!haveGoal) {
        ops.push({
          kind: "append", wb: "ledger", range: "GOALS",
          values: [fullRow(goalHeaders, {
            goal_id: sampleGoalId, name: "Weekend trip (sample)", current_amount: 0, target_amount: 600,
            monthly_planned: 100, target_date: "", status: "active", notes: "Sample data", type: "save_up",
            active: YES, priority: 9, spending_reduces_progress: NO, debt_account_id: "", starting_debt: "",
            plan_category_id: "",
          })],
          keyCols: 1,
        });
        await db.insert(schema.goals).values({
          goalId: sampleGoalId, name: "Weekend trip (sample)", targetAmount: 600, monthlyPlanned: 100,
          status: "active", goalType: "save_up", active: 1, priority: 9, notes: "Sample data",
        });
        const entryHeaders = await tabHeaders(ctx, dep, "ledger", "GOAL_ENTRIES");
        const entryId = newId("GE");
        ops.push({
          kind: "append", wb: "ledger", range: "GOAL_ENTRIES",
          values: [fullRow(entryHeaders, {
            entry_id: entryId, goal_id: sampleGoalId, date: today, amount: 150, kind: "opening",
            txn_id: "", account_id: sampleAccountId, note: "Sample data", created_by: actor,
          })],
          keyCols: 1,
        });
        await db.insert(schema.goalEntries).values({
          entryId, goalId: sampleGoalId, date: today, amount: 150, kind: "opening",
          accountId: sampleAccountId, note: "Sample data", createdBy: actor,
        });
        const linkHeaders = await tabHeaders(ctx, dep, "ledger", "GOAL_ACCOUNTS");
        ops.push({
          kind: "append", wb: "ledger", range: "GOAL_ACCOUNTS",
          values: [fullRow(linkHeaders, { goal_id: sampleGoalId, account_id: sampleAccountId, mode: "part", fixed_amount: "" })],
          keyCols: 2,
        });
        await db.insert(schema.goalAccounts).values({ goalId: sampleGoalId, accountId: sampleAccountId, mode: "part" });
      }
      const actionId = newId("ACT");
      const summary = "Added sample data";
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: "sample", lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "seedSampleData", summary, "", { undo: { kind: "none" } }),
        summary, action: "seedSampleData", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  removeSampleData: defineAction({
    description: "Removes all sample data: sample purchases are marked deleted, and the sample goal and account are retired. Real data is never touched — only rows marked as sample.",
    request: z.object({}),
    response: queuedResponse,
    privileged: PRIVILEGED,
    async handler(ctx, _args) {
      requireWriter(ctx);
      await assertSchemaWritable(ctx);
      const dep = await requireDeployment(ctx);
      const db = ctx.db<typeof schema>();
      const ops: SheetOp[] = [];
      const stamp = new Date().toISOString();
      const sampleTxns = await db.select().from(schema.transactions).where(eq(schema.transactions.importId, "sample"));
      for (const t of sampleTxns.filter((x) => !x.deletedAt)) {
        const found = await findRowById(ctx, dep, "ledger", "TRANSACTIONS", "txn_id", t.txnId);
        if (!found) continue;
        const edit = new RowEdit(found, "TRANSACTIONS", "ledger");
        edit.set("deleted_at", stamp);
        ops.push(...edit.ops().map((op) => (op.kind === "set" ? { ...op, guard: undefined } : op)));
        await db.update(schema.transactions).set({ deletedAt: stamp }).where(eq(schema.transactions.txnId, t.txnId));
      }
      const goalFound = await findRowById(ctx, dep, "ledger", "GOALS", "goal_id", "sample_weekend_trip");
      if (goalFound) {
        const edit = new RowEdit(goalFound, "GOALS", "ledger");
        edit.set("active", NO);
        ops.push(...edit.ops());
        await db.update(schema.goals).set({ active: 0 }).where(eq(schema.goals.goalId, "sample_weekend_trip"));
      }
      const acctFound = await findRowById(ctx, dep, "ledger", "ACCOUNTS", "account_id", "sample_checking");
      if (acctFound) {
        const edit = new RowEdit(acctFound, "ACCOUNTS", "ledger");
        edit.set("active", NO);
        ops.push(...edit.ops());
        await db.update(schema.accounts).set({ active: 0 }).where(eq(schema.accounts.accountId, "sample_checking"));
      }
      const actionId = newId("ACT");
      const summary = "Removed sample data";
      const queued = await enqueue(ctx, {
        actionId, label: summary, entityKey: "sample", lane: "now",
        ops,
        logRow: actionLogRow(actionId, ctx, "removeSampleData", summary, "", { undo: { kind: "none" } }),
        summary, action: "removeSampleData", payload: { undo: { kind: "none" } },
      });
      ctx.invalidateQueries();
      return queued;
    },
  }),

  disconnectAndDelete: defineAction({
    description: "Disconnects this app and deletes its own saved copy: the local snapshot, the queued changes and the workbook connection are all wiped. The workbooks themselves, in the household's own Drive, are not touched.",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<{ ok: true }> {
      requireWriter(ctx);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.pendingWrites);
      await db.delete(schema.transactions);
      await db.delete(schema.stagingTransactions);
      await db.delete(schema.categoryMeta);
      await db.delete(schema.planLines);
      await db.delete(schema.incomeLines);
      await db.delete(schema.goals);
      await db.delete(schema.goalAccounts);
      await db.delete(schema.goalEntries);
      await db.delete(schema.accounts);
      await db.delete(schema.reviewItems);
      await db.delete(schema.recurringItems);
      await db.delete(schema.budgetMoves);
      await db.delete(schema.budgetHistory);
      await db.delete(schema.actionLog);
      await db.delete(schema.rules);
      await db.delete(schema.merchantMappings);
      await db.delete(schema.monthlyMerchant);
      await db.delete(schema.netWorthHoldings);
      await db.delete(schema.netWorthSnapshots);
      await db.delete(schema.balanceSnapshots);
      await db.delete(schema.statementImports);
      await db.delete(schema.tagDefs);
      await db.delete(schema.splitTemplates);
      await db.delete(schema.settingsKv);
      await db.delete(schema.workbookTabs);
      await db.delete(schema.snapshotMeta);
      await mirrorDrop(db);
      await db.delete(schema.deploymentConfig);
      // Forget the setup-created workbook too, so a later setup starts
      // genuinely fresh instead of reconnecting to it.
      await db.delete(schema.appState).where(inArray(schema.appState.key, ["created_workbook_id", "workbook_title"]));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;

/** unsplit reuses the split-undo path: it records a synthetic original in
 *  the local log, then lets applyUndo build and log the reversal. */
async function applyUndoLike(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  original: typeof schema.actionLog.$inferSelect,
): Promise<QueuedResult> {
  void dep;
  const db = ctx.db<typeof schema>();
  const synthId = newId("ACT");
  await db.insert(schema.actionLog).values({
    actionId: synthId,
    at: new Date().toISOString(),
    actor: actorOf(ctx),
    action: "split",
    summary: original.summary,
    payload: original.payload,
  });
  const [row] = await db.select().from(schema.actionLog).where(eq(schema.actionLog.actionId, synthId));
  return applyUndo(ctx, row!);
}

// ---------------------------------------------------------------------------
// Shared cores used by more than one action
// ---------------------------------------------------------------------------

// Dates are plain YYYY-MM-DD text and are worked out in UTC, so the result is
// the same wherever the server or the person is.
const monthDay = (y: number, m0: number, day: number): string => {
  const last = new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m0, Math.min(day, last))).toISOString().slice(0, 10);
};

function nextDueDate(from: string, dueDay: number): string {
  const [y = 1970, m = 1] = from.split("-").map(Number);
  const thisMonth = monthDay(y, m - 1, dueDay);
  return thisMonth >= from ? thisMonth : monthDay(y, m, dueDay); // due today is due today
}

function addMonths(date: string, months: number): string {
  const [y = 1970, m = 1, d = 1] = date.split("-").map(Number);
  return monthDay(y, m - 1 + months, d);
}

function hashText(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** What a rollover category has left at the end of `month`: opening at its
 *  start month, plus each month's (planned + moves − spent) since (B1). */
async function rolloverLeft(db: Db, cat: CatRow, month: string): Promise<number> {
  if (!cat.rolloverStartMonth || month < cat.rolloverStartMonth) return 0;
  let carried = cat.rolloverOpening;
  let cursor = cat.rolloverStartMonth;
  while (cursor <= month) {
    const planned = (await basePlanned(db, cat.categoryId, cursor)) + (await netMoves(db, cat.categoryId, cursor));
    const spent = (await spentByCategory(db, cursor)).get(cat.categoryId) ?? 0;
    carried = carried + planned - spent;
    const [y = 1970, m = 1] = cursor.split("-").map(Number);
    cursor = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  }
  return carried;
}

/** What a rollover category brings into `month`: its opening amount in the
 *  start month, or what was left at the end of the month before. */
async function carriedInto(db: Db, cat: CatRow, month: string): Promise<number> {
  if (!cat.rolloverStartMonth || month < cat.rolloverStartMonth) return 0;
  if (month === cat.rolloverStartMonth) return cat.rolloverOpening;
  return rolloverLeft(db, cat, addMonths(`${month}-01`, -1).slice(0, 7));
}

/** setPlan's core. With enqueueSelf it logs and queues its own action;
 *  otherwise it returns the ops for a parent action (goal saving) to fold
 *  into its own single undoable action. */
async function setPlanCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  args: { categoryId: string; month: string; cents: number; scope: "month" | "onwards"; reason?: string },
  enqueueSelf = true,
): Promise<{ actionId: string; writeId: string; ops: SheetOp[]; undoCells: UndoCell[] }> {
  const db = ctx.db<typeof schema>();
  const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
  if (!cat) throw new Error("That category is no longer in the books.");
  const [line] = await db
    .select()
    .from(schema.planLines)
    .where(and(eq(schema.planLines.categoryId, args.categoryId), eq(schema.planLines.month, args.month)));
  if (!line) throw new Error(`${cat.name} has no line in the plan for that month yet.`);
  const year = Number(args.month.slice(0, 4));
  const tab = `${year}_MONTHLY_BUDGET`;
  const headRows = await readTab(ctx, dep, "plan", tab, "1:4");
  const blocks = monthBlocks(headRows);
  const monthNum = Number(args.month.slice(5, 7));
  const block = blocks.find((b) => b.month === monthNum);
  if (!block) throw new Error("That month is not in the plan sheet.");
  const ops: SheetOp[] = [];
  const undoCells: UndoCell[] = [];
  const target = args.cents / 100;
  const before = await basePlanned(db, args.categoryId, args.month);
  const planRowNow = (await readTab(ctx, dep, "plan", tab, `${line.planRow}:${line.planRow}`))[0] ?? [];
  const readCell = async (colIdx0: number, _row: number): Promise<string> => planRowNow[colIdx0] ?? "";
  const pushSet = async (colIdx0: number, row: number, value: CellValue) => {
    const range = rng(tab, `${colLetter(colIdx0 + 1)}${row}`);
    const before = await readCell(colIdx0, row);
    ops.push({ kind: "set", wb: "plan", range, values: [[value]], guard: { range, expect: [before] } });
    undoCells.push({ wb: "plan", range, values: [[before]] });
  };
  if (args.scope === "month") {
    await pushSet(block.ovrCol, line.planRow, target);
    await db
      .update(schema.planLines)
      .set({ override: target })
      .where(and(eq(schema.planLines.categoryId, args.categoryId), eq(schema.planLines.month, args.month)));
  } else {
    for (const b of blocks) {
      if (b.month < monthNum) continue;
      await pushSet(b.monthlyCol, line.planRow, target);
      await pushSet(b.ovrCol, line.planRow, "");
      const m = `${year}-${String(b.month).padStart(2, "0")}`;
      await db
        .update(schema.planLines)
        .set({ monthly: target, override: null })
        .where(and(eq(schema.planLines.categoryId, args.categoryId), eq(schema.planLines.month, m)));
    }
    const catFound = await findRowById(ctx, dep, "ledger", "CATEGORIES", "category_id", args.categoryId);
    if (catFound) {
      const edit = new RowEdit(catFound, "CATEGORIES", "ledger");
      edit.set("base_monthly_amount", target);
      ops.push(...edit.ops());
      undoCells.push(...edit.undoCells());
      await db.update(schema.categoryMeta).set({ baseMonthlyAmount: target }).where(eq(schema.categoryMeta.categoryId, args.categoryId));
    }
  }
  const histHeaders = await tabHeaders(ctx, dep, "ledger", "BUDGET_HISTORY");
  const historyId = newId("BH");
  ops.push({
    kind: "append", wb: "ledger", range: "BUDGET_HISTORY",
    values: [fullRow(histHeaders, {
      history_id: historyId, recorded_at: new Date().toISOString(), category: cat.name,
      effective_month: args.month, change_type: args.scope === "month" ? "month_edit" : "monthly_amount",
      old_amount: before, new_amount: target, reason: args.reason ?? "", source: "app",
    })],
    keyCols: 1,
  });
  await db.insert(schema.budgetHistory).values({
    historyId, recordedAt: new Date().toISOString(), category: cat.name, effectiveMonth: args.month,
    changeType: args.scope === "month" ? "month_edit" : "monthly_amount",
    oldAmount: before, newAmount: target, reason: args.reason ?? "", source: "app",
  });
  if (!enqueueSelf) return { actionId: "", writeId: "", ops, undoCells };
  const actionId = newId("ACT");
  const monthName = new Date(`${args.month}-02T12:00:00`).toLocaleDateString("en-US", { month: "long" });
  const summary = args.scope === "month"
    ? `${cat.name} is now $${target.toFixed(2)} for ${monthName}`
    : `${cat.name} is now $${target.toFixed(2)} a month from ${monthName}`;
  const payload: { undo: UndoPayload } = { undo: { kind: "cells", cells: undoCells } };
  const queued = await enqueue(ctx, {
    actionId, label: summary, entityKey: `plan:${args.categoryId}`, lane: "batch",
    ops,
    logRow: actionLogRow(actionId, ctx, "setPlan", summary, "", payload),
    change: {
      what: `Budget for ${cat.name}`, month: args.month,
      before: `$${before.toFixed(2)}`, after: `$${target.toFixed(2)}`,
      why: args.reason ?? "", carryForward: args.scope === "onwards" ? "Yes" : "No",
    },
    summary, action: "setPlan", payload,
  });
  return { ...queued, ops, undoCells };
}

/** One item change (add, edit or remove) worked out against the
 *  snapshot: the ITEMS row ops the change needs, the plan (or yearly
 *  amount) adjustment that keeps the category's total consistent with
 *  the total rules, the local snapshot updates, and the undo payload.
 *  The splits and the total rules themselves are the client's pure
 *  functions (client/src/items.ts) — this only translates their result
 *  into sheet rows. The total stays where it has always lived (C41):
 *  the plan line, or the Annual category's yearly amount. */
async function itemChangeCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  args: {
    categoryId: string;
    month: string;
    scope: "month" | "onwards";
    itemId: string;
    remove: boolean;
    values: { name: string; amountCents: number; period: "monthly" | "yearly"; dueMonth: number | null; currency?: string; autoCharge?: boolean; chargeDay?: number | null; chargeMonth?: number | null; rhythm?: string } | null;
  },
): Promise<{ ops: SheetOp[]; undo: UndoPayload; summary: string }> {
  const db = ctx.db<typeof schema>();
  const tz = await tzOf(db);
  const currentMonth = todayInTz(tz).slice(0, 7);
  if (args.month < currentMonth) {
    throw new Error("Past months don't change. Go to the current month to change the list.");
  }
  const [cat] = await db.select().from(schema.categoryMeta).where(eq(schema.categoryMeta.categoryId, args.categoryId));
  if (!cat) throw new Error("That category is no longer in the books.");
  const headers = await tabHeaders(ctx, dep, "ledger", "ITEMS");
  if (headers.size === 0) {
    throw new Error("This workbook has no Items tab yet, so items can't be saved to it. Add a hidden tab called ITEMS with the item columns first.");
  }
  type Row = typeof schema.budgetItems.$inferSelect;
  const toCalc = (r: Row): CalcItem => ({
    itemId: r.itemId, categoryId: r.categoryId, name: r.name,
    amountCents: Math.round(r.amount * 100),
    period: r.period === "yearly" ? "yearly" : "monthly",
    dueMonth: r.dueMonth, firstMonth: r.firstMonth, lastMonth: r.lastMonth,
    currency: r.currency,
    autoCharge: r.autoCharge === 1, chargeDay: r.chargeDay, chargeMonth: r.chargeMonth,
    rhythm: r.rhythm,
  });
  const beforeRows = await db.select().from(schema.budgetItems).where(eq(schema.budgetItems.categoryId, args.categoryId));
  const beforeItems = beforeRows.map(toCalc);
  const existing = beforeItems.find((i) => i.itemId === args.itemId);
  if (args.remove && !existing) throw new Error("That item is no longer in the list.");
  if (!args.remove && args.itemId && !existing) throw new Error("That item is no longer in the list.");
  const change: "add" | "edit" | "remove" = args.remove ? "remove" : existing ? "edit" : "add";
  const afterItems = args.remove
    ? applyItemRemove(beforeItems, { itemId: args.itemId, month: args.month, scope: args.scope })
    : applyItemSave(beforeItems, {
        itemId: args.itemId || newId("IT"),
        categoryId: args.categoryId,
        values: args.values!,
        month: args.month,
        scope: args.scope,
      });

  const ops: SheetOp[] = [];
  const undoCells: UndoCell[] = [];
  const blankItemIds: string[] = [];
  const restoreItems: NonNullable<UndoPayload["restoreItems"]> = [];

  // The total adjustment, on the basis the category's total lives on:
  // a year's figures for an Annual category entered by year, a month's
  // otherwise — a month-entered Annual category's total lives in its
  // plan lines like any monthly category's (C75).
  const isAnnual = (cat.annualType === "once" || cat.annualType === "through") && cat.entryBasis !== "month";
  if (isAnnual) {
    const year = args.month.slice(0, 4);
    const totalCents = Math.round((cat.yearlyAmount ?? 0) * 100);
    const newTotal = totalAfterItemChange({
      totalCents,
      itemsBeforeCents: itemsYearlyTotalCents(beforeItems, args.categoryId, year),
      itemsAfterCents: itemsYearlyTotalCents(afterItems, args.categoryId, year),
      change,
    });
    if (newTotal !== totalCents) {
      const found = await findRowById(ctx, dep, "ledger", "CATEGORIES", "category_id", args.categoryId);
      if (found) {
        const edit = new RowEdit(found, "CATEGORIES", "ledger");
        edit.set("yearly_amount", newTotal / 100);
        ops.push(...edit.ops());
        undoCells.push(...edit.undoCells());
        await db.update(schema.categoryMeta).set({ yearlyAmount: newTotal / 100 }).where(eq(schema.categoryMeta.categoryId, args.categoryId));
      }
    }
  } else {
    const movesCents = Math.round((await netMoves(db, args.categoryId, args.month)) * 100);
    const displayedCents = Math.round((await basePlanned(db, args.categoryId, args.month)) * 100) + movesCents;
    const newDisplayed = totalAfterItemChange({
      totalCents: displayedCents,
      itemsBeforeCents: itemsTotalCents(beforeItems, args.categoryId, args.month),
      itemsAfterCents: itemsTotalCents(afterItems, args.categoryId, args.month),
      change,
    });
    if (newDisplayed !== displayedCents) {
      // setPlanCore sets the stored amount under the moves; the moves
      // themselves are untouched, so the shown total lands exactly on
      // the figure the item rules ask for. A category with no plan line
      // for the month has no stored total to adjust — the item still
      // saves, and the total follows when a line exists.
      const [line] = await db
        .select()
        .from(schema.planLines)
        .where(and(eq(schema.planLines.categoryId, args.categoryId), eq(schema.planLines.month, args.month)));
      if (line) {
        const plan = await setPlanCore(ctx, dep, {
          categoryId: args.categoryId, month: args.month,
          cents: newDisplayed - movesCents, scope: args.scope,
        }, false);
        ops.push(...plan.ops);
        undoCells.push(...plan.undoCells);
      }
    }
  }

  // The item rows themselves: diff the before/after lists by id.
  const beforeById = new Map(beforeRows.map((r) => [r.itemId, r]));
  const afterById = new Map<string, CalcItem>();
  for (const it of afterItems) {
    if (beforeById.has(it.itemId) || !it.itemId.startsWith("local-item-")) {
      afterById.set(it.itemId, it);
    } else {
      // A split part the calc named locally gets its real id here.
      const real = newId("IT");
      afterById.set(real, { ...it, itemId: real });
    }
  }
  const sheetIndex = await indexTab(ctx, dep, "ITEMS", "item_id");
  const appended: CalcItem[] = [];
  for (const [id, it] of afterById) {
    const before = beforeById.get(id);
    if (!before) { appended.push(it); continue; }
    const changed =
      before.name !== it.name || Math.round(before.amount * 100) !== it.amountCents ||
      (before.period === "yearly") !== (it.period === "yearly") ||
      (before.dueMonth ?? null) !== it.dueMonth ||
      before.firstMonth !== it.firstMonth || before.lastMonth !== it.lastMonth ||
      before.currency !== (it.currency ?? "") ||
      (before.autoCharge === 1) !== (it.autoCharge === true) ||
      (before.chargeDay ?? null) !== (it.chargeDay ?? null) ||
      (before.chargeMonth ?? null) !== (it.chargeMonth ?? null) ||
      before.rhythm !== (it.rhythm ?? "");
    if (!changed) continue;
    const found = sheetIndex(id);
    if (!found) throw new Error("That item has not reached the sheet yet. Try again in a moment.");
    const edit = new RowEdit(found, "ITEMS", "ledger");
    edit.set("name", it.name);
    edit.set("amount", it.amountCents / 100);
    edit.set("period", it.period);
    edit.set("due_month", it.dueMonth ?? "");
    edit.set("first_month", it.firstMonth);
    edit.set("last_month", it.lastMonth);
    edit.set("currency", it.currency ?? "");
    edit.set("charged_automatically", it.autoCharge === true ? "yes" : "no");
    edit.set("charge_day", it.chargeDay ?? "");
    edit.set("charge_month", it.chargeMonth ?? "");
    edit.set("rhythm", it.rhythm ?? "");
    ops.push(...edit.ops());
    undoCells.push(...edit.undoCells());
    await db.update(schema.budgetItems).set({
      name: it.name, amount: it.amountCents / 100, period: it.period,
      dueMonth: it.dueMonth, firstMonth: it.firstMonth, lastMonth: it.lastMonth,
      currency: it.currency ?? "",
      autoCharge: it.autoCharge === true ? 1 : 0, chargeDay: it.chargeDay ?? null, chargeMonth: it.chargeMonth ?? null,
      rhythm: it.rhythm ?? "",
    }).where(eq(schema.budgetItems.itemId, id));
  }
  if (appended.length > 0) {
    ops.push({
      kind: "append", wb: "ledger", range: "ITEMS", keyCols: 1,
      values: appended.map((it) => fullRow(headers, {
        item_id: it.itemId, category_id: it.categoryId, name: it.name, amount: it.amountCents / 100,
        period: it.period, due_month: it.dueMonth ?? "", first_month: it.firstMonth, last_month: it.lastMonth,
        currency: it.currency ?? "",
        charged_automatically: it.autoCharge === true ? "yes" : "no",
        charge_day: it.chargeDay ?? "", charge_month: it.chargeMonth ?? "",
        rhythm: it.rhythm ?? "",
      })),
    });
    for (const it of appended) {
      blankItemIds.push(it.itemId);
      await db.insert(schema.budgetItems).values({
        itemId: it.itemId, categoryId: it.categoryId, name: it.name, amount: it.amountCents / 100,
        period: it.period, dueMonth: it.dueMonth, firstMonth: it.firstMonth, lastMonth: it.lastMonth,
        currency: it.currency ?? "",
        autoCharge: it.autoCharge === true ? 1 : 0, chargeDay: it.chargeDay ?? null, chargeMonth: it.chargeMonth ?? null,
        rhythm: it.rhythm ?? "",
      });
    }
  }
  for (const [id, before] of beforeById) {
    if (afterById.has(id)) continue;
    const found = sheetIndex(id);
    if (found) {
      ops.push({
        kind: "set", wb: "ledger",
        range: rng("ITEMS", `A${found.rowNumber}:${colLetter(Math.max(1, found.headers.size))}${found.rowNumber}`), row: found.ref,
        values: [found.row.map(() => "")],
      });
    }
    restoreItems.push({
      itemId: before.itemId, categoryId: before.categoryId, name: before.name, amount: before.amount,
      period: before.period, dueMonth: before.dueMonth, firstMonth: before.firstMonth, lastMonth: before.lastMonth,
      currency: before.currency,
      autoCharge: before.autoCharge === 1, chargeDay: before.chargeDay, chargeMonth: before.chargeMonth,
      rhythm: before.rhythm,
    });
    await db.delete(schema.budgetItems).where(eq(schema.budgetItems.itemId, id));
  }

  const per = (v: { amountCents: number; period: "monthly" | "yearly" }) =>
    v.period === "yearly" ? `$${(v.amountCents / 100).toFixed(2)} a year` : `$${(v.amountCents / 100).toFixed(2)} a month`;
  const summary = args.remove
    ? `Removed ${existing!.name} from ${cat.name}`
    : change === "add"
      ? `Added ${args.values!.name} (${per(args.values!)}) to ${cat.name}`
      : `Changed ${args.values!.name} in ${cat.name} to ${per(args.values!)}`;
  return { ops, undo: { kind: "items", cells: undoCells, blankItemIds, restoreItems }, summary };
}

/** Rules, learned shops and bills name their category in words, so a rename
 *  or a merge has to change those words too. */
async function renameCategoryUses(ctx: Ctx, dep: { ledgerId: string; planId: string }, oldName: string, newName: string) {
  const db = ctx.db<typeof schema>();
  const ops: SheetOp[] = [];
  const undoCells: UndoCell[] = [];
  for (const [tab, col] of [["RULES", "action_category"], ["MERCHANTS", "default_category"], ["RECURRING", "category"]] as const) {
    const rows = await readTab(ctx, dep, "ledger", tab);
    const headers = headerMap(rows);
    for (let i = 1; i < rows.length; i++) {
      if (cell(rows[i], headers, col) !== oldName) continue;
      const edit = new RowEdit({ rowNumber: i + 1, row: rows[i]!, headers }, tab, "ledger");
      edit.set(col, newName);
      ops.push(...edit.ops());
      undoCells.push(...edit.undoCells());
    }
  }
  await db.update(schema.rules).set({ actionCategory: newName }).where(eq(schema.rules.actionCategory, oldName));
  await db.update(schema.merchantMappings).set({ defaultCategory: newName }).where(eq(schema.merchantMappings.defaultCategory, oldName));
  await db.update(schema.recurringItems).set({ category: newName }).where(eq(schema.recurringItems.category, oldName));
  return { ops, undoCells };
}

/** Creates a category plus its plan line (B9), linked by category_id.
 *  Returns the sheet ops; local snapshot rows are inserted here. */
async function createCategoryCore(
  ctx: Ctx,
  dep: { ledgerId: string; planId: string },
  opts: { name: string; kind: string; group: string; monthlyCents: number; rollover: boolean; today: string; yearlyCents?: number | null; annualType?: string; dueMonth?: number | null; entryBasis?: string; setAsideCents?: number | null; currency?: string; groupId?: string },
): Promise<{ categoryId: string; ops: SheetOp[] }> {
  const db = ctx.db<typeof schema>();
  const slug = opts.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 36) || "category";
  const existing = await db.select().from(schema.categoryMeta);
  let categoryId = slug;
  if (existing.some((c) => c.categoryId === categoryId)) {
    categoryId = `${slug}_${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`;
  }
  const groupByKind: Record<string, string> = {
    bill: "Fixed Costs", everyday: "Flexible Costs", irregular: "NonMonthly",
    saving: "Goals", income: "Income", transfer: "Transfers",
  };
  const group = opts.group || groupByKind[opts.kind] || "";
  const type = opts.kind === "income" ? "income" : opts.kind === "transfer" ? "transfer" : "expense";
  const sortOrder = Math.max(0, ...existing.map((c) => c.sortOrder)) + 10;
  // C119b: a category created without a chosen currency is stamped
  // with the household's currency of the day, so the row keeps
  // meaning what it meant when it was saved — a codeless row is then
  // always an OLD row, which the client reads as USD (its era).
  const settings = await settingsMap(db);
  const stampedCcy = (opts.currency ?? "").trim().toUpperCase()
    || (settings.get("currency") ?? "USD").trim().toUpperCase() || "USD";
  const headers = await tabHeaders(ctx, dep, "ledger", "CATEGORIES");
  const ops: SheetOp[] = [{
    kind: "append", wb: "ledger", range: "CATEGORIES",
    values: [fullRow(headers, {
      category_id: categoryId, name: opts.name, group, type,
      rollover: opts.rollover ? YES : NO, exclude_from_budget: NO, active: YES, notes: "",
      budget_type: "monthly", base_monthly_amount: opts.monthlyCents / 100, annual_amount: "",
      kind: opts.kind, sort_order: sortOrder, rollover_start_month: "", rollover_opening: 0,
      yearly_amount: opts.yearlyCents != null ? opts.yearlyCents / 100 : "",
      annual_type: opts.annualType ?? "",
      due_month: opts.dueMonth ?? "",
      entry_basis: opts.entryBasis ?? "",
      set_aside_monthly: opts.setAsideCents != null ? opts.setAsideCents / 100 : "",
      currency: stampedCcy,
      group_id: (opts.groupId ?? "").trim(),
    })],
    keyCols: 1,
  }];
  await db.insert(schema.categoryMeta).values({
    categoryId, name: opts.name, grp: group, type, rollover: opts.rollover ? 1 : 0,
    active: 1, budgetType: "monthly", baseMonthlyAmount: opts.monthlyCents / 100,
    kind: opts.kind, sortOrder,
    yearlyAmount: opts.yearlyCents != null ? opts.yearlyCents / 100 : null,
    annualType: opts.annualType ?? "",
    dueMonth: opts.dueMonth ?? null,
    entryBasis: opts.entryBasis ?? "",
    setAsideMonthly: opts.setAsideCents != null ? opts.setAsideCents / 100 : null,
    currency: stampedCcy,
    groupId: (opts.groupId ?? "").trim(),
  });
  // The plan line: first free row at or after the current year's last
  // linked row, then the monthly amount in every month block.
  const year = Number(opts.today.slice(0, 4));
  const tab = `${year}_MONTHLY_BUDGET`;
  const tabs = await db.select().from(schema.workbookTabs);
  if (tabs.some((t) => t.name === physTab(tab))) {
    const yearLines = await db.select().from(schema.planLines);
    const rowsThisYear = yearLines.filter((l) => l.month.startsWith(`${year}-`)).map((l) => l.planRow);
    let planRow = Math.max(24, ...rowsThisYear) + 1;
    const planRows = await readTab(ctx, dep, "plan", tab);
    while (planRows[planRow - 1]?.[0]) planRow++;
    const headRows = await readTab(ctx, dep, "plan", tab, "1:4");
    const blocks = monthBlocks(headRows);
    ops.push({ kind: "set", wb: "plan", range: rng(tab, `A${planRow}`), values: [[opts.name]] });
    for (const b of blocks) {
      ops.push({
        kind: "set", wb: "plan",
        range: rng(tab, `${colLetter(b.monthlyCol + 1)}${planRow}`),
        values: [[opts.monthlyCents / 100]],
      });
      const month = `${year}-${String(b.month).padStart(2, "0")}`;
      await db.insert(schema.planLines).values({
        month, categoryId, line: opts.name, section: group, monthly: opts.monthlyCents / 100, override: null, planRow,
      });
    }
    const linkHeaders = await tabHeaders(ctx, dep, "plan", "PLAN_LINES");
    ops.push({
      kind: "append", wb: "plan", range: "PLAN_LINES",
      values: [fullRow(linkHeaders, { plan_row: planRow, category_id: categoryId, year })],
      keyCols: 2,
    });
  }
  return { categoryId, ops };
}
