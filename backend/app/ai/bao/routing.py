"""Deterministic server-side resolution of relative dates and small routing helpers.

Relative dates are fixed once on the server (the model never does date
arithmetic). "Последние 30 дней" includes today and the 29 previous calendar
days, exactly as §7.1 requires.
"""

from __future__ import annotations

import re
from datetime import date, timedelta

from app.ai.bao.schemas import Period

_MONTH_ROOTS: tuple[tuple[str, int], ...] = (
    ("январ", 1),
    ("феврал", 2),
    ("март", 3),
    ("апрел", 4),
    ("ма", 5),
    ("июн", 6),
    ("июл", 7),
    ("август", 8),
    ("сентябр", 9),
    ("октябр", 10),
    ("ноябр", 11),
    ("декабр", 12),
)

_ISO_DATE = re.compile(r"(\d{4}-\d{2}-\d{2})")
_LAST_DAYS = re.compile(r"(?:последни[ех]|за)\s+(\d{1,3})\s*(?:дн|ден)", re.IGNORECASE)
_MONTH_YEAR = re.compile(r"([а-яё]+)\s+(\d{4})", re.IGNORECASE)


def _month_bounds(year: int, month: int) -> Period:
    start = date(year, month, 1)
    end = date(year + (month == 12), (month % 12) + 1, 1) - timedelta(days=1)
    return Period(date_from=start, date_to=end)


def _previous_month(today: date) -> Period:
    year, month = (
        (today.year - 1, 12) if today.month == 1 else (today.year, today.month - 1)
    )
    return _month_bounds(year, month)


def _month_from_text(text: str, today: date) -> Period | None:
    lowered = text.lower()
    match = _MONTH_YEAR.search(lowered)
    explicit_year = int(match.group(2)) if match else None
    for root, month in _MONTH_ROOTS:
        if root == "ма":
            if not re.search(r"\bма[йяею]\b", lowered):
                continue
        elif root not in lowered:
            continue
        year = explicit_year if explicit_year is not None else today.year
        candidate = _month_bounds(year, month)
        if explicit_year is None and candidate.date_from > today:
            candidate = _month_bounds(year - 1, month)
        return candidate
    return None


def resolve_period(text: str | None, *, today: date | None = None) -> Period | None:
    """Fix a relative period from the request text once, on the server."""
    if not text or not text.strip():
        return None
    anchor = today or date.today()
    lowered = text.lower()

    iso = _ISO_DATE.findall(text)
    if len(iso) >= 2:
        try:
            return Period(
                date_from=date.fromisoformat(iso[0]), date_to=date.fromisoformat(iso[1])
            )
        except ValueError:
            return None

    last_days = _LAST_DAYS.search(lowered)
    if last_days:
        count = max(1, min(366, int(last_days.group(1))))
        return Period(date_from=anchor - timedelta(days=count - 1), date_to=anchor)

    if "сегодня" in lowered or "today" in lowered:
        return Period(date_from=anchor, date_to=anchor)
    if "вчера" in lowered or "yesterday" in lowered:
        day = anchor - timedelta(days=1)
        return Period(date_from=day, date_to=day)
    if "прошл" in lowered and ("месяц" in lowered or "month" in lowered):
        return _previous_month(anchor)
    if "позапрошл" in lowered and "месяц" in lowered:
        previous = _previous_month(anchor).date_from
        return _previous_month(previous)
    if (
        "этом месяце" in lowered or "текущ" in lowered and "месяц" in lowered
    ) or "this month" in lowered:
        return Period(date_from=anchor.replace(day=1), date_to=anchor)
    if "недел" in lowered or "week" in lowered:
        return Period(date_from=anchor - timedelta(days=6), date_to=anchor)
    if "этом году" in lowered or "this year" in lowered:
        return Period(date_from=date(anchor.year, 1, 1), date_to=anchor)

    month_period = _month_from_text(text, anchor)
    if month_period is not None:
        return month_period
    return None


def comparison_period(period: Period) -> Period:
    """The comparable previous interval ("за такой же период").

    A full calendar month compares with the previous calendar month; any other
    interval compares with the immediately preceding interval of the same length.
    """
    if is_full_month(period):
        return _previous_month(period.date_from)
    length = period.days
    end = period.date_from - timedelta(days=1)
    return Period(date_from=end - timedelta(days=length - 1), date_to=end)


def is_full_month(period: Period) -> bool:
    return period.date_from.day == 1 and (period.date_to + timedelta(days=1)).day == 1


__all__ = ["comparison_period", "is_full_month", "resolve_period"]
