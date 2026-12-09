"""The weather Solcast misses: grey spells that last for days are followed,
a forecast that is right is left alone, and nothing is used before it has
beaten the forecast on past days."""

from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from custom_components.solar_energy_insights.core.sky import Sky
from custom_components.solar_energy_insights.core.sky.recent import (
    LIMITS,
    MIN_DAYS,
)
from tests.core.helpers import TZ, sunny

TODAY = date(2026, 12, 9)
FORECAST_KWH = 15.0


def days(count: int, made_on) -> tuple[dict[date, float], dict[date, float]]:
    """The *count* days before today: the forecast each morning, and what the
    panels made, in kWh."""
    forecast, actual = {}, {}
    for n in range(1, count + 1):
        day = TODAY - timedelta(days=n)
        forecast[day] = FORECAST_KWH
        actual[day] = made_on(n)
    return forecast, actual


def grey_spells(n: int) -> float:
    """Five days on target, then five under fog at 40 %, and so on; the last
    two days before today are grey."""
    grey = ((n - 1) // 5) % 2 == 0
    return FORECAST_KWH * (0.4 if grey else 1.0)


def test_a_grey_spell_carries_into_today_and_tomorrow() -> None:
    sky = Sky.learn(*days(40, grey_spells), TODAY)

    assert sky.active
    assert sky.factor(TODAY) < 0.7
    assert sky.factor(TODAY + timedelta(days=1)) < 0.8
    for lead in sky.recent.leads:
        assert lead.corrected_error_kwh is not None
        assert lead.raw_error_kwh is not None
        assert lead.corrected_error_kwh < lead.raw_error_kwh


def test_after_clear_days_today_is_not_lowered() -> None:
    def clear_lately(n: int) -> float:
        return FORECAST_KWH if n <= 2 else grey_spells(n)

    sky = Sky.learn(*days(40, clear_lately), TODAY)

    assert sky.factor(TODAY) >= 0.95


def test_a_forecast_that_is_right_is_left_alone() -> None:
    def on_target(n: int) -> float:
        return FORECAST_KWH * (1 + 0.1 * math.sin(n * 1.7))

    sky = Sky.learn(*days(40, on_target), TODAY)

    assert not sky.active
    assert sky.factor(TODAY) == 1.0


def test_too_few_days_teach_nothing() -> None:
    sky = Sky.learn(*days(MIN_DAYS, grey_spells), TODAY)

    assert not sky.active


def test_a_gap_in_the_last_days_leaves_today_alone() -> None:
    forecast, actual = days(40, grey_spells)
    for n in range(1, 6):
        day = TODAY - timedelta(days=n)
        del forecast[day], actual[day]

    sky = Sky.learn(forecast, actual, TODAY)

    assert sky.factor(TODAY) == 1.0


def test_the_factor_stays_bounded() -> None:
    sky = Sky.learn(*days(40, lambda n: 0.0 if n <= 5 else grey_spells(n)), TODAY)

    for ahead in range(3):
        assert LIMITS[0] <= sky.factor(TODAY + timedelta(days=ahead)) <= LIMITS[1]


@pytest.mark.parametrize("ahead", (-1, 2, 5))
def test_days_it_has_not_learned_are_left_alone(ahead: int) -> None:
    sky = Sky.learn(*days(40, grey_spells), TODAY)

    assert sky.factor(TODAY + timedelta(days=ahead)) == 1.0


def test_only_today_and_tomorrow_change_in_the_forecast() -> None:
    later = TODAY + timedelta(days=2)
    forecast = sunny(TODAY, TODAY + timedelta(days=1), later)
    sky = Sky.learn(*days(40, grey_spells), TODAY)

    corrected = sky.apply(forecast, TZ)

    for day in (TODAY, TODAY + timedelta(days=1)):
        assert sum(corrected.hourly(day, TZ)) < sum(forecast.hourly(day, TZ))
    assert corrected.hourly(later, TZ) == forecast.hourly(later, TZ)


def test_nothing_learned_changes_nothing() -> None:
    forecast = sunny(TODAY)

    assert Sky.none().apply(forecast, TZ) == forecast
    assert not Sky.none().as_dict()["active"]
