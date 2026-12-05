"""Day facts from the recorder, and what a home can measure."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime, timedelta

import pytest

from custom_components.solar_energy_insights.core.achievements.facts import (
    DayFacts,
    Series,
    build,
)
from custom_components.solar_energy_insights.core.achievements.profile import (
    Capability,
    Season,
    profile_of,
    season_of,
)
from custom_components.solar_energy_insights.core.backtest import Evening
from tests.core.achievements.homes import home, without
from tests.core.helpers import TZ, at

DAY = date(2026, 6, 10)


def hours(value) -> dict:
    return {(DAY, h): value(h) for h in range(24)}


def test_a_day_is_reduced_to_its_facts() -> None:
    series = Series(
        house=hours(lambda _h: 0.5),
        solar=hours(lambda h: 2.0 if 9 <= h < 17 else 0.0),
        imported=hours(lambda h: 0.4 if h < 6 else 0.0),
        exported=hours(lambda h: 0.5 if 12 <= h < 15 else 0.0),
        soc_max=hours(lambda h: 100.0 if h >= 13 else 40.0),
        soc_min=hours(lambda _h: 20.0),
        solar_peak=hours(lambda h: 6.2 if h == 12 else 1.0),
    )
    evening = Evening(DAY, 90.0, at(DAY + timedelta(days=1), 5), 31.0)

    f = build(
        DAY,
        TZ,
        series,
        floor_pct=5,
        capacity_kwh=10,
        evening=evening,
        forecast_kwh=15.0,
        said={"full_at": at(DAY, 13).isoformat(), "outlook": "borderline"},
    )

    assert f is not None
    assert f.house_kwh == 12.0
    assert f.solar_kwh == 16.0
    assert f.import_kwh == pytest.approx(2.4)
    assert f.export_kwh == pytest.approx(1.5)
    assert f.offgrid_hours == 18
    assert f.full_at == datetime(2026, 6, 10, 13, tzinfo=TZ)
    assert f.night_lasted is True
    assert f.night_spare_kwh == pytest.approx(2.6)
    assert f.peak_kw == 6.2
    assert f.beat_forecast is True
    assert f.said_outlook == "borderline"
    assert f.said_full is True


def test_five_minute_readings_place_full_to_the_minute() -> None:
    fine = {at(DAY, 0) + timedelta(minutes=5 * k): 50.0 for k in range(24 * 12)}
    fine |= {at(DAY, 12, 0) + timedelta(minutes=5 * k): 95.0 + k for k in range(8)}
    series = Series(
        house=hours(lambda _h: 0.5),
        soc_max=hours(lambda h: 100.0 if h >= 12 else 50.0),
        soc_min=hours(lambda _h: 50.0),
        soc_fine=fine,
    )

    f = build(DAY, TZ, series)

    assert f is not None
    assert f.full_at == at(DAY, 12, 20)


def test_five_minute_readings_from_part_of_a_day_leave_it_to_the_hours() -> None:
    """The oldest five-minute day starts mid-afternoon: the battery that was
    full at noon and dropped by then was still full that day."""
    fine = {at(DAY, 15) + timedelta(minutes=5 * k): 80.0 for k in range(9 * 12)}
    series = Series(
        house=hours(lambda _h: 0.5),
        soc_max=hours(lambda h: 100.0 if h == 12 else 80.0),
        soc_min=hours(lambda _h: 50.0),
        soc_fine=fine,
    )

    f = build(DAY, TZ, series)

    assert f is not None
    assert f.full_at == at(DAY, 12)


def test_a_mostly_missing_day_is_no_day() -> None:
    series = Series(house={(DAY, h): 0.5 for h in range(10)})

    assert build(DAY, TZ, series) is None


def test_facts_survive_storage() -> None:
    f = home(3, DAY)[-1]

    # The clear sky's yield is worked out from the array, never stored.
    assert "clear_kwh" not in f.as_dict()
    assert DayFacts.from_dict(f.as_dict()) == replace(f, clear_kwh=None)


def test_capabilities_come_from_what_was_measured() -> None:
    full = profile_of(home(30, DAY), 10.0, 48.4)
    bare = profile_of(
        home(
            30,
            DAY,
            tweak=without(
                "solar_kwh",
                "solar_best_hour_kwh",
                "import_kwh",
                "export_kwh",
                "forecast_kwh",
                "peak_kw",
            ),
        ),
        10.0,
        48.4,
    )

    assert {Capability.SOLAR, Capability.GRID, Capability.FORECAST} <= full.capabilities
    assert Capability.SOLAR not in bare.capabilities
    assert Capability.GRID not in bare.capabilities
    assert {Capability.BATTERY, Capability.HOUSE} <= bare.capabilities


def test_the_arrays_size_is_never_guessed() -> None:
    days = home(60, DAY, kwp=15.0)

    unknown = profile_of(days, 10.0, 48.4)
    known = profile_of(days, 10.0, 48.4, kwp=15.2, relative_yield=0.81)

    assert unknown.kwp is None
    assert Capability.ARRAY not in unknown.capabilities
    assert known.kwp == 15.2
    assert known.relative_yield == 0.81
    assert Capability.ARRAY in known.capabilities


def test_seasons_follow_the_hemisphere() -> None:
    december = date(2026, 12, 25)

    assert season_of(december) is Season.WINTER
    assert season_of(december, southern=True) is Season.SUMMER
    assert season_of(date(2026, 3, 21)) is Season.SPRING
    assert season_of(date(2026, 3, 21), southern=True) is Season.AUTUMN


def test_near_the_equator_there_are_no_seasonal_badges() -> None:
    assert Capability.SEASONS not in profile_of(home(30, DAY), 10.0, 1.3).capabilities
    assert Capability.SEASONS in profile_of(home(30, DAY), 10.0, -33.9).capabilities


def night_ran_out() -> Series:
    """The battery ran out at 3:00 and the grid carried the house until the
    sun was up at 6:20; from then on, nothing from the grid."""
    return Series(
        house=hours(lambda _h: 0.5),
        imported=hours(lambda h: 0.5 if 3 <= h < 7 else 0.0),
        soc_min=hours(lambda h: 5.0 if 3 <= h < 9 else 60.0),
        solar=hours(lambda h: 3.0 if 8 <= h < 17 else 0.0),
    )


def test_the_day_counts_from_sunrise() -> None:
    f = build(DAY, TZ, night_ran_out(), floor_pct=5.0, sunrise_hour=7)

    assert f is not None
    assert (f.dawn_house_kwh, f.dawn_own_import_kwh) == (3.5, 2.0)
    # Nothing from the grid since sunrise: the day is all its own.
    assert f.self_sufficiency == 1.0
    assert f.grid_free


def test_without_a_sunrise_the_whole_day_counts() -> None:
    f = build(DAY, TZ, night_ran_out(), floor_pct=5.0)

    assert f is not None
    assert f.dawn_house_kwh is None
    assert f.self_sufficiency == pytest.approx(1 - 2.0 / 12.0, abs=1e-3)
    assert not f.grid_free


def test_the_dawn_survives_storage() -> None:
    f = build(DAY, TZ, night_ran_out(), floor_pct=5.0, sunrise_hour=7)

    assert f is not None
    assert DayFacts.from_dict(f.as_dict()) == f


def test_a_day_missing_house_hours_is_no_thrifty_day() -> None:
    spring = date(2026, 3, 29)
    missing = Series(house={(DAY, h): 0.3 for h in range(23)})
    clocks_forward = Series(house={(spring, h): 0.3 for h in range(24) if h != 2})

    short = build(DAY, TZ, missing)
    whole = build(spring, TZ, clocks_forward)

    assert short is not None
    assert whole is not None
    assert short.whole_house_kwh is None
    assert whole.whole_house_kwh == pytest.approx(6.9)
