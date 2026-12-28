"""What a recap is told from: the period's days, and what else is known."""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from ..achievements.facts import DayFacts
from ..achievements.totals import Totals, totals
from ..roof import Hours, StringInfo
from .spans import Period, Span

# As the streak of the same name.
SELF_SUFFICIENT = 0.95
# A few days apart from the rest, such as from trying the counter out, are not
# where the story begins.
STRAY_DAYS = 7


@dataclass(frozen=True, slots=True)
class Earned:
    """A badge tier: 0 bronze, 1 silver, 2 gold."""

    name: str
    tier: int
    on: date


@dataclass(frozen=True, slots=True)
class Readings:
    """Hourly readings, by the local hour they start: all that is on record."""

    strings: tuple[StringInfo, ...] = ()
    hours: Hours = field(default_factory=dict)
    house_kwh: Mapping[datetime, float] = field(default_factory=dict)
    charged_kwh: Mapping[datetime, float] = field(default_factory=dict)
    discharged_kwh: Mapping[datetime, float] = field(default_factory=dict)
    # The hour's highest.
    inverter_c: Mapping[datetime, float] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Extras:
    """What the day facts don't hold."""

    price: float | None = None
    feed_in: float | None = None
    currency: str = ""
    level: str | None = None
    earned: tuple[Earned, ...] = ()
    readings: Readings = field(default_factory=Readings)


@dataclass(frozen=True, slots=True)
class Story:
    span: Span
    today: date
    # The period's days, oldest first; at least one has its solar known.
    days: Sequence[DayFacts]
    # Every day before the period.
    earlier: Sequence[DayFacts]
    totals: Totals
    x: Extras

    @property
    def closed(self) -> bool:
        return self.span.last < self.today

    @property
    def yearly(self) -> bool:
        return self.span.period is Period.YEAR

    @property
    def sunny(self) -> list[DayFacts]:
        """The days whose solar is known. A day without it still counts for
        what the house and the battery did."""
        return [f for f in self.days if f.solar_kwh is not None]

    @property
    def whole(self) -> list[DayFacts]:
        """The sunny days the recorder didn't miss a part of."""
        return [f for f in self.sunny if f.house_complete is not False]

    @property
    def missing(self) -> int:
        """Days without records between the first and the last."""
        return (self.days[-1].day - self.days[0].day).days + 1 - len(self.days)

    @property
    def hours(self) -> Hours:
        """The strings' readings in the period."""
        return {
            t: v for t, v in self.x.readings.hours.items() if self.span.holds(t.date())
        }

    def money(self, t: Totals) -> tuple[float, float] | None:
        """What wasn't bought, and what was sold."""
        if self.x.price is None or self.x.feed_in is None:
            return None
        return t.own_use * self.x.price, t.sold * self.x.feed_in

    def by_month(
        self, of: Callable[[Sequence[DayFacts]], float | None]
    ) -> tuple[list[date], tuple[str, ...], tuple[float | None, ...]]:
        """The first of each month, its short name, and what *of* says of it."""
        months = sorted({f.day.replace(day=1) for f in self.days})
        return (
            months,
            tuple(f"{m:%b}" for m in months),
            tuple(
                of([f for f in self.days if f.day.replace(day=1) == m]) for m in months
            ),
        )


def story(
    span: Span, history: Sequence[DayFacts], today: date, x: Extras
) -> Story | None:
    """The period's story, or None with nothing to tell. *history* is every day
    known, oldest first."""
    days = [f for f in history if span.holds(f.day)]
    for k in range(1, min(STRAY_DAYS, len(days))):
        if days[k].day - days[k - 1].day > timedelta(days=STRAY_DAYS):
            days = days[k:]
            break
    t = totals(days)
    if t is None or t.solar <= 0:
        return None
    return Story(span, today, days, [f for f in history if f.day < span.first], t, x)


def on_its_own(f: DayFacts) -> bool:
    return (s := f.self_sufficiency) is not None and s >= SELF_SUFFICIENT


def longest(
    days: Sequence[DayFacts], holds: Callable[[DayFacts], bool]
) -> tuple[date, date] | None:
    """The longest run of days in a row for which *holds* is true."""
    best: tuple[date, date] | None = None
    start: date | None = None
    before: date | None = None
    for f in days:
        if not holds(f):
            start = None
            continue
        if start is None or before is None or f.day - before != timedelta(days=1):
            start = f.day
        before = f.day
        if best is None or f.day - start > best[1] - best[0]:
            best = (start, f.day)
    return best
