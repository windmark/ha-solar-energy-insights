"""Grey spells: the forecast lowered by how the last days came out.

What Solcast misses in winter, low stratus above all, lasts for days: the
weather under an inversion barely changes until a front clears it. So the last
days' miss is the best simple guess at the next one. It only ever lowers: after
days that made more than forecast, raising the next one did worse.

There is nothing to tune, only whether to use it, for each lead time: today's
forecast and tomorrow's. Every past day is judged on what was known before it,
and a lead time is used while that beats Solcast as it is.

The days are judged on the forecast saved each morning. Tomorrow's forecast is
made a day earlier than that, so its lead is judged on the same mornings, read
one day further back.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta, tzinfo
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..forecast import PvForecast

# The days whose miss is read, the most recent first.
SPAN_DAYS = 2
# They must lie within this many days before the day they are read for.
WITHIN_DAYS = 4
# Pulls the recent ratio towards 1, in kWh of agreement.
PRIOR_KWH = 2.0
# The factor stays within these bounds: it never raises the forecast.
LIMITS = (0.3, 1.0)
# Days judged at a lead time before it may be used.
MIN_DAYS = 14
# Lead times, in days: today's forecast, and tomorrow's.
LEADS = 2

type Daily = Mapping[date, float]


@dataclass(frozen=True, slots=True)
class Lead:
    """The factor at one lead time, and how it scored on past days."""

    factor: float
    days: int
    raw_error_kwh: float | None
    corrected_error_kwh: float | None

    @property
    def active(self) -> bool:
        return (
            self.raw_error_kwh is not None
            and self.corrected_error_kwh is not None
            and self.corrected_error_kwh < self.raw_error_kwh
        )

    @property
    def improvement_pct(self) -> float | None:
        if not self.raw_error_kwh or self.corrected_error_kwh is None:
            return None
        return (1 - self.corrected_error_kwh / self.raw_error_kwh) * 100


def _unused(days: int = 0) -> Lead:
    return Lead(1.0, days, None, None)


@dataclass(frozen=True, slots=True)
class RecentWeather:
    """Factors for today and the days after it, from the last days' miss."""

    # The day the factors were made for; None before anything is learned.
    today: date | None
    # What the last days made against their forecast; None without them.
    ratio: float | None
    leads: tuple[Lead, ...]

    @classmethod
    def none(cls) -> RecentWeather:
        return cls(None, None, tuple(_unused() for _ in range(LEADS)))

    @property
    def active(self) -> bool:
        return any(lead.active for lead in self.leads)

    @property
    def grey(self) -> float:
        """What the last days made against their forecast, within the bounds."""
        return 1.0 if self.ratio is None else _factor(self.ratio)

    def factor(self, day: date) -> float:
        """The factor for *day*: 1 where no lead time has earned its place."""
        if self.today is None:
            return 1.0
        ahead = (day - self.today).days
        if not 0 <= ahead < len(self.leads):
            return 1.0
        lead = self.leads[ahead]
        return lead.factor if lead.active else 1.0

    def apply(
        self, forecast: PvForecast, tz: tzinfo, until: datetime | None = None
    ) -> PvForecast:
        """Lower the forecast, on *until*'s day only up to that moment."""
        if not self.active:
            return forecast

        def factor(start: datetime) -> float:
            day = start.astimezone(tz).date()
            if (
                until is not None
                and start >= until
                and day == until.astimezone(tz).date()
            ):
                return 1.0
            return self.factor(day)

        return forecast.scaled(factor)


def ratio(forecast: Daily, actual: Daily, before: date) -> float | None:
    """What the last days before *before* made, against their forecast."""
    days = [
        day
        for day in sorted(set(forecast) & set(actual), reverse=True)
        if day < before and (before - day).days <= WITHIN_DAYS
    ][:SPAN_DAYS]
    if len(days) < SPAN_DAYS:
        return None
    made = sum(actual[day] for day in days)
    expected = sum(forecast[day] for day in days)
    return (made + PRIOR_KWH) / (expected + PRIOR_KWH)


def _factor(recent: float) -> float:
    low, high = LIMITS
    return min(max(recent, low), high)


def grey_share(forecast: Daily, actual: Daily, before: date) -> float:
    """That ratio within its bounds; 1 where it isn't known."""
    recent = ratio(forecast, actual, before)
    return 1.0 if recent is None else _factor(recent)


def _lead(forecast: Daily, actual: Daily, ahead: int, today: date) -> Lead:
    """Judge one lead time: each day's forecast was made *ahead* days before
    it, when only the days before that were known."""
    judged = []
    for day in sorted(set(forecast) & set(actual)):
        if day >= today:
            continue
        recent = ratio(forecast, actual, day - timedelta(days=ahead))
        if recent is not None:
            judged.append((forecast[day], actual[day], recent))
    if len(judged) < MIN_DAYS:
        return _unused(len(judged))

    recent = ratio(forecast, actual, today)
    return Lead(
        factor=_factor(recent) if recent is not None else 1.0,
        days=len(judged),
        raw_error_kwh=sum(abs(f - a) for f, a, _ in judged) / len(judged),
        corrected_error_kwh=sum(abs(f * _factor(r) - a) for f, a, r in judged)
        / len(judged),
    )


def learn(forecast: Daily, actual: Daily, today: date) -> RecentWeather:
    """Learn from past days' forecast and what was made, each in kWh, and make
    the factors for *today* and the days after it."""
    return RecentWeather(
        today=today,
        ratio=ratio(forecast, actual, today),
        leads=tuple(_lead(forecast, actual, ahead, today) for ahead in range(LEADS)),
    )
