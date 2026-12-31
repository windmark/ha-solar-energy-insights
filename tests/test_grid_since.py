"""Since when the house has been on the grid tonight."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.core import HomeAssistant
from homeassistant.helpers.sun import get_astral_event_date

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.coordinator import InsightsCoordinator
from custom_components.solar_energy_insights.core.live import stopped_at
from tests.common import (
    DAY,
    ENTITIES,
    local,
    recent,
    record_house,
    set_states,
    setup_entry,
)
from tests.test_answers import evening_load

MODULE = "custom_components.solar_energy_insights.coordinator"
BMS = "binary_sensor.bms_connected"
COUNTER = "sensor.battery_discharged"


def test_the_battery_stopped_when_it_last_gave_anything() -> None:
    at = datetime(2026, 12, 31, 4, 30, tzinfo=UTC)
    given = {at + timedelta(minutes=5 * k): 0.03 if k < 2 else 0.0 for k in range(9)}
    assert stopped_at(given) == at + timedelta(minutes=10)
    assert stopped_at({at: 0.0}) is None
    assert stopped_at({}) is None


def given(until: datetime, kwh: float = 0.03) -> list[dict[str, float]]:
    """The battery gave *kwh* in each slot until then, and nothing for the
    hour after."""
    slot = timedelta(minutes=5)
    return [
        {"start": (until + slot * k).timestamp(), "change": kwh if k < 0 else 0.0}
        for k in range(-24, 12)
    ]


@pytest.fixture
def slots() -> Iterator[list[dict[str, float]]]:
    """The discharge counter's five-minute statistics."""
    rows: list[dict[str, float]] = []

    def statistics(*args: Any) -> Any:
        if args[3] != {COUNTER}:
            return statistics_during_period(*args)
        return {COUNTER: rows} if rows else {}

    with patch(f"{MODULE}.statistics_during_period", statistics):
        yield rows


OPTIONS = {
    const.CONF_BATTERY_DISCHARGED_ENERGY: COUNTER,
    const.CONF_BATTERY_CONNECTED: BMS,
}


async def start(
    home: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    at: datetime,
    *,
    soc: float,
    reserve: float = 10,
    bms: str = "on",
) -> InsightsCoordinator:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(at)
    set_states(home, soc=soc, reserve=reserve)
    home.states.async_set(BMS, bms)
    entry = await setup_entry(home, OPTIONS)
    coordinator: InsightsCoordinator = entry.runtime_data
    return coordinator


@pytest.mark.parametrize(
    ("soc", "reserve", "bms"),
    (
        # At the reserve, first still connected, later let go of.
        (10, 10, "on"),
        (10, 10, "off"),
        # Emptied to nothing, still connected.
        (0, 0, "on"),
        # Reads 0 % while asleep at its reserve.
        (0, 10, "off"),
        # The reserve was raised above what it holds.
        (40, 50, "on"),
    ),
)
async def test_an_empty_battery_says_since_when(
    home: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    slots: list[dict[str, float]],
    soc: float,
    reserve: float,
    bms: str,
) -> None:
    stopped = local(DAY, 22)
    slots += given(stopped)
    coordinator = await start(
        home, freezer, local(DAY, 23, 30), soc=soc, reserve=reserve, bms=bms
    )
    assert coordinator.grid_since == stopped


async def test_a_battery_out_of_reach_says_since_when(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, slots: list[dict[str, float]]
) -> None:
    slots += given(local(DAY, 22))
    coordinator = await start(home, freezer, local(DAY, 22, 1), soc=60)
    assert coordinator.grid_since is None
    home.states.async_set(BMS, "off")
    await coordinator.async_refresh()
    freezer.tick(timedelta(minutes=5))
    await coordinator.async_refresh()
    assert coordinator.grid_since == local(DAY, 22)


async def test_a_battery_that_stops_just_above_its_reserve(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, slots: list[dict[str, float]]
) -> None:
    slots += given(local(DAY, 22))
    coordinator = await start(home, freezer, local(DAY, 22, 1), soc=11)
    home.states.async_set(
        ENTITIES[const.CONF_GRID_POWER], "350", {"unit_of_measurement": "W"}
    )
    await coordinator.async_refresh()
    assert coordinator.grid_since is None
    freezer.tick(timedelta(minutes=16))
    await coordinator.async_refresh()
    assert coordinator.grid_since == local(DAY, 22)


async def test_empty_before_the_night_it_is_since_sunset(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, slots: list[dict[str, float]]
) -> None:
    slots += given(local(DAY, 9))
    coordinator = await start(home, freezer, local(DAY, 23, 30), soc=10)
    dusk = get_astral_event_date(home, "sunset", DAY)
    assert coordinator.grid_since == dusk
    # After midnight it is still last evening's.
    freezer.move_to(local(DAY + timedelta(days=1), 2))
    slots[:] = given(local(DAY, 9), kwh=0.0)
    await coordinator.async_refresh()
    assert coordinator.grid_since == dusk


async def test_without_its_statistics_no_time_is_claimed(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, slots: list[dict[str, float]]
) -> None:
    coordinator = await start(home, freezer, local(DAY, 23, 30), soc=10)
    assert slots == []
    assert coordinator.grid_since is None


async def test_charged_again_it_is_no_longer_on_the_grid(
    home: HomeAssistant, freezer: FrozenDateTimeFactory, slots: list[dict[str, float]]
) -> None:
    slots += given(local(DAY, 22))
    coordinator = await start(home, freezer, local(DAY, 23, 30), soc=10)
    assert coordinator.grid_since is not None
    set_states(home, soc=90, reserve=10)
    freezer.tick(timedelta(minutes=5))
    await coordinator.async_refresh()
    assert coordinator.grid_since is None
