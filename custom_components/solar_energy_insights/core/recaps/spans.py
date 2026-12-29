"""Calendar weeks, months and years, by key."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from enum import StrEnum
from typing import Any

from ..achievements.facts import DayFacts

# A month or year needs this much of it known to be worth telling.
MIN_WEEK_DAYS = 4
MIN_MONTH_DAYS = 10
MIN_YEAR_DAYS = 60
WEEKS_KEPT = 12


class Period(StrEnum):
    WEEK = "week"
    MONTH = "month"
    YEAR = "year"


@dataclass(frozen=True, slots=True)
class Span:
    """A calendar week, month or year, by its key: 2026-W52, 2026-12, 2026."""

    period: Period
    key: str
    first: date
    last: date

    @property
    def name(self) -> str:
        if self.period is Period.WEEK:
            # By its dates: few people know weeks by number.
            if self.first.month == self.last.month:
                return f"{self.first.day}–{self.last.day} {self.last:%b}"
            return f"{self.first.day} {self.first:%b} – {self.last.day} {self.last:%b}"
        if self.period is Period.MONTH:
            return f"{self.first:%B %Y}"
        return str(self.first.year)

    @property
    def short(self) -> str:
        """Without the year, for a recap that just got ready."""
        return f"{self.first:%B}" if self.period is Period.MONTH else self.name

    def holds(self, day: date) -> bool:
        return self.first <= day <= self.last


def week_of(day: date) -> Span:
    monday = day - timedelta(days=day.weekday())
    year, week, _ = day.isocalendar()
    return Span(Period.WEEK, f"{year}-W{week:02d}", monday, monday + timedelta(days=6))


def month_of(day: date) -> Span:
    first = day.replace(day=1)
    after = (first + timedelta(days=32)).replace(day=1)
    return Span(Period.MONTH, f"{day:%Y-%m}", first, after - timedelta(days=1))


def year_of(day: date) -> Span:
    return Span(
        Period.YEAR, str(day.year), date(day.year, 1, 1), date(day.year, 12, 31)
    )


SPANS: tuple[tuple[Callable[[date], Span], int], ...] = (
    (year_of, MIN_YEAR_DAYS),
    (month_of, MIN_MONTH_DAYS),
    (week_of, MIN_WEEK_DAYS),
)


def spans(days: Sequence[DayFacts], today: date) -> list[Span]:
    """Every closed period with enough days to tell, the newest first; on the
    same day the longer one first. Weeks only from the last few months."""
    out: list[Span] = []
    for of, least in SPANS:
        count: dict[Span, int] = {}
        for f in days:
            if f.solar_kwh is not None:
                span = of(f.day)
                count[span] = count.get(span, 0) + 1
        out += [s for s, n in count.items() if n >= least and s.last < today]
    oldest_week = today - timedelta(weeks=WEEKS_KEPT, days=today.weekday())
    rank = {Period.WEEK: 0, Period.MONTH: 1, Period.YEAR: 2}
    return sorted(
        (s for s in out if s.period is not Period.WEEK or s.first >= oldest_week),
        key=lambda s: (s.last, rank[s.period]),
        reverse=True,
    )


def span_from(key: str) -> Span | None:
    """The period a key names, whether or not it has closed."""
    try:
        if "-W" in key:
            year, week = key.split("-W")
            return week_of(date.fromisocalendar(int(year), int(week), 1))
        if "-" in key:
            year, month = key.split("-")
            return month_of(date(int(year), int(month), 1))
        return year_of(date(int(key), 1, 1))
    except ValueError:
        return None


def span_dict(span: Span) -> dict[str, Any]:
    return {
        "key": span.key,
        "period": str(span.period),
        "name": span.name,
        "from": span.first.isoformat(),
        "until": span.last.isoformat(),
    }
