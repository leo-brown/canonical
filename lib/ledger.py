#!/usr/bin/env python3
"""Bank-statement cache derived only from the retained Xero database. No API calls."""
import argparse, hashlib, json, os, shutil, sqlite3, tempfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path
from actuals import (
    CASH_NAMES,
    configure_accounts,
    HISTORICAL_CASH_NAMES,
    PAYMENT_SIGNS,
    records,
    date_of,
    cents,
    latest_report,
    report_rows,
    money,
    atomic_json,
)


# Generate the month range used when bucketing historical statements.
def months(first, last):
    year, month = map(int, first.split("-"))
    while f"{year:04d}-{month:02d}" <= last:
        yield f"{year:04d}-{month:02d}"
        month += 1
        if month == 13:
            year, month = year + 1, 1


# Read the recorded bank statement transactions from the cached Xero records in date order.
def extract(db, snapshot):
    as_of, report = latest_report(db, "BankSummary")
    if as_of != snapshot["as_of"]:
        raise ValueError("Ledger and cashflow need the same Bank Summary date.")
    balances = {}
    for row in report_rows(report):
        cells = row.get("Cells", [])
        if len(cells) >= 5:
            try:
                balances[cells[0].get("Value", "").strip()] = cents(money(cells[4]["Value"]))
            except (ValueError, ArithmeticError):
                pass
    configure_accounts(list(records(db, "Accounts")))
    names = CASH_NAMES | HISTORICAL_CASH_NAMES
    accounts = {
        a["AccountID"]: a
        for a in records(db, "Accounts")
        if a.get("Type") == "BANK"
        and a.get("CurrencyCode", "GBP") == "GBP"
        and a.get("Name", "").strip() in names
    }
    if not CASH_NAMES <= {a["Name"].strip() for a in accounts.values()}:
        raise ValueError("Cash account list is incomplete.")
    invoices = {r["InvoiceID"]: r for r in records(db, "Invoices")}
    credits = {r["CreditNoteID"]: r for r in records(db, "CreditNotes")}
    entries = defaultdict(list)
    seen = set()
    transfer_ids = set()

    def add(
        bank,
        source,
        row,
        amount,
        description,
        reference="",
        invoice_id=None,
        invoice_type=None,
        planned_date=None,
        transfer=False,
        internal_transfer=False,
        reconciled=None,
    ):
        date = date_of(row)
        source_id = row.get(
            {
                "Payments": "PaymentID",
                "BankTransactions": "BankTransactionID",
                "BankTransfers": "BankTransferID",
            }[source]
        )
        if bank not in accounts or not source_id or not date or date > as_of or not amount:
            return
        key = (source, source_id, bank)
        if key in seen:
            return
        seen.add(key)
        entries[bank].append(
            {
                "id": ":".join(key),
                "bank_id": bank,
                "date": date,
                "amount": amount / 100,
                "description": str(description or "Bank movement")[:500],
                "reference": str(reference or "")[:200],
                "source": source,
                "source_id": source_id,
                "invoice_id": invoice_id,
                "invoice_type": invoice_type,
                "planned_date": planned_date,
                "transfer": transfer,
                "internal_transfer": internal_transfer,
                "reconciled": reconciled,
            }
        )

    for row in records(db, "BankTransfers"):
        if row.get("Status") != "AUTHORISED":
            continue
        transfer_ids.update(row.get(k) for k in ["FromBankTransactionID", "ToBankTransactionID"])
        source, target = row.get("FromBankAccount") or {}, row.get("ToBankAccount") or {}
        amount = cents(row.get("Amount"))
        for bank, other, sign, field in [
            (source, target, -1, "FromIsReconciled"),
            (target, source, 1, "ToIsReconciled"),
        ]:
            other_name = (
                accounts.get(other.get("AccountID"), {}).get("Name")
                or other.get("Name")
                or "another account"
            )
            add(
                bank.get("AccountID"),
                "BankTransfers",
                row,
                amount * sign,
                "Transfer " + ("to " if sign < 0 else "from ") + other_name,
                row.get("Reference"),
                transfer=True,
                internal_transfer=source.get("AccountID") in accounts
                and target.get("AccountID") in accounts,
                reconciled=row.get(field),
            )
    for row in records(db, "BankTransactions"):
        if row.get("Status") != "AUTHORISED" or row.get("BankTransactionID") in transfer_ids:
            continue
        kind = row.get("Type", "")
        if not kind.startswith(("SPEND", "RECEIVE")):
            continue
        bank = (row.get("BankAccount") or {}).get("AccountID")
        if bank not in accounts:
            continue
        if row.get("CurrencyCode", "GBP") != "GBP":
            raise ValueError("Unsupported ledger transaction currency.")
        contact = (row.get("Contact") or {}).get("Name") or "Bank movement"
        descriptions = "; ".join(
            dict.fromkeys(
                str(x.get("Description", ""))
                for x in row.get("LineItems", [])
                if x.get("Description")
            )
        )
        add(
            bank,
            "BankTransactions",
            row,
            cents(row.get("Total")) * (-1 if kind.startswith("SPEND") else 1),
            contact + (" · " + descriptions if descriptions else ""),
            row.get("Reference"),
            reconciled=row.get("IsReconciled"),
        )
    for row in records(db, "Payments"):
        bank = (row.get("Account") or {}).get("AccountID")
        sign = PAYMENT_SIGNS.get(row.get("PaymentType"))
        if row.get("Status") != "AUTHORISED" or bank not in accounts or sign is None:
            continue
        ref = row.get("Invoice") or row.get("CreditNote") or {}
        invoice = invoices.get(ref.get("InvoiceID")) or credits.get(ref.get("CreditNoteID")) or ref
        label = (invoice.get("Contact") or {}).get("Name") or "Invoice payment"
        reference = (
            invoice.get("InvoiceNumber")
            or invoice.get("CreditNoteNumber")
            or row.get("Reference")
            or ""
        )
        add(
            bank,
            "Payments",
            row,
            cents(row.get("BankAmount", row.get("Amount"))) * sign,
            label,
            reference,
            ref.get("InvoiceID"),
            invoice_type=invoice.get("Type"),
            planned_date=(
                date_of(
                    {
                        "DateString": invoice.get("PlannedPaymentDateString"),
                        "Date": invoice.get("PlannedPaymentDate"),
                    }
                )
                if invoice.get("Type") == "ACCPAY"
                else None
            ),
            reconciled=row.get("IsReconciled"),
        )
    output = []
    for bank, account in accounts.items():
        name = account["Name"].strip()
        rows = sorted(entries[bank], key=lambda r: (r["date"], r["id"]))
        closing = balances.get(name, 0)
        if name in CASH_NAMES and name not in balances:
            raise ValueError("A current bank balance is missing.")
        buckets = defaultdict(list)
        for row in rows:
            buckets[row["date"][:7]].append(row)
        first = rows[0]["date"][:7] if rows else as_of[:7]
        monthly = {}
        position = closing
        for month in reversed(list(months(first, as_of[:7]))):
            amount = sum(cents(r["amount"]) for r in buckets[month])
            opening = position - amount
            monthly[month] = {
                "count": len(buckets[month]),
                "amount": amount / 100,
                "opening": opening / 100,
                "closing": position / 100,
            }
            position = opening
        output.append(
            {
                "id": bank,
                "name": name,
                "key": hashlib.sha256(bank.encode()).hexdigest()[:24],
                "balance": closing / 100,
                "opening": position / 100,
                "current": name in CASH_NAMES,
                "months": monthly,
                "rows": buckets,
            }
        )
    return {
        "as_of": as_of,
        "xero_updated": snapshot.get("import_completed_at") or snapshot.get("data_updated_at"),
        "accounts": output,
    }


def build_ledger(database, state, snapshot=None):
    """Publish a complete cache generation before atomically switching the reader index."""
    state = Path(state)
    snapshot = snapshot or json.loads((state / "actuals.json").read_text())
    with closing(sqlite3.connect("file:" + str(database) + "?mode=ro", uri=True)) as db:
        data = extract(db, snapshot)
    return publish_ledger(state, data)


def account_cash_history(data, common_start=None):
    """A compact, optional snapshot of each account's known monthly balances."""
    history = {}
    for account in data.get('accounts', []):
        months = account.get('months', {})
        if not months:
            continue
        first = min(months)
        start = account.get('coverage_start') or (common_start if common_start and common_start[:7] == first else first + '-01')
        history[account['id']] = {
            'from': start,
            **({'zero_before_opening': True} if account.get('zero_before_opening') else {}),
            'months': {month: {'opening': row['opening'], 'closing': row['closing']} for month, row in months.items()},
        }
    return history


def publish_ledger(state, data):
    """Publish normalized provider account rows using the shared generation format."""
    root = state / "ledger-cache"
    root.mkdir(mode=0o2770, exist_ok=True)
    root.chmod(0o2770)
    directory = Path(tempfile.mkdtemp(prefix="ledger-", dir=root))
    # Keep the shared group on new pages even under the provider worker's 0077 umask.
    directory.chmod(0o2770)
    published = False
    try:
        for account in data["accounts"]:
            for month, rows in account.pop("rows").items():
                if rows:
                    atomic_json(directory / (account["key"] + "--" + month + ".json"), rows)
        data["generation"] = directory.name
        if os.geteuid() == 0:
            owner = state.stat()
            for path in [root, directory, *directory.iterdir()]:
                os.chown(path, owner.st_uid, owner.st_gid)
        atomic_json(state / "ledger-index.json", data)
        published = True
        if os.geteuid() == 0:
            os.chown(state / "ledger-index.json", state.stat().st_uid, state.stat().st_gid)
        # Disposable derived caches only; retain the current and previous generation.
        generations = sorted(
            (p for p in root.iterdir() if p.is_dir() and p.name.startswith("ledger-")),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in generations[2:]:
            try:
                shutil.rmtree(old)
            except OSError:
                pass  # Cache cleanup must not invalidate a published index.
    except Exception:
        if not published:
            shutil.rmtree(directory, ignore_errors=True)
        raise
    return {
        "as_of": data["as_of"],
        "accounts": len(data["accounts"]),
        "transactions": sum(m["count"] for a in data["accounts"] for m in a["months"].values()),
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--database", required=True)
    p.add_argument("--state", required=True)
    args = p.parse_args()
    print(json.dumps(build_ledger(Path(args.database), Path(args.state))))
