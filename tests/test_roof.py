"""The roof check in Home Assistant: read, told once, and taken back."""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime, timedelta
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.components.recorder.models import StatisticData, StatisticMetaData
from homeassistant.components.recorder.statistics import (
    StatisticMeanType,
    async_import_statistics,
)
from homeassistant.core import Event, HomeAssistant
from homeassistant.helpers import issue_registry as ir
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.coordinator import InsightsCoordinator
from custom_components.solar_energy_insights.dashboard import (
    COMPARISONS,
    MATCHED_STRINGS,
    string_panel_w_key,
    string_panels_key,
)
from custom_components.solar_energy_insights.discovery import (
    string_power_key,
    string_voltage_key,
)
from tests.common import DAY, local, recent, record_house, set_states, setup_entry
from tests.test_answers import evening_load

BMS = "binary_sensor.bms_connected"
CODES = "sensor.fault_codes"
SUN = "sensor.solar_power"
ATTENTION = "binary_sensor.solar_energy_insights_needs_attention"
PANELS = {1: 11, 2: 8}
OPTIONS: dict[str, Any] = {
    **{string_power_key(n): f"sensor.pv{n}_power" for n in PANELS},
    **{string_voltage_key(n): f"sensor.pv{n}_voltage" for n in PANELS},
    **{string_panels_key(n): p for n, p in PANELS.items()},
    **{string_panel_w_key(n): 460 for n in PANELS},
    COMPARISONS: {MATCHED_STRINGS: ["1", "2"]},
    const.CONF_BATTERY_CONNECTED: BMS,
    const.CONF_FAULT_CODES: CODES,
    const.CONF_SOLAR_POWER: SUN,
}


async def record(
    home: HomeAssistant,
    days: list[date],
    share: Callable[[int, datetime], float] = lambda _n, _t: 1.0,
    until: int = 24,
) -> None:
    """Both strings over whole days, sun from 7 to 18; *share* of the usual
    power and voltage."""
    for n, panels in PANELS.items():
        for what, unit, of in (
            ("power", "kW", 0.3 * panels * 0.46),
            ("voltage", "V", 32.0 * panels),
        ):
            rows = []
            for day in days:
                for hour in range(until if day == days[-1] else 24):
                    at = local(day, hour)
                    value = of * share(n, at) if 7 <= hour < 18 else 0.0
                    rows.append(
                        StatisticData(start=at, mean=value, min=value, max=value)
                    )
            async_import_statistics(
                home,
                StatisticMetaData(
                    has_mean=True,
                    has_sum=False,
                    mean_type=StatisticMeanType.ARITHMETIC,
                    name=None,
                    source="recorder",
                    statistic_id=f"sensor.pv{n}_{what}",
                    unit_class=what,
                    unit_of_measurement=unit,
                ),
                rows,
            )
    await async_wait_recording_done(home)


def listen(home: HomeAssistant) -> list[tuple[str, str]]:
    heard: list[tuple[str, str]] = []

    def on(event: Event) -> None:
        heard.append((event.data["state"], event.data["key"]))

    home.bus.async_listen(const.EVENT_ALERT, on)
    return heard


def issues(home: HomeAssistant) -> list[str]:
    return [
        str((i.translation_placeholders or {})["title"])
        for i in ir.async_get(home).issues.values()
        if i.translation_key == "alert"
    ]


async def start(home: HomeAssistant) -> InsightsCoordinator:
    set_states(home, soc=60, reserve=10)
    home.states.async_set(BMS, "on")
    home.states.async_set(CODES, "none")
    home.states.async_set(SUN, "2000", {"unit_of_measurement": "W"})
    entry = await setup_entry(home, OPTIONS)
    coordinator: InsightsCoordinator = entry.runtime_data
    return coordinator


async def test_a_healthy_roof_is_quiet(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(20), evening_load)
    await record(home, [*recent(30), DAY], until=12)
    freezer.move_to(local(DAY, 12, 6))
    heard = listen(home)

    coordinator = await start(home)

    assert heard == []
    assert issues(home) == []
    state = home.states.get(ATTENTION)
    assert state is not None
    assert (state.state, state.attributes["alerts"]) == ("off", [])
    said = coordinator.roof.as_dict()
    assert [s["life"] for s in said["strings"]] == ["working", "working"]
    assert said["strings"][0]["drift"]["off_pct"] == 0
    assert said["alerts"] == []


async def test_the_card_gets_it_over_the_websocket(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await start(home)
    client = await hass_ws_client(home)
    await client.send_json_auto_id({"type": f"{const.DOMAIN}/roof"})
    said = (await client.receive_json())["result"]
    assert [s["name"] for s in said["strings"]] == ["PV1", "PV2"]
    assert said["read_until"] is None


async def test_a_dead_string_is_told_once_and_taken_back(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(20), evening_load)
    gone = local(DAY, 9)
    await record(
        home,
        [*recent(30), DAY],
        lambda n, t: 0.0 if n == 2 and t >= gone else 1.0,
        until=12,
    )
    freezer.move_to(local(DAY, 12, 6))
    heard = listen(home)

    coordinator = await start(home)
    await coordinator.async_refresh()
    await home.async_block_till_done()

    assert heard == [("on", "string_dead_2")]
    assert issues(home) == ["PV2 makes no power"]
    state = home.states.get(ATTENTION)
    assert state is not None
    assert state.state == "on"
    assert "DC switch" in state.attributes["alerts"][0]["action"]

    # A restart doesn't tell it again.
    await home.config_entries.async_reload(coordinator.config_entry.entry_id)
    await home.async_block_till_done()
    assert heard == [("on", "string_dead_2")]

    # Switched on again.
    coordinator = coordinator.config_entry.runtime_data
    hours = coordinator.roof.hours
    hours[local(DAY, 12)] = hours[local(DAY - timedelta(days=1), 12)]
    freezer.move_to(local(DAY, 13, 6))
    await coordinator.async_refresh()
    await home.async_block_till_done()
    assert heard[-1] == ("off", "string_dead_2")
    assert issues(home) == []


async def test_a_lost_voltage_holds_on_to_the_usual(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(20), evening_load)
    failed = local(DAY - timedelta(days=4), 0)
    await record(home, recent(30), lambda n, t: 0.96 if n == 2 and t >= failed else 1.0)
    freezer.move_to(local(DAY, 8))
    heard = listen(home)

    coordinator = await start(home)

    assert heard == [("on", "string_volts_2")]
    held = coordinator.memory.memory.usual_volts
    assert list(held) == ["2/1"]
    assert abs(held["2/1"] - 8 / 11) < 1e-3


async def test_a_battery_away_in_the_sun(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 11))
    heard = listen(home)
    coordinator = await start(home)

    async def after(**delta: float) -> None:
        freezer.tick(timedelta(**delta))
        await coordinator.async_refresh()
        await home.async_block_till_done()

    home.states.async_set(BMS, "off")
    await after(minutes=5)
    assert heard == []
    await after(minutes=70)
    assert heard == [("on", "battery_away")]
    # Clouds don't bring it back.
    home.states.async_set(SUN, "0", {"unit_of_measurement": "W"})
    await after(minutes=5)
    assert len(heard) == 1
    home.states.async_set(BMS, "on")
    await after(minutes=5)
    assert heard[-1] == ("off", "battery_away")
    # Gone again the same day: the same trouble, not told twice.
    home.states.async_set(BMS, "off")
    home.states.async_set(SUN, "2000", {"unit_of_measurement": "W"})
    await after(minutes=5)
    await after(minutes=70)
    assert len(heard) == 2
    assert issues(home) == ["The battery hasn't come back"]


async def test_the_grid_voltage_stops_the_inverter(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 12))
    heard = listen(home)
    coordinator = await start(home)
    home.states.async_set(CODES, "102")
    home.states.async_set(SUN, "0", {"unit_of_measurement": "W"})
    for day in range(2):
        for _ in range(8):
            freezer.tick(timedelta(minutes=5))
            await coordinator.async_refresh()
        await home.async_block_till_done()
        if day == 0:
            assert heard == []
            freezer.move_to(local(DAY + timedelta(days=1), 12))

    lost = coordinator.memory.memory.grid_stops
    assert len(lost) == 2
    assert min(lost.values()) > 1
    assert heard == [("on", "grid_voltage")]
