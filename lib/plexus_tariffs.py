"""Read queued product changes from explicitly tracked service-detail responses."""

import datetime as dt
import json
import math

from runtime import config

ACCOUNT_ID = str(config().get("plexus", {}).get("account_id", ""))
MAX_WATCHED = 10


def watch_ids(value):
    if not isinstance(value, list) or len(value) > MAX_WATCHED:
        raise ValueError("Track at most ten service IDs")
    ids = []
    for item in value:
        text = str(item)
        if not text.isascii() or not text.isdigit() or not 0 < int(text) < 10**10:
            raise ValueError("Invalid tracked service ID")
        text = str(int(text))
        if text not in ids:
            ids.append(text)
    return sorted(ids, key=int)


def amount(value):
    number = float(value or 0)
    if not math.isfinite(number) or not 0 <= number < 1e10:
        raise ValueError("Invalid tariff amount")
    return round(number, 2)


def changes(event):
    value = event.get("changes", [])
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return []
    return value if isinstance(value, list) else []


# Read the carrier-related change from the documented service change data.
def carrier_change(event):
    return next(
        (
            c
            for c in changes(event)
            if isinstance(c, dict) and c.get("property") == "carrier_service_id"
        ),
        None,
    )


def invoice_month(date):
    parsed = dt.date.fromisoformat(date[:10])
    return (parsed.replace(day=28) + dt.timedelta(days=4)).strftime("%Y-%m")


# Collect future tariff changes with their billing periods for the sales model.
def normalize_tariffs(pack, previous=None):
    details = pack.get("watched_services", {})
    if not isinstance(details, dict):
        raise ValueError("Invalid service detail pack")
    ids = watch_ids(list(details))
    if not ids:
        return [], [], []
    catalogue = pack.get("tariffs", {})
    if int(catalogue.get("status", {}).get("code", 0)) != 200:
        raise ValueError("Invalid tariff catalogue")
    rows = catalogue.get(
        "results",
        (
            catalogue.get("response", {}).get("results", [])
            if isinstance(catalogue.get("response"), dict)
            else []
        ),
    )
    if not isinstance(rows, list) or len(rows) > 10000:
        raise ValueError("Invalid tariff catalogue")
    products = {
        str(p["id"]): p
        for p in rows
        if isinstance(p, dict) and "id" in p and str(p.get("account_id", ACCOUNT_ID)) == ACCOUNT_ID
    }
    prior = {str(c["history_id"]): c for c in (previous or {}).get("tariff_changes", [])}
    result, notes = [], []
    for sid in ids:
        source = details[sid]
        if source.get("_missing"):
            notes.append(
                "Service #" + sid + " is no longer accessible; no tariff adjustment is forecast."
            )
            continue
        if int(source.get("status", {}).get("code", 0)) != 200 or not isinstance(
            source.get("response"), dict
        ):
            raise ValueError("Invalid watched service")
        service = source["response"]
        if str(service.get("account_id")) != ACCOUNT_ID or str(service.get("id")) != sid:
            raise ValueError("Unexpected watched service scope")
        if service.get("status") != "live":
            notes.append(
                "Service #"
                + sid
                + " is not live; its tariff changes need review outside the live-service adjustment."
            )
            continue
        history = service.get("history")
        if not isinstance(history, list) or len(history) > 10000:
            raise ValueError("Incomplete watched service history")
        product_id, current = str(service.get("carrier_service_id")), amount(service.get("mrc"))
        pending = []
        for event in history:
            if not isinstance(event, dict):
                continue
            change = carrier_change(event)
            if not change:
                continue  # scheduled_change audit summaries are never actionable changes
            event_id = str(event.get("id"))
            scheduled = event.get("scheduled_for")
            if scheduled and scheduled != "0000-00-00 00:00:00":
                if event.get("actioned"):
                    continue  # cancelled changes retain their scheduled date
                dt.datetime.fromisoformat(scheduled)
                pending.append((scheduled, event_id, event, change))
            else:
                old = prior.get(event_id)
                # Cron clears scheduled_for when it applies this exact queued event.
                # Retain the original movement until the planning baseline advances.
                if (
                    old
                    and old.get("service_id") == sid
                    and str(change.get("old")) == str(old.get("old_product_id"))
                    and str(change.get("new")) == str(old.get("new_product_id"))
                ):
                    result.append({**old, "state": "applied"})
        for date, event_id, event, change in sorted(
            pending, key=lambda item: (item[0], int(item[1]))
        ):
            old_id, new_id = str(change.get("old")), str(change.get("new"))
            if old_id != product_id or new_id not in products:
                notes.append(
                    "Service #"
                    + sid
                    + ", history #"
                    + event_id
                    + ": queued product or price could not be matched; no amount has been invented."
                )
                continue
            product = products[new_id]
            if product.get("mrc") is None:
                notes.append(
                    "Service #"
                    + sid
                    + ": the new product has no price; no amount has been invented."
                )
                continue
            future = amount(product["mrc"])
            # Scheduled service changes can explicitly override the catalogue MRC.
            explicit = next(
                (c for c in changes(event) if isinstance(c, dict) and c.get("property") == "mrc"),
                None,
            )
            if explicit:
                future = amount(explicit.get("new"))
            result.append(
                {
                    "id": sid + ":" + event_id,
                    "history_id": event_id,
                    "service_id": sid,
                    "service_name": str(service.get("name") or "")[:200],
                    "customer": str(service.get("customer_name") or "")[:180],
                    "effective_at": date,
                    "invoice_month": invoice_month(date),
                    "old_product_id": old_id,
                    "new_product_id": new_id,
                    "new_product_name": str(product.get("name") or "")[:200],
                    "old_mrc_net": current,
                    "new_mrc_net": future,
                    "delta_mrc_net": round(future - current, 2),
                    "state": "pending",
                }
            )
            product_id, current = new_id, future
    if len(result) > 200:
        raise ValueError("Too many tariff changes")
    return (
        sorted(
            result, key=lambda c: (c["effective_at"], int(c["service_id"]), int(c["history_id"]))
        ),
        ids,
        notes,
    )
