"""Setting up from the inverter and Solcast, and the settings' pages."""

from __future__ import annotations

from typing import Any

from homeassistant import config_entries
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.config_flow import (
    OPTIONS_SCHEMA,
    PAGES,
)
from tests.common import ENTITIES, open_page, set_states, setup_entry


def suggested(result: Any, field: str) -> str | None:
    for key in result["data_schema"].schema:
        if key == field:
            return (key.description or {}).get("suggested_value")
    return None


async def start(home: HomeAssistant) -> Any:
    return await home.config_entries.flow.async_init(
        const.DOMAIN, context={"source": config_entries.SOURCE_USER}
    )


def powerocean_device(home: HomeAssistant, keys: list[str]) -> str:
    """A PowerOcean installation with these entities on its device."""
    po = MockConfigEntry(domain="ef_powerocean_tcpmodbus", title="PowerOcean")
    po.add_to_hass(home)
    device = dr.async_get(home).async_get_or_create(
        config_entry_id=po.entry_id, identifiers={("ef_powerocean_tcpmodbus", "po")}
    )
    registry = er.async_get(home)
    for key in keys:
        registry.async_get_or_create(
            "sensor",
            "ef_powerocean_tcpmodbus",
            f"abc_{key}",
            config_entry=po,
            device_id=device.id,
        )
    return device.id


async def test_without_an_inverter_asks_for_the_sensors(home: HomeAssistant) -> None:
    set_states(home)
    result = await start(home)
    assert result["step_id"] == "user"

    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {const.CONF_USE_SOLCAST: True, const.CONF_ACHIEVEMENTS: True},
    )
    assert result["step_id"] == "sensors"
    # Solcast's sensors are found where Solcast names them
    assert suggested(result, const.CONF_SOLCAST_TODAY) is None, (
        "Solcast's found ones aren't asked again"
    )
    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {
            k: v
            for k, v in ENTITIES.items()
            if k not in (const.CONF_SOLCAST_TODAY, const.CONF_SOLCAST_TOMORROW)
        },
    )

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["data"] == {**ENTITIES, const.CONF_USE_SOLCAST: True}
    assert result["options"] == {const.CONF_ACHIEVEMENTS: True}


async def test_a_powerocean_fills_everything(home: HomeAssistant) -> None:
    set_states(home)
    device = powerocean_device(
        home,
        [
            "battery_soc",
            "battery_capacity",
            "battery_reserve_effective",
            "min_soc_limit",
            "house_energy_total",
            "grid_power",
        ],
    )
    result = await start(home)

    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {
            const.CONF_INVERTER: device,
            const.CONF_USE_SOLCAST: True,
            const.CONF_ACHIEVEMENTS: False,
        },
    )

    # Nothing left to ask: done on the first page
    assert result["type"] is FlowResultType.CREATE_ENTRY
    data = result["data"]
    assert data[const.CONF_INVERTER] == device
    registry = er.async_get(home)

    def key(entity_id: str) -> str:
        found = registry.async_get(entity_id)
        assert found is not None
        return found.unique_id

    assert key(data[const.CONF_BATTERY_SOC]) == "abc_battery_soc"
    # The reserve in force wins over the app's own setting.
    assert key(data[const.CONF_BATTERY_RESERVE]) == "abc_battery_reserve_effective"
    assert data[const.CONF_SOLCAST_TODAY] == ENTITIES[const.CONF_SOLCAST_TODAY]


async def test_a_powerocean_without_a_capacity_asks_only_for_it(
    home: HomeAssistant,
) -> None:
    set_states(home)
    device = powerocean_device(home, ["battery_soc", "house_energy_total"])
    result = await start(home)
    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {const.CONF_INVERTER: device, const.CONF_USE_SOLCAST: False},
    )

    assert result["step_id"] == "sensors"
    schema = result["data_schema"]
    assert schema is not None
    fields = {str(k) for k in schema.schema}
    assert const.CONF_BATTERY_CAPACITY in fields
    assert const.CONF_BATTERY_SOC not in fields, "found on the inverter"
    assert const.CONF_SOLCAST_TODAY not in fields, "Solcast wasn't chosen"


async def test_without_solcast_it_runs(home: HomeAssistant) -> None:
    set_states(home)
    data = {
        k: v
        for k, v in ENTITIES.items()
        if k not in (const.CONF_SOLCAST_TODAY, const.CONF_SOLCAST_TOMORROW)
    }
    entry = await setup_entry(home, data={**data, const.CONF_USE_SOLCAST: False})

    assert entry.state is config_entries.ConfigEntryState.LOADED
    assert len(entry.runtime_data.raw_forecast()) == 0
    # Nothing of Solcast's is filled into the settings
    assert const.CONF_SOLCAST_SITES not in entry.options
    assert home.states.get(
        "binary_sensor.solar_energy_insights_battery_lasts_the_night"
    )


async def test_refuses_a_forecast_without_solcast_detail(home: HomeAssistant) -> None:
    set_states(home)
    home.states.async_set("sensor.some_forecast", "20", {"unit_of_measurement": "kWh"})
    home.states.async_remove(ENTITIES[const.CONF_SOLCAST_TODAY])
    result = await start(home)
    result = await home.config_entries.flow.async_configure(
        result["flow_id"], {const.CONF_USE_SOLCAST: True}
    )

    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {
            k: v
            for k, v in {
                **ENTITIES,
                const.CONF_SOLCAST_TODAY: "sensor.some_forecast",
            }.items()
            if k != const.CONF_SOLCAST_TOMORROW
        },
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {const.CONF_SOLCAST_TODAY: "not_solcast"}


async def test_reconfiguring_refuses_a_forecast_without_solcast_detail(
    home: HomeAssistant,
) -> None:
    set_states(home)
    home.states.async_set("sensor.some_forecast", "20", {"unit_of_measurement": "kWh"})
    entry = await setup_entry(home)
    result = await entry.start_reconfigure_flow(home)

    result = await home.config_entries.flow.async_configure(
        result["flow_id"],
        {
            **ENTITIES,
            const.CONF_USE_SOLCAST: True,
            const.CONF_SOLCAST_TOMORROW: "sensor.some_forecast",
        },
    )

    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {const.CONF_SOLCAST_TOMORROW: "not_solcast"}
    assert (
        entry.data[const.CONF_SOLCAST_TOMORROW]
        == (ENTITIES[const.CONF_SOLCAST_TOMORROW])
    )


async def test_only_one_instance(home: HomeAssistant) -> None:
    set_states(home)
    await setup_entry(home)

    result = await start(home)

    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "single_instance_allowed"


async def test_options_set_how_many_nights_are_replayed(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)

    result = await open_page(home, entry, "battery")
    schema = result["data_schema"]
    assert schema is not None
    result = await home.config_entries.options.async_configure(
        result["flow_id"], {**schema({}), const.CONF_NIGHTS: 21}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.runtime_data.nights == 21


async def test_options_suggest_powerocean_counters_for_achievements(
    home: HomeAssistant,
) -> None:
    set_states(home)
    registry = er.async_get(home)
    imported = registry.async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_grid_import_total"
    )
    solar = registry.async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_solar_total"
    )
    entry = await setup_entry(home)

    result = await open_page(home, entry, "counters")

    assert suggested(result, const.CONF_GRID_IMPORT_ENERGY) == imported.entity_id
    assert suggested(result, const.CONF_SOLAR_ENERGY) == solar.entity_id


async def test_powerocean_daily_counters_are_filled_in(home: HomeAssistant) -> None:
    set_states(home)
    registry = er.async_get(home)
    solar = registry.async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_solar_today"
    )
    house = registry.async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_house_energy_today"
    )
    entry = await setup_entry(home)

    assert entry.options[const.CONF_SOLAR_TODAY] == solar.entity_id
    assert entry.options[const.CONF_HOUSE_TODAY] == house.entity_id


async def test_powerocean_stored_energy_is_filled_in(home: HomeAssistant) -> None:
    set_states(home)
    held = er.async_get(home).async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_bat_remaining"
    )
    entry = await setup_entry(home)

    assert entry.options[const.CONF_BATTERY_ENERGY] == held.entity_id


async def test_a_discovered_option_cleared_by_the_user_stays_cleared(
    home: HomeAssistant,
) -> None:
    set_states(home)
    er.async_get(home).async_get_or_create(
        "sensor", "ef_powerocean_tcpmodbus", "abc_solar_total"
    )
    entry = await setup_entry(home)
    assert entry.options.get(const.CONF_SOLAR_ENERGY)
    discovered = entry.options[const.CONF_DISCOVERED]

    # Saved as shown, with the solar counter cleared.
    result = await open_page(home, entry, "counters")
    schema = result["data_schema"]
    assert schema is not None
    fields = {str(key) for key in schema.schema}
    result = await home.config_entries.options.async_configure(
        result["flow_id"],
        {
            k: v
            for k, v in entry.options.items()
            if k in fields and k != const.CONF_SOLAR_ENERGY
        },
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert const.CONF_SOLAR_ENERGY not in entry.options
    assert entry.options[const.CONF_DISCOVERED] == discovered
    again = await open_page(home, entry, "counters")
    assert suggested(again, const.CONF_SOLAR_ENERGY) is None


async def test_options_set_the_sun_level_the_plan_reports(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)
    assert entry.runtime_data.solar_from_kw == const.DEFAULT_SOLAR_FROM_KW

    result = await open_page(home, entry, "forecast")
    schema = result["data_schema"]
    assert schema is not None
    result = await home.config_entries.options.async_configure(
        result["flow_id"], {**schema({}), const.CONF_SOLAR_FROM: 2.5}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.runtime_data.solar_from_kw == 2.5


def test_every_setting_is_on_one_page() -> None:
    keys = [str(k) for k in OPTIONS_SCHEMA.schema]
    on_pages = [k for page in PAGES.values() for k in page]
    assert sorted(on_pages) == sorted(keys)


async def test_a_page_keeps_the_other_pages_settings(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(
        home,
        {const.CONF_PRICE: 33.0, const.CONF_NIGHTS: 20, const.CONF_ACHIEVEMENTS: True},
    )

    result = await open_page(home, entry, "prices")
    result = await home.config_entries.options.async_configure(
        result["flow_id"], {const.CONF_PRICE: 35.0, const.CONF_FEED_IN: 8.0}
    )
    await home.async_block_till_done(wait_background_tasks=True)

    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.options[const.CONF_PRICE] == 35.0
    assert entry.options[const.CONF_NIGHTS] == 20
    assert entry.options[const.CONF_ACHIEVEMENTS] is True


async def test_the_menu_lists_every_page(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)

    menu = await home.config_entries.options.async_init(entry.entry_id)

    assert menu["type"] is FlowResultType.MENU
    options = menu["menu_options"]
    assert isinstance(options, list)
    assert [str(o) for o in options] == list(PAGES)


async def test_reconfiguring_can_turn_solcast_off(home: HomeAssistant) -> None:
    set_states(home)
    entry = await setup_entry(home)
    result = await entry.start_reconfigure_flow(home)

    result = await home.config_entries.flow.async_configure(
        result["flow_id"], {**ENTITIES, const.CONF_USE_SOLCAST: False}
    )

    assert result["type"] is FlowResultType.ABORT
    assert entry.data[const.CONF_USE_SOLCAST] is False
    assert const.CONF_SOLCAST_TODAY not in entry.data
