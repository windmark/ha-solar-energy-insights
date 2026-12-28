"""The rest of today, from what the panels made in the last hour.

Fog that holds is the classic miss, and no forecast knows when it lifts. When
the last hour made under 70 % of its forecast, the rest of today is lowered by
that share, easing back to the forecast over six hours. On this roof's November
and December (each morning's hourly forecast against the hourly yield) that cut
the error on the rest of the day by about 40 %, judged on the hours from 09:00 to
14:00. It only ever lowers: raising the forecast after a bright hour did worse.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta, tzinfo
from typing import TYPE_CHECKING

from ..forecast import SLOT

if TYPE_CHECKING:
    from ..forecast import PvForecast

# The hour read, and the least of it that must be seen.
WINDOW = timedelta(hours=1)
MIN_SPAN = timedelta(minutes=45)
# The latest reading must be this recent.
FRESH = timedelta(minutes=10)
# The estimate also reads this long back.
LONGER = timedelta(hours=3)
# Readings older than this are dropped.
KEEP = LONGER + timedelta(minutes=20)
# Below this forecast for the hour read, there is too little light to judge.
MIN_EXPECTED_KWH = 0.2
# The hour must make less than this share of its forecast.
BELOW = 0.7
# The rest of the day is never lowered below this share.
FLOOR = 0.1
# How long the lowering takes to ease back to the forecast.
FADE = timedelta(hours=6)

# The solar counter's readings, (when, kWh), oldest first.
type Seen = tuple[tuple[datetime, float], ...]


@dataclass(frozen=True, slots=True)
class Nowcast:
    """The share of its forecast the last hour made, as of *at*."""

    at: datetime | None
    ratio: float | None

    @classmethod
    def none(cls) -> Nowcast:
        return cls(None, None)

    @property
    def active(self) -> bool:
        return self.at is not None and self.ratio is not None and self.ratio < BELOW

    def factor(self, t: datetime) -> float:
        """How much the forecast at *t* is lowered: fully at first, easing back."""
        if not self.active or self.at is None or self.ratio is None or t < self.at:
            return 1.0
        share = 1 - (t - self.at) / FADE
        return 1 + (self.ratio - 1) * share if share > 0 else 1.0

    def apply(self, forecast: PvForecast) -> PvForecast:
        if not self.active:
            return forecast
        return forecast.scaled(self.factor)


def remember(seen: Seen, now: datetime, counter_kwh: float | None) -> Seen:
    """Add a reading of the solar counter and drop the old ones. A counter that
    went back (reset at midnight, or replaced) starts again."""
    if counter_kwh is None:
        return seen
    if seen and counter_kwh < seen[-1][1]:
        seen = ()
    kept = tuple((t, kwh) for t, kwh in seen if now - t <= KEEP)
    return (*kept, (now, counter_kwh))


def made_over(
    seen: Seen, forecast: PvForecast, window: timedelta
) -> tuple[float, float] | None:
    """What was made up to the latest reading and what was forecast for it, kWh:
    over *window*, or as far back as the readings go."""
    if len(seen) < 2:
        return None
    end, last = seen[-1]
    begin, first = next((t, kwh) for t, kwh in seen if end - t <= window + FRESH)
    return (last - first, forecast.energy(begin, end)) if begin < end else None


def judged_from(forecast: PvForecast, day: date, tz: tzinfo) -> datetime | None:
    """When on *day* an hour first has enough forecast behind it to be judged."""
    for slot in forecast.slots:
        end = slot.start + SLOT
        if (
            slot.start.astimezone(tz).date() == day
            and forecast.energy(end - WINDOW, end) >= MIN_EXPECTED_KWH
        ):
            return end
    return None


def nowcast(seen: Seen, forecast: PvForecast, now: datetime) -> Nowcast:
    """What the last hour made against its forecast, if it can be told."""
    if not seen or now - seen[-1][0] > FRESH:
        return Nowcast.none()
    end, last = seen[-1]
    start = [(t, kwh) for t, kwh in seen if MIN_SPAN <= end - t <= WINDOW + FRESH]
    if not start:
        return Nowcast.none()
    begin, first = start[0]
    expected = forecast.energy(begin, end)
    if expected < MIN_EXPECTED_KWH * ((end - begin) / WINDOW):
        return Nowcast.none()
    return Nowcast(end, max((last - first) / expected, FLOOR))
