// Reading statements: made-up files only, one for each layout people meet.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pdfWords } from "../../server/src/pdf";
import { checkBalance, csvCells, matchBooked, payslipText as payslipWith, readAmount, readStatementFile as readWith, type ReadOptions } from "./statement";

const readStatementFile = (bytes: Uint8Array, opt: ReadOptions) => readWith(bytes, opt, pdfWords);
const payslipText = (bytes: Uint8Array) => payslipWith(bytes, pdfWords);
const dir = process.env.LOCAL_APP_DIR ? join(process.env.LOCAL_APP_DIR, "tools/local/fixtures") : join(import.meta.dir, "../../../tools/local/fixtures");
const file = (name: string): Uint8Array => new Uint8Array(readFileSync(join(dir, name)));
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const bank: ReadOptions = { today: "2026-12-26", isCard: false, dayFirst: false };
const card: ReadOptions = { today: "2027-01-20", isCard: true, dayFirst: false };
const brief = (r: { rows: { date: string; description: string; amountCents: number }[] }) => r.rows.map((x) => [x.date, x.description, x.amountCents]);

describe("amounts", () => {
  test("every way a bank writes one", () => {
    const cases: [string, number, string][] = [["1,234.50", 123450, ""], ["(12.00)", -1200, ""], ["-$5.25", -525, ""], ["$-5.25", -525, ""], ["\u20B91,20,000.00 Cr", 12000000, "CR"],
      ["45.00DR", 4500, "DR"], ["1.234,56", 123456, ""], ["12,50", 1250, ""], ["100", 10000, ""], ["\u221212.00", -1200, ""], ["2,16,000", 21600000, ""], ["1,234", 123400, ""], ["12.00-", -1200, ""]];
    for (const [raw, cents, mark] of cases) expect([raw, readAmount(raw)]).toEqual([raw, { cents, mark: mark as "" }]);
    for (const raw of ["", "Corner Shop 12", "12/05", "12-05-2026", "#REF!"]) expect(readAmount(raw)).toBeNull();
  });
});

describe("CSV", () => {
  test("debit and credit columns, a quoted comma and a line break inside quotes", async () => {
    const r = await readStatementFile(text('Date,Description,Debit,Credit\n12/05/2026,"Shop, Corner",12.00,\n12/06/2026,"Pay\nroll",,"1,000.00"\n'), bank);
    expect(brief(r)).toEqual([["2026-12-05", "Shop, Corner", 1200], ["2026-12-06", "Pay roll", -100000]]);
    expect(r.signsOpen).toBe(false);
  });
  test("one amount column with nothing to check it against leaves the signs open", async () => {
    const r = await readStatementFile(text("Date,Description,Amount\n12/05/2026,Shop,-12.00\n12/06/2026,Pay,1000.00\n"), bank);
    expect(r.signsOpen).toBe(true);
    expect(r.rows[0]!.amountCents).toBe(-1200);
  });
  test("a running balance settles the signs, newest row first", async () => {
    const r = await readStatementFile(text("Date,Description,Amount,Balance\n12/06/2026,Pay,1000.00,1988.00\n12/05/2026,Shop,-12.00,988.00\n"), bank);
    expect(brief(r)).toEqual([["2026-12-06", "Pay", -100000], ["2026-12-05", "Shop", 1200]]);
    expect([r.openingCents, r.closingCents, r.signsOpen]).toEqual([100000, 198800, false]);
  });
  test("semicolons, tabs and decimal commas", async () => {
    expect(brief(await readStatementFile(text("Date;Description;Amount\n2026-12-05;Bakery;3,50\n"), bank))).toEqual([["2026-12-05", "Bakery", 350]]);
    expect(csvCells("a\tb,c\n1\t2")).toEqual([["a", "b,c"], ["1", "2"]]);
  });
  test("one date over 12 decides the day-month order for the whole file", async () => {
    const r = await readStatementFile(text("Date,Description,Amount\n03/12/2026,A,1.00\n25/12/2026,B,2.00\n"), bank);
    expect(r.rows.map((x) => x.date)).toEqual(["2026-12-03", "2026-12-25"]);
  });
  test("a Dr/Cr column", async () => {
    const r = await readStatementFile(text("Txn Date,Particulars,Amount,Dr/Cr\n03-Dec-2026,Tea,20.00,DR\n04-Dec-2026,Salary,500.00,CR\n"), bank);
    expect(r.rows.map((x) => x.amountCents)).toEqual([2000, -50000]);
  });
  test("a file that is no statement says so", async () => {
    expect((await readStatementFile(text("Name,Phone\nAlex,555\n"), bank)).problem).toBe("not-a-statement");
  });
});

describe("OFX", () => {
  const ofx = "OFXHEADER:100\n<OFX><BANKTRANLIST><DTSTART>20261201<DTEND>20261226\n<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261205[-8:PST]<TRNAMT>-12.00<FITID>1<NAME>Shop &amp; Co</STMTTRN>\n<STMTTRN><DTPOSTED>20261206<TRNAMT>1000.00<NAME>Pay</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>1988.00<DTASOF>20261226</LEDGERBAL></OFX>";
  test("money out is always the minus", async () => {
    const r = await readStatementFile(text(ofx), bank);
    expect(brief(r)).toEqual([["2026-12-05", "Shop & Co", 1200], ["2026-12-06", "Pay", -100000]]);
    expect([r.closingCents, r.periodStart, r.periodEnd]).toEqual([198800, "2026-12-01", "2026-12-26"]);
  });
});

describe("Excel", () => {
  test("bank rows above the headings, real dates, and a balance to check", async () => {
    const r = await readStatementFile(file("bank.xlsx"), bank);
    expect(brief(r)).toEqual([["2026-12-09", "Corner Shop & Sons", 4525], ["2026-12-04", "Refund", -10000]]);
    expect([r.openingCents, r.closingCents]).toEqual([90000, 95475]);
  });
  test("the old format is named, not guessed at", async () => {
    expect((await readStatementFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), bank)).problem).toBe("old-excel");
  });
});

describe("PDF", () => {
  test("a bank statement that prints deposits and withdrawals without signs", async () => {
    const r = await readStatementFile(file("bank.pdf"), bank);
    expect(brief(r)).toEqual([["2026-12-01", "Paper Company Payroll", -250000], ["2026-12-26", "Interest Payment", -1240],
      ["2026-12-02", "Oak Street Rent", 130000], ["2026-12-09", "Corner Shop", 4525], ["2026-12-20", "Corner Shop", 1500]]);
    expect([r.periodStart, r.periodEnd, r.signsOpen]).toEqual(["2026-11-27", "2026-12-26", false]);
    expect(checkBalance(r.rows, r.openingCents, r.closingCents, false).result).toBe("match");
  });
  test("a card statement over New Year, with two dates on each row", async () => {
    const r = await readStatementFile(file("card.pdf"), card);
    expect(brief(r)).toEqual([["2026-12-20", "Payment - thank you", -31000], ["2026-12-22", "Garden Center", 8410], ["2027-01-03", "Bus Pass", 6000], ["2027-01-09", "Noodle House", 2345]]);
    expect(checkBalance(r.rows, r.openingCents, r.closingCents, true).result).toBe("match");
  });
  test("a missing row is caught by the balance", async () => {
    const r = await readStatementFile(file("card-row-missing.pdf"), card);
    expect(checkBalance(r.rows, r.openingCents, r.closingCents, true)).toEqual({ result: "off", computedCents: 14410, offCents: 2345 });
  });
  test("an Indian statement: day first, lakh commas, three amount columns, a wrapped description", async () => {
    const r = await readStatementFile(file("india.pdf"), { ...bank, dayFirst: true });
    expect(brief(r)).toEqual([["2026-11-02", "UPI-TEA STALL-PAYMENT FROM PHONE", 12000], ["2026-11-05", "SALARY NOVEMBER", -15000000],
      ["2026-11-07", "HOME LOAN EMI", 4250050], ["2026-11-11", "SCHOOL FEES", 1800000]]);
    expect([r.openingCents, r.closingCents]).toEqual([12500000, 21437950]);
    expect(r.rows.some((x) => x.unsure)).toBe(false);
  });
  test("a scan is named as one, and a locked file asks for its password", async () => {
    expect((await readStatementFile(file("picture.pdf"), bank)).problem).toBe("scanned");
    expect((await readStatementFile(file("locked.pdf"), bank)).problem).toBe("password");
    expect((await readStatementFile(file("locked.pdf"), { ...bank, password: "wrong" })).problem).toBe("wrong-password");
    expect((await readStatementFile(file("locked.pdf"), { ...bank, password: "made-up" })).rows.length).toBe(5);
  });
  test("a payslip gives this paycheck's amounts, not the year so far, from two tables side by side", async () => {
    expect((await payslipText(file("payslip.pdf"))).text.split("\n")).toEqual(["Regular\t2,160.00", "401(k)\t150.00", "Bonus\t100.00", "Federal tax\t210.00", "Gross pay\t2,260.00", "Net pay\t1,900.00"]);
  });
});

describe("already in the books", () => {
  test("one booked purchase answers for one row only", () => {
    const rows = [{ date: "2026-12-05", description: "CORNER COFFEE 123", amountCents: 450 }, { date: "2026-12-05", description: "CORNER COFFEE 123", amountCents: 450 }, { date: "2026-12-05", description: "Bookshop", amountCents: 450 }];
    expect(matchBooked(rows, [{ txnId: "a", date: "2026-12-06", amountCents: 450, text: "Corner Coffee" }])).toEqual(["a", "", ""]);
  });
});
