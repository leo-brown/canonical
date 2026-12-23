#!/usr/bin/env python3
"""One read-only Plexus pack per manual sync; no API access during page renders."""
import datetime as dt, fcntl, json, os, sys, time, urllib.request, urllib.error
from pathlib import Path
from actuals import atomic_json
from runtime import STATE, config
from modules import active
from plexus_tariffs import watch_ids, normalize_tariffs

ROOT = Path(__file__).resolve().parents[2]
CONFIG = config()
API = CONFIG.get("plexus", {}).get("base_url", "")
ACCOUNT_ID = str(CONFIG.get("plexus", {}).get("account_id", ""))
MAX_BYTES = 16_000_000


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def read(name, default=None):
    p = STATE / name
    return json.loads(p.read_text()) if p.exists() else default


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Limited(Exception):
    def __init__(self, seconds):
        self.seconds = max(60, min(seconds, 86400))


def response(data):
    if (
        not isinstance(data, dict)
        or int(data.get("status", {}).get("code", 0)) != 200
        or not isinstance(data.get("response"), dict)
    ):
        raise ValueError("Invalid Plexus response")
    return data["response"]


# Convert the returned service and pipeline payload into the compact private cache used by the model.
def normalize(pack, synced_at, previous=None):
    recurring = response(pack["recurring"])
    overview = response(pack["summary"])
    listing = response(pack["services"])
    services = pack["services"].get("results", listing.get("results", []))
    if (
        recurring.get("amount_basis") != "excluding_vat"
        or overview.get("amount_basis") != "excluding_vat"
        or recurring.get("currency_code") != "GBP"
    ):
        raise ValueError("Unsupported reporting basis")
    if (
        not isinstance(services, list)
        or len(services) != int(listing["total_results"])
        or len(services) > 2000
    ):
        raise ValueError("Incomplete service pack")
    if any(str(s.get("account_id")) != ACCOUNT_ID or s.get("status") != "progress" for s in services):
        raise ValueError("Unexpected account or service scope")
    months = recurring.get("months", [])
    if not isinstance(months, list) or not months or len(months) > 60:
        raise ValueError("Invalid monthly report")

    def amount(x):
        v = float(x or 0)
        if not 0 <= v < 1e10:
            raise ValueError("Invalid amount")
        return round(v, 2)

    appointments = []
    undated = 0
    for s in services:
        dates = sorted(
            a.get("date", "")
            for a in s.get("appointments", [])
            if a.get("type") == "install" and a.get("date")
        )
        # The billing model also uses the first install appointment per service.
        date = dates[0][:10] if dates else None
        if date:
            dt.date.fromisoformat(date)
        else:
            undated += 1
        appointments.append(
            {
                "id": str(s["id"]),
                "name": str(s.get("name") or "")[:200],
                "customer": str(s.get("customer_name") or "")[:180],
                "install_date": date,
                "mrc_net": amount(s.get("mrc")),
                "nrc_net": amount(s.get("nrc")),
                "status": "progress",
            }
        )
    history = []
    forecast = []
    for m in months:
        month = m["month"]
        dt.date.fromisoformat(month + "-01")
        if m.get("recurring_invoice_count", 0) > 0 and month < recurring["current_month"]:
            history.append(
                {
                    "month": month,
                    "growth": amount(m.get("recurring_gain")),
                    "churn": amount(m.get("recurring_loss")),
                    "net": round(float(m.get("recurring_net_change") or 0), 2),
                    "total": amount(m.get("known_recurring")),
                    "invoices": int(m.get("recurring_invoice_count", 0)),
                    "installs": int(m.get("new_recurring_connections", 0)),
                    "new_customers": int(m.get("recurring_new_customer_count", 0)),
                    "lost_customers": int(m.get("recurring_lost_customer_count", 0)),
                }
            )
        if month >= recurring["current_month"]:
            forecast.append(
                {
                    "month": month,
                    "invoice_date": m["recurring_invoice_date"],
                    "connections": int(m.get("booked_connections", 0)),
                    "new_mrc_net": amount(m.get("booked_recurring_new")),
                    "lost_mrc_net": amount(m.get("booked_recurring_loss_new")),
                    "nrc_net": amount(m.get("booked_nrc")),
                    "stop_services": [
                        {
                            "id": str(s["service_id"]),
                            "name": str(s.get("service_name") or "")[:200],
                            "customer": str(s.get("customer_name") or "")[:180],
                            "mrc_net": amount(s.get("monthly_amount")),
                        }
                        for s in m.get("booked_loss_event_service_rows", [])
                    ],
                }
            )
    active = {}
    if "active" in pack:
        total = response(pack["active"])
        rows = pack["active"].get("results", total.get("results", []))
        count = int(total["total_results"])
        if (
            count < 0
            or count > 10000000
            or any(str(s.get("account_id")) != ACCOUNT_ID or s.get("status") != "live" for s in rows)
        ):
            raise ValueError("Unexpected live service count scope")
        active = {
            "active_connections": count,
            "active_connections_as_of": synced_at,
            "active_connections_basis": "Plexus live services; exact total from one scoped count request",
        }
    tariff_changes, tracked, tariff_notes = normalize_tariffs(pack, previous)
    future = [s for s in appointments if s["install_date"] and s["install_date"] > synced_at[:10]]
    return {
        **active,
        "schema_version": 2,
        "synced_at": synced_at,
        "tariff_changes": tariff_changes,
        "tariff_watch": tracked,
        "tariff_notes": tariff_notes,
        "account_id": ACCOUNT_ID,
        "amount_basis": "excluding_vat",
        "currency": "GBP",
        "current_month": recurring["current_month"],
        "history": history,
        "months": forecast,
        "services": appointments,
        "undated_services": undated,
        "future_bookings": len(future),
        "summary": {
            k: overview.get(k) for k in ["from", "to", "current_month", "totals", "outstanding"]
        },
        "basis": "Read-only Plexus recurring report and progress services. MRC and NRC exclude VAT. Service periods are invoiced on the first of the following month; installation fees follow the installation date. Xero remains the cash and opening-balance source.",
    }


# Fetch the requested service information under the configured account scope and limits.
def fetch_pack(key, opener=None, pause=time.sleep, watched=()):
    opener = opener or urllib.request.build_opener(NoRedirect())
    feeds = [
        ("recurring", "/invoices/recurring_revenue?history=1y&forecast=1y&include_nrc=1"),
        ("summary", "/invoices/summary?months=3"),
        ("services", "/services?status=progress&page_size=500&page=1"),
        ("active", "/services?status=live&page_size=1&page=1"),
    ]
    watched = watch_ids(list(watched))
    if watched:
        feeds += [("tariffs", "/carriers/services")] + [
            ("service_" + sid, "/services/" + sid) for sid in watched
        ]
    pack = {}
    for name, path in feeds:
        if pack:
            pause(2.5)
        req = urllib.request.Request(
            API + path,
            headers={
                "X-API-Key": key,
                "Accept": "application/json",
                "User-Agent": "Canonical/2 (read-only cashflow cache)",
            },
            method="GET",
        )
        try:
            with opener.open(req, timeout=60) as r:
                body = r.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    raise ValueError("Pack limit exceeded")
                data = json.loads(body)
        except urllib.error.HTTPError as e:
            if e.code == 404 and name.startswith("service_"):
                pack[name] = {"_missing": True}
                continue
            if e.code == 429:
                try:
                    seconds = int(e.headers.get("Retry-After", "3600"))
                except ValueError:
                    seconds = 3600
                raise Limited(seconds) from None
            raise RuntimeError("Plexus HTTP " + str(e.code)) from None
        if name == "tariffs":
            if int(data.get("status", {}).get("code", 0)) != 200 or not isinstance(
                data.get("results"), list
            ):
                raise ValueError("Invalid tariff catalogue")
        else:
            response(data)
        pack[name] = data
    # A larger future pipeline is fetched in bounded bulk pages, never per-service calls.
    first = response(pack["services"])
    total = int(first["total_results"])
    size = int(first["page_size"])
    rows = list(pack["services"].get("results", first.get("results", [])))
    if total > 2000 or size < 1:
        raise ValueError("Service pack limit exceeded")
    for page in range(2, (total + size - 1) // size + 1):
        pause(2.5)
        req = urllib.request.Request(
            API + "/services?status=progress&page_size=500&page=" + str(page),
            headers={"X-API-Key": key, "Accept": "application/json", "User-Agent": "Canonical/2"},
            method="GET",
        )
        try:
            with opener.open(req, timeout=60) as r:
                body = r.read(MAX_BYTES + 1)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                raise Limited(3600) from None
            raise RuntimeError("Plexus service page failed") from None
        if len(body) > MAX_BYTES:
            raise ValueError("Pack limit exceeded")
        data = json.loads(body)
        result = response(data)
        if int(result["total_results"]) != total:
            raise ValueError("Pipeline changed during paging")
        rows += data.get("results", result.get("results", []))
    pack["services"]["results"] = rows
    if watched:
        pack["watched_services"] = {sid: pack.pop("service_" + sid) for sid in watched}
    return pack


def run(initial=False):
    if not active("plexus"):
        return 0
    os.umask(0o077)
    lock_path = STATE / "plexus-worker.lock"
    new_lock = not lock_path.exists()
    with lock_path.open("a") as lock:
        if new_lock:
            # Web settings coordinate through this empty lock, never the raw API pack.
            lock_path.chmod(0o660)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        request = read("plexus-request.json")
        old = read("plexus-status.json", {})
        if not initial and not request:
            if old.get("status") == "running":
                try:
                    pid = int(old.get("pid", 0))
                    if pid <= 0:
                        raise ProcessLookupError()
                    os.kill(pid, 0)
                except (ProcessLookupError, ValueError):
                    retry = int(time.time()) + 60
                    atomic_json(
                        STATE / "plexus-request.json", {"requested_at": now(), "not_before": retry}
                    )
                    old.update(
                        status="paused",
                        retry_after=retry,
                        message="The Plexus worker stopped. Its cached pack is retained; the fetch will retry.",
                    )
                    atomic_json(STATE / "plexus-status.json", old)
            return 0
        if request and request.get("not_before", 0) > time.time():
            return 0
        if request:
            (STATE / "plexus-request.json").unlink()
        status = {
            "status": "running",
            "started_at": now(),
            "pid": os.getpid(),
            "synced_at": old.get("synced_at"),
            "message": "Fetching a compact read-only Plexus pack…",
        }
        atomic_json(STATE / "plexus-status.json", status)
        try:
            seed = STATE / "plexus-initial-pack.json"
            if initial and seed.exists():
                pack = json.loads(seed.read_text())
            else:
                if old.get("status") == "paused" and int(old.get("next_allowed", 0)) > time.time():
                    raise Limited(int(old["next_allowed"] - time.time()))
                key = CONFIG.get("plexus", {}).get("api_key", "")
                if not key or any(c.isspace() for c in key):
                    raise ValueError("Invalid API key")
                pack = fetch_pack(
                    key, watched=read("plexus-watch.json", {"service_ids": []})["service_ids"]
                )
            atomic_json(STATE / "plexus-pending-pack.json", pack)
            (STATE / "plexus-pending-pack.json").chmod(0o600)
            stamp = now()
            snapshot = normalize(pack, stamp, read("plexus.json", {}))
            atomic_json(STATE / "plexus.json", snapshot)
            atomic_json(STATE / "plexus-pack.json", pack)
            (STATE / "plexus-pack.json").chmod(0o600)
            status.update(
                status="complete",
                synced_at=stamp,
                completed_at=stamp,
                next_allowed=0,
                message="Plexus cache updated.",
            )
            atomic_json(STATE / "plexus-status.json", status)
        except Limited as e:
            retry = int(time.time()) + e.seconds
            status.update(
                status="paused",
                retry_after=retry,
                next_allowed=retry,
                message="Plexus rate limit: the previous cached pack is retained.",
            )
            atomic_json(STATE / "plexus-status.json", status)
            atomic_json(STATE / "plexus-request.json", {"requested_at": now(), "not_before": retry})
        except Exception as error:
            status.update(
                status="error",
                completed_at=now(),
                next_allowed=0,
                message="Plexus could not be updated. The previous pack and all saved rules are retained.",
            )
            atomic_json(STATE / "plexus-status.json", status)
            print("Canonical Plexus: " + type(error).__name__, file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(run("--initial" in sys.argv))
