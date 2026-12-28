"""Learning from recent evenings: clean history, honest scores, a hidden load
only when it predicts better."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta

import pytest

from custom_components.solar_energy_insights.core.backtest import (
    STANDBY_STEPS_W,
    Evening,
    calibrate,
    clean_lows,
    score,
)
from custom_components.solar_energy_insights.core.battery import Battery, simulate
from tests.core.helpers import TZ, at

DAY = date(2026, 11, 20)
BATTERY = Battery(capacity_kwh=10.0, soc_pct=50.0, floor_pct=5.0)


def use_for(days: int) -> dict[tuple[date, int], float]:
    """A steady house, as real ones mostly are: small differences from day to
    day, the same on every run. A hidden load then shows; in a house whose nights
    vary wildly it would be lost in the noise, and is rightly not guessed."""
    out = {}
    for n in range(days + 1):
        day = DAY - timedelta(days=n)
        level = 0.3 + (n * 37 % 11) / 200
        for hour in range(24):
            evening = 0.9 if 17 <= hour < 22 else 0.0
            out[(day, hour)] = round(level + evening, 3)
    return out


def lived(
    use: dict[tuple[date, int], float], count: int, hidden_kw: float, socs: list[float]
) -> list[Evening]:
    """What the battery really did: each night run with its own load, plus a
    load the house counter never saw."""
    out = []
    for k, n in enumerate(range(count, 0, -1)):
        day = DAY - timedelta(days=n)
        start, sunrise = at(day, 21), at(day + timedelta(days=1), 7)

        def load(t: datetime) -> float:
            local = t.astimezone(TZ)
            return use.get((local.date(), local.hour), 0.0) + hidden_kw

        battery = Battery(capacity_kwh=10.0, soc_pct=socs[k % len(socs)], floor_pct=5.0)
        sim = simulate(battery, start, sunrise, lambda _t: 0.0, load)
        out.append(
            Evening(day, battery.soc_pct, sunrise, min(p for _, p in sim.points))
        )
    return out


SOCS = [45.0, 60.0, 75.0, 90.0, 5.0]


def test_impossible_readings_are_cleaned_and_counted() -> None:
    t = datetime(2026, 10, 28, 20, tzinfo=UTC)
    hours = {
        t: (0.0, 47.0),  # one 0 % reading in an hour that sat at 47 %: a glitch
        t + timedelta(hours=1): (0.0, 2.0),  # asleep at the reserve, read as 0
        t + timedelta(hours=2): (31.0, 33.0),  # a normal hour
        t + timedelta(hours=3): (None, None),  # nothing recorded
    }

    cleaned, corrected = clean_lows(hours, floor_pct=5.0)

    assert corrected == 2
    assert cleaned[t] == 47.0
    assert cleaned[t + timedelta(hours=1)] == 5.0
    assert cleaned[t + timedelta(hours=2)] == 31.0
    assert t + timedelta(hours=3) not in cleaned


def test_a_hidden_load_is_found_and_removes_the_optimism() -> None:
    use = use_for(40)
    evenings = lived(use, 14, hidden_kw=0.06, socs=SOCS)

    cal = calibrate(use, TZ, evenings, BATTERY, 14)

    assert 0.03 <= cal.standby_kw <= 0.09
    assert cal.uncorrected.bias_kwh is not None
    assert cal.uncorrected.bias_kwh > 0.3
    assert cal.score.bias_kwh is not None
    assert abs(cal.score.bias_kwh) < 0.15
    honest = cal.honest_error_kwh
    assert honest is not None
    assert cal.uncorrected.error_kwh is not None
    assert honest < cal.uncorrected.error_kwh


def test_no_hidden_load_is_invented_when_there_is_none() -> None:
    use = use_for(40)
    evenings = lived(use, 14, hidden_kw=0.0, socs=SOCS)

    cal = calibrate(use, TZ, evenings, BATTERY, 14)

    assert cal.standby_kw == 0


def test_evenings_that_start_empty_do_not_count() -> None:
    use = use_for(40)
    mixed = lived(use, 14, hidden_kw=0.0, socs=SOCS)
    empty = [e for e in mixed if e.start_soc <= 5.0]
    useful = [e for e in mixed if e.start_soc > 5.0]

    with_empty = calibrate(use, TZ, mixed, BATTERY, 14)
    without = calibrate(use, TZ, useful, BATTERY, 14)

    assert empty
    assert len(with_empty.score.contested) == len(without.score.contested)
    assert with_empty.score.error_kwh == pytest.approx(without.score.error_kwh)
    assert with_empty.score.agreement == pytest.approx(without.score.agreement)


# Afternoons are alike here, so similar afternoons weigh exactly like equal.


def test_too_few_evenings_teach_nothing() -> None:
    use = use_for(40)
    evenings = lived(use, 3, hidden_kw=0.08, socs=[60.0, 75.0, 90.0])

    cal = calibrate(use, TZ, evenings, BATTERY, 14)

    assert cal.standby_kw == 0


def test_the_hidden_load_searched_covers_a_typical_inverter() -> None:
    assert min(STANDBY_STEPS_W) == 0
    assert max(STANDBY_STEPS_W) >= 100


def lived_with(use, count, socs, extra_at) -> list[Evening]:
    """Like lived(), with an extra load per evening: extra_at(day) kW."""
    out = []
    for k, n in enumerate(range(count, 0, -1)):
        day = DAY - timedelta(days=n)
        start, sunrise = at(day, 21), at(day + timedelta(days=1), 7)
        extra = extra_at(day)

        def load(t: datetime, extra=extra) -> float:
            local = t.astimezone(TZ)
            return use.get((local.date(), local.hour), 0.0) + extra

        battery = Battery(capacity_kwh=10.0, soc_pct=socs[k % len(socs)], floor_pct=5.0)
        sim = simulate(battery, start, sunrise, lambda _t: 0.0, load)
        out.append(
            Evening(day, battery.soc_pct, sunrise, min(p for _, p in sim.points))
        )
    return out


def weekend_heavy(days: int) -> dict[tuple[date, int], float]:
    """Afternoons alike every day; nights after a weekend evening are heavier."""
    out = {}
    for n in range(days + 1):
        day = DAY - timedelta(days=n)
        for hour in range(24):
            evening = day if hour >= 12 else day - timedelta(days=1)
            heavy = evening.weekday() >= 5 and (hour >= 21 or hour < 7)
            out[(day, hour)] = 0.9 if heavy else 0.35
    return out


def test_a_heavy_night_is_made_heavier_when_real_nights_often_exceed_it() -> None:
    use = use_for(70)
    # A third of real nights carry an extra load no past night had.
    evenings = lived_with(
        use, 45, [60.0, 75.0, 90.0], lambda d: 0.25 if d.toordinal() % 3 == 0 else 0.0
    )

    cal = calibrate(use, TZ, evenings, BATTERY, 14)

    assert cal.heavy_share > 0.8


def test_with_few_evenings_a_heavy_night_stays_as_set() -> None:
    use = use_for(40)

    cal = calibrate(use, TZ, lived(use, 6, 0.0, SOCS), BATTERY, 14)

    assert cal.heavy_share == 0.8


def test_sixty_evenings_take_well_under_a_second() -> None:
    import time

    use = use_for(80)
    evenings = lived(use, 60, 0.0, SOCS)
    started = time.perf_counter()

    calibrate(use, TZ, evenings, BATTERY, 14)

    assert time.perf_counter() - started < 2.0


def test_scores_only_use_days_before_each_evening() -> None:
    use = use_for(40)
    nights = lived(use, 10, 0.0, SOCS)
    # Change what happened after the scored evenings; the scores must not move.
    later = {key: (99.0 if key[0] >= DAY else value) for key, value in use.items()}

    first = score(use, TZ, nights, BATTERY, 14)
    second = score(later, TZ, nights, BATTERY, 14)

    assert [n.predicted_spare_kwh for n in first.nights] == [
        n.predicted_spare_kwh for n in second.nights
    ]


def test_an_evening_is_replayed_knowing_what_had_run_that_day() -> None:
    """The plan takes a usual late run out of tonight once today had its run;
    scoring past evenings the same way keeps the learning honest."""
    from custom_components.solar_energy_insights.core.nights import Appliance

    days = [DAY - timedelta(days=n) for n in range(15)]
    dishwasher = {
        (day, hour): 1.2 if hour == 22 else 0.0 for day in days for hour in range(24)
    }
    evening = days[1]
    # That day it ran in the morning instead.
    for hour in range(24):
        dishwasher[(evening, hour)] = 1.2 if hour == 10 else 0.0
    use = {key: 0.3 + kwh for key, kwh in dishwasher.items()}
    battery = Battery(capacity_kwh=10.0, soc_pct=50.0, floor_pct=5.0)
    evenings = [Evening(evening, 70.0, at(evening + timedelta(days=1), 7), 20.0)]

    blind = score(use, TZ, evenings, battery, 7).nights[0]
    knowing = score(
        use, TZ, evenings, battery, 7, appliances=[Appliance(dishwasher, 1.2)]
    ).nights[0]

    assert knowing.predicted_spare_kwh == pytest.approx(
        blind.predicted_spare_kwh + 1.2, abs=0.2
    )


def test_a_night_is_judged_by_the_reserve_it_had() -> None:
    """The reserve was 30 % that week and is 5 % today: nights that stopped at
    30 % ran short, and don't count as calls that went wrong."""
    use = use_for(40)
    raised = [
        Evening(
            DAY - timedelta(days=n),
            30.0,
            at(DAY - timedelta(days=n - 1), 7),
            30.0,
            floor,
        )
        for n, floor in ((3, None), (2, 30.0), (1, 30.0))
    ]

    unknown, *known = score(use, TZ, raised, BATTERY, 14).nights

    assert unknown.actual_lasts
    assert unknown.actual_spare_kwh > 2
    assert [n.actual_lasts for n in known] == [False, False]
    assert [n.predicted_lasts for n in known] == [False, False]
    assert [n.actual_spare_kwh for n in known] == [0.0, 0.0]


def test_levels_are_cleaned_by_the_reserve_of_their_hour() -> None:
    t = datetime(2026, 11, 20, 3, tzinfo=UTC)
    later = t + timedelta(hours=1)

    cleaned, corrected = clean_lows(
        {t: (2.0, 3.0), later: (2.0, 3.0)}, floor_pct=10.0, floors={t: 0.0}
    )

    assert cleaned == {t: 2.0, later: 10.0}
    assert corrected == 1
