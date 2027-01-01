#!/usr/bin/env python3
"""Read the retained Xero SQLite cache into a private cash-basis dashboard snapshot."""
import argparse, calendar, datetime as dt, hashlib, json, os, re, sqlite3, tempfile
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

# Populated from the connected organisation, never from a deployment-specific name list.
HISTORICAL_CASH_NAMES = set()
CASH_NAMES = set()
LOAN_CODES = {}


# Resolve the configured bank and liability account selections before interpreting cached reports.
def configure_accounts(accounts):
    from runtime import config
    settings = config().get("xero", {})
    selected = set(settings.get("cash_account_ids", []))
    historical = set(settings.get("historical_cash_account_ids", []))
    CASH_NAMES.clear()
    HISTORICAL_CASH_NAMES.clear()
    LOAN_CODES.clear()
    LOAN_CODES.update({code: family for code, family in settings.get("loan_accounts", {}).items() if code})
    for account in accounts:
        if (account.get("Type") != "BANK" or account.get("BankAccountType") == "CREDITCARD"
                or account.get("CurrencyCode", "GBP") != "GBP"):
            continue
        if selected and account.get("AccountID") not in selected:
            continue
        name = account.get("Name", "").strip()
        if name:
            target = HISTORICAL_CASH_NAMES if account.get("AccountID") in historical or account.get("Status") == "ARCHIVED" else CASH_NAMES
            target.add(name)


ROOTS = [
    ("sales", "Cash receipts"),
    ("cogs", "Cost of sales"),
    ("operating", "Operating expenses"),
    ("people_tax", "People and tax"),
    ("capex", "Capital expenditure"),
    ("financing", "Financing"),
    ("other", "Other cash movements"),
]
PAYMENT_SIGNS = {
    "ACCRECPAYMENT": 1,
    "APCREDITPAYMENT": 1,
    "APOVERPAYMENTPAYMENT": 1,
    "ACCPAYPAYMENT": -1,
    "ARCREDITPAYMENT": -1,
    "AROVERPAYMENTPAYMENT": -1,
}


def unallocated_payment_account(payment_type):
    """Retain the customer or supplier cash direction when the linked document has no lines."""
    if payment_type in {"ACCRECPAYMENT", "ARCREDITPAYMENT", "AROVERPAYMENTPAYMENT"}:
        return {"Code": "unallocated-customer", "Type": "REVENUE", "Name": "Unallocated customer cash"}
    if payment_type in {"ACCPAYPAYMENT", "APCREDITPAYMENT", "APOVERPAYMENTPAYMENT"}:
        return {"Code": "unallocated-supplier", "Name": "Unallocated supplier cash"}
    return {}


def cents(value):
    return int((Decimal(str(value or 0)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def money(value):
    value = str(value).replace(",", "").replace("£", "").strip()
    return Decimal(
        "-" + value[1:-1] if value.startswith("(") and value.endswith(")") else value or "0"
    )


def date_of(row):
    for key in ["DateString", "Date", "DueDateString"]:
        raw = row.get(key)
        if raw:
            if str(raw).startswith("/Date("):
                return (
                    dt.datetime.fromtimestamp(
                        int(re.search(r"-?\d+", raw).group()) / 1000, dt.timezone.utc
                    )
                    .date()
                    .isoformat()
                )
            return str(raw)[:10]
    return None


def month_add(month, n):
    year, mon = map(int, month[:7].split("-"))
    index = year * 12 + mon - 1 + n
    return f"{index//12:04d}-{index%12+1:02d}"


def slug(text):
    return re.sub("[^a-z0-9]+", "-", str(text).lower()).strip("-")


def ident(*parts):
    return hashlib.sha256("|".join(str(x) for x in parts).encode()).hexdigest()[:20]


# Replace the completed JSON file in one filesystem operation so readers see a consistent document.
def atomic_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".snapshot-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o660)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def report_rows(report):
    for row in report.get("Rows", []):
        if row.get("Cells"):
            yield row
        yield from report_rows(row)


def records(db, feed):
    for (payload,) in db.execute("SELECT payload FROM records WHERE feed=?", (feed,)):
        yield json.loads(payload)


# Choose a cached report for the requested type without contacting the provider.
def latest_report(db, name):
    row = db.execute(
        "SELECT r.feed,r.payload FROM records r JOIN feeds f ON f.name=r.feed WHERE r.feed LIKE ? AND f.status='Complete' ORDER BY r.feed DESC LIMIT 1",
        (f"Reports/{name}/%",),
    ).fetchone()
    return (row[0].rsplit("/", 1)[1], json.loads(row[1])) if row else (None, {})


def category(account, amount):
    code = account.get("Code", "")
    kind = account.get("Type", "")
    name = account.get("Name", "").lower()
    from runtime import config
    override = config().get("xero", {}).get("account_categories", {}).get(code)
    if override in dict(ROOTS):
        return override
    if any(
        x in name for x in ["wages", "payroll", "pension", "tax payable"]
    ):
        return "people_tax"
    if kind in {"REVENUE", "SALES", "OTHERINCOME"}:
        return "sales"
    if kind == "DIRECTCOSTS":
        return "cogs"
    if kind == "FIXED":
        return "capex"
    if code in LOAN_CODES or kind in {"TERMLIAB", "EQUITY"} or "loan" in name:
        return "financing"
    if kind in {"EXPENSE", "OVERHEADS", "DEPRECIATN"}:
        return "operating"
    return "sales" if amount > 0 and not code else "other"


def description(text, fallback):
    text = re.sub(r"\s+", " ", str(text or "")).strip()
    text = re.sub(r"\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b", "", text)
    text = re.sub(r"\b20\d{2}-\d{2}-\d{2}\b", "", text)
    text = re.sub(
        r"\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+20\d{2}\b",
        "",
        text,
        flags=re.I,
    )
    text = re.sub(r"\b(?:invoice|inv|reference|ref)\s*[:#-]?\s*[A-Z0-9-]+", "", text, flags=re.I)
    return re.sub(r"\s+", " ", text).strip(" -–,./")[:120] or fallback


def cost_line_label(code, contact, text, fallback, rollups):
    """Use the configured supplier/account label consistently for history and bills."""
    return rollups.get(str(code), {}).get(contact.get("ContactID")) or description(text, fallback)


# Infer a baseline forecasting rule from the cadence and amounts of recorded historical movements.
def infer(history, dates, as_of):
    completed = sorted(k for k in history if k < as_of[:7] and abs(history[k]) >= 1)
    # Inactive lines must not keep growing simply because they once recurred.
    recent = [m for m in completed if m >= month_add(as_of, -6)]
    gaps = [
        (int(b[:4]) - int(a[:4])) * 12 + int(b[5:]) - int(a[5:])
        for a, b in zip(completed, completed[1:])
    ]
    frequency = "review"
    confidence = "Needs review"
    if (
        len(recent) >= 3
        and len(gaps) >= 2
        and sum(g == 1 for g in gaps[-5:]) >= min(3, len(gaps[-5:]))
    ):
        frequency = "monthly"
        confidence = "Suggested monthly"
    elif len(completed) >= 3 and gaps[-2:] == [3, 3] and completed[-1] >= month_add(as_of, -4):
        frequency = "quarterly"
        confidence = "Suggested quarterly"
    elif len(completed) >= 2 and gaps[-1] == 12 and completed[-1] >= month_add(as_of, -13):
        frequency = "annual"
        confidence = "Suggested annual"
    elif len(completed) == 1:
        frequency = "one_off"
        confidence = "One observed month"
    values = [history[m] for m in completed[-3:]]
    median = sorted(values)[len(values) // 2] if values else 0
    anchor = max(dates) if dates else as_of
    trend = None
    a = [abs(history.get(month_add(as_of, -i), 0)) for i in [1, 2, 3]]
    b = [abs(history.get(month_add(as_of, -i), 0)) for i in [4, 5, 6]]
    if frequency == "monthly" and min(a + b) > 0 and sum(b):
        trend = round(((sum(a) / sum(b)) ** (1 / 3) - 1) * 100, 2)
    return {
        "frequency": frequency,
        "base": round(abs(median) / 100, 2),
        "sign": 1 if median >= 0 else -1,
        "anchor": anchor,
        "growth": 0,
        "growth_period": "annual",
        "confidence": confidence,
        "trend_monthly": trend,
    }


def retain_forecast_baselines(snapshot, previous):
    """Keep imported expense patterns advisory after their first forecast.

    A newly completed month can change both cadence and median without any new
    cash. Keep that inference for review, while existing forecast assumptions
    remain stable. Bank facts, sales, tax and lender balances stay live.
    """
    old = {node["id"]: node for node in previous.get("nodes", [])}
    nodes = {node["id"]: node for node in snapshot.get("nodes", [])}
    result = []
    for node in snapshot.get("nodes", []):
        parent, seen = node, set()
        while parent.get("parent") in nodes and parent["id"] not in seen:
            seen.add(parent["id"])
            parent = nodes[parent["parent"]]
        if (node.get("kind") == "line" and node.get("suggestion")
                and not node.get("loan_family")
                and parent["id"] in {"cogs", "operating", "capex"}):
            prior = old.get(node["id"], {})
            baseline = prior.get("forecast_baseline") or prior.get("suggestion") or node["suggestion"]
            node = {**node, "forecast_baseline": dict(baseline)}
        result.append(node)
    return {**snapshot, "nodes": result}


def direct_debit_settlements(db, as_of, cash_accounts):
    """Recent recorded holding-account cash; payout timing is projected separately."""
    from runtime import config
    account_id = config().get("xero", {}).get("direct_debit_account_id")
    account = next(
        (
            a
            for a in records(db, "Accounts")
            if a.get("Type") == "BANK"
            and (a.get("AccountID") == account_id if account_id
                 else a.get("Name", "").strip() == "Direct Debit - GBP")
        ),
        None,
    )
    if not account:
        return None
    balance = next((a["balance"] for a in cash_accounts if a["id"] == account["AccountID"]), None)
    if balance is None:
        return None
    first = (dt.date.fromisoformat(as_of) - dt.timedelta(days=14)).isoformat()
    charges = {}
    for row in records(db, "Payments"):
        if (
            row.get("Status") != "AUTHORISED"
            or row.get("PaymentType") != "ACCRECPAYMENT"
            or (row.get("Account") or {}).get("AccountID") != account["AccountID"]
        ):
            continue
        date = date_of(row)
        if not date or not first <= date <= as_of:
            continue
        amount = cents(row.get("BankAmount", row.get("Amount")))
        if amount <= 0:
            continue
        group = charges.setdefault(date, {"date": date, "amount": 0, "source_ids": []})
        group["amount"] += amount
        group["source_ids"].append(row["PaymentID"])
    return {
        "as_of": as_of,
        "bank_id": account["AccountID"],
        "balance": balance,
        "charges": [{**g, "amount": g["amount"] / 100} for date, g in sorted(charges.items())],
        "basis": "Recorded Xero Direct Debit holding-account receipts; payouts are internal cash transfers, not new sales.",
    }


def supplier_bills(db, as_of):
    """Approved GBP liabilities, plus current paid documents that cover future charges.

    AmountDue already includes allocated credits and partial payments. Do not
    reconstruct it from invoice totals or make any requests to Xero here.
    """
    from runtime import config
    settings = config().get("xero", {})
    rollups = settings.get("cost_supplier_rollups", {})
    confirmed_drafts = set(settings.get("confirmed_draft_bill_ids", []))
    accounts = {str(a.get("Code", "")): a for a in records(db, "Accounts")}
    contacts = {c.get("ContactID"): c for c in records(db, "Contacts")}
    bills = []
    ignored = 0
    seen = set()

    def allocate(total, weights):
        denominator = sum(weights)
        left = total
        parts = []
        for i, weight in enumerate(weights):
            share = (
                left
                if i == len(weights) - 1
                else min(
                    left,
                    int(
                        (Decimal(total) * weight / denominator).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    ),
                )
            )
            parts.append(share)
            left -= share
        return parts

    for row in records(db, "Invoices"):
        confirmed_draft = row.get("Status") == "DRAFT" and row.get("InvoiceID") in confirmed_drafts
        if row.get("Type") != "ACCPAY" or (row.get("Status") not in ["AUTHORISED", "PAID"] and not confirmed_draft):
            continue
        id = row.get("InvoiceID")
        amount = cents(row.get("AmountDue"))
        total = cents(row.get("Total"))
        if not id or id in seen or total <= 0:
            continue
        seen.add(id)
        date = date_of(row)
        due = date_of({"DateString": row.get("DueDateString"), "Date": row.get("DueDate")})
        planned = date_of(
            {
                "DateString": row.get("PlannedPaymentDateString"),
                "Date": row.get("PlannedPaymentDate"),
            }
        )
        if amount <= 0 and max(date or "", due or "") < as_of[:7] + "-01":
            continue
        if row.get("CurrencyCode", "GBP") != "GBP":
            ignored += 1
            continue
        contact = row.get("Contact") or {}
        name = contact.get("Name") or "Supplier"
        cid = contact.get("ContactID")
        raw = []
        weights = []
        for line in row.get("LineItems") or []:
            weight = Decimal(str(line.get("LineAmount") or 0))
            if row.get("LineAmountTypes") != "Inclusive":
                weight += Decimal(str(line.get("TaxAmount") or 0))
            if weight > 0:
                raw.append(line)
                weights.append(weight)
        if not raw:
            raw = [{"Description": "Unallocated supplier bill"}]
            weights = [Decimal(1)]
        full = allocate(total, weights)
        unpaid = allocate(max(0, amount), weights)
        lines = []
        for i, line in enumerate(raw):
            code = str(line.get("AccountCode") or "unallocated")
            account = accounts.get(code, {})
            root = category(account, -full[i])
            parent = "account:" + code + ":" + root
            group_id = "contact:" + ident(parent, cid) if cid else parent
            label = cost_line_label(code, contact, line.get("Description", ""), name, rollups)
            lines.append(
                {
                    "id": str(i),
                    "description": str(line.get("Description") or name)[:500],
                    "label": label,
                    "account_code": code,
                    "account_name": account.get("Name") or "Unallocated",
                    "root": root,
                    "parent_id": group_id,
                    "line_id": "item:" + ident(group_id, label),
                    "gross": full[i] / 100,
                    "amount": unpaid[i] / 100,
                }
            )
        payments = [
            {"date": date_of(p), "amount": float(p.get("Amount") or 0)}
            for p in row.get("Payments") or []
            if date_of(p)
        ]
        bills.append(
            {
                "id": id,
                "number": str(row.get("InvoiceNumber") or row.get("Reference") or id),
                "supplier": name,
                "contact_id": cid,
                "date": date,
                "due": due,
                "planned": planned,
                "status": row["Status"],
                "confirmed_draft": confirmed_draft,
                "total": total / 100,
                "amount": max(0, amount) / 100,
                "paid": float(row.get("AmountPaid") or 0),
                "tax": float(row.get("TotalTax") or 0),
                "payments": payments,
                "lines": lines,
            }
        )
    terms = {}
    for bill in bills:
        id = bill["contact_id"]
        raw = (contacts.get(id, {}).get("PaymentTerms") or {}).get("Bills") or {}
        terms[id] = {
            "name": bill["supplier"],
            "terms": (
                {"days": int(raw.get("Day") or 0), "type": raw.get("Type")}
                if raw.get("Type")
                else None
            ),
        }
    selected_terms = {name.casefold() for name in settings.get('supplier_terms_names', [])}
    for id, contact in contacts.items():
        if contact.get('Name', '').strip().casefold() in selected_terms:
            terms.setdefault(id, {'name': contact['Name'], 'terms': None})
    return {
        "schema_version": 1,
        "as_of": as_of,
        "bills": sorted(bills, key=lambda b: (b["due"] or b["date"] or "", b["id"])),
        "supplier_terms": terms,
        "unsupported_currency_count": ignored,
        "outstanding": sum(cents(b["amount"]) for b in bills) / 100,
        "basis": "Cached Xero supplier bills, plus individually confirmed drafts, after payments and allocated credits. Confirmed drafts remain forecast assumptions, not approved Xero liabilities. Paid current-period documents can replace charges already paid; no upstream requests.",
    }


def reconciliation_status(db, accounts, as_of):
    """Transaction-level evidence only: never invent a fully reconciled statement date."""
    selected = {
        a["AccountID"]: a.get("Name", "").strip()
        for a in accounts
        if a.get("Type") == "BANK"
        and a.get("Name", "").strip() in CASH_NAMES
        and a.get("CurrencyCode", "GBP") == "GBP"
    }
    status = {
        id: {
            "id": id,
            "name": name,
            "latest_recorded_transaction": None,
            "latest_reconciled_transaction": None,
            "unreconciled_count": 0,
            "earliest_unreconciled_transaction": None,
            "unknown_count": 0,
            "recorded_count": 0,
        }
        for id, name in selected.items()
    }

    def track(row, account, flag):
        item = status.get((account or {}).get("AccountID"))
        date = date_of(row)
        if item is None or not date or date > as_of:
            return
        item["recorded_count"] += 1
        item["latest_recorded_transaction"] = max(item["latest_recorded_transaction"] or date, date)
        if flag is True:
            item["latest_reconciled_transaction"] = max(
                item["latest_reconciled_transaction"] or date, date
            )
        elif flag is False:
            item["unreconciled_count"] += 1
            item["earliest_unreconciled_transaction"] = min(
                item["earliest_unreconciled_transaction"] or date, date
            )
        else:
            item["unknown_count"] += 1

    transfers = [r for r in records(db, "BankTransfers") if r.get("Status") == "AUTHORISED"]
    transfer_ids = {
        r.get(key)
        for r in transfers
        for key in ["FromBankTransactionID", "ToBankTransactionID"]
        if r.get(key)
    }
    for row in records(db, "BankTransactions"):
        if (
            row.get("Status") == "AUTHORISED"
            and row.get("BankTransactionID") not in transfer_ids
            and row.get("Type", "").startswith(("SPEND", "RECEIVE"))
        ):
            track(row, row.get("BankAccount"), row.get("IsReconciled"))
    for row in records(db, "Payments"):
        if row.get("Status") == "AUTHORISED" and row.get("PaymentType") in PAYMENT_SIGNS:
            track(row, row.get("Account"), row.get("IsReconciled"))
    for row in transfers:
        for side in ["From", "To"]:
            track(row, row.get(side + "BankAccount"), row.get(side + "IsReconciled"))
    items = sorted(
        status.values(),
        key=lambda r: r["name"],
    )
    dated = [r["latest_recorded_transaction"] for r in items if r["latest_recorded_transaction"]]
    reconciled = [
        r["latest_reconciled_transaction"] for r in items if r["latest_reconciled_transaction"]
    ]
    return {
        "fully_reconciled_through": None,
        "latest_recorded_transaction": max(dated) if dated else None,
        "latest_reconciled_transaction": max(reconciled) if reconciled else None,
        "unreconciled_count": sum(r["unreconciled_count"] for r in items),
        "unknown_count": sum(r["unknown_count"] for r in items),
        "accounts": items,
        "basis": "Dates are the latest recorded transactions marked reconciled in Xero. They do not confirm that every bank statement entry through those dates has been imported or matched.",
    }


# Collect the cached recurring invoice and open receivable evidence used by the sales projections.
def recurring_sales(db, as_of, all_invoices=False, cancelled_contacts=(), payment_days=None, average_months=1):
    row = db.execute(
        "SELECT status,complete,started FROM feeds WHERE name='RepeatingInvoices'"
    ).fetchone()
    if row and (row[0] != "Complete" or row[2]):
        raise ValueError(
            "Repeating invoice schedules are incomplete; retain the previous snapshot."
        )
    payment_days = payment_days or {}
    if not isinstance(average_months, int) or not 1 <= average_months <= 12:
        raise ValueError("Recurring billing average must cover between 1 and 12 months.")
    templates = []
    ignored = 0
    invalid = 0
    for r in records(db, "RepeatingInvoices"):
        if (r.get("Type") != "ACCREC" or r.get("Status") != "AUTHORISED"
                or (r.get("Contact") or {}).get("ContactID") in cancelled_contacts):
            ignored += 1
            continue
        schedule = r.get("Schedule") or {}

        def field(key):
            return date_of({"DateString": schedule.get(key + "String"), "Date": schedule.get(key)})

        start = field("StartDate")
        next_date = field("NextScheduledDate")
        end = field("EndDate")
        period = schedule.get("Period")
        unit = schedule.get("Unit")
        if (
            r.get("CurrencyCode", "GBP") != "GBP"
            or not next_date
            or unit not in ["MONTHLY", "WEEKLY"]
            or not isinstance(period, int)
            or period < 1
        ):
            invalid += 1
            continue
        templates.append(
            {
                "id": r.get("RepeatingInvoiceID") or r.get("ID"),
                "customer": (r.get("Contact") or {}).get("Name") or "Unnamed customer",
                "reference": r.get("Reference", ""),
                "description": " · ".join(
                    str(l.get("Description", "")) for l in r.get("LineItems", [])
                )[:500],
                "amount": float(r.get("Total", 0)),
                "period": period,
                "unit": unit,
                "start": start,
                "next": next_date,
                "end": end,
                "due_days": int(schedule.get("DueDate") or 0),
                "due_type": schedule.get("DueDateType", "DAYSAFTERINVOICEDATE"),
            }
        )
    open_invoices = []
    outstanding = []
    all_open = []
    overdue_count = 0
    overdue = 0
    last_paid = {}
    recent_payment_accounts = defaultdict(list)
    evidence_start = (dt.date.fromisoformat(as_of) - dt.timedelta(days=180)).isoformat()
    if all_invoices:
        for payment in records(db, "Payments"):
            invoice_id = (payment.get("Invoice") or {}).get("InvoiceID")
            paid = date_of(payment)
            if (invoice_id and paid and paid <= as_of
                    and payment.get("Status") == "AUTHORISED"
                    and payment.get("PaymentType") == "ACCRECPAYMENT"
                    and cents(payment.get("Amount")) > 0):
                last_paid[invoice_id] = max(last_paid.get(invoice_id, ""), paid)
                bank_id = (payment.get("Account") or {}).get("AccountID")
                if bank_id and paid >= evidence_start:
                    recent_payment_accounts[invoice_id].append((paid, bank_id))
    external_customers = {}
    for r in records(db, "Invoices"):
        if (
            r.get("Type") != "ACCREC"
            or r.get("Status") not in ("AUTHORISED", "PAID")
            or r.get("CurrencyCode", "GBP") != "GBP"
        ):
            continue
        contact = r.get("Contact") or {}
        contact_id = contact.get("ContactID")
        cancelled = contact_id in cancelled_contacts
        is_recurring = bool(r.get("RepeatingInvoiceID")) or all_invoices
        invoice_date = date_of(r)
        if all_invoices and contact_id and not r.get("RepeatingInvoiceID"):
            customer = external_customers.setdefault(contact_id, {
                "customer": contact.get("Name") or "Unnamed customer",
                "months": defaultdict(int),
                "net_months": defaultdict(int),
                "last_payment": "",
                "last_invoice": "",
                "payments": [],
            })
            if invoice_date and invoice_date <= as_of:
                customer["months"][invoice_date[:7]] += cents(r.get("Total"))
                customer["net_months"][invoice_date[:7]] += cents(r.get("SubTotal", r.get("Total")))
                customer["last_invoice"] = max(customer["last_invoice"], invoice_date)
            customer["payments"].extend(recent_payment_accounts[r["InvoiceID"]])
            customer["last_payment"] = max(customer["last_payment"], last_paid.get(r["InvoiceID"], ""))
        if r.get("Status") != "AUTHORISED" or r.get("AmountDue", 0) <= 0:
            continue
        outstanding.append({"id": r["InvoiceID"], "amount": float(r["AmountDue"])})
        source_due = date_of(
            {
                "DateString": r.get("ExpectedPaymentDateString") or r.get("DueDateString"),
                "Date": r.get("ExpectedPaymentDate") or r.get("DueDate"),
            }
        ) or invoice_date
        due = source_due
        delay = payment_days.get(contact_id)
        if isinstance(delay, int) and 0 <= delay <= 365 and invoice_date:
            due = (dt.date.fromisoformat(invoice_date) + dt.timedelta(days=delay)).isoformat()
        item = {
            "id": r["InvoiceID"],
            "date": invoice_date,
            "contact_id": contact_id,
            "customer": contact.get("Name") or "Unnamed customer",
            "reference": r.get("InvoiceNumber", ""),
            "due": due,
            "amount": float(r["AmountDue"]),
            "recurring": is_recurring,
            **({"forecast_excluded": True} if cancelled else {}),
            **({"xero_due": source_due, "payment_days": delay} if due != source_due else {}),
        }
        all_open.append(item)
        if not source_due or source_due <= as_of:
            overdue_count += 1
            overdue += cents(r.get("AmountDue"))
        if due and due > as_of:
            open_invoices.append(item)
    external = None
    if all_invoices:
        billing_month = month_add(as_of, -1)
        payment_cutoff = (dt.date.fromisoformat(as_of) - dt.timedelta(days=60)).isoformat()
        periods = [month_add(billing_month, -offset) for offset in range(average_months - 1, -1, -1)]
        active = []
        cancelled_names = []
        for contact_id, customer in external_customers.items():
            if contact_id in cancelled_contacts:
                cancelled_names.append(customer["customer"])
                continue
            latest = customer["months"].get(billing_month, 0)
            if latest > 0 and customer["last_payment"] >= payment_cutoff:
                total = sum(customer["months"].get(m, 0) for m in periods)
                net_total = sum(customer["net_months"].get(m, 0) for m in periods)
                amount = (Decimal(total) / average_months).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                net = (Decimal(net_total) / average_months).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                timing = {}
                if customer["payments"]:
                    _, bank_id = max(customer["payments"])
                    days = sorted(int(date[8:10]) for date, bank in customer["payments"] if bank == bank_id)
                    latest_invoice = dt.date.fromisoformat(customer["last_invoice"])
                    timing = {
                        "payment_bank_id": bank_id,
                        "payment_day": days[len(days) // 2],
                        "billing_day": 31 if latest_invoice.day == calendar.monthrange(latest_invoice.year, latest_invoice.month)[1] else latest_invoice.day,
                    }
                active.append({
                    "contact_id": contact_id,
                    "customer": customer["customer"],
                    "amount": float(amount / 100),
                    "net_amount": float(net / 100),
                    "latest_billed": latest / 100,
                    "last_payment": customer["last_payment"],
                    **timing,
                    **({"payment_days": payment_days[contact_id]} if contact_id in payment_days else {}),
                })
        external = {
            "billing_month": billing_month,
            "billing_periods": periods,
            "average_months": average_months,
            "payment_cutoff": payment_cutoff,
            "run_rate": sum(cents(c["amount"]) for c in active) / 100,
            "net_run_rate": sum(cents(c["net_amount"]) for c in active) / 100,
            "customers": sorted(active, key=lambda c: (-c["amount"], c["customer"])),
            "cancelled": sorted(cancelled_names),
            "basis": (
                f"Average billed amount over the last {average_months} complete calendar months for customers who were billed in the latest month and paid an invoice in the previous 60 days. "
                "Cancelled customers and Xero repeating templates are excluded."
            ),
        }
    return {
        **({"external_billing": external} if external is not None else {}),
        "complete": bool(row and row[0] == "Complete"),
        "updated_at": row[1] if row else None,
        "templates": templates,
        "ignored_count": ignored,
        "invalid_count": invalid,
        "open_invoices": open_invoices,
        "all_open_invoices": all_open,
        "outstanding_invoices": outstanding,
        "overdue_invoices": {"count": overdue_count, "amount": overdue / 100},
        "basis": "Authorised Xero repeating invoice templates, including VAT and payment terms. Deleted templates and invoices after a schedule end date are excluded. Existing unpaid invoices with future payment dates are included once; overdue invoices need collection review and are not assumed to arrive immediately.",
    }


def vat_metadata(db, as_of):
    """Accrual VAT from cached source documents; profiles apply to future gross budgets."""
    from runtime import config
    rollups = config().get("xero", {}).get("cost_supplier_rollups", {})
    totals = defaultdict(lambda: {"output": 0, "input": 0})
    profiles = defaultdict(lambda: [0, 0])
    accounts = {str(a.get("Code", "")): a for a in records(db, "Accounts")}
    since = month_add(as_of, -6)
    for feed in ["Invoices", "CreditNotes", "BankTransactions"]:
        for doc in records(db, feed):
            if doc.get("Status") not in ["AUTHORISED", "PAID"]:
                continue
            date = date_of(doc)
            if not date or date > as_of:
                continue
            typ = doc.get("Type", "")
            output = typ in ["ACCREC", "ACCRECCREDIT"] or typ.startswith("RECEIVE")
            input_ = typ in ["ACCPAY", "ACCPAYCREDIT"] or typ.startswith("SPEND")
            if not output and not input_:
                continue
            sign = -1 if typ.endswith("CREDIT") else 1
            rate = Decimal(str(doc.get("CurrencyRate", 1) or 1))
            contact = doc.get("Contact") or {}
            name = contact.get("Name", "").strip() or "Other movements"
            for line in doc.get("LineItems", []):
                tax = Decimal(str(line.get("TaxAmount", 0) or 0)) / rate
                gross = Decimal(str(line.get("LineAmount", 0) or 0)) / rate
                if doc.get("LineAmountTypes") != "Inclusive":
                    gross += tax
                taxc = cents(tax)
                grossc = cents(gross)
                totals[date[:7]]["output" if output else "input"] += taxc * sign
                if output or date[:7] < since or grossc <= 0:
                    continue
                code = str(line.get("AccountCode", ""))
                root = category(accounts.get(code, {}), -grossc)
                parent = "account:" + code + ":" + root
                ids = [parent]
                if contact.get("ContactID"):
                    parent = "contact:" + ident(parent, contact["ContactID"])
                    ids.append(parent)
                ids.append("item:" + ident(parent, cost_line_label(code, contact, line.get("Description", ""), name, rollups)))
                for id in ids:
                    profiles[id][0] += max(0, taxc)
                    profiles[id][1] += grossc
    org = next(records(db, "Organisation"), {})
    return {
        "basis": "Cached authorised invoices, credit notes and bank transactions, by document date. Future gross cash budgets approximate future invoicing; timing and VAT treatment remain editable assumptions.",
        "xero_basis": org.get("SalesTaxBasis"),
        "xero_period": org.get("SalesTaxPeriod"),
        "monthly": {
            m: {k: v / 100 for k, v in values.items()} for m, values in sorted(totals.items())
        },
        "input_profiles": {
            id: round(tax / gross, 8) for id, (tax, gross) in profiles.items() if gross
        },
        "profiles_from": since,
        "as_of": as_of,
    }


def balance_sheet_columns(report, requested_date):
    """Map value columns to explicit, completed month-end dates in a report.

    A mid-month request can label its first column with the future month-end;
    that is not a completed stock. Earlier comparative columns remain usable.
    Headerless single-column caches predate this metadata and retain their dated
    request as a fallback, only when that request itself is at month-end.
    """
    try:
        requested = dt.date.fromisoformat(requested_date)
    except (TypeError, ValueError):
        return {}
    rows = list(report_rows(report))
    headers = [r for r in rows if str(r.get("RowType", "")).lower() == "header"]
    if not headers:
        values = [r.get("Cells", []) for r in rows if len(r.get("Cells", [])) >= 2]
        return (
            {1: requested.isoformat()}
            if values
            and all(len(c) == 2 for c in values)
            and requested.day == calendar.monthrange(requested.year, requested.month)[1]
            else {}
        )
    columns = {}
    for row in headers:
        for index, cell in enumerate(row.get("Cells", [])[1:], 1):
            value = " ".join(str(cell.get("Value", "")).split())
            date = None
            for fmt in ("%d %b %Y", "%d %B %Y", "%Y-%m-%d"):
                try:
                    date = dt.datetime.strptime(value, fmt).date()
                    break
                except ValueError:
                    continue
            if (
                date
                and date <= requested
                and date.day == calendar.monthrange(date.year, date.month)[1]
            ):
                columns[index] = date.isoformat()
    return columns


def loan_stock_history(db, accounts, loan_codes):
    """Read actual loan stocks from dated cached report columns, never bank cash.

    Current/non-current accounts for one lender aggregate once. A debit director
    balance cannot offset other lenders; credit cards remain separate borrowing.
    Missing months stay gaps. Fresher fetches include backdated corrections; when
    fetch times tie or are unknown, closer snapshots supersede comparisons.
    """
    by_id = {a["AccountID"]: a for a in accounts}
    by_name = {a.get("Name", "").strip(): a for a in accounts}
    result = {}
    sources = {}
    fetched_column = (
        "f.complete"
        if any(row[1] == "complete" for row in db.execute("PRAGMA table_info(feeds)"))
        else "NULL"
    )
    query = f"SELECT r.feed,r.payload,{fetched_column} FROM records r JOIN feeds f ON f.name=r.feed WHERE (r.feed LIKE ? OR r.feed LIKE ?) AND f.status='Complete' ORDER BY r.feed,r.payload"
    for feed, raw, updated in db.execute(
        query, ("Reports/BalanceSheet/%", "Reports/BalanceSheetMonthly/%")
    ):
        requested = feed.rsplit("/", 1)[-1]
        if not re.fullmatch(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}", requested):
            continue
        try:
            fetched = dt.datetime.fromisoformat(updated.replace("Z", "+00:00"))
            fetched = (
                fetched if fetched.tzinfo else fetched.replace(tzinfo=dt.timezone.utc)
            ).timestamp()
        except (AttributeError, TypeError, ValueError, OverflowError):
            fetched = None
        report = json.loads(raw)
        columns = balance_sheet_columns(report, requested)
        balances = {index: defaultdict(int) for index in columns}
        for row in report_rows(report):
            cells = row.get("Cells", [])
            if len(cells) < 2 or str(row.get("RowType", "")).lower() == "header":
                continue
            account = next(
                (
                    by_id.get(a.get("Value"))
                    for a in cells[0].get("Attributes", [])
                    if a.get("Id", "").lower() == "account"
                ),
                None,
            )
            if not account:
                account = by_name.get(cells[0].get("Value", "").strip(), {})
            family = loan_codes.get(str(account.get("Code", "")))
            if (
                not family
                or account.get("BankAccountType") == "CREDITCARD"
                or "credit card" in family.lower()
            ):
                continue
            for index in columns:
                if index >= len(cells):
                    continue
                try:
                    value = cents(money(cells[index].get("Value", 0)))
                except Exception:
                    continue
                balances[index][family] += (
                    max(0, -value) if account.get("Type") == "BANK" else value
                )
        for index, date in columns.items():
            month = date[:7]
            rank = (
                fetched is None,
                -fetched if fetched is not None else 0,
                (dt.date.fromisoformat(requested) - dt.date.fromisoformat(date)).days,
                index != 1,
                feed,
            )
            if month in sources and sources[month] <= rank:
                continue
            positive = {name: value / 100 for name, value in balances[index].items() if value > 0}
            result[month] = {
                "date": date,
                "total": sum(v for v in balances[index].values() if v > 0) / 100,
                "loans": positive,
                "basis": "Cached Xero month-end balance sheet",
                "source_report": feed,
                "source_date": requested,
                "column": index,
            }
            sources[month] = rank
            if fetched is not None:
                result[month]["source_updated_at"] = updated
    return dict(sorted(result.items()))


def loan_transfers(db, loan_codes, as_of):
    """Normalize only unambiguous, posted loan-to-loan ledger transfers.

    This is cache metadata, never cash or a new loan balance. A journal must
    contain exactly two loan families with opposite, balanced no-tax entries.
    Manual journals are authoritative over their generated journal SourceID,
    including draft/void records whose old generated entries may remain cached.
    Missing optional feeds simply produce no evidence; no API call is made.
    """
    accounts = list(records(db, "Accounts"))
    configure_accounts(accounts)
    by_id = {str(a.get("AccountID", "")): a for a in accounts}
    by_code = {str(a.get("Code", "")): a for a in accounts}
    families = {str(code): name for code, name in loan_codes.items()}
    manuals = list(records(db, "ManualJournals"))
    manual_ids = {
        str(row.get("ManualJournalID", "")).lower() for row in manuals if row.get("ManualJournalID")
    }
    seen = set()
    result = []
    for feed, rows in [("ManualJournals", manuals), ("Journals", records(db, "Journals"))]:
        for row in rows:
            manual = feed == "ManualJournals"
            identity = str(row.get("ManualJournalID" if manual else "JournalID") or "")
            key = feed + ":" + identity.lower()
            if not identity or key in seen:
                continue
            seen.add(key)
            status = str(row.get("Status") or "").upper()
            if (manual and status != "POSTED") or (not manual and status not in {"", "POSTED"}):
                continue
            # Only independent manual corrections belong here. Bank/invoice
            # generated journals would duplicate their separately traced source.
            if not manual:
                if str(row.get("SourceType") or "").upper() not in {
                    "MANJOURNAL",
                    "MANUALJOURNAL",
                } or not row.get("SourceID"):
                    continue
                if str(row["SourceID"]).lower() in manual_ids:
                    continue
            try:
                date = date_of(
                    row
                    if manual
                    else {"Date": row.get("JournalDateString") or row.get("JournalDate")}
                )
                if not date or dt.date.fromisoformat(date) > dt.date.fromisoformat(as_of):
                    continue
                totals = defaultdict(int)
                directions = defaultdict(set)
                valid = True
                for line in row.get("JournalLines") or []:
                    if cents(line.get("TaxAmount", 0)) != 0:
                        valid = False
                        break
                    amount = cents(line.get("LineAmount") if manual else line.get("NetAmount"))
                    if not amount:
                        continue
                    code = str(line.get("AccountCode") or "")
                    account = (
                        by_code.get(code) if code else by_id.get(str(line.get("AccountID") or ""))
                    )
                    if not account:
                        valid = False
                        break
                    family = families.get(str(account.get("Code", "")))
                    if not family:
                        valid = False
                        break
                    totals[family] += amount
                    directions[family].add(1 if amount > 0 else -1)
                if (
                    not valid
                    or len(totals) != 2
                    or sum(totals.values()) != 0
                    or any(len(signs) != 1 for signs in directions.values())
                ):
                    continue
                source = next((family for family, value in totals.items() if value > 0), None)
                target = next((family for family, value in totals.items() if value < 0), None)
                if source is None or target is None:
                    continue
            except (ValueError, TypeError, ArithmeticError):
                continue
            result.append(
                {
                    "id": ("manual-journal:" if manual else "journal:") + identity,
                    "date": date,
                    "from_id": "loan:" + slug(source),
                    "to_id": "loan:" + slug(target),
                    "amount": totals[source] / 100,
                }
            )
    return sorted(result, key=lambda row: (row["date"], row["id"]))


def loan_payment_metadata(total, invoice, loan_codes):
    """Return the signed liability posting within a gross cash allocation.

    ``total`` is the payment in pence. Full invoice cash can include interest,
    fees or VAT that do not reduce loan principal. Partial payments use the same
    net-loan / gross-invoice proportion, without changing historical cash.
    """
    lines = invoice.get("LineItems") or []
    families = {
        loan_codes[str(line.get("AccountCode", ""))]
        for line in lines
        if str(line.get("AccountCode", "")) in loan_codes
    }
    if len(families) != 1:
        return {}
    inclusive = invoice.get("LineAmountTypes") == "Inclusive"
    gross = Decimal(0)
    liability = Decimal(0)
    for line in lines:
        amount = Decimal(str(line.get("LineAmount", 0)))
        tax = Decimal(str(line.get("TaxAmount", 0)))
        gross += amount if inclusive else amount + tax
        if str(line.get("AccountCode", "")) in loan_codes:
            liability += amount - tax if inclusive else amount
    if not gross:
        return {}
    posted = int(
        (Decimal(total) * liability / gross).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    )
    result = {"liability_amount": posted / 100, "liability_amount_basis": "cached_loan_net_lines"}
    # Preserve Xero's vehicle identity alongside the pooled liability. Only tagged
    # cash is allocated; the snapshot's history, bank cash and book principal stay intact.
    if families == {"Hire purchase"} and total < 0:
        weights = [
            Decimal(str(line.get("LineAmount", 0)))
            + (Decimal(0) if inclusive else Decimal(str(line.get("TaxAmount", 0))))
            for line in lines
        ]
        if gross > 0 and all(weight >= 0 for weight in weights):
            allocations = defaultdict(int)
            left = total
            for i, (line, weight) in enumerate(zip(lines, weights)):
                share = (
                    left
                    if i == len(lines) - 1
                    else int(
                        (Decimal(total) * weight / gross).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    )
                )
                left -= share
                tags = [
                    t
                    for t in line.get("Tracking", [])
                    if str(t.get("Name", "")).strip().upper() == "VEHICLE"
                ]
                registrations = set()
                for tag in tags:
                    match = re.match(
                        r"^\s*([A-Z]{2})\s*(\d{2})\s*([A-Z]{3})\b",
                        str(tag.get("Option", "")).upper(),
                    )
                    if match:
                        registrations.add("".join(match.groups()))
                if (
                    tags
                    and len(registrations) == 1
                    and all(
                        re.match(
                            r"^\s*([A-Z]{2})\s*(\d{2})\s*([A-Z]{3})\b",
                            str(t.get("Option", "")).upper(),
                        )
                        for t in tags
                    )
                ):
                    allocations[next(iter(registrations))] += share
            if allocations:
                result["vehicle_allocations"] = [
                    {"registration": reg, "amount": amount / 100}
                    for reg, amount in sorted(allocations.items())
                    if amount
                ]
    return result


def build(database):
    """Derive recorded cash and loan evidence from one read-only cache transaction."""
    db = sqlite3.connect("file:" + str(Path(database).resolve()) + "?mode=ro", uri=True)
    db.execute("BEGIN")
    as_of, bank_report = latest_report(db, "BankSummary")
    if not as_of:
        raise ValueError("A completed Xero Bank Summary is required.")
    accounts = list(records(db, "Accounts"))
    configure_accounts(accounts)
    from runtime import config
    settings = config().get("xero", {})
    all_recurring_sales = settings.get("recurring_sales_all_invoices") is True
    cancelled_contacts = set(settings.get("recurring_sales_cancelled_contact_ids", []))
    rollups = settings.get("cost_supplier_rollups", {})
    director_drawings = set(settings.get("director_drawings_loan_families", []))
    by_code = {a["Code"]: a for a in accounts if a.get("Code")}
    by_id = {a["AccountID"]: a for a in accounts}
    loan_codes = dict(LOAN_CODES)
    for account in accounts:
        name = account.get("Name", "").strip()
        kind = account.get("Type", "")
        code = str(account.get("Code") or "")
        if not code:
            continue
        if (
            kind in {"CURRLIAB", "TERMLIAB"}
            and re.search(r"loan|finance|borrowing|hire purchase", name, re.I)
            and not re.search(r"student|deduction", name, re.I)
        ):
            family = re.sub(
                r"\s*(?:[<>]\s*1\s*year|\(?non[- ]?current\)?|\(?current\)?)\s*",
                " ",
                name,
                flags=re.I,
            ).strip()
            loan_codes.setdefault(code, family)
        elif kind == "BANK" and account.get("BankAccountType") == "CREDITCARD":
            loan_codes.setdefault(code, name)
    LOAN_CODES.update(loan_codes)
    current_selected = {
        a["AccountID"]
        for a in accounts
        if a.get("Type") == "BANK"
        and a.get("Name", "").strip() in CASH_NAMES
        and a.get("CurrencyCode", "GBP") == "GBP"
    }
    if len(current_selected) != len(CASH_NAMES):
        raise ValueError("The expected GBP cash accounts are incomplete.")
    historical_selected = {
        a["AccountID"]
        for a in accounts
        if a.get("Type") == "BANK"
        and a.get("Name", "").strip() in HISTORICAL_CASH_NAMES
        and a.get("CurrencyCode", "GBP") == "GBP"
    }
    selected = current_selected | historical_selected
    bank = {}
    bank_opening = {}
    for row in report_rows(bank_report):
        cells = row.get("Cells", [])
        if len(cells) >= 5:
            name = cells[0].get("Value", "").strip()
            try:
                bank[name] = cents(money(cells[4]["Value"]))
                bank_opening[name] = cents(money(cells[1]["Value"]))
            except Exception:
                continue
    if not CASH_NAMES.issubset(bank):
        raise ValueError("Bank Summary cash rows are incomplete.")
    cutoff = dt.date.fromisoformat(as_of)
    start = "2000-01-01"
    nodes = {id: {"id": id, "parent": None, "label": label, "kind": "group"} for id, label in ROOTS}
    leaves = {}
    events = defaultdict(int)
    received = defaultdict(int)
    paid = defaultdict(int)

    def group(id, parent, label):
        if id not in nodes:
            nodes[id] = {"id": id, "parent": parent, "label": label, "kind": "group"}
        return id

    def add(
        date, amount, account=None, contact=None, desc="", family=None, sales_kind=None, source=None
    ):
        if not amount or not date or not start <= date <= as_of:
            return
        if family:
            root = "financing"
            if family in director_drawings:
                parent = group("financing:director-drawings", "financing", "Director drawings")
                label = "Director drawings (DLA)" if amount < 0 else "Director funds returned (DLA)"
            else:
                parent = group(
                    "financing:loans" if amount < 0 else "financing:funding",
                    "financing",
                    "Loan repayments" if amount < 0 else "Loan drawdowns",
                )
                label = family
            key = ("loan:" if amount < 0 else "drawdown:") + slug(family)
        else:
            account = account or {}
            contact = contact or {}
            code = account.get("Code", "unallocated")
            root = category(account, amount)
            scope = sales_kind or "other"
            owner = root
            if root == "sales":
                owner = group(
                    "sales:" + scope,
                    "sales",
                    {
                        "recurring": "Recurring invoice receipts",
                        "non_recurring": "Non-recurring invoice receipts",
                        "other": "Other receipts",
                    }[scope],
                )
            suffix = ":" + scope if root == "sales" and scope != "recurring" else ""
            parent = group(
                "account:" + str(code) + ":" + root + suffix,
                owner,
                account.get("Name") or "Unallocated cash",
            )
            name = contact.get("Name", "").strip() or "Other movements"
            if contact.get("ContactID"):
                parent = group("contact:" + ident(parent, contact["ContactID"]), parent, name)
            label = cost_line_label(code, contact, desc, name, rollups)
            key = "item:" + ident(parent, label)
        if key not in leaves:
            leaves[key] = {
                "id": key,
                "parent": parent,
                "label": label,
                "kind": "line",
                "history_cents": defaultdict(int),
                "dates": [],
                "transactions": 0,
                "account_code": (account or {}).get("Code"),
                "loan_family": family,
                "sales_kind": (
                    (sales_kind or "other")
                    if not family and category(account or {}, amount) == "sales"
                    else None
                ),
            }
        line = leaves[key]
        line["history_cents"][date[:7]] += amount
        line["dates"].append(date)
        line["transactions"] += 1
        events[date[:7]] += amount
        if root == "financing":
            line.setdefault("cash_events", []).append(
                {"date": date, "amount": amount / 100, **(source or {})}
            )

    def gross(date, amount):
        if date and start <= date <= as_of:
            received[date[:7]] += max(0, amount)
            paid[date[:7]] += max(0, -amount)

    def allocate(date, total, invoice, contact=None, source=None, payment_type=None):
        lines = invoice.get("LineItems") or []
        codes = [str(x.get("AccountCode", "")) for x in lines]
        families = [loan_codes[c] for c in codes if c in loan_codes]
        if families and len(set(families)) == 1:
            add(
                date,
                total,
                family=families[0],
                source={**(source or {}), **loan_payment_metadata(total, invoice, loan_codes)},
            )
            return
        contact = contact or invoice.get("Contact") or {}
        sales_kind = (
            ("recurring" if all_recurring_sales or invoice.get("RepeatingInvoiceID") else "non_recurring")
            if invoice.get("Type") in ["ACCREC", "ACCRECCREDIT"]
            else "other"
        )
        fallback = unallocated_payment_account(payment_type)
        if all_recurring_sales and fallback.get("Type") == "REVENUE":
            sales_kind = "recurring"
        weighted = []
        for line in lines:
            amount = Decimal(str(line.get("LineAmount", 0)))
            if invoice.get("LineAmountTypes") != "Inclusive":
                amount += Decimal(str(line.get("TaxAmount", 0)))
            weighted.append((line, amount))
        denominator = sum((weight for _, weight in weighted), Decimal(0))
        if not denominator:
            add(date, total, fallback, contact, desc="Unallocated payment", sales_kind=sales_kind, source=source)
            return
        left = total
        for i, (line, weight) in enumerate(weighted):
            share = (
                left
                if i == len(weighted) - 1
                else int(
                    (Decimal(total) * weight / denominator).quantize(
                        Decimal("1"), rounding=ROUND_HALF_UP
                    )
                )
            )
            left -= share
            account = by_code.get(str(line.get("AccountCode", "")), fallback)
            add(date, share, account, contact, line.get("Description", ""), sales_kind=sales_kind, source=source)

    invoices = {r["InvoiceID"]: r for r in records(db, "Invoices")}
    credits = {r["CreditNoteID"]: r for r in records(db, "CreditNotes")}
    transfers = list(records(db, "BankTransfers"))
    transfer_ids = set()
    for row in transfers:
        if row.get("Status") != "AUTHORISED":
            continue
        transfer_ids.update(row.get(k) for k in ["FromBankTransactionID", "ToBankTransactionID"])
        source = row.get("FromBankAccount") or {}
        target = row.get("ToBankAccount") or {}
        a = source.get("AccountID") in selected
        b = target.get("AccountID") in selected
        if a == b:
            continue
        other = target if a else source
        account = by_id.get(other.get("AccountID"), {})
        amount = cents(row.get("Amount")) * (-1 if a else 1)
        name = account.get("Name", other.get("Name", "")).strip()
        family = loan_codes.get(str(account.get("Code") or ""))
        if not family and account.get("BankAccountType") == "CREDITCARD":
            family = name
        gross(date_of(row), amount)
        add(
            date_of(row),
            amount,
            account,
            desc="Transfer · " + name,
            family=family,
            source={
                "source_feed": "BankTransfers",
                "source_id": row.get("BankTransferID"),
                "is_reconciled": row.get("FromIsReconciled" if a else "ToIsReconciled"),
            },
        )
    for row in records(db, "BankTransactions"):
        if (
            row.get("Status") != "AUTHORISED"
            or (row.get("BankAccount") or {}).get("AccountID") not in selected
        ):
            continue
        if row.get("BankTransactionID") in transfer_ids:
            continue
        kind = row.get("Type", "")
        if not kind.startswith(("SPEND", "RECEIVE")):
            continue
        if row.get("CurrencyCode", "GBP") != "GBP":
            raise ValueError("A selected cash transaction has an unsupported currency.")
        amount = cents(row.get("Total")) * (-1 if kind.startswith("SPEND") else 1)
        gross(date_of(row), amount)
        allocate(
            date_of(row),
            amount,
            row,
            row.get("Contact"),
            source={
                "source_feed": "BankTransactions",
                "source_id": row.get("BankTransactionID"),
                "is_reconciled": row.get("IsReconciled"),
            },
        )
    unknown_payments = 0
    for row in records(db, "Payments"):
        if (
            row.get("Status") != "AUTHORISED"
            or (row.get("Account") or {}).get("AccountID") not in selected
        ):
            continue
        kind = row.get("PaymentType")
        sign = PAYMENT_SIGNS.get(kind)
        if sign is None:
            unknown_payments += 1
            continue
        date = date_of(row)
        total = cents(row.get("BankAmount", row.get("Amount"))) * sign
        ref = row.get("Invoice") or row.get("CreditNote") or {}
        invoice = invoices.get(ref.get("InvoiceID")) or credits.get(ref.get("CreditNoteID")) or ref
        gross(date, total)
        allocate(
            date,
            total,
            invoice,
            source={
                "source_feed": "Payments",
                "source_id": row.get("PaymentID"),
                "source_invoice_id": ref.get("InvoiceID"),
                "is_reconciled": row.get("IsReconciled"),
            },
            payment_type=kind,
        )
    result = []
    for line in leaves.values():
        history = dict(line.pop("history_cents"))
        dates = line.pop("dates")
        line["history"] = {m: round(v / 100, 2) for m, v in sorted(history.items()) if v}
        line["suggestion"] = infer(history, dates, as_of)
        line["last_seen"] = max(dates)
        if line.get("sales_kind") in ["non_recurring", "other"]:
            line["suggestion"].update(
                frequency="one_off",
                growth=0,
                confidence="Non-recurring receipt · excluded from the recurring baseline",
            )
        result.append(line)
    # Sales are modelled as a small set of totals, not thousands of inferred invoice rules.
    sales_lines = [n for n in result if n.get("sales_kind")]
    result = [n for n in result if not n.get("sales_kind")]
    for scope, label in [
        ("recurring", "Recurring service receipts" if all_recurring_sales else "Scheduled recurring receipts"),
        ("non_recurring", "Non-recurring invoice receipts"),
        ("other", "Other recorded receipts"),
    ]:
        parent = group(
            "sales:" + scope,
            "sales",
            {
                "recurring": "Recurring invoice income",
                "non_recurring": "Non-recurring invoices",
                "other": "Other receipts",
            }[scope],
        )
        history = defaultdict(int)
        count = 0
        for line in sales_lines:
            if line["sales_kind"] != scope:
                continue
            count += line["transactions"]
            for month, value in line["history"].items():
                history[month] += cents(value)
        result.append(
            {
                "id": "sales:" + scope + ":cash",
                "parent": parent,
                "label": label,
                "kind": "line",
                "history": {month: value / 100 for month, value in sorted(history.items())},
                "transactions": count,
                "sales_kind": scope,
                "forecast_source": "recurring_sales",
                "suggestion": {
                    "frequency": "excluded",
                    "base": 0,
                    "sign": 1,
                    "growth": 0,
                    "growth_period": "annual",
                    "anchor": as_of,
                    "confidence": "Managed by the recurring sales model",
                },
            }
        )
    # Private deployment classifications retain stable row IDs across upgrades.
    for override in settings.get('row_reclassifications', []):
        for line in result:
            parent = nodes.get(line.get('parent'), {})
            if (line.get('account_code') == override.get('account_code')
                    and parent.get('label') in override.get('parent_labels', [])
                    and override.get('parent') in dict(ROOTS)):
                parent['parent'] = override['parent']
                parent['label'] = override.get('label', parent['label'])
                line['label'] = line['label'].replace('\x16', '£')
    used = set(id for id, _ in ROOTS)
    for line in result:
        parent = line.get("parent")
        while parent:
            used.add(parent)
            parent = nodes[parent].get("parent")
    nodes = {id: n for id, n in nodes.items() if id in used}
    recurring = recurring_sales(
        db, as_of, all_recurring_sales, cancelled_contacts,
        settings.get("customer_receipt_days", {}),
        settings.get("recurring_billing_average_months", 1),
    )
    # Borrowing stock is kept separate from repayment cash flows.
    _, balance_report = latest_report(db, "BalanceSheet")
    loan_balances = defaultdict(int)
    for row in report_rows(balance_report):
        cells = row.get("Cells", [])
        if len(cells) < 2:
            continue
        attributes = cells[0].get("Attributes", [])
        account = next(
            (by_id.get(a.get("Value")) for a in attributes if a.get("Id", "").lower() == "account"),
            None,
        )
        if not account:
            account = next(
                (
                    a
                    for a in accounts
                    if a.get("Name", "").strip() == cells[0].get("Value", "").strip()
                ),
                {},
            )
        family = loan_codes.get(str(account.get("Code", "")))
        if family and account.get("Type") != "BANK":
            try:
                loan_balances[family] += cents(money(cells[1].get("Value", 0)))
            except Exception:
                pass
    for account in accounts:
        if account.get("Type") != "BANK" or account.get("AccountID") in selected:
            continue
        name = account.get("Name", "").strip()
        family = loan_codes.get(str(account.get("Code") or ""))
        if not family and account.get("BankAccountType") == "CREDITCARD":
            family = name
        if family and name in bank:
            loan_balances[family] += max(0, -bank[name])
    # A cleared/debit borrowing account cannot imply fresh borrowing or repayments.
    # Keep all historical cash and respect any explicit user rule in the forecast.
    for line in result:
        if line["id"].startswith("loan:"):
            family = line.get("loan_family")
            if family in loan_balances and loan_balances[family] <= 0:
                line["suggestion"].update(
                    frequency="excluded",
                    base=0,
                    confidence="Xero balance cleared or debit; no new borrowing assumed",
                )
    latest_full = month_add(as_of, -1)
    inflows = received.get(latest_full, 0) / 100
    outflows = paid.get(latest_full, 0) / 100
    feeds = [
        dict(zip(["name", "status", "complete", "started"], r))
        for r in db.execute("SELECT name,status,complete,started FROM feeds")
    ]
    required = {
        "Accounts",
        "Invoices",
        "CreditNotes",
        "Payments",
        "BankTransactions",
        "BankTransfers",
    }
    timestamps = [r["complete"] for r in feeds if r["name"] in required and r["complete"]]
    warnings = []
    if unknown_payments:
        warnings.append(f"{unknown_payments} payment types need review.")
    if any(r["status"] != "Complete" or r["started"] for r in feeds if r["name"] in required):
        raise ValueError(
            "Essential transaction feeds are incomplete; retain the previous snapshot until the sync resumes."
        )
    cash = sum(bank[name] for name in CASH_NAMES)
    org = next(records(db, "Organisation"), {})
    year_end = int(org.get("FinancialYearEndMonth", 12))
    first_month = year_end % 12 + 1
    year = cutoff.year if cutoff.month >= first_month else cutoff.year - 1
    report_start = f"{year:04d}-{first_month:02d}"
    control = (
        sum(bank_opening[name] for name in CASH_NAMES)
        + sum(v for m, v in events.items() if report_start <= m <= as_of[:7])
        - cash
    )
    if abs(control) > 2:
        warnings.append(
            f"Imported cash movements differ from Xero’s Bank Summary by £{abs(control)/100:.2f}. The opening cash uses the Bank Summary. This difference is not projected as income or an expense; it needs reconciliation."
        )
    # Reconstruct month-end cash from the report opening and cached cash movements.
    # Keep the unexplained report difference separate from income and expenditure.
    first = min(events) if events else month_add(as_of, -24)
    all_months = []
    month = first
    while month <= as_of[:7]:
        all_months.append(month)
        month = month_add(month, 1)
    position = sum(bank_opening[name] for name in CASH_NAMES)
    for month in all_months:
        if month < report_start:
            position -= events.get(month, 0)
    cash_history = {}
    for month in all_months:
        adjustment = -control if month == as_of[:7] else 0
        opening = position
        position += events.get(month, 0) + adjustment
        cash_history[month] = {
            "opening": opening / 100,
            "closing": position / 100,
            "adjustment": adjustment / 100,
        }
    reconciliation = reconciliation_status(db, accounts, as_of)
    imported = [
        r["complete"]
        for r in feeds
        if r["complete"] and (r["name"] in required or r["name"] == "Reports/BankSummary/" + as_of)
    ]
    output = {
        "recurring_sales": recurring,
        "reconciliation": reconciliation,
        "import_completed_at": max(imported) if imported else None,
        "sales_basis": {
            "recurring_group": "sales:recurring",
            "non_recurring_group": "sales:non_recurring",
            "classification": (
                "All customer invoices are recurring service income. The future baseline uses the configured complete billing months for recently paying customers and excludes cancelled accounts."
                if all_recurring_sales else
                "Recurring invoice receipts are linked to Xero invoices with a RepeatingInvoiceID. Arbitrary invoices and other receipts never establish an automatic recurring baseline."
            ),
        },
        "cash_history": cash_history,
        "history_accounts": sorted(CASH_NAMES | HISTORICAL_CASH_NAMES),
        "history_basis": "Historical cash movements include archived and current cash accounts. Positions are anchored to the current Xero Bank Summary; internal transfers cancel and reconciliation differences are shown separately.",
        "schema_version": 2,
        "control_difference": control / 100,
        "currency": "GBP",
        "as_of": as_of,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "data_updated_at": min(timestamps) if timestamps else None,
        "months": all_months,
        "cash": round(cash / 100, 2),
        "cash_accounts": [
            {"id": a["AccountID"], "name": a["Name"].strip(),
             "balance": round(bank[a["Name"].strip()] / 100, 2), "current": True}
            for a in accounts if a["AccountID"] in current_selected
        ],
        "latest_full_month": latest_full,
        "metrics": {
            "receipts": round(inflows, 2),
            "payments": round(outflows, 2),
            "net": round(inflows - outflows, 2),
        },
        "nodes": list(nodes.values()) + result,
        "loans": [
            {
                "name": name,
                "balance": round(balance / 100, 2),
                "balance_basis": "signed_xero_liability",
                "line_id": "loan:" + slug(name),
            }
            for name, balance in sorted(loan_balances.items())
        ],
        "feeds": feeds,
        "warnings": warnings,
        "basis": "Cash received and paid through configured GBP cash accounts, including VAT; internal transfers cancel out.",
    }
    output["bills"] = supplier_bills(db, as_of)
    output["direct_debit_settlements"] = direct_debit_settlements(
        db, as_of, output["cash_accounts"]
    )
    output["vat"] = vat_metadata(db, as_of)
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "director_pay_basis", Path(__file__).with_name("director_pay_basis.py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    output["director_pay_basis"] = module.build(db, as_of)
    output["debt_history"] = loan_stock_history(db, accounts, loan_codes)
    output["loan_transfers"] = loan_transfers(db, loan_codes, as_of)
    db.close()
    return output


# Load the configured private cache and publish its normalized actuals through the CLI entry point.
def main():
    p = argparse.ArgumentParser()
    p.add_argument("--database", required=True)
    p.add_argument("--output", required=True)
    a = p.parse_args()
    data = build(a.database)
    previous = json.loads(Path(a.output).read_text()) if Path(a.output).exists() else {}
    data = retain_forecast_baselines(data, previous)
    atomic_json(a.output, data)
    print(
        f"Published cash-basis snapshot as at {data['as_of']}; {sum(n['kind']=='line' for n in data['nodes'])} cash lines."
    )


if __name__ == "__main__":
    main()
