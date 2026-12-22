from datetime import datetime

# Fixed English names so the prompt reads the same whatever the server locale.
_WEEKDAYS = (
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
)


def current_date_label(now: datetime | None = None) -> str:
    """Return the current date as an ISO date plus weekday, e.g. ``2026-12-12 (Saturday)``.

    ``datetime.now()`` follows the process time zone, so on Linux a ``TZ``
    environment variable (Docker defaults to UTC) is respected.
    """
    moment = now or datetime.now()
    return f"{moment.date().isoformat()} ({_WEEKDAYS[moment.weekday()]})"
