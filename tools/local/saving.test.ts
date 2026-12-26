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
  test("starts with no invented income or budget", async () => {
    const d = await h.run("getData");
    const sum = (rows: { planned?: number; monthly?: number }[]) => rows.reduce((n, r) => n + (r.planned ?? r.monthly ?? 0), 0);
    expect(sum(d.incomeLines)).toBe(0);
    expect(sum(d.planLines)).toBe(0);
    expect(d.transactions.length).toBe(0);
  });
  test("setup stays short: few Google calls, so it fits in one chat call", async () => {
    const x = await makeHarness(appDir);
    await x.run("createWorkbook", { name: "Another made-up budget" });
    expect(x.sheets.log.length).toBeLessThan(12);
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

describe("quick work", () => {
  let x: H; let acct = ""; let txn = ""; const cat: Record<string, string> = {};
  const data = () => x.run("getData");
  const calls = async (f: () => Promise<unknown>) => { const n = x.sheets.log.length; await f(); return x.sheets.log.length - n; };
  const landed = async () => { const s = await drain(x); expect(s.items.map((i: { label: string; error: string }) => `${i.label}: ${i.error}`)).toEqual([]); };

  beforeAll(async () => {
    x = await makeHarness(appDir);
    await x.run("createWorkbook", { name: "Made-up budget" });
    await x.run("createManualAccount", { name: "Card", kind: "bank", country: "US", currency: "USD", cents: 5_000, asOf: "2026-12-01", showInBudget: true });
    for (const name of ["Bakery", "Books"]) await x.run("saveCategory", { name, kind: "everyday", monthlyCents: 4_000 });
    const d = await data();
    acct = d.accounts[0].accountId;
    for (const c of d.categories) cat[c.name] = c.categoryId;
  });

  test("a new category has its amount in the plan, also after a refresh", async () => {
    await landed();
    await x.run("refreshData");
    const month = new Date().toISOString().slice(0, 7);
    const line = (await data()).planLines.find((l: { categoryId: string; month: string }) => l.categoryId === cat.Bakery && l.month === month);
    expect(line?.monthly).toBe(40);
  });

  test("a purchase can be added and changed again and again before anything has saved", async () => {
    const n = await calls(async () => {
      await x.run("addTransaction", { date: "2026-12-05", merchant: "Shop", amountCents: 100, direction: "spent", accountId: acct, categoryId: cat.Bakery });
      txn = (await data()).transactions.find((t: { merchant: string }) => t.merchant === "Shop").txnId;
      await x.run("setTxnNote", { txnId: txn, note: "first" });
      await x.run("setTxnNote", { txnId: txn, note: "second" });
      await x.run("categorize", { txnIds: [txn], categoryId: cat.Books });
      await x.run("categorize", { txnIds: [txn], categoryId: cat.Bakery });
      await x.run("setTxnTags", { txnIds: [txn], tags: "gift" });
    });
    expect(n).toBe(0); // no tap waited for Google
    await landed();
    const rows = find(x, "Transactions", "Shop");
    expect(rows.length).toBe(1);
    expect(rows[0]).toContain("second");
    expect(rows[0]).toContain("Bakery");
    expect(rows[0]).toContain("gift");
  });

  test("the budget amount can be changed twice in a row", async () => {
    const month = new Date().toISOString().slice(0, 7);
    await x.run("setPlan", { categoryId: cat.Bakery, month, cents: 5_000, scope: "onwards" });
    await x.run("setPlan", { categoryId: cat.Bakery, month, cents: 6_000, scope: "month" });
    await landed();
    await x.run("refreshData");
    const line = (await data()).planLines.find((l: { categoryId: string; month: string }) => l.categoryId === cat.Bakery && l.month === month);
    expect(line.override).toBe(60);
    expect(line.monthly).toBe(50);
  });

  test("change, change, undo: the undo wins even when nothing had saved yet", async () => {
    await x.run("setTxnNote", { txnId: txn, note: "third" });
    const r = await x.run("setTxnNote", { txnId: txn, note: "fourth" });
    await x.run("undo", { actionId: r.actionId });
    await landed();
    expect(find(x, "Transactions", "Shop")[0]).toContain("third");
    expect(find(x, "Changes", r.actionId).some((row) => String(row[6] ?? "") !== "")).toBe(true);
  });

  test("someone sorting the sheet does not send a change to the wrong purchase", async () => {
    await x.run("addTransaction", { date: "2026-12-07", merchant: "Other", amountCents: 200, direction: "spent", accountId: acct, categoryId: cat.Books });
    await landed();
    await x.run("setTxnNote", { txnId: txn, note: "after the sort" });
    const rows = tab(x, "Transactions");
    rows.splice(1, rows.length - 1, ...rows.slice(1).reverse());
    await landed();
    expect(find(x, "Transactions", "after the sort")[0]).toContain("Shop");
    expect(find(x, "Transactions", "Other")[0]).not.toContain("after the sort");
  });

  test("a partner's change to the same cell is never overwritten, and mine stays on screen", async () => {
    await x.run("refreshData");
    await x.run("setTxnNote", { txnId: txn, note: "mine" });
    const row = find(x, "Transactions", "Shop")[0]!;
    row[row.indexOf("after the sort")] = "partner's";
    await x.run("drainWrites");
    let d = await data();
    expect(d.sync.failed).toBe(1);
    expect(find(x, "Transactions", "partner's").length).toBe(1);
    await x.run("refreshData");
    d = await data();
    expect(d.transactions.find((t: { txnId: string }) => t.txnId === txn).note).toBe("mine");
    await x.run("discardWrite", { writeId: d.sync.items[0].writeId });
    expect((await data()).transactions.find((t: { txnId: string }) => t.txnId === txn).note).toBe("partner's");
  });
});

describe("statements", () => {
  test("a statement is checked, saved without doubles, and one Undo takes it all back", async () => {
    await h.run("createManualAccount", { name: "Statement account", kind: "bank", country: "US", currency: "USD", cents: 100_000, showInBudget: true, asOf: "2026-11-30", owner: "Alex" });
    await drain(h);
    const { accounts, categories } = await h.run("getData");
    const accountId = accounts.find((a: { name: string }) => a.name === "Statement account").accountId;
    const categoryId = categories.find((c: { name: string }) => c.name === "Bakery").categoryId;
    await h.run("addTransaction", { date: "2026-12-03", merchant: "Print Shop", amountCents: 2_000, direction: "spent", accountId, categoryId });
    await drain(h);
    const text = "Date,Description,Debit,Credit,Balance\n12/02/2026,Garden Center,30.00,,970.00\n12/03/2026,PRINT SHOP 44,20.00,,950.00\n12/04/2026,Refund,,5.00,955.00\n";
    const look = await h.run("previewImport", { accountId, fileName: "made-up.csv", text });
    expect([look.newCount, look.duplicateCount, look.balanceCheck]).toEqual([2, 1, "match"]);
    const done = await h.run("commitImport", {
      accountId, fileName: "made-up.csv", periodStart: "2026-12-02", periodEnd: "2026-12-04",
      openingBalanceCents: 100_000, closingBalanceCents: 95_500, closingDate: "2026-12-04",
      rows: look.rows.map((r: { date: string; description: string; amountCents: number; duplicate: boolean }) => ({ date: r.date, description: r.description, amountCents: r.amountCents, skip: r.duplicate })),
    });
    expect(done.committed).toBe(2);
    expect((await drain(h)).failed).toBe(0);
    expect(find(h, "Transactions", "Garden Center").length).toBe(1);
    // The row left out as a double still counts in the statement's own sum.
    expect(find(h, "STATEMENT_IMPORTS", done.importId)[0]!.includes("tie")).toBe(true);
    const again = await h.run("previewImport", { accountId, fileName: "made-up.csv", text });
    expect(again.newCount).toBe(0);
    await h.run("undoImport", { importId: done.importId, force: false });
    expect((await drain(h)).failed).toBe(0);
    const after = await h.run("previewImport", { accountId, fileName: "made-up.csv", text });
    expect([after.newCount, after.duplicateCount]).toEqual([2, 1]);
  });
  test("rows read elsewhere, such as from a photo in the chat, pass the same check", async () => {
    const accountId = (await h.run("getData")).accounts.find((a: { name: string }) => a.name === "Statement account").accountId;
    const look = await h.run("previewImport", { accountId, fileName: "photo.jpg", rows: [{ date: "2026-12-10", description: "Florist", amountCents: 1_000 }], openingBalanceCents: 95_500, closingBalanceCents: 94_000 });
    expect([look.balanceCheck, look.offByCents]).toEqual(["off", -500]);
  });
});

describe("changes made outside this screen", () => {
  const partner = { source: "peer", role: "edit", name: "Sam" };
  test("are seen at once by the open app and saved to the sheet like a tap", async () => {
    const accountId = (await h.run("getData")).accounts.find((a: { name: string }) => a.name === "Everyday card").accountId;
    const before = (await h.run("getData")).sync.mark;
    expect((await h.run("changeMark")).mark).toBe(before);
    const calls = h.sheets.log.length;
    await h.run("addTransaction", { date: "2026-12-12", merchant: "Second Bakery", amountCents: 700, direction: "spent", accountId, categoryId: "" }, partner);
    expect((await h.run("changeMark")).mark).not.toBe(before);
    expect((await h.run("getData")).transactions.some((t: { merchant: string }) => t.merchant === "Second Bakery")).toBe(true);
    expect(h.sheets.log.length).toBe(calls);
    expect((await drain(h)).failed).toBe(0);
    expect(find(h, "Transactions", "Second Bakery").length).toBe(1);
  });
  // The platform presents the owner when the owner's Muse chat acts. A direct
  // or scheduled call has no identity and can neither read nor change anything.
  test("a call that nobody vouches for is refused", async () => {
    const accountId = (await h.run("getData")).accounts[0].accountId;
    await expect(h.run("addTransaction", { date: "2026-12-12", merchant: "Nobody", amountCents: 700, direction: "spent", accountId, categoryId: "" }, null)).rejects.toThrow(/private/i);
    await expect(h.run("previewImport", { accountId, fileName: "a.csv", text: "x" }, null)).rejects.toThrow(/private/i);
  });
});

describe("rules on purchases the bank sync brings", () => {
  // What the Python engine does: append rows by header name, then move its own
  // line in the Sync tab.
  const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  let version = 0;
  const put = (name: string, rows: Record<string, string | number>[]) => {
    const t = tab(h, name);
    const heads = t[0]!.map(String);
    for (const r of rows) t.push(heads.map((k) => r[k] ?? ""));
  };
  const bankBrings = async (rows: Record<string, string | number>[]) => {
    put("Transactions", rows.map((r) => ({ date: day, source: "plaid", category: "Uncategorized", category_source: "none", needs_review: "uncategorized", reviewed: "No", is_split_child: "No", exclude_from_reports: "Yes", ...r })));
    put("REVIEW_QUEUE", rows.map((r) => ({ item_id: `RQ-${r.txn_id}`, created_at: day, txn_id: r.txn_id!, date: day, merchant: r.merchant_clean!, amount: r.amount!, issue: "uncategorized", status: "open" })));
    version++;
    const sync = tab(h, "Sync");
    const line = sync.find((r) => r[0] === "made-up-bank");
    if (line) line[2] = version; else for (const name of ["Transactions", "REVIEW_QUEUE"]) sync.push(["made-up-bank", name, version, "", ""]);
    for (const r of sync) if (r[0] === "made-up-bank") r[2] = version;
    await h.run("checkChanges");
    expect((await drain(h)).failed).toBe(0);
  };
  const txn = async (id: string) => (await h.run("getData")).transactions.find((t: { txnId: string }) => t.txnId === id);
  let bakery = ""; let accountId = "";

  test("a rule made in the builder files a new purchase, closes its question, and one Undo takes it back", async () => {
    const d = await h.run("getData");
    bakery = d.categories.find((c: { name: string }) => c.name === "Bakery").categoryId;
    accountId = d.accounts.find((a: { name: string }) => a.name === "Everyday card").accountId;
    await h.run("saveRuleV2", {
      name: "Small bread", conditionsJson: JSON.stringify({ combine: "all", startsOn: "", endsOn: "", conditions: [{ kind: "merchant", op: "contains", values: ["bread"] }, { kind: "amount", op: "lt", cents: 2000, cents2: 0, pct: 0 }] }),
      actionsJson: JSON.stringify([{ kind: "category", categoryId: bakery }, { kind: "labels", labels: ["treat"] }]),
    });
    await drain(h);
    await bankBrings([
      { txn_id: "pl_bread1", account_id: accountId, merchant_clean: "Bread House", description_raw: "BREAD HOUSE 12", amount: 6.5 },
      { txn_id: "pl_bread2", account_id: accountId, merchant_clean: "Bread Machine Store", description_raw: "BREAD MACHINE", amount: 150 },
    ]);
    const small = await txn("pl_bread1");
    expect([small.category, small.categorySource, small.tags, small.needsReview]).toEqual(["Bakery", "rule", "treat", false]);
    expect((await txn("pl_bread2")).category).toBe("Uncategorized");
    expect(find(h, "Transactions", "pl_bread1")[0]!.includes("Bakery")).toBe(true);
    const open = (await h.run("getData")).reviewItems.filter((r: { status: string }) => r.status === "open").map((r: { txnId: string }) => r.txnId);
    expect([open.includes("pl_bread1"), open.includes("pl_bread2")]).toEqual([false, true]);
    const log = (await h.run("getData")).actionLog?.find((a: { summary: string }) => /Rules filed 1 new purchase/.test(a.summary))
      ?? h.sqlite.query("select action_id as actionId from action_log where summary like 'Rules filed 1 new%'").get();
    await h.run("undo", { actionId: log.actionId });
    expect((await drain(h)).failed).toBe(0);
    expect((await txn("pl_bread1")).category).toBe("Uncategorized");
  });
  test("a change made by hand is never filed again by the next sync", async () => {
    await bankBrings([{ txn_id: "pl_other", account_id: accountId, merchant_clean: "Hardware", description_raw: "HARDWARE", amount: 12 }]);
    expect((await txn("pl_bread1")).category).toBe("Uncategorized");
  });
  test("a split is made once, also when another copy of the app files the same purchase", async () => {
    await h.run("saveRuleV2", {
      name: "Market split", conditionsJson: JSON.stringify({ combine: "all", startsOn: "", endsOn: "", conditions: [{ kind: "merchant", op: "is", values: ["Big Market"] }] }),
      actionsJson: JSON.stringify([{ kind: "split_pct", parts: [{ categoryId: bakery, pct: 40 }, { categoryId: (await h.run("getData")).categories.find((c: { name: string; categoryId: string }) => c.categoryId && c.name !== "Bakery" && c.name !== "Uncategorized").categoryId, pct: 60 }] }]),
    });
    await drain(h);
    // The other copy got there first with the first part.
    const heads = tab(h, "Transactions")[0]!.map(String);
    tab(h, "Transactions").push(heads.map((k) => ({ txn_id: "TX_pl_market_1", date: day, amount: 4, category: "Bakery", is_split_child: "Yes", split_parent_id: "pl_market", source: "split" } as Record<string, string | number>)[k] ?? ""));
    await bankBrings([{ txn_id: "pl_market", account_id: accountId, merchant_clean: "Big Market", description_raw: "BIG MARKET", amount: 10 }]);
    expect(find(h, "Transactions", "TX_pl_market_1").length).toBe(1);
  });
  test("two sides of a transfer stay a transfer when only an old-format rule matches", async () => {
    await h.run("saveRule", { id: "", name: "Old", matchType: "statement_contains", matchValue: "online move", actionCategory: "Bakery", active: true });
    await drain(h);
    await bankBrings([{ txn_id: "pl_move", account_id: accountId, merchant_clean: "Move", description_raw: "ONLINE MOVE", amount: 50, category: "Transfer", category_source: "transfer_pair", transfer_pair_id: "TP-1", needs_review: "" }]);
    expect((await txn("pl_move")).category).toBe("Transfer");
  });
});

describe("what a caller without an identity gets", () => {
  test("a count of things to look at, never the words", async () => {
    const accountId = (await h.run("getData")).accounts.find((a: { name: string }) => a.name === "Everyday card").accountId;
    const day = new Date().toISOString().slice(0, 10);
    await h.run("addTransaction", { date: day, merchant: "Secret Jeweller", amountCents: 500_000, direction: "spent", accountId, categoryId: "" });
    expect((await h.run("getDailyMessage")).text).toContain("Secret Jeweller");
    const seen = await h.run("getDailyMessage", {}, null);
    expect(seen.count).toBeGreaterThan(0);
    expect(seen.text).not.toMatch(/Jeweller|\$/);
    // The waiting list names shops too.
    expect((await h.run("getBootstrap")).sync.items.length).toBeGreaterThan(0);
    expect((await h.run("getBootstrap", {}, null)).sync.items).toEqual([]);
    await drain(h);
  });
  test("no way to point a fresh copy at another sheet, or to make one", async () => {
    const x = await makeHarness(appDir);
    await expect(x.run("saveDeploymentConfig", { workbook: "some-other-made-up-sheet" }, null)).rejects.toThrow(/private/i);
    await expect(x.run("createWorkbook", { name: "Mine" }, null)).rejects.toThrow(/private/i);
    expect((await x.run("getBootstrap", {}, null)).configured).toBe(false);
  });
});

describe("which copy is a demo", () => {
  test("follows from the name of the space, and only from that", async () => {
    const { isDemoSpace } = await import(`${appDir}/server/src/demo.ts`);
    expect(["budget-demo", "budget-final-design-test"].map(isDemoSpace)).toEqual([true, true]);
    expect(["budget-v2", "budget-ai", "budget", "budget-chat-test", "demo-budget"].map(isDemoSpace)).toEqual([false, false, false, false, false]);
  });
});
