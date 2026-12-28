"""Signals on trial, and every update of today's forecast, kept in .storage.

The recorder keeps presence, cloud cover and an appliance's remaining time for
days only, too short to tell whether they explain what the estimate misses. So
each is noted once an hour, and Solcast's forecast for today whenever it changes.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any

import numpy as np
from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.const import ATTR_DEVICE_CLASS, STATE_HOME, STATE_ON
from homeassistant.core import HomeAssistant, State
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import CONF_SIGNALS, DOMAIN
from .core.estimate import HOURS
from .core.trials import Trial, judge

if TYPE_CHECKING:
    from .coordinator import InsightsConfigEntry
    from .core.estimate import Floats, Learned
    from .core.forecast import PvForecast

STORAGE_VERSION = 1
KEEP_DAYS = 120
SAVE_DELAY_S = 300
MAX_SIGNALS = 20
HOME_ZONE = "zone.home"
CLOUD_COVER = "cloud_coverage"
ON_STATES = (STATE_ON, STATE_HOME)
OFF_STATES = ("off", "not_home")
WEEKEND = "weekend"
UPDATES = "solcast_update"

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


def _optional(hours: list[float] | None) -> Day | None:
    return None if hours is None else list(hours)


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
        self.sun_trials: tuple[Trial, ...] = ()
        self.use_trials: tuple[Trial, ...] = ()
        self.judged_on: date | None = None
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

    def _derived(self, day: date, forecast: Day | None) -> dict[str, Day]:
        """Signals made from what is known anyway: whether it is a weekend, and
        what Solcast's updates since the morning say of the rest of the day."""
        out: dict[str, Day] = {WEEKEND: [float(day.weekday() >= 5)] * HOURS}
        updates = self.log.updates.get(day.isoformat())
        if not updates or not forecast:
            return out
        changed: Day = [None] * HOURS
        for hour in range(1, HOURS):
            before = [u for u in updates if datetime.fromisoformat(u[0]).hour < hour]
            if before and all(kwh is not None for kwh in forecast):
                left = sum(kwh or 0.0 for kwh in forecast[hour:])
                now_left = sum(before[-1][1][hour:])
                changed[hour] = round(math.log((now_left + 0.3) / (left + 0.3)), 3)
        out[UPDATES] = changed
        return out

    def by_day(
        self, days: tuple[date, ...], mornings: Mapping[date, list[float]]
    ) -> dict[str, Floats]:
        """Every signal's value at each hour of these days: (days, 24)."""
        empty: Day = [None] * HOURS
        rows: dict[str, list[Day]] = {
            entity_id: [by_day.get(d.isoformat(), empty) for d in days]
            for entity_id, by_day in self.log.signals.items()
        }
        for k, day in enumerate(days):
            for name, row in self._derived(day, _optional(mornings.get(day))).items():
                rows.setdefault(name, [empty] * len(days))[k] = row
        return {name: np.array(row, dtype=float) for name, row in rows.items()}

    def judge(self, learned: Learned, rows: Mapping[str, Floats]) -> None:
        """Judge every signal on what the estimate missed on past days: for the
        executor, once a day."""
        sun, use = learned.missed()
        self.sun_trials, self.use_trials = judge(rows, sun), judge(rows, use)
        self.judged_on = learned.today

    def hints(self, morning: Day | None) -> tuple[float, float]:
        """What the signals that earned their place say of the next hours: for
        the sun as a log, for the house in kW."""
        now = dt_util.now()
        today = now.date()
        values = {
            entity_id: by_day.get(today.isoformat())
            for entity_id, by_day in self.log.signals.items()
        } | dict(self._derived(today, morning))

        def total(trials: tuple[Trial, ...]) -> float:
            return sum(
                t.adds(now.hour, day[now.hour])
                for t in trials
                if t.used and (day := values.get(t.signal))
            )

        return total(self.sun_trials), total(self.use_trials)

    def trials(self) -> dict[str, list[dict[str, Any]]]:
        """How each signal does so far, for diagnostics and the sensor."""

        def pct(value: float | None) -> float | None:
            return None if value is None else round(value, 1)

        return {
            name: [
                {
                    "signal": t.signal,
                    "days": t.days,
                    "gain_pct": pct(t.gain_pct),
                    "luck_pct": pct(t.luck_pct),
                    "used": t.used,
                }
                for t in trials
            ]
            for name, trials in (("sun", self.sun_trials), ("house", self.use_trials))
        }

    def summary(self) -> dict[str, Any]:
        """For diagnostics: how many hours of each signal are kept, and how
        each one does."""
        return {
            "trials": self.trials(),
            "hours": {
                entity_id: sum(v is not None for day in days.values() for v in day)
                for entity_id, days in sorted(self.log.signals.items())
            },
            "forecast_updates": sum(len(u) for u in self.log.updates.values()),
            "days": len(self.log.updates),
        }
