"""Achievements in Home Assistant: day facts from the recorder, the trophy room,
quests, and announcements. The game itself is in core/achievements."""

from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.const import UnitOfEnergy, UnitOfPower
from homeassistant.helpers.sun import get_astral_event_date
from homeassistant.helpers.update_coordinator import UpdateFailed
from homeassistant.util import dt as dt_util

from .const import (
    BACKFILL_DAYS,
    CONF_ACHIEVEMENTS,
    CONF_BATTERY_RESERVE,
    CONF_BATTERY_SOC,
    CONF_GRID_EXPORT_ENERGY,
    CONF_GRID_IMPORT_ENERGY,
    CONF_HOUSE_ENERGY,
    CONF_SOLAR_ENERGY,
    CONF_SOLAR_POWER,
    EVENT_ACHIEVEMENT,
    QUEST_HOUR,
    REBUILD_DAYS,
    SHORT_TERM_DAYS,
)
from .core.achievements import moments
from .core.achievements import quests as quest_rules
from .core.achievements.facts import (
    DayFacts,
    Series,
    build,
    with_potential,
    with_stretches,
)
from .core.achievements.facts import (
    spike_share as learn_spike_share,
)
from .core.achievements.facts import (
    trickle as learn_trickle,
)
from .core.achievements.profile import profile_of
from .core.achievements.quests import Quest
from .core.achievements.recap import best_since, last_week, year_ago
from .core.achievements.trophies import Trophies, as_dict, compute
from .core.array import Array, clear_day_kwh
from .core.backtest import EVENING, Evening, clean_lows
from .core.forecast import PvForecast
from .core.nights import hourly_means, hourly_use, plausible

if TYPE_CHECKING:
    from .coordinator import InsightsCoordinator

_LOGGER = logging.getLogger(__name__)

# Raise when the same history would give different facts: they are rebuilt
# quietly. 2: counter jumps dropped. 3: no cycle counts. 4: load spikes.
# 5: the inverter's trickle excused, and the day judged from sunrise.
# 6: whether the house's hours were all there.
FACTS_VERSION = 6
SPIKE_DAYS = 30
SOURCES = (
    CONF_HOUSE_ENERGY,
    CONF_SOLAR_ENERGY,
    CONF_GRID_IMPORT_ENERGY,
    CONF_GRID_EXPORT_ENERGY,
    CONF_BATTERY_SOC,
    CONF_SOLAR_POWER,
)
# Raise when the same history would earn different tiers: the room is then
# taken as it stands, without announcing it again. 2: ladders and editions.
# 3: Photo finish measured above the margin a night needs to have lasted, and
# a missing day breaks an off-grid week.
RULES_VERSION = 3


class Achievements:
    """Keeps the day facts current and the trophy room computed."""

    # 0 until learned.
    spike_share: float = 0.0
    trickle_kwh: float = 0.0
    spike_hours: int = 0

    def __init__(self, coordinator: InsightsCoordinator) -> None:
        self.c = coordinator
        self.trophies: Trophies | None = None
        self.live: DayFacts | None = None
        self._built_for: date | None = None
        self._night_for: date | None = None
        # One update at a time: the next waits, so it never finds a night taken
        # up by one that is still reading.
        self._updating = asyncio.Lock()
        self.view: dict[str, Any] | None = None
        self._computed_key: tuple[Any, ...] | None = None
        # The array's clear-sky yield by day, for the array it was worked out for.
        self._clear: dict[date, float] = {}
        self._clear_for: tuple[Array, float] | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.c.config_entry.options.get(CONF_ACHIEVEMENTS, False))

    @property
    def memory(self) -> Any:
        return self.c.memory.memory

    def _entity(self, key: str) -> str | None:
        value = self.c.config_entry.data.get(key) or self.c.config_entry.options.get(
            key
        )
        return str(value) if value else None

    def _sources(self) -> list[str]:
        """The counters and sensors the facts are built from."""
        return sorted(e for key in SOURCES if (e := self._entity(key)))

    async def _series(
        self, start: datetime, end: datetime
    ) -> tuple[Series, dict[datetime, float], dict[datetime, float]]:
        tz = self.c.tz
        energy = {
            key: self._entity(key)
            for key in (
                CONF_HOUSE_ENERGY,
                CONF_SOLAR_ENERGY,
                CONF_GRID_IMPORT_ENERGY,
                CONF_GRID_EXPORT_ENERGY,
            )
        }
        soc = self._entity(CONF_BATTERY_SOC)
        power = self._entity(CONF_SOLAR_POWER)
        reserve = self._entity(CONF_BATTERY_RESERVE)
        ids = {e for e in (*energy.values(), soc, power, reserve) if e}
        recorder = get_instance(self.c.hass)
        rows = await recorder.async_add_executor_job(
            statistics_during_period,
            self.c.hass,
            start,
            end,
            ids,
            "hour",
            {"energy": UnitOfEnergy.KILO_WATT_HOUR, "power": UnitOfPower.KILO_WATT},
            {"change", "min", "max", "mean"},
        )

        def changes(
            entity_id: str | None, limit: float | None
        ) -> dict[tuple[date, int], float] | None:
            if not entity_id or entity_id not in rows:
                return None
            raw = {
                dt_util.utc_from_timestamp(r["start"]): v
                for r in rows[entity_id]
                if (v := r.get("change")) is not None
            }
            return hourly_use(plausible(raw), tz, max_kwh=limit) or None

        def field(entity_id: str | None, name: str) -> dict[datetime, float]:
            if not entity_id:
                return {}
            return {
                dt_util.utc_from_timestamp(r["start"]): float(v)  # type: ignore[arg-type]
                for r in rows.get(entity_id, [])
                if (v := r.get(name)) is not None
            }

        floors = self.c.floors_from(rows.get(reserve or "", []))
        lows, _ = clean_lows(
            {
                dt_util.utc_from_timestamp(r["start"]): (r.get("min"), r.get("mean"))
                for r in rows.get(soc or "", [])
            },
            self.c.battery(as_reported=True).floor_pct,
            floors,
        )
        fine_rows = await recorder.async_add_executor_job(
            statistics_during_period,
            self.c.hass,
            max(start, end - timedelta(days=SHORT_TERM_DAYS)),
            end,
            {soc} if soc else set(),
            "5minute",
            None,
            {"max"},
        )
        fine = {
            dt_util.utc_from_timestamp(r["start"]): v
            for r in fine_rows.get(soc or "", [])
            if (v := r.get("max")) is not None
        }
        series = Series(
            house=changes(energy[CONF_HOUSE_ENERGY], 15.0) or {},
            solar=changes(energy[CONF_SOLAR_ENERGY], None),
            imported=changes(energy[CONF_GRID_IMPORT_ENERGY], None),
            exported=changes(energy[CONF_GRID_EXPORT_ENERGY], None),
            soc_max=hourly_means(field(soc, "max"), tz) or None,
            soc_min=hourly_means(lows, tz) or None,
            solar_peak=hourly_means(field(power, "max"), tz) or None,
            soc_fine=fine or None,
            floor=hourly_means(floors, tz) or None,
        )
        return series, lows, floors

    def _sunrise_hour(self, day: date) -> int | None:
        """The first local hour starting at or after sunrise: from it, the
        day's self-sufficiency counts. None where the sun doesn't rise."""
        sunrise = get_astral_event_date(self.c.hass, "sunrise", day)
        if sunrise is None:
            return None
        local = sunrise.astimezone(self.c.tz)
        if local.date() != day:
            return None
        late = local.minute or local.second or local.microsecond
        return local.hour + (1 if late else 0)

    def _evening(
        self, day: date, lows: dict[datetime, float], floors: dict[datetime, float]
    ) -> Evening | None:
        tz = self.c.tz
        start = datetime.combine(day, EVENING, tz)
        sunrise = get_astral_event_date(self.c.hass, "sunrise", day + timedelta(days=1))
        if sunrise is None or sunrise > dt_util.utcnow():
            return None
        before = lows.get(start - timedelta(hours=1))
        night = [v for t, v in lows.items() if start <= t < sunrise]
        if before is None or not night:
            return None
        floor = self.c.night_floor(day, floors, sunrise)
        return Evening(day, before, sunrise, min(night), floor)

    def _night_ended(self, today: date, now: datetime) -> bool:
        """Once, after this morning's sunrise, if yesterday's facts were built
        before its night was over: the night's results needn't wait a day."""
        if self._night_for == today:
            return False
        yesterday = self.memory.facts.get((today - timedelta(days=1)).isoformat())
        if yesterday is None or "night_lasted" in yesterday:
            return False
        sunrise = get_astral_event_date(self.c.hass, "sunrise", today)
        if sunrise is None or sunrise > now:
            return False
        self._night_for = today
        return True

    def _forecast(self, day: date) -> float | None:
        slots = self.memory.forecasts.get(day.isoformat())
        if not slots:
            return None
        return round(sum(float(p50) for _, p50, _, _ in slots) / 2, 2)

    def _said(self, day: date) -> dict[str, Any]:
        said: dict[str, Any] = {}
        if (morning := self.memory.days.get(day.isoformat())) is not None:
            said["full_at"] = morning.get("full_at")
        if (night := self.memory.nights.get(day.isoformat())) is not None and night.get(
            "outlook"
        ):
            said["outlook"] = night["outlook"]
        return said

    def _remembered(self, day: date) -> dict[str, Any]:
        """The morning's forecast and the plan's answers for *day*. Memory
        keeps them 90 days; after that, the day's stored facts still have them."""
        forecast, said = self._forecast(day), self._said(day)
        kept = self.memory.facts.get(day.isoformat(), {})
        if forecast is None:
            forecast = kept.get("forecast_kwh")
        if "full_at" not in said and "said_full" in kept:
            said["full_at"] = kept.get("said_full_at")
        if "outlook" not in said and kept.get("said_outlook"):
            said["outlook"] = kept["said_outlook"]
        return {"forecast_kwh": forecast, "said": said}

    async def async_update(self) -> None:
        """Called with each history read: closes days, sets and judges quests,
        computes the room and announces what is new."""
        if not self.enabled:
            return
        async with self._updating:
            await self._async_update()

    async def _async_update(self) -> None:
        now = dt_util.utcnow()
        local = dt_util.as_local(now)
        today = local.date()
        try:
            battery = self.c.battery(as_reported=True)
        except UpdateFailed:
            return
        memory = self.memory
        rebuild_all = not memory.facts
        if memory.facts_from is None:
            memory.facts_from = self._sources()
        if memory.facts_from != self._sources():
            # A counter added (or removed): its whole history goes into the facts.
            rebuild_all = True
            memory.facts_from = self._sources()
        if memory.facts_version != FACTS_VERSION:
            # Rebuilt over the old facts, which keep what the recorder and
            # memory no longer have: older days, forecasts and answers.
            rebuild_all = True
            memory.announced = None
            memory.facts_version = FACTS_VERSION
            self._computed_key = None
        if self._built_for != today or rebuild_all or self._night_ended(today, now):
            build_from = today - timedelta(
                days=BACKFILL_DAYS if rebuild_all else REBUILD_DAYS + 1
            )
            if rebuild_all and memory.facts:
                build_from = min(build_from, date.fromisoformat(min(memory.facts)))
            # At least a month to learn the load spikes' share from, though only
            # the last few days are built again.
            start_day = min(build_from, today - timedelta(days=SPIKE_DAYS))
            start = datetime.combine(start_day, datetime.min.time(), self.c.tz)
            series, lows, floors = await self._series(start, now)
            self.spike_share, self.spike_hours = learn_spike_share(
                series.imported,
                series.house,
                series.soc_min,
                battery.floor_pct,
                series.floor,
            )
            self.trickle_kwh, _ = learn_trickle(
                series.imported, series.soc_min, battery.floor_pct, series.floor
            )
            day = build_from
            while day < today:
                closed = build(
                    day,
                    self.c.tz,
                    series,
                    ceiling_pct=battery.ceiling_pct,
                    floor_pct=battery.floor_pct,
                    capacity_kwh=battery.capacity_kwh,
                    evening=self._evening(day, lows, floors),
                    **self._remembered(day),
                    spike_share=self.spike_share,
                    trickle_kwh=self.trickle_kwh,
                    sunrise_hour=self._sunrise_hour(day),
                )
                if closed is not None:
                    memory.facts[day.isoformat()] = closed.as_dict()
                day += timedelta(days=1)
            self._built_for = today
            self.c.memory.async_save_later()
        else:
            start = datetime.combine(today, datetime.min.time(), self.c.tz)
            series, _, _ = await self._series(start, now)
        self.live = build(
            today,
            self.c.tz,
            series,
            ceiling_pct=battery.ceiling_pct,
            floor_pct=battery.floor_pct,
            capacity_kwh=battery.capacity_kwh,
            min_hours=1,
            spike_share=self.spike_share,
            trickle_kwh=self.trickle_kwh,
            sunrise_hour=self._sunrise_hour(today),
        )
        history = with_stretches(
            [DayFacts.from_dict(v) for _, v in sorted(memory.facts.items())]
        )
        array = self.c.array
        await self._learn_clear_sky(array, [f.day for f in history])
        if self._clear:
            history = with_potential(history, self._clear.get)
        profile = profile_of(
            history,
            battery.capacity_kwh,
            self.c.hass.config.latitude,
            kwp=array.kwp,
            relative_yield=array.relative_yield,
        )
        self._judge_quests(history, today)
        self._set_quests(history, profile, local)
        quests = self._quests()
        key = (
            len(memory.facts),
            max(memory.facts, default=""),
            tuple((q.id, q.result) for q in quests),
            battery.floor_pct,
            self._clear_for,
            # Editions turn over with the date, even without a new day's facts.
            today,
        )
        if key != self._computed_key or self.trophies is None:
            trophies = await self.c.hass.async_add_executor_job(
                compute, history, profile, self.c.tz, today, quests, battery.floor_pct
            )
            self.trophies = trophies
            self._computed_key = key
            self._announce(trophies)
        self.view = self.as_dict(history)

    async def _learn_clear_sky(self, array: Array, days: list[date]) -> None:
        """What a clear sky would have given each day, for the array as it is
        now; worked out again from scratch when the array changes. Nothing
        without the planes' directions."""
        if not array.planes:
            self._clear, self._clear_for = {}, None
            return
        longitude = float(self.c.hass.config.longitude)
        if self._clear_for != (array, longitude):
            self._clear, self._clear_for = {}, (array, longitude)
        missing = [d for d in days if d not in self._clear]
        if not missing:
            return
        tz = self.c.tz

        def work() -> dict[date, float]:
            return {
                d: round(clear_day_kwh(array, d, tz, longitude), 2) for d in missing
            }

        self._clear.update(await self.c.hass.async_add_executor_job(work))

    def _quests(self) -> list[Quest]:
        return [
            Quest.from_dict({k: v for k, v in raw.items() if k != "set"})
            for raw in sorted(
                self.memory.quests.values(), key=lambda q: (q["day"], q["id"])
            )
            if not raw.get("expired")
        ]

    def _judge_quests(self, facts: list[DayFacts], today: date) -> None:
        """Judges the quests whose days have closed, before new ones are set:
        their results decide the quest level. One that still can't be judged
        once its days are no longer rebuilt never will be (a night that was
        never known): it expires, without XP or a change of level."""
        expired = today - timedelta(days=REBUILD_DAYS + 1)
        for quest in self._quests():
            if quest.result is not None:
                continue
            result = quest_rules.judge(quest, facts, self.c.tz)
            if result is None and quest.until < expired:
                self.memory.quests[quest.id]["expired"] = True
                self.c.memory.async_save_later()
            elif result is not None:
                self.memory.quests[quest.id] = {
                    **self.memory.quests[quest.id],
                    "result": result,
                }
                self.c.memory.async_save_later()

    def _set_quests(self, facts: list[DayFacts], profile: Any, local: datetime) -> None:
        memory = self.memory
        today = local.date()
        level = quest_rules.quest_level(self._quests())
        if local.weekday() == 0:
            weekly = quest_rules.this_week(facts, profile, today, level)
            if weekly is not None and weekly.id not in memory.quests:
                memory.quests[weekly.id] = weekly.as_dict()
        if local.hour < QUEST_HOUR:
            return
        tomorrow = today + timedelta(days=1)
        if any(
            q.get("day") in (today.isoformat(), tomorrow.isoformat())
            and q.get("kind") != "grid_free_nights"
            and q.get("set") == today.isoformat()
            for q in memory.quests.values()
        ):
            return
        plan = self.c.plan
        outlook = str(plan.night.outlook) if plan and plan.night else None
        quest = quest_rules.next_day(
            facts,
            profile,
            self.c.tz,
            tomorrow,
            self._tomorrow_forecast(tomorrow),
            outlook,
            self._advice(),
            level,
        )
        if quest is not None:
            memory.quests[quest.id] = {**quest.as_dict(), "set": today.isoformat()}
            self.c.memory.async_save_later()

    def _advice(self) -> quest_rules.Advice:
        """The plan's advice as it stands: what is left of tonight's evening
        budget, and the next best window for heavy loads (tomorrow's, by 20:00)."""
        plan = self.c.plan
        if plan is None:
            return quest_rules.Advice()
        window = plan.best_window

        def hm(t: datetime) -> str:
            return dt_util.as_local(t).strftime("%H:%M")

        return quest_rules.Advice(
            evening_budget_kwh=plan.night.evening_budget_kwh if plan.night else None,
            window_hours=(hm(window.start), hm(window.end)) if window else None,
        )

    def _tomorrow_forecast(self, day: date) -> float | None:
        forecast: PvForecast = self.c.raw_forecast()
        slots = [s for s in forecast.slots if dt_util.as_local(s.start).date() == day]
        return round(sum(s.p50 for s in slots) / 2, 2) if slots else None

    def _announce(self, t: Trophies) -> None:
        memory = self.memory
        state = {
            "rules": RULES_VERSION,
            # Whether the clear sky was known: badges ranked by it change when
            # the array's planes come or go.
            "sky": self._clear_for is not None,
            # Badges and records a new counter brings are already earned.
            "sources": self._sources(),
            "level": t.level.level,
            "tiers": {b.badge.id: b.tier for b in t.badges},
            "crowns": {b.badge.id: b.crowns for b in t.badges if b.crowns},
            "records": {r.id: r.day.isoformat() for r in t.records},
            "quests": sorted(q.id for q in t.quests if q.result),
            # Only closed months: the running one is recapped once it closes.
            "months": [m.month for m in t.months[:-1]],
        }
        before = memory.announced
        memory.announced = moments.remember(before, state)
        self.c.memory.async_save_later()
        if (
            before is None
            or before.get("rules") != RULES_VERSION
            or before.get("sky", state["sky"]) != state["sky"]
            or before.get("sources", state["sources"]) != state["sources"]
        ):
            # The first replay of history, of new rules, with or without the
            # clear sky, or with other counters: everything is already earned.
            return
        since = t.scores[0][0] if t.scores else None
        found: list[dict[str, Any]] = []
        if state["level"] > before.get("level", 0):
            found.append(moments.level(t.level))
        found += [
            moments.badge(b)
            for b in t.badges
            if b.tier > before.get("tiers", {}).get(b.badge.id, 0)
        ]
        found += [
            moments.crown(b)
            for b in t.badges
            if b.crowns > before.get("crowns", {}).get(b.badge.id, 0)
        ]
        # Only a record set on a later day: a rebuild can move one back to an
        # older day, which is no news.
        found += [
            moments.record(r, since)
            for r in t.records
            if r.day.isoformat() > before.get("records", {}).get(r.id, "")
        ]
        found += [
            moments.quest(q, t.quest_level, quest_rules.MAX_LEVEL)
            for q in t.quests
            if q.result and q.id not in before.get("quests", [])
        ]
        found += [
            moments.recap(
                m,
                f"{m.kept_kwh * self.c.price:.2f} {self.c.hass.config.currency}"
                if m.kept_kwh is not None
                else None,
            )
            for m in t.months[:-1]
            if m.month not in before.get("months", [])
        ]
        if not found:
            return
        for moment in found:
            self.c.hass.bus.async_fire(EVENT_ACHIEVEMENT, moment)
        # Kept, so a dashboard can show each one for a day after it happened.
        now = dt_util.utcnow()
        memory.moments = moments.recent(
            [*moments.stamp(found, now), *memory.moments], now
        )

    def as_dict(self, history: list[DayFacts]) -> dict[str, Any] | None:
        """The view, from the day facts just read (*history*)."""
        if self.trophies is None:
            return None
        today = dt_util.as_local(dt_util.utcnow()).date()
        view = as_dict(
            self.trophies,
            today,
            self.live,
            self.c.battery(as_reported=True).floor_pct,
            (self.c.price, self.c.feed_in),
        )
        earned = [
            (b.badge.name, on) for b in self.trophies.badges for on in b.earned_on
        ]
        view["last_week"] = last_week(history, today, self.c.price, earned)
        view["yesterday"] = best_since(history, today - timedelta(days=1))
        view["year_ago"] = year_ago(
            history, today, self.c.battery(as_reported=True).floor_pct
        )
        view["moments"] = moments.recent(self.memory.moments, dt_util.utcnow())
        return view
