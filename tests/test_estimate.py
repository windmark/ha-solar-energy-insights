"""The learned estimate in Home Assistant: from the recorder and the saved
mornings to the sensors, and through a restart."""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.core.snapshot import from_snapshot
from custom_components.solar_energy_insights.diagnostics import (
    async_get_config_entry_diagnostics,
)
from tests.common import (
    DAY,
    local,
    recent,
    record_energy,
    record_house,
    set_states,
    setup_entry,
    solcast_periods,
    state,
)
from tests.test_answers import evening_load

PREFIX = "solar_energy_insights_"
SOLAR = "sensor.solar_total"
TODAY = "sensor.solar_today"
CHARGED = "sensor.charged"
DISCHARGED = "sensor.discharged"
OPTIONS = {
    const.CONF_SOLAR_ENERGY: SOLAR,
    const.CONF_SOLAR_TODAY: TODAY,
    const.CONF_BATTERY_CHARGED_ENERGY: CHARGED,
    const.CONF_BATTERY_DISCHARGED_ENERGY: DISCHARGED,
}
PEAK_KW = 8.0
DAYS = 25


def share(day: date) -> float:
    """Every third day is dull all day."""
    return 0.4 if day.toordinal() % 3 == 0 else 1.0


def forecast_kwh(day: date, hour: int) -> float:
    return sum(
        p["pv_estimate"] / 2
        for p in solcast_periods(day, PEAK_KW)
        if dt_util.as_local(p["period_start"]).hour == hour
    )


async def past_days(home: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    days = recent(DAYS)
    await record_house(home, days, evening_load)
    await record_energy(home, SOLAR, days, lambda d, h: forecast_kwh(d, h) * share(d))
    # The mornings' forecasts, as kept by an earlier run.
    hass_storage[f"{const.DOMAIN}.test"] = {
        "version": 1,
        "key": f"{const.DOMAIN}.test",
        "data": {
            "forecasts": {
                d.isoformat(): [
                    [
                        p["period_start"].isoformat(),
                        p["pv_estimate"],
                        p["pv_estimate10"],
                        p["pv_estimate90"],
                    ]
                    for p in solcast_periods(d, PEAK_KW)
                ]
                for d in days
            }
        },
    }


def counters(home: HomeAssistant, solar: float, charged: float) -> None:
    for entity_id, kwh in (
        (SOLAR, 1000 + solar),
        (TODAY, solar),
        (CHARGED, 500 + charged),
        (DISCHARGED, 400.0),
    ):
        home.states.async_set(
            entity_id, str(round(kwh, 3)), {"unit_of_measurement": "kWh"}
        )


async def a_dull_morning(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, until: int
) -> None:
    """The counters from 08:00, at 40 % of the forecast and with the battery
    charging at 0.6 kW, recorded as they go."""
    made = 0.0
    for k in range((until - 8) * 6 + 1):
        now = local(DAY, 8) + timedelta(minutes=10 * k)
        freezer.move_to(now)
        counters(home, made, 0.1 * k)
        await home.async_block_till_done()
        made += 0.4 * forecast_kwh(DAY, dt_util.as_local(now).hour) / 6
    await async_wait_recording_done(home)


async def test_a_restart_at_noon_still_knows_what_the_morning_did(
    home: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    await past_days(home, hass_storage)
    set_states(home, soc=40, peak_kw=PEAK_KW)
    await a_dull_morning(home, freezer, until=13)
    set_states(home, soc=40, peak_kw=PEAK_KW)

    entry = await setup_entry(home, OPTIONS, entry_id="test")

    coordinator = entry.runtime_data
    learned = coordinator.sky.learned
    assert learned is not None
    assert learned.sun_ready
    assert learned.use_ready
    assert coordinator.sky.follows
    assert coordinator.charging_kw == 0.6
    # Dull days here stay dull, so the afternoon is lowered by far.
    forecast = home.states.get(f"sensor.{PREFIX}solar_forecast_today")
    assert forecast is not None
    left = sum(forecast_kwh(DAY, h) for h in range(13, 24))
    assert float(forecast.attributes["remaining_kwh"]) < 0.65 * left
    assert "less sun now" in forecast.attributes["reason"]
    low, high = forecast.attributes["low_kwh"], forecast.attributes["high_kwh"]
    assert low <= float(forecast.state) <= high
    full = home.states.get(f"sensor.{PREFIX}battery_full_at")
    assert full is not None
    low, high = full.attributes["peak_range"]
    assert 39 <= low <= high <= 100
    assert 0 <= full.attributes["chance_full_pct"] <= 100
    assert state(home, f"sensor.{PREFIX}summary") == "day"

    # Diagnostics hold the moment whole: it replays to the same answer.
    download = await async_get_config_entry_diagnostics(home, entry)
    replayed = from_snapshot(download["replay"])
    assert replayed.expected is not None
    assert replayed.expected.use_kw is not None
    estimate = download["weather_correction"]["estimate"]
    assert estimate["sun_days"] >= 20
    assert estimate["next_hour_share"] < 0.7


async def test_the_words_hold_through_the_day(
    home: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    await past_days(home, hass_storage)
    freezer.move_to(local(DAY, 9))
    set_states(home, soc=40, peak_kw=PEAK_KW)
    counters(home, 1.0, 0.0)
    entry = await setup_entry(home, OPTIONS, entry_id="test")
    coordinator = entry.runtime_data

    for hour in (10, 14, 18, 22):
        freezer.move_to(local(DAY, hour) - timedelta(minutes=55))
        counters(home, float(hour), 0.0)
        await coordinator.async_refresh()
        freezer.move_to(local(DAY, hour))
        counters(home, hour + 1.0, 0.0)
        await coordinator.async_refresh()
        await home.async_block_till_done()
        assert coordinator.last_update_success, hour
        assert coordinator.plan.spread is not None, hour
        assert coordinator.charge_call is not None, hour
        # In the evening the house's usual use, but still with a range.
        assert (coordinator.last_inputs.expected.use_kw is None) == (hour > 21), hour
        assert state(home, f"sensor.{PREFIX}summary") not in ("unavailable", "unknown")


async def test_without_a_solar_counter_nothing_is_learned(home: HomeAssistant) -> None:
    await record_house(home, recent(DAYS), evening_load)
    set_states(home)

    entry = await setup_entry(home)

    coordinator = entry.runtime_data
    assert coordinator.sky.learned is None
    assert coordinator.plan.spread is None
    assert coordinator.charge_call is None
    full = home.states.get(f"sensor.{PREFIX}battery_full_at")
    assert full is not None
    assert "chance_full_pct" not in full.attributes
    assert math.isfinite(full.attributes["peak"])
