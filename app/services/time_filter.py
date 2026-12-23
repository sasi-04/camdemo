from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

TimeRangeValue = Literal["1h", "24h", "7d", "30d", "90d", "all"]

_RANGE_DELTAS: dict[str, timedelta] = {
    "1h": timedelta(hours=1),
    "24h": timedelta(hours=24),
    "7d": timedelta(days=7),
    "30d": timedelta(days=30),
    "90d": timedelta(days=90),
}


def resolve_time_range(
    time_range: Optional[str],
    *,
    now: Optional[datetime] = None,
) -> Optional[datetime]:
    """
    Convert a standard time_range token into a UTC cutoff datetime.
    Returns None for 'all' or unset values (no time restriction).
    """
    if not time_range:
        return None
    token = time_range.strip().lower()
    if token == "all":
        return None
    delta = _RANGE_DELTAS.get(token)
    if delta is None:
        return None
    reference = now if now is not None else datetime.now(timezone.utc)
    if reference.tzinfo is None:
        reference = reference.replace(tzinfo=timezone.utc)
    else:
        reference = reference.astimezone(timezone.utc)
    return reference - delta


def parse_iso_utc(value: Optional[str]) -> Optional[datetime]:
    """Safely parse an ISO-8601 timestamp string into a timezone-aware UTC datetime."""
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)
