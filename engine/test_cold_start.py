#!/usr/bin/env python3
"""Cold-start simulation (design doc S10): a fresh, statement-only user.

Mocks sheets_io in memory -- no live workbook is touched -- and proves:
1. seed() strips the source household's data from copied templates
   (incl. Plan year-tab amounts and Ledger STAGING) while keeping the
   Plan label structure, and installs the generic starter pack.
2. A CSV statement (MM/DD/YYYY dates, no closing balance to tie against)
   commits on explicit approval, dates land ISO, rows are categorized
   through the same chain as bank sync, undecidable rows queue for
   Review, and re-importing the same file adds nothing.
3. Merchant history is learned from the user's own confirmed rows.

Run: python3 test_cold_start.py   (exit 0 = all checks pass)
"""
import os
import sys
import tempfile
import types

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# --- in-memory sheets_io mock, installed before engine/statements import
S = types.ModuleType("sheets_io")
S.LEDGER_ID, S.PLAN_ID = "LIVE_LEDGER", "LIVE_PLAN"
BOOKS = {"NEW_LEDGER": {}, "NEW_PLAN": {}, "LIVE_LEDGER": {}, "LIVE_PLAN": {}}
CLEARS = []


def _tab(book, rng):
    return rng.split("!")[0]


def get_values(book, rng):
    return [list(r) for r in BOOKS[book].get(_tab(book, rng), [])]


def append_values(book, rng, values):
    BOOKS[book].setdefault(_tab(book, rng), []).extend([list(v) for v in values])


def update_values(book, rng, values):
    pass


def clear_values(book, rng):
    CLEARS.append((book, rng))
    tab = _tab(book, rng)
    rows = BOOKS[book].get(tab, [])
    if rng.split("!")[1].startswith("C2"):  # keep label cols A-B
        BOOKS[book][tab] = [r[:2] for r in rows]
    elif rows:
        BOOKS[book][tab] = rows[:1]


def list_tabs(book):
    return list(BOOKS[book].keys())


S.get_values, S.append_values = get_values, append_values
S.update_values, S.clear_values, S.list_tabs = update_values, clear_values, list_tabs
S.ensure_tab = lambda book, title: title
sys.modules["sheets_io"] = S

import engine as E          # noqa: E402
import statements as ST     # noqa: E402

fails = []


def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond:
        fails.append(name)


# --- 1. seed a copied template that still carries personal data
for tab in E.SEED_LEDGER_TABS:
    BOOKS["NEW_LEDGER"][tab] = [["h1", "h2"], ["personal", "data"]]
BOOKS["NEW_LEDGER"]["HOME"] = [["readme"], ["how this works"]]
BOOKS["NEW_PLAN"] = {
    "2026_MONTHLY_BUDGET": [["label", "", "Jan"], ["Rent", "", "2400"], ["Groceries", "", "800"]],
    "2026_INCOME": [["label", "", "Jan"], ["Paycheck", "", "18683"]],
    "NET_WORTH": [["holding_id"], ["secret_holding"]],
    "NET_WORTH_SNAPSHOTS": [["date"], ["2026-01-01"]],
}
E.seed("NEW_LEDGER", "NEW_PLAN")
check("seed clears STAGING", BOOKS["NEW_LEDGER"]["STAGING"] == [["h1", "h2"]])
check("seed keeps HOME readme", len(BOOKS["NEW_LEDGER"]["HOME"]) == 2)
check("seed strips plan amounts, keeps labels",
      BOOKS["NEW_PLAN"]["2026_MONTHLY_BUDGET"] == [["label", ""], ["Rent", ""], ["Groceries", ""]])
check("seed strips income amounts",
      all("18683" not in str(r) for r in BOOKS["NEW_PLAN"]["2026_INCOME"]))
check("seed clears net worth holdings", BOOKS["NEW_PLAN"]["NET_WORTH"] == [["holding_id"]])
cats = BOOKS["NEW_LEDGER"]["CATEGORIES"][1:]
check("starter pack installed (33)", len(cats) == 33)
try:
    E.seed("LIVE_LEDGER", "NEW_PLAN")
    check("seed refuses live workbook", False)
except SystemExit:
    check("seed refuses live workbook", True)

# --- 2. statement-only user: CSV in, categorized ledger out
BOOKS["LIVE_LEDGER"] = {
    "CATEGORIES": [["category_id", "name", "group", "type", "x", "exclude_from_budget"],
                   ["groceries", "Groceries", "Food & Dining", "expense", "", "No"],
                   ["coffee", "Coffee & Snacks", "Food & Dining", "expense", "", "No"],
                   ["uncat", "Uncategorized: Excluded from budget", "Other", "expense", "", "Yes"]],
    "RULES": [["rule_id", "priority", "active", "match_type", "match_value",
               "action_category", "source", "account_scope", "amount_condition"]],
    "MERCHANTS": [["merchant", "n", "n2", "default_category", "share", "mix", "source", "note"],
                  ["Safeway", 5, 5, "Groceries", 1.0, "", "learned", ""]],
    "ACCOUNTS": [["account_id", "name", "last4"], ["chk1", "Everyday Checking", "1234"]],
    "TRANSACTIONS": [E.TXN_COLS],
    "REVIEW_QUEUE": [["id"]],
    "STAGING": [["id"]],
    "STATEMENT_IMPORTS": [["id"]],
    "BALANCE_SNAPSHOTS": [["date", "account_id", "balance", "source"]],
}
csv_text = ("Date,Description,Debit,Credit\n"
            "01/05/2026,SAFEWAY STORE 123,54.20,\n"
            "01/12/2026,SAFEWAY STORE 123,61.00,\n"
            "01/15/2026,STARBUCKS,6.50,\n"
            "01/20/2026,ACME PAYROLL,,3000.00\n")
with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False) as f:
    f.write(csv_text)
    path = f.name
rep = ST.process(path, account_id="chk1", commit=True)
txns = BOOKS["LIVE_LEDGER"]["TRANSACTIONS"][1:]
check("CSV commits on approval (no tie possible)", rep.get("committed") == 4)
check("dates normalized to ISO", all(r[1].startswith("2026-01-") for r in txns))
by_desc = {r[4]: r for r in txns}
check("learned merchant history categorizes",
      by_desc["SAFEWAY STORE 123"][7] == "Groceries")
check("keyword fallback categorizes coffee",
      by_desc["STARBUCKS"][7] == "Coffee & Snacks")
check("undecidable row queued for Review, not blank",
      rep.get("review_queued", 0) >= 1 and len(BOOKS["LIVE_LEDGER"]["REVIEW_QUEUE"]) > 1)
check("account name filled", all(r[3] == "Everyday Checking" for r in txns))
rep2 = ST.process(path, account_id="chk1", commit=True)
check("re-import dedupes", rep2.get("committed") == 0)

# --- 3. learning from own confirmed rows
learned = E.learn_merchants(dry_run=True, quiet=True)
check("learns merchant from own ledger",
      any(r[0] == "SAFEWAY STORE 123" and r[3] == "Groceries" for r in learned))

print("\n%d failure(s)" % len(fails))
sys.exit(1 if fails else 0)
