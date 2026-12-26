"""Thin wrappers around the hatch Google Sheets CLI, used by the budget-app engine.

Workbook IDs are deployment configuration, not code (generic-platform rule,
design doc S10): they resolve from the BUDGET_LEDGER_ID / BUDGET_PLAN_ID
environment variables, then an optional config.json beside this file
({"ledger_id": ..., "plan_id": ...}), then the defaults below, which are
the original deployment's workbooks so existing jobs keep working.
"""
import json
import os
import subprocess

CLI = "/opt/hatch/bin/hatch_gws_cli"

_cfg = {}
_cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
if os.path.exists(_cfg_path):
    try:
        with open(_cfg_path) as _f:
            _cfg = json.load(_f)
    except Exception:
        _cfg = {}

LEDGER_ID = (os.environ.get("BUDGET_LEDGER_ID") or _cfg.get("ledger_id")
             or "YOUR_LEDGER_WORKBOOK_ID")   # "Ledger" workbook
PLAN_ID = (os.environ.get("BUDGET_PLAN_ID") or _cfg.get("plan_id")
           or "YOUR_PLAN_WORKBOOK_ID")      # "Plan" workbook
FINANCIAL_ID = "LEGACY_FINANCIAL_WORKBOOK_ID"  # original deployment only; not app-referenced


def _run(args, payload=None):
    cmd = [CLI] + args
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"CLI failed: {' '.join(args[:3])} :: {out.stderr[:300]} {out.stdout[:300]}")
    return json.loads(out.stdout) if out.stdout.strip() else {}


# RAW: shop names and statement lines come from outside. As USER_ENTERED, a text
# such as =IMPORTXML(...) would run as a formula and could send the sheet's
# contents away.
VALUE_INPUT = "RAW"


def get_values(spreadsheet_id, rng):
    d = _run(["sheets", "spreadsheets", "values", "get",
              "--params", json.dumps({"spreadsheetId": spreadsheet_id, "range": rng})])
    return d.get("values", [])


def update_values(spreadsheet_id, rng, values):
    body = json.dumps({"range": rng, "majorDimension": "ROWS", "values": values})
    return _run(["sheets", "spreadsheets", "values", "update",
                 "--params", json.dumps({"spreadsheetId": spreadsheet_id, "range": rng,
                                         "valueInputOption": VALUE_INPUT}),
                 "--json", body])


def clear_values(spreadsheet_id, rng):
    return _run(["sheets", "spreadsheets", "values", "clear",
                 "--params", json.dumps({"spreadsheetId": spreadsheet_id, "range": rng})])


def append_values(spreadsheet_id, rng, values):
    body = json.dumps({"range": rng, "majorDimension": "ROWS", "values": values})
    return _run(["sheets", "spreadsheets", "values", "append",
                 "--params", json.dumps({"spreadsheetId": spreadsheet_id, "range": rng,
                                         "valueInputOption": VALUE_INPUT,
                                         "insertDataOption": "INSERT_ROWS"}),
                 "--json", body])


def list_tabs(spreadsheet_id):
    d = _run(["sheets", "spreadsheets", "get",
              "--params", json.dumps({"spreadsheetId": spreadsheet_id,
                                      "fields": "sheets(properties(title))"})])
    return [s["properties"]["title"] for s in d.get("sheets", [])]


def ensure_tab(spreadsheet_id, title):
    d = _run(["sheets", "spreadsheets", "get",
              "--params", json.dumps({"spreadsheetId": spreadsheet_id,
                                      "fields": "sheets(properties(title))"})])
    titles = [s["properties"]["title"] for s in d.get("sheets", [])]
    if title not in titles:
        _run(["sheets", "spreadsheets", "batchUpdate",
              "--params", json.dumps({"spreadsheetId": spreadsheet_id}),
              "--json", json.dumps({"requests": [{"addSheet": {"properties": {"title": title}}}]})])
    return title
