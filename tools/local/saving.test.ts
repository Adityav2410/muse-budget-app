// Saving, end to end: the app's real actions, a throw-away database and an
// in-memory sheet. Run with: LOCAL_SAVE=1 tools/local/run.sh bun test tools/local
import { beforeAll, describe, expect, test } from "bun:test";
import { makeHarness } from "./harness";

const appDir = process.env.LOCAL_APP_DIR!;
type H = Awaited<ReturnType<typeof makeHarness>>;
let h: H;

async function drain(x: H) {
  for (let i = 0; i < 20; i++) {
    await x.run("drainWrites");
    const { sync } = await x.run("getData");
    if (sync.pending === 0) return sync;
  }
  return (await x.run("getData")).sync;
}
const tab = (x: H, name: string) => [...x.sheets.books.values()][0]!.tabs.find((t) => t.title === name)!.rows;
const find = (x: H, name: string, text: string) => tab(x, name).filter((r) => r.some((c) => String(c).includes(text)));

beforeAll(async () => {
  h = await makeHarness(appDir);
  await h.run("createWorkbook", { name: "Made-up budget" });
});

describe("a new household", () => {
  test("setup makes one workbook with every tab, and running it again makes no second one", async () => {
    expect(h.sheets.books.size).toBe(1);
    await h.run("createWorkbook", { name: "Made-up budget" });
    expect(h.sheets.books.size).toBe(1);
    expect((await h.run("getBootstrap")).configured).toBe(true);
  });
  test("a stranger cannot read or change anything", async () => {
    await expect(h.run("getData", {}, null)).rejects.toThrow(/private/i);
    const readOnly = { source: "peer", role: "view", name: "Guest" };
    await expect(h.run("saveSetting", { key: "budget_mode", value: "simple" }, readOnly)).rejects.toThrow();
  });
});

describe("everyday saving", () => {
  let catId = ""; let acct = ""; let txn = "";
  test("an account, a category and a purchase all reach the sheet", async () => {
    await h.run("createManualAccount", { name: "Everyday card", kind: "bank", country: "US", currency: "USD", cents: 100_000, showInBudget: true, asOf: "2026-12-01", owner: "Alex" });
    await drain(h);
    acct = (await h.run("getData")).accounts.find((a: { name: string }) => a.name === "Everyday card").accountId;
    await h.run("saveCategory", { name: "Bakery", kind: "everyday", monthlyCents: 4_000 });
    await drain(h);
    catId = (await h.run("getData")).categories.find((c: { name: string }) => c.name === "Bakery").categoryId;
    await h.run("addTransaction", { date: "2026-12-05", merchant: "Corner Bakery", amountCents: 1_250, direction: "spent", accountId: acct, categoryId: catId });
    const s = await drain(h);
    expect(s.pending + s.failed).toBe(0);
    expect(find(h, "CATEGORIES", "Bakery").length).toBe(1);
    expect(find(h, "Transactions", "Corner Bakery").length).toBe(1);
    txn = (await h.run("getData")).transactions.find((t: { merchant: string }) => t.merchant === "Corner Bakery").txnId;
  });

  test("a full refresh right after a change keeps the change", async () => {
    await h.run("setTxnNote", { txnId: txn, note: "for the party" });
    await h.run("refreshData");
    expect((await h.run("getData")).transactions.find((t: { txnId: string }) => t.txnId === txn).note).toBe("for the party");
    expect(find(h, "Transactions", "for the party").length).toBe(1);
  });

  test("undo puts the old note back in the sheet too", async () => {
    const r = await h.run("setTxnNote", { txnId: txn, note: "second note" });
    await drain(h);
    await h.run("undo", { actionId: r.actionId });
    await drain(h);
    expect(find(h, "Transactions", "second note").length).toBe(0);
    expect(find(h, "Transactions", "for the party").length).toBe(1);
  });

  test("nothing is lost, doubled or hidden while Sheets is unreachable", async () => {
    const before = find(h, "Transactions", "Night Market").length;
    await h.run("addTransaction", { date: "2026-12-06", merchant: "Night Market", amountCents: 900, direction: "spent", accountId: acct, categoryId: catId });
    h.sheets.down = true;
    await h.run("drainWrites").catch(() => undefined);
    const waiting = (await h.run("getData")).sync;
    expect(waiting.pending + waiting.failed).toBeGreaterThan(0);
    await h.run("refreshData").catch(() => undefined);
    expect((await h.run("getData")).transactions.some((t: { merchant: string }) => t.merchant === "Night Market")).toBe(true);
    h.sheets.down = false;
    for (const w of (await h.run("getData")).sync.items) await h.run("retryWrite", { writeId: w.writeId });
    await drain(h);
    expect(find(h, "Transactions", "Night Market").length).toBe(before + 1);
  });

  test("a change made in a tap still works while Sheets is unreachable", async () => {
    h.sheets.down = true;
    let error = "";
    await h.run("setTxnNote", { txnId: txn, note: "written offline" }).catch((e: Error) => { error = e.message; });
    h.sheets.down = false;
    expect(error).toBe("");
    await drain(h);
    expect(find(h, "Transactions", "written offline").length).toBe(1);
  });

  test("text that looks like a formula stays text", async () => {
    await h.run("setTxnNote", { txnId: txn, note: "=IMPORTXML(1)" });
    await drain(h);
    expect(find(h, "Transactions", "=IMPORTXML(1)").length).toBe(1);
  });
});
