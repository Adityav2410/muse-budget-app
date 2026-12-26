// Privileged handlers: host-capable implementations behind the contracts the
// actions declare. This file runs outside the action sandbox, so it may spawn
// the Google Sheets CLI — the only route to the one workbook this deployment
// is configured with (its id lives in the deployment_config record, never here).
// All writes use valueInputOption RAW (guide X1): text that starts with
// = + - @ stays text, and amounts are sent as numbers (C10).

import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";


export const privileged = definePrivilegedContracts({
  readSheetValues: {
    request: z.object({ spreadsheetId: z.string().min(1), range: z.string().min(1) }),
    response: z.object({ values: z.array(z.array(z.string())) }),
  },
  batchGetSheetValues: {
    request: z.object({
      spreadsheetId: z.string().min(1),
      ranges: z.array(z.string().min(1)).min(1).max(100),
    }),
    response: z.object({
      valueRanges: z.array(z.object({ range: z.string(), values: z.array(z.array(z.string())) })),
    }),
  },
  updateSheetValues: {
    request: z.object({ spreadsheetId: z.string().min(1), range: z.string().min(1), values: z.array(z.array(z.union([z.string(), z.number()]))) }),
    response: z.object({ ok: z.literal(true) }),
  },
  batchUpdateSheetValues: {
    request: z.object({
      spreadsheetId: z.string().min(1),
      data: z.array(z.object({ range: z.string().min(1), values: z.array(z.array(z.union([z.string(), z.number()]))) })).min(1).max(200),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  appendSheetValues: {
    request: z.object({ spreadsheetId: z.string().min(1), range: z.string().min(1), values: z.array(z.array(z.union([z.string(), z.number()]))) }),
    response: z.object({ ok: z.literal(true) }),
  },
  clearSheetValues: {
    request: z.object({ spreadsheetId: z.string().min(1), range: z.string().min(1) }),
    response: z.object({ ok: z.literal(true) }),
  },
  readSpreadsheetMeta: {
    request: z.object({ spreadsheetId: z.string().min(1) }),
    response: z.object({
      title: z.string(),
      sheets: z.array(z.object({ title: z.string(), sheetId: z.number().int() })),
    }),
  },
  duplicateSheet: {
    request: z.object({
      spreadsheetId: z.string().min(1),
      sourceSheetId: z.number().int(),
      newTitle: z.string().min(1),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  createSheet: {
    request: z.object({ spreadsheetId: z.string().min(1), title: z.string().min(1) }),
    response: z.object({ sheetId: z.number().int() }),
  },
  deleteSheet: {
    request: z.object({ spreadsheetId: z.string().min(1), sheetId: z.number().int() }),
    response: z.object({ ok: z.literal(true) }),
  },
  createSpreadsheet: {
    request: z.object({ title: z.string().min(1).max(200) }),
    response: z.object({ spreadsheetId: z.string().min(1) }),
  },
  applySpreadsheetRequests: {
    request: z.object({
      spreadsheetId: z.string().min(1),
      requests: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  /** One exchange rate from Frankfurter (free, no key; its terms allow
   *  storing the rates). Only currency codes and a date cross the wire
   *  — never any household data. `date` "" means the latest rate. The
   *  response's date is the day the rate belongs to (Frankfurter
   *  answers with the most recent business day). */
  fetchFxRate: {
    request: z.object({
      base: z.string().regex(/^[A-Z]{3}$/),
      symbol: z.string().regex(/^[A-Z]{3}$/),
      date: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/),
    }),
    response: z.object({ rate: z.number().positive(), date: z.string() }),
  },
  /** Every currency Frankfurter offers (C121.3), from its
   *  /v1/currencies list — code and name only, no household data
   *  crosses the wire. The app's currency lists are built from this
   *  so a currency the source prices can always be picked. */
  fetchFxCurrencies: {
    request: z.object({}),
    response: z.object({
      currencies: z.array(z.object({ code: z.string().regex(/^[A-Z]{3}$/), name: z.string().min(1) })),
    }),
  },
});

function describeGwsCall(args: string[]): string {
  const op = args.slice(0, 4).join(" ");
  const paramsIndex = args.indexOf("--params");
  const rawParams = paramsIndex >= 0 ? args[paramsIndex + 1] : undefined;
  if (rawParams) {
    try {
      const params = JSON.parse(rawParams) as { range?: unknown; ranges?: unknown };
      if (typeof params.range === "string" && params.range !== "") return `${op} range=${params.range}`;
      if (Array.isArray(params.ranges) && params.ranges.length > 0) {
        return `${op} ranges=${params.ranges.length} (first: ${String(params.ranges[0])})`;
      }
    } catch {
      // fall through to the bare subcommand label
    }
  }
  return op;
}

async function runGws(args: string[]): Promise<string> {
  const proc = Bun.spawn(["/opt/hatch/bin/hatch_gws_cli", ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    const detail = stderr.trim().slice(0, 600) || `exit code ${exitCode} with no stderr`;
    throw new Error(`Google Sheets call failed (${describeGwsCall(args)}): ${detail}`);
  }
  return stdout;
}

const asStrings = (values: unknown[][] | undefined) =>
  (values ?? []).map((row) => row.map((cell) => (cell == null ? "" : String(cell))));

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async readSheetValues({ spreadsheetId, range }) {
    const stdout = await runGws([
      "sheets", "spreadsheets", "values", "get",
      "--params", JSON.stringify({ spreadsheetId, range }),
    ]);
    const parsed = JSON.parse(stdout) as { values?: unknown[][] };
    return { values: asStrings(parsed.values) };
  },

  async batchGetSheetValues({ spreadsheetId, ranges }) {
    const stdout = await runGws([
      "sheets", "spreadsheets", "values", "batchGet",
      "--params", JSON.stringify({ spreadsheetId, ranges }),
    ]);
    const parsed = JSON.parse(stdout) as { valueRanges?: { range?: unknown; values?: unknown[][] }[] };
    const valueRanges = (parsed.valueRanges ?? []).map((vr) => ({
      range: typeof vr.range === "string" ? vr.range : "",
      values: asStrings(vr.values),
    }));
    return { valueRanges };
  },

  async updateSheetValues({ spreadsheetId, range, values }) {
    await runGws([
      "sheets", "spreadsheets", "values", "update",
      "--params", JSON.stringify({ spreadsheetId, range, valueInputOption: "RAW" }),
      "--json", JSON.stringify({ values }),
    ]);
    return { ok: true as const };
  },

  async batchUpdateSheetValues({ spreadsheetId, data }) {
    await runGws([
      "sheets", "spreadsheets", "values", "batchUpdate",
      "--params", JSON.stringify({ spreadsheetId, valueInputOption: "RAW" }),
      "--json", JSON.stringify({ data }),
    ]);
    return { ok: true as const };
  },

  async appendSheetValues({ spreadsheetId, range, values }) {
    await runGws([
      "sheets", "spreadsheets", "values", "append",
      "--params", JSON.stringify({ spreadsheetId, range, valueInputOption: "RAW", insertDataOption: "INSERT_ROWS" }),
      "--json", JSON.stringify({ values }),
    ]);
    return { ok: true as const };
  },

  async clearSheetValues({ spreadsheetId, range }) {
    await runGws([
      "sheets", "spreadsheets", "values", "clear",
      "--params", JSON.stringify({ spreadsheetId, range }),
    ]);
    return { ok: true as const };
  },

  async readSpreadsheetMeta({ spreadsheetId }) {
    const stdout = await runGws([
      "sheets", "spreadsheets", "get",
      "--params", JSON.stringify({ spreadsheetId }),
    ]);
    const parsed = JSON.parse(stdout) as {
      properties?: { title?: unknown };
      sheets?: { properties?: { title?: unknown; sheetId?: unknown } }[];
    };
    const sheets = (parsed.sheets ?? [])
      .map((s) => ({
        title: typeof s.properties?.title === "string" ? s.properties.title : "",
        sheetId: typeof s.properties?.sheetId === "number" ? s.properties.sheetId : -1,
      }))
      .filter((s) => s.title !== "" && s.sheetId >= 0);
    return { title: typeof parsed.properties?.title === "string" ? parsed.properties.title : "", sheets };
  },

  async duplicateSheet({ spreadsheetId, sourceSheetId, newTitle }) {
    await runGws([
      "sheets", "spreadsheets", "batchUpdate",
      "--params", JSON.stringify({ spreadsheetId }),
      "--json", JSON.stringify({ requests: [{ duplicateSheet: { sourceSheetId, newSheetName: newTitle } }] }),
    ]);
    return { ok: true as const };
  },

  async createSheet({ spreadsheetId, title }) {
    const stdout = await runGws([
      "sheets", "spreadsheets", "batchUpdate",
      "--params", JSON.stringify({ spreadsheetId }),
      "--json", JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }),
    ]);
    const parsed = JSON.parse(stdout) as { replies?: { addSheet?: { properties?: { sheetId?: unknown } } }[] };
    const sheetId = parsed.replies?.[0]?.addSheet?.properties?.sheetId;
    if (typeof sheetId !== "number") throw new Error("Creating the sheet did not return a sheet id.");
    return { sheetId };
  },

  async createSpreadsheet({ title }) {
    const stdout = await runGws([
      "sheets", "spreadsheets", "create",
      "--json", JSON.stringify({ properties: { title } }),
    ]);
    const parsed = JSON.parse(stdout) as { spreadsheetId?: unknown };
    if (typeof parsed.spreadsheetId !== "string" || parsed.spreadsheetId === "") {
      throw new Error("Creating the new sheet did not return its id.");
    }
    return { spreadsheetId: parsed.spreadsheetId };
  },

  async applySpreadsheetRequests({ spreadsheetId, requests }) {
    await runGws([
      "sheets", "spreadsheets", "batchUpdate",
      "--params", JSON.stringify({ spreadsheetId }),
      "--json", JSON.stringify({ requests }),
    ]);
    return { ok: true as const };
  },

  async fetchFxCurrencies() {
    const res = await fetch("https://api.frankfurter.dev/v1/currencies");
    if (!res.ok) throw new Error(`Frankfurter answered ${res.status} for its currency list.`);
    const parsed = (await res.json()) as Record<string, unknown>;
    const currencies = Object.entries(parsed)
      .filter(([code, name]) => /^[A-Z]{3}$/.test(code) && typeof name === "string" && name !== "")
      .map(([code, name]) => ({ code, name: name as string }))
      .sort((a, b) => a.code.localeCompare(b.code));
    if (currencies.length === 0) throw new Error("Frankfurter returned no currencies.");
    return { currencies };
  },

  async fetchFxRate({ base, symbol, date }) {
    const when = date === "" ? "latest" : date;
    const res = await fetch(`https://api.frankfurter.dev/v1/${when}?base=${base}&symbols=${symbol}`);
    if (!res.ok) throw new Error(`Frankfurter answered ${res.status} for ${base} to ${symbol}.`);
    const parsed = (await res.json()) as { date?: unknown; rates?: Record<string, unknown> };
    const rate = parsed.rates?.[symbol];
    if (typeof rate !== "number" || !(rate > 0) || typeof parsed.date !== "string") {
      throw new Error(`Frankfurter returned no usable rate for ${base} to ${symbol}.`);
    }
    return { rate, date: parsed.date };
  },

  async deleteSheet({ spreadsheetId, sheetId }) {
    await runGws([
      "sheets", "spreadsheets", "batchUpdate",
      "--params", JSON.stringify({ spreadsheetId }),
      "--json", JSON.stringify({ requests: [{ deleteSheet: { sheetId } }] }),
    ]);
    return { ok: true as const };
  },
});
