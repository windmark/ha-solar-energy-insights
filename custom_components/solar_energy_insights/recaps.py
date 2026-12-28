"""Recaps in Home Assistant: which weeks, months and years can be told, when
each got ready, and the event a notification listens for. What they say is in
core/recaps."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.util import dt as dt_util

from .const import EVENT_ACHIEVEMENT, RECAP_HOUR
from .core.achievements import moments
from .core.recaps import (
    Extras,
    Period,
    Slide,
    Span,
    headline,
    slide_dict,
    span_dict,
    span_from,
    spans,
    tell,
)

if TYPE_CHECKING:
    from datetime import date

    from .coordinator import InsightsCoordinator


class Recaps:
    def __init__(self, coordinator: InsightsCoordinator) -> None:
        self.c = coordinator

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
                headline(self._slides(first)),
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
        slides = self._slides(span)
        if not slides:
            return None
        return {
            **span_dict(span),
            "closed": span.last < self._today(),
            "slides": [slide_dict(s) for s in slides],
        }

    def _slides(self, span: Span) -> list[Slide]:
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
                badges=()
                if trophies is None
                else tuple(
                    (f"{b.badge.name} ({tier})", on)
                    for b in trophies.badges
                    for tier, on in zip(moments.TIERS, b.earned_on, strict=False)
                ),
            ),
        )
