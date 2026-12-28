"""One closed day, reduced to the facts every rule reads.

A fact a home cannot supply stays None, and rules needing it skip that day.
Facts are built from the recorder's hourly statistics (and five-minute ones for
recent days), plus the integration's saved forecast and answers.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, fields, replace
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Any

from ..backtest import LASTED_ABOVE_FLOOR_PCT, Evening

type Hourly = Mapping[tuple[date, int], float]

MIN_HOURS = 20
# An hour importing less than this counts as off the grid.
OFF_GRID_KWH = 0.02
# When a load switches on, the grid covers the moment the inverter takes to ramp
# the battery up. The learned share is capped so sustained grid use can't pass
# as spikes.
MAX_SPIKE_SHARE = 0.10
PLENTY_ABOVE_FLOOR_PCT = 10.0
CARRYING_ABOVE_FLOOR_PCT = 1.0
MIN_SPIKE_HOURS = 48
SPIKE_QUANTILE = 0.95
# An inverter can't follow the house to the watt, so it draws a steady trickle
# from the grid even with plenty in the battery. Learned from those hours; more
# than 100 W is the house using the grid, not regulation.
TRICKLE_QUANTILE = 0.75
MAX_TRICKLE_KWH = 0.1
# Rounding noise in the hourly statistics.
NOISE_KWH = 0.0001
FULL_WITHIN_PCT = 1.0
GRID_FREE_DAY_MAX_KWH = 0.05
FIVE_MINUTES = timedelta(minutes=5)


@dataclass(frozen=True, slots=True)
class DayFacts:
    day: date
    house_kwh: float
    # Whether every clock hour of the house's use is there; None if built
    # before it was kept. A day missing hours looks thriftier than it was.
    house_complete: bool | None = None
    solar_kwh: float | None = None
    # Stands in for the array's size where it isn't configured.
    solar_best_hour_kwh: float | None = None
    import_kwh: float | None = None
    export_kwh: float | None = None
    offgrid_hours: float | None = None
    # Hours off the grid from midnight, until midnight, and the longest run.
    offgrid_head: float | None = None
    offgrid_tail: float | None = None
    offgrid_run: float | None = None
    # Import excused as the inverter's own: load spikes and its steady trickle,
    # in hours the battery carried the house.
    spike_kwh: float | None = None
    # Before sunrise: the end of the night before, which the night badges
    # judge. The day's own measures start at sunrise.
    dawn_house_kwh: float | None = None
    dawn_own_import_kwh: float | None = None
    # Derived from the days before, so not stored.
    offgrid_stretch: float | None = None
    # What the array would have made under a clear sky; derived from where its
    # planes face, so not stored either.
    clear_kwh: float | None = None
    soc_max: float | None = None
    soc_min: float | None = None
    full_at: datetime | None = None
    # The night that began this evening.
    night_lasted: bool | None = None
    night_spare_kwh: float | None = None
    # Solcast's forecast for the day, as saved that morning.
    forecast_kwh: float | None = None
    peak_kw: float | None = None
    said_full_at: datetime | None = None
    said_full: bool | None = None
    said_outlook: str | None = None

    @property
    def whole_house_kwh(self) -> float | None:
        """The house's use, only if no hour of it is missing: for measures
        where less is better."""
        return None if self.house_complete is False else self.house_kwh

    @property
    def own_import_kwh(self) -> float | None:
        """What came from the grid beyond the moments of load spikes."""
        if self.import_kwh is None:
            return None
        return max(self.import_kwh - (self.spike_kwh or 0.0), 0.0)

    @property
    def day_house_kwh(self) -> float:
        """The house's use from sunrise to midnight."""
        return max(self.house_kwh - (self.dawn_house_kwh or 0.0), 0.0)

    @property
    def day_own_import_kwh(self) -> float | None:
        """What came from the grid from sunrise on, beyond the inverter's own."""
        own = self.own_import_kwh
        if own is None:
            return None
        return max(own - (self.dawn_own_import_kwh or 0.0), 0.0)

    @property
    def self_sufficiency(self) -> float | None:
        """From sunrise: a night that ran the battery down is the night's to
        answer for, and doesn't put the day out of reach before it starts."""
        own, use = self.day_own_import_kwh, self.day_house_kwh
        if own is None or use <= 0:
            return None
        return max(0.0, min(1.0, 1 - own / use))

    @property
    def kept_at_home(self) -> float | None:
        if self.solar_kwh is None or self.export_kwh is None or self.solar_kwh <= 0.1:
            return None
        return max(0.0, min(1.0, 1 - self.export_kwh / self.solar_kwh))

    @property
    def grid_free(self) -> bool | None:
        """No grid from sunrise on, beyond the inverter's own."""
        own = self.day_own_import_kwh
        return None if own is None else own < GRID_FREE_DAY_MAX_KWH

    @property
    def sky_share(self) -> float | None:
        """The share of a clear sky's yield the day made: how well the panels
        did with the sky they had, comparable from December to June."""
        if self.solar_kwh is None or not self.clear_kwh or self.clear_kwh < 0.5:
            return None
        # Not capped: badges rank it against your own days, which a model
        # that is off by a constant factor doesn't change.
        return self.solar_kwh / self.clear_kwh

    @property
    def sun_cover(self) -> float | None:
        """The day's yield against the house's use: how much the sun could
        have covered at most."""
        if self.solar_kwh is None or self.day_house_kwh <= 0:
            return None
        return self.solar_kwh / self.day_house_kwh

    @property
    def sun_used(self) -> float | None:
        """Self-sufficiency against what the day's sun could cover: how much
        of what was possible the house made of it, whatever the season or the
        size of the house."""
        ss, cover = self.self_sufficiency, self.sun_cover
        if ss is None or cover is None or cover <= 0:
            return None
        return ss / min(cover, 1.0)

    @property
    def full(self) -> bool | None:
        return None if self.soc_max is None else self.full_at is not None

    @property
    def beat_forecast(self) -> bool | None:
        if self.solar_kwh is None or not self.forecast_kwh:
            return None
        return self.solar_kwh > self.forecast_kwh

    def full_minutes(self, tz: tzinfo) -> int | None:
        if self.full_at is None:
            return None
        local = self.full_at.astimezone(tz)
        return local.hour * 60 + local.minute

    def as_dict(self) -> dict[str, Any]:
        out = asdict(self)
        # Derived, not stored.
        out.pop("offgrid_stretch")
        out.pop("clear_kwh")
        for key, value in out.items():
            if isinstance(value, (date, datetime)):
                out[key] = value.isoformat()
        return {k: v for k, v in out.items() if v is not None}

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> DayFacts:
        values: dict[str, Any] = {}
        for f in fields(cls):
            if f.name not in data:
                continue
            value = data[f.name]
            if f.name == "day":
                value = date.fromisoformat(value)
            elif f.name in ("full_at", "said_full_at") and value is not None:
                value = datetime.fromisoformat(value)
            values[f.name] = value
        return cls(**values)


@dataclass(frozen=True, slots=True)
class Series:
    """The recorder's hourly statistics, keyed by local date and hour."""

    house: Hourly
    solar: Hourly | None = None
    imported: Hourly | None = None
    exported: Hourly | None = None
    soc_max: Hourly | None = None
    soc_min: Hourly | None = None
    # The highest solar power in each hour, kW.
    solar_peak: Hourly | None = None
    # The highest state of charge per five minutes, where still kept.
    soc_fine: Mapping[datetime, float] | None = None
    # The battery's floor in each hour, where known.
    floor: Hourly | None = None

    def floor_at(self, key: tuple[date, int], default_pct: float) -> float:
        return default_pct if self.floor is None else self.floor.get(key, default_pct)


def _day(
    series: Hourly | None, day: date, min_hours: int = MIN_HOURS
) -> list[float] | None:
    if series is None:
        return None
    values = [series[(day, h)] for h in range(24) if (day, h) in series]
    return values if values and len(values) >= min_hours else None


def build(
    day: date,
    tz: tzinfo,
    s: Series,
    *,
    ceiling_pct: float = 100.0,
    floor_pct: float = 5.0,
    capacity_kwh: float = 10.0,
    evening: Evening | None = None,
    forecast_kwh: float | None = None,
    said: Mapping[str, Any] | None = None,
    min_hours: int = MIN_HOURS,
    spike_share: float = 0.0,
    trickle_kwh: float = 0.0,
    sunrise_hour: int | None = None,
) -> DayFacts | None:
    """The facts of one closed day, or None if the house's use is mostly missing.

    With a lower *min_hours*, the day so far: for today's live score. With
    *sunrise_hour*, the first local hour starting at or after sunrise, what
    came before it is kept apart as the end of the night.
    """
    house = _day(s.house, day, min_hours)
    if house is None:
        return None
    solar = _day(s.solar, day, min_hours)
    imported = _day(s.imported, day, min_hours)
    exported = _day(s.exported, day, min_hours)
    highs, lows = _day(s.soc_max, day, min_hours), _day(s.soc_min, day, min_hours)
    full_pct = ceiling_pct - FULL_WITHIN_PCT
    full_at = None
    if highs is not None:
        fine = sorted(
            (t, v)
            for t, v in (s.soc_fine or {}).items()
            if t.astimezone(tz).date() == day
        )
        # Only a day the five-minute statistics cover from midnight: the oldest
        # one they still keep starts part way through.
        midnight = datetime.combine(day, time(), tz)
        if fine and fine[0][0] < midnight + FIVE_MINUTES:
            full_at = next((t for t, v in fine if v >= full_pct), None)
        else:
            hour = next(
                (
                    h
                    for h in range(24)
                    if s.soc_max and s.soc_max.get((day, h), 0) >= full_pct
                ),
                None,
            )
            if hour is not None:
                full_at = datetime(day.year, day.month, day.day, hour, tzinfo=tz)
    peaks = _day(s.solar_peak, day, min_hours)
    dawn = _dawn(s, day, floor_pct, spike_share, trickle_kwh, sunrise_hour)
    said = said or {}
    said_full_at = said.get("full_at")
    return DayFacts(
        day=day,
        house_kwh=round(sum(house), 3),
        house_complete=len(house) >= _clock_hours(day, tz),
        solar_kwh=None if solar is None else round(sum(solar), 3),
        solar_best_hour_kwh=None if solar is None else round(max(solar), 3),
        import_kwh=None if imported is None else round(sum(imported), 3),
        export_kwh=None if exported is None else round(sum(exported), 3),
        **_offgrid(s, day, floor_pct, spike_share, imported is not None, trickle_kwh),
        **dawn,
        soc_max=None if highs is None else max(highs),
        soc_min=None if lows is None else min(lows),
        full_at=full_at,
        night_lasted=None
        if evening is None
        else evening.lowest_soc > evening.floor(floor_pct) + LASTED_ABOVE_FLOOR_PCT,
        night_spare_kwh=None
        if evening is None
        else round(
            max(evening.lowest_soc - evening.floor(floor_pct), 0) / 100 * capacity_kwh,
            3,
        ),
        forecast_kwh=forecast_kwh,
        peak_kw=None if peaks is None else round(max(peaks), 3),
        said_full_at=datetime.fromisoformat(said_full_at) if said_full_at else None,
        said_full=None if "full_at" not in said else said_full_at is not None,
        said_outlook=said.get("outlook"),
    )


def _clock_hours(day: date, tz: tzinfo) -> int:
    """The day's clock hours: 23 the day the clocks go forward. The repeated
    hour in autumn is one clock hour."""
    start = datetime.combine(day, time(), tz).astimezone(UTC)
    end = datetime.combine(day + timedelta(days=1), time(), tz).astimezone(UTC)
    return min(round((end - start).total_seconds() / 3600), 24)


def _dawn(
    s: Series,
    day: date,
    floor_pct: float,
    share: float,
    trickle: float,
    sunrise_hour: int | None,
) -> dict[str, float | None]:
    """The house's use and its own grid import before sunrise."""
    if sunrise_hour is None or not s.imported:
        return {"dawn_house_kwh": None, "dawn_own_import_kwh": None}
    hours = range(min(max(sunrise_hour, 0), 24))
    house = sum(s.house.get((day, h), 0.0) for h in hours)
    own = sum(
        max(s.imported.get((day, h), 0.0), 0.0)
        for h in hours
        if not _hour_off(s, (day, h), floor_pct, share, trickle)
    )
    return {"dawn_house_kwh": round(house, 3), "dawn_own_import_kwh": round(own, 3)}


def _hour_off(
    s: Series,
    key: tuple[date, int],
    floor_pct: float,
    share: float,
    trickle: float,
) -> bool:
    """Off the grid this hour: next to no import, or, while the battery carried
    the house all hour, no more than the inverter's own: load spikes' share of
    the house's use, or its steady trickle, whichever is more."""
    imp = s.imported.get(key) if s.imported else None
    if imp is None:
        return False
    if imp < OFF_GRID_KWH:
        return True
    low = s.soc_min.get(key) if s.soc_min else None
    use = s.house.get(key)
    allowed = max(share * use, trickle) if use is not None else trickle
    return (
        allowed > 0
        and low is not None
        and low > s.floor_at(key, floor_pct) + CARRYING_ABOVE_FLOOR_PCT
        and imp <= allowed + NOISE_KWH
    )


def _offgrid(
    s: Series,
    day: date,
    floor_pct: float,
    share: float,
    known: bool,
    trickle: float = 0.0,
) -> dict[str, float | None]:
    """Off-grid hours, the hours from and to midnight, the longest run in the
    day, and the import excused in them: every hour off the grid counts as
    taking nothing from it. A missing hour breaks a run."""
    if not known:
        return dict.fromkeys(
            (
                "offgrid_hours",
                "offgrid_head",
                "offgrid_tail",
                "offgrid_run",
                "spike_kwh",
            )
        )
    off = [_hour_off(s, (day, h), floor_pct, share, trickle) for h in range(24)]
    head = next((h for h, o in enumerate(off) if not o), 24)
    tail = next((h for h, o in enumerate(reversed(off)) if not o), 24)
    run = best = 0
    for o in off:
        run = run + 1 if o else 0
        best = max(best, run)
    imported = s.imported or {}
    spikes = sum(max(imported.get((day, h), 0.0), 0.0) for h in range(24) if off[h])
    return {
        "offgrid_hours": float(sum(off)),
        "offgrid_head": float(head),
        "offgrid_tail": float(tail),
        "offgrid_run": float(best),
        "spike_kwh": round(spikes, 3),
    }


def spike_share(
    imported: Hourly | None,
    house: Hourly | None,
    soc_min: Hourly | None,
    floor_pct: float,
    floors: Hourly | None = None,
) -> tuple[float, int]:
    """The grid's share of the house's use that load spikes cause, learned from
    hours the battery had plenty and could cover the house: their high end
    (95th percentile), rounded up, at most MAX_SPIKE_SHARE; and how many such
    hours there were. None (0) until there are enough."""
    if not imported or not house or not soc_min:
        return 0.0, 0
    shares = sorted(
        max(imp, 0.0) / house[key]
        for key, imp in imported.items()
        if soc_min.get(key, 0.0)
        >= (floors or {}).get(key, floor_pct) + PLENTY_ABOVE_FLOOR_PCT
        and house.get(key, 0.0) >= 0.05
    )
    if len(shares) < MIN_SPIKE_HOURS:
        return 0.0, len(shares)
    high = shares[min(int(SPIKE_QUANTILE * len(shares)), len(shares) - 1)]
    return round(min(math.ceil(high * 1000) / 1000 + 0.001, MAX_SPIKE_SHARE), 3), len(
        shares
    )


def trickle(
    imported: Hourly | None,
    soc_min: Hourly | None,
    floor_pct: float,
    floors: Hourly | None = None,
) -> tuple[float, int]:
    """The inverter's steady trickle from the grid, kWh an hour: learned from
    hours the battery had plenty (the upper quartile of their import, so load
    spikes don't count), at most MAX_TRICKLE_KWH; and how many such hours there
    were. None (0) until there are enough."""
    if not imported or not soc_min:
        return 0.0, 0
    values = sorted(
        max(imp, 0.0)
        for key, imp in imported.items()
        if soc_min.get(key, 0.0)
        >= (floors or {}).get(key, floor_pct) + PLENTY_ABOVE_FLOOR_PCT
    )
    if len(values) < MIN_SPIKE_HOURS:
        return 0.0, len(values)
    high = values[min(int(TRICKLE_QUANTILE * len(values)), len(values) - 1)]
    return round(min(high, MAX_TRICKLE_KWH), 3), len(values)


def with_stretches(days: list[DayFacts]) -> list[DayFacts]:
    """Each day with the longest stretch off the grid ending in it, carried
    across midnight and across days. A missing day breaks a stretch."""
    out, carry, before = [], 0.0, None
    for f in days:
        if before is not None and (f.day - before).days != 1:
            carry = 0.0
        if f.offgrid_head is None or f.offgrid_tail is None or f.offgrid_run is None:
            out.append(replace(f, offgrid_stretch=None))
            carry = 0.0
        elif f.offgrid_run >= 24:
            carry += 24
            out.append(replace(f, offgrid_stretch=carry))
        else:
            out.append(
                replace(f, offgrid_stretch=max(carry + f.offgrid_head, f.offgrid_run))
            )
            carry = f.offgrid_tail
        before = f.day
    return out


def with_potential(
    days: list[DayFacts], clear_kwh: Callable[[date], float | None]
) -> list[DayFacts]:
    """Each day with the array's clear-sky yield for its date."""
    return [replace(f, clear_kwh=clear_kwh(f.day)) for f in days]
