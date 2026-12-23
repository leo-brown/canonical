"""Service-stop evidence for the cashflow churn assumption.

Only explicit live-to-stopped events qualify. Invoice-report losses remain a separate
measure: they can include tariff adjustments and differ from service stop dates.
"""

from decimal import Decimal, ROUND_HALF_UP


def month_add(month, offset):
    year, number = map(int, month[:7].split("-"))
    index = year * 12 + number - 1 + offset
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def event_date(event):
    """Use the CRM reporting convention; pending scheduled events are not actuals."""
    if event.get("scheduled_for") and not event.get("actioned"):
        return None
    return (event.get("actioned") or event.get("created") or "")[:10] or None


# Normalize monetary evidence before including it in churn totals.
def money(value):
    return int((Decimal(str(value or 0)) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def summarize(services, as_of, invoice_history=(), lookback=6, coverage=None):
    """Summarise terminal stops in a currently-stopped cohort, including zero months.

    A service is counted once at its latest completed live-to-stopped transition.
    Reverse later MRC changes where recorded, so a later zero price does not erase
    the value lost. Cancelled progress orders and unexecuted schedules are excluded.
    """
    current = as_of[:7]
    first = month_add(current, -lookback)
    months = [month_add(first, i) for i in range(lookback)]
    buckets = {
        month: {"month": month, "services": 0, "customers": set(), "lost_cents": 0}
        for month in months
    }
    events = []
    missing = []
    for service in services:
        if service.get("status") != "stopped":
            continue
        stops = []
        for event in service.get("events", []):
            date = event_date(event)
            if not date or date > as_of:
                continue
            if any(
                c.get("property") == "status"
                and str(c.get("old")).lower() == "live"
                and str(c.get("new")).lower() == "stopped"
                for c in event.get("changes", [])
            ):
                stops.append((date, str(event.get("created", "")), event))
        if not stops:
            missing.append(service["id"])
            continue
        date, created, stop = max(stops, key=lambda item: (item[0], item[1]))
        amount = money(service.get("mrc_net", 0))
        later = sorted(
            service.get("events", []), key=lambda e: str(e.get("created", "")), reverse=True
        )
        for event in later:
            if str(event.get("created", "")) < created:
                continue
            if not event_date(event):
                continue
            for change in reversed(event.get("changes", [])):
                if change.get("property") == "mrc" and change.get("old") is not None:
                    amount = money(change["old"])
        amount = max(0, amount)
        row = {"service_id": service["id"], "date": date, "mrc_net": amount / 100}
        events.append(row)
        if date[:7] in buckets:
            bucket = buckets[date[:7]]
            bucket["services"] += 1
            bucket["customers"].add(service.get("customer_id", service["id"]))
            bucket["lost_cents"] += amount
    invoiced = {row["month"]: row for row in invoice_history}
    rows = []
    for month, bucket in buckets.items():
        rows.append(
            {
                "month": month,
                "services": bucket["services"],
                "customers": len(bucket["customers"]),
                "lost_mrc_net": bucket["lost_cents"] / 100,
                "invoice_loss_net": invoiced.get(month, {}).get("churn"),
            }
        )
    return {
        "schema_version": 1,
        "as_of": as_of,
        "lookback": lookback,
        "from": first,
        "to": months[-1],
        "monthly": rows,
        "average_mrc_net": round(sum(r["lost_mrc_net"] for r in rows) / lookback, 2),
        "average_services": round(sum(r["services"] for r in rows) / lookback, 2),
        "current_month": {
            "month": current,
            "services": sum(e["date"][:7] == current for e in events),
            "lost_mrc_net": round(sum(e["mrc_net"] for e in events if e["date"][:7] == current), 2),
        },
        "events": sorted(
            [e for e in events if e["date"][:7] >= first],
            key=lambda e: (e["date"], e["service_id"]),
        ),
        "coverage": coverage or {},
        "unmatched_status_count": len(missing),
        "basis": "Explicit live-to-stopped history for currently stopped services updated since the start of the review window. Completed events use actioned date, then created date, matching the CRM. Pending schedules and progress-order cancellations are excluded. Reactivated services are outside this cohort, so this is terminal service attrition rather than all historical stop/restart events. Values exclude VAT.",
    }
