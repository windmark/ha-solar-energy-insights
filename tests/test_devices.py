"""The array, read from Solcast's rooftop sites."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.core.array import plane_yield
from tests.common import open_page, recent, set_states, setup_entry
from tests.test_achievements import ON, history
from tests.test_config_flow import suggested

LATITUDE = 52.5


def solcast_site(
    hass: HomeAssistant, name: str, kwp: float, compass: float, tilt: float
) -> None:
    entry = er.async_get(hass).async_get_or_create(
        "sensor",
        "solcast_solar",
        f"solcast_solcast_api_{name}",
        suggested_object_id=name,
    )
    hass.states.async_set(
        entry.entity_id,
        "12.3",
        {
            "name": name,
            "capacity": kwp * 0.8,
            "capacity_dc": kwp,
            "azimuth": 0,
            "compass_degrees": compass,
            "tilt": tilt,
        },
    )


async def test_the_options_show_solcasts_array_size_without_setting_it(
    home: HomeAssistant,
) -> None:
    """Suggested in the field, the first save would keep Solcast's size as one
    set by hand, which then wins over Solcast's later changes."""
    home.config.latitude = LATITUDE
    set_states(home)
    solcast_site(home, "east", 7.6, 90, 25)
    solcast_site(home, "west", 7.6, 270, 25)
    entry = await setup_entry(home)

    result = await open_page(home, entry, "strings")

    assert suggested(result, const.CONF_ARRAY_KWP) is None
    placeholders = result["description_placeholders"]
    assert placeholders is not None
    assert placeholders["solcast_kwp"] == "15.20 kWp"


async def test_the_trophy_room_knows_the_array_and_where_it_faces(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    home.config.latitude = LATITUDE
    await history(home, recent(40))
    set_states(home)
    solcast_site(home, "east", 7.6, 90, 25)
    solcast_site(home, "west", 7.6, 270, 25)
    await setup_entry(home, ON)
    client = await hass_ws_client(home)

    await client.send_json_auto_id({"type": f"{const.DOMAIN}/achievements"})
    room: dict[str, Any] = (await client.receive_json())["result"]

    assert room["profile"]["kwp"] == pytest.approx(15.2)
    assert room["profile"]["relative_yield"] == pytest.approx(
        plane_yield(90, 25, LATITUDE), abs=0.01
    )
    assert "power_plant" in {b["id"] for b in room["badges"]}


async def test_after_a_restart_the_roof_is_as_solcast_last_described_it(
    home: HomeAssistant,
) -> None:
    """Solcast often starts after this integration; without its directions the
    level dropped until the next hour."""
    home.config.latitude = LATITUDE
    set_states(home)
    solcast_site(home, "east", 7.6, 90, 25)
    solcast_site(home, "west", 7.6, 270, 25)
    entry = await setup_entry(home)
    before = entry.runtime_data.array
    assert len(before.planes) == 2

    home.states.async_set("sensor.west", "unavailable")
    assert entry.runtime_data.array == before
    home.states.async_remove("sensor.east")
    await home.config_entries.async_reload(entry.entry_id)
    await home.async_block_till_done()
    assert entry.runtime_data.array == before

    # Other sites chosen: nothing is made up for them.
    home.config_entries.async_update_entry(
        entry, options={**entry.options, const.CONF_SOLCAST_SITES: ["sensor.west"]}
    )
    await home.async_block_till_done()
    assert entry.runtime_data.array.planes == ()
    # Back, and changed.
    solcast_site(home, "west", 9.0, 270, 25)
    assert entry.runtime_data.array.kwp == 9.0
