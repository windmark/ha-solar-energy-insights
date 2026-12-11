"""The History page's day: any day in the period shown, today at the latest."""

from __future__ import annotations

from contextlib import suppress
from datetime import date
from typing import TYPE_CHECKING

from homeassistant.components.date import DateEntity
from homeassistant.helpers.restore_state import RestoreEntity
from homeassistant.util import dt as dt_util

from .history import DAY_KEY, device_info

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .coordinator import InsightsConfigEntry


async def async_setup_entry(
    _hass: HomeAssistant,
    entry: InsightsConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    async_add_entities([HistoryDay(entry.entry_id)])


class HistoryDay(DateEntity, RestoreEntity):
    """The day the History cards' period is around. A day after today is
    taken as today: there is nothing to show for it yet."""

    _attr_has_entity_name = True
    _attr_translation_key = DAY_KEY
    _attr_icon = "mdi:calendar"

    def __init__(self, entry_id: str) -> None:
        self._attr_unique_id = f"{entry_id}_{DAY_KEY}"
        self._attr_device_info = device_info(entry_id)
        self._attr_native_value = dt_util.now().date()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        last = await self.async_get_last_state()
        if last is not None:
            with suppress(ValueError):
                self._attr_native_value = min(
                    date.fromisoformat(last.state), dt_util.now().date()
                )

    async def async_set_value(self, value: date) -> None:
        self._attr_native_value = min(value, dt_util.now().date())
        self.async_write_ha_state()
