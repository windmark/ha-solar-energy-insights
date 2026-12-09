"""Grey spells: the forecast scaled by how the last days came out.

What Solcast misses in winter, low stratus above all, lasts for days: the
weather under an inversion barely changes until a front clears it. So the last
days' miss is the best simple guess at the next one. How far to follow it is
learned for each lead time, today's forecast and tomorrow's, with every day
judged only on what was known before it. A lead time is used only where that
beats the forecast as it is.

The days are judged on the forecast saved each morning. Tomorrow's forecast is
made a day earlier than that, so its lead is learned from the same mornings,
read one day further back.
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
# How much of the recent miss is taken over.
WEIGHTS = (0.0, 0.25, 0.5, 0.75, 1.0)
# The factor stays within these bounds.
LIMITS = (0.3, 1.3)
# Days judged at a lead time before it may be used.
MIN_DAYS = 14
# It must cut the error on those days by this share to be used.
MIN_GAIN = 0.10
# Lead times, in days: today's forecast, and tomorrow's.
LEADS = 2

type Daily = Mapping[date, float]


@dataclass(frozen=True, slots=True)
class Lead:
    """How much of the recent miss is taken over at one lead time, the factor
    that gives now, and how it scored on past days."""

    weight: float
    factor: float
    days: int
    raw_error_kwh: float | None
    corrected_error_kwh: float | None

    @property
    def active(self) -> bool:
        return (
            self.weight > 0
            and self.raw_error_kwh is not None
            and self.corrected_error_kwh is not None
            and self.corrected_error_kwh < self.raw_error_kwh * (1 - MIN_GAIN)
        )

    @property
    def improvement_pct(self) -> float | None:
        if not self.raw_error_kwh or self.corrected_error_kwh is None:
            return None
        return (1 - self.corrected_error_kwh / self.raw_error_kwh) * 100


def _unused(days: int = 0) -> Lead:
    return Lead(0.0, 1.0, days, None, None)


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

    def factor(self, day: date) -> float:
        """The factor for *day*: 1 where no lead time has earned its place."""
        if self.today is None:
            return 1.0
        ahead = (day - self.today).days
        if not 0 <= ahead < len(self.leads):
            return 1.0
        lead = self.leads[ahead]
        return lead.factor if lead.active else 1.0

    def apply(self, forecast: PvForecast, tz: tzinfo) -> PvForecast:
        if not self.active:
            return forecast

        def factor(start: datetime) -> float:
            return self.factor(start.astimezone(tz).date())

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


def _factor(weight: float, recent: float) -> float:
    low, high = LIMITS
    return min(max(1 + weight * (recent - 1), low), high)


def _left_out(
    table: Mapping[float, list[float]], totals: Mapping[float, float], k: int
) -> float:
    """Day *k*'s error with the weight that did best on the other days."""
    best = min(WEIGHTS, key=lambda weight: totals[weight] - table[weight][k])
    return table[best][k]


def _lead(forecast: Daily, actual: Daily, ahead: int, today: date) -> Lead:
    """Learn and judge one lead time: each day's forecast was made *ahead*
    days before it, when only the days before that were known."""
    judged = []
    for day in sorted(set(forecast) & set(actual)):
        if day >= today:
            continue
        recent = ratio(forecast, actual, day - timedelta(days=ahead))
        if recent is not None:
            judged.append((forecast[day], actual[day], recent))
    if len(judged) < MIN_DAYS:
        return _unused(len(judged))

    def errors(weight: float) -> list[float]:
        return [abs(f * _factor(weight, r) - a) for f, a, r in judged]

    table = {weight: errors(weight) for weight in WEIGHTS}
    totals = {weight: sum(e) for weight, e in table.items()}
    held_out = [_left_out(table, totals, k) for k in range(len(judged))]
    weight = min(WEIGHTS, key=totals.__getitem__)
    recent = ratio(forecast, actual, today)
    return Lead(
        weight=weight,
        factor=_factor(weight, recent) if recent is not None else 1.0,
        days=len(judged),
        raw_error_kwh=totals[0.0] / len(judged),
        corrected_error_kwh=sum(held_out) / len(held_out),
    )


def learn(forecast: Daily, actual: Daily, today: date) -> RecentWeather:
    """Learn from past days' forecast and what was made, each in kWh, and make
    the factors for *today* and the days after it."""
    return RecentWeather(
        today=today,
        ratio=ratio(forecast, actual, today),
        leads=tuple(_lead(forecast, actual, ahead, today) for ahead in range(LEADS)),
    )
