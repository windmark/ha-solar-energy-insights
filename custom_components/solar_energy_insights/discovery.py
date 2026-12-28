"""Suggestions for the settings from other integrations' entities.

Only the setup and the settings forms use these: each suggestion is saved as a
setting the user sees and can change, and everything else reads the settings.

An inverter integration is supported by a profile: which of its entities, by the
end of their unique id, fill which setting. The setup asks for the inverter's
device and fills the settings from that device's integration entry; adding an
inverter is adding a profile.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er

from .const import (
    CONF_BATTERY_CAPACITY,
    CONF_BATTERY_CHARGED_ENERGY,
    CONF_BATTERY_CHARGED_TODAY,
    CONF_BATTERY_CONNECTED,
    CONF_BATTERY_DISCHARGED_ENERGY,
    CONF_BATTERY_DISCHARGED_TODAY,
    CONF_BATTERY_ENERGY,
    CONF_BATTERY_RESERVE,
    CONF_BATTERY_SOC,
    CONF_CHARGE_LIMIT,
    CONF_FAULT_CODES,
    CONF_FEED_IN_CAP,
    CONF_GRID_EXPORT_ENERGY,
    CONF_GRID_EXPORT_TODAY,
    CONF_GRID_IMPORT_ENERGY,
    CONF_GRID_IMPORT_TODAY,
    CONF_GRID_POWER,
    CONF_HOUSE_ENERGY,
    CONF_HOUSE_TODAY,
    CONF_INVERTER,
    CONF_INVERTER_TEMPERATURE,
    CONF_SOLAR_ENERGY,
    CONF_SOLAR_POWER,
    CONF_SOLAR_TODAY,
    CONF_SOLCAST_DAYS,
    CONF_SOLCAST_POLLED,
    CONF_SOLCAST_SITES,
    CONF_USE_SOLCAST,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

POWEROCEAN = "ef_powerocean_tcpmodbus"
SOLCAST = "solcast_solar"
STRINGS = (1, 2, 3)
# Where the settings' entities live.
DOMAINS = ("sensor", "number", "binary_sensor")
# Solcast's rooftop site sensors: unique ids "solcast_solcast_api_<site>".
ROOFTOP_PREFIX = "solcast_solcast_api_"
# PowerOcean unique ids end in _<key>; preferred first.
POWEROCEAN_OPTION_KEYS: dict[str, tuple[str, ...]] = {
    CONF_SOLAR_ENERGY: ("solar_total",),
    CONF_GRID_IMPORT_ENERGY: ("grid_import_total",),
    CONF_GRID_EXPORT_ENERGY: ("grid_export_total",),
    CONF_BATTERY_CHARGED_ENERGY: ("bat_charged_total",),
    CONF_BATTERY_DISCHARGED_ENERGY: ("bat_discharged_total",),
    CONF_SOLAR_TODAY: ("solar_today",),
    CONF_HOUSE_TODAY: ("house_energy_today",),
    CONF_GRID_IMPORT_TODAY: ("grid_import_today",),
    CONF_GRID_EXPORT_TODAY: ("grid_export_today",),
    CONF_BATTERY_CHARGED_TODAY: ("bat_charged_today",),
    CONF_BATTERY_DISCHARGED_TODAY: ("bat_discharged_today",),
    CONF_BATTERY_ENERGY: ("bat_remaining",),
    CONF_BATTERY_CONNECTED: ("bms_connected",),
    CONF_FAULT_CODES: ("active_faults",),
    CONF_SOLAR_POWER: ("solar_power",),
    CONF_INVERTER_TEMPERATURE: ("inverter_temperature",),
    # The cap in force, which is where the inverter curtails.
    CONF_FEED_IN_CAP: ("feed_in_power_max",),
}


def string_power_key(n: int) -> str:
    return f"string_power_pv{n}"


def string_voltage_key(n: int) -> str:
    return f"string_voltage_pv{n}"


STRING_KEYS: dict[str, tuple[str, ...]] = {
    key: value
    for n in STRINGS
    for key, value in (
        (string_power_key(n), (f"pv{n}_power",)),
        (string_voltage_key(n), (f"pv{n}_voltage",)),
    )
}


@dataclass(frozen=True)
class Profile:
    """An inverter integration's entities, by the end of their unique id, for
    each setting; preferred first."""

    platform: str
    name: str
    # The entry's own settings: the battery and the house.
    data: dict[str, tuple[str, ...]]
    # The settings form's: counters, power, the feed-in cap.
    options: dict[str, tuple[str, ...]]
    strings: dict[str, tuple[str, ...]] = field(default_factory=dict)


POWEROCEAN_DATA_KEYS: dict[str, tuple[str, ...]] = {
    CONF_BATTERY_SOC: ("battery_soc",),
    CONF_BATTERY_CAPACITY: ("battery_capacity",),
    CONF_BATTERY_RESERVE: ("battery_reserve_effective", "min_soc_limit"),
    # A number entity: the limit set while Modbus control is on.
    CONF_CHARGE_LIMIT: ("charge_limit_soc",),
    CONF_HOUSE_ENERGY: ("house_energy_total",),
    CONF_GRID_POWER: ("grid_power",),
}

PROFILES: tuple[Profile, ...] = (
    Profile(
        platform=POWEROCEAN,
        name="EcoFlow PowerOcean (EF-PowerOcean-TcpModbus)",
        data=POWEROCEAN_DATA_KEYS,
        options=POWEROCEAN_OPTION_KEYS,
        strings=STRING_KEYS,
    ),
)


def profile(platform: str | None) -> Profile | None:
    return next((p for p in PROFILES if p.platform == platform), None)


def inverter_of(
    hass: HomeAssistant, device_id: str | None
) -> tuple[Profile, str] | None:
    """The profile and integration entry of an inverter device, if supported."""
    device = dr.async_get(hass).async_get(device_id) if device_id else None
    if device is None:
        return None
    for entry_id in device.config_entries:
        entry = hass.config_entries.async_get_entry(entry_id)
        if entry is not None and (p := profile(entry.domain)):
            return p, entry_id
    return None


def from_profile(
    hass: HomeAssistant,
    p: Profile,
    keys: dict[str, tuple[str, ...]],
    entry_id: str | None = None,
) -> dict[str, str]:
    """A profile's entities for these settings; with `entry_id`, only from that
    installation of the integration."""
    found: dict[str, str] = {}
    for e in _entries(hass, p.platform):
        if e.domain not in DOMAINS:
            continue
        if entry_id is not None and e.config_entry_id != entry_id:
            continue
        for options in keys.values():
            for key in options:
                if e.unique_id.endswith(f"_{key}"):
                    found[key] = e.entity_id
    return {
        name: next(found[key] for key in options if key in found)
        for name, options in keys.items()
        if any(key in found for key in options)
    }


def inverter_settings(
    hass: HomeAssistant, device_id: str | None
) -> tuple[dict[str, str], dict[str, str]]:
    """What a chosen inverter fills: the entry's settings, then the form's."""
    found = inverter_of(hass, device_id)
    if found is None:
        return {}, {}
    p, entry_id = found
    return (
        from_profile(hass, p, p.data, entry_id),
        {
            **from_profile(hass, p, p.options, entry_id),
            **from_profile(hass, p, p.strings, entry_id),
        },
    )


def _entries(hass: HomeAssistant, platform: str) -> Iterable[er.RegistryEntry]:
    return (e for e in er.async_get(hass).entities.values() if e.platform == platform)


def powerocean(
    hass: HomeAssistant,
    keys: dict[str, tuple[str, ...]],
    near: str | None = None,
) -> dict[str, str]:
    """PowerOcean entities for these fields, by unique id; with `near`, only
    from the installation that entity belongs to."""
    registry = er.async_get(hass)
    anchor = registry.async_get(near) if near else None
    found: dict[str, str] = {}
    for entry in _entries(hass, POWEROCEAN):
        if entry.domain not in DOMAINS:
            continue
        if anchor is not None and entry.config_entry_id != anchor.config_entry_id:
            continue
        for options in keys.values():
            for key in options:
                if entry.unique_id.endswith(f"_{key}"):
                    found[key] = entry.entity_id
    return {
        field: next(found[key] for key in options if key in found)
        for field, options in keys.items()
        if any(key in found for key in options)
    }


def string_readings(hass: HomeAssistant, battery: str | None) -> dict[str, str]:
    """PowerOcean's per-string sensors, on the battery's installation."""
    return powerocean(hass, STRING_KEYS, battery)


def solcast_sites(hass: HomeAssistant) -> list[str]:
    """Solcast's rooftop sites, in the order Solcast added them."""
    return [
        e.entity_id
        for e in _entries(hass, SOLCAST)
        if e.unique_id.startswith(ROOFTOP_PREFIX)
    ]


def solcast_polled(hass: HomeAssistant) -> str | None:
    return next(
        (
            e.entity_id
            for e in _entries(hass, SOLCAST)
            if e.unique_id.endswith(("last_updated", "lastupdated"))
        ),
        None,
    )


def solcast_days(hass: HomeAssistant) -> list[str]:
    """Solcast's forecasts for day 3 to day 7, in order."""
    by_day = {
        k: e.entity_id
        for e in _entries(hass, SOLCAST)
        for k in range(3, 8)
        if e.entity_id.endswith(f"_day_{k}")
    }
    return [by_day[k] for k in sorted(by_day)]


def suggestions(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, Any]:
    """Every option discovery can fill, from what is installed: from the chosen
    inverter, else from a PowerOcean beside the battery; Solcast's unless it was
    turned down."""
    device = entry.data.get(CONF_INVERTER)
    if device:
        out: dict[str, Any] = dict(inverter_settings(hass, device)[1])
    else:
        out = {
            **powerocean(hass, POWEROCEAN_OPTION_KEYS),
            **string_readings(hass, entry.data.get(CONF_BATTERY_SOC)),
        }
    if entry.data.get(CONF_USE_SOLCAST) is False:
        return out
    if sites := solcast_sites(hass):
        out[CONF_SOLCAST_SITES] = sites
    if polled := solcast_polled(hass):
        out[CONF_SOLCAST_POLLED] = polled
    if days := solcast_days(hass):
        out[CONF_SOLCAST_DAYS] = days
    return out
