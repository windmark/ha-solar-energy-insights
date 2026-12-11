"""The History page's period and day, as this integration's own entities.

The History cards show a day, week, month or year around a day. Both are kept
here, a select and a date entity restored across restarts, so no helper has to
be made by hand; the cards read their entity ids from the dashboard config.
"""

from __future__ import annotations

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo

from .const import DOMAIN

PERIOD_KEY = "history_period"
DAY_KEY = "history_day"
# Option keys; shown translated as Day, Week, Month and Year.
PERIODS = ["day", "week", "month", "year"]


def device_info(entry_id: str) -> DeviceInfo:
    """The integration's one service device, which the sensors are on too."""
    return DeviceInfo(
        identifiers={(DOMAIN, entry_id)},
        name="Solar Energy Insights",
        entry_type=DeviceEntryType.SERVICE,
    )
