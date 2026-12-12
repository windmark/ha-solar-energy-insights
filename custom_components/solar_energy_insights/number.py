"""The prices and a battery offer, as number entities."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.number import NumberEntity, NumberMode
from homeassistant.const import EntityCategory
from homeassistant.helpers import entity_registry as er

from .const import DOMAIN
from .history import device_info
from .settings import SETTINGS, Setting

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .coordinator import InsightsConfigEntry


async def async_setup_entry(
    hass: HomeAssistant,
    entry: InsightsConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    # A price read from a sensor chosen in the settings has no entity of its
    # own, so no unused number is shown; one left from before goes.
    registry = er.async_get(hass)
    shown = []
    for s in SETTINGS:
        if s.instead and entry.options.get(s.instead):
            if old := registry.async_get_entity_id(
                "number", DOMAIN, f"{entry.entry_id}_{s.key}"
            ):
                registry.async_remove(old)
        else:
            shown.append(SettingNumber(hass, entry, s))
    async_add_entities(shown)


class SettingNumber(NumberEntity):
    """One of the integration's options, changed from a dashboard."""

    _attr_has_entity_name = True
    _attr_entity_category = EntityCategory.CONFIG
    _attr_mode = NumberMode.BOX

    def __init__(
        self, hass: HomeAssistant, entry: InsightsConfigEntry, setting: Setting
    ) -> None:
        self._entry = entry
        self._setting = setting
        self._attr_translation_key = setting.key
        self._attr_unique_id = f"{entry.entry_id}_{setting.key}"
        self._attr_device_info = device_info(entry.entry_id)
        self._attr_native_unit_of_measurement = setting.unit or hass.config.currency
        self._attr_native_min_value = setting.low
        self._attr_native_max_value = setting.high
        self._attr_native_step = setting.step

    @property
    def native_value(self) -> float:
        value = self._entry.options.get(self._setting.option)
        return float(self._setting.default if value is None else value)

    async def async_set_native_value(self, value: float) -> None:
        # Saved as the option, without the reload a change in the settings makes.
        self._entry.runtime_data.quiet_options = True
        self.hass.config_entries.async_update_entry(
            self._entry, options={**self._entry.options, self._setting.option: value}
        )
        self.async_write_ha_state()
