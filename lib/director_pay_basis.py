"""Small, read-only accounting basis for director-pay planning. No provider calls."""

import datetime as dt, json, re


def rows(report):
    for row in report.get("Rows", []):
        if row.get("Cells"):
            yield row
        yield from rows(row)


def amount(value):
    text = str(value or "0").replace(",", "").replace("£", "").strip()
    return float("-" + text[1:-1] if text.startswith("(") else (text or "0"))


# Collect the accounting evidence needed for salary, dividends and company profit assumptions.
def build(db, as_of):
    read = lambda feed: (
        json.loads(r[0]) for r in db.execute("SELECT payload FROM records WHERE feed=?", (feed,))
    )
    org = next(read("Organisation"), {})
    end_month, end_day = int(org.get("FinancialYearEndMonth", 12)), int(
        org.get("FinancialYearEndDay", 31)
    )
    accounts = {
        str(a.get("Code")): {"name": a.get("Name", ""), "type": a.get("Type", "")}
        for a in read("Accounts")
        if a.get("Code")
    }
    reports = []
    for feed, raw in db.execute(
        "SELECT feed,payload FROM records WHERE feed LIKE 'Reports/ProfitAndLoss/%'"
    ):
        report = json.loads(raw)
        through = feed.rsplit("/", 1)[-1]
        if not re.fullmatch(r"20\d\d-\d\d-\d\d", through) or through > as_of:
            continue
        totals = {
            str(r["Cells"][0].get("Value", "")).strip().lower(): amount(r["Cells"][1].get("Value"))
            for r in rows(report)
            if len(r["Cells"]) > 1 and r.get("RowType") != "Header"
        }
        # Xero supplies FY-to-date reports. Do not annualise a partly billed month.
        titles = report.get("ReportTitles", [])
        title = next((t for t in titles if " to " in t), "")
        try:
            start = dt.datetime.strptime(title.split(" to ")[0], "%d %B %Y").date().isoformat()
        except ValueError:
            continue
        if int(start[5:7]) != end_month % 12 + 1 or start[8:] != "01":
            continue
        year = int(start[:4]) + (end_month != 12)
        tax = sum(
            v
            for k, v in totals.items()
            if k in ("corporation tax", "corporation tax expense", "income tax expense", "taxation")
        )
        depreciation = sum(
            v
            for k, v in totals.items()
            if ("depreciation" in k or "amortisation" in k)
            and not k.startswith("total")
            and "basis" not in k
            and "change" not in k
        )
        net = totals.get(
            "net profit", totals.get("net profit/(loss)", totals.get("profit after taxation"))
        )
        if net is None:
            continue
        dividends_expensed = sum(
            v for k, v in totals.items() if k in ("dividends paid", "dividends")
        )
        reports.append(
            {
                "dividends_expensed": dividends_expensed,
                "year": year,
                "start": start,
                "through": through,
                "net_profit": net,
                "corporation_tax": tax,
                "profit_before_tax": round(net + tax + dividends_expensed, 2),
                "depreciation": round(depreciation, 2),
                "income": totals.get("total income", 0),
                "feed": feed,
            }
        )
    # Only completed earlier months enter the actual/forecast bridge. Current
    # month uses the full-month cash-derived planning estimate once, not twice.
    selected = {}
    for report in sorted(reports, key=lambda r: r["through"]):
        if report["through"][:7] < as_of[:7]:
            selected[str(report["year"])] = report
    closed = [r for r in reports if r["through"][5:10] == f"{end_month:02d}-{end_day:02d}"]
    closed.sort(key=lambda r: r["through"])
    reserves = None
    for feed, raw in db.execute(
        "SELECT feed,payload FROM records WHERE feed LIKE 'Reports/BalanceSheet/%' ORDER BY feed"
    ):
        report = json.loads(raw)
        header = next((r for r in report.get("Rows", []) if r.get("RowType") == "Header"), {})
        cells = header.get("Cells", [])
        try:
            date = dt.datetime.strptime(cells[1]["Value"], "%d %b %Y").date().isoformat()
        except (ValueError, KeyError, IndexError):
            continue
        if date > as_of or date[:7] >= as_of[:7]:
            continue
        totals = {
            str(r["Cells"][0].get("Value", "")).strip().lower(): amount(r["Cells"][1].get("Value"))
            for r in rows(report)
            if len(r["Cells"]) > 1 and r.get("RowType") != "Header"
        }
        if "retained earnings" not in totals:
            continue
        item = {
            "date": date,
            "retained_earnings": totals["retained earnings"],
            "current_year_earnings": totals.get("current year earnings", 0),
            "feed": feed,
        }
        item["available"] = round(item["retained_earnings"] + item["current_year_earnings"], 2)
        if reserves is None or (date, feed) > (reserves["date"], reserves["feed"]):
            reserves = item
    dividend_codes = {c for c, a in accounts.items() if "dividend" in a["name"].lower()}
    dividends = {}

    def collect(date, value):
        if not date or date[:7] >= as_of[:7] or not value:
            return
        year = int(date[:4]) + (int(date[5:7]) > end_month)
        dividends[str(year)] = round(dividends.get(str(year), 0) + value, 2)

    def date_of(row):
        raw = row.get("DateString") or row.get("Date") or ""
        if str(raw).startswith("/Date("):
            return (
                dt.datetime.fromtimestamp(
                    int(re.search(r"-?\d+", raw).group()) / 1000, dt.timezone.utc
                )
                .date()
                .isoformat()
            )
        return str(raw)[:10]

    if dividend_codes:
        for row in read("BankTransactions"):
            if row.get("Status") in ("DELETED", "VOIDED"):
                continue
            for line in row.get("LineItems", []):
                if str(line.get("AccountCode")) in dividend_codes:
                    collect(
                        date_of(row),
                        amount(line.get("LineAmount"))
                        * (-1 if row.get("Type") == "RECEIVE" else 1),
                    )
        for row in read("ManualJournals"):
            if row.get("Status") != "POSTED":
                continue
            for line in row.get("JournalLines", []):
                if str(line.get("AccountCode")) in dividend_codes:
                    collect(date_of(row), amount(line.get("LineAmount")))
    return {
        "version": 1,
        "as_of": as_of,
        "year_end_month": end_month,
        "year_end_day": end_day,
        "accounts": accounts,
        "reports": selected,
        "last_closed": closed[-1] if closed else None,
        "reserves": reserves,
        "historical_dividends": dividends,
        "dividend_codes": sorted(dividend_codes),
        "basis": "Cached Xero accrual P&L, completed-month reserves and identified dividend ledger postings. Forecast profits remain a cash-derived planning estimate, not signed distributable accounts.",
    }
