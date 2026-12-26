// An in-memory Google Sheet with the few calls the app makes. Everything in
// it is made up and gone when the process ends.
type Cell = string | number;
interface Tab { title: string; sheetId: number; rows: Cell[][] }
interface Book { title: string; tabs: Tab[] }

const colIndex = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export function parseRange(range: string) {
  const bang = range.lastIndexOf("!");
  const rawTab = bang >= 0 ? range.slice(0, bang) : range;
  const a1 = bang >= 0 ? range.slice(bang + 1) : "";
  const tab = rawTab.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
  const [from = "", to] = a1.split(":");
  const p = (s: string) => /^([A-Z]*)(\d*)$/.exec(s)!;
  const [, c1 = "", r1 = ""] = a1 ? p(from) : ["", "", ""];
  const [, c2 = "", r2 = ""] = a1 ? p(to ?? from) : ["", "", ""];
  return {
    tab,
    c1: c1 ? colIndex(c1) : 0, r1: r1 ? Number(r1) - 1 : 0,
    c2: c2 ? colIndex(c2) : Infinity, r2: r2 ? Number(r2) - 1 : Infinity,
  };
}

export class FakeSheets {
  books = new Map<string, Book>();
  /** Every call, for tests that count writes. */
  log: { call: string; ranges: string[] }[] = [];
  /** Set to make the next calls fail, as when Sheets is unreachable. */
  down = false;
  private nextId = 1;

  private book(id: string): Book {
    const b = this.books.get(id);
    if (!b) throw new Error("Google Sheets call failed: Requested entity was not found.");
    return b;
  }
  private tab(id: string, title: string): Tab {
    const t = this.book(id).tabs.find((x) => x.title === title);
    if (!t) throw new Error(`Google Sheets call failed: Unable to parse range: ${title}`);
    return t;
  }
  private read(id: string, range: string): string[][] {
    const r = parseRange(range);
    const rows = this.tab(id, r.tab).rows.slice(r.r1, r.r2 === Infinity ? undefined : r.r2 + 1)
      .map((row) => row.slice(r.c1, r.c2 === Infinity ? undefined : r.c2 + 1).map((c) => (c == null ? "" : String(c))));
    for (const row of rows) while (row.length && row[row.length - 1] === "") row.pop();
    while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
    return rows;
  }
  private write(id: string, range: string, values: Cell[][]) {
    const r = parseRange(range);
    const t = this.tab(id, r.tab);
    values.forEach((row, i) => {
      const y = r.r1 + i;
      while (t.rows.length <= y) t.rows.push([]);
      const target = t.rows[y]!;
      row.forEach((v, j) => {
        while (target.length <= r.c1 + j) target.push("");
        target[r.c1 + j] = v;
      });
    });
  }
  private addTab(b: Book, title: string, rows: Cell[][] = []): number {
    if (b.tabs.some((t) => t.title === title)) throw new Error(`Google Sheets call failed: A sheet with the name "${title}" already exists.`);
    const sheetId = this.nextId++;
    b.tabs.push({ title, sheetId, rows });
    return sheetId;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async call(name: string, a: any): Promise<any> {
    if (this.down) throw new Error("Google Sheets call failed: the service is unavailable.");
    this.log.push({ call: name, ranges: a.range ? [a.range] : a.ranges ?? a.data?.map((d: { range: string }) => d.range) ?? [] });
    switch (name) {
      case "readSheetValues": return { values: this.read(a.spreadsheetId, a.range) };
      case "batchGetSheetValues": return { valueRanges: a.ranges.map((range: string) => ({ range, values: this.read(a.spreadsheetId, range) })) };
      case "updateSheetValues": this.write(a.spreadsheetId, a.range, a.values); return { ok: true };
      case "batchUpdateSheetValues": for (const d of a.data) this.write(a.spreadsheetId, d.range, d.values); return { ok: true };
      case "appendSheetValues": {
        const t = this.tab(a.spreadsheetId, parseRange(a.range).tab);
        while (t.rows.length && t.rows[t.rows.length - 1]!.every((c) => c === "")) t.rows.pop();
        t.rows.push(...a.values.map((r: Cell[]) => [...r]));
        return { ok: true };
      }
      case "clearSheetValues": {
        const r = parseRange(a.range);
        const t = this.tab(a.spreadsheetId, r.tab);
        t.rows.forEach((row, y) => { if (y >= r.r1 && y <= r.r2) row.forEach((_c, x) => { if (x >= r.c1 && x <= r.c2) row[x] = ""; }); });
        return { ok: true };
      }
      case "readSpreadsheetMeta": { const b = this.book(a.spreadsheetId); return { title: b.title, sheets: b.tabs.map(({ title, sheetId }) => ({ title, sheetId })) }; }
      case "createSheet": return { sheetId: this.addTab(this.book(a.spreadsheetId), a.title) };
      case "duplicateSheet": {
        const b = this.book(a.spreadsheetId);
        const src = b.tabs.find((t) => t.sheetId === a.sourceSheetId);
        if (!src) throw new Error("Google Sheets call failed: no such sheet.");
        this.addTab(b, a.newTitle, src.rows.map((r) => [...r]));
        return { ok: true };
      }
      case "deleteSheet": { const b = this.book(a.spreadsheetId); b.tabs = b.tabs.filter((t) => t.sheetId !== a.sheetId); return { ok: true }; }
      case "createSpreadsheet": {
        const spreadsheetId = `local-made-up-workbook-${String(this.nextId++).padStart(4, "0")}`;
        this.books.set(spreadsheetId, { title: a.title, tabs: [{ title: "Sheet1", sheetId: 0, rows: [] }] });
        return { spreadsheetId };
      }
      case "applySpreadsheetRequests": {
        const b = this.book(a.spreadsheetId);
        for (const q of a.requests) {
          if (q.addSheet) this.addTab(b, q.addSheet.properties.title);
          else if (q.deleteSheet) b.tabs = b.tabs.filter((t) => t.sheetId !== q.deleteSheet.sheetId);
          else if (q.updateSheetProperties) {
            const p = q.updateSheetProperties.properties;
            const t = b.tabs.find((x) => x.sheetId === p.sheetId);
            if (t && p.title) t.title = p.title;
          }
        }
        return { ok: true };
      }
      case "fetchFxRate": return { rate: a.base === "USD" && a.symbol === "INR" ? 90 : a.base === "INR" && a.symbol === "USD" ? 1 / 90 : 1.1, date: a.date || "2026-12-23" };
      case "fetchFxCurrencies": return { currencies: [{ code: "EUR", name: "Euro" }, { code: "INR", name: "Indian Rupee" }, { code: "USD", name: "US Dollar" }] };
      default: throw new Error(`fake sheets: unknown call ${name}`);
    }
  }
}
