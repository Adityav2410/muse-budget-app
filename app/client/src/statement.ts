// Reads a bank or card statement into rows, whatever the file: CSV, Excel,
// OFX/QFX or a PDF with printed text. Everything here is plain arithmetic on
// this device: no AI, no network, and the file itself is never kept.
//
// Amounts follow the ledger: money out is positive, money in is negative.
// Whatever a bank prints is checked against the balances on the statement;
// when they don't agree, the rows are shown as unsure, never quietly saved.

export type StatementFormat = "csv" | "xlsx" | "ofx" | "pdf";
export interface StatementRow { date: string; description: string; amountCents: number; unsure: boolean }
export type StatementProblem = "" | "password" | "wrong-password" | "scanned" | "old-excel" | "no-rows" | "not-a-statement";
export type StatementCheck = "match" | "off" | "none";
export interface ReadStatement {
  format: StatementFormat;
  rows: StatementRow[];
  /** What the account held (bank) or owed (card) before and after, as printed. */
  openingCents: number | null;
  closingCents: number | null;
  periodStart: string;
  periodEnd: string;
  /** True when nothing on the statement settles which way the signs go, so
   *  the account's remembered choice decides. */
  signsOpen: boolean;
  /** Lines that looked like a purchase but could not be read. */
  skipped: number;
  problem: StatementProblem;
}
export interface ReadOptions {
  today: string;
  isCard: boolean;
  /** Day before month, for dates such as 03/04/2026 that could be either. */
  dayFirst: boolean;
  password?: string;
}

const empty = (format: StatementFormat, problem: StatementProblem): ReadStatement => ({
  format, rows: [], openingCents: null, closingCents: null, periodStart: "", periodEnd: "", signsOpen: false, skipped: 0, problem,
});

// ---------------------------------------------------------------- amounts

const MONEY_TEXT = /^[-+\u2212]?\s*\(?\s*[-+\u2212]?\s*(?:US\$|[$\u20B9\u20AC\u00A3]|Rs\.?|INR|USD|EUR|GBP)?\s*[-+\u2212]?\s*(?:\d[\d,.' ]*\d|\d)\s*\)?\s*(?:CR|DR|C|D|-)?\.?$/i;

/** "1,234.50", "(12.00)", "-$5.25", "₹1,20,000.00 Cr", "1.234,56" -> cents.
 *  `mark` is the bank's own CR/DR letter when there is one. */
export function readAmount(raw: string): { cents: number; mark: "CR" | "DR" | "" } | null {
  const t = raw.replace(/\u00A0/g, " ").trim();
  if (!t || !/\d/.test(t) || !MONEY_TEXT.test(t)) return null;
  const mark = /\d\s*\)?\s*(CR|C)\.?$/i.test(t) ? "CR" : /\d\s*\)?\s*(DR|D)\.?$/i.test(t) ? "DR" : "";
  const negative = /[-\u2212]/.test(t) || /^\(.*\)/.test(t.replace(/^[^\d(]+/, ""));
  let digits = t.replace(/[^\d.,]/g, "").replace(/[.,]$/, "");
  const comma = digits.lastIndexOf(",");
  const dot = digits.lastIndexOf(".");
  if (comma > dot && /,\d{2}$/.test(digits) && !/,\d{2},\d{2}$/.test(digits) && (dot >= 0 || digits.indexOf(",") === comma)) {
    digits = digits.replace(/\./g, "").replace(",", ".");
  } else digits = digits.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(digits)) return null;
  const cents = Math.round(Number(digits) * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return { cents: negative ? -cents : cents, mark };
}

// ------------------------------------------------------------------ dates

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number): string => String(n).padStart(2, "0");
const fullYear = (y: string): number => (y.length === 2 ? 2000 + Number(y) : Number(y));
function iso(y: number, m: number, d: number): string {
  if (m < 1 || m > 12 || d < 1 || y < 1990 || y > 2100) return "";
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return "";
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** A date as printed. `y` is null when the statement leaves the year out;
 *  `a`/`b` are the first and second number when only their order decides. */
interface PrintedDate { y: number | null; m: number; d: number; order: "known" | "open"; rest: string }

function printedDate(text: string): PrintedDate | null {
  const t = text.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(t);
  if (m) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), order: "known", rest: t.slice(m[0].length) };
  m = /^(\d{4})(\d{2})(\d{2})(?!\d)/.exec(t);
  if (m && Number(m[1]) > 1990 && Number(m[1]) < 2100 && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), order: "known", rest: t.slice(8) };
  m = /^(\d{1,2})[-\s/.]?([A-Za-z]{3,9})\.?[-\s/.,']*(\d{4}|\d{2}(?![\d:.,]))?(?![A-Za-z])/.exec(t);
  if (m) {
    const mon = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
    if (mon >= 0 && monthWord(m[2]!)) return { y: m[3] ? fullYear(m[3]) : null, m: mon + 1, d: Number(m[1]), order: "known", rest: t.slice(m[0].length) };
  }
  m = /^([A-Za-z]{3,9})\.?\s*(\d{1,2})(?!\d)(?:\s*,?\s*(\d{4})(?!\d))?/.exec(t);
  if (m && monthWord(m[1]!)) return { y: m[3] ? Number(m[3]) : null, m: MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()) + 1, d: Number(m[2]), order: "known", rest: t.slice(m[0].length) };
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(t);
  if (m) return { y: fullYear(m[3]!), m: Number(m[1]), d: Number(m[2]), order: "open", rest: t.slice(m[0].length) };
  m = /^(\d{1,2})[-/](\d{1,2})(?![\d/.-])/.exec(t);
  if (m) return { y: null, m: Number(m[1]), d: Number(m[2]), order: "open", rest: t.slice(m[0].length) };
  return null;
}
const monthWord = (w: string): boolean => {
  const l = w.toLowerCase();
  const full = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  return l === "sept" || full.some((f) => f === l || f.slice(0, 3) === l);
};

/** One order for the whole statement: a first number over 12 anywhere means
 *  the day comes first everywhere. */
function dayComesFirst(dates: (PrintedDate | null)[], fallback: boolean): boolean {
  const open = dates.filter((x): x is PrintedDate => x?.order === "open");
  if (open.some((x) => x.m > 12)) return true;
  if (open.some((x) => x.d > 12)) return false;
  return fallback;
}

function settleDate(p: PrintedDate, dayFirst: boolean, periodEnd: string, today: string): string {
  const [m, d] = p.order === "open" && dayFirst ? [p.d, p.m] : [p.m, p.d];
  if (p.y !== null) return iso(p.y, m, d);
  // No year printed: the latest one that isn't after the statement's end.
  const end = periodEnd || today;
  const y = Number(end.slice(0, 4));
  const same = iso(y, m, d);
  return same && same <= end ? same : iso(y - 1, m, d) || same;
}

// ----------------------------------------------------------------- tables

/** CSV and its cousins. Quotes, line breaks inside quotes and the separator
 *  (comma, semicolon or tab) are worked out from the text. */
export function csvCells(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const head = clean.split(/\r?\n/).slice(0, 40).join("\n");
  const count = (c: string): number => head.split(c).length - 1;
  const sep = count("\t") > Math.max(count(","), count(";")) ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === "") { quoted = true; cur = ""; }
    else if (ch === sep) { row.push(cur.trim()); cur = ""; }
    else if (ch === "\n") { row.push(cur.trim()); rows.push(row); row = []; cur = ""; }
    else if (ch !== "\r") cur += ch;
  }
  row.push(cur.trim());
  rows.push(row);
  return rows.filter((r) => r.some((c) => c !== ""));
}

interface Cols { date: number; desc: number; amount: number; debit: number; credit: number; balance: number; kind: number }

/** Which column is which, from the bank's own headings. */
function headerCols(cells: string[]): Cols | null {
  const c = cells.map((x) => x.toLowerCase().replace(/\s+/g, " ").trim());
  const find = (re: RegExp, not?: RegExp): number => c.findIndex((x) => re.test(x) && !(not?.test(x) ?? false));
  const first = (...i: number[]): number => i.find((x) => x >= 0) ?? -1;
  const date = first(find(/transaction date|trans\.? date|txn date|tran date/), find(/\bdate\b/, /value|due/), find(/\bdate\b|\bdt\b/));
  const kind = find(/^(dr ?\/ ?cr|cr ?\/ ?dr|debit ?\/ ?credit|type|transaction type|txn type)\.?$/);
  const debit = find(/debit|withdrawal|money out|paid out|\bdr\b/, /credit|\bcr\b|date|card|count/);
  const credit = find(/credit|deposit|money in|paid in|\bcr\b/, /debit|\bdr\b|date|card|count|limit/);
  const balance = find(/balance/);
  const amount = first(find(/^(transaction )?amount\b/), find(/\bamount\b/, /debit|credit|withdrawal|deposit|balance/));
  const desc = first(
    find(/^description|description$|narration|particulars/),
    find(/payee|merchant|^name$|details|remarks/, /date|type|id|number/),
    find(/memo|narrative|transaction|reference/, /date|type|id|number|amount/),
  );
  if (date < 0) return null;
  const pair = debit >= 0 && credit >= 0 && debit !== credit;
  if (!pair && amount < 0) return null;
  return { date, desc, amount: pair ? -1 : amount, debit: pair ? debit : -1, credit: pair ? credit : -1, balance, kind };
}

interface RawRow {
  date: PrintedDate; description: string;
  /** Known money-out amount, or the printed one when the sign is still open. */
  cents: number; settled: boolean; balance: number | null; unsure: boolean;
}

const labelled = (text: string): { opening: boolean; closing: boolean } => ({
  opening: /\b(opening|previous|beginning|starting) balance\b|balance (brought|b\/) ?f|\bb\/f\b|balance forward/i.test(text),
  closing: /\b(closing|ending|new) balance\b|balance (carried|c\/) ?f|\bc\/f\b/i.test(text),
});

function tableRows(table: string[][], excelDates: boolean): { raw: RawRow[]; opening: number | null; closing: number | null; skipped: number; found: boolean } {
  let cols: Cols | null = null;
  let start = 0;
  for (let i = 0; i < Math.min(table.length, 60); i++) {
    const found = headerCols(table[i]!);
    if (found && (table[i]!.filter((x) => x.trim() !== "").length >= 2)) { cols = found; start = i + 1; break; }
  }
  if (!cols) return { raw: [], opening: null, closing: null, skipped: 0, found: false };
  const raw: RawRow[] = [];
  let opening: number | null = null;
  let closing: number | null = null;
  let skipped = 0;
  const balanceOnLine = (cells: string[]): number | null => {
    for (let i = cells.length - 1; i >= 0; i--) { const a = readAmount(cells[i]!); if (a && !printedDate(cells[i]!)) return a.mark === "DR" ? -Math.abs(a.cents) : a.cents; }
    return null;
  };
  for (const cells of [...table.slice(0, start - 1), ...table.slice(start)]) {
    const inTable = table.indexOf(cells) >= start;
    const joined = cells.join(" ");
    const label = labelled(joined);
    if (label.opening !== label.closing) {
      const v = balanceOnLine(cells);
      if (v !== null) { if (label.opening) opening ??= v; else closing = v; }
      continue;
    }
    if (!inTable) continue;
    let dateText = cells[cols.date] ?? "";
    if (excelDates && /^\d{5}(\.\d+)?$/.test(dateText)) dateText = excelDate(Number(dateText));
    const date = printedDate(dateText);
    if (!date) continue;
    const at = (i: number): { cents: number; mark: "CR" | "DR" | "" } | null => (i >= 0 ? readAmount(cells[i] ?? "") : null);
    let cents = 0;
    let settled = false;
    if (cols.debit >= 0) {
      const out = at(cols.debit);
      const inn = at(cols.credit);
      if (out && out.cents !== 0) cents = Math.abs(out.cents);
      else if (inn && inn.cents !== 0) cents = -Math.abs(inn.cents);
      settled = true;
    } else {
      const a = at(cols.amount);
      const kind = (cells[cols.kind] ?? "").trim();
      const mark = a?.mark || (/^(dr|debit|d|withdrawal)\b/i.test(kind) ? "DR" : /^(cr|credit|c|deposit)\b/i.test(kind) ? "CR" : "");
      if (a && a.cents !== 0) {
        if (mark) { cents = mark === "DR" ? Math.abs(a.cents) : -Math.abs(a.cents); settled = true; }
        else cents = a.cents;
      }
    }
    const description = (cols.desc >= 0 ? cells[cols.desc] ?? "" : cells.find((x, i) => i !== cols!.date && /[a-z]{2}/i.test(x)) ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const bal = at(cols.balance);
    if (cents === 0) { if (description && !bal) skipped++; continue; }
    raw.push({ date, description: description || "No description", cents, settled, balance: bal ? (bal.mark === "DR" ? -Math.abs(bal.cents) : bal.cents) : null, unsure: description === "" });
  }
  return { raw, opening, closing, skipped, found: true };
}

const excelDate = (serial: number): string => new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000).toISOString().slice(0, 10);

// ------------------------------------------------------- signs and balances

/** Turns raw rows into ledger rows: settles the date order, then lets the
 *  statement's own balances decide which way the signs go. */
function settle(
  format: StatementFormat, raw: RawRow[], opening: number | null, closing: number | null, skipped: number,
  period: { start: string; end: string }, opt: ReadOptions,
): ReadStatement {
  if (raw.length === 0) return { ...empty(format, "no-rows"), openingCents: opening, closingCents: closing, skipped, periodStart: period.start, periodEnd: period.end };
  const dayFirst = dayComesFirst(raw.map((r) => r.date), opt.dayFirst);
  const withDates = raw.map((r) => ({ ...r, iso: settleDate(r.date, dayFirst, period.end, opt.today) }));
  const rows = withDates.filter((r) => r.iso !== "");
  let signsOpen = rows.some((r) => !r.settled);
  let amounts = rows.map((r) => r.cents);
  let unsure = rows.map((r) => r.unsure);
  const flipped = rows.map((r) => (r.settled ? r.cents : -r.cents));

  // A running balance names every row: this one is the last one plus or minus it.
  const bal = rows.map((r) => r.balance);
  if (rows.length >= 2 && bal.every((b) => b !== null)) {
    const b = bal as number[];
    const dir = opt.isCard ? 1 : -1; // a card owes more, a bank holds less
    const score = (list: number[], newestFirst: boolean): boolean[] => list.map((a, i) => {
      const prev = newestFirst ? i + 1 : i - 1;
      return prev < 0 || prev >= list.length ? true : b[prev]! + dir * a === b[i]!;
    });
    const tries = [amounts, ...(signsOpen ? [flipped] : [])].flatMap((list) => [false, true].map((nf) => ({ list, nf, ok: score(list, nf) })));
    tries.sort((x, y) => y.ok.filter(Boolean).length - x.ok.filter(Boolean).length);
    const best = tries[0]!;
    if (best.ok.filter(Boolean).length > rows.length * 0.6) {
      amounts = best.list;
      signsOpen = false;
      unsure = unsure.map((u, i) => u || !best.ok[i]);
      const oldest = best.nf ? rows.length - 1 : 0;
      const newest = best.nf ? 0 : rows.length - 1;
      opening ??= b[oldest]! - dir * amounts[oldest]!;
      closing ??= b[newest]!;
    }
  } else if (signsOpen && opening !== null && closing !== null) {
    if (ties(amounts, opening, closing, opt.isCard)) signsOpen = false;
    else if (ties(flipped, opening, closing, opt.isCard)) { amounts = flipped; signsOpen = false; }
  }
  const dates = rows.map((r) => r.iso).sort();
  return {
    format, openingCents: opening, closingCents: closing, signsOpen, skipped: skipped + (withDates.length - rows.length), problem: "",
    periodStart: period.start || dates[0] || "", periodEnd: period.end || dates[dates.length - 1] || "",
    rows: rows.map((r, i) => ({ date: r.iso, description: r.description, amountCents: amounts[i]!, unsure: unsure[i]! })),
  };
}

const sum = (list: number[]): number => list.reduce((s, x) => s + x, 0);
const ties = (amounts: number[], opening: number, closing: number, isCard: boolean): boolean =>
  opening + (isCard ? 1 : -1) * sum(amounts) === closing;

/** The sum every import must pass: opening balance, plus and minus every
 *  row on the statement, is the closing balance. */
export function checkBalance(rows: { amountCents: number }[], opening: number | null, closing: number | null, isCard: boolean): { result: StatementCheck; computedCents: number | null; offCents: number } {
  if (opening === null || closing === null) return { result: "none", computedCents: null, offCents: 0 };
  const computedCents = opening + (isCard ? 1 : -1) * sum(rows.map((r) => r.amountCents));
  return { result: computedCents === closing ? "match" : "off", computedCents, offCents: closing - computedCents };
}

// ------------------------------------------------------------------- CSV

export function readCsv(text: string, opt: ReadOptions): ReadStatement {
  const t = tableRows(csvCells(text), false);
  if (!t.found) return empty("csv", "not-a-statement");
  return settle("csv", t.raw, t.opening, t.closing, t.skipped, { start: "", end: "" }, opt);
}

/** Some banks name a web page or a text table ".xls". */
function readHtmlTable(text: string, opt: ReadOptions): ReadStatement {
  const table = [...text.matchAll(/<tr[\s>][\s\S]*?<\/tr>/gi)].map((r) =>
    [...r[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => unescapeXml(c[1]!.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()));
  const t = tableRows(table, false);
  if (!t.found) return empty("xlsx", "not-a-statement");
  return settle("xlsx", t.raw, t.opening, t.closing, t.skipped, { start: "", end: "" }, opt);
}

// ----------------------------------------------------------------- Excel

function unescapeXml(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|lt|gt|amp|quot|apos|nbsp);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === "#") {
      const n = k[1] === "x" ? parseInt(k.slice(2), 16) : Number(k.slice(1));
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    }
    return ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[k] ?? "";
  });
}

/** An .xlsx workbook's sheets as plain cells. Only values are read: formulas,
 *  links and macros are never looked at. */
export async function xlsxSheets(bytes: Uint8Array): Promise<string[][][]> {
  const { unzipSync, strFromU8 } = await import("fflate");
  let total = 0;
  const files = unzipSync(bytes, {
    filter: (f) => {
      if (!/^xl\/(sharedStrings\.xml|worksheets\/[^/]+\.xml)$/i.test(f.name)) return false;
      total += f.originalSize;
      if (total > 60_000_000) throw new Error("That workbook is too large to read here.");
      return true;
    },
  });
  const strings: string[] = [];
  const shared = files["xl/sharedStrings.xml"];
  if (shared) {
    for (const si of strFromU8(shared).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)) {
      strings.push([...(si[1] ?? "").replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1]!)).join(""));
    }
  }
  const names = Object.keys(files).filter((n) => /worksheets\//i.test(n)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return names.map((name) => {
    const rows: string[][] = [];
    for (const r of strFromU8(files[name]!).matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[1]!.matchAll(/<c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = /\sr="([A-Z]+)\d+"/.exec(c[1]!)?.[1];
        const type = /\st="(\w+)"/.exec(c[1]!)?.[1] ?? "n";
        const inner = c[2] ?? "";
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const value = type === "s" ? strings[Number(v)] ?? ""
          : type === "inlineStr" ? [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1]!)).join("")
          : type === "e" ? "" : type === "n" && v !== undefined ? plainNumber(v) : unescapeXml(v ?? "");
        const col = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
        if (col > 200) continue;
        while (row.length < col) row.push("");
        row[col] = value.trim();
      }
      rows.push(row);
    }
    return rows;
  });
}
/** Excel stores 12.1 as 12.100000000000001 now and then. */
const plainNumber = (v: string): string => { const n = Number(v); return Number.isFinite(n) ? String(Number(n.toFixed(6))) : v; };

async function readXlsx(bytes: Uint8Array, opt: ReadOptions): Promise<ReadStatement> {
  let best = empty("xlsx", "not-a-statement");
  for (const sheet of await xlsxSheets(bytes)) {
    const t = tableRows(sheet, true);
    if (!t.found) continue;
    const r = settle("xlsx", t.raw, t.opening, t.closing, t.skipped, { start: "", end: "" }, opt);
    if (r.rows.length > best.rows.length || best.problem === "not-a-statement") best = r;
  }
  return best;
}

// --------------------------------------------------------------- OFX, QFX

export function readOfx(text: string, opt: ReadOptions): ReadStatement {
  const tag = (block: string, name: string): string => unescapeXml((new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block)?.[1] ?? "").trim());
  const day = (s: string): string => (/^\d{8}/.test(s) ? iso(Number(s.slice(0, 4)), Number(s.slice(4, 6)), Number(s.slice(6, 8))) : "");
  const rows: StatementRow[] = [];
  let skipped = 0;
  for (const m of text.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi)) {
    const date = day(tag(m[1]!, "DTPOSTED"));
    const amount = readAmount(tag(m[1]!, "TRNAMT"));
    const description = (tag(m[1]!, "NAME") || tag(m[1]!, "PAYEE") || tag(m[1]!, "MEMO")).replace(/\s+/g, " ").slice(0, 200);
    if (!date || !amount) { skipped++; continue; }
    if (amount.cents === 0) continue;
    // OFX fixes the sign: a minus is money out, for every bank.
    rows.push({ date, description: description || "No description", amountCents: -amount.cents, unsure: description === "" });
  }
  const ledger = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|<AVAILBAL>|$)/i.exec(text)?.[1] ?? "";
  const bal = readAmount(tag(ledger, "BALAMT"));
  const end = day(tag(ledger, "DTASOF")) || day(tag(text, "DTEND"));
  if (rows.length === 0 && !bal) return empty("ofx", "no-rows");
  return {
    format: "ofx", rows, openingCents: null, signsOpen: false, skipped, problem: "",
    closingCents: bal ? (opt.isCard ? -bal.cents : bal.cents) : null,
    periodStart: day(tag(text, "DTSTART")) || rows.map((r) => r.date).sort()[0] || "", periodEnd: end,
  };
}

// ------------------------------------------------------------------- PDF

/** A word or a run of words on a page, with where it stands. */
export interface PdfWord { text: string; x0: number; x1: number; y: number; page: number; size: number }
export interface PdfLine { cells: { text: string; x0: number; x1: number }[]; y: number; page: number; size: number }

/** Words on the same height become a line; a wide gap starts a new cell. */
export function pdfLines(words: PdfWord[]): PdfLine[] {
  const out: PdfLine[] = [];
  const sorted = words.filter((w) => w.text.trim() !== "").sort((a, b) => a.page - b.page || b.y - a.y || a.x0 - b.x0);
  let group: PdfWord[] = [];
  const flush = (): void => {
    if (group.length === 0) return;
    group.sort((a, b) => a.x0 - b.x0);
    const size = group[0]!.size || 10;
    const cells: PdfLine["cells"] = [];
    for (const w of group) {
      const last = cells[cells.length - 1];
      const gap = last ? w.x0 - last.x1 : Infinity;
      if (last && gap < size * 0.9) { last.text += (gap > size * 0.12 ? " " : "") + w.text; last.x1 = Math.max(last.x1, w.x1); }
      else cells.push({ text: w.text, x0: w.x0, x1: w.x1 });
    }
    out.push({ cells: cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, " ").trim() })), y: group[0]!.y, page: group[0]!.page, size });
    group = [];
  };
  for (const w of sorted) {
    const g = group[0];
    if (g && (g.page !== w.page || Math.abs(g.y - w.y) > Math.max(1.5, (g.size || 10) * 0.35))) flush();
    group.push(w);
  }
  flush();
  return out;
}

const lineText = (l: PdfLine): string => l.cells.map((c) => c.text).join("  ");

/** "Nov 27, 2026 through Dec 26, 2026", "11/27/26 - 12/26/26". */
function pdfPeriod(lines: PdfLine[], opt: ReadOptions): { start: string; end: string } {
  const D = String.raw`(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s,]*\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2}(?:, ?\d{4})?)`;
  const re = new RegExp(`(${D})\\s*(?:-|\u2013|\u2014|to|through|thru)\\s*(${D})`, "i");
  for (const l of lines.slice(0, 200)) {
    const m = re.exec(l.cells.map((c) => c.text).join(" "));
    if (!m) continue;
    const a = printedDate(m[1]!);
    const b = printedDate(m[2]!);
    if (!a || !b || b.y === null) continue;
    const dayFirst = dayComesFirst([a, b], opt.dayFirst);
    const end = settleDate(b, dayFirst, "", opt.today);
    const start = settleDate(a, dayFirst, end, opt.today);
    if (start && end && start <= end && Date.parse(end) - Date.parse(start) < 400 * 86_400_000) return { start, end };
  }
  for (const l of lines.slice(0, 200)) {
    const m = new RegExp(`(?:statement|closing) date:?\\s*(${D})`, "i").exec(l.cells.map((c) => c.text).join(" "));
    const p = m ? printedDate(m[1]!) : null;
    if (p && p.y !== null) return { start: "", end: settleDate(p, dayComesFirst([p], opt.dayFirst), "", opt.today) };
  }
  return { start: "", end: "" };
}

const mid = (c: { x0: number; x1: number }): number => (c.x0 + c.x1) / 2;
const hasDecimals = (t: string): boolean => /\d[.,]\d{2}(?!\d)/.test(t);

type PdfCol = "date" | "desc" | "debit" | "credit" | "amount" | "balance";
function pdfHeader(l: PdfLine): { col: PdfCol; x0: number; x1: number }[] | null {
  const cols: { col: PdfCol; x0: number; x1: number }[] = [];
  for (const c of l.cells) {
    const t = c.text.toLowerCase();
    if (/\d{2,}/.test(t) || t.length > 40) return null;
    const col: PdfCol | null = /balance/.test(t) ? "balance"
      : /(debit|withdrawal|paid out|money out)/.test(t) && !/credit|deposit/.test(t) ? "debit"
      : /(credit|deposit|paid in|money in)/.test(t) && !/debit|withdrawal|card/.test(t) ? "credit"
      : /amount/.test(t) ? "amount"
      : /description|narration|particulars|details|merchant|remarks/.test(t) ? "desc"
      : /\bdate\b|\bdt\b/.test(t) ? "date" : null;
    if (col) cols.push({ col, x0: c.x0, x1: c.x1 });
  }
  const has = (c: PdfCol): boolean => cols.some((x) => x.col === c);
  return cols.length >= 2 && (has("amount") || (has("debit") && has("credit"))) && (has("date") || has("desc")) ? cols : null;
}

/** Rows and balances from a PDF's printed text. */
export function readPdfLines(lines: PdfLine[], opt: ReadOptions): ReadStatement {
  if (lines.length === 0) return empty("pdf", "scanned");
  const period = pdfPeriod(lines, opt);
  let opening: number | null = null;
  let closing: number | null = null;
  let header: ReturnType<typeof pdfHeader> = null;
  let section: "out" | "in" | "" = "";
  let sawSection = false;
  let skipped = 0;
  const raw: RawRow[] = [];
  const bySection: ("out" | "in" | "")[] = [];
  let last: { line: PdfLine; extra: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const text = lineText(l);
    const h = pdfHeader(l);
    if (h) { header = h; last = null; continue; }

    const money = l.cells.map((c) => ({ c, a: hasDecimals(c.text) ? readAmount(c.text) : null })).filter((x): x is { c: typeof x.c; a: NonNullable<typeof x.a> } => x.a !== null);
    const label = labelled(text);
    if (label.opening || label.closing) {
      last = null;
      const signed = (a: { cents: number; mark: string }): number => (a.mark === (opt.isCard ? "CR" : "DR") ? -Math.abs(a.cents) : a.cents);
      // The amount stands in the same cell ("New balance $1,204.33"), in the
      // next one, or under its own heading on the next line.
      for (const which of ["opening", "closing"] as const) {
        if (!label[which]) continue;
        const at = l.cells.findIndex((c) => labelled(c.text)[which]);
        if (at < 0) continue;
        const cell = l.cells[at]!;
        const tail = /((?:[-(]\s*)?(?:[$\u20B9\u20AC\u00A3]|Rs\.?|INR)?\s*-?[\d][\d,]*\.\d{2}\)?(?:\s*(?:CR|DR))?)\s*$/i.exec(cell.text)?.[1];
        let got = tail ? readAmount(tail.trim()) : null;
        if (!got) {
          const right = money.filter((x) => x.c.x0 >= cell.x1 - 1).sort((a, b) => a.c.x0 - b.c.x0);
          const other = l.cells.findIndex((c, j) => j > at && (labelled(c.text).opening || labelled(c.text).closing));
          const before = other > at ? right.filter((x) => x.c.x0 < l.cells[other]!.x0) : right;
          got = (before[before.length - 1] ?? null)?.a ?? null;
        }
        if (!got) {
          const next = lines[i + 1];
          if (next && next.page === l.page) {
            const under = next.cells.filter((c) => hasDecimals(c.text) && readAmount(c.text)).sort((a, b) => Math.abs(mid(a) - mid(cell)) - Math.abs(mid(b) - mid(cell)))[0];
            if (under && Math.abs(mid(under) - mid(cell)) < 60) got = readAmount(under.text);
          }
        }
        if (got) { if (which === "opening") opening ??= signed(got); else closing ??= signed(got); }
      }
      continue;
    }

    const date = printedDate(l.cells[0]?.text ?? "");
    if (!date) {
      if (money.length === 0 && l.cells.length <= 2 && text.length < 70) {
        const inn = /deposits?|credits|money in|payments? (and|&|,)|payments? received|additions/i.test(text);
        const out = /withdrawals?|debits|purchases|checks paid|money out|fees|charges|subtractions/i.test(text);
        if (inn !== out) { section = inn ? "in" : "out"; sawSection = true; last = null; continue; }
      }
      // A long description runs on to the next line or two.
      if (last && money.length === 0 && last.extra < 2 && l.page === last.line.page && last.line.y - l.y < last.line.size * 1.9 * (last.extra + 1)
        && l.cells.length === 1 && l.cells[0]!.x0 > last.line.cells[0]!.x1 - 2 && !/\b(total|page|continued)\b/i.test(text)) {
        const r = raw[raw.length - 1]!;
        r.description = `${r.description} ${text}`.slice(0, 200);
        last.extra++;
      } else last = null;
      continue;
    }

    // What follows the date in the same cell, minus a second (posting) date.
    let rest = date.rest.trim();
    let from = 1;
    if (!rest && l.cells[1]) {
      const second = printedDate(l.cells[1].text);
      if (second && !(hasDecimals(l.cells[1].text) && readAmount(l.cells[1].text))) { rest = second.rest.trim(); from = 2; }
    } else {
      const second = printedDate(rest);
      if (second) rest = second.rest.trim();
    }
    let amounts = money.filter((x) => l.cells.indexOf(x.c) >= from);
    let words = l.cells.slice(from).filter((c) => !amounts.some((x) => x.c === c)).map((c) => c.text);
    if (amounts.length === 0) {
      // One wide cell holding everything: "Corner Shop 12.00".
      const lastCell = l.cells[l.cells.length - 1]!;
      const m = /^(.*\S)\s+(\(?-?\s?[$\u20B9\u20AC\u00A3]?\s?-?\d[\d,]*\.\d{2}\)?(?:\s?(?:CR|DR))?)$/i.exec(lastCell === l.cells[0] ? rest : lastCell.text);
      const a = m ? readAmount(m[2]!) : null;
      if (m && a) {
        amounts = [{ c: { ...lastCell, x0: lastCell.x1 - 1 }, a }];
        if (lastCell === l.cells[0]) rest = m[1]!; else words = [...words.slice(0, -1), m[1]!];
      }
    }
    if (amounts.length === 0) { last = null; continue; }
    const description = [rest, ...words].join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
    if (/^(total|subtotal)\b/i.test(description)) { last = null; continue; }

    let balance: number | null = null;
    let debit: number | null = null;
    let credit: number | null = null;
    let plain: { cents: number; mark: string } | null = null;
    let unsure = description === "";
    const moneyCols = (header ?? []).filter((x) => x.col !== "date" && x.col !== "desc");
    if (moneyCols.length >= 2) {
      for (const { c, a } of amounts) {
        const near = [...moneyCols].sort((p, q) => Math.min(Math.abs(p.x1 - c.x1), Math.abs(mid(p) - mid(c))) - Math.min(Math.abs(q.x1 - c.x1), Math.abs(mid(q) - mid(c))))[0]!;
        if (near.col === "balance") balance = a.mark === "DR" ? -Math.abs(a.cents) : a.cents;
        else if (near.col === "debit") debit = Math.abs(a.cents);
        else if (near.col === "credit") credit = Math.abs(a.cents);
        else plain = a;
      }
    } else {
      plain = amounts[0]!.a;
      if (amounts.length === 2) balance = amounts[1]!.a.mark === "DR" ? -Math.abs(amounts[1]!.a.cents) : amounts[1]!.a.cents;
      else if (amounts.length > 2) { unsure = true; plain = amounts[amounts.length - 2]!.a; }
    }
    let cents = 0;
    let settled = false;
    if (debit) { cents = debit; settled = true; }
    else if (credit) { cents = -credit; settled = true; }
    else if (plain && plain.mark) { cents = plain.mark === "DR" ? Math.abs(plain.cents) : -Math.abs(plain.cents); settled = true; }
    else if (plain) cents = plain.cents;
    if (cents === 0) { if (balance === null) skipped++; last = null; continue; }
    raw.push({ date, description: description || "No description", cents, settled, balance, unsure });
    bySection.push(section);
    last = { line: l, extra: 0 };
  }

  // Under headings such as "Deposits" and "Withdrawals" both are often
  // printed without a sign. Use the headings when that makes the sums right,
  // or when no row carries a sign of its own.
  if (sawSection && raw.some((r) => !r.settled) && !raw.some((r) => r.balance !== null)) {
    const headed = raw.map((r, i) => (r.settled || !bySection[i] ? r.cents : bySection[i] === "out" ? Math.abs(r.cents) : -Math.abs(r.cents)));
    const right = opening !== null && closing !== null && ties(headed, opening, closing, opt.isCard);
    if (right || (raw.every((r) => r.cents > 0) && raw.every((_, i) => bySection[i] !== ""))) {
      raw.forEach((r, i) => { r.cents = headed[i]!; r.settled = true; });
    }
  }
  return settle("pdf", raw, opening, closing, skipped, period, opt);
}

/** The printed words of a PDF. Throws nothing for a protected file: the
 *  problem comes back instead, so the page can ask for the password. */
export async function pdfWords(bytes: Uint8Array, password?: string): Promise<{ words: PdfWord[]; problem: "" | "password" | "wrong-password" | "scanned" }> {
  const { getDocument } = await import("unpdf/pdfjs");
  const task = getDocument({ data: bytes.slice(), password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 } as Parameters<typeof getDocument>[0]);
  try {
    const doc = await task.promise;
    const words: PdfWord[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 100); p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      for (const it of content.items) {
        if (!("str" in it) || it.str.trim() === "") continue;
        const t = it.transform as number[];
        words.push({ text: it.str, x0: t[4]!, x1: t[4]! + it.width, y: t[5]!, page: p, size: Math.hypot(t[2]!, t[3]!) || it.height || 10 });
      }
    }
    return { words, problem: words.length < 5 ? "scanned" : "" };
  } catch (e) {
    const err = e as { name?: string; code?: number };
    if (err.name === "PasswordException") return { words: [], problem: err.code === 2 ? "wrong-password" : "password" };
    throw new Error("That PDF is damaged or isn't a real PDF. Try downloading it again.");
  } finally {
    await task.destroy();
  }
}

// ------------------------------------------------------------ any file

/** Opens any statement file and reads it. The kind is decided by what is in
 *  the file, not by its name. */
export async function readStatementFile(bytes: Uint8Array, opt: ReadOptions): Promise<ReadStatement> {
  const starts = (...b: number[]): boolean => b.every((x, i) => bytes[i] === x);
  if (starts(0x25, 0x50, 0x44, 0x46)) {
    const { words, problem } = await pdfWords(bytes, opt.password);
    return problem ? empty("pdf", problem) : readPdfLines(pdfLines(words), opt);
  }
  if (starts(0x50, 0x4b)) return readXlsx(bytes, opt);
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return empty("xlsx", "old-excel");
  if (isPicture(bytes)) return empty("pdf", "scanned");
  const text = decodeText(bytes);
  if (/<OFX>/i.test(text)) return readOfx(text, opt);
  if (/<table[\s>]/i.test(text)) return readHtmlTable(text, opt);
  return readCsv(text, opt);
}
const isPicture = (b: Uint8Array): boolean =>
  (b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || String.fromCharCode(...b.slice(4, 8)) === "ftyp" || String.fromCharCode(...b.slice(8, 12)) === "WEBP";

export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le" as "utf-8").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be" as "utf-8").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("windows-1252").decode(bytes); }
}

/** A payslip's printed lines as "label<tab>amount". Payslips print this
 *  paycheck beside the year so far, often two tables side by side: only this
 *  paycheck's amount is taken, found by its column heading. */
export function payslipLines(lines: PdfLine[]): string[] {
  const out: string[] = [];
  let now: { x0: number; x1: number }[] = [];
  let year: { x0: number; x1: number }[] = [];
  const away = (c: { x0: number; x1: number }, list: { x0: number; x1: number }[]): number =>
    Math.min(Infinity, ...list.map((h) => Math.min(Math.abs(h.x1 - c.x1), Math.abs(mid(h) - mid(c)))));
  for (const l of lines) {
    const yearHead = l.cells.filter((c) => /\bytd\b|year[- ]to[- ]date/i.test(c.text) && !/\d/.test(c.text));
    const nowHead = l.cells.filter((c) => /^(current|this (period|paycheck|pay)|current (amount|period|pay)|amount)$/i.test(c.text.trim()));
    if (yearHead.length > 0 || nowHead.length > 0) { year = yearHead; now = nowHead; continue; }
    let label = "";
    let amounts: { c: { x0: number; x1: number }; text: string }[] = [];
    const flush = (): void => {
      if (label && amounts.length > 0) {
        const mine = now.length > 0 ? amounts.filter((a) => away(a.c, now) <= away(a.c, year)).sort((a, b) => away(a.c, now) - away(b.c, now))
          : year.length > 0 ? amounts.filter((a) => away(a.c, year) > 25).reverse() : amounts;
        if (mine[0]) out.push(`${label}\t${mine[0].text}`);
      }
      label = "";
      amounts = [];
    };
    for (const c of l.cells) {
      if (hasDecimals(c.text) && readAmount(c.text)) amounts.push({ c, text: c.text });
      else {
        if (amounts.length > 0) flush();
        const m = /^(.*[A-Za-z)].*?)\s+(-?[$\u20B9]?\s?-?\d[\d,]*\.\d{2})$/.exec(c.text);
        if (m) { label = `${label} ${m[1]!}`.trim(); amounts.push({ c, text: m[2]! }); }
        else label = `${label} ${c.text}`.trim();
      }
    }
    flush();
  }
  return out;
}

/** The text of a payslip, one line each, for the payslip reader. */
export async function payslipText(bytes: Uint8Array, password?: string): Promise<{ text: string; problem: StatementProblem }> {
  if (bytes[0] === 0x25 && bytes[1] === 0x50) {
    const { words, problem } = await pdfWords(bytes, password);
    return { problem, text: payslipLines(pdfLines(words)).join("\n") };
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return { problem: "", text: ((await xlsxSheets(bytes))[0] ?? []).map((r) => r.filter((c) => c !== "").join("\t")).join("\n") };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return { problem: "old-excel", text: "" };
  if (isPicture(bytes)) return { problem: "scanned", text: "" };
  return { problem: "", text: decodeText(bytes) };
}

// ------------------------------------------------------- already in the books

export interface BookedTxn { txnId: string; date: string; amountCents: number; text: string }

/** Which rows are already here from the bank feed or an earlier import. Each
 *  booked purchase can answer for one row only, so two equal coffees on one
 *  day are two purchases. */
export function matchBooked(rows: { date: string; description: string; amountCents: number }[], booked: BookedTxn[]): string[] {
  const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const used = new Set<string>();
  const byAmount = new Map<number, BookedTxn[]>();
  for (const t of booked) byAmount.set(t.amountCents, [...(byAmount.get(t.amountCents) ?? []), t]);
  return rows.map((r) => {
    const b = norm(r.description);
    let best: { id: string; score: number } | null = null;
    for (const t of byAmount.get(r.amountCents) ?? []) {
      if (used.has(t.txnId)) continue;
      const days = Math.abs(Math.round((Date.parse(t.date) - Date.parse(r.date)) / 86_400_000));
      if (days > 3) continue;
      const alike = t.text.split("\n").map(norm).some((a) => a !== "" && b !== "" && (a.includes(b.slice(0, 12)) || b.includes(a.slice(0, 12)) || a.split(" ").some((w) => w.length > 3 && b.split(" ").includes(w))));
      if (!alike) continue;
      if (!best || days < best.score) best = { id: t.txnId, score: days };
    }
    if (best) used.add(best.id);
    return best?.id ?? "";
  });
}
