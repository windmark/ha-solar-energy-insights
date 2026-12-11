"""The History page's period: day, week, month or year."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.select import SelectEntity
from homeassistant.helpers.restore_state import RestoreEntity

from .history import PERIOD_KEY, PERIODS, device_info

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .coordinator import InsightsConfigEntry


async def async_setup_entry(
    _hass: HomeAssistant,
    entry: InsightsConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    async_add_entities([HistoryPeriod(entry.entry_id)])


class HistoryPeriod(SelectEntity, RestoreEntity):
    """What the History cards add up: a day, week, month or year."""

    _attr_has_entity_name = True
    _attr_translation_key = PERIOD_KEY
    _attr_options = PERIODS
    _attr_icon = "mdi:calendar-range"

    def __init__(self, entry_id: str) -> None:
        self._attr_unique_id = f"{entry_id}_{PERIOD_KEY}"
        self._attr_device_info = device_info(entry_id)
        self._attr_current_option = PERIODS[0]

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        last = await self.async_get_last_state()
        if last is not None and last.state.lower() in PERIODS:
            self._attr_current_option = last.state.lower()

    async def async_select_option(self, option: str) -> None:
        self._attr_current_option = option
        self.async_write_ha_state()
