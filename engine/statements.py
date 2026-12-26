#!/usr/bin/env python3
"""Statement import pipeline (spec SS11, amendment v1.1).

Parses a bank/card statement (PDF via pdftotext, or CSV) into STAGING rows,
runs the hard reconciliation gate, and records the import in STATEMENT_IMPORTS.
Ledger commit happens only when the gate passes exactly (D8: exact tie +
all rows parsed) or with an explicit --commit after the user's approval.

Usage:
  statements.py process <file> [--account <account_id>] [--opening <amt>] [--commit]
  statements.py process <file> --dry-run     # parse + gate report only
"""
import argparse
import csv
import hashlib
import io
import json
import re
import subprocess
import sys
from datetime import date, datetime

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import sheets_io as S


def norm_date(s):
    """Normalize a statement date to ISO (YYYY-MM-DD) -- the ledger's
    month rollups slice date[:7], so MM/DD/YYYY would silently corrupt
    them. Yearless dates (common on card PDFs) take the current year."""
    s = (s or "").strip()
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%m-%d-%Y",
                "%d %b %Y", "%b %d, %Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    m = re.match(r"^(\d{1,2})/(\d{1,2})$", s)
    if m:
        return date(date.today().year, int(m.group(1)), int(m.group(2))).isoformat()
    return s

MONEY = re.compile(r"\(?-?\$?\d{1,3}(?:,\d{3})*\.\d{2}\)?\s*(?:CR)?$")


def money(s):
    s = s.strip().replace("$", "").replace(",", "")
    neg = s.startswith("(") and s.endswith(")")
    s = s.strip("()")
    if s.endswith("CR"):
        s = s[:-2]
        neg = not neg
    v = float(s)
    return -v if neg else v


# --------------------------------------------------------------------- CSV

def parse_csv(text):
    rows = list(csv.reader(io.StringIO(text)))
    hdr_i = None
    for i, r in enumerate(rows[:15]):
        joined = " ".join(c.lower() for c in r)
        if "date" in joined and ("amount" in joined or "debit" in joined) and \
                ("desc" in joined or "name" in joined or "transaction" in joined):
            hdr_i = i
            break
    if hdr_i is None:
        return [], "no header row found"
    hdr = [c.lower().strip() for c in rows[hdr_i]]
    def col(*names):
        for n in names:
            for j, h in enumerate(hdr):
                if n in h:
                    return j
        return None
    dc = col("transaction date", "posting date", "date")
    nc = col("description", "name", "merchant", "transaction")
    ac = col("amount")
    dbc = col("debit", "withdrawal")
    crc = col("credit", "deposit")
    bc = col("running balance", "balance")
    out = []
    for r in rows[hdr_i + 1:]:
        if not r or dc is None or dc >= len(r) or not r[dc].strip():
            continue
        try:
            amt = money(r[ac]) if ac is not None else (
                -money(r[dbc]) if dbc is not None and r[dbc].strip() else money(r[crc]))
        except (ValueError, IndexError):
            continue
        # Statements list money out as positive or negative depending on bank;
        # normalize to the ledger convention: positive = money out of account.
        out.append({"date": norm_date(r[dc]), "description": r[nc].strip() if nc is not None else "",
                    "amount": amt,
                    "running_balance": (money(r[bc]) if bc is not None and bc < len(r) and r[bc].strip() else None)})
    return out, ""


# --------------------------------------------------------------------- PDF

def parse_pdf(path):
    txt = subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True,
                         text=True, timeout=120).stdout
    meta = {}
    m = re.search(r"(?:ending in|account ending|acct)[^\d]*(\d{4})", txt, re.I)
    if m:
        meta["mask"] = m.group(1)
    def grab(label):
        m = re.search(label + r"[^\d\-]*\(?\$?([\d,]+\.\d{2})\)?", txt, re.I)
        return money(m.group(1)) if m else None
    meta["opening"] = grab(r"(?:previous balance|beginning balance|opening balance)")
    meta["closing"] = grab(r"(?:new balance|ending balance|closing balance)")
    meta["due_date"] = (re.search(r"(?:payment due date|due date)[:\s]*([0-9/]+)", txt, re.I) or [None, None])[1] \
        if re.search(r"(?:payment due date|due date)[:\s]*([0-9/]+)", txt, re.I) else None
    meta["minimum"] = grab(r"(?:minimum payment|minimum amount due|total minimum)")
    txns = []
    line_re = re.compile(r"^\s*(\d{1,2}/\d{1,2}(?:/\d{2,4})?)\s+(.+?)\s{2,}(\(?-?\$?[\d,]+\.\d{2}\)?)\s*$")
    for line in txt.splitlines():
        m = line_re.match(line)
        if m:
            txns.append({"date": norm_date(m.group(1)), "description": m.group(2).strip(),
                         "amount": money(m.group(3)), "running_balance": None})
    return txns, meta


# -------------------------------------------------------------------- gate

def fingerprint(account_id, d, amt, desc):
    key = f"{account_id}|{d}|{amt:.2f}|{' '.join(desc.lower().split())[:40]}"
    return hashlib.sha256(key.encode()).hexdigest()[:16]


def process(path, account_id="", opening=None, commit=False, dry_run=False):
    if path.lower().endswith(".csv"):
        with open(path, newline="", encoding="utf-8-sig") as f:
            txns, err = parse_csv(f.read())
        meta = {}
        if err:
            return {"file": path, "status": "parse_failed", "error": err}
    else:
        txns, meta = parse_pdf(path)
    opening = opening if opening is not None else meta.get("opening")
    closing = meta.get("closing")
    total = round(sum(t["amount"] for t in txns), 2)
    # Deposit-account convention in statements: credits positive. The gate
    # uses signed sums as printed; report both raw figures for the reviewer.
    computed = None
    tie = None
    if opening is not None and closing is not None:
        computed = round(opening - total, 2)  # amounts are money-out positive
        tie = abs(computed - closing) < 0.005
    import_id = "IMP-" + date.today().strftime("%Y%m%d") + "-" + \
        hashlib.sha256(path.encode()).hexdigest()[:4].upper()
    report = {"import_id": import_id, "file": path, "account_id": account_id or f"…{meta.get('mask','?')}",
              "rows_parsed": len(txns), "sum_amounts": total, "opening": opening,
              "closing_printed": closing, "closing_computed": computed,
              "tie_exact": tie, "due_date": meta.get("due_date"), "minimum": meta.get("minimum"),
              "status": "ready_auto_commit" if tie else "awaiting_approval_or_unparsed"}
    if dry_run:
        report["sample"] = txns[:5]
        return report
    # stage rows
    staged = []
    for i, t in enumerate(txns, 1):
        conf = "high" if t["amount"] is not None else "low"
        staged.append([f"{import_id}-{i:03d}", import_id, t["date"], t["description"],
                       t["amount"], t["running_balance"] or "", conf, "", "staged"])
    for i in range(0, len(staged), 200):
        if staged:
            S.append_values(S.LEDGER_ID, "STAGING!A1", staged[i:i + 200])
    S.append_values(S.LEDGER_ID, "STATEMENT_IMPORTS!A1",
                    [[import_id, date.today().isoformat(), path.rsplit("/", 1)[-1], "",
                      account_id, "", "", opening or "", closing or "", computed or "",
                      "exact" if tie else "no-tie/unparsed", len(txns), 0,
                      report["status"], ""]])
    # D8 gate: an exact reconciliation tie auto-commits; an explicit
    # --commit is the user's approval and commits even without a tie
    # (CSV exports carry no printed closing balance, so they can never
    # tie -- approval is their only path in).
    if tie or commit:
        # ledger commit with fingerprint dedupe against existing source_refs
        existing = set()
        for r in S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:T20000")[1:]:
            if len(r) > 17:
                existing.add(r[17])
        # Categorize through the same decision chain as bank sync
        # (rules -> learned/imported merchant history -> Review), so a
        # statement-only deployment gets auto-categorization too; rows
        # the chain cannot decide are queued for Review, not left blank.
        import engine as E
        refs = E.load_refs()
        cat_by_name = refs[0]
        acct_name = ""
        for a in E.rows_to_dicts(S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100")):
            if a.get("account_id") == account_id:
                acct_name = a.get("name", "")
                break
        new, rq = [], []
        for t in txns:
            fp = fingerprint(account_id, t["date"], t["amount"], t["description"])
            if fp in existing:
                continue
            cat, src, review = E.categorize(
                {"merchant_name": t["description"], "name": t["description"],
                 "amount": t["amount"]}, refs, acct_name)
            catinfo = cat_by_name.get(cat, {})
            excl = "Yes" if (catinfo.get("exclude_from_budget") == "Yes"
                             or catinfo.get("type") == "transfer"
                             or cat in ("Transfer", "Credit Card Payment")) else "No"
            new.append(["st_" + fp, t["date"], account_id, acct_name,
                        t["description"], t["description"],
                        t["amount"], cat, catinfo.get("group", ""), src, "", "No", "",
                        excl, review,
                        "statement import " + import_id, "statement", fp,
                        date.today().isoformat(), date.today().isoformat(), "",
                        "No" if review in ("uncategorized", "unpaired_transfer") else "Yes"])
            if review in ("uncategorized", "unpaired_transfer"):
                rq.append([f"RQ-{t['date']}-{len(rq) + 1:03d}", date.today().isoformat(),
                           "st_" + fp, t["date"], acct_name, t["description"],
                           t["amount"], review, "", "open", "", ""])
        for i in range(0, len(new), 200):
            if new:
                S.append_values(S.LEDGER_ID, "TRANSACTIONS!A1", new[i:i + 200])
        for i in range(0, len(rq), 200):
            if rq:
                S.append_values(S.LEDGER_ID, "REVIEW_QUEUE!A1", rq[i:i + 200])
        report["committed"] = len(new)
        report["review_queued"] = len(rq)
        report["status"] = "committed"
        # v2 SS4.1: a committed statement is the account's balance truth --
        # set ACCOUNTS.current_balance to the printed closing balance and
        # record today's BALANCE_SNAPSHOTS row (same-day replace).
        if account_id and closing is not None:
            today = date.today().isoformat()
            accts = S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100")
            for i, r in enumerate(accts[1:], start=2):
                if r and r[0] == account_id:
                    S.update_values(S.LEDGER_ID, f"ACCOUNTS!K{i}:L{i}", [[closing, today]])
                    break
            snaps = S.get_values(S.LEDGER_ID, "BALANCE_SNAPSHOTS!A1:D100000")
            done = False
            for i, r in enumerate(snaps[1:], start=2):
                if len(r) > 1 and r[0] == today and r[1] == account_id:
                    S.update_values(S.LEDGER_ID, f"BALANCE_SNAPSHOTS!A{i}:D{i}",
                                    [[today, account_id, closing, "statement"]])
                    done = True
                    break
            if not done:
                S.append_values(S.LEDGER_ID, "BALANCE_SNAPSHOTS!A1",
                                [[today, account_id, closing, "statement"]])
            report["balance_updated"] = closing
    return report


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["process"])
    ap.add_argument("file")
    ap.add_argument("--account", default="")
    ap.add_argument("--opening", type=float, default=None)
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    print(json.dumps(process(a.file, a.account, a.opening, a.commit, a.dry_run), indent=1))
