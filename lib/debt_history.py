#!/usr/bin/env python3
"""Cache monthly accrual loan stocks with the retained Xero client's rate limits.

Historical reports are immutable cache entries, fetched only for missing months.
The separate feed namespace cannot replace the dashboard's current balance sheet.
"""
import calendar, fcntl, importlib.util, json, sqlite3, sys, time
from pathlib import Path
from contextlib import closing
from actuals import balance_sheet_columns, month_add
from runtime import XERO, ENGINE, xero_settings

PREFIX = "Reports/BalanceSheetMonthly/"


def month_end(month):
    year, number = map(int, month[:7].split("-"))
    return f"{year:04d}-{number:02d}-{calendar.monthrange(year,number)[1]:02d}"


# Generate the completed month-end dates whose accrued debt reports should be retained.
def required_months(start, as_of):
    last = month_add(as_of, -1)
    month = start[:7]
    months = []
    while month <= last:
        months.append(month)
        month = month_add(month, 1)
        if len(months) > 600:
            raise ValueError("Monthly loan history exceeds 50 years.")
    return months


# Find previously retained reports to avoid fetching the same history again.
def cached_months(db):
    dates = set()
    query = "SELECT r.feed,r.payload FROM records r JOIN feeds f ON f.name=r.feed WHERE (r.feed LIKE 'Reports/BalanceSheet/%' OR r.feed LIKE 'Reports/BalanceSheetMonthly/%') AND f.status='Complete'"
    for feed, raw in db.execute(query):
        dates.update(
            date[:7]
            for date in balance_sheet_columns(json.loads(raw), feed.rsplit("/", 1)[-1]).values()
        )
    return dates


def load_engine(directory):
    path = str(Path(directory).resolve())
    sys.path.insert(0, path)
    try:
        spec = importlib.util.spec_from_file_location(
            "canonical_retained_xero", (ENGINE if Path(path) == XERO and (ENGINE / "sync.py").exists() else Path(path)) / "sync.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.remove(path)


def backfill(engine_dir, start, as_of, max_calls=8):
    """Read missing month-end reports in at most eight 12-month batches per run.

    A completed cached month is not fetched again. Token handling, call spacing,
    API budgets, Retry-After and quota checkpoints come from the existing client.
    All provider requests are GETs. Stored report writes are local cache only.
    """
    directory = Path(engine_dir)
    needed = set(required_months(start, as_of))
    calls = 0
    if not needed:
        return {"status": "complete", "calls": 0, "missing": []}
    with (directory / "sync.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {
                "status": "paused",
                "calls": 0,
                "retry_after": int(time.time()) + 60,
                "missing": sorted(needed),
            }
        with closing(sqlite3.connect(directory / "accounting.sqlite3")) as db:
            missing = needed - cached_months(db)
            if not missing:
                return {"status": "complete", "calls": 0, "missing": []}
            cooldown = db.execute("SELECT value FROM meta WHERE name='retry_after'").fetchone()
            if cooldown and float(cooldown[0]) > time.time():
                return {
                    "status": "paused",
                    "calls": 0,
                    "retry_after": int(float(cooldown[0])),
                    "missing": sorted(missing),
                }
            config = xero_settings(directory)
            engine = load_engine(directory)
            client = engine.Xero(config["xero"], db)
            client.limit = min(client.limit, 8, max(1, int(max_calls)))
            try:
                client.authenticate()
                if not engine.scope_allowed(client.token, ("reports.balancesheet", "reports")):
                    raise ValueError("Xero balance-sheet reporting access is unavailable.")
                while missing:
                    end = month_end(max(missing))
                    feed = PREFIX + end
                    payload = client.get(
                        "Reports/BalanceSheet",
                        {
                            "date": end,
                            "periods": 11,
                            "timeframe": "MONTH",
                            "standardLayout": "true",
                        },
                    )
                    reports = payload.get("Reports")
                    if not isinstance(reports, list) or not reports:
                        raise ValueError("Monthly balance sheet was empty.")
                    # Never mark a report complete when its dated target column is absent.
                    covered = {
                        date[:7]
                        for report in reports
                        for date in balance_sheet_columns(report, end).values()
                    }
                    if end[:7] not in covered:
                        raise ValueError(
                            "Monthly balance sheet did not contain the requested month."
                        )
                    stamp = engine.stamp()
                    with db:
                        db.execute("DELETE FROM records WHERE feed=?", (feed,))
                        for index, report in enumerate(reports):
                            db.execute(
                                "INSERT OR REPLACE INTO records(feed,id,payload) VALUES(?,?,?)",
                                (feed, str(index), engine.dump(report)),
                            )
                        db.execute(
                            "INSERT INTO feeds(name,status,complete,started,cursor,watermark) VALUES(?,'Complete',?,NULL,1,NULL) ON CONFLICT(name) DO UPDATE SET status='Complete',complete=excluded.complete,started=NULL,cursor=1,watermark=NULL",
                            (feed, stamp),
                        )
                    missing = needed - cached_months(db)
                calls = client.calls
            except engine.Paused:
                cooldown = db.execute("SELECT value FROM meta WHERE name='retry_after'").fetchone()
                retry = max(int(time.time()) + 60, int(float(cooldown[0])) if cooldown else 0)
                return {
                    "status": "paused",
                    "calls": client.calls,
                    "retry_after": retry,
                    "missing": sorted(missing),
                }
    return {"status": "complete", "calls": calls, "missing": []}
