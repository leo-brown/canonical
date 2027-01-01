#!/usr/bin/env python3
"""Consume an authorised dashboard refresh request using the unchanged Xero sync engine."""
import datetime as dt, fcntl, json, os, sqlite3, subprocess, sys, time
from pathlib import Path
from contextlib import closing
from zoneinfo import ZoneInfo
from runtime import STATE, XERO, ENGINE as ENGINE_CODE, config
from actuals import build, atomic_json, retain_forecast_baselines
from modules import active
from ledger import build_ledger
from debt_history import backfill as backfill_debt_history

ROOT = Path(__file__).resolve().parents[2]
ENGINE = XERO


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def read(name, default=None):
    p = STATE / name
    return json.loads(p.read_text()) if p.exists() else default


def sync_window(at=None, next_only=False):
    """Twice-daily UK wall-clock slots, including GMT/BST transitions."""
    at = at or dt.datetime.now(dt.timezone.utc)
    local = at.astimezone(ZoneInfo("Europe/London"))
    slots = [local.replace(hour=h, minute=0, second=0, microsecond=0) for h in (8, 18)]
    if next_only:
        return next((s for s in slots if s > local), slots[0] + dt.timedelta(days=1))
    return next((s for s in reversed(slots) if s <= local), slots[-1] - dt.timedelta(days=1))


# Queue the scheduled Xero worker only when the configured module and sync window permit it.
def queue_scheduled_refresh():
    if not active("xero"):
        return
    # Claim each slot once. Existing requests/checkpoints and provider pauses win.
    # Apache may own this shared lock with read-only group permissions. Linux
    # flock does not need write access; reuse its inode without changing modes.
    try:
        request_lock = (STATE / "request.lock").open("a")
    except PermissionError:
        request_lock = (STATE / "request.lock").open("r")
    with request_lock as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        status = read("sync-status.json", {})
        if read("refresh-request.json") or status.get("status") in ("running", "queued", "paused"):
            return
        data = read("actuals.json", {})
        stamp = data.get("import_completed_at") or data.get("data_updated_at")
        if not stamp:
            return  # Initial connection/import remains an explicit action.
        slot = sync_window()
        try:
            success = dt.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if success >= slot:
                return
        except (ValueError, TypeError):
            return
        claim = read("scheduled-sync.json", {})
        if claim.get("slot") == slot.isoformat():
            return
        request = {"requested_at": now(), "not_before": int(time.time()), "scheduled_slot": slot.isoformat()}
        atomic_json(STATE / "scheduled-sync.json", {"slot": slot.isoformat(), "queued_at": now()})
        atomic_json(STATE / "refresh-request.json", request)
        atomic_json(STATE / "sync-status.json", {"status": "queued", "message": "Scheduled Xero update queued (08:00 / 18:00 UK time).", "requested_at": request["requested_at"]})


# Dispatch pending refresh requests while respecting the shared lock and provider configuration.
def main():
    if config().get('modules', {}).get('monzo', {}).get('enabled') is True:
        from monzo_refresh import run
        return run()
    if not active("xero"):
        return 0
    os.umask(0o007)
    queue_scheduled_refresh()
    request = read("refresh-request.json")
    if not request:
        old = read("sync-status.json", {})
        if old.get("status") == "running":
            try:
                pid = int(old.get("pid", 0))
                if pid <= 0:
                    raise ProcessLookupError()
                os.kill(pid, 0)
                return 0
            except (ProcessLookupError, ValueError):
                request = {
                    "requested_at": old.get("requested_at", now()),
                    "not_before": int(time.time()) + 60,
                }
                atomic_json(STATE / "refresh-request.json", request)
                old.update(
                    status="paused",
                    message="The worker stopped. Resuming from the saved Xero checkpoint.",
                    retry_after=request["not_before"],
                )
                atomic_json(STATE / "sync-status.json", old)
        if not request:
            return 0
    if request.get("not_before", 0) > time.time():
        return 0
    with (STATE / "worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        request = read("refresh-request.json")
        if not request or request.get("not_before", 0) > time.time():
            return 0
        (STATE / "refresh-request.json").unlink()
        status = {
            "status": "running",
            "message": "Updating the local Xero cache…",
            "requested_at": request["requested_at"],
            "started_at": now(),
            "pid": os.getpid(),
        }
        atomic_json(STATE / "sync-status.json", status)
        try:
            child = subprocess.Popen(
                [sys.executable, str((ENGINE_CODE if ENGINE == XERO and (ENGINE_CODE / "sync.py").exists() else ENGINE) / "sync.py")],
                cwd=ENGINE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            last = ""
            for line in child.stdout:
                line = line.strip()
                if line.endswith(": complete") or "checkpoint after page" in line:
                    status["message"] = "Updating Xero · " + line
                    status["updated_at"] = now()
                    atomic_json(STATE / "sync-status.json", status)
                last = line or last
            code = child.wait()
            with closing(sqlite3.connect(ENGINE / "accounting.sqlite3")) as db:
                cooldown = db.execute("SELECT value FROM meta WHERE name='retry_after'").fetchone()
                pending = db.execute(
                    "SELECT count(*) FROM feeds WHERE started IS NOT NULL AND status NOT LIKE 'HTTP %'"
                ).fetchone()[0]
                optional = db.execute(
                    "SELECT count(*) FROM feeds WHERE status LIKE 'Missing scope:%'"
                ).fetchone()[0]
                retry = int(float(cooldown[0])) if cooldown else 0
            if pending or retry > time.time():
                status.update(
                    status="paused",
                    message="Xero update paused at a saved checkpoint. It will resume automatically.",
                    retry_after=max(int(time.time()) + 60, retry),
                )
                atomic_json(STATE / "sync-status.json", status)
                atomic_json(
                    STATE / "refresh-request.json",
                    {"requested_at": request["requested_at"], "not_before": status["retry_after"]},
                )
                return 0
            if code not in (0, 2):
                if "already running" in last:
                    status.update(
                        status="paused",
                        message="Another Xero sync is running. This update will resume automatically.",
                        retry_after=int(time.time()) + 60,
                    )
                    atomic_json(STATE / "sync-status.json", status)
                    atomic_json(
                        STATE / "refresh-request.json",
                        {
                            "requested_at": request["requested_at"],
                            "not_before": status["retry_after"],
                        },
                    )
                    return 0
                raise RuntimeError("The retained Xero sync stopped before completing.")
            snapshot = build(ENGINE / "accounting.sqlite3")
            history = {"status": "complete", "calls": 0, "missing": []}
            if snapshot.get("months"):
                status["message"] = "Completing monthly loan balances…"
                atomic_json(STATE / "sync-status.json", status)
                history = backfill_debt_history(ENGINE, snapshot["months"][0], snapshot["as_of"])
                if history["calls"]:
                    snapshot = build(ENGINE / "accounting.sqlite3")
            observation = read("direct-debit-observations.json", {})
            if observation.get("as_of") == snapshot["as_of"] and snapshot.get(
                "direct_debit_settlements"
            ):
                for name in ["reported_pending", "reported_confirmed", "transfers", "collections", "basis"]:
                    if name in observation:
                        snapshot["direct_debit_settlements"][name] = observation[name]
            if observation.get("capital") and snapshot.get("direct_debit_settlements"):
                snapshot["direct_debit_settlements"]["capital"] = observation["capital"]
            snapshot = retain_forecast_baselines(snapshot, read("actuals.json", {}))
            build_ledger(ENGINE / "accounting.sqlite3", STATE, snapshot)
            # Keep available actuals usable while rate-limited monthly loan history resumes.
            atomic_json(STATE / "actuals.json", snapshot)
            if history["status"] == "paused":
                status.update(
                    status="paused",
                    message="Monthly loan history paused at a saved checkpoint. The available dashboard figures are ready.",
                    retry_after=history["retry_after"],
                )
                atomic_json(STATE / "sync-status.json", status)
                atomic_json(
                    STATE / "refresh-request.json",
                    {"requested_at": request["requested_at"], "not_before": history["retry_after"]},
                )
                return 0
            status.update(
                status="complete",
                message="Xero data updated."
                + (
                    " Optional journal access is not enabled; cashflow uses the transaction feeds."
                    if optional
                    else ""
                ),
                completed_at=now(),
                as_of=snapshot["as_of"],
                next_allowed=int(sync_window(next_only=True).timestamp()),
            )
            atomic_json(STATE / "sync-status.json", status)
        except Exception:
            # Keep remote response bodies and all credential material out of the web response.
            status.update(
                status="error",
                message="The Xero update could not finish. The previous snapshot and your rules are still available.",
                completed_at=now(),
                next_allowed=int(time.time()) + 60,
            )
            atomic_json(STATE / "sync-status.json", status)
            raise
    return 0


if __name__ == "__main__":
    try:
        from plexus import run as plexus_run

        if active("plexus"):
            plexus_run()
        sys.exit(main())
    except Exception as error:
        print("Cashflow V2 refresh: " + type(error).__name__, file=sys.stderr)
        sys.exit(1)
