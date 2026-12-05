"""Past days stand in for the hours ahead."""

from __future__ import annotations

from datetime import date, timedelta

from custom_components.solar_energy_insights.core.nights import (
    hourly_use,
    past_days,
    typical,
    without,
)
from tests.core.helpers import TZ, at

DAY = date(2026, 10, 20)


def full_days(values: dict[int, float], *, missing: tuple[int, int] | None = None):
    """Whole recorded days: days_ago → kWh every hour, optionally one hour missing."""
    return {
        (DAY - timedelta(days=n), hour): kwh
        for n, kwh in values.items()
        for hour in range(24)
        if (n, hour) != missing
    }


def test_a_past_day_replays_its_own_hours() -> None:
    use = full_days({1: 2.0, 2: 0.5})

    yesterday, before = past_days(use, TZ, 2, today=DAY)

    assert yesterday.rate(at(DAY, 19, 30)) == 2.0
    assert before.rate(at(DAY, 19, 30)) == 0.5


def test_a_missing_hour_takes_the_usual_value_not_zero() -> None:
    use = full_days({1: 0.4, 2: 0.4, 3: 0.4}, missing=(1, 3))

    yesterday = past_days(use, TZ, 1, today=DAY)[0]

    assert yesterday.rate(at(DAY, 3)) == 0.4


def test_glitches_are_left_out() -> None:
    rows = {at(DAY, 10): 0.5, at(DAY, 11): 999.0, at(DAY, 12): -3.0}

    use = hourly_use(rows, TZ)

    assert list(use.values()) == [0.5]


def test_the_autumn_hour_seen_twice_holds_both() -> None:
    autumn = date(2026, 10, 25)
    first = at(autumn, 1) + timedelta(hours=1)
    rows = {first: 0.3, first + timedelta(hours=1): 0.2}

    use = hourly_use(rows, TZ)

    assert sum(use.values()) == 0.5
    assert len(use) == 1


def test_typical_is_the_median_of_each_hour() -> None:
    use = {
        (DAY - timedelta(days=n), 8): kwh for n, kwh in ((1, 0.2), (2, 0.4), (3, 3.0))
    }

    assert typical(use, TZ)(at(DAY, 8)) == 0.4


def test_the_autumn_hour_replays_as_one_hour() -> None:
    """The repeated hour holds two hours' use, but stands in for one real hour."""
    autumn = date(2026, 10, 25)
    after = autumn + timedelta(days=1)
    use = {(autumn, hour): 0.3 for hour in range(24)} | {(autumn, 2): 0.6}

    day = past_days(use, TZ, 1, today=after)[0]

    assert day.rate(at(after, 2, 30)) == 0.3
    assert day.rate(at(after, 3, 30)) == 0.3


def test_a_meter_total_read_as_one_hour_is_dropped_but_big_real_hours_stay() -> None:
    from custom_components.solar_energy_insights.core.nights import (
        plausible,
    )

    hours = {at(DAY, h): (3.0 if 9 <= h < 17 else 0.0) for h in range(24)}
    hours[at(DAY, 12)] = 16.0  # a big array's best hour
    hours[at(DAY, 0)] = 11_671.0  # the lifetime total, in one hour

    kept = plausible(hours)

    assert at(DAY, 0) not in kept
    assert kept[at(DAY, 12)] == 16.0
    assert len(kept) == 23


def test_an_appliances_runs_come_out_of_the_house_hour_by_hour() -> None:
    day = date(2026, 11, 17)
    house = {(day, 20): 1.4, (day, 21): 0.9, (day, 22): 0.4}
    dishwasher = {(day, 20): 1.0, (day, 21): 0.6, (day, 23): 0.2}

    got = without(house, dishwasher)

    assert round(got[(day, 20)], 3) == 0.4
    assert round(got[(day, 21)], 3) == 0.3
    # An hour the house has no reading for stays unknown, not negative.
    assert (day, 23) not in got
    assert got[(day, 22)] == 0.4


def test_more_than_the_house_used_leaves_nothing_not_less() -> None:
    day = date(2026, 11, 17)

    got = without({(day, 20): 0.5}, {(day, 20): 0.8})

    assert got[(day, 20)] == 0.0
