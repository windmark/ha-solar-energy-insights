"""The house's recent nights, replayed against the battery as it is now.

Instead of modelling the house, the plan asks what would happen if tonight used
power the way each of the last nights actually did. Cooking, the dishwasher and a
cold night's heat pump are all already in those nights, metered or not.
"""

from __future__ import annotations

import statistics
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, tzinfo
from functools import cache

from .battery import Rate

# The most a house plausibly uses in one hour; more is a counter glitch.
MAX_HOURLY_KWH = 15.0

# kWh per local clock hour, keyed by (local date, hour).
type HourlyUse = Mapping[tuple[date, int], float]


# Typically a counter that first reported 0 and then its lifetime total.
JUMP_FLOOR_KWH = 25.0
JUMP_FACTOR = 10.0


def plausible(rows: Mapping[datetime, float]) -> dict[datetime, float]:
    """The counter's hourly changes without impossible ones.

    A counter that comes back after reporting 0 (or appears for the first time)
    makes the recorder count its whole total as one hour. Hours above both 25
    kWh and ten times the counter's typical hour are dropped; a big array's
    real best hours are kept.
    """
    positive = sorted(v for v in rows.values() if v > 0)
    typical_hour = positive[len(positive) // 2] if positive else 0.0
    limit = max(JUMP_FLOOR_KWH, JUMP_FACTOR * typical_hour)
    return {t: v for t, v in rows.items() if 0 <= v <= limit}


def hourly_use(
    rows: Mapping[datetime, float],
    tz: tzinfo,
    max_kwh: float | None = MAX_HOURLY_KWH,
) -> dict[tuple[date, int], float]:
    """Key the recorder's hourly kWh by local date and clock hour.

    An hour seen twice (the autumn clock change) holds both; implausible values
    are left out rather than learned. *max_kwh* None keeps any positive hour, as
    for a large solar array.
    """
    use: dict[tuple[date, int], float] = {}
    for start, kwh in rows.items():
        if kwh < 0 or (max_kwh is not None and kwh > max_kwh):
            continue
        local = start.astimezone(tz)
        key = (local.date(), local.hour)
        use[key] = use.get(key, 0.0) + kwh
    return use


def without(use: HourlyUse, *others: HourlyUse) -> dict[tuple[date, int], float]:
    """The house's use less what these appliances used, hour by hour, never
    below nothing: the nights as they would have been without their runs."""
    out = dict(use)
    for other in others:
        for key, kwh in other.items():
            if key in out:
                out[key] = max(out[key] - max(kwh, 0.0), 0.0)
    return out


# Use below this share of a run is a blip (a rinse, standby), not a run.
RUN_SHARE = 0.5


@dataclass(frozen=True, slots=True)
class Appliance:
    """An appliance's hourly use from its own counter, and what one run takes."""

    use: HourlyUse
    run_kwh: float


def _by_day(use: HourlyUse) -> dict[date, dict[int, float]]:
    days: dict[date, dict[int, float]] = {}
    for (day, hour), kwh in use.items():
        days.setdefault(day, {})[hour] = kwh
    return days


def _ran(hours: Mapping[int, float], before_hour: int, run_kwh: float) -> bool:
    used = sum(kwh for hour, kwh in hours.items() if hour < before_hour)
    return used >= RUN_SHARE * run_kwh


def after_runs_today(
    use: HourlyUse,
    appliances: Sequence[Appliance],
    today: date,
    hour: int,
    sunrise_hour: int,
) -> dict[tuple[date, int], float]:
    """The house's use as it would go on, given the runs today already had.

    An appliance that has run today mostly doesn't run again tonight, but some
    days it does: a second dishwasher in the evening, a second wash. So each
    past day is asked the same question. A day that had also run it by this
    hour keeps its later runs, as the second runs they were; a day that hadn't
    loses them from this hour to the next sunrise, as today's run already took
    their place. How often a second run comes is then as often as it came.
    """
    out = dict(use)
    for appliance in appliances:
        days = _by_day(appliance.use)
        taken: set[tuple[date, int]] = set()
        if not _ran(days.get(today, {}), hour, appliance.run_kwh):
            continue
        for day, hours in days.items():
            if day >= today or _ran(hours, hour, appliance.run_kwh):
                continue
            after = day + timedelta(days=1)
            later = [((day, h), kwh) for h, kwh in hours.items() if h >= hour]
            later += [
                ((after, h), kwh)
                for h, kwh in days.get(after, {}).items()
                if h <= sunrise_hour
            ]
            for key, kwh in later:
                if key in out and key not in taken:
                    taken.add(key)
                    out[key] = max(out[key] - max(kwh, 0.0), 0.0)
    return out


@dataclass(frozen=True, slots=True)
class PastDay:
    """One past day's use, laid over the hours ahead."""

    days_ago: int
    use: HourlyUse
    tz: tzinfo
    fallback: Mapping[int, float]

    def rate(self, t: datetime) -> float:
        """kW at *t*, as the house used power that many days earlier."""
        local = t.astimezone(self.tz)
        key = (local.date() - timedelta(days=self.days_ago), local.hour)
        value = self.use.get(key)
        if value is None:
            return self.fallback.get(local.hour, 0.0)
        return value / _real_hours(*key, self.tz)


@cache
def _real_hours(day: date, hour: int, tz: tzinfo) -> int:
    """2 for the clock hour the autumn change repeats (it holds both), else 1."""
    t = datetime.combine(day, time(hour), tz)
    return 2 if t.utcoffset() != t.replace(fold=1).utcoffset() else 1


def hourly_means(
    rows: Mapping[datetime, float], tz: tzinfo
) -> dict[tuple[date, int], float]:
    """Key the recorder's hourly means by local date and hour.

    An hour seen twice (the autumn clock change) holds their average.
    """
    sums: dict[tuple[date, int], list[float]] = {}
    for start, value in rows.items():
        local = start.astimezone(tz)
        sums.setdefault((local.date(), local.hour), []).append(value)
    return {key: sum(v) / len(v) for key, v in sums.items()}


def typical_by_hour(use: HourlyUse) -> dict[int, float]:
    """The median kWh of each clock hour over all days given."""
    by_hour: dict[int, list[float]] = {}
    for (_, hour), kwh in use.items():
        by_hour.setdefault(hour, []).append(kwh)
    return {hour: statistics.median(values) for hour, values in by_hour.items()}


MIN_DAY_HOURS = 12
LOOK_BACK_MULTIPLE = 3


def _today(use: HourlyUse) -> date | None:
    """The day the history runs up to: the last day if it is still partial,
    else the day after it."""
    if not use:
        return None
    last = max(day for day, _ in use)
    hours = sum(1 for day, _ in use if day == last)
    return last if hours < 24 else last + timedelta(days=1)


def past_days(
    use: HourlyUse, tz: tzinfo, count: int, today: date | None = None
) -> list[PastDay]:
    """The last *count* days with data, each standing in for the hours ahead.

    A mostly missed day is skipped (an outage isn't a night), and a missed hour
    takes that hour's median, so a gap doesn't read as no load.
    """
    today = today or _today(use)
    if today is None or count <= 0:
        return []
    hours_per_day: dict[date, int] = {}
    for day, _ in use:
        hours_per_day[day] = hours_per_day.get(day, 0) + 1
    chosen = [
        n
        for n in range(1, count * LOOK_BACK_MULTIPLE + 1)
        if hours_per_day.get(today - timedelta(days=n), 0) >= MIN_DAY_HOURS
    ][:count]
    window = recent_use(use, today, range(1, count * LOOK_BACK_MULTIPLE + 1))
    fallback = typical_by_hour(window) | typical_by_hour(recent_use(use, today, chosen))
    return [PastDay(n, use, tz, fallback) for n in chosen]


def recent_use(
    use: HourlyUse, today: date, days_ago: Sequence[int]
) -> dict[tuple[date, int], float]:
    """Only the hours of the days replayed, and the small hours after each."""
    dates = {today - timedelta(days=n) for n in days_ago}
    dates |= {d + timedelta(days=1) for d in dates}
    return {key: kwh for key, kwh in use.items() if key[0] in dates and key[0] < today}


def typical(use: HourlyUse, tz: tzinfo) -> Rate:
    """The median load at each clock hour, for questions about the day ahead.

    An hour never seen (a new install knows only today's hours so far) takes the
    median of all hours: a house doesn't stop using power then.
    """
    by_hour = typical_by_hour(use)
    unseen = statistics.median(use.values()) if use else 0.0

    def rate(t: datetime) -> float:
        return by_hour.get(t.astimezone(tz).hour, unseen)

    return rate


def days_covered(use: HourlyUse) -> int:
    """How many distinct days have any recorded use."""
    return len({day for day, _ in use})


# Any hourly series keyed by (local date, clock hour).
type HourlySeries = Mapping[tuple[date, int], float]
