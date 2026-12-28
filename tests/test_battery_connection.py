"""A battery the inverter let go of: asleep at its reserve, or disconnected."""

from __future__ import annotations

from datetime import timedelta

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.coordinator import InsightsCoordinator
from custom_components.solar_energy_insights.summary import summary_for
from tests.common import DAY, local, recent, record_house, set_states, setup_entry
from tests.test_answers import evening_load

BMS = "binary_sensor.bms_connected"
CODES = "sensor.fault_codes"


async def said(home: HomeAssistant, coordinator: InsightsCoordinator) -> str:
    await coordinator.async_refresh()
    await home.async_block_till_done()
    summary = summary_for(coordinator)
    assert summary is not None
    return str(summary.rows[0].as_dict()["note"])


async def test_the_battery_goes_out_of_reach(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 23))
    set_states(home, soc=60, reserve=10)
    home.states.async_set(BMS, "on")
    entry = await setup_entry(home, {const.CONF_BATTERY_CONNECTED: BMS})
    coordinator = entry.runtime_data
    assert "left to use" in await said(home, coordinator)

    # A blip is not worth a word.
    home.states.async_set(BMS, "off")
    assert "left to use" in await said(home, coordinator)
    freezer.tick(timedelta(minutes=3))
    assert await said(home, coordinator) == "Disconnected"
    # It can't carry the night, whatever it holds.
    assert coordinator.plan is not None
    assert coordinator.plan.night is not None
    assert coordinator.plan.night.outlook == "grid"
    assert coordinator.battery(as_reported=True).floor_pct == 10

    # At the reserve it is only asleep.
    set_states(home, soc=10, reserve=10)
    assert await said(home, coordinator) == "Reserve reached, asleep"
    # The integration going away says nothing of the battery.
    set_states(home, soc=60, reserve=10)
    home.states.async_set(BMS, "unavailable")
    assert "left to use" in await said(home, coordinator)


async def test_a_morning_without_an_answer_is_only_waking_up(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """521, every morning from before sunrise until the sun wakes the battery."""
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 6))
    set_states(home, soc=10, reserve=10)
    home.states.async_set(BMS, "off")
    home.states.async_set(CODES, "521")
    entry = await setup_entry(
        home, {const.CONF_BATTERY_CONNECTED: BMS, const.CONF_FAULT_CODES: CODES}
    )
    coordinator = entry.runtime_data
    assert (await said(home, coordinator)).startswith("Asleep, ")

    # Still away in the early afternoon, it won't come by itself.
    freezer.move_to(local(DAY, 13))
    assert await said(home, coordinator) == "Disconnected"

    # The code alone will do, above the reserve; the battery's own switch says more.
    home.states.async_set(BMS, "on")
    set_states(home, soc=60, reserve=10)
    assert await said(home, coordinator) == "Disconnected"
    home.states.async_set(CODES, "583")
    assert await said(home, coordinator) == "Switched off"
    home.states.async_set(CODES, "256, 702")
    assert await said(home, coordinator) == "Battery too cold"
    home.states.async_set(CODES, "none")
    assert "Disconnected" not in await said(home, coordinator)


async def test_powerocean_fills_the_setting(home: HomeAssistant) -> None:
    set_states(home)
    bms = er.async_get(home).async_get_or_create(
        "binary_sensor", "ef_powerocean_tcpmodbus", "abc_bms_connected"
    )
    codes = er.async_get(home).async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_active_faults"
    )

    entry = await setup_entry(home)

    assert entry.options[const.CONF_BATTERY_CONNECTED] == bms.entity_id
    assert entry.options[const.CONF_FAULT_CODES] == codes.entity_id
