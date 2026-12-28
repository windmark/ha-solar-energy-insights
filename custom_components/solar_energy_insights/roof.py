"""The roof check in Home Assistant: the strings' readings from the recorder,
and the few alerts worth acting on. Each is told once, as an event and under
Settings, Repairs, and goes away by itself. The rules are in core/roof."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.const import UnitOfElectricPotential, UnitOfPower
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util

from .const import BACKFILL_DAYS, CONF_SOLAR_POWER, DOMAIN, EVENT_ALERT
from .core.roof import (
    Alert,
    Reading,
    StringHealth,
    StringInfo,
    battery_alert,
    grid_alert,
    health,
    health_dict,
    pair,
    string_alerts,
)
from .dashboard import (
    comparisons,
    configured_strings,
    string_kwp,
    string_panel_w_key,
    string_panels_key,
    string_roof_key,
)
from .discovery import string_voltage_key
from .strings import power_kw

if TYPE_CHECKING:
    from collections.abc import Mapping

    from homeassistant.config_entries import ConfigEntry

    from .coordinator import InsightsCoordinator

# The strings' last hours decide whether one is dead; every day on record
# tells their usual voltage.
RECENT = timedelta(days=3)
# Back within this long, it is the same trouble and isn't told again.
SAME_TROUBLE = timedelta(days=7)
GRID_TOO_HIGH = 102
# A gap longer than this between two looks isn't counted as lost.
MAX_STEP = timedelta(minutes=10)


def string_infos(entry: ConfigEntry) -> list[StringInfo]:
    """The strings as set up. Twins are the ones matched in the options, else
    those with the same panels on the same roof."""
    options = entry.options
    strings = configured_strings(entry)
    numbers = [s["n"] for s in strings]
    matched = comparisons(options, numbers)["matched"]

    def alike(a: int, b: int) -> bool:
        if a == b:
            return False
        if matched:
            return a in matched and b in matched
        return all(
            options.get(key(a)) and options.get(key(a)) == options.get(key(b))
            for key in (string_roof_key, string_panel_w_key)
        )

    return [
        StringInfo(
            s["n"],
            s["name"],
            string_kwp(options, s["n"]),
            int(panels) if (panels := options.get(string_panels_key(s["n"]))) else None,
            tuple(n for n in numbers if alike(s["n"], n)),
        )
        for s in strings
    ]


class Roof:
    def __init__(self, coordinator: InsightsCoordinator) -> None:
        self.c = coordinator
        self.hours: dict[datetime, dict[int, Reading]] = {}
        self.strings: list[StringHealth] = []
        self.alerts: list[Alert] = []
        self._string_alerts: list[Alert] = []
        self._read_all_on: date | None = None
        self._looked: datetime | None = None

    @property
    def _today(self) -> date:
        return dt_util.as_local(dt_util.utcnow()).date()

    async def async_read(self, start: datetime) -> dict[datetime, dict[int, Reading]]:
        """The strings' hourly readings from *start* on, by local hour."""
        entry = self.c.config_entry
        power = {s["power"]: s["n"] for s in configured_strings(entry)}
        volts = {
            n: entity_id
            for n in power.values()
            if (entity_id := entry.options.get(string_voltage_key(n)))
        }
        if not power:
            return {}
        rows = await get_instance(self.c.hass).async_add_executor_job(
            statistics_during_period,
            self.c.hass,
            start,
            None,
            {*power, *volts.values()},
            "hour",
            {
                "power": UnitOfPower.KILO_WATT,
                "voltage": UnitOfElectricPotential.VOLT,
            },
            {"mean", "max"},
        )
        means = {
            n: {r["start"]: r.get("mean") for r in rows.get(entity_id, [])}
            for n, entity_id in volts.items()
        }
        out: dict[datetime, dict[int, Reading]] = {}
        for entity_id, n in power.items():
            for r in rows.get(entity_id, []):
                if (mean := r.get("mean")) is None:
                    continue
                peak = r.get("max")
                at = dt_util.utc_from_timestamp(r["start"]).astimezone(self.c.tz)
                out.setdefault(at, {})[n] = Reading(
                    mean,
                    mean if peak is None else peak,
                    means.get(n, {}).get(r["start"]),
                )
        return out

    async def async_update(self) -> None:
        """With each new hour: everything on record once a day, then only what
        was added."""
        today = self._today
        if self._read_all_on != today:
            start = dt_util.utcnow() - timedelta(days=BACKFILL_DAYS)
            self.hours = await self.async_read(start)
            self._read_all_on = today
        elif self.hours:
            self.hours.update(await self.async_read(max(self.hours)))
        infos = string_infos(self.c.config_entry)
        hours = dict(self.hours)
        held = self.c.memory.memory.usual_volts
        self.strings = await self.c.hass.async_add_executor_job(
            health, hours, infos, dict(held)
        )
        self._string_alerts = string_alerts(self.strings, infos, today)
        lost = {
            pair(s.n, s.drift.twin): s.drift.usual
            for s in self.strings
            if s.drift is not None and s.drift.lost
        }
        if lost != held:
            self.c.memory.memory.usual_volts = lost
            self.c.memory.async_save_later()

    def _sun_kw(self) -> float | None:
        entity_id = self.c.config_entry.options.get(CONF_SOLAR_POWER)
        return power_kw(self.c.hass.states.get(entity_id)) if entity_id else None

    def watch(self) -> None:
        """With each update of the plan: what can't wait for the hour."""
        now = dt_util.utcnow()
        self._count_grid_stops(now)
        away = (
            now - self.c.away_since
            if self.c.battery_lost and self.c.away_since is not None
            else None
        )
        stops = {
            date.fromisoformat(day): kwh
            for day, kwh in self.c.memory.memory.grid_stops.items()
        }
        found = [
            *self._string_alerts,
            # One switched off on purpose is no trouble.
            None
            if self.c.battery_switched_off
            else battery_alert(
                away,
                self._sun_kw(),
                told=any(a.key == "battery_away" for a in self.alerts),
            ),
            grid_alert(stops, self._today),
        ]
        self._settle([a for a in found if a is not None], now)

    def _count_grid_stops(self, now: datetime) -> None:
        """What the sun would have given while the inverter stood still for
        the grid's voltage."""
        before, self._looked = self._looked, now
        if before is None or GRID_TOO_HIGH not in self.c.fault_codes():
            return
        step = min(now - before, MAX_STEP)
        expected = self.c.forecast().energy(now - step, now)
        made = (self._sun_kw() or 0.0) * step.total_seconds() / 3600
        lost = expected - made
        if lost <= 0:
            return
        stops = self.c.memory.memory.grid_stops
        day = self._today.isoformat()
        stops[day] = round(stops.get(day, 0.0) + lost, 4)
        self.c.memory.async_save_later()

    def _settle(self, found: list[Alert], now: datetime) -> None:
        """Tells what is new and takes back what is over."""
        self.alerts = found
        kept = self.c.memory.memory.alerts
        active = {a.key for a in found}
        changed = False
        for alert in found:
            ir.async_create_issue(
                self.c.hass,
                DOMAIN,
                self._issue(alert.key),
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="alert",
                translation_placeholders={
                    "title": alert.title,
                    "message": alert.message,
                    "action": alert.action,
                },
            )
            before = kept.get(alert.key)
            if before is not None and before.get("ended") is None:
                continue
            changed = True
            again = before is not None and now - SAME_TROUBLE < datetime.fromisoformat(
                before["ended"]
            )
            kept[alert.key] = {"since": now.isoformat(), "ended": None}
            if not again:
                self._fire("on", alert.as_dict())
        for key, state in kept.items():
            if key in active or state.get("ended") is not None:
                continue
            if key.startswith("string_") and self._read_all_on is None:
                # Not looked at yet since the start: nothing is over.
                continue
            changed = True
            state["ended"] = now.isoformat()
            ir.async_delete_issue(self.c.hass, DOMAIN, self._issue(key))
            self._fire("off", {"key": key})
        if changed:
            self.c.memory.async_save_later()

    def _issue(self, key: str) -> str:
        return f"alert_{key}_{self.c.config_entry.entry_id}"

    def _fire(self, state: str, data: Mapping[str, Any]) -> None:
        self.c.hass.bus.async_fire(EVENT_ALERT, {"state": state, **data})

    def as_dict(self) -> dict[str, Any]:
        kept = self.c.memory.memory.alerts
        return {
            "strings": [health_dict(s) for s in self.strings],
            "alerts": [
                {**a.as_dict(), "since": kept.get(a.key, {}).get("since")}
                for a in self.alerts
            ],
            "read_until": max(self.hours).isoformat() if self.hours else None,
        }
