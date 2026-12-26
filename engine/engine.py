#!/usr/bin/env python3
"""Budget-app sync engine (spec v1.4, Phase 2).

Pulls Plaid transactions, categorizes them with the spec SS14 decision order
(standing rulings -> user rules -> merchant history -> bank category map ->
review queue), pairs internal transfers (SS13), appends new rows to the
Household Transactions workbook, files review items, and rewrites the ACTUALS
tab. Since the Budget-folder restructure (2026-12-18, the user's ruling) the
two workbooks live in a "Budget" folder in the shared Drive: "Plan" holds
the human-facing tabs (2026_MONTHLY_BUDGET, 2026_INCOME, NET_WORTH,
NET_WORTH_SNAPSHOTS) and "Ledger" holds internal machine state only
(including ACTUALS, regenerated from TRANSACTIONS each sync).

Usage:
  engine.py backfill 2026-01-01        # load everything from a date (deduped)
  engine.py sync [--days 14]           # incremental pull, deduped by source_ref
  engine.py networth [--snapshot]      # net-worth breakdown from the NET_WORTH
                                       # tab (SS11); --snapshot also upserts
                                       # today's NET_WORTH_SNAPSHOTS row. The
                                       # daily sync refreshes FX and snapshots
                                       # automatically.
"""
import argparse
import json
import re
import subprocess
import sys
from collections import defaultdict
from datetime import date, timedelta

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import sheets_io as S

PLAID = "/opt/hatch/bin/plaid"
STATE_PATH = __file__.rsplit("/", 1)[0] + "/state.json"

# ---------------------------------------------------------------- references

def rows_to_dicts(values):
    if not values:
        return []
    hdr = values[0]
    return [dict(zip(hdr, r + [""] * (len(hdr) - len(r)))) for r in values[1:] if r]


def load_refs():
    cats = rows_to_dicts(S.get_values(S.LEDGER_ID, "CATEGORIES!A1:K2000"))
    cat_by_name = {c["name"]: c for c in cats}
    rules = rows_to_dicts(S.get_values(S.LEDGER_ID, "RULES!A1:K2000"))
    rules = [r for r in rules if r.get("active") == "Yes"]
    rules.sort(key=lambda r: int(r["priority"] or 999))
    merchants = rows_to_dicts(S.get_values(S.LEDGER_ID, "MERCHANTS!A1:H20000"))
    merch = {}
    for m in merchants:
        merch[norm(m["merchant"])] = m
    accounts = rows_to_dicts(S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100"))
    acct_by_mask = {}
    for a in accounts:
        m = re.search(r"(\d{4})", a.get("last4", ""))
        if m:
            acct_by_mask[m.group(1)] = a
    return cat_by_name, rules, merch, acct_by_mask


def norm(s):
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", (s or "").lower()).split())


# ------------------------------------------------------------- categorization

# Standing rulings are NOT hard-coded here anymore (migrated 2026-12-17):
# they live in the RULES tab of the ledger workbook as rows with
# source = "standing_ruling" (rule_ids SR-01..SR-11, priorities 1-11, ahead
# of the Monarch-seeded rules), per the user's standing principle that the
# Google Sheet is the database and code only executes what the sheet says.
# load_refs() reads them with all other rules; categorize() preserves the
# "standing_ruling" category_source for rows they decide.

# Bank/broker pseudo-merchants in Monarch's list: never used as merchant-map
# keys (their rows are transfers/payments/fees, handled by pairing and rules).
MERCHANT_SKIP = {"capital one", "payment", "automatic payment", "contribution",
                 "interest paid", "lending club", "us bank", "zego",
                 "example county debit", "jpmorgan cha ext transfer"}
# Genuinely mixed spending merchants: assign a base category, flag for split.
MIXED_TOKENS = ["amazon", "costco", "tesla"]

GROCERY_WORDS = ["costco", "walmart", "safeway", "trader joe", "whole foods", "sprouts",
                 "h mart", "99 ranch", "grocery", "india cash", "new india bazar"]
COFFEE_WORDS = ["starbucks", "philz", "blue bottle", "peets", "coffee"]


def plaid_map(t):
    name = norm(t.get("merchant_name") or t.get("name"))
    raw = norm(t.get("name"))
    pfc = (t.get("personal_finance_category") or {})
    prim, det = pfc.get("primary", ""), pfc.get("detailed", "")
    if "atm" in raw:
        return "Cash & ATM"
    if prim == "INCOME":
        return "Interest" if "INTEREST" in det else "Paychecks"
    if prim == "LOAN_PAYMENTS":
        return "Credit Card Payment" if "CREDIT_CARD" in det else "Loan Payment"
    if prim == "FOOD_AND_DRINK":
        if any(g in name or g in raw for g in GROCERY_WORDS):
            return "Groceries"
        if any(c in name for c in COFFEE_WORDS):
            return "Coffee Shops"
        return "Restaurants & Bars"
    if prim == "TRANSPORTATION":
        if any(g in name for g in ["shell", "chevron", "arco", "valero"]):
            return "Gas"
        if "uber" in name or "lyft" in name:
            return "Taxi & Ride Shares"
        if "park" in name:
            return "Parking"
        return "Auto & Transport" if "Auto & Transport" else "Miscellaneous"
    if prim == "GENERAL_MERCHANDISE":
        if any(g in name or g in raw for g in GROCERY_WORDS):
            return "Groceries"
        return "Shopping"
    if prim == "ENTERTAINMENT":
        return "Fun & Games"
    if prim == "RENT_AND_UTILITIES":
        if "pg e" in raw or "pge" in name:
            return "Gas & Electric"
        if "xfinity" in raw or "comcast" in raw:
            return "Internet & Cable"
        if "t mobile" in raw or "at t" in raw or "verizon" in raw:
            return "Phone"
        if "water" in raw:
            return "Water"
        if "RENT" in det:
            return "Rent"
        return "Utilities"
    if prim == "BANK_FEES":
        return "Financial Fees"
    if prim == "MEDICAL":
        return "Medical"
    if prim == "PERSONAL_CARE":
        return "Personal Care"
    if prim == "HOME_IMPROVEMENT":
        return "Home Improvement"
    if prim == "TRAVEL":
        return "Travel & Vacation"
    if prim == "GOVERNMENT_AND_NON_PROFIT":
        return "Taxes" if ("irs" in raw or "treasury" in raw) else "Charitable Giving"
    if prim == "GENERAL_SERVICES":
        return "Miscellaneous"
    if not prim:
        # Statement/manual rows carry no bank category: generic keyword
        # fallbacks so a cold-start deployment still auto-categorizes
        # the obvious merchants; everything else goes to Review.
        if any(g in name or g in raw for g in GROCERY_WORDS):
            return "Groceries"
        if any(c in name for c in COFFEE_WORDS):
            return "Coffee Shops"
        if any(w in raw for w in ("payroll", "salary", "direct dep")):
            return "Paychecks"
    return ""


def rule_matches(rule, t, acct_name):
    mtype = rule.get("match_type", "")
    values = [v.strip().lower() for v in (rule.get("match_value") or "").split("|") if v.strip()]
    merchant = (t.get("merchant_name") or "").lower()
    raw = (t.get("name") or "").lower()
    hit = False
    if mtype.startswith("merchant"):
        if mtype.endswith("_eq"):
            hit = any(v == merchant or v == raw for v in values)
        else:
            hit = any(v in merchant or v in raw for v in values)
    elif mtype.startswith("statement"):
        hit = any((v == raw if mtype.endswith("_eq") else v in raw) for v in values)
    if not hit:
        return False
    scope = [s.strip() for s in (rule.get("account_scope") or "").split(",") if s.strip()]
    if scope and acct_name not in scope:
        return False
    amt_cond = (rule.get("amount_condition") or "").strip()
    if amt_cond:
        m = re.match(r"(gt|lt|eq)\s+([\d.]+)\s+\((expense|income)\)", amt_cond)
        if m:
            op, val, kind = m.group(1), float(m.group(2)), m.group(3)
            is_exp = t.get("amount", 0) > 0  # Plaid: positive = money out
            if (kind == "expense") != is_exp:
                return False
            a = abs(t.get("amount", 0))
            if op == "gt" and not a > val:
                return False
            if op == "lt" and not a < val:
                return False
            if op == "eq" and not abs(a - val) < 0.005:
                return False
    return True


def _categorize(t, refs, acct_name):
    """Returns (category, category_source, needs_review)."""
    cat_by_name, rules, merch, _ = refs
    name = norm(t.get("merchant_name") or t.get("name"))
    raw = norm(t.get("name"))
    # Sheet rules in priority order: standing rulings (source
    # "standing_ruling", priorities 1-11) outrank Monarch-seeded and
    # app-created rules, per the SS14 decision order.
    for r in rules:
        if r.get("action_category") and rule_matches(r, t, acct_name):
            src = "standing_ruling" if r.get("source") == "standing_ruling" else "monarch_rule"
            return r["action_category"], src, ""
    # Merchant history (learned from the ledger or imported; exact /
    # word-boundary prefix match on the cleaned merchant name; the MIXED
    # sentinel is not a category)
    best = None
    for key, m in merch.items():
        if not key or key in MERCHANT_SKIP:
            continue
        if name == key or name.startswith(key + " ") or key.startswith(name + " "):
            if best is None or len(key) > len(best[0]):
                best = (key, m)
    if best:
        m = best[1]
        dft = m.get("default_category") or ""
        if dft and dft != "MIXED — review/split":
            return dft, "monarch_history", ""
        base = plaid_map(t)
        return base, "plaid_map", "split_candidate"
    if any(tok in name for tok in MIXED_TOKENS):
        base = plaid_map(t)
        return base, "plaid_map", "split_candidate"
    # Plaid fallback
    base = plaid_map(t)
    if base:
        return base, "plaid_map", ""
    return "Uncategorized: Excluded from budget", "none", "uncategorized"

# The decision chain speaks the original deployment's category names;
# a fresh deployment's starter pack (S10) uses plainer ones. When the
# chain's answer is not a category this deployment has, fall back to
# the starter-pack equivalent if it exists -- never invent a category.
CATEGORY_ALIASES = {
    "Coffee Shops": "Coffee & Snacks", "Restaurants & Bars": "Dining Out",
    "Gas": "Gas & Fuel", "Car Charging": "Gas & Fuel",
    "Shopping": "Home Supplies", "Medical": "Medical & Pharmacy",
    "Utilities": "Electricity", "Gas & Electric": "Electricity",
    "Internet & Cable": "Internet", "Rent": "Rent & Mortgage",
    "Cash & ATM": "Bank & Card Fees", "Financial Fees": "Bank & Card Fees",
    "Interest": "Other Income", "Fun & Games": "Entertainment",
    "Travel & Vacation": "Travel", "Charitable Giving": "Donations",
    "Taxi & Ride Shares": "Public Transit & Parking",
    "Parking": "Public Transit & Parking", "Loan Payment": "Bank & Card Fees",
    "Miscellaneous": "Home Supplies", "Personal Care": "Clothing",
    "Home Improvement": "Home Supplies",
}


def categorize(t, refs, acct_name):
    cat, src, review = _categorize(t, refs, acct_name)
    cat_by_name = refs[0]
    if cat and cat_by_name and cat not in cat_by_name:
        alias = CATEGORY_ALIASES.get(cat)
        if alias and alias in cat_by_name:
            return alias, src, review
        return "Uncategorized: Excluded from budget", "none", "uncategorized"
    return cat, src, review


# ------------------------------------------------------------------ pairing

def pair_transfers(rows):
    """rows: list of ledger dicts (mutable). Pairs opposite-sign equal amounts
    across accounts within 3 days where either side looks like a transfer."""
    def looks_transfer(r):
        pfc = r.get("_pfc", "")
        raw = norm(r.get("description_raw"))
        return pfc.startswith("TRANSFER") or "payment" in raw or "transfer" in raw \
            or "online pymt" in raw or "withdrawal to" in raw or "deposit from" in raw
    by_amt = defaultdict(list)
    for i, r in enumerate(rows):
        by_amt[round(abs(r["amount"]), 2)].append(i)
    pair_n = 0
    used = set()
    for amt, idxs in by_amt.items():
        for i in idxs:
            if i in used:
                continue
            ri = rows[i]
            for j in idxs:
                if j <= i or j in used:
                    continue
                rj = rows[j]
                if ri["account_id"] == rj["account_id"]:
                    continue
                if (ri["amount"] > 0) == (rj["amount"] > 0):
                    continue
                if abs((date.fromisoformat(ri["date"]) - date.fromisoformat(rj["date"])).days) > 3:
                    continue
                if not (looks_transfer(ri) or looks_transfer(rj)):
                    continue
                pair_n += 1
                pid = f"TP-{pair_n:04d}"
                card = "credit" in ri["_acct_type"] or "credit" in rj["_acct_type"]
                for r in (ri, rj):
                    r["transfer_pair_id"] = pid
                    r["category"] = "Credit Card Payment" if card else "Transfer"
                    r["category_source"] = "transfer_pair"
                    r["needs_review"] = ""
                used.add(i); used.add(j)
                break
    # unpaired transfer-ish rows: brokerage/IRA/HSA internal sweeps are routine
    # (money-market movements with no separate counterpart) -- categorize and
    # move on. Only bank/card unpaired legs go to the review queue (SS13.2.3).
    for r in rows:
        if r["transfer_pair_id"] or not looks_transfer(r) or not r["_pfc"].startswith("TRANSFER"):
            continue
        raw = norm(r.get("description_raw"))
        # Deployment-specific explanations live in the optional
        # instance_rules module (design doc S10); the generic core only
        # knows generic patterns like card statement credits.
        try:
            import instance_rules
            _expl = instance_rules.explain_unpaired(r)
        except Exception:
            _expl = None
        if _expl:
            for _k in ("category", "category_source", "needs_review", "note"):
                if _k in _expl:
                    r[_k] = _expl[_k]
            continue
        if "statement credit" in raw:
            r["category"] = "Credit Card Payment"
            r["category_source"] = "transfer_pair"
            r["needs_review"] = ""
            continue
        # Never overwrite a category the decision order already assigned
        # (ATM -> Cash & ATM, Veerpal Kaur -> Child Care, Remitly -> rule, ...)
        if r["category_source"] in ("standing_ruling", "monarch_rule", "monarch_history") \
                or (r["category_source"] == "plaid_map" and r["category"] not in ("", "Uncategorized: Excluded from budget")):
            continue
        r["category"] = "Transfer"
        r["category_source"] = "transfer_pair"
        if any(k in r["_acct_type"] for k in ("brokerage", "ira", "roth", "hsa", "cd")):
            r["needs_review"] = ""
            r["note"] = "brokerage/internal sweep — no counterpart transaction expected"
        else:
            r["needs_review"] = "unpaired_transfer"
    return pair_n


# --------------------------------------------------------------------- main

def plaid_pull(start, end):
    out = subprocess.run([PLAID, "transactions-get", "--start-date", start, "--end-date", end],
                         capture_output=True, text=True, timeout=300)
    d = json.loads(out.stdout)
    return d.get("body", d)


def existing_refs():
    vals = S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000")
    refs = set()
    for r in vals[1:]:
        if len(r) > 17 and r[17]:
            refs.add(r[17])
    return refs, len(vals) - 1 if vals else 0


def run(start, end, mode, json_out=False):
    refs = load_refs()
    cat_by_name, _, _, acct_by_mask = refs
    body = plaid_pull(start, end)
    plaid_accts = {a["account_id"]: a for a in body.get("accounts", [])}
    seen, existing_n = existing_refs()
    new_rows = []
    skipped = 0
    for t in body.get("transactions", []):
        ref = t.get("transaction_id", "")
        if ref in seen:
            skipped += 1
            continue
        pa = plaid_accts.get(t.get("account_id"), {})
        acct_row = acct_by_mask.get(str(pa.get("mask", "")), {})
        acct_id = acct_row.get("account_id", "")
        acct_name = acct_row.get("name") or f"{pa.get('name','')} (...{pa.get('mask','')})"
        cat, src, review = categorize(t, refs, acct_name)
        catinfo = cat_by_name.get(cat, {})
        new_rows.append({
            "txn_id": "pl_" + ref[-12:],
            "date": t.get("date", ""),
            "account_id": acct_id,
            "account_name": acct_name,
            "merchant_clean": t.get("merchant_name") or t.get("name", ""),
            "description_raw": t.get("name", ""),
            "amount": t.get("amount", 0),
            "category": cat,
            "group": catinfo.get("group", ""),
            "category_source": src,
            "split_parent_id": "", "is_split_child": "No",
            "transfer_pair_id": "",
            "exclude_from_reports": "Yes" if (catinfo.get("exclude_from_budget") == "Yes"
                                              or catinfo.get("type") in ("transfer",)) else "No",
            "needs_review": review,
            "note": "",
            "source": "plaid",
            "source_ref": ref,
            "created_at": date.today().isoformat(),
            "updated_at": date.today().isoformat(),
            "tags": "",
            "reviewed": "Yes",
            "_pfc": (t.get("personal_finance_category") or {}).get("primary", ""),
            "_acct_type": (pa.get("subtype", "") or "").lower(),
        })
    pairs = pair_transfers(new_rows)
    for r in new_rows:
        if r["category"] in ("Transfer", "Credit Card Payment"):
            r["exclude_from_reports"] = "Yes"
        # reviewed (v2 SS4.4): No only for rows a human must decide on
        r["reviewed"] = "No" if r["needs_review"] in ("uncategorized", "unpaired_transfer") else "Yes"
    new_rows.sort(key=lambda r: r["date"], reverse=True)
    cols = ["txn_id", "date", "account_id", "account_name", "merchant_clean", "description_raw",
            "amount", "category", "group", "category_source", "split_parent_id", "is_split_child",
            "transfer_pair_id", "exclude_from_reports", "needs_review", "note", "source",
            "source_ref", "created_at", "updated_at", "tags", "reviewed"]
    values = [[r[c] for c in cols] for r in new_rows]
    for i in range(0, len(values), 200):
        S.append_values(S.LEDGER_ID, "TRANSACTIONS!A1", values[i:i + 200])
    # review queue: only items a human must decide. split_candidate rows stay
    # flagged in the ledger and are counted in the weekly review, not queued
    # one-by-one (Amazon alone would flood it).
    rq = []
    for n, r in enumerate([r for r in new_rows if r["needs_review"] in ("uncategorized", "unpaired_transfer")], 1):
        rq.append([f"RQ-{r['date']}-{n:03d}", date.today().isoformat(), r["txn_id"], r["date"],
                   r["account_name"], r["merchant_clean"], r["amount"], r["needs_review"],
                   "", "open", "", ""])
    for i in range(0, len(rq), 200):
        if rq:
            S.append_values(S.LEDGER_ID, "REVIEW_QUEUE!A1", rq[i:i + 200])
    # suggestions for any open review items (incl. the ones just queued)
    errors = []
    try:
        n_sug = len(suggest_review(quiet=True))
    except Exception as e:  # a suggestion failure must never break the sync
        print(f"suggest_review failed: {e}", file=sys.stderr)
        errors.append(f"suggest_review: {e}")
        n_sug = -1
    n_bal, n_snap = refresh_balances(body)
    # Quota discipline (2026-12-18): the rollup rewrites and the net-worth
    # snapshot cost ~10 Sheets calls. On a no-change short-window (hourly)
    # run they would rewrite identical data, so they only run when this
    # sync actually added transactions or paired transfers, or on the
    # daily wide-window run (days >= 14), which always reconciles fully.
    window_days = (date.fromisoformat(end) - date.fromisoformat(start)).days
    data_changed = bool(new_rows) or bool(pairs) or window_days >= 14
    if data_changed:
        write_actuals()
        try:
            write_monthly_merchant()
        except Exception as e:  # a rollup failure must never break the sync
            print(f"monthly_merchant failed: {e}", file=sys.stderr)
            errors.append(f"monthly_merchant: {e}")
    # net worth (v2 SS11): refresh the FX rate (unless pinned) and accrue
    # today's NET_WORTH_SNAPSHOTS row. Guarded like the suggestion pass --
    # a net-worth failure must never fail the sync.
    nw_info = {}
    if data_changed:
        try:
            settings = load_settings()
            _, fx_note = refresh_fx(settings)
            nw = snapshot_net_worth(settings)
            nw_info = {"net_worth_usd": nw["total_usd"], "fx_usd_inr": nw["fx_usd_inr"],
                       "fx_note": fx_note}
        except Exception as e:
            print(f"networth failed: {e}", file=sys.stderr)
            errors.append(f"networth: {e}")
    # Self-learned merchant history (S10): when this sync added rows, fold
    # any newly confirmed merchants into MERCHANTS so the history level of
    # the chain keeps working with no external app's export. Guarded: a
    # learn failure never fails the sync.
    if new_rows:
        try:
            learn_merchants(quiet=True)
        except Exception as e:
            print(f"learn_merchants failed: {e}", file=sys.stderr)
            errors.append(f"learn_merchants: {e}")
    state = {"last_run": date.today().isoformat(), "mode": mode,
             "pulled": len(body.get("transactions", [])), "added": len(new_rows),
             "skipped_existing": skipped, "pairs": pairs,
             "review_items": len(rq), "new_review_items": len(rq),
             "open_items_with_suggestions": n_sug,
             "balances_updated": n_bal, "snapshots_written": n_snap,
             "net_worth_usd": nw_info.get("net_worth_usd"),
             "fx_usd_inr": nw_info.get("fx_usd_inr"),
             "fx_note": nw_info.get("fx_note", ""),
             "errors": errors}
    with open(STATE_PATH, "w") as f:
        json.dump(state, f, indent=1)
    print(json.dumps(state) if json_out else json.dumps(state, indent=1))


def refresh_balances(body):
    """v2 SS4.1: pull Plaid balances from the transactions payload, update
    ACCOUNTS.current_balance / balance_updated_at, and write today's
    BALANCE_SNAPSHOTS rows (same-day re-runs replace, never duplicate).
    Plaid lists Schwab twice (two linked items, slightly different figures);
    the later occurrence is the complete item (incl. HSA), so last wins."""
    bal = {}
    for a in body.get("accounts", []):
        if a.get("mask"):
            bal[a["mask"]] = (a.get("balances") or {}).get("current")
    if not bal:
        return 0, 0
    today = date.today().isoformat()
    accts = S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100")
    kl = []
    priced = {}
    for r in accts[1:]:
        m = re.search(r"(\d{4})", r[3] if len(r) > 3 else "")
        b = bal.get(m.group(1)) if m else None
        if b is not None:
            priced[r[0]] = b
            kl.append([b, today])
        else:
            kl.append([r[10] if len(r) > 10 else "", r[11] if len(r) > 11 else ""])
    if kl:
        S.update_values(S.LEDGER_ID, f"ACCOUNTS!K2:L{1 + len(kl)}", kl)
    snaps = S.get_values(S.LEDGER_ID, "BALANCE_SNAPSHOTS!A1:D100000")
    hdr = snaps[0] if snaps else ["date", "account_id", "balance", "source"]
    keep = [r for r in snaps[1:] if not (r and r[0] == today and len(r) > 1 and r[1] in priced)]
    new = [[today, aid, b, "plaid"] for aid, b in priced.items()]
    S.update_values(S.LEDGER_ID, "BALANCE_SNAPSHOTS!A1", [hdr] + keep + new)
    return len(priced), len(new)


def _median(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def detect_recurring():
    """v2 SS4.2: group ledger by merchant+account; a series qualifies with
    >=3 occurrences, median interval 6-400 days, interval jitter <=35%.
    Expense series need amounts within +-25% of the median. Income series
    (money-in: median amount negative) are judged mainly on timing --
    amounts within +-60% -- because pay varies (e.g. parental-leave
    VDI/top-up structure); same-day income credits from one
    merchant+account are first merged into a single pay event, since a
    payday split into a regular + top-up credit is one occurrence.
    New detections land as to_review (D11); existing rows are matched on
    merchant+account_id, never duplicated, and rows whose status is no
    longer to_review are preserved verbatim."""
    vals = S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000")
    rows = rows_to_dicts(vals)
    groups = defaultdict(list)
    for r in rows:
        if not r.get("merchant_clean") or not r.get("date"):
            continue
        try:
            amt = float(r["amount"])
            d = date.fromisoformat(r["date"])
        except (TypeError, ValueError):
            continue
        groups[(r["merchant_clean"], r.get("account_id", ""))].append((d, amt, r.get("category", "")))
    found = []
    for (merchant, acct_id), items in sorted(groups.items()):
        if len(items) < 3:
            continue
        items.sort()
        raw_med = _median([a for _, a, _ in items])
        if raw_med == 0:
            continue
        is_income = raw_med < 0
        if is_income:
            # merge same-day credits into one pay event (see docstring)
            by_day = {}
            for d, a, c in items:
                if d in by_day:
                    by_day[d][0] += a
                else:
                    by_day[d] = [a, c]
            items = sorted((d, v[0], v[1]) for d, v in by_day.items())
            if len(items) < 3:
                continue
        amts = [a for _, a, _ in items]
        med_amt = _median(amts)
        if med_amt == 0:
            continue
        var_pct = max(abs(a - med_amt) for a in amts) / abs(med_amt) * 100
        if var_pct > (60 if is_income else 25):
            continue
        intervals = [(items[i + 1][0] - items[i][0]).days for i in range(len(items) - 1)]
        med_int = _median(intervals)
        if not (6 <= med_int <= 400):
            continue
        jitter = (max(intervals) - min(intervals)) / med_int if med_int else 1
        if jitter > 0.35:
            continue
        cadence = ("weekly" if med_int <= 10 else "biweekly" if med_int <= 18 else
                   "monthly" if med_int <= 45 else "quarterly" if med_int <= 100 else "yearly")
        cats = defaultdict(int)
        for _, _, c in items:
            cats[c] += 1
        last = items[-1][0]
        found.append({
            "merchant": merchant, "account_id": acct_id,
            "category": max(cats, key=cats.get), "cadence": cadence,
            "typical_amount": round(med_amt, 2), "amount_variance_pct": round(var_pct, 1),
            "last_date": last.isoformat(),
            "next_expected_date": (last + timedelta(days=int(round(med_int)))).isoformat(),
            "is_income": "Yes" if is_income else "No",
        })
    existing = S.get_values(S.LEDGER_ID, "RECURRING!A1:K10000")
    hdr = existing[0] if existing else ["recurring_id", "merchant", "account_id", "category",
                                        "cadence", "typical_amount", "amount_variance_pct",
                                        "last_date", "next_expected_date", "status", "is_income"]
    preserved, review_by_key, max_n = [], {}, 0
    for r in existing[1:]:
        if not r or not r[0]:
            continue
        m = re.match(r"REC-(\d+)", r[0])
        if m:
            max_n = max(max_n, int(m.group(1)))
        if len(r) > 9 and r[9] in ("active", "ignored"):
            preserved.append(r)  # decided rows are never overwritten
        elif len(r) > 2:
            review_by_key[(r[1], r[2])] = r
    pkeys = {(r[1], r[2]) for r in preserved}
    out = list(preserved)
    for f in found:
        key = (f["merchant"], f["account_id"])
        if key in pkeys:
            continue
        old = review_by_key.get(key)
        if old:
            # still-qualifying to_review row: keep its id and status,
            # refresh the computed stats in place (no duplicate)
            rid = old[0]
            status = old[9] if len(old) > 9 else "to_review"
        else:
            max_n += 1
            rid, status = f"REC-{max_n:03d}", "to_review"
        out.append([rid, f["merchant"], f["account_id"], f["category"],
                    f["cadence"], f["typical_amount"], f["amount_variance_pct"],
                    f["last_date"], f["next_expected_date"], status, f["is_income"]])
    S.update_values(S.LEDGER_ID, "RECURRING!A1", [hdr] + out)
    if len(existing) - 1 > len(out):
        S.update_values(S.LEDGER_ID, f"RECURRING!A{2 + len(out)}:K{len(existing)}",
                        [[""] * 11] * (len(existing) - 1 - len(out)))
    print(json.dumps({"detected": len(found), "written_to_review": len(out) - len(preserved),
                      "preserved": len(preserved),
                      "series": [{k: f[k] for k in ("merchant", "account_id", "cadence", "typical_amount",
                                                     "amount_variance_pct",
                                                     "last_date", "next_expected_date", "is_income")}
                                 for f in found]}, indent=1))
    return found


# ------------------------------------------------------- review suggestions

RQ_SUGGEST_COLS = ["suggested_action", "suggested_category",
                   "suggestion_reason", "suggestion_confidence"]


def _money(x):
    return f"${abs(float(x)):,.2f}"


def _find_leg(txn, rows, same_account):
    """Opposite-sign, equal-|amount| transaction within +-3 days.
    same_account=False -> the transfer-leg search (different account);
    same_account=True -> an offsetting entry in the same account."""
    try:
        amt = float(txn["amount"])
        d0 = date.fromisoformat(txn["date"])
    except (TypeError, ValueError):
        return None
    best = None
    for r in rows:
        if r.get("txn_id") == txn.get("txn_id"):
            continue
        if (r.get("account_id") == txn.get("account_id")) != same_account:
            continue
        try:
            a2 = float(r["amount"])
            d2 = date.fromisoformat(r["date"])
        except (TypeError, ValueError):
            continue
        if abs(abs(a2) - abs(amt)) >= 0.005 or (a2 > 0) == (amt > 0):
            continue
        gap = abs((d2 - d0).days)
        if gap <= 3 and (best is None or gap < best[0]):
            best = (gap, r)
    return best[1] if best else None


def _suggest_unpaired(txn, rows, acct_names_norm):
    amt = float(txn["amount"])
    merchant = txn.get("merchant_clean", "")
    text = norm(merchant + " " + txn.get("description_raw", ""))
    leg = _find_leg(txn, rows, same_account=False)
    if leg:
        if amt > 0:
            reason = (f"Matching leg found: {_money(leg['amount'])} arrived in "
                      f"{leg['account_name']} on {leg['date']} ('{leg['description_raw']}') — "
                      f"the other side of this transfer.")
        else:
            reason = (f"Matching leg found: {_money(leg['amount'])} left "
                      f"{leg['account_name']} on {leg['date']} ('{leg['description_raw']}') — "
                      f"the other side of this transfer.")
        return "mark_transfer", "", reason, "high"
    off = _find_leg(txn, rows, same_account=True)
    if off:
        return ("none", "",
                f"No leg in another account. The offsetting {_money(off['amount'])} entry from "
                f"{off['merchant_clean']} landed in this same account on {off['date']} — this looks "
                f"like money going out and coming back (a return), not a transfer between your "
                f"accounts, so it needs your call.", "low")
    if "interactive brokers" in text or "interactive brok" in text:
        return ("mark_transfer", "",
                f"Funding transfer to Interactive Brokers (bank description "
                f"'{txn.get('description_raw', '')}'). No matching leg is visible because "
                f"Interactive Brokers is not one of the Plaid-linked accounts feeding this "
                f"ledger, so the receiving side never arrives.", "medium")
    if "schwab" in text and "brokerage" in text:
        if amt > 0:
            return ("mark_transfer", "",
                    f"Funding transfer to the Schwab brokerage account. Searched all accounts "
                    f"for a matching {_money(amt)} credit within 3 days of {txn['date']} — none "
                    f"found; the Schwab-side credit does not appear as a separate transaction in "
                    f"the ledger.", "medium")
        return ("mark_transfer", "",
                f"Money coming back from the Schwab brokerage account (a withdrawal into "
                f"checking). Searched the Schwab accounts in the ledger for a matching "
                f"{_money(amt)} debit within 3 days of {txn['date']} — none appears; the "
                f"brokerage-side debit does not reach the ledger as a separate transaction.",
                "medium")
    if "brokerage" in text:
        return ("mark_transfer", "",
                f"Brokerage funding pattern ('{merchant}'). Searched all accounts for a matching "
                f"{_money(amt)} opposite leg within 3 days of {txn['date']} — none found; the "
                f"receiving account is not Plaid-linked, so its side never reaches the ledger.",
                "medium")
    if "check" in text and ("cashed" in text or "#" in txn.get("description_raw", "")):
        return ("none", "",
                f"Paper check cashed on {txn['date']} for {_money(amt)}. A cashed check has no "
                f"electronic counterpart leg to pair with, and the bank description names no "
                f"payee — this needs a category from you, not a transfer pairing.", "low")
    if "deposit from" in text or "withdrawal to" in text:
        return ("mark_transfer", "",
                f"Internal bank transfer by description ('{txn.get('description_raw', '')}'), but "
                f"no matching opposite leg was found in the ledger within 3 days — the other "
                f"account's side may not have been pulled.", "low")
    return ("none", "",
            f"Searched all accounts for an opposite {_money(amt)} leg within 3 days of "
            f"{txn['date']} — none found — and this does not match a known brokerage-funding "
            f"pattern; the bank description gives nothing beyond '{merchant}'.", "low")


def _suggest_uncategorized(txn, rows, refs):
    _, rules, merch, _ = refs
    name = norm(txn.get("merchant_clean") or txn.get("description_raw"))
    raw = norm(txn.get("description_raw"))
    merchant_label = txn.get("merchant_clean", "")
    # (a) MERCHANTS map / Monarch history for this merchant
    best = None
    for key, m in merch.items():
        if not key or key in MERCHANT_SKIP:
            continue
        if name == key or name.startswith(key + " ") or key.startswith(name + " "):
            if best is None or len(key) > len(best[0]):
                best = (key, m)
    if best:
        m = best[1]
        dft = (m.get("default_category") or "").strip()
        mix = (m.get("recent_category_mix") or "").strip()
        try:
            sampled = int(m.get("sampled_recent") or 0)
        except ValueError:
            sampled = 0
        try:
            share = float(m.get("default_share") or 0)
        except ValueError:
            share = 0.0
        if dft == "MIXED — review/split":
            return ("none", "",
                    f"merchant history for {merchant_label} is genuinely mixed ({mix}) — no "
                    f"single category honestly fits; mixed merchants are usually split with a "
                    f"receipt.", "low")
        if dft:
            cnt = None
            for part in mix.split(","):
                part = part.strip()
                if part.startswith(dft + " "):
                    try:
                        cnt = int(part[len(dft) + 1:])
                    except ValueError:
                        cnt = None
            if cnt is not None and sampled:
                evidence = f"history shows {cnt} of {sampled} sampled {merchant_label} transactions as {dft}."
            else:
                evidence = (f"The merchant map defaults {merchant_label} to {dft} "
                            f"({share:.0%} of {sampled} sampled transactions).")
            conf = "high" if (share >= 0.8 and sampled >= 5) else \
                   "medium" if (share >= 0.5 and sampled >= 3) else "low"
            return "set_category", dft, evidence, conf
    # (a2) the ledger's own categorized history for this merchant/description
    # (rows still awaiting review are not precedent). Strongest sub-case: an
    # exact-amount opposite-sign entry in the same account under the same
    # bank description within 31 days -- almost certainly a refund of it.
    others = [r for r in rows
              if r.get("txn_id") != txn.get("txn_id")
              and not (r.get("needs_review") or "").strip()
              and (r.get("category") or "").strip() not in ("", "Uncategorized: Excluded from budget")
              and (norm(r.get("merchant_clean")) == name or norm(r.get("description_raw")) == raw)]
    amt = float(txn["amount"])
    d0 = date.fromisoformat(txn["date"])
    for r in others:
        try:
            a2 = float(r["amount"])
            d2 = date.fromisoformat(r["date"])
        except (TypeError, ValueError):
            continue
        if r.get("account_id") == txn.get("account_id") and (a2 > 0) != (amt > 0) \
                and abs(abs(a2) - abs(amt)) < 0.005 and abs((d2 - d0).days) <= 31 \
                and norm(r.get("description_raw")) == raw:
            return ("set_category", r["category"],
                    f"This {_money(amt)} {'credit' if amt < 0 else 'charge'} matches the "
                    f"{_money(a2)} '{r['description_raw']}' entry on the same account on "
                    f"{r['date']} — almost certainly its refund. That entry was filed as "
                    f"{r['category']}, so the refund belongs there too if it is the same "
                    f"purchase.", "low")
    ledger_note = ""
    if others:
        cats = {r["category"] for r in others}
        if len(cats) == 1:
            cat = others[0]["category"]
            recent = max(others, key=lambda r: r["date"])
            src = recent.get("category_source", "")
            src_txt = {"plaid_map": "from the bank's own classification (Plaid)",
                       "monarch_history": "from merchant history",
                       "monarch_rule": "by a rule",
                       "standing_ruling": "by a standing ruling"}.get(src, f"(source: {src})")
            conf = "medium" if src in ("monarch_history", "monarch_rule", "standing_ruling") else "low"
            return ("set_category", cat,
                    f"{merchant_label} is not in the merchant map, but "
                    f"{len(others)} other categorized transaction(s) under this name were all "
                    f"filed as {cat} — most recently a {_money(recent['amount'])} entry on "
                    f"{recent['date']}, categorized {src_txt}.", conf)
        ledger_note = (f" The ledger's own categorized history for {merchant_label} disagrees "
                       f"({', '.join(sorted(cats))}), so it offers no precedent either.")
    # (b) standing ruling or other sheet rule that covers it now (standing
    # rulings are RULES rows with source "standing_ruling")
    t = {"merchant_name": txn.get("merchant_clean", ""), "name": txn.get("description_raw", ""),
         "amount": float(txn["amount"])}
    for r in rules:
        if r.get("source") == "standing_ruling" and r.get("action_category") \
                and rule_matches(r, t, txn.get("account_name", "")):
            return ("set_category", r["action_category"],
                    f"Your standing ruling files {merchant_label} under "
                    f"{r['action_category']}.", "medium")
    for r in rules:
        if r.get("source") != "standing_ruling" and r.get("action_category") \
                and rule_matches(r, t, txn.get("account_name", "")):
            return ("set_category", r["action_category"],
                    f"Rule {r.get('rule_id', '')} ('{r.get('name', '')}') covers this "
                    f"merchant and files it as {r['action_category']}.", "medium")
    # (c) Plaid PFC: not persisted in the ledger, and any transaction whose
    # PFC mapped to a category never reaches the queue (plaid_map is the
    # categorization fallback), so there is no PFC evidence to cite here.
    # (d) no precedent — but cite concrete ledger evidence where it exists
    amt = float(txn["amount"])
    off = _find_leg(txn, rows, same_account=True)
    if off and norm(off.get("merchant_clean")) == name:
        return ("none", "",
                f"No merchant history or rule covers {merchant_label}. This {_money(amt)} credit "
                f"on {txn['date']} offsets the {_money(off['amount'])} charge from "
                f"{off['merchant_clean']} in this same account on {off['date']} — likely that "
                f"payment being returned, not new income. Your decision sets the precedent.",
                "low")
    if amt < 0:
        d0 = date.fromisoformat(txn["date"])
        cluster = []
        for r in rows:
            if r.get("txn_id") == txn.get("txn_id"):
                continue
            try:
                a2 = float(r["amount"])
                d2 = date.fromisoformat(r["date"])
            except (TypeError, ValueError):
                continue
            if a2 < 0 and abs(a2 - amt) < 0.005 and abs((d2 - d0).days) <= 7 \
                    and norm(r.get("merchant_clean")) != name:
                cluster.append(r)
        if len(cluster) >= 2:
            who = ", ".join(sorted({c["merchant_clean"] for c in cluster}))
            return ("none", "",
                    f"No history for this merchant yet — your decision sets the precedent. "
                    f"Notably, {len(cluster)} other credits of exactly {_money(amt)} arrived "
                    f"from different people ({who}) within a week of {txn['date']}, which looks "
                    f"like a shared expense being split.", "low")
    n_same = sum(1 for r in rows if norm(r.get("merchant_clean")) == name)
    if n_same <= 1 and not ledger_note:
        return ("none", "",
                f"{merchant_label} appears just once in the ledger — this {_money(amt)} "
                f"{'credit' if amt < 0 else 'charge'} on {txn['date']} — with no merchant "
                f"history, rule, or standing ruling covering it. No history for this merchant "
                f"yet — your decision sets the precedent.", "low")
    return ("none", "",
            f"No merchant history, rule, or standing ruling covers {merchant_label}; the "
            f"ledger's other transaction(s) under this name are also uncategorized."
            f"{ledger_note} No history for this merchant yet — your decision sets the "
            f"precedent.", "low")


def compute_suggestion(item, txn, rows, refs, acct_names_norm):
    if item.get("issue") == "unpaired_transfer":
        return _suggest_unpaired(txn, rows, acct_names_norm)
    return _suggest_uncategorized(txn, rows, refs)


def suggest_review(quiet=False):
    """Fill suggested_action / suggested_category / suggestion_reason /
    suggestion_confidence (REVIEW_QUEUE columns M-P) for every open item
    that lacks them. Idempotent; resolved items are never touched."""
    hdr_vals = S.get_values(S.LEDGER_ID, "REVIEW_QUEUE!A1:P1")
    hdr = (hdr_vals[0] if hdr_vals else []) + [""] * 16
    if hdr[12:16] != RQ_SUGGEST_COLS:
        S.update_values(S.LEDGER_ID, "REVIEW_QUEUE!M1:P1", [RQ_SUGGEST_COLS])
    vals = S.get_values(S.LEDGER_ID, "REVIEW_QUEUE!A1:P300")
    if not vals:
        print(json.dumps({"filled": 0, "open_items": []}))
        return []
    full_hdr = vals[0] + [""] * (16 - len(vals[0]))
    items = []
    for i, r in enumerate(vals[1:], start=2):
        d = dict(zip(full_hdr, r + [""] * (16 - len(r))))
        d["_row"] = i
        items.append(d)
    txn_rows = rows_to_dicts(S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000"))
    by_txn = {r["txn_id"]: r for r in txn_rows}
    refs = load_refs()
    accts = rows_to_dicts(S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100"))
    acct_names_norm = {norm(a.get("name", "") + " " + a.get("institution", "")) for a in accts}
    filled, report = 0, []
    for it in items:
        if (it.get("status") or "").strip() != "open":
            continue
        txn = by_txn.get(it.get("txn_id", ""))
        if txn is None:
            sug = ("none", "", "The underlying transaction was not found in the ledger, "
                               "so no evidence could be checked.", "low")
        else:
            sug = compute_suggestion(it, txn, txn_rows, refs, acct_names_norm)
        if not (it.get("suggested_action") or "").strip():
            S.update_values(S.LEDGER_ID, f"REVIEW_QUEUE!M{it['_row']}:P{it['_row']}",
                            [[sug[0], sug[1], sug[2], sug[3]]])
            filled += 1
        report.append({"item_id": it.get("item_id"), "issue": it.get("issue"),
                       "merchant": it.get("merchant"), "amount": it.get("amount"),
                       "suggested_action": sug[0], "suggested_category": sug[1],
                       "suggestion_reason": sug[2], "suggestion_confidence": sug[3]})
    if not quiet:
        print(json.dumps({"filled": filled, "open_items": report}, indent=1))
    return report


def _write_table(spreadsheet_id, title, out):
    """Write a full table at A1, CLEARING any stale rows below it. The tail
    must go through values.clear: writing "" cells does not remove stale
    content reliably (2026-12-18: a block of USER_ENTERED date-mangled
    '2026-4' ACTUALS rows survived two blanking passes that way)."""
    old = S.get_values(spreadsheet_id, f"{title}!A1:A10000")
    S.update_values(spreadsheet_id, f"{title}!A1", out)
    if len(old) > len(out):
        last_col = chr(ord("A") + len(out[0]) - 1)
        S.clear_values(spreadsheet_id, f"{title}!A{len(out) + 1}:{last_col}{len(old)}")


def write_actuals():
    vals = S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000")
    rows = rows_to_dicts(vals)
    agg = {}
    for r in rows:
        try:
            amt = float(r["amount"])
        except (TypeError, ValueError):
            continue
        key = (r["date"][:7], r["category"], r["group"], r["exclude_from_reports"])
        a = agg.setdefault(key, [0.0, 0.0, 0])
        if amt > 0:
            a[0] += amt
        else:
            a[1] += -amt
        a[2] += 1
    out = [["month", "category", "group", "spent_out", "received_in", "txn_count",
            "excluded_from_budget", "note"],
           ["", "", "", "", "", "", "", "Written by the budget-app sync engine from the Household Transactions ledger. "
            "Ledger category 'Gas' covers the plan sheet's Car Charging + Gas lines. Transfers and card payments are excluded."]]
    for (month, cat, grp, excl), (out_amt, in_amt, n) in sorted(agg.items()):
        out.append(["'" + month, cat, grp, round(out_amt, 2), round(in_amt, 2), n, excl, ""])
    # Budget-folder restructure (2026-12-18, the user's ruling): two workbooks
    # in the shared "Budget" folder -- "Plan" (monthly budget, income, net
    # worth; human-facing) and "Ledger" (internal machine state, incl.
    # ACTUALS, which the engine regenerates from TRANSACTIONS).
    S.ensure_tab(S.LEDGER_ID, "ACTUALS")
    _write_table(S.LEDGER_ID, "ACTUALS", out)


def write_monthly_merchant():
    """Monthly per-merchant rollup (scale design, budget-app-design.md SS7):
    one row per (month, merchant, excluded flag), regenerated from
    TRANSACTIONS each sync like ACTUALS. Lets history views (merchant
    monthly bars) read a compact table instead of every raw transaction
    once the ledger grows; transfer legs are skipped (not merchant
    activity)."""
    vals = S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000")
    rows = rows_to_dicts(vals)
    agg = {}
    for r in rows:
        if r.get("transfer_pair_id"):
            continue
        try:
            amt = float(r["amount"])
        except (TypeError, ValueError):
            continue
        merchant = (r.get("merchant_clean") or "").strip()
        if not merchant:
            continue
        key = (r["date"][:7], merchant, r["exclude_from_reports"])
        a = agg.setdefault(key, [0.0, 0.0, 0])
        if amt > 0:
            a[0] += amt
        else:
            a[1] += -amt
        a[2] += 1
    out = [["month", "merchant", "spent_out", "received_in", "txn_count",
            "excluded_from_budget", "note"],
           ["", "", "", "", "", "", "Written by the budget-app sync engine: "
            "monthly merchant rollup from TRANSACTIONS (transfers skipped)."]]
    for (month, merchant, excl), (out_amt, in_amt, n) in sorted(agg.items()):
        out.append(["'" + month, merchant, round(out_amt, 2), round(in_amt, 2), n, excl, ""])
    S.ensure_tab(S.LEDGER_ID, "MONTHLY_MERCHANT")
    _write_table(S.LEDGER_ID, "MONTHLY_MERCHANT", out)


# ------------------------------------------------------- net worth (SS11)

NW_SNAP_HEADER = ["date", "total_usd", "assets_usd", "liabilities_usd", "fx_usd_inr"]
FX_API = "https://api.frankfurter.app/latest?from=USD&to=INR"


def _num(x):
    """Parse a sheet cell as a float; None when blank or unparseable."""
    if x is None:
        return None
    try:
        return float(str(x).replace("$", "").replace(",", "").strip())
    except ValueError:
        return None


def load_settings():
    rows = rows_to_dicts(S.get_values(S.LEDGER_ID, "SETTINGS!A1:C200"))
    return {r["key"]: r.get("value", "") for r in rows if r.get("key")}


def _set_setting(key, value):
    vals = S.get_values(S.LEDGER_ID, "SETTINGS!A1:A200")
    for i, r in enumerate(vals):
        if r and r[0] == key:
            S.update_values(S.LEDGER_ID, f"SETTINGS!B{i + 1}", [[value]])
            return
    S.append_values(S.LEDGER_ID, "SETTINGS!A1", [[key, value, ""]])


def _fx_pair(settings):
    """The deployment's FX pair as (base, quote). Generic rule (S10): the
    pair is a SETTINGS value (`fx_pair`, e.g. "USD/INR"), never hard-coded;
    it defaults to USD/INR only because the original deployment uses it.
    The applied rate is stored under fx_usd_inr for that pair (the original
    key), otherwise under fx_rate."""
    pair = str(settings.get("fx_pair") or "USD/INR").upper()
    parts = [p.strip() for p in pair.split("/") if p.strip()]
    if len(parts) != 2:
        return "USD", "INR"
    return parts[0], parts[1]


def _fx_rate(settings):
    base, quote = _fx_pair(settings)
    if (base, quote) == ("USD", "INR"):
        return _num(settings.get("fx_usd_inr"))
    return _num(settings.get("fx_rate")) or _num(settings.get("fx_usd_inr"))


def refresh_fx(settings):
    """SS11 + S10: the applied FX rate lives in SETTINGS. The pair comes
    from the fx_pair setting (default USD/INR). Unless fx_pinned is Yes,
    refresh it from frankfurter.app and stamp fx_as_of with the rate's own
    reference date. On fetch failure keep the last rate. Returns
    (rate, note). Mutates `settings` to the new rate."""
    base, quote = _fx_pair(settings)
    rate_key = "fx_usd_inr" if (base, quote) == ("USD", "INR") else "fx_rate"
    rate = _fx_rate(settings)
    if str(settings.get("fx_pinned", "")).strip().lower() == "yes":
        return rate, "pinned (fx_pinned=Yes); refresh skipped"
    try:
        import urllib.request
        url = f"https://api.frankfurter.app/latest?from={base}&to={quote}"
        with urllib.request.urlopen(url, timeout=30) as resp:
            payload = json.loads(resp.read().decode())
        new_rate = float(payload["rates"][quote])
        rate_date = payload.get("date") or date.today().isoformat()
    except Exception as e:  # keep the last rate; the sync must not fail
        return rate, f"fetch failed ({e}); kept last rate {rate}"
    if rate is not None and abs(new_rate - rate) < 0.00005:
        return rate, f"unchanged at {rate}"
    _set_setting(rate_key, round(new_rate, 4))
    _set_setting("fx_as_of", rate_date)
    settings[rate_key] = str(round(new_rate, 4))
    settings["fx_as_of"] = rate_date
    return new_rate, f"refreshed {rate} -> {round(new_rate, 4)} (rate date {rate_date})"


def compute_net_worth(settings=None):
    """SS11: effective balance per NET_WORTH holding = override_balance if
    present, else the live Plaid balance (ACCOUNTS.current_balance) for
    source=plaid rows, else balance_native. INR rows convert at the
    SETTINGS rate (Eq USD = USD + INR / rate)."""
    settings = settings if settings is not None else load_settings()
    rate = _fx_rate(settings)
    if not rate:
        raise RuntimeError("FX rate missing or zero in SETTINGS (see fx_pair)")
    _base_cur, _quote_cur = _fx_pair(settings)
    plaid_bal = {}
    for a in rows_to_dicts(S.get_values(S.LEDGER_ID, "ACCOUNTS!A1:Q100")):
        b = _num(a.get("current_balance"))
        if a.get("account_id") and b is not None:
            plaid_bal[a["account_id"]] = b
    assets = liabilities = 0.0
    breakdown = []
    for h in rows_to_dicts(S.get_values(S.PLAN_ID, "NET_WORTH!A1:K500")):
        eff, via = _num(h.get("override_balance")), "override"
        if eff is None and h.get("source") == "plaid" and h.get("account_id") in plaid_bal:
            eff, via = plaid_bal[h["account_id"]], "plaid"
        if eff is None:
            eff, via = _num(h.get("balance_native")), "manual"
        if eff is None:
            continue
        usd = eff / rate if (h.get("currency") or _base_cur).strip().upper() == _quote_cur else eff
        if h.get("kind") == "liability":
            liabilities += usd
        else:
            assets += usd
        breakdown.append({"holding_id": h.get("holding_id"), "section": h.get("section"),
                          "name": h.get("name"), "kind": h.get("kind"),
                          "currency": h.get("currency"), "effective_native": round(eff, 2),
                          "via": via, "eq_usd": round(usd, 2)})
    return {"fx_usd_inr": rate, "assets_usd": round(assets, 2),
            "liabilities_usd": round(liabilities, 2),
            "total_usd": round(assets - liabilities, 2), "holdings": breakdown}


def snapshot_net_worth(settings=None):
    """Upsert today's NET_WORTH_SNAPSHOTS row (same-day replace, never a
    duplicate -- the BALANCE_SNAPSHOTS pattern). Returns compute_net_worth()."""
    nw = compute_net_worth(settings)
    S.ensure_tab(S.PLAN_ID, "NET_WORTH_SNAPSHOTS")
    vals = S.get_values(S.PLAN_ID, "NET_WORTH_SNAPSHOTS!A1:E10000")
    hdr = vals[0] if vals else NW_SNAP_HEADER
    today = date.today().isoformat()
    keep = [r for r in vals[1:] if not (r and r[0] == today)]
    row = [today, nw["total_usd"], nw["assets_usd"], nw["liabilities_usd"], nw["fx_usd_inr"]]
    S.update_values(S.PLAN_ID, "NET_WORTH_SNAPSHOTS!A1", [hdr] + keep + [row])
    return nw


def networth_mode(snapshot=False):
    nw = compute_net_worth()
    if snapshot:
        nw = snapshot_net_worth()
        nw["snapshot_date"] = date.today().isoformat()
    print(json.dumps(nw, indent=1))
    return nw


# ------------------------------------------------- plan (consolidated, SS9)

PLAN_BUDGET_TAB = "2026_MONTHLY_BUDGET"   # "Plan" workbook, Budget folder (2026-12-18)
PLAN_INCOME_TAB = "2026_INCOME"           # "Plan" workbook, Budget folder (2026-12-18)
PLAN_SECTIONS = ["Retirement", "Goals", "Fixed Costs", "Flexible Costs", "NonMonthly"]


def _plan_money(s):
    if s is None:
        return None
    s = str(s).strip()
    if not s:
        return None
    neg = s.startswith("-") or (s.startswith("(") and s.endswith(")"))
    s = s.replace("$", "").replace(",", "").replace("(", "").replace(")", "").lstrip("-")
    try:
        v = float(s)
    except ValueError:
        return None
    return -v if neg else v


def load_plan_lines():
    """Category-level plan lines from the Plan workbook's
    2026_MONTHLY_BUDGET tab. Wide layout: col A = label; each month is a
    4-col block starting at col C ([Monthly, Total Salary %, Ovr, Notes]),
    month m's Monthly column index = 2 + 4*(m-1). Category lines are the
    rows under the five section headers from row 25; the 'SubCategory:'
    detail block (row 86+) is excluded -- it duplicates its parent lines.
    Returns [{row, line, section, months: {1..12: float|None}}]."""
    values = S.get_values(S.PLAN_ID, f"{PLAN_BUDGET_TAB}!A1:BZ1100")
    out, section = [], None
    for i, r in enumerate(values, start=1):
        if i < 25:
            continue
        label = (r[0] if r else "").strip()
        if label.lower().startswith("subcategor"):
            break
        if label in PLAN_SECTIONS:
            section = label
            continue
        if not label or section is None:
            continue
        months = {}
        for m in range(1, 13):
            idx = 2 + 4 * (m - 1)
            months[m] = _plan_money(r[idx]) if len(r) > idx else None
        out.append({"row": i, "line": label, "section": section, "months": months})
    return out


# ------------------------------------------- category budget config (SS4.5)

# Ledger category -> plan line(s) in 2026_MONTHLY_BUDGET. Built from the
# sheet_line mapping in spec v1 SS4.4 plus name matches. Combined plan
# lines are assigned to their dominant category only (never split by
# invented proportions): 'Rent & Utilities' -> Rent (Electricity, Internet
# and Phone have their own lines). Goal/retirement lines with no ledger
# category ('India Relocation', 'Emergency Fund', 'Triathlon Bike', 'Car',
# 'Taxable Brokerage', 'Roth IRAs (deducted from paychecks)') map to nothing.
CATEGORY_PLAN_LINES = {
    "India Investments": ["India MF Investments"],
    "Paytm Gold": ["Paytm Gold"],
    "401K": ["Traditional Pretax 401K (deducted from paycheck)"],
    "Rent": ["Rent & Utilities"],
    "Auto Payment": ["Car Emi"],
    "Auto Insurance": ["Car Insurance"],
    "Internet & Cable": ["Internet"],
    "Rental Insurance": ["Rental Insurance"],
    "Fitness": ["Fitness"],
    "Phone": ["Phone Bill"],
    "Groceries": ["Groceries"],
    "Restaurants & Bars": ["Restaurants & Dine Out"],
    "Digital Subscription": ["Digital Subscriptions"],
    "Gas": ["Car Charging"],
    "Parking/Tolls/Cab/Rideshare": ["Parking/Toll/Cab"],
    "Child Care Supplies": ["Child Care Supplies"],
    "Housing Supplies": ["Housing Supplies"],
    "Personal Care": ["Personal Care"],
    "Gas & Electric": ["Electricity"],
    "Child Care": ["Child Care/Daycare/Nanny"],
    "Travel & Vacation": ["Vacation/Travel Fund"],
    "Financial & Legal Services": ["Financial & Legal"],
    "Medical": ["Medical Expenses"],
    "Education": ["Education & Interview Prep"],
    "Shopping": ["Annual Miscellaneous Shopping"],
    "Gifts": ["Gifting"],
    "Auto Maintenance": ["Auto Maintenance"],
    "Entertainment & Recreation": ["Entertainment & Recreation"],
    "Furniture & Housewares": ["Furniture & Housewares"],
    "Celebrations": ["Celebrations(Anniversary/Bday)"],
    "Electronics": ["Electronics"],
    "Car Registration": ["Car Registration"],
    "Clothing & Shoes": ["Clothing & Shoes"],
    "Sports Equipments": ["Sports Equipment"],
    "Child Clothing": ["Child Clothing"],
    "Child Fund": ["Child Fund"],
    "House Cleaning": ["House Cleaning"],
    "Health & Fitness": ["Health & Fitness"],
    "Jewellery": ["Jewellery"],
    "India Expenses": ["India Expenses"],
}


def _mode_or_median(vals):
    """Most frequent value when there is a unique mode; median otherwise
    (a tie, or every value distinct, means there is no mode)."""
    if not vals:
        return None
    counts = {}
    for v in vals:
        counts[round(v, 2)] = counts.get(round(v, 2), 0) + 1
    top = max(counts.values())
    modes = [v for v, n in counts.items() if n == top]
    if len(modes) == 1 and top > 1:
        return modes[0]
    return round(_median(vals), 2)


def backfill_category_config():
    """Spec v2 SS4.5: append budget_type / base_monthly_amount /
    annual_amount to CATEGORIES and backfill from the 2026 plan.
    budget_type is 'monthly' for every category (non-monthly assignments
    are the user's call in the UI, never guessed). base_monthly_amount =
    mode of the category's monthly planned values (median if no mode;
    blank if no plan lines); annual_amount = their sum. Fills only empty
    cells -- idempotent, never overwrites."""
    vals = S.get_values(S.LEDGER_ID, "CATEGORIES!A1:K200")
    hdr = vals[0] + [""] * (11 - len(vals[0]))
    new_cols = ["budget_type", "base_monthly_amount", "annual_amount"]
    if hdr[8:11] != new_cols:
        S.update_values(S.LEDGER_ID, "CATEGORIES!I1:K1", [new_cols])
        hdr = hdr[:8] + new_cols
    cats = rows_to_dicts([hdr] + vals[1:])
    lines = {l["line"]: l for l in load_plan_lines()}
    report = {}
    write = []
    for c in cats:
        name = c["name"]
        vals12 = []
        for ln in CATEGORY_PLAN_LINES.get(name, []):
            if ln in lines:
                vals12 += [v for v in lines[ln]["months"].values() if v is not None]
        base = _mode_or_median(vals12)
        annual = round(sum(vals12), 2) if vals12 else None
        report[name] = {"plan_lines": CATEGORY_PLAN_LINES.get(name, []),
                        "monthly_values": vals12, "base": base, "annual": annual}
        write.append([c.get("budget_type") or "monthly",
                      base if (base is not None and not c.get("base_monthly_amount")) else (c.get("base_monthly_amount") or ""),
                      annual if (annual is not None and not c.get("annual_amount")) else (c.get("annual_amount") or "")])
    if write:
        S.update_values(S.LEDGER_ID, f"CATEGORIES!I2:K{1 + len(write)}", write)
    print(json.dumps({"categories": len(cats), "mapped": sum(1 for v in report.values() if v["monthly_values"]),
                      "report": report}, indent=1))
    return report


# ------------------------------------------------------- generic platform
# Cold-start support (design doc S10). A fresh deployment has no imported
# history from any other app: the merchant map is LEARNED from the user's
# own categorized ledger, and `seed` prepares copied template workbooks.

TXN_COLS = ["txn_id", "date", "account_id", "account_name", "merchant_clean",
            "description_raw", "amount", "category", "group", "category_source",
            "split_parent_id", "is_split_child", "transfer_pair_id",
            "exclude_from_reports", "needs_review", "note", "source",
            "source_ref", "created_at", "updated_at", "tags", "reviewed"]
LEARN_SKIP_CATS = {"", "Uncategorized: Excluded from budget", "Transfer",
                   "Credit Card Payment"}
MIXED_SENTINEL = "MIXED — review/split"


def learn_merchants(dry_run=False, quiet=False):
    """Derive MERCHANTS defaults from the ledger's own confirmed rows.

    A merchant qualifies with >=2 categorized, reviewed, non-excluded,
    non-split rows. Its default is the modal category when that category
    covers >=60% of its rows, else the MIXED sentinel. Merchants already in
    MERCHANTS are never overwritten (a curated or imported row wins); the
    pass only appends newly learned merchants. This is what lets a
    statement-only deployment bootstrap its own history level of the
    categorization chain -- no external app's export required."""
    vals = S.get_values(S.LEDGER_ID, "TRANSACTIONS!A1:V20000")
    if not vals:
        if not quiet:
            print(json.dumps({"learned": 0, "reason": "empty ledger"}))
        return []
    idx = {c: i for i, c in enumerate(vals[0])}

    def cell(r, name):
        i = idx.get(name)
        return r[i] if i is not None and i < len(r) else ""

    from collections import Counter, defaultdict
    per = defaultdict(Counter)
    display = {}
    for r in vals[1:]:
        cat = cell(r, "category")
        if cat in LEARN_SKIP_CATS or cell(r, "exclude_from_reports") == "Yes":
            continue
        if cell(r, "is_split_child") == "Yes" or cell(r, "needs_review") == "split_candidate":
            continue
        if cell(r, "reviewed") != "Yes":
            continue
        merch = cell(r, "merchant_clean")
        key = norm(merch)
        if not key:
            continue
        per[key][cat] += 1
        display[key] = merch
    existing = {norm(m.get("merchant", "")) for m in
                rows_to_dicts(S.get_values(S.LEDGER_ID, "MERCHANTS!A1:H20000"))}
    today = date.today().isoformat()
    new_rows = []
    for key, counter in sorted(per.items()):
        total = sum(counter.values())
        if total < 2 or key in existing:
            continue
        top, top_n = counter.most_common(1)[0]
        share = top_n / total
        default = top if share >= 0.6 else MIXED_SENTINEL
        mix = "; ".join(f"{c}: {n}" for c, n in counter.most_common(4))
        new_rows.append([display[key], total, total, default, round(share, 2),
                         mix, "learned", f"learned from own ledger {today}"])
    if new_rows and not dry_run:
        for i in range(0, len(new_rows), 200):
            S.append_values(S.LEDGER_ID, "MERCHANTS!A1", new_rows[i:i + 200])
    if not quiet:
        print(json.dumps({"learned": len(new_rows), "dry_run": dry_run,
                          "merchants": [r[0] for r in new_rows]}, indent=1))
    return new_rows


# Starter category pack for a fresh deployment: generic household names,
# no amounts (the user's own plan sets those), no personal categories.
STARTER_CATEGORIES = [
    # category_id, name, group
    ("rent_mortgage", "Rent & Mortgage", "Housing"),
    ("groceries", "Groceries", "Food & Dining"),
    ("dining_out", "Dining Out", "Food & Dining"),
    ("coffee_snacks", "Coffee & Snacks", "Food & Dining"),
    ("gas_fuel", "Gas & Fuel", "Auto & Transport"),
    ("car_maintenance", "Car Maintenance", "Auto & Transport"),
    ("public_transit", "Public Transit & Parking", "Auto & Transport"),
    ("electricity", "Electricity", "Utilities"),
    ("gas_heating", "Gas & Heating", "Utilities"),
    ("water", "Water", "Utilities"),
    ("internet", "Internet", "Utilities"),
    ("phone", "Phone", "Utilities"),
    ("insurance", "Insurance", "Bills & Fees"),
    ("bank_fees", "Bank & Card Fees", "Bills & Fees"),
    ("subscriptions", "Subscriptions", "Bills & Fees"),
    ("medical", "Medical & Pharmacy", "Health"),
    ("fitness", "Fitness", "Health"),
    ("clothing", "Clothing", "Shopping"),
    ("electronics", "Electronics", "Shopping"),
    ("home_supplies", "Home Supplies", "Shopping"),
    ("entertainment", "Entertainment", "Lifestyle"),
    ("travel", "Travel", "Lifestyle"),
    ("gifts", "Gifts", "Lifestyle"),
    ("donations", "Donations", "Lifestyle"),
    ("child_care", "Child Care", "Family"),
    ("education", "Education", "Family"),
    ("taxes", "Taxes", "Bills & Fees"),
    ("paychecks", "Paychecks", "Income"),
    ("other_income", "Other Income", "Income"),
    ("transfer", "Transfer", "Transfers"),
    ("credit_card_payment", "Credit Card Payment", "Transfers"),
    ("exclude_from_budget", "Exclude from budget", "Other"),
    ("uncategorized_excluded", "Uncategorized: Excluded from budget", "Other"),
]
SEED_LEDGER_TABS = ["TRANSACTIONS", "ACCOUNTS", "CATEGORIES", "RULES", "MERCHANTS",
                    "REVIEW_QUEUE", "RECURRING", "ACTUALS", "MONTHLY_MERCHANT",
                    "BALANCE_SNAPSHOTS", "NET_WORTH_SNAPSHOTS", "SETTINGS",
                    "STATEMENT_IMPORTS", "STAGING", "SPLITS", "FEEDBACK", "GOALS", "GOAL_ALLOCATIONS",
                    "GOAL_ELIGIBLE_ACCOUNTS", "GOAL_ACTIVITY", "BUDGET_HISTORY",
                    "BUDGET_MOVES", "SPLIT_TEMPLATES", "TAGS"]
SEED_PLAN_TABS = ["NET_WORTH", "NET_WORTH_SNAPSHOTS"]


def seed(ledger_id, plan_id):
    """Prepare a FRESH deployment from copied template workbooks.

    The deployment flow is: copy the two template workbooks in Drive, pass
    their IDs here. seed refuses the original deployment's own workbook IDs,
    verifies each expected tab exists (headers come from the template copy),
    clears data rows below each header, then writes the generic starter
    categories and default SETTINGS. Year plan/income tabs (YYYY_INCOME,
    YYYY_MONTHLY_BUDGET) are created by the app's Start-next-year action or
    by hand -- seed only checks that the Plan workbook is reachable."""
    if ledger_id == S.LEDGER_ID or plan_id == S.PLAN_ID:
        raise SystemExit("refusing to seed the live deployment's workbooks")
    report = {"ledger": {}, "plan": {}}
    for tab in SEED_LEDGER_TABS:
        try:
            vals = S.get_values(ledger_id, f"{tab}!A1:Z2")
        except Exception as e:
            report["ledger"][tab] = f"unreadable: {str(e)[:60]}"
            continue
        if not vals:
            report["ledger"][tab] = "MISSING (template copy lacks this tab)"
            continue
        if len(vals) > 1:
            S.clear_values(ledger_id, f"{tab}!A2:Z100000")
        report["ledger"][tab] = "cleared"
    # Plan: a copied template still carries the source household's amounts.
    # Year tabs keep their label column (the template structure a new user
    # fills in) but every month-block cell (amounts, overrides, notes from
    # col C on) is cleared; every other tab is cleared below its header.
    try:
        plan_tabs = S.list_tabs(plan_id)
    except Exception:
        plan_tabs = list(SEED_PLAN_TABS)
    for tab in plan_tabs:
        try:
            vals = S.get_values(plan_id, f"{tab}!A1:Z2")
            if not vals:
                report["plan"][tab] = "MISSING"
                continue
            if re.match(r"^\d{4}_(MONTHLY_BUDGET|INCOME)$", tab):
                S.clear_values(plan_id, f"{tab}!C2:ZZ100000")
                report["plan"][tab] = "amounts cleared (labels kept)"
            elif len(vals) > 1:
                S.clear_values(plan_id, f"{tab}!A2:ZZ100000")
                report["plan"][tab] = "cleared"
            else:
                report["plan"][tab] = "present"
        except Exception as e:
            report["plan"][tab] = f"unreadable: {str(e)[:60]}"
    cats = [[cid, name, grp, "expense", "No", "Yes" if cid in ("exclude_from_budget",
             "uncategorized_excluded") else "No", "Yes", "", "Monthly", "", ""]
            for cid, name, grp in STARTER_CATEGORIES]
    # Income rows are type=income; transfers keep their own handling.
    for row in cats:
        if row[2] == "Income":
            row[3] = "income"
    S.append_values(ledger_id, "CATEGORIES!A1", cats)
    settings = [["large_transaction_alert_usd", "1000"],
                ["sync_window_days", "14"],
                ["feedback_policy", "act_on_clear"],
                ["fx_pair", "USD/INR"],
                ["fx_pinned", "No"]]
    S.append_values(ledger_id, "SETTINGS!A1", settings)
    report["starter_categories"] = len(cats)
    print(json.dumps(report, indent=1))
    return report


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["backfill", "sync", "detect-recurring", "suggest-review",
                                     "backfill-category-config", "networth",
                                     "learn-merchants", "seed"])
    ap.add_argument("start", nargs="?", default="")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--dry-run", action="store_true",
                    help="learn-merchants: report without writing")
    ap.add_argument("--ledger", default="", help="seed: fresh Ledger workbook id")
    ap.add_argument("--plan", default="", help="seed: fresh Plan workbook id")
    ap.add_argument("--snapshot", action="store_true",
                    help="networth mode: also upsert today's NET_WORTH_SNAPSHOTS row")
    ap.add_argument("--json", action="store_true",
                    help="print the run summary as one compact JSON object "
                         "(pulled, added, new_review_items, balances_updated, "
                         "snapshots_written, errors) for cron parsing")
    a = ap.parse_args()
    if a.mode == "networth":
        networth_mode(snapshot=a.snapshot)
        sys.exit(0)
    if a.mode == "detect-recurring":
        detect_recurring()
        sys.exit(0)
    if a.mode == "suggest-review":
        suggest_review()
        sys.exit(0)
    if a.mode == "backfill-category-config":
        backfill_category_config()
        sys.exit(0)
    if a.mode == "learn-merchants":
        learn_merchants(dry_run=a.dry_run)
        sys.exit(0)
    if a.mode == "seed":
        if not a.ledger or not a.plan:
            ap.error("seed needs --ledger and --plan workbook ids")
        seed(a.ledger, a.plan)
        sys.exit(0)
    today = date.today()
    if a.mode == "backfill":
        start = a.start or (today - timedelta(days=365)).isoformat()
    else:
        start = (today - timedelta(days=a.days)).isoformat()
    run(start, today.isoformat(), a.mode, json_out=a.json)
