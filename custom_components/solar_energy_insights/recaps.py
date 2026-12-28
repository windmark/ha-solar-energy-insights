"""Recaps in Home Assistant: which weeks, months and years can be told, when
each got ready, and the event a notification listens for. What they say is in
core/recaps."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.const import UnitOfEnergy, UnitOfTemperature
from homeassistant.util import dt as dt_util

from .const import (
    BACKFILL_DAYS,
    CONF_BATTERY_CHARGED_ENERGY,
    CONF_BATTERY_DISCHARGED_ENERGY,
    CONF_HOUSE_ENERGY,
    CONF_INVERTER_TEMPERATURE,
    EVENT_ACHIEVEMENT,
    RECAP_HOUR,
)
from .core.achievements import moments
from .core.nights import plausible
from .core.recaps import (
    Earned,
    Extras,
    Period,
    Readings,
    Slide,
    Span,
    headline,
    slide_dict,
    span_dict,
    span_from,
    spans,
    tell,
)
from .roof import string_infos

if TYPE_CHECKING:
    from datetime import date

    from .coordinator import InsightsCoordinator


class Recaps:
    def __init__(self, coordinator: InsightsCoordinator) -> None:
        self.c = coordinator
        self._readings: Readings | None = None
        self._read_on: date | None = None

    def _today(self) -> date:
        return dt_util.as_local(dt_util.utcnow()).date()

    def _spans(self) -> list[Span]:
        return spans(self.c.achievements.history, self._today())

    def update(self) -> None:
        """Readies what has closed since the last time, from the morning on:
        nobody wants to hear about their year just after midnight."""
        known = self.c.memory.memory.recaps
        found = self._spans()
        if not found:
            return
        if not known:
            # The first time, everything is history: nothing is news.
            known.update({s.key: None for s in found})
            self.c.memory.async_save_later()
            return
        now = dt_util.utcnow()
        if dt_util.as_local(now).hour < RECAP_HOUR:
            return
        new = [s for s in found if s.key not in known]
        if not new:
            return
        # One that comes late (a counter added, a rebuild) is no news either.
        newest = found[0].last
        fresh = [s for s in new if (newest - s.last).days < 7]
        known.update({s.key: now.isoformat() if s in fresh else None for s in new})
        self.c.memory.async_save_later()
        # Weeks are quiet. The year speaks for its December.
        told = [s for s in fresh if s.period is not Period.WEEK]
        if not told:
            return
        first, *rest = sorted(told, key=lambda s: s.last - s.first, reverse=True)
        self.c.hass.bus.async_fire(
            EVENT_ACHIEVEMENT,
            moments.recap(
                first.key,
                str(first.period),
                first.short,
                headline(self._tell(first, Readings())),
                " and ".join(s.short for s in rest),
            ),
        )

    def listed(self) -> list[dict[str, Any]]:
        ready = self.c.memory.memory.recaps
        return [{**span_dict(s), "ready_at": ready.get(s.key)} for s in self._spans()]

    async def async_tell(self, key: str) -> dict[str, Any] | None:
        span = span_from(key)
        if span is None:
            return None
        readings = await self._async_read()
        slides = await self.c.hass.async_add_executor_job(self._tell, span, readings)
        if not slides:
            return None
        return {
            **span_dict(span),
            "closed": span.last < self._today(),
            "slides": [slide_dict(s) for s in slides],
        }

    async def _async_read(self) -> Readings:
        """The hourly readings the day facts don't keep: read when a recap is
        opened, and again on another day."""
        if self._readings is None or self._read_on != self._today():
            self._readings = await self._async_series()
            self._read_on = self._today()
        # The roof check already has the strings', up to the last hour.
        return replace(
            self._readings,
            strings=tuple(string_infos(self.c.config_entry)),
            hours=dict(self.c.roof.hours),
        )

    async def _async_series(self) -> Readings:
        entry = self.c.config_entry
        entity = {
            key: str(entry.data.get(key) or entry.options.get(key) or "")
            for key in (
                CONF_HOUSE_ENERGY,
                CONF_BATTERY_CHARGED_ENERGY,
                CONF_BATTERY_DISCHARGED_ENERGY,
                CONF_INVERTER_TEMPERATURE,
            )
        }
        rows = await get_instance(self.c.hass).async_add_executor_job(
            statistics_during_period,
            self.c.hass,
            dt_util.utcnow() - timedelta(days=BACKFILL_DAYS),
            None,
            {e for e in entity.values() if e},
            "hour",
            {
                "energy": UnitOfEnergy.KILO_WATT_HOUR,
                "temperature": UnitOfTemperature.CELSIUS,
            },
            {"change", "max"},
        )

        def local(found: dict[datetime, float]) -> dict[datetime, float]:
            return {t.astimezone(self.c.tz): v for t, v in found.items()}

        def energy(key: str) -> dict[datetime, float]:
            return local(
                plausible(
                    {
                        dt_util.utc_from_timestamp(r["start"]): v
                        for r in rows.get(entity[key], [])
                        if (v := r.get("change")) is not None
                    }
                )
            )

        return Readings(
            house_kwh=energy(CONF_HOUSE_ENERGY),
            charged_kwh=energy(CONF_BATTERY_CHARGED_ENERGY),
            discharged_kwh=energy(CONF_BATTERY_DISCHARGED_ENERGY),
            inverter_c=local(
                {
                    dt_util.utc_from_timestamp(r["start"]): v
                    for r in rows.get(entity[CONF_INVERTER_TEMPERATURE], [])
                    if (v := r.get("max")) is not None
                }
            ),
        )

    def _tell(self, span: Span, readings: Readings) -> list[Slide]:
        trophies = self.c.achievements.trophies
        return tell(
            span,
            self.c.achievements.history,
            self._today(),
            Extras(
                price=self.c.price,
                feed_in=self.c.feed_in,
                currency=self.c.hass.config.currency,
                level=None
                if trophies is None
                else f"level {trophies.level.level}, {trophies.level.name}",
                earned=()
                if trophies is None
                else tuple(
                    Earned(b.badge.name, tier, on)
                    for b in trophies.badges
                    for tier, on in enumerate(b.tier_days)
                ),
                readings=readings,
            ),
        )
