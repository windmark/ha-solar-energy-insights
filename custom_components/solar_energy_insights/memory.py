"""What the recorder can't give back, kept in .storage."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .const import DOMAIN

STORAGE_VERSION = 1
KEEP_DAYS = 90
SAVE_DELAY_S = 60


@dataclass
class Memory:
    # capacity_kwh, soc_pct, reserve_pct: stand in while the battery is switched off.
    battery: dict[str, float] = field(default_factory=dict)
    # The house counter at sunset: {"day", "counter", "at"}.
    evening: dict[str, Any] = field(default_factory=dict)
    # "day|name" → the frozen forecast, and its judgement.
    checkpoints: dict[str, dict[str, Any]] = field(default_factory=dict)
    judged: dict[str, dict[str, Any]] = field(default_factory=dict)
    # The solar counter at the start of the day: {"day", "counter", "at"}.
    solar_day: dict[str, Any] = field(default_factory=dict)
    # Day → [[start, p50, p10, p90], …] as Solcast had it that morning.
    forecasts: dict[str, list[list[Any]]] = field(default_factory=dict)
    # Day → {"at": when, "full_at": time or None}, said in the morning.
    days: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Day → {"at": when, "spare_kwh": …, "lasts": …, "outlook": …}, said at 21:00.
    nights: dict[str, dict[str, Any]] = field(default_factory=dict)
    # What was announced is kept so a restart or rebuild doesn't announce it again.
    facts: dict[str, dict[str, Any]] = field(default_factory=dict)
    quests: dict[str, dict[str, Any]] = field(default_factory=dict)
    announced: dict[str, Any] | None = None
    # What was announced in the last two days, with when, for the dashboard.
    moments: list[dict[str, Any]] = field(default_factory=list)
    # Closed weeks, months and years, by key: when each recap got ready, None
    # for those already over when the first ones were told.
    recaps: dict[str, str | None] = field(default_factory=dict)
    # The roof as Solcast last described it, for the minutes after a restart
    # before it does again: {"sites": [entity, …], "planes": [[…], …]}.
    roof: dict[str, Any] = field(default_factory=dict)
    # Alerts by key: {"since", "told", "ended", …}; a told one isn't told again.
    alerts: dict[str, dict[str, Any]] = field(default_factory=dict)
    # The usual voltage ratio of a string pair, held while an alert is open.
    usual_volts: dict[str, float] = field(default_factory=dict)
    # Day → solar lost to high grid voltage, kWh.
    grid_stops: dict[str, float] = field(default_factory=dict)
    facts_version: int = 0
    # The counters the facts were built from; None if saved before it was kept.
    facts_from: list[str] | None = None

    def prune(self, today: date) -> None:
        oldest = (today - timedelta(days=KEEP_DAYS)).isoformat()
        for book in (self.forecasts, self.days, self.nights, self.grid_stops):
            for key in [k for k in book if k < oldest]:
                del book[key]

    def as_dict(self) -> dict[str, Any]:
        return {
            "forecasts": self.forecasts,
            "days": self.days,
            "nights": self.nights,
            "facts": self.facts,
            "quests": self.quests,
            "announced": self.announced,
            "moments": self.moments,
            "recaps": self.recaps,
            "roof": self.roof,
            "alerts": self.alerts,
            "usual_volts": self.usual_volts,
            "grid_stops": self.grid_stops,
            "facts_version": self.facts_version,
            "facts_from": self.facts_from,
            "battery": self.battery,
            "evening": self.evening,
            "checkpoints": self.checkpoints,
            "judged": self.judged,
            "solar_day": self.solar_day,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> Memory:
        if not data:
            return cls()
        return cls(
            forecasts=dict(data.get("forecasts") or {}),
            days=dict(data.get("days") or {}),
            nights=dict(data.get("nights") or {}),
            facts=dict(data.get("facts") or {}),
            quests=dict(data.get("quests") or {}),
            announced=data.get("announced"),
            moments=list(data.get("moments") or []),
            recaps=dict(data.get("recaps") or {}),
            roof=dict(data.get("roof") or {}),
            alerts=dict(data.get("alerts") or {}),
            usual_volts=dict(data.get("usual_volts") or {}),
            grid_stops=dict(data.get("grid_stops") or {}),
            facts_version=int(data.get("facts_version") or 0),
            facts_from=data.get("facts_from"),
            battery={k: float(v) for k, v in (data.get("battery") or {}).items()},
            evening=dict(data.get("evening") or {}),
            checkpoints=dict(data.get("checkpoints") or {}),
            judged=dict(data.get("judged") or {}),
            solar_day=dict(data.get("solar_day") or {}),
        )


class MemoryStore:
    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}"
        )
        self.memory = Memory()

    async def async_load(self) -> Memory:
        self.memory = Memory.from_dict(await self._store.async_load())
        return self.memory

    def async_save_later(self) -> None:
        self._store.async_delay_save(self.memory.as_dict, SAVE_DELAY_S)

    async def async_save(self) -> None:
        await self._store.async_save(self.memory.as_dict())

    async def async_remove(self) -> None:
        await self._store.async_remove()
