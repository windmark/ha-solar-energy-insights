"""Recomputes the plan when the battery or the forecast moves.

The only state kept is in memory and comes back from the recorder after a
restart: the house's hourly use over the last nights, re-read once an hour.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from datetime import date, datetime, timedelta
from math import nan
from typing import Any

import numpy as np
from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import (
    UnitOfEnergy,
    UnitOfPower,
)
from homeassistant.core import (
    Event,
    EventStateChangedData,
    HomeAssistant,
    callback,
)
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.sun import get_astral_event_date, get_astral_event_next
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed
from homeassistant.util import dt as dt_util

from .achievements import Achievements
from .answers import AnswersMixin
from .appliance import appliance_energies, appliance_run, appliances
from .const import (
    BACKTEST_EVENINGS,
    CONF_APPLIANCE_ENERGY,
    CONF_BATTERY_CAPACITY,
    CONF_BATTERY_CONNECTED,
    CONF_BATTERY_DISCHARGED_ENERGY,
    CONF_BATTERY_RESERVE,
    CONF_BATTERY_SOC,
    CONF_CHARGE_LIMIT,
    CONF_FAULT_CODES,
    CONF_FEED_IN_CAP,
    CONF_FEED_IN_ENTITY,
    CONF_GRID_POWER,
    CONF_HOUSE_ENERGY,
    CONF_PRICE_ENTITY,
    CONF_SOLAR_POWER,
    CONF_SOLCAST_TODAY,
    CONF_SOLCAST_TOMORROW,
    DOMAIN,
    EVENT_FREE_POWER,
    HISTORY_MINUTE,
    LIVE_COOLDOWN_S,
    LIVE_INTERVAL_MIN,
)
from .core import live
from .core.appliances import runs_in
from .core.backtest import (
    EVENING,
    Calibration,
    Evening,
    calibrate,
    clean_lows,
    floor_between,
)
from .core.battery import Rate
from .core.changes import Answers, Change
from .core.curtailment import Curtailed, Reading, curtailed
from .core.estimate import JUDGED_FROM_KWH, Expected
from .core.forecast import PvForecast
from .core.live import FullScore, NightScore
from .core.nights import (
    Appliance,
    HourlyUse,
    after_runs_today,
    hourly_use,
    plausible,
    without,
)
from .core.plan import HEAVY_SHARE, Plan, PlanInputs, plan
from .core.sky import Sky
from .core.snapshot import to_snapshot
from .core.summary import CHARGE_BOUNDS, FILL_BOUNDS, Call, call
from .core.trials import holds
from .forecast_checkpoints import Checkpoints
from .memory import MemoryStore
from .recaps import Recaps
from .roof import Roof
from .scenario_lab import ScenarioLab
from .signals import Signals

_LOGGER = logging.getLogger(__name__)

type InsightsConfigEntry = ConfigEntry[InsightsCoordinator]


APPLIANCE_RUN_DAYS = timedelta(days=10)
# From sunset to sunrise, in the longest night.
NIGHT_AT_MOST = timedelta(hours=18)


class InsightsCoordinator(AnswersMixin, DataUpdateCoordinator[Plan]):
    config_entry: InsightsConfigEntry

    def __init__(self, hass: HomeAssistant, entry: InsightsConfigEntry) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=timedelta(minutes=LIVE_INTERVAL_MIN),
            request_refresh_debouncer=Debouncer(
                hass, _LOGGER, cooldown=LIVE_COOLDOWN_S, immediate=True
            ),
        )
        self.use: HourlyUse = {}
        # Each appliance counter's hourly use, by entity id.
        self.appliance_use: dict[str, HourlyUse] = {}
        # Each appliance counter's recent runs, (kWh, hours), oldest first.
        self.appliance_runs: dict[str, list[tuple[float, float]]] = {}
        self._use_until: datetime | None = None
        self.calibration: Calibration | None = None
        self.evenings: list[Evening] = []
        self.corrected_readings = 0
        # Unmetered load, learned from real nights.
        self.standby_kw = 0.0
        self.heavy_share = HEAVY_SHARE
        # What the recorder can't give back: morning forecasts and our own answers.
        self.memory = MemoryStore(hass, entry.entry_id)
        # Set while a setting entity saves its option, so it doesn't reload.
        self.quiet_options = False
        # On top of it, for the weather Solcast misses.
        self.sky = Sky.none()
        self.live_nights: NightScore | None = None
        self.live_full: FullScore | None = None
        self.achievements = Achievements(self)
        self.recaps = Recaps(self)
        self.roof = Roof(self)
        self.checkpoints = Checkpoints(self)
        self.scenario_lab = ScenarioLab(self)
        self.signals = Signals(hass, entry)
        # What the signals in use add to the next hours: the sun's log, and kW.
        self.hints = (0.0, 0.0)
        # For an exact replay in diagnostics.
        self.last_inputs: PlanInputs | None = None
        # Readings taken from memory because the battery reports none right now.
        self.remembered: set[str] = set()
        # None by day.
        self.evening_used_kwh: float | None = None
        self.calls: list[live.Call] = []
        self._recent_answers: list[Answers] = []
        self.changes: dict[str, Change] = {}
        self.limits_seen: list[tuple[datetime, float]] = []
        self.held_pct: float | None = None
        self.battery_lost = False
        self.battery_asleep = False
        self.battery_switched_off = False
        self.away_since: datetime | None = None
        self.soc_steady: tuple[float, datetime] | None = None
        self.soc_awake_pct: float | None = None
        # Whether the battery charges more and fills by sunset, as last said.
        self.charge_call: Call | None = None
        self.fill_call: Call | None = None
        self._called_for: date | None = None
        # On the grid until sunrise: since when. None while the battery gives,
        # and without its discharge counter.
        self.grid_since: datetime | None = None
        self._grid_since_for: datetime | None = None
        self.charging_kw: float | None = None
        self._charge_seen: list[tuple[datetime, float]] = []
        # Solar curtailed at the feed-in cap today; None without a cap or the
        # power readings it needs.
        self.curtailed: Curtailed | None = None
        # The five-minute slot and cap it was last estimated for.
        self._curtailed_for: tuple[datetime, float] | None = None

    def inputs(
        self,
        extra: Rate | None = None,
        now: datetime | None = None,
        without_runs: Iterable[str] = (),
    ) -> PlanInputs:
        """The plan's inputs; *without_runs* takes those appliance counters'
        past use out of the house's, for a night with one of their runs added."""
        now = now or dt_util.utcnow()
        taken = [self.appliance_use[e] for e in without_runs if e in self.appliance_use]
        battery = self.battery()
        sunrise = get_astral_event_next(self.hass, "sunrise", now)
        local = dt_util.as_local(now)
        use = after_runs_today(
            self.use,
            self.counted_appliances(),
            local.date(),
            local.hour,
            dt_util.as_local(sunrise).hour,
        )
        return PlanInputs(
            now=now,
            tz=self.tz,
            sunrise=sunrise,
            sunset=get_astral_event_next(self.hass, "sunset", now),
            battery=battery,
            charge_limit_now_pct=self.charge_limit_now(battery.floor_pct),
            pv=self.forecast(),
            use=without(use, *taken) if taken else use,
            nights=self.nights,
            solar_from_kw=self.solar_from_kw,
            export_kw=self._export_kw(),
            extra=extra,
            standby_kw=self.standby_kw,
            heavy_share=self.heavy_share,
            export_cap_kw=self.export_cap_kw(),
            expected=self.expected(local),
        )

    def expected(self, now: datetime) -> Expected | None:
        """What the estimate takes for the house in the hours ahead, once the
        panels can tell how the day goes, and how past days went beside it."""
        learned = self.sky.learned
        if learned is None or not (learned.sun_ready and learned.use_ready):
            return None
        start = now.replace(minute=0, second=0, microsecond=0)
        today, hour = now.date(), now.hour
        # Only while the panels tell: at dusk and in the evening the usual use
        # does better, and that is also what past days are compared with then.
        before = self.base_forecast().energy(start - timedelta(hours=1), start)
        judged = self.sky.follows and before >= JUDGED_FROM_KWH and hour > 0
        misses = learned.misses(hour, start, judged=judged)
        if not judged:
            return Expected(start, None, misses)
        # The hour just over is in the recorder a few minutes into this one.
        known = hour if (today, hour - 1) in self.use else hour - 1
        if known < 1:
            return Expected(start, None, misses)
        runs = [
            sum(use.get((today, h), 0.0) for use in self.appliance_use.values())
            for h in range(24)
        ]
        base = [
            max(self.use.get((today, h), nan) - runs[h], 0.0)
            if (today, h) in self.use
            else nan
            for h in range(24)
        ]
        ahead = learned.use_ahead(np.array(base), np.array(runs), known)
        use_kw = tuple(
            max(float(kw) + self.hints[1] * holds(k + 0.5), 0.0)
            for k, kw in enumerate(ahead[hour - known :])
        )
        return Expected(start, use_kw, misses)

    def counted_appliances(self) -> list[Appliance]:
        """The appliances with their own counter, and what a run of each takes."""
        out = []
        for s in appliances(self.config_entry):
            counter = s.data.get(CONF_APPLIANCE_ENERGY)
            if counter and counter in self.appliance_use:
                run = appliance_run(s.data, self.appliance_runs.get(counter))
                out.append(Appliance(self.appliance_use[counter], run.kwh))
        return out

    async def async_refresh_history(self) -> None:
        """Re-read the history now, whether or not a new hour has been recorded."""
        self._use_until = None
        await self.async_load_use()

    async def async_load_use(self) -> None:
        """Re-read the house's hourly use once the recorder has a new hour.

        If the recorder cannot answer (it can be busy), the history already read
        is kept and it is tried again on the next update: one failed read must
        not take every answer away.
        """
        now = dt_util.utcnow()
        hour = now.replace(minute=0, second=0, microsecond=0)
        if now.minute < HISTORY_MINUTE:
            hour -= timedelta(hours=1)
        if self._use_until == hour:
            return
        try:
            await self._async_read_history(now, hour)
        except Exception as err:
            if not self.use:
                raise UpdateFailed(f"Could not read history: {err}") from err
            _LOGGER.warning("Could not read history, keeping what was read: %s", err)
            return
        self._use_until = hour

    async def _async_read_history(self, now: datetime, hour: datetime) -> None:
        house = self.config_entry.data[CONF_HOUSE_ENERGY]
        soc = self.config_entry.data[CONF_BATTERY_SOC]
        reserve = self.config_entry.data.get(CONF_BATTERY_RESERVE)
        start = hour - timedelta(days=self.nights + BACKTEST_EVENINGS + 2)
        energies = set(appliance_energies(self.config_entry))
        rows = await get_instance(self.hass).async_add_executor_job(
            statistics_during_period,
            self.hass,
            start,
            hour,
            {house, soc} | energies | ({reserve} if reserve else set()),
            "hour",
            {"energy": UnitOfEnergy.KILO_WATT_HOUR},
            {"change", "state", "min", "mean", "max"},
        )
        house_rows = rows.get(house, [])
        changes = {
            dt_util.utc_from_timestamp(row["start"]): change
            for row in house_rows
            if (change := row.get("change")) is not None
        }
        # Glitches are told by the counter's own typical hour, not a fixed
        # cap: a wallbox charging all night is a real 22 kWh hour.
        self.use = hourly_use(plausible(changes), self.tz, max_kwh=None)
        self.appliance_use = {
            entity_id: hourly_use(
                plausible(
                    {
                        dt_util.utc_from_timestamp(row["start"]): change
                        for row in rows.get(entity_id, [])
                        if (change := row.get("change")) is not None
                    }
                ),
                self.tz,
                max_kwh=None,
            )
            for entity_id in energies
        }
        if energies:
            # Five-minute statistics are kept about ten days: enough for runs.
            slots = await get_instance(self.hass).async_add_executor_job(
                statistics_during_period,
                self.hass,
                now - APPLIANCE_RUN_DAYS,
                now,
                energies,
                "5minute",
                {"energy": UnitOfEnergy.KILO_WATT_HOUR},
                {"change"},
            )
            self.appliance_runs = {
                entity_id: runs_in(
                    {
                        dt_util.utc_from_timestamp(row["start"]): change
                        for row in slots.get(entity_id, [])
                        if (change := row.get("change")) is not None
                    },
                    until=now,
                )
                for entity_id in energies
            }
        else:
            self.appliance_runs = {}
        soc_hours = {
            dt_util.utc_from_timestamp(row["start"]): (row.get("min"), row.get("mean"))
            for row in rows.get(soc, [])
        }
        floors = self.floors_from(rows.get(reserve or "", []))
        await self._async_calibrate(soc_hours, floors, now)
        await self._async_score_live(rows, soc, now)
        try:
            await self.achievements.async_update()
        except Exception:
            _LOGGER.exception("Could not update achievements")
        try:
            self.recaps.update()
        except Exception:
            _LOGGER.exception("Could not ready the recaps")
        try:
            await self.roof.async_update()
        except Exception:
            _LOGGER.exception("Could not check the roof")
        try:
            await self.checkpoints.async_update()
        except Exception:
            _LOGGER.exception("Could not judge the forecast checkpoints")

    def night_floor(
        self, day: date, floors: Mapping[datetime, float], sunrise: datetime
    ) -> float | None:
        """The battery's floor the night of *day*: from the recorder, else as
        kept with that night's answer."""
        start = datetime.combine(day, EVENING, self.tz)
        floor = floor_between(floors, start, sunrise)
        if floor is None:
            kept = self.memory.memory.nights.get(day.isoformat()) or {}
            floor = kept.get("reserve_pct")
        return floor

    def _evenings(
        self,
        lows: dict[datetime, float],
        floors: Mapping[datetime, float],
        now: datetime,
    ) -> list[Evening]:
        """What the battery did on recent nights, from its hourly lowest level."""
        out = []
        today = dt_util.as_local(now).date()
        for back in range(BACKTEST_EVENINGS, 0, -1):
            day = today - timedelta(days=back)
            sunrise = get_astral_event_date(
                self.hass, "sunrise", day + timedelta(days=1)
            )
            if sunrise is None or sunrise > now:
                continue
            start = datetime.combine(day, EVENING, self.tz)
            # The battery at 21:00: the lowest level in the hour before, as it drains.
            before = lows.get(start - timedelta(hours=1))
            night = [low for t, low in lows.items() if start <= t < sunrise]
            if before is None or not night:
                continue
            floor = self.night_floor(day, floors, sunrise)
            out.append(Evening(day, before, sunrise, min(night), floor))
        return out

    async def _async_calibrate(
        self,
        soc_hours: dict[datetime, tuple[float | None, float | None]],
        floors: Mapping[datetime, float],
        now: datetime,
    ) -> None:
        """Learn from recent evenings: the hidden load and the heavy night."""
        try:
            battery = self.battery(as_reported=True)
        except UpdateFailed:
            return
        lows, self.corrected_readings = clean_lows(soc_hours, battery.floor_pct, floors)
        self.evenings = self._evenings(lows, floors, now)
        # A few thousand short simulations: off the event loop.
        self.calibration = await self.hass.async_add_executor_job(
            calibrate,
            self.use,
            self.tz,
            self.evenings,
            battery,
            self.nights,
            self.counted_appliances(),
        )
        self.standby_kw = self.calibration.standby_kw
        self.heavy_share = self.calibration.heavy_share

    async def _async_update_data(self) -> Plan:
        await self.async_load_use()
        previous: Plan | None = self.data
        try:
            self.signals.observe(self.raw_forecast())
            today = dt_util.now().date()
            morning = PvForecast(self.morning_slots(today)).hourly(today, self.tz)
            self.hints = self.signals.hints(list(morning))
        except Exception:
            _LOGGER.exception("Could not read the signals on trial")
            self.hints = (0.0, 0.0)
        self._observe_sky()
        self.note_charging(dt_util.utcnow())
        self.last_inputs = self.inputs()
        result = plan(self.last_inputs)
        self._call_chances(result)
        self._remember(result)
        self.evening_used_kwh = self._evening_used(self.last_inputs)
        self._note_answers(result)
        self._note_solar_day(result)
        try:
            self.roof.watch()
        except Exception:
            _LOGGER.exception("Could not look for trouble")
        # Only when it starts: not again on each restart or reload during it.
        if result.free_power and previous is not None and not previous.free_power:
            self.hass.bus.async_fire(EVENT_FREE_POWER, {})
        try:
            await self._async_curtailed()
        except Exception:
            _LOGGER.exception("Could not estimate today's curtailment")
        try:
            await self._async_grid_since(result)
        except Exception:
            _LOGGER.exception("Could not find when the battery ran out")
        return result

    async def _async_grid_since(self, p: Plan) -> None:
        """When the battery stopped tonight, from its five-minute statistics:
        the plan only looks ahead, and calls an empty battery empty now."""
        entity_id = self.config_entry.options.get(CONF_BATTERY_DISCHARGED_ENERGY)
        out = None if p.night is None else p.night.typical.reserve_at
        if not entity_id or out is None or out > p.now:
            self.grid_since = self._grid_since_for = None
            return
        now = dt_util.utcnow()
        slot = now.replace(minute=now.minute - now.minute % 5, second=0, microsecond=0)
        if self._grid_since_for == slot:
            return
        rows = await get_instance(self.hass).async_add_executor_job(
            statistics_during_period,
            self.hass,
            now - NIGHT_AT_MOST,
            now,
            {entity_id},
            "5minute",
            {"energy": UnitOfEnergy.KILO_WATT_HOUR},
            {"change"},
        )
        self._grid_since_for = slot
        given = {
            dt_util.utc_from_timestamp(row["start"]): change
            for row in rows.get(entity_id, [])
            if (change := row.get("change")) is not None
        }
        # Empty before the night began, it has been the grid since sunset: until
        # then the sun had its share.
        dusk = self._last_sunset(now)
        stopped = live.stopped_at(given)
        if not given:
            self.grid_since = None
        elif stopped is None or dusk is None:
            self.grid_since = stopped or dusk
        else:
            self.grid_since = max(stopped, dusk)

    def _last_sunset(self, now: datetime) -> datetime | None:
        today = dt_util.as_local(now).date()
        for day in (today, today - timedelta(days=1)):
            down = get_astral_event_date(self.hass, "sunset", day)
            if down is not None and down <= now:
                return down
        return None

    def _call_chances(self, p: Plan) -> None:
        """What the chances are said as: steady within a day."""
        for_day = dt_util.as_local(p.sunset).date()
        if p.spread is None or self._called_for != for_day:
            self.charge_call = self.fill_call = None
        self._called_for = for_day
        if p.spread is not None:
            self.charge_call = call(
                p.spread.chance_more, CHARGE_BOUNDS, self.charge_call
            )
            self.fill_call = call(p.spread.chance_full, FILL_BOUNDS, self.fill_call)

    def _observe_sky(self) -> None:
        """Let the weather corrections read the solar counter, against
        Solcast."""
        capped = self.curtailed is not None and self.curtailed.minutes_at_cap > 0
        self.sky = self.sky.observe(
            dt_util.utcnow(),
            self._solar_counter_kwh(),
            self.base_forecast(),
            self.tz,
            capped=capped,
            hint=self.hints[0],
        )

    async def _async_curtailed(self) -> None:
        """Estimate today's curtailment from the five-minute statistics of
        the grid and solar power."""
        cap = self.export_cap_kw()
        grid = self.config_entry.data.get(CONF_GRID_POWER)
        solar = self.config_entry.options.get(CONF_SOLAR_POWER)
        if cap is None or not grid or not solar:
            self.curtailed = None
            return
        now = dt_util.utcnow()
        # The statistics only change when a five-minute slot closes, while the
        # grid's power can refresh the plan every half minute.
        slot = now.replace(minute=now.minute - now.minute % 5, second=0, microsecond=0)
        if self._curtailed_for == (slot, cap):
            return
        rows = await get_instance(self.hass).async_add_executor_job(
            statistics_during_period,
            self.hass,
            dt_util.start_of_local_day(dt_util.as_local(now)),
            now,
            {grid, solar},
            "5minute",
            {"power": UnitOfPower.KILO_WATT},
            {"mean"},
        )
        made = {
            row["start"]: max(mean, 0.0)
            for row in rows.get(solar, [])
            if (mean := row.get("mean")) is not None
        }
        sign = 1.0 if self.exports_positive else -1.0
        readings = [
            Reading(
                dt_util.utc_from_timestamp(row["start"]),
                5.0,
                sign * mean,
                made[row["start"]],
            )
            for row in rows.get(grid, [])
            if (mean := row.get("mean")) is not None and row["start"] in made
        ]
        self.curtailed = curtailed(readings, self.forecast(), cap)
        self._curtailed_for = (slot, cap)

    def snapshot(self) -> dict[str, Any]:
        """Everything the plan shown was made from, to replay it offline."""
        if self.last_inputs is None:
            return {"error": "No plan yet"}
        try:
            reported = self.battery(as_reported=True).floor_pct
        except UpdateFailed:
            reported = None
        return to_snapshot(self.last_inputs, self.evenings, reported)

    @property
    def plan(self) -> Plan | None:
        return self.data

    @callback
    def async_follow_states(self) -> Any:
        """Recompute when anything the plan reads changes; returns the unsubscribe."""
        entity_ids = [
            entity_id
            for key in (
                CONF_BATTERY_SOC,
                CONF_BATTERY_CAPACITY,
                CONF_CHARGE_LIMIT,
                CONF_BATTERY_RESERVE,
                CONF_GRID_POWER,
                CONF_SOLCAST_TODAY,
                CONF_SOLCAST_TOMORROW,
            )
            if (entity_id := self.config_entry.data.get(key))
        ]
        entity_ids += [
            entity_id
            for key in (
                CONF_PRICE_ENTITY,
                CONF_FEED_IN_ENTITY,
                CONF_FEED_IN_CAP,
                CONF_BATTERY_CONNECTED,
                CONF_FAULT_CODES,
            )
            if (entity_id := self.config_entry.options.get(key))
        ]
        return async_track_state_change_event(
            self.hass, entity_ids, self._async_changed
        )

    @callback
    def _async_changed(self, _event: Event[EventStateChangedData]) -> None:
        self.hass.async_create_task(self.async_request_refresh())
