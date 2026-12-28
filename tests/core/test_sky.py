"""The weather Solcast misses: grey spells that last for days are followed,
a forecast that is right is left alone, and nothing is used before it has
beaten the forecast on past days."""

from __future__ import annotations

import math
from datetime import date, timedelta

import pytest

from custom_components.solar_energy_insights.core.sky import Sky
from custom_components.solar_energy_insights.core.sky.nowcast import FLOOR
from custom_components.solar_energy_insights.core.sky.recent import (
    LIMITS,
    MIN_DAYS,
)
from tests.core.helpers import TZ, at, sunny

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
    sky = Sky.none().learned_from(*days(40, grey_spells), TODAY)

    assert sky.active
    assert sky.factor(TODAY) < 0.7
    assert sky.factor(TODAY + timedelta(days=1)) < 0.8
    for lead in sky.recent.leads:
        assert lead.corrected_error_kwh is not None
        assert lead.raw_error_kwh is not None
        assert lead.corrected_error_kwh < lead.raw_error_kwh


def test_after_days_that_beat_their_forecast_it_is_not_raised() -> None:
    def sunny_lately(n: int) -> float:
        return FORECAST_KWH * 1.6 if n <= 2 else grey_spells(n)

    sky = Sky.none().learned_from(*days(40, sunny_lately), TODAY)

    assert sky.active
    assert sky.factor(TODAY) == 1.0
    assert sky.factor(TODAY + timedelta(days=1)) == 1.0


def test_it_stands_down_where_following_the_last_days_does_worse() -> None:
    """Fog and sun taking turns every two days: yesterday says the opposite."""

    def taking_turns(n: int) -> float:
        return FORECAST_KWH * (0.4 if ((n - 1) // 2) % 2 == 0 else 1.0)

    sky = Sky.none().learned_from(*days(40, taking_turns), TODAY)

    assert sky.factor(TODAY) == 1.0


def test_after_clear_days_today_is_not_lowered() -> None:
    def clear_lately(n: int) -> float:
        return FORECAST_KWH if n <= 2 else grey_spells(n)

    sky = Sky.none().learned_from(*days(40, clear_lately), TODAY)

    assert sky.factor(TODAY) >= 0.95


def test_a_forecast_that_is_right_is_left_alone() -> None:
    def on_target(n: int) -> float:
        return FORECAST_KWH * (1 + 0.1 * math.sin(n * 1.7))

    sky = Sky.none().learned_from(*days(40, on_target), TODAY)

    assert not sky.active
    assert sky.factor(TODAY) == 1.0


def test_too_few_days_teach_nothing() -> None:
    sky = Sky.none().learned_from(*days(MIN_DAYS, grey_spells), TODAY)

    assert not sky.active


def test_a_gap_in_the_last_days_leaves_today_alone() -> None:
    forecast, actual = days(40, grey_spells)
    for n in range(1, 6):
        day = TODAY - timedelta(days=n)
        del forecast[day], actual[day]

    sky = Sky.none().learned_from(forecast, actual, TODAY)

    assert sky.factor(TODAY) == 1.0


def test_the_factor_stays_bounded() -> None:
    sky = Sky.none().learned_from(
        *days(40, lambda n: 0.0 if n <= 5 else grey_spells(n)), TODAY
    )

    for ahead in range(3):
        assert LIMITS[0] <= sky.factor(TODAY + timedelta(days=ahead)) <= LIMITS[1]


@pytest.mark.parametrize("ahead", (-1, 2, 5))
def test_days_it_has_not_learned_are_left_alone(ahead: int) -> None:
    sky = Sky.none().learned_from(*days(40, grey_spells), TODAY)

    assert sky.factor(TODAY + timedelta(days=ahead)) == 1.0


def test_only_today_and_tomorrow_change_in_the_forecast() -> None:
    later = TODAY + timedelta(days=2)
    forecast = sunny(TODAY, TODAY + timedelta(days=1), later)
    sky = Sky.none().learned_from(*days(40, grey_spells), TODAY)

    corrected = sky.apply(forecast, TZ)

    for day in (TODAY, TODAY + timedelta(days=1)):
        assert sum(corrected.hourly(day, TZ)) < sum(forecast.hourly(day, TZ))
    assert corrected.hourly(later, TZ) == forecast.hourly(later, TZ)


def test_nothing_learned_changes_nothing() -> None:
    forecast = sunny(TODAY)

    assert Sky.none().apply(forecast, TZ) == forecast
    assert not Sky.none().as_dict()["active"]


def watched(
    made_share: float,
    until_hour: int = 11,
    *,
    capped: bool = False,
    before: Sky | None = None,
) -> Sky:
    """Readings of the solar counter every five minutes over the hour before
    *until_hour*, the panels making *made_share* of the forecast."""
    forecast = sunny(TODAY)
    start = at(TODAY, until_hour - 1)
    sky, counter = before or Sky.none(), 100.0
    for step in range(13):
        now = start + timedelta(minutes=5 * step)
        if step:
            counter += made_share * forecast.energy(now - timedelta(minutes=5), now)
        sky = sky.observe(now, counter, forecast, TZ, capped=capped)
    return sky


def test_a_foggy_hour_lowers_the_rest_of_today_then_eases_back() -> None:
    forecast = sunny(TODAY, TODAY + timedelta(days=1))
    now = at(TODAY, 11)

    corrected = watched(0.3).apply(forecast, TZ)

    assert corrected.energy(now, at(TODAY, 13)) < 0.6 * forecast.energy(
        now, at(TODAY, 13)
    )
    late = at(TODAY, 17, 30)
    assert corrected.kw_at(late) == pytest.approx(forecast.kw_at(late))
    assert corrected.energy(at(TODAY, 6), now) == pytest.approx(
        forecast.energy(at(TODAY, 6), now)
    )
    tomorrow = TODAY + timedelta(days=1)
    assert corrected.hourly(tomorrow, TZ) == forecast.hourly(tomorrow, TZ)


@pytest.mark.parametrize("share", (0.8, 1.0, 1.6))
def test_an_hour_near_or_above_its_forecast_changes_nothing(share: float) -> None:
    forecast = sunny(TODAY)

    assert watched(share).apply(forecast, TZ) == forecast


def test_once_the_panels_can_tell_the_last_days_no_longer_lower_today() -> None:
    forecast = sunny(TODAY, TODAY + timedelta(days=1))
    grey = Sky.none().learned_from(*days(40, grey_spells), TODAY)

    corrected = watched(1.0, before=grey).apply(forecast, TZ)

    now, midnight = at(TODAY, 11), at(TODAY + timedelta(days=1), 0)
    assert corrected.energy(now, midnight) == pytest.approx(
        forecast.energy(now, midnight)
    )
    assert corrected.energy(at(TODAY, 0), now) < forecast.energy(at(TODAY, 0), now)
    tomorrow = TODAY + timedelta(days=1)
    assert sum(corrected.hourly(tomorrow, TZ)) < sum(forecast.hourly(tomorrow, TZ))


def test_the_same_fog_is_not_lowered_twice() -> None:
    forecast = sunny(TODAY)
    grey = Sky.none().learned_from(*days(40, grey_spells), TODAY)
    now, midnight = at(TODAY, 11), at(TODAY + timedelta(days=1), 0)

    both = watched(0.3, before=grey).apply(forecast, TZ)

    assert both.energy(now, midnight) == pytest.approx(
        watched(0.3).apply(forecast, TZ).energy(now, midnight)
    )


def test_the_handover_stays_for_the_day_and_ends_with_it() -> None:
    forecast = sunny(TODAY, TODAY + timedelta(days=1))
    sky = watched(1.0, before=Sky.none().learned_from(*days(40, grey_spells), TODAY))

    dusk = sky.observe(at(TODAY, 22), 200.0, forecast, TZ)
    next_day = dusk.observe(at(TODAY + timedelta(days=1), 1), 200.0, forecast, TZ)

    assert dusk.handover == sky.handover is not None
    assert next_day.handover is None


def test_started_after_sunset_the_day_keeps_its_forecast() -> None:
    forecast = sunny(TODAY, TODAY + timedelta(days=1))
    grey = Sky.none().learned_from(*days(40, grey_spells), TODAY)
    ran_all_day = watched(1.0, before=grey)
    noon, evening = at(TODAY, 12), at(TODAY, 22)

    restarted = grey.observe(evening, 200.0, forecast, TZ)
    by_noon = grey.observe(noon, None, forecast, TZ)

    assert restarted.handover == ran_all_day.handover
    assert by_noon.handover is None


def test_output_held_at_the_feed_in_cap_is_not_read_as_fog() -> None:
    forecast = sunny(TODAY)

    assert watched(0.3, capped=True).apply(forecast, TZ) == forecast


def test_the_nowcast_never_drops_below_its_floor() -> None:
    forecast = sunny(TODAY)
    now = at(TODAY, 11)

    corrected = watched(0.0).apply(forecast, TZ)

    assert corrected.kw_at(now) >= FLOOR * forecast.kw_at(now) - 1e-9


def test_before_sunrise_there_is_too_little_light_to_judge() -> None:
    assert not watched(0.0, until_hour=6).nowcast.active


def test_a_stale_reading_stands_the_nowcast_down() -> None:
    forecast = sunny(TODAY)
    sky = watched(0.3)

    later = sky.observe(at(TODAY, 11, 30), None, forecast, TZ)

    assert not later.nowcast.active


def test_a_counter_that_goes_back_starts_again() -> None:
    forecast = sunny(TODAY)
    sky = watched(0.3)

    reset = sky.observe(at(TODAY, 11, 5), 0.0, forecast, TZ)

    assert reset.seen == ((at(TODAY, 11, 5), 0.0),)
    assert not reset.nowcast.active


def test_the_reason_says_which_correction_is_at_work() -> None:
    tomorrow = TODAY + timedelta(days=1)
    grey = Sky.none().learned_from(*days(40, grey_spells), TODAY)
    foggy = watched(0.3)

    assert Sky.none().reason(TODAY, TZ) == "none"
    assert grey.reason(TODAY, TZ) == "grey spell"
    assert foggy.reason(TODAY, TZ) == "fog now"
    assert foggy.reason(tomorrow, TZ) == "none"
    both = watched(0.3, before=grey)
    assert both.reason(TODAY, TZ) == "fog now"
    assert both.reason(tomorrow, TZ) == "grey spell"
