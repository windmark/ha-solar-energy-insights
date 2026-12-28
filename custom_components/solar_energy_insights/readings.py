"""Reading the battery, prices and counters, with the last good readings kept
for when the battery is switched off; the array and the forecast."""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from dataclasses import astuple, replace
from datetime import date, datetime, timedelta, tzinfo
from typing import TYPE_CHECKING, Any

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.history import (
    get_last_state_changes,
    state_changes_during_period,
)
from homeassistant.const import (
    STATE_OFF,
    STATE_UNAVAILABLE,
    STATE_UNKNOWN,
    SUN_EVENT_SUNRISE,
    SUN_EVENT_SUNSET,
    UnitOfPower,
)
from homeassistant.core import (
    State,
)
from homeassistant.helpers.sun import get_astral_event_date
from homeassistant.helpers.update_coordinator import UpdateFailed
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import PowerConverter

from .array import array_of
from .const import (
    CONF_ARRAY_KWP,
    CONF_BATTERY_CAPACITY,
    CONF_BATTERY_CHARGED_ENERGY,
    CONF_BATTERY_CONNECTED,
    CONF_BATTERY_DISCHARGED_ENERGY,
    CONF_BATTERY_RESERVE,
    CONF_BATTERY_SOC,
    CONF_CHARGE_LIMIT,
    CONF_FAULT_CODES,
    CONF_FEED_IN,
    CONF_FEED_IN_CAP,
    CONF_FEED_IN_ENTITY,
    CONF_GRID_POWER,
    CONF_HOUSE_ENERGY,
    CONF_IMPORT_POSITIVE,
    CONF_MAX_CHARGE,
    CONF_MAX_POWER,
    CONF_MIN_RESERVE,
    CONF_NIGHTS,
    CONF_PRICE,
    CONF_PRICE_ENTITY,
    CONF_ROUND_TRIP,
    CONF_SOLAR_ENERGY,
    CONF_SOLAR_FROM,
    CONF_SOLAR_TODAY,
    CONF_SOLCAST_SITES,
    CONF_SOLCAST_TODAY,
    CONF_SOLCAST_TOMORROW,
    DEFAULT_FEED_IN_CT,
    DEFAULT_MAX_CHARGE_PCT,
    DEFAULT_MAX_POWER_KW,
    DEFAULT_MIN_RESERVE_PCT,
    DEFAULT_NIGHTS,
    DEFAULT_PRICE_CT,
    DEFAULT_ROUND_TRIP_PCT,
    DEFAULT_SOLAR_FROM_KW,
)
from .core.array import Array, Plane
from .core.battery import Battery, held_floor
from .core.faults import NO_ANSWER, SWITCHED_OFF, codes_in
from .core.forecast import PvForecast, Slot
from .core.sky.nowcast import KEEP, Seen, remember
from .strings import energy_kwh, power_kw

# A state of charge below this, with a floor above it, is a sleeping battery,
# if it fell asleep at that floor: its last level above zero was this close to it.
SLEEPING_READING_PCT = 0.5
ASLEEP_WITHIN_PCT = 2.0
# A lost connection is said once it has lasted this long.
DISCONNECTED_FOR = timedelta(minutes=2)
# After an empty night the sun wakes the battery one to two hours after sunrise.
# One still away this long after it isn't asleep.
OVERSLEPT_AFTER = timedelta(hours=4)
# The hour in progress counts towards "today so far" once this much of it is seen.
MIN_PARTIAL_HOUR = timedelta(minutes=15)
# A battery module that sleeps drops out of the capacity the battery reports, for
# a night at a time. A capacity this much lower is believed once it has stayed so
# for this long: then a module is really gone.
CAPACITY_DROP = 0.9
CAPACITY_DROP_BELIEVED = timedelta(days=3)
# Whether the battery charges, from its counters: over about this long, at least
# this much.
CHARGING_OVER = timedelta(minutes=8)
CHARGING_SEEN = timedelta(minutes=30)
CHARGING_FROM_KW = 0.1
# The counters' readings are taken back from the recorder this often.
SEEDED_EVERY = timedelta(minutes=5)
# A charge limit lowered for part of the day, such as by an automation keeping
# room for midday, is not what the battery is meant to reach by sunset: the plan
# uses the highest the limit has been over this long.
LIMIT_WINDOW = timedelta(hours=24)

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

    from .coordinator import InsightsConfigEntry
    from .core.sky import Sky
    from .memory import MemoryStore

_LOGGER = logging.getLogger(__name__)


def _number(state: State | None) -> float | None:
    if state is None or state.state in (STATE_UNAVAILABLE, STATE_UNKNOWN, ""):
        return None
    try:
        return float(state.state)
    except ValueError:
        return None


class ReadingsMixin:
    """The coordinator's readings of the house: what it reads, and how."""

    hass: HomeAssistant
    config_entry: InsightsConfigEntry
    memory: MemoryStore
    remembered: set[str]
    sky: Sky
    # The charge limit's values over the last day: (since, %).
    limits_seen: list[tuple[datetime, float]]
    # The level the battery is held at above its floor, giving nothing; None
    # while it is not.
    held_pct: float | None
    # Whether the inverter has lost the battery above its reserve, and whether
    # it is switched off at it, as it is after every empty night.
    battery_lost: bool
    battery_asleep: bool
    battery_switched_off: bool
    away_since: datetime | None
    # The battery's level and since when it has read so, across restarts and
    # spells of being unavailable.
    soc_steady: tuple[float, datetime] | None
    # The battery's last level above zero; None while not known.
    soc_awake_pct: float | None
    # What the battery charges at now, by its counters; 0 while it doesn't, None
    # while not known.
    charging_kw: float | None
    # The counters' net over the last minutes: (when, kWh).
    _charge_seen: list[tuple[datetime, float]]

    @property
    def tz(self) -> tzinfo:
        return dt_util.get_default_time_zone()

    def _state(self, key: str) -> State | None:
        entity_id = self.config_entry.data.get(key)
        return self.hass.states.get(entity_id) if entity_id else None

    def _option(self, key: str, default: float) -> float:
        return float(self.config_entry.options.get(key, default))

    @property
    def nights(self) -> int:
        return int(self._option(CONF_NIGHTS, DEFAULT_NIGHTS))

    @property
    def solar_from_kw(self) -> float:
        return self._option(CONF_SOLAR_FROM, DEFAULT_SOLAR_FROM_KW)

    def _capacity(self) -> float | None:
        """The battery's size: what it reports, but not the smaller size it
        reports while one of its modules sleeps."""
        value = energy_kwh(self._state(CONF_BATTERY_CAPACITY))
        readings = self.memory.memory.battery
        if value is None or value <= 0:
            return self._kept_reading("capacity_kwh")
        kept = readings.get("capacity_kwh")
        if kept is not None and value < kept * CAPACITY_DROP:
            now = dt_util.utcnow().timestamp()
            since = readings.get("capacity_low_since")
            if since is None:
                readings["capacity_low_since"] = since = now
                self.memory.async_save_later()
            if now - since < CAPACITY_DROP_BELIEVED.total_seconds():
                return kept
        if readings.pop("capacity_low_since", None) is not None:
            self.memory.async_save_later()
        return self._keep_reading("capacity_kwh", value)

    def reported_floor_pct(self) -> float | None:
        """The reserve the battery reports now, or the lowest level set if that
        is higher; None without a reading."""
        reserve = _number(self._state(CONF_BATTERY_RESERVE))
        return None if reserve is None else self.floor_of(reserve)

    def floor_of(self, reserve_pct: float) -> float:
        lowest = self._option(CONF_MIN_RESERVE, DEFAULT_MIN_RESERVE_PCT)
        return max(reserve_pct, lowest)

    def floors_from(self, rows: Iterable[Mapping[str, Any]]) -> dict[datetime, float]:
        """The battery's floor each past hour, from its reserve's statistics."""
        return {
            dt_util.utc_from_timestamp(row["start"]): self.floor_of(mean)
            for row in rows
            if (mean := row.get("mean")) is not None
        }

    def note_charging(self, now: datetime) -> None:
        """Whether the battery is charging, by what its counters gained over
        the last minutes: a reading, not part of the plan."""
        charged, discharged = (
            energy_kwh(self.hass.states.get(entity_id)) if entity_id else None
            for entity_id in (
                self.config_entry.options.get(CONF_BATTERY_CHARGED_ENERGY),
                self.config_entry.options.get(CONF_BATTERY_DISCHARGED_ENERGY),
            )
        )
        if charged is None:
            self._charge_seen, self.charging_kw = [], None
            return
        net = charged - (discharged or 0.0)
        seen = [s for s in self._charge_seen if now - s[0] <= CHARGING_SEEN]
        self._charge_seen = [*seen, (now, net)]
        before = [s for s in seen if now - s[0] >= CHARGING_OVER]
        if not before:
            self.charging_kw = None
            return
        at, had = before[-1]
        kw = (net - had) / ((now - at).total_seconds() / 3600)
        self.charging_kw = round(kw, 2) if kw >= CHARGING_FROM_KW else 0.0

    def _keep_reading(self, key: str, value: float) -> float:
        """Keep a good reading, so it outlives the battery switching off."""
        readings = self.memory.memory.battery
        if readings.get(key) != value:
            readings[key] = value
            self.memory.async_save_later()
        self.remembered.discard(key)
        return value

    def _kept_reading(self, key: str) -> float | None:
        """The last good reading, while the battery reports none."""
        value = self.memory.memory.battery.get(key)
        if value is not None:
            self.remembered.add(key)
        return value

    async def async_remember_from_recorder(self) -> None:
        """Before the first plan: for any reading never stored, the entity's last
        good value in the recorder. A battery switched off below its reserve
        reports nothing, and may be off when Home Assistant starts."""
        wanted = {
            "capacity_kwh": CONF_BATTERY_CAPACITY,
            "soc_pct": CONF_BATTERY_SOC,
            "reserve_pct": CONF_BATTERY_RESERVE,
        }
        readings = self.memory.memory.battery
        for key, conf in wanted.items():
            entity_id = self.config_entry.data.get(conf)
            if key in readings or not entity_id:
                continue
            states = await get_instance(self.hass).async_add_executor_job(
                get_last_state_changes, self.hass, 50, entity_id
            )
            found = reversed(states.get(entity_id, []))
            if key == "capacity_kwh":
                # The largest: a smaller one is a battery with a sleeping module.
                sizes = [energy_kwh(state) or 0.0 for state in found]
                if (largest := max(sizes, default=0.0)) > 0:
                    readings[key] = largest
                continue
            last = next((v for s in found if (v := _number(s)) is not None), None)
            if last is not None and last >= 0:
                readings[key] = last

    def _imported_kw(self) -> float | None:
        """The grid power now, positive while importing; None without a reading."""
        state = self._state(CONF_GRID_POWER)
        value = _number(state)
        if value is None or state is None:
            return None
        unit = state.attributes.get("unit_of_measurement") or UnitOfPower.WATT
        try:
            kw = PowerConverter.convert(value, unit, UnitOfPower.KILO_WATT)
        except Exception:
            return None
        return kw if self.config_entry.options.get(CONF_IMPORT_POSITIVE, True) else -kw

    async def async_counters_from_recorder(self) -> None:
        """Before the first plan: what the solar and battery counters read over
        the last hours, so a restart doesn't forget what they just did."""
        now = dt_util.utcnow()
        options = self.config_entry.options
        found = {
            key: await self._async_readings(options.get(key), now - KEEP, now)
            for key in (
                CONF_SOLAR_ENERGY,
                CONF_BATTERY_CHARGED_ENERGY,
                CONF_BATTERY_DISCHARGED_ENERGY,
            )
        }
        seen: Seen = ()
        for t, kwh in found[CONF_SOLAR_ENERGY]:
            seen = remember(seen, t, kwh)
        self.sky = replace(self.sky, seen=seen)
        out = found[CONF_BATTERY_DISCHARGED_ENERGY]
        for t, kwh in found[CONF_BATTERY_CHARGED_ENERGY]:
            if now - t <= CHARGING_SEEN:
                gone = [v for when, v in out if when <= t]
                if gone or not out:
                    self._charge_seen.append((t, kwh - (gone[-1] if gone else 0.0)))

    async def _async_readings(
        self, entity_id: str | None, start: datetime, end: datetime
    ) -> list[tuple[datetime, float]]:
        """A counter's readings, one per five minutes: as it stood at each."""
        if not entity_id:
            return []
        changes = await get_instance(self.hass).async_add_executor_job(
            state_changes_during_period, self.hass, start, end, entity_id
        )
        states = [
            (state.last_updated, kwh)
            for state in changes.get(entity_id, [])
            if (kwh := energy_kwh(state)) is not None
        ]
        out: list[tuple[datetime, float]] = []
        k, t = -1, start
        while t <= end:
            while k + 1 < len(states) and states[k + 1][0] <= t:
                k += 1
            if k >= 0:
                out.append((t, states[k][1]))
            t += SEEDED_EVERY
        return out

    async def async_steady_from_recorder(self) -> None:
        """Before the first plan: since when the battery's level has read as it
        does now. A restart, or a spell of being unavailable, gives the entity a
        new last change though its level has not moved."""
        entity_id = self.config_entry.data.get(CONF_BATTERY_SOC)
        if not entity_id:
            return
        states = await get_instance(self.hass).async_add_executor_job(
            get_last_state_changes, self.hass, 50, entity_id
        )
        level: float | None = None
        since: datetime | None = None
        for state in reversed(states.get(entity_id, [])):
            value = _number(state)
            if value is None:
                continue
            if level is not None and value != level:
                break
            level, since = value, state.last_changed
        if level is not None and since is not None:
            self.soc_steady = (level, since)
        if self.soc_awake_pct is None:
            self.soc_awake_pct = next(
                (
                    value
                    for state in reversed(states.get(entity_id, []))
                    if (value := _number(state)) is not None
                    and value >= SLEEPING_READING_PCT
                ),
                None,
            )

    def _fell_asleep_at(self, floor: float) -> bool:
        """Whether a battery reading 0 % went to sleep at *floor*. One that
        counted down to 0 % is empty, even below a reserve raised since to keep
        it from discharging. Without a level above zero to go by, it did."""
        awake = self.soc_awake_pct
        return awake is None or awake >= floor - ASLEEP_WITHIN_PCT

    def _unchanged_for(self, soc: float) -> timedelta:
        """How long the battery's level has read *soc*."""
        now = dt_util.utcnow()
        if self.soc_steady is None or self.soc_steady[0] != soc:
            self.soc_steady = (soc, now)
        return now - self.soc_steady[1]

    def _export_kw(self) -> float:
        imported = self._imported_kw()
        # No export reads as 0.0, not -0.0.
        return 0.0 if imported is None else max(-imported, 0.0) + 0.0

    def _import_kw(self) -> float:
        imported = self._imported_kw()
        return 0.0 if imported is None else max(imported, 0.0)

    def _entity_price(self, key: str = CONF_PRICE_ENTITY) -> float | None:
        entity_id = self.config_entry.options.get(key)
        state = self.hass.states.get(entity_id) if entity_id else None
        value = _number(state)
        if value is None or state is None or value < 0:
            return None
        unit = str(state.attributes.get("unit_of_measurement") or "").lower()
        # Cents per kWh (ct/kWh, c/kWh, cent/kWh), else a currency per kWh.
        return value / 100 if unit.startswith(("ct", "c/", "cent")) else value

    @property
    def price_source(self) -> str:
        """Where the price comes from: the entity while it has a value, else the
        options once saved, else the default."""
        if self._entity_price() is not None:
            return "entity"
        if CONF_PRICE in self.config_entry.options:
            return "fixed"
        return "default"

    @property
    def price(self) -> float:
        """What a kWh bought costs now, in currency per kWh.

        A price entity is read as it stands now and applied to every hour ahead;
        nothing is timed to cheap hours.
        """
        from_entity = self._entity_price()
        if from_entity is not None:
            return from_entity
        return float(self.config_entry.options.get(CONF_PRICE, DEFAULT_PRICE_CT)) / 100

    @property
    def feed_in_source(self) -> str:
        """Where the feed-in tariff comes from, as price_source."""
        if self._entity_price(CONF_FEED_IN_ENTITY) is not None:
            return "entity"
        if CONF_FEED_IN in self.config_entry.options:
            return "fixed"
        return "default"

    @property
    def feed_in(self) -> float:
        """What a kWh exported earns, in currency per kWh: the feed-in entity while
        it has a value, else the option."""
        from_entity = self._entity_price(CONF_FEED_IN_ENTITY)
        if from_entity is not None:
            return from_entity
        return (
            float(self.config_entry.options.get(CONF_FEED_IN, DEFAULT_FEED_IN_CT)) / 100
        )

    def export_cap_kw(self) -> float | None:
        """The feed-in cap in kW, while the entity gives one; None means
        exports are not capped, or the cap is not known."""
        entity_id = self.config_entry.options.get(CONF_FEED_IN_CAP)
        kw = power_kw(self.hass.states.get(entity_id)) if entity_id else None
        return kw if kw is not None and kw > 0 else None

    @property
    def exports_positive(self) -> bool:
        """Whether the grid power reads exports as positive."""
        return not self.config_entry.options.get(CONF_IMPORT_POSITIVE, True)

    def _limit_option(self, floor: float) -> float:
        option = self._option(CONF_MAX_CHARGE, DEFAULT_MAX_CHARGE_PCT)
        return option if floor < option <= 100 else 100.0

    def _limit_entity(self, floor: float) -> float | None:
        """The entity's limit while it gives a sensible value: above the floor,
        at most 100."""
        value = _number(self._state(CONF_CHARGE_LIMIT))
        return value if value is not None and floor < value <= 100 else None

    def charge_limit_now(self, floor: float) -> float:
        """The level charging stops at right now: the entity, else the option,
        else 100."""
        value = self._limit_entity(floor)
        return value if value is not None else self._limit_option(floor)

    def charge_limit(self, floor: float) -> float:
        """The level the battery is meant to reach: the highest the entity has
        been over the last day, so a limit lowered for a few hours doesn't
        count as the day's. A limit kept lower for a whole day is the limit.
        While the entity has no value, the option, else 100."""
        value = self._limit_entity(floor)
        if value is None:
            return self._limit_option(floor)
        now = dt_util.utcnow()
        # A value counts while it was in force inside the window: until the
        # next one took over, not from when it was set.
        kept = self.limits_seen
        seen = [
            (t, v)
            for k, (t, v) in enumerate(kept)
            if k + 1 == len(kept) or now - kept[k + 1][0] <= LIMIT_WINDOW
        ]
        if not seen or seen[-1][1] != value:
            seen.append((now, value))
        self.limits_seen = seen
        return max(v for _, v in seen if floor < v <= 100)

    async def async_seen_limits_from_recorder(self) -> None:
        """Before the first plan: the charge limit's values over the last day,
        so a restart while it is lowered doesn't take the lowered value as the
        day's."""
        entity_id = self.config_entry.data.get(CONF_CHARGE_LIMIT)
        if not entity_id:
            return
        now = dt_util.utcnow()
        changes = await get_instance(self.hass).async_add_executor_job(
            state_changes_during_period, self.hass, now - LIMIT_WINDOW, now, entity_id
        )
        self.limits_seen = [
            (max(state.last_changed, now - LIMIT_WINDOW), value)
            for state in changes.get(entity_id, [])
            if (value := _number(state)) is not None
        ]

    def fault_codes(self) -> frozenset[int]:
        entity_id = self.config_entry.options.get(CONF_FAULT_CODES)
        state = self.hass.states.get(entity_id) if entity_id else None
        return codes_in(state.state) if state else frozenset()

    def _overslept(self) -> bool:
        now = dt_util.utcnow()
        day = dt_util.as_local(now).date()
        up = get_astral_event_date(self.hass, SUN_EVENT_SUNRISE, day)
        down = get_astral_event_date(self.hass, SUN_EVENT_SUNSET, day)
        if up is None or down is None:
            return False
        return up + OVERSLEPT_AFTER <= now < down

    def _note_connection(self, soc: float, floor: float) -> None:
        """An inverter lets go of a battery that has reached its reserve, until
        the sun is back. Above the reserve, or long after sunrise, that is no
        sleep."""
        now = dt_util.utcnow()
        codes = self.fault_codes()
        entity_id = self.config_entry.options.get(CONF_BATTERY_CONNECTED)
        state = self.hass.states.get(entity_id) if entity_id else None
        off = state is not None and state.state == STATE_OFF
        away = off or NO_ANSWER in codes
        switched_off = SWITCHED_OFF in codes
        if not away and not switched_off:
            self.away_since = None
        elif self.away_since is None:
            self.away_since = state.last_changed if off and state else now
        self.battery_asleep = (
            away
            and not switched_off
            and soc <= floor + ASLEEP_WITHIN_PCT
            and not self._overslept()
        )
        self.battery_lost = (
            self.away_since is not None
            and not self.battery_asleep
            and now - self.away_since >= DISCONNECTED_FOR
        )
        self.battery_switched_off = switched_off

    def battery(self, *, as_reported: bool = False) -> Battery:
        """The battery now. A battery held above its floor, giving nothing while
        the grid supplies the house, is empty: its floor is where it is held.
        *as_reported* keeps the floor it reports, for judging past days."""
        # Nothing changes while a battery is switched off, so its last readings stand.
        reading = soc = _number(self._state(CONF_BATTERY_SOC))
        if reading is not None and reading >= SLEEPING_READING_PCT:
            self.soc_awake_pct = reading
        soc = (
            self._keep_reading("soc_pct", soc)
            if soc is not None
            else self._kept_reading("soc_pct")
        )
        if soc is None:
            raise UpdateFailed("The battery's state of charge is not available")
        capacity = self._capacity()
        if not capacity:
            raise UpdateFailed("The battery's capacity is not available")
        reserve = _number(self._state(CONF_BATTERY_RESERVE))
        reserve = (
            self._keep_reading("reserve_pct", reserve)
            if reserve is not None
            else self._kept_reading("reserve_pct")
        ) or 0.0
        floor = max(reserve, self._option(CONF_MIN_RESERVE, DEFAULT_MIN_RESERVE_PCT))
        if soc < SLEEPING_READING_PCT < floor and self._fell_asleep_at(floor):
            # Some inverters report 0 % while the battery sleeps at its reserve;
            # it cannot be below a floor it never discharges past.
            soc = floor
        self._note_connection(soc, floor)
        held = (
            # What can't be reached gives nothing.
            soc
            if self.battery_lost
            else held_floor(soc, floor, self._unchanged_for(reading), self._import_kw())
            if reading is not None
            else None
        )
        if held != self.held_pct:
            if held is not None:
                _LOGGER.debug(
                    "The battery is held at %s %% and gives nothing; "
                    "it counts as empty",
                    held,
                )
            self.held_pct = held
        if held is not None and not as_reported:
            floor = held
        return Battery(
            capacity_kwh=capacity,
            soc_pct=soc,
            floor_pct=floor,
            ceiling_pct=self.charge_limit(floor),
            max_power_kw=self._option(CONF_MAX_POWER, DEFAULT_MAX_POWER_KW),
            round_trip=self._option(CONF_ROUND_TRIP, DEFAULT_ROUND_TRIP_PCT) / 100,
        )

    def _house_counter_kwh(self) -> float | None:
        return energy_kwh(self._state(CONF_HOUSE_ENERGY))

    def _solar_counter_kwh(self) -> float | None:
        entity_id = self.config_entry.options.get(CONF_SOLAR_ENERGY)
        return energy_kwh(self.hass.states.get(entity_id) if entity_id else None)

    def solar_today_kwh(self) -> float | None:
        """What the panels made today, by the daily counter if one is set."""
        entity_id = self.config_entry.options.get(CONF_SOLAR_TODAY)
        return energy_kwh(self.hass.states.get(entity_id) if entity_id else None)

    @property
    def array(self) -> Array:
        """The array as Solcast's sites describe it, or its size set by hand.
        While Solcast is still starting, as it last described them: without its
        directions, badges and the level would drop for a while."""
        kwp = self.config_entry.options.get(CONF_ARRAY_KWP)
        sites = list(self.config_entry.options.get(CONF_SOLCAST_SITES) or [])
        array = array_of(self.hass, sites, float(kwp) if kwp else None)
        kept = self.memory.memory.roof
        if len(array.planes) >= len(sites):
            planes = [list(astuple(p)) for p in array.planes]
            if planes and kept != {"sites": sites, "planes": planes}:
                self.memory.memory.roof = {"sites": sites, "planes": planes}
                self.memory.async_save_later()
        elif kept.get("sites") == sites:
            planes_then = tuple(Plane(*p) for p in kept["planes"])
            return replace(array, planes=planes_then)
        return array

    def forecast(self) -> PvForecast:
        """Solcast, moved by what the panels do and the weather it misses."""
        return self.sky.apply(self.base_forecast(), self.tz)

    def morning_slots(self, day: date) -> list[Slot]:
        """The forecast saved on the morning of *day*; empty without one."""
        saved = self.memory.memory.forecasts.get(day.isoformat()) or []
        return [
            Slot(datetime.fromisoformat(t), p50, p10, p90) for t, p50, p10, p90 in saved
        ]

    def base_forecast(self) -> PvForecast:
        """What the corrections start from. The estimate learned how the panels
        do beside the morning's forecast, so it keeps to that one today: a later
        one already knows part of what the panels did, and following both would
        count it twice."""
        raw = self.raw_forecast()
        if self.sky.learned is None or not self.sky.learned.sun_ready:
            return raw
        today = dt_util.now(self.tz).date()
        morning = self.morning_slots(today)
        return raw.replaced(today, self.tz, morning) if morning else raw

    def raw_forecast(self) -> PvForecast:
        return PvForecast.from_solcast(
            *(
                state.attributes.get("detailedForecast") if state else None
                for state in (
                    self._state(CONF_SOLCAST_TODAY),
                    self._state(CONF_SOLCAST_TOMORROW),
                )
            )
        )
