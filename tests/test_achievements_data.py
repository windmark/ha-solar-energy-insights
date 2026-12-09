"""Achievements read counters as they really are: with jumps, and optional extras."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import Event, HomeAssistant
from pytest_homeassistant_custom_component.common import async_fire_time_changed
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.achievements import FACTS_VERSION
from tests.common import (
    DAY,
    local,
    recent,
    record_energy,
    set_states,
    setup_entry,
)
from tests.test_achievements import (
    EXPORT,
    IMPORT,
    ON,
    SOLAR,
    bought,
    history,
    sold,
    sun,
)

DAYS = recent(40)
FIRST = DAYS[0]


def jumps_on_first_hour(rate):
    """A counter that first reported 0, then its lifetime total: the recorder
    sees one enormous hour."""

    def kwh(day: date, hour: int) -> float:
        return 11_671.0 if (day, hour) == (FIRST, 0) else rate(day, hour)

    return kwh


async def room(home: HomeAssistant, ws: WebSocketGenerator) -> dict[str, Any]:
    client = await ws(home)
    await client.send_json_auto_id({"type": f"{const.DOMAIN}/achievements"})
    reply = await client.receive_json()
    assert reply["success"], reply
    result: dict[str, Any] = reply["result"]
    return result


async def test_a_meter_total_read_as_one_hour_breaks_no_record(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await history(home, DAYS[:0])
    from tests.common import record_battery, record_house
    from tests.test_answers import draining, evening_load

    await record_house(home, DAYS, evening_load)
    await record_battery(home, DAYS, draining)
    await record_energy(home, SOLAR, DAYS, jumps_on_first_hour(sun))
    await record_energy(home, IMPORT, DAYS, bought)
    await record_energy(home, EXPORT, DAYS, jumps_on_first_hour(sold))
    set_states(home)
    await setup_entry(home, ON)

    r = await room(home, hass_ws_client)

    records = {x["id"]: x for x in r["records"]}
    assert records["best_day"]["value"] < 50
    assert records["export"]["value"] < 50
    # Nothing is learned from the jump: without Solcast's sites, the array's
    # size is simply unknown.
    assert r["profile"]["kwp"] is None


async def test_stored_facts_from_an_older_version_are_rebuilt_quietly(
    home: HomeAssistant,
) -> None:
    await history(home, DAYS)
    set_states(home)
    entry = await setup_entry(home, ON)
    memory = entry.runtime_data.memory.memory
    # Facts saved by an older version, with a day that is wrong, a day the
    # recorder no longer has, and what memory has forgotten after 90 days.
    memory.facts_version = FACTS_VERSION - 1
    first = memory.facts[FIRST.isoformat()]
    first["solar_kwh"] = 11_671.0
    first["forecast_kwh"] = 9.5
    first["said_outlook"] = "lasts"
    long_ago = {"day": "2024-03-01", "house_kwh": 9.0, "solar_kwh": 4.0}
    memory.facts["2024-03-01"] = dict(long_ago)
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    await entry.runtime_data.async_refresh_history()

    assert memory.facts_version == FACTS_VERSION
    rebuilt = memory.facts[FIRST.isoformat()]
    assert rebuilt["solar_kwh"] < 50
    assert rebuilt["forecast_kwh"] == 9.5
    assert rebuilt["said_outlook"] == "lasts"
    assert memory.facts["2024-03-01"] == long_ago
    assert events == []


async def test_each_new_day_rebuilds_only_the_last_few_days(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    """Older days keep what they were built with, such as the five-minute
    time the battery filled, which the recorder no longer has."""
    await history(home, DAYS)
    set_states(home)
    entry = await setup_entry(home, ON)
    memory = entry.runtime_data.memory.memory
    older = (DAY - timedelta(days=10)).isoformat()
    recent_day = (DAY - timedelta(days=2)).isoformat()
    memory.facts[older]["full_at"] = local(DAY - timedelta(days=10), 11, 35).isoformat()
    memory.facts[recent_day]["house_kwh"] = 0.0

    # The next day's own history read rebuilds them, as it does at home. Reading
    # again by hand on top of it put two recorder reads on the test database's
    # one connection at once, which now and then left it held for good.
    freezer.move_to(local(DAY + timedelta(days=1), 0, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    assert memory.facts[older]["full_at"].startswith(
        (DAY - timedelta(days=10)).isoformat() + "T11:35"
    )
    assert memory.facts[recent_day]["house_kwh"] > 0


async def test_a_counter_added_later_fills_in_its_whole_history_quietly(
    home: HomeAssistant,
) -> None:
    await history(home, DAYS)
    set_states(home)
    without_solar = {k: v for k, v in ON.items() if k != const.CONF_SOLAR_ENERGY}
    entry = await setup_entry(home, without_solar)
    assert "solar_kwh" not in entry.runtime_data.memory.memory.facts[FIRST.isoformat()]
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    home.config_entries.async_update_entry(entry, options=ON)
    await home.async_block_till_done(wait_background_tasks=True)

    facts = entry.runtime_data.memory.memory.facts
    assert facts[FIRST.isoformat()]["solar_kwh"] > 0
    assert events == []


async def test_load_spikes_are_learned_and_allowed(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """A battery that always has plenty, and an inverter letting 3 % of each
    hour's use through from the grid as loads switch on: the share is learned,
    shown, and those hours count as off the grid."""
    from tests.common import record_battery, record_house
    from tests.test_answers import evening_load

    await record_house(home, DAYS, evening_load)
    await record_battery(home, DAYS, lambda _hour: 70.0)
    await record_energy(home, SOLAR, DAYS, sun)
    await record_energy(
        home, IMPORT, DAYS, lambda _day, hour: 0.03 * evening_load(hour)
    )
    await record_energy(home, EXPORT, DAYS, sold)
    set_states(home)
    await setup_entry(home, ON)

    share = home.states.get(
        "sensor.solar_energy_insights_grid_share_during_load_spikes"
    )
    assert share is not None
    assert float(share.state) == pytest.approx(3.1, abs=0.15)
    assert share.attributes["learned"] is True
    r = await room(home, hass_ws_client)
    records = {x["id"]: x for x in r["records"]}
    # Every hour only spikes' share: one stretch through all the days.
    assert records["offgrid"]["value"] > 24 * 30
    assert r["last_week"]["nights"] >= 0
    assert isinstance(r["yesterday"], list)
