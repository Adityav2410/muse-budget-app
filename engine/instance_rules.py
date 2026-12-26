"""Instance-specific explanations for THIS deployment only (design doc S10).

The generic engine core knows nothing about any one household. Patterns that
only make sense for a particular deployment live here; the engine imports
this module optionally, and a fresh deployment simply ships without it (or
with its own version).

Each function returns either None (no opinion) or a dict with any of:
category, category_source, needs_review, note.
"""


def explain_unpaired(row):
    """Unpaired transfer-leg explanations for the original deployment."""
    raw = " ".join((row.get("description_raw") or "").lower().split())
    if "single checking" in raw:
        # One household member's paycheck lands in a personal checking
        # account and is swept to the joint account roughly monthly; the
        # sweep leg often has no Plaid-visible counterpart yet.
        return {"category": "Transfer", "category_source": "transfer_pair",
                "needs_review": "",
                "note": "Paycheck sweep from Single Checking ...LAST4 "
                        "(counterpart not yet synced) -- instance rule"}
    return None
