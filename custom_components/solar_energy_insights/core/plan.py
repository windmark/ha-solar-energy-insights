"""Plan the battery until the next sunrise.

Facts only: the wording lives in summary.py.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from enum import StrEnum

import numpy as np

from . import batch
from .batch import Floats, Slices
from .battery import Battery, Rate, Simulation, simulate
from .estimate import Expected
from .forecast import PvForecast, Quantile
from .nights import HourlyUse, PastDay, past_days, recent_use, typical

FREE_POWER_FULL_WITHIN_PCT = 3.0
FREE_POWER_MIN_EXPORT_KW = 1.5
WINDOW_MIN_SPARE_KW = 1.0
# Where the typical and the heavy night sit among the replayed nights; the
# heavy share is calibrated on real nights (backtest.py).
TYPICAL_SHARE = 0.5
HEAVY_SHARE = 0.8
HALF_HOUR = timedelta(minutes=30)
CHARGE_STEP_PCT = 0.5
# The likely range: from the 10th to the 90th percentile of the replayed days.
LOW_SHARE, HIGH_SHARE = 0.1, 0.9
# Charging by at least this much is worth saying.
MORE_PCT = 1.0


@dataclass(frozen=True, slots=True)
class PlanInputs:
    now: datetime
    tz: tzinfo
    sunrise: datetime
    sunset: datetime
    battery: Battery
    pv: PvForecast
    use: HourlyUse
    nights: int = 14
    export_kw: float = 0.0
    extra: Rate | None = None
    # Load the house meter never sees (the inverter's own standby), learned
    # from how real nights ended.
    standby_kw: float = 0.0
    # Calibrated on real nights so a "heavy" night is exceeded as often as intended.
    heavy_share: float = HEAVY_SHARE
    # Where charging stops right now, if lowered below the battery's ceiling
    # for a while, such as to keep room for midday. None: at the ceiling.
    charge_limit_now_pct: float | None = None
    # The most the grid takes; above it the inverter curtails. None: uncapped.
    export_cap_kw: float | None = None
    # The solar power whose next arrival the plan reports (solar_from). None: not asked.
    solar_from_kw: float | None = None
    # The house in the hours ahead by the last hours, and how past days went
    # beside the estimate. None: its usual use, and no range.
    expected: Expected | None = None

    @property
    def sun_up(self) -> bool:
        return self.sunset < self.sunrise

    @property
    def limit_now_pct(self) -> float:
        return (
            self.battery.ceiling_pct
            if self.charge_limit_now_pct is None
            else self.charge_limit_now_pct
        )


class Outlook(StrEnum):
    LASTS = "lasts"
    BORDERLINE = "borderline"
    GRID = "grid"


@dataclass(frozen=True, slots=True)
class NightOutcome:
    """One past night's use, replayed from now to sunrise."""

    days_ago: int
    lasts: bool
    reserve_at: datetime | None
    load_kwh: float
    grid_kwh: float
    spare_kwh: float
    # Split at local midnight.
    evening_kwh: float = 0.0
    late_kwh: float = 0.0


@dataclass(frozen=True, slots=True)
class Night:
    outcomes: tuple[NightOutcome, ...]
    typical: NightOutcome
    heavy: NightOutcome
    # Battery % of each replayed night at `times`.
    times: tuple[datetime, ...] = field(default=(), repr=False, compare=False)
    levels: tuple[tuple[float, ...], ...] = field(default=(), repr=False, compare=False)
    # The evening's share leaves the usual after-midnight use for the late night.
    budget_kwh: float | None = None
    evening_budget_kwh: float | None = None

    @property
    def lasting(self) -> int:
        return sum(outcome.lasts for outcome in self.outcomes)

    @property
    def outlook(self) -> Outlook:
        """Lasts on a heavy night too, only on a typical one, or not even that."""
        if not self.typical.lasts:
            return Outlook.GRID
        return Outlook.LASTS if self.heavy.lasts else Outlook.BORDERLINE

    @property
    def share(self) -> float:
        return sum(o.lasts for o in self.outcomes) / len(self.outcomes)


@dataclass(frozen=True, slots=True)
class Charge:
    """The battery until the next sunset, for the expected and the cloudy case."""

    full_at: datetime | None
    full_at_cloudy: datetime | None
    peak_pct: float
    peak_pct_cloudy: float
    sunset_pct: float | None


@dataclass(frozen=True, slots=True)
class Spread:
    """How the battery could do until the next sunset: past days' misses
    replayed on it. Each range holds four in five of them."""

    replays: int
    peak_low_pct: float
    peak_high_pct: float
    sunset_low_pct: float
    sunset_high_pct: float
    # The share of them that charge noticeably more, and that fill the battery.
    chance_more: float
    chance_full: float
    # When it fills in the slow case; None if it doesn't then.
    full_at_slow: datetime | None
    # The sun until sunset, kWh.
    pv_low_kwh: float
    pv_high_kwh: float
    surplus_low_kwh: float
    clipped_low_kwh: float
    # The battery's path in the poor case.
    curve_low: tuple[tuple[datetime, float], ...] = field(repr=False)


@dataclass(frozen=True, slots=True)
class Surplus:
    """Solar the battery cannot take before sunset: what other loads could use."""

    after_full_kwh: float
    while_charging_kwh: float
    cloudy_kwh: float
    # The part of it above the feed-in cap, curtailed unless used at home.
    clipped_kwh: float = 0.0
    clipped_cloudy_kwh: float = 0.0
    clip_from: datetime | None = None
    clip_until: datetime | None = None

    @property
    def total_kwh(self) -> float:
        return self.after_full_kwh + self.while_charging_kwh


@dataclass(frozen=True, slots=True)
class Needed:
    """The lowest charge the night lasts from: at sunset by day, now at night.

    The percentages are None when even a full battery falls short.
    """

    at: datetime
    typical_pct: float | None
    heavy_pct: float | None
    # Grid energy still needed when starting full isn't enough.
    typical_short_kwh: float = 0.0
    heavy_short_kwh: float = 0.0


@dataclass(frozen=True, slots=True)
class Window:
    start: datetime
    end: datetime
    # Solar beyond the house in the window.
    kwh: float
    # What of that is left once the battery has had its share: the window's
    # part of the surplus.
    free_kwh: float | None = None


@dataclass(frozen=True, slots=True)
class Day:
    """The expected rest of the day until sunset, to show the working."""

    pv_kwh: float
    load_kwh: float
    # Can come before sunset: this morning, before the sun takes over.
    reserve_at: datetime | None
    curve_cloudy: tuple[tuple[datetime, float], ...] = field(repr=False)
    # (start, solar kW, house kW) per half hour.
    slots: tuple[tuple[datetime, float, float], ...] = field(repr=False)


@dataclass(frozen=True, slots=True)
class Plan:
    now: datetime
    sunrise: datetime
    sunset: datetime
    charge: Charge
    surplus: Surplus
    # None until the recorder holds a day of house use.
    night: Night | None
    needed: Needed | None
    best_window: Window | None
    free_power: bool
    free_until: datetime | None
    charge_limit_pct: float
    # Where charging stops right now: below the limit while it is lowered.
    charge_limit_now_pct: float
    curve: tuple[tuple[datetime, float], ...] = field(repr=False)
    day: Day | None = field(default=None, repr=False, compare=False)
    # When the expected sun next reaches solar_from_kw; None: it doesn't, or not asked.
    solar_from: datetime | None = None
    solar_from_kw: float | None = None
    # None until enough past days are learned from.
    spread: Spread | None = None

    @property
    def sun_up(self) -> bool:
        return self.sunset < self.sunrise


def _plus(base: Rate, extra: Rate | None) -> Rate:
    if extra is None:
        return base
    return lambda t: base(t) + extra(t)


def _house(i: PlanInputs, base: Rate) -> Rate:
    """The house's use plus any extra load and the unmetered standby."""
    load = _plus(base, i.extra)
    if i.standby_kw <= 0:
        return load
    standby = i.standby_kw
    return lambda t: load(t) + standby


def _sun(pv: PvForecast, quantile: Quantile) -> Rate:
    return lambda t: pv.kw_at(t, quantile)


def _today(i: PlanInputs) -> date:
    return i.now.astimezone(i.tz).date()


def _days(i: PlanInputs) -> list[PastDay]:
    # Nights count equally: weighting them by similarity didn't predict better.
    return past_days(i.use, i.tz, i.nights, _today(i))


def _loads(i: PlanInputs, slices: Slices, days: list[PastDay]) -> Floats:
    """Each past day's load over the slices ahead: one row per day."""
    return np.array([slices.sample(_house(i, day.rate)) for day in days])


def _until_sunset(i: PlanInputs, slices: Slices, loads: Floats, day: Rate) -> Floats:
    """The past days' loads, moved until sunset to go around what the plan
    expects of today, so the night starts where the battery's own answer ends."""
    if i.expected is None or i.expected.use_kw is None or not i.sun_up:
        return loads
    usual = np.median(loads, axis=0)
    around = np.maximum(loads - usual + slices.sample(day), 0.0)
    return np.where(slices.night, loads, around)


def _night(i: PlanInputs, days: list[PastDay], sun: Rate, day: Rate) -> Night | None:
    """Replay the last nights from now until sunrise, all at once.

    By day only what happens after sunset counts: reaching the reserve this
    morning, before the sun takes over, isn't a night that failed.
    """
    if not days:
        return None
    mark = i.sunset if i.sun_up else None
    slices = Slices.between(i.now, i.sunrise, mark)
    loads = _loads(i, slices, days)
    runs = batch.run(
        i.battery,
        np.full(len(days), i.battery.soc_pct),
        slices,
        slices.sample(sun),
        _until_sunset(i, slices, loads, day),
        record=True,
    )
    outcomes = tuple(
        NightOutcome(
            days_ago=day.days_ago,
            lasts=bool(runs.lasts[k]),
            reserve_at=runs.reserve_at[k],
            load_kwh=float(runs.load_kwh[k]),
            grid_kwh=float(runs.grid_kwh[k]),
            spare_kwh=float(runs.spare_kwh[k]),
            evening_kwh=_used(i, day, night_start(i), _midnight(i)),
            late_kwh=_used(i, day, max(_midnight(i), night_start(i)), i.sunrise),
        )
        for k, day in enumerate(days)
    )
    assert runs.levels_pct is not None
    return Night(
        outcomes=outcomes,
        typical=_at(outcomes, TYPICAL_SHARE),
        heavy=_at(outcomes, i.heavy_share),
        times=(*slices.starts, i.sunrise),
        levels=tuple(tuple(round(float(v), 1) for v in row) for row in runs.levels_pct),
    )


def _worst(values: Floats, share: float, *, higher_is_worse: bool) -> float:
    """The value *share* of the way from the best night to the worst: the same
    rank batch.quantile takes, counted in the direction that is worse."""
    ranked = values if higher_is_worse else -values
    value = batch.quantile(ranked, share)
    return value if higher_is_worse else -value


def _at(outcomes: tuple[NightOutcome, ...], share: float) -> NightOutcome:
    """The night *share* of the way to the worst, each figure ranked on its own.

    One night picked by its grid energy and then read for its time would jump by
    hours when a nearby night takes its rank: nights needing much the same grid
    energy reach the reserve at very different times. Ranked one by one, each
    figure moves only as far as the nights do, and more load never moves the
    time later. A night that lasts counts as reaching the reserve never, so the
    night lasts exactly when the ranked time does.
    """
    times = np.array(
        [
            math.inf if o.reserve_at is None else o.reserve_at.timestamp()
            for o in outcomes
        ]
    )
    spares = np.array([o.spare_kwh for o in outcomes])
    when = _worst(times, share, higher_is_worse=False)
    lasts = math.isinf(when)
    spare = _worst(spares, share, higher_is_worse=False) if lasts else 0.0
    # The night the time comes from (the spare, where it lasts), so its curve
    # on the dashboard meets the reserve at the time shown.
    k = (
        int(np.flatnonzero((spares == spare) & np.isinf(times))[0])
        if lasts
        else int(np.flatnonzero(times == when)[0])
    )
    return replace(
        outcomes[k],
        lasts=lasts,
        spare_kwh=spare,
        grid_kwh=_worst(
            np.array([o.grid_kwh for o in outcomes]), share, higher_is_worse=True
        ),
        load_kwh=_worst(
            np.array([o.load_kwh for o in outcomes]), share, higher_is_worse=True
        ),
    )


def _needed(i: PlanInputs, days: list[PastDay], sun: Rate) -> Needed | None:
    """The charge needed for the night: at sunset by day, now at night.

    Every level from the floor to the charge limit is replayed against every
    past night at once; typical and heavy are quantiles of the lowest level
    each night lasts from.
    """
    if not days:
        return None
    start = i.sunset if i.sun_up else i.now
    slices = Slices.between(start, i.sunrise, None)
    # A level the battery never charges to is no answer.
    ceiling = i.battery.ceiling_pct
    levels = np.unique(
        np.append(np.arange(i.battery.floor_pct, ceiling, CHARGE_STEP_PCT), ceiling)
    )
    loads = _loads(i, slices, days)
    # Level-major: run (l, d) is level l against night d.
    runs = batch.run(
        i.battery,
        np.repeat(levels, len(days)),
        slices,
        slices.sample(sun),
        np.tile(loads, (len(levels), 1)),
    )
    lasts = runs.lasts.reshape(len(levels), len(days))
    lowest = np.where(lasts.any(axis=0), levels[np.argmax(lasts, axis=0)], np.inf)
    short_from_full = runs.grid_kwh.reshape(len(levels), len(days))[-1]

    def pct(share: float) -> float | None:
        value = batch.quantile(lowest, share)
        return None if math.isinf(value) else round(value, 1)

    def short(share: float) -> float:
        return batch.quantile(short_from_full, share)

    typical, heavy = pct(TYPICAL_SHARE), pct(i.heavy_share)
    return Needed(
        at=start,
        typical_pct=typical,
        heavy_pct=heavy,
        typical_short_kwh=short(TYPICAL_SHARE) if typical is None else 0.0,
        heavy_short_kwh=short(i.heavy_share) if heavy is None else 0.0,
    )


# (start, solar kW, house kW) per half hour.
type Halves = list[tuple[datetime, float, float]]


def _halves(i: PlanInputs, load: Rate) -> Halves:
    """The half hours from now (or sunrise) until sunset."""
    out = []
    t = _slot(i.now if i.sun_up else i.sunrise)
    while t < i.sunset:
        out.append((t, i.pv.kw_at(t), load(t)))
        t += HALF_HOUR
    return out


def _day(
    halves: Halves,
    expected: Simulation,
    cloudy: tuple[tuple[datetime, float], ...],
) -> Day:
    return Day(
        pv_kwh=expected.pv_kwh,
        load_kwh=expected.load_kwh,
        reserve_at=expected.reserve_at,
        curve_cloudy=cloudy,
        slots=tuple((t, round(pv, 3), round(use, 3)) for t, pv, use in halves),
    )


def _peak(i: PlanInputs, run: Simulation) -> float:
    """The highest level the day reaches. At night that is the coming day's:
    what the battery still holds from today is no peak of tomorrow's."""
    if i.sun_up:
        return run.peak_pct
    day = [pct for t, pct in run.points if t >= i.sunrise]
    return max(day, default=run.peak_pct)


def _charge(
    i: PlanInputs, load: Rate
) -> tuple[Charge, Surplus, Simulation, Simulation]:
    cap = i.export_cap_kw
    expected = simulate(
        i.battery,
        i.now,
        i.sunset,
        _sun(i.pv, Quantile.P50),
        load,
        mark_at=i.sunset,
        cap_kw=cap,
    )
    cloudy = simulate(
        i.battery, i.now, i.sunset, _sun(i.pv, Quantile.P10), load, cap_kw=cap
    )
    charge = Charge(
        full_at=expected.full_at,
        full_at_cloudy=cloudy.full_at,
        peak_pct=_peak(i, expected),
        peak_pct_cloudy=_peak(i, cloudy),
        sunset_pct=expected.mark_pct,
    )
    surplus = Surplus(
        after_full_kwh=expected.export_kwh,
        while_charging_kwh=expected.export_before_full_kwh,
        cloudy_kwh=cloudy.export_kwh + cloudy.export_before_full_kwh,
        clipped_kwh=expected.clipped_kwh,
        clipped_cloudy_kwh=cloudy.clipped_kwh,
        clip_from=expected.clip_from,
        clip_until=expected.clip_until,
    )
    return charge, surplus, expected, cloudy


def _spread(i: PlanInputs, load: Rate) -> Spread | None:
    """Every past day's misses, sun and house together, on today's battery."""
    misses = i.expected.misses if i.expected else None
    if misses is None:
        return None
    slices = Slices.between(i.now, i.sunset, None)
    if not len(slices):
        return None
    suns = misses.suns(slices.starts, slices.sample(_sun(i.pv, Quantile.P50)))
    b, count = i.battery, len(misses)
    runs = batch.run(
        b,
        np.full(count, b.soc_pct),
        slices,
        suns,
        misses.loads(slices.starts, slices.sample(load)),
        record=True,
        detail=True,
        cap_kw=i.export_cap_kw,
    )
    assert runs.levels_pct is not None
    assert runs.detail is not None
    levels = runs.levels_pct
    # At night only the coming day's levels, as in _peak.
    day = [i.sun_up or t >= i.sunrise for t in slices.starts]
    peaks = levels[:, [*day, True]].max(axis=1)
    ends, made = levels[:, -1], suns @ slices.hours

    def low(values: Floats) -> float:
        return batch.quantile(values, LOW_SHARE)

    def high(values: Floats) -> float:
        return batch.quantile(values, HIGH_SHARE)

    full = [t for t in runs.detail["full_at"] if t is not None]
    when = np.array(
        [math.inf if t is None else t.timestamp() for t in runs.detail["full_at"]]
    )
    slow = high(when)
    path = np.quantile(levels, LOW_SHARE, axis=0)
    return Spread(
        replays=count,
        peak_low_pct=low(peaks),
        peak_high_pct=high(peaks),
        sunset_low_pct=low(ends),
        sunset_high_pct=high(ends),
        chance_more=float((peaks > b.soc_pct + MORE_PCT).mean()),
        chance_full=len(full) / count,
        full_at_slow=None if math.isinf(slow) else datetime.fromtimestamp(slow, UTC),
        pv_low_kwh=low(made),
        pv_high_kwh=high(made),
        surplus_low_kwh=low(
            runs.detail["export_kwh"] + runs.detail["export_before_full_kwh"]
        ),
        clipped_low_kwh=low(runs.detail["clipped_kwh"]),
        curve_low=tuple(
            zip((*slices.starts, i.sunset), (float(v) for v in path), strict=True)
        ),
    )


def _by_spread(charge: Charge, surplus: Surplus, s: Spread) -> tuple[Charge, Surplus]:
    """The poor case as past days had it, in place of Solcast's cloudy one."""
    return (
        replace(
            charge,
            full_at_cloudy=None
            if charge.full_at is None or s.full_at_slow is None
            else max(charge.full_at, s.full_at_slow),
            peak_pct_cloudy=min(s.peak_low_pct, charge.peak_pct),
        ),
        replace(
            surplus,
            cloudy_kwh=min(s.surplus_low_kwh, surplus.total_kwh),
            clipped_cloudy_kwh=min(s.clipped_low_kwh, surplus.clipped_kwh),
        ),
    )


def _slot(t: datetime) -> datetime:
    return t.replace(minute=0 if t.minute < 30 else 30, second=0, microsecond=0)


def _best_window(halves: Halves) -> Window | None:
    """The run of half hours before sunset with the most solar to spare."""
    best: Window | None = None
    run_start: datetime | None = None
    run_kwh = 0.0
    for t, pv, use in halves:
        spare = pv - use
        if spare >= WINDOW_MIN_SPARE_KW:
            if run_start is None:
                run_start, run_kwh = t, 0.0
            run_kwh += spare * 0.5
            if best is None or run_kwh > best.kwh:
                best = Window(run_start, t + HALF_HOUR, run_kwh)
        else:
            run_start = None
    return best


def _free_in(halves: Halves, window: Window, surplus_kwh: float) -> float:
    """What of the window's spare sun is left once the battery has had its
    share. The battery takes the day's earliest spare sun, so what of the day's
    spare isn't surplus comes off the start; the window's rest is its part of the
    surplus, and the windows and the surplus add up."""
    spare = [(t, max(pv - use, 0.0) * 0.5) for t, pv, use in halves]
    battery = max(sum(s for _, s in spare) - surplus_kwh, 0.0)
    free = 0.0
    for t, s in spare:
        take = min(s, battery)
        battery -= take
        if window.start <= t < window.end:
            free += s - take
    return min(free, surplus_kwh)


def _free_until(i: PlanInputs, load: Rate) -> datetime | None:
    """When the expected solar stops beating the house by the free-power margin."""
    t = _slot(i.now) + HALF_HOUR
    while t < i.sunset:
        if i.pv.kw_at(t) - load(t) < FREE_POWER_MIN_EXPORT_KW:
            return t
        t += HALF_HOUR
    return i.sunset if i.sun_up else None


NOON = 12


def night_start(i: PlanInputs) -> datetime:
    """When the night begins: tonight's sunset, or now if it has set."""
    return i.sunset if i.sun_up else i.now


def _midnight(i: PlanInputs) -> datetime:
    """The midnight that splits tonight; after midnight, the night's start."""
    start = night_start(i).astimezone(i.tz)
    if start.hour < NOON:
        return start
    return datetime.combine(start.date() + timedelta(days=1), time(), i.tz)


def _used(i: PlanInputs, day: PastDay, start: datetime, end: datetime) -> float:
    """A past day's house use (with the hidden load) between two of tonight's
    moments, in kWh."""
    if end <= start:
        return 0.0
    rate = _house(i, day.rate)
    step = timedelta(minutes=15)
    # Step in UTC: local wall-clock steps lose or gain an hour on clock-change nights.
    total, t = 0.0, start.astimezone(UTC)
    while t < end:
        until = min(t + step, end)
        total += rate(t) * (until - t).total_seconds() / 3600
        t = until
    return round(total, 3)


def _budget(i: PlanInputs, night: Night, start_pct: float) -> Night:
    """What the battery can deliver from the night's start, and how much of it
    the evening may use."""
    b = i.battery
    budget = max(start_pct - b.floor_pct, 0.0) / 100 * b.capacity_kwh * b.eta
    late = float(np.median([o.late_kwh for o in night.outcomes]))
    return replace(
        night,
        budget_kwh=round(budget, 2),
        evening_budget_kwh=round(max(budget - late, 0.0), 2),
    )


def _load(i: PlanInputs, days: list[PastDay]) -> Rate:
    """The house until sunset: as the last hours tell, else its usual use."""
    if i.expected is not None and i.expected.use_kw is not None:
        return _house(i, i.expected.use_at)
    # The same recent days as the night, so the day and the night agree. With
    # no full day yet, today's hours so far are better than a house using nothing.
    recent = recent_use(i.use, _today(i), [d.days_ago for d in days]) if days else i.use
    return _house(i, typical(recent, i.tz))


def night(i: PlanInputs) -> Night | None:
    """Only the plan's night: the recent nights replayed from now to sunrise.
    The same as plan(i).night, less the evening budget."""
    days = _days(i)
    return _night(i, days, _sun(i.pv, Quantile.P50), _load(i, days))


def plan(i: PlanInputs) -> Plan:
    """Answer the questions for the moment in *i*."""
    days = _days(i)
    load = _load(i, days)
    charge, surplus, expected, cloudy = _charge(i, load)
    spread = _spread(i, load)
    if spread is not None:
        charge, surplus = _by_spread(charge, surplus, spread)
    sun = _sun(i.pv, Quantile.P50)
    night = _night(i, days, sun, load)
    if night is not None:
        start_pct = charge.sunset_pct if i.sun_up else i.battery.soc_pct
        night = _budget(
            i, night, start_pct if start_pct is not None else i.battery.soc_pct
        )
    # Free while the battery takes no more now, even if only for a while.
    free = (
        i.battery.soc_pct >= i.limit_now_pct - FREE_POWER_FULL_WITHIN_PCT
        and i.export_kw >= FREE_POWER_MIN_EXPORT_KW
    )
    halves = _halves(i, load)
    window = _best_window(halves)
    if window is not None:
        window = replace(window, free_kwh=_free_in(halves, window, surplus.total_kwh))
    return Plan(
        now=i.now,
        sunrise=i.sunrise,
        sunset=i.sunset,
        charge=charge,
        surplus=surplus,
        night=night,
        needed=_needed(i, days, sun),
        best_window=window,
        free_power=free,
        free_until=_free_until(i, load) if free else None,
        charge_limit_pct=i.battery.ceiling_pct,
        charge_limit_now_pct=i.limit_now_pct,
        curve=expected.points,
        day=_day(halves, expected, spread.curve_low if spread else cloudy.points),
        spread=spread,
        solar_from=None
        if i.solar_from_kw is None
        else i.pv.first_reach(i.solar_from_kw, i.now),
        solar_from_kw=i.solar_from_kw,
    )
