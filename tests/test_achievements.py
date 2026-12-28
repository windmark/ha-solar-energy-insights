"""Achievements in Home Assistant: switched on, the history is replayed, the
room is computed, and what is new is announced."""

from __future__ import annotations

import asyncio
from datetime import date, timedelta
from typing import Any

from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import Event, HomeAssistant
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import async_fire_time_changed
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.achievements import RULES_VERSION
from custom_components.solar_energy_insights.core.achievements.quests import Quest
from tests.common import (
    DAY,
    local,
    recent,
    record_battery,
    record_energy,
    record_house,
    set_states,
    setup_entry,
    state,
)
from tests.test_answers import draining, evening_load

PREFIX = "solar_energy_insights_"
SOLAR, IMPORT, EXPORT = (
    "sensor.solar_energy",
    "sensor.grid_import",
    "sensor.grid_export",
)
ON = {
    const.CONF_ACHIEVEMENTS: True,
    const.CONF_SOLAR_ENERGY: SOLAR,
    const.CONF_GRID_IMPORT_ENERGY: IMPORT,
    const.CONF_GRID_EXPORT_ENERGY: EXPORT,
}


def sun(day: date, hour: int) -> float:
    return (3.0 if day.toordinal() % 4 else 4.5) if 9 <= hour < 17 else 0.0


def bought(day: date, hour: int) -> float:
    return 0.3 if (hour < 6 and day.toordinal() % 3 == 0) else 0.0


def sold(_day: date, hour: int) -> float:
    return 1.0 if 12 <= hour < 15 else 0.0


async def history(home: HomeAssistant, days: list[date]) -> None:
    await record_house(home, days, evening_load)
    await record_battery(home, days, draining)
    await record_energy(home, SOLAR, days, sun)
    await record_energy(home, IMPORT, days, bought)
    await record_energy(home, EXPORT, days, sold)


async def test_switched_on_the_history_is_replayed_quietly(home: HomeAssistant) -> None:
    await history(home, recent(40))
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)
    set_states(home)

    entry = await setup_entry(home, ON)

    assert len(entry.runtime_data.memory.memory.facts) >= 39
    assert int(state(home, f"sensor.{PREFIX}solar_level")) >= 1
    assert state(home, f"sensor.{PREFIX}solar_rank") in (
        "bronze",
        "silver",
        "gold",
        "platinum",
        "diamond",
    )
    nights = home.states.get(f"sensor.{PREFIX}streak_grid_free_nights")
    assert nights is not None
    assert int(nights.state) >= 0
    # Everything replayed was already earned: nothing is announced.
    assert events == []


async def test_new_rules_are_taken_as_they_stand_without_announcing(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    set_states(home)
    entry = await setup_entry(home, ON)
    achievements = entry.runtime_data.achievements
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)
    # As a version before ladders left it: no tier earned yet.
    achievements.memory.announced = {"level": 1, "tiers": {}, "records": {}}

    # The room is computed again with the next day.
    freezer.move_to(local(DAY + timedelta(days=1), 0, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    assert events == []
    assert achievements.memory.announced["rules"] == RULES_VERSION


async def test_switched_off_there_is_no_game(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await record_house(home, recent(14), evening_load)
    set_states(home)
    await setup_entry(home)
    client = await hass_ws_client(home)

    await client.send_json_auto_id({"type": f"{const.DOMAIN}/achievements"})
    reply = await client.receive_json()

    assert home.states.get(f"sensor.{PREFIX}solar_level") is None
    assert not reply["success"]
    assert reply["error"]["code"] == "disabled"


async def test_switched_off_its_sensors_are_removed(home: HomeAssistant) -> None:
    await history(home, recent(40))
    set_states(home)
    entry = await setup_entry(home, ON)
    level = f"sensor.{PREFIX}solar_level"
    registry = er.async_get(home)
    assert registry.async_get(level) is not None

    home.config_entries.async_update_entry(
        entry, options={**entry.options, const.CONF_ACHIEVEMENTS: False}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert registry.async_get(level) is None
    assert home.states.get(level) is None
    assert registry.async_get(f"sensor.{PREFIX}summary") is not None


async def test_the_room_is_served_for_the_view(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await history(home, recent(40))
    set_states(home)
    await setup_entry(home, ON)
    client = await hass_ws_client(home)

    await client.send_json_auto_id({"type": f"{const.DOMAIN}/achievements"})
    room: dict[str, Any] = (await client.receive_json())["result"]

    assert {"battery", "solar", "grid"} <= set(room["profile"]["capabilities"])
    assert room["badges"]
    assert {r["id"] for r in room["records"]} >= {"best_day", "export", "thriftiest"}
    assert room["level"]["xp"] > 0
    assert room["months"]


async def test_a_new_record_is_announced_when_its_day_closes(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)
    set_states(home)
    entry = await setup_entry(home, ON)

    # Today becomes the sunniest day there has been, and then closes.
    await record_house(home, [DAY], evening_load)
    await record_battery(home, [DAY], draining)
    await record_energy(home, SOLAR, [DAY], lambda _d, h: 7.0 if 9 <= h < 17 else 0.0)
    await record_energy(home, IMPORT, [DAY], bought)
    await record_energy(home, EXPORT, [DAY], sold)
    freezer.move_to(local(DAY + timedelta(days=1), 0, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    records = [e.data for e in events if e.data["kind"] == "record"]
    assert any(r["record"] == "best_day" for r in records)
    assert all(e.data["title"] and e.data["message"] for e in events)
    assert all(e.data["explain"] for e in events)
    # Kept for the dashboard, with when it happened.
    shown = entry.runtime_data.achievements.view["moments"]
    assert sorted(m["title"] for m in shown) == sorted(e.data["title"] for e in events)
    assert all(m["at"] for m in shown)


async def test_a_record_moving_back_to_an_older_day_is_not_news(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    set_states(home)
    entry = await setup_entry(home, ON)
    announced = entry.runtime_data.achievements.memory.announced
    # As if a later day had held the record until a rebuild lowered it.
    later = (DAY - timedelta(days=1)).isoformat()
    assert announced["records"]["best_day"] < later
    announced["records"]["best_day"] = later
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    freezer.move_to(local(DAY + timedelta(days=1), 0, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    assert [e.data for e in events if e.data["kind"] == "record"] == []


async def test_last_nights_result_comes_the_same_morning(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    await record_battery(home, [DAY], draining)
    freezer.move_to(local(DAY, 0, 10))
    set_states(home)
    entry = await setup_entry(home, ON)
    facts = entry.runtime_data.memory.memory.facts
    yesterday = (DAY - timedelta(days=1)).isoformat()
    # Built at midnight, before the night was over.
    assert "night_lasted" not in facts[yesterday]

    freezer.move_to(local(DAY, 9))
    await entry.runtime_data.async_refresh_history()

    assert "night_lasted" in facts[yesterday]


async def test_an_update_waits_for_one_still_running(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    await record_battery(home, [DAY], draining)
    freezer.move_to(local(DAY, 0, 10))
    set_states(home)
    entry = await setup_entry(home, ON)
    achievements = entry.runtime_data.achievements
    yesterday = (DAY - timedelta(days=1)).isoformat()

    # One update takes the night up and is still reading when the next comes:
    # that one waits for it rather than finding the night already taken.
    freezer.move_to(local(DAY, 9))
    read = achievements._series
    ready = await read(local(DAY - timedelta(days=60), 0), local(DAY, 9))
    slow = asyncio.Event()

    async def held(*args: Any) -> Any:
        await slow.wait()
        return ready

    async def quick(*args: Any) -> Any:
        return ready

    achievements._series = held
    first = home.async_create_task(achievements.async_update())
    await asyncio.sleep(0)
    achievements._series = quick
    second = home.async_create_task(achievements.async_update())
    for _ in range(20):
        await home.async_add_executor_job(lambda: None)
    # Done while the first still reads, it would have nothing of the night.
    early = not second.done() or "night_lasted" in achievements.memory.facts[yesterday]
    slow.set()
    assert early
    await second
    await first
    assert "night_lasted" in achievements.memory.facts[yesterday]


async def test_a_month_is_told_the_morning_after_it_closes(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    may = [date(2026, 5, 1) + timedelta(days=n) for n in range(30)]
    await history(home, may)
    freezer.move_to(local(date(2026, 5, 31), 9))
    set_states(home)
    entry = await setup_entry(home, ON)
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    def recaps() -> list[Any]:
        return [e.data["key"] for e in events if e.data["kind"] == "recap"]

    async def at(day: date, hour: int) -> None:
        freezer.move_to(local(day, hour, 10))
        async_fire_time_changed(home)
        await home.async_block_till_done(wait_background_tasks=True)

    await history(home, [date(2026, 5, 31)])
    await at(date(2026, 6, 1), 0)
    assert recaps() == []
    await at(date(2026, 6, 1), 9)
    await at(date(2026, 6, 1), 10)
    assert recaps() == ["2026-05"]

    ready = {r["key"]: r["ready_at"] for r in entry.runtime_data.recaps.listed()}
    assert ready["2026-05"] is not None
    # Over before the first recaps were told: no news.
    assert ready["2026-W21"] is None

    # Kept, so a restart doesn't tell it again.
    assert "2026-05" in entry.runtime_data.memory.memory.as_dict()["recaps"]


async def test_recaps_over_the_websocket(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await history(home, recent(60))
    set_states(home)
    await setup_entry(home, ON)
    client = await hass_ws_client(home)

    await client.send_json_auto_id({"type": f"{const.DOMAIN}/recaps"})
    listed = (await client.receive_json())["result"]["recaps"]
    assert "2026-05" in [r["key"] for r in listed]

    await client.send_json_auto_id({"type": f"{const.DOMAIN}/recap", "key": "2026-05"})
    told = (await client.receive_json())["result"]
    assert (told["name"], told["closed"]) == ("May 2026", True)
    assert told["slides"][0]["key"] == "sun"

    for key in ("1999", "nonsense"):
        await client.send_json_auto_id({"type": f"{const.DOMAIN}/recap", "key": key})
        assert (await client.receive_json())["error"]["code"] == "not_found"


async def test_without_achievements_there_are_no_recaps(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    set_states(home)
    await setup_entry(home)
    client = await hass_ws_client(home)
    await client.send_json_auto_id({"type": f"{const.DOMAIN}/recaps"})
    assert (await client.receive_json())["error"]["code"] == "disabled"


async def test_the_year_speaks_for_its_december(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    days = [date(2026, 10, 1) + timedelta(days=n) for n in range(91)]
    await history(home, days)
    freezer.move_to(local(date(2026, 12, 31), 9))
    set_states(home)
    await setup_entry(home, ON)
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    await history(home, [date(2026, 12, 31)])
    freezer.move_to(local(date(2027, 1, 1), 9, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    recaps = [e.data for e in events if e.data["kind"] == "recap"]
    assert [r["key"] for r in recaps] == ["2026"]
    assert recaps[0]["title"] == "Your 2026 on the roof"
    assert "December is ready too." in recaps[0]["message"]


async def test_a_quest_that_can_never_be_judged_expires(
    home: HomeAssistant,
) -> None:
    await history(home, recent(40))
    set_states(home)
    entry = await setup_entry(home, ON)
    # Set for a day the recorder holds nothing for.
    lost = DAY - timedelta(days=60)
    entry.runtime_data.memory.memory.quests[f"fill-{lost}"] = Quest(
        f"fill-{lost}",
        lost,
        "fill_before",
        "Fill the battery before 11:00",
        660,
        50,
        lost,
    ).as_dict()

    await entry.runtime_data.async_refresh_history()
    await entry.runtime_data.async_refresh()

    assert state(home, f"sensor.{PREFIX}quest") != "Fill the battery before 11:00"
    quest = home.states.get(f"sensor.{PREFIX}quest")
    assert quest is not None
    assert all(r["met"] is not None for r in quest.attributes["recent"])


async def test_a_quest_is_set_in_the_evening(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    freezer.move_to(local(DAY, 20, 30))
    set_states(home, soc=80)

    entry = await setup_entry(home, ON)

    quests = entry.runtime_data.memory.memory.quests
    assert quests
    quest = state(home, f"sensor.{PREFIX}quest")
    assert quest not in ("unknown", "unavailable")
    # No quest judged yet: quests start at level 2 of 6.
    sensor = home.states.get(f"sensor.{PREFIX}quest")
    assert sensor is not None
    assert sensor.attributes["level"] == 2


async def test_a_restart_announces_nothing_new(home: HomeAssistant) -> None:
    await history(home, recent(40))
    set_states(home)
    entry = await setup_entry(home, ON)
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    await home.config_entries.async_reload(entry.entry_id)
    await home.async_block_till_done(wait_background_tasks=True)

    assert entry.runtime_data.achievements.view is not None
    assert events == []


async def test_a_quest_set_in_the_evening_is_judged_when_its_day_closes(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await history(home, recent(40))
    freezer.move_to(local(DAY, 20, 30))
    set_states(home, soc=80)
    entry = await setup_entry(home, ON)
    quests = entry.runtime_data.memory.memory.quests
    set_ids = set(quests)
    assert set_ids
    events: list[Event] = []
    home.bus.async_listen(const.EVENT_ACHIEVEMENT, events.append)

    # Its day, and the night before it, happen as usual and close.
    tomorrow = DAY + timedelta(days=1)
    await history(home, [DAY, tomorrow])
    freezer.move_to(local(tomorrow + timedelta(days=1), 0, 10))
    async_fire_time_changed(home)
    await home.async_block_till_done(wait_background_tasks=True)

    judged = {i: quests[i]["result"] for i in set_ids if not i.startswith("week-")}
    assert judged
    assert all(result is not None for result in judged.values())
    met = [i for i, result in judged.items() if result]
    announced = [e.data for e in events if e.data["kind"] == "quest"]
    assert len(announced) == len(met)
