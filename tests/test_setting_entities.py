"""The prices and a battery offer, as the integration's own number entities."""

from __future__ import annotations

import pytest
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights.const import (
    CONF_FEED_IN,
    CONF_FEED_IN_ENTITY,
    CONF_PRICE,
    CONF_PRICE_ENTITY,
)
from custom_components.solar_energy_insights.settings import (
    CONF_OFFER_KWH,
    CONF_OFFER_PRICE,
)
from tests.common import set_states, setup_entry
from tests.test_dashboard import config_of

PRICE = "number.solar_energy_insights_electricity_price"
FEED_IN = "number.solar_energy_insights_feed_in_tariff"
OFFER_KWH = "number.solar_energy_insights_battery_offer_size"
OFFER_PRICE = "number.solar_energy_insights_battery_offer_price"


def state(home: HomeAssistant, entity_id: str) -> State:
    found = home.states.get(entity_id)
    assert found is not None, entity_id
    return found


async def set_number(home: HomeAssistant, entity_id: str, value: float) -> None:
    await home.services.async_call(
        "number", "set_value", {"entity_id": entity_id, "value": value}, blocking=True
    )
    await home.async_block_till_done()


async def test_the_settings_are_there_from_the_start(home: HomeAssistant) -> None:
    set_states(home)
    await setup_entry(home, options={CONF_PRICE: 31.5, CONF_FEED_IN: 7.6})

    assert float(state(home, PRICE).state) == 31.5
    assert state(home, PRICE).attributes["unit_of_measurement"] == "ct/kWh"
    assert float(state(home, FEED_IN).state) == 7.6
    assert float(state(home, OFFER_KWH).state) == 5
    assert float(state(home, OFFER_PRICE).state) == 0, "no price until one is set"


async def test_a_change_is_saved_and_used_without_a_reload(
    home: HomeAssistant,
) -> None:
    set_states(home)
    entry = await setup_entry(home, options={CONF_PRICE: 30})
    coordinator = entry.runtime_data

    await set_number(home, PRICE, 36.2)
    await set_number(home, OFFER_KWH, 8)
    await set_number(home, OFFER_PRICE, 1500)

    assert entry.runtime_data is coordinator, "not reloaded"
    assert entry.options[CONF_PRICE] == 36.2
    assert entry.options[CONF_OFFER_KWH] == 8
    assert entry.options[CONF_OFFER_PRICE] == 1500
    assert coordinator.price == pytest.approx(0.362)
    assert float(state(home, PRICE).state) == 36.2


async def test_they_are_kept_when_the_settings_are_saved(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)
    await set_number(home, OFFER_PRICE, 1800)

    # Saving the settings reloads the integration; the offer is an option too
    home.config_entries.async_update_entry(
        entry, options={**entry.options, "nights": 10}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert float(state(home, OFFER_PRICE).state) == 1800


async def test_the_cards_get_them(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    set_states(home)
    await setup_entry(home, options={CONF_PRICE: 30, CONF_FEED_IN: 8})

    config = await config_of(home, hass_ws_client)

    assert config["prices"] == {
        "buy": PRICE,
        "sell": FEED_IN,
        "buy_ct": 30,
        "sell_ct": 8,
    }
    assert config["offer"] == {"kwh": OFFER_KWH, "price": OFFER_PRICE}


async def test_a_chosen_price_entity_comes_first(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    set_states(home)
    home.states.async_set("sensor.tariff", "0.41", {"unit_of_measurement": "EUR/kWh"})
    entry = await setup_entry(home, options={CONF_PRICE_ENTITY: "sensor.tariff"})

    config = await config_of(home, hass_ws_client)

    assert config["prices"]["buy"] == "sensor.tariff"
    assert config["prices"]["sell"] == FEED_IN
    assert entry.runtime_data.price == 0.41
    assert home.states.get(PRICE) is None, "no unused price entity"
    assert home.states.get(FEED_IN) is not None


async def test_choosing_a_sensor_later_removes_the_entity(home: HomeAssistant) -> None:
    set_states(home)
    home.states.async_set("sensor.feed_in", "7.59", {"unit_of_measurement": "ct/kWh"})
    entry = await setup_entry(home)
    assert home.states.get(FEED_IN) is not None

    home.config_entries.async_update_entry(
        entry, options={**entry.options, CONF_FEED_IN_ENTITY: "sensor.feed_in"}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert home.states.get(FEED_IN) is None
    assert (
        er.async_get(home).async_get_entity_id(
            "number", "solar_energy_insights", f"{entry.entry_id}_feed_in_tariff"
        )
        is None
    )
    assert entry.runtime_data.feed_in == pytest.approx(0.0759)
