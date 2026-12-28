"""Solar Energy Insights: will the battery fill, will it last the night, and when
to run heavy loads."""

from __future__ import annotations

from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.helpers.typing import ConfigType

from .config_flow import OPTIONS_SCHEMA
from .const import CONF_DISCOVERED, CONF_REJECTED_APPLIANCES, DOMAIN
from .coordinator import InsightsConfigEntry, InsightsCoordinator
from .dashboard import (
    COMPARISONS,
    async_register_frontend,
    string_kwp_key,
    string_panel_w_key,
    string_panels_key,
    string_roof_key,
)
from .discovery import STRINGS, string_power_key, string_voltage_key, suggestions
from .memory import MemoryStore
from .repairs import check_appliances, check_reserve
from .services import async_setup_services
from .settings import SETTINGS
from .signals import Signals
from .websocket import async_setup_websocket

PLATFORMS = (
    Platform.SENSOR,
    Platform.BINARY_SENSOR,
    Platform.SELECT,
    Platform.DATE,
    Platform.NUMBER,
)
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, _config: ConfigType) -> bool:
    async_setup_services(hass)
    async_setup_websocket(hass)
    await async_register_frontend(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: InsightsConfigEntry) -> bool:
    _drop_old_options(hass, entry)
    _fill_discovered(hass, entry)
    coordinator = InsightsCoordinator(hass, entry)
    await coordinator.memory.async_load()
    await coordinator.signals.async_load()
    await coordinator.async_remember_from_recorder()
    await coordinator.async_seen_limits_from_recorder()
    await coordinator.async_steady_from_recorder()
    await coordinator.async_counters_from_recorder()
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    entry.async_on_unload(coordinator.async_follow_states())
    entry.async_on_unload(coordinator.checkpoints.follow())
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    check_reserve(hass, entry)
    check_appliances(hass, entry)
    return True


def _drop_old_options(hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
    """Options an earlier version had and this one does not are dropped, so
    they do not linger in the entry and in diagnostics."""
    known = (
        {str(key) for key in OPTIONS_SCHEMA.schema}
        | {COMPARISONS, CONF_DISCOVERED, CONF_REJECTED_APPLIANCES}
        | {s.option for s in SETTINGS}
        | {string_power_key(n) for n in STRINGS}
        | {
            key(n)
            for n in STRINGS
            for key in (
                string_kwp_key,
                string_panels_key,
                string_panel_w_key,
                string_roof_key,
                string_voltage_key,
            )
        }
    )
    kept = {k: v for k, v in entry.options.items() if k in known}
    if kept != dict(entry.options):
        hass.config_entries.async_update_entry(entry, options=kept)


def _fill_discovered(hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
    """Options other integrations can fill are filled from them once, and saved
    as options the user sees and can change. One cleared later stays cleared."""
    done = set(entry.options.get(CONF_DISCOVERED) or [])
    found = suggestions(hass, entry)
    new = {
        k: v
        for k, v in found.items()
        if k not in done and entry.options.get(k) in (None, "", [])
    }
    if not new and done >= set(found):
        return
    hass.config_entries.async_update_entry(
        entry,
        options={
            **entry.options,
            **new,
            CONF_DISCOVERED: sorted(done | set(found)),
        },
    )


async def _async_reload(hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
    coordinator = getattr(entry, "runtime_data", None)
    # A setting changed from its entity: saved, then read on the next refresh.
    if coordinator is not None and coordinator.quiet_options:
        coordinator.quiet_options = False
        await coordinator.async_request_refresh()
        return
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: InsightsConfigEntry) -> bool:
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.memory.async_save()
        await entry.runtime_data.signals.async_save()
    return unloaded


async def async_remove_entry(hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
    """Leave nothing behind: the memory, each string's backfill record, and
    the repairs raised (there is only ever one entry)."""
    await MemoryStore(hass, entry.entry_id).async_remove()
    await Signals(hass, entry).async_remove()
    for n in STRINGS:
        await Store(hass, 1, f"{DOMAIN}.{entry.entry_id}.pv{n}_energy").async_remove()
    for domain, issue in list(ir.async_get(hass).issues):
        if domain == DOMAIN:
            ir.async_delete_issue(hass, DOMAIN, issue)
