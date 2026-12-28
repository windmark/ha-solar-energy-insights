"""Signals on trial, and every update of today's forecast, kept in .storage.

The recorder keeps presence, cloud cover and an appliance's remaining time for
days only, too short to tell whether they explain what the estimate misses. So
each is noted once an hour, and Solcast's forecast for today whenever it changes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.const import ATTR_DEVICE_CLASS, STATE_HOME, STATE_ON
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import CONF_SIGNALS, DOMAIN

if TYPE_CHECKING:
    from .coordinator import InsightsConfigEntry
    from .core.forecast import PvForecast

STORAGE_VERSION = 1
KEEP_DAYS = 120
SAVE_DELAY_S = 300
MAX_SIGNALS = 20
HOME_ZONE = "zone.home"
CLOUD_COVER = "cloud_coverage"
ON_STATES = (STATE_ON, STATE_HOME)
OFF_STATES = ("off", "not_home")

# Per local clock hour; None where nothing was read.
type Day = list[float | None]


def value_of(state: State | None, now: datetime) -> float | None:
    """A signal's value as a number: a weather entity's cloud cover, 1 or 0 for
    on and off or home and away, the hours left until a time."""
    if state is None:
        return None
    text: Any = state.state
    if state.domain == "weather":
        text = state.attributes.get(CLOUD_COVER)
    elif text in ON_STATES:
        return 1.0
    elif text in OFF_STATES:
        return 0.0
    elif state.attributes.get(ATTR_DEVICE_CLASS) == SensorDeviceClass.TIMESTAMP:
        until = dt_util.parse_datetime(str(text))
        if until is None:
            return None
        return round(max((until - now).total_seconds() / 3600, 0.0), 2)
    try:
        value = float(text)
    except TypeError, ValueError:
        return None
    # "nan" and "inf" are numbers to float().
    return round(value, 3) if abs(value) < 1e12 else None


@dataclass
class SignalLog:
    # Entity id → day → its value at each hour.
    signals: dict[str, dict[str, Day]] = field(default_factory=dict)
    # Day → [[when, kWh expected per hour, low total, high total], …].
    updates: dict[str, list[list[Any]]] = field(default_factory=dict)

    def note(self, entity_id: str, now: datetime, value: float | None) -> bool:
        """Keep the hour's first value; whether it was new."""
        if value is None:
            return False
        day = self.signals.setdefault(entity_id, {}).setdefault(
            now.date().isoformat(), [None] * 24
        )
        if day[now.hour] is not None:
            return False
        day[now.hour] = value
        return True

    def note_forecast(self, forecast: PvForecast, now: datetime) -> bool:
        """Keep today's forecast if it is another than the last one kept."""
        hours, low, high = [0.0] * 24, 0.0, 0.0
        for slot in forecast.slots:
            start = slot.start.astimezone(now.tzinfo)
            if start.date() == now.date():
                hours[start.hour] += slot.p50 / 2
                low += slot.p10 / 2
                high += slot.p90 / 2
        if not any(hours):
            return False
        entry = [[round(h, 2) for h in hours], round(low, 2), round(high, 2)]
        kept = self.updates.setdefault(now.date().isoformat(), [])
        if kept and kept[-1][1:] == entry:
            return False
        kept.append([now.isoformat(), *entry])
        return True

    def prune(self, today: date) -> None:
        oldest = (today - timedelta(days=KEEP_DAYS)).isoformat()
        self.updates = {d: v for d, v in self.updates.items() if d >= oldest}
        recent = {
            entity_id: {d: v for d, v in days.items() if d >= oldest}
            for entity_id, days in self.signals.items()
        }
        self.signals = {k: v for k, v in recent.items() if v}


class Signals:
    """The log in Home Assistant: which signals, when they are read, and where
    they are kept."""

    def __init__(self, hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
        self.hass = hass
        self.entry = entry
        self.log = SignalLog()
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, f"{DOMAIN}.{entry.entry_id}.signals"
        )

    async def async_load(self) -> None:
        data = await self._store.async_load() or {}
        self.log = SignalLog(
            dict(data.get("signals") or {}), dict(data.get("updates") or {})
        )

    def _as_dict(self) -> dict[str, Any]:
        return {"signals": self.log.signals, "updates": self.log.updates}

    async def async_save(self) -> None:
        await self._store.async_save(self._as_dict())

    async def async_remove(self) -> None:
        await self._store.async_remove()

    def entities(self) -> list[str]:
        """Who is home and the cloud cover, and the ones chosen in the settings."""
        weather = [
            s.entity_id
            for s in self.hass.states.async_all("weather")
            if s.attributes.get(CLOUD_COVER) is not None
        ]
        chosen = self.entry.options.get(CONF_SIGNALS) or []
        return list(dict.fromkeys([*chosen, HOME_ZONE, *sorted(weather)]))[:MAX_SIGNALS]

    def observe(self, forecast: PvForecast) -> None:
        now = dt_util.now()
        new = [
            self.log.note(
                entity_id, now, value_of(self.hass.states.get(entity_id), now)
            )
            for entity_id in self.entities()
        ]
        if self.log.note_forecast(forecast, now) or any(new):
            self.log.prune(now.date())
            self._store.async_delay_save(self._as_dict, SAVE_DELAY_S)

    def summary(self) -> dict[str, Any]:
        """For diagnostics: how many hours of each signal are kept."""
        return {
            "hours": {
                entity_id: sum(v is not None for day in days.values() for v in day)
                for entity_id, days in sorted(self.log.signals.items())
            },
            "forecast_updates": sum(len(u) for u in self.log.updates.values()),
            "days": len(self.log.updates),
        }
