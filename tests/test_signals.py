"""Signals on trial and the updates of today's forecast are recorded hourly."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.diagnostics import (
    async_get_config_entry_diagnostics,
)
from custom_components.solar_energy_insights.signals import (
    KEEP_DAYS,
    SignalLog,
    value_of,
)
from tests.common import (
    DAY,
    local,
    open_page,
    recent,
    record_house,
    set_states,
    setup_entry,
)
from tests.test_answers import evening_load

LIGHT = "sensor.light"


@pytest.mark.parametrize(
    ("entity_id", "text", "attributes", "value"),
    (
        ("sensor.light", "12.5", {}, 12.5),
        ("sensor.light", "unavailable", {}, None),
        ("sensor.light", "nan", {}, None),
        ("binary_sensor.door", "on", {}, 1.0),
        ("person.someone", "not_home", {}, 0.0),
        ("person.someone", "Work", {}, None),
        ("weather.home", "cloudy", {"cloud_coverage": 85}, 85.0),
        ("weather.home", "cloudy", {}, None),
        (
            "sensor.done",
            "2026-06-10T11:30:00+00:00",
            {"device_class": "timestamp"},
            1.5,
        ),
        (
            "sensor.done",
            "2026-06-10T08:00:00+00:00",
            {"device_class": "timestamp"},
            0.0,
        ),
    ),
)
async def test_a_signal_is_read_as_a_number(
    home: HomeAssistant,
    entity_id: str,
    text: str,
    attributes: dict[str, Any],
    value: float | None,
) -> None:
    home.states.async_set(entity_id, text, attributes)
    now = dt_util.parse_datetime("2026-06-10T10:00:00+00:00")
    assert now is not None

    assert value_of(home.states.get(entity_id), now) == value


async def test_each_hour_and_forecast_is_kept_once(
    home: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Any],
) -> None:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 10, 2))
    set_states(home, peak_kw=8)
    home.states.async_set(LIGHT, "100")
    home.states.async_set("weather.home", "cloudy", {"cloud_coverage": 80})
    home.states.async_set("zone.home", "2")
    entry = await setup_entry(home, {const.CONF_SIGNALS: [LIGHT]})
    log = entry.runtime_data.signals.log
    day = DAY.isoformat()

    for minutes, light, peak in ((5, "200", 8), (60, "300", 6)):
        freezer.tick(timedelta(minutes=minutes))
        home.states.async_set(LIGHT, light)
        set_states(home, peak_kw=peak)
        async_fire_time_changed(home)
        await home.async_block_till_done(wait_background_tasks=True)

    assert log.signals[LIGHT][day][10:12] == [100.0, 300.0]
    assert log.signals["weather.home"][day][10:12] == [80.0, 80.0]
    assert "zone.home" in log.signals
    assert len(log.updates[day]) == 2
    first, second = log.updates[day]
    assert sum(second[1]) < sum(first[1])
    assert second[2] < sum(second[1]) < second[3]
    found = await async_get_config_entry_diagnostics(home, entry)
    assert found["signals"]["hours"][LIGHT] == 2
    assert found["signals"]["forecast_updates"] == 2

    # Kept across a restart, and removed with the entry.
    key = f"{const.DOMAIN}.{entry.entry_id}.signals"
    await home.config_entries.async_unload(entry.entry_id)
    assert hass_storage[key]["data"]["signals"][LIGHT][day][11] == 300.0
    await home.config_entries.async_remove(entry.entry_id)
    await home.async_block_till_done()
    assert key not in hass_storage


def test_old_days_are_dropped() -> None:
    log = SignalLog()
    now = local(DAY, 10)
    log.note(LIGHT, now - timedelta(days=KEEP_DAYS + 1), 1.0)
    log.note("sensor.other", now, 1.0)

    log.prune(now.date())

    assert list(log.signals) == ["sensor.other"]


async def test_signals_are_chosen_in_the_settings(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)

    form = await open_page(home, entry, "forecast")
    await home.config_entries.options.async_configure(
        form["flow_id"],
        {const.CONF_SOLAR_FROM: 1.0, const.CONF_SIGNALS: [LIGHT]},
    )
    await home.async_block_till_done()

    assert entry.options[const.CONF_SIGNALS] == [LIGHT]
