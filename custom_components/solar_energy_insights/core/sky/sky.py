"""The weather corrections together, as the rest of the integration uses them."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import date, datetime, tzinfo
from typing import TYPE_CHECKING, Any

from . import nowcast, recent
from .nowcast import Nowcast, Seen
from .recent import RecentWeather

if TYPE_CHECKING:
    from ..forecast import PvForecast


@dataclass(frozen=True, slots=True)
class Sky:
    """What the weather corrections make of Solcast for this roof: the last
    days' miss for today and tomorrow, then the last hour's for the rest of
    today."""

    recent: RecentWeather
    nowcast: Nowcast = field(default_factory=Nowcast.none)
    # The solar counter's recent readings, for the nowcast.
    seen: Seen = ()

    @classmethod
    def none(cls) -> Sky:
        return cls(RecentWeather.none())

    def learned(
        self, forecast: Mapping[date, float], actual: Mapping[date, float], today: date
    ) -> Sky:
        """Learn from past days: the forecast each morning, as the integration
        used it, and what the panels made, in kWh per day."""
        return replace(self, recent=recent.learn(forecast, actual, today))

    def observe(
        self,
        now: datetime,
        counter_kwh: float | None,
        forecast: PvForecast,
        tz: tzinfo,
        *,
        capped: bool = False,
    ) -> Sky:
        """Take a reading of the solar counter and judge the last hour against
        *forecast*, as it stands before these corrections. Output held back at
        the feed-in cap is not weather, so the nowcast stands down then."""
        seen = nowcast.remember(self.seen, now, counter_kwh)
        latest = (
            Nowcast.none()
            if capped
            else nowcast.nowcast(seen, self.recent.apply(forecast, tz), now)
        )
        return replace(self, nowcast=latest, seen=seen)

    @property
    def active(self) -> bool:
        return self.recent.active or self.nowcast.active

    def factor(self, day: date) -> float:
        """How much the last days' miss scales the forecast for *day*."""
        return self.recent.factor(day)

    def apply(self, forecast: PvForecast, tz: tzinfo) -> PvForecast:
        return self.nowcast.apply(self.recent.apply(forecast, tz))

    def reason(self, day: date, tz: tzinfo) -> str:
        """Why the forecast for *day* differs from Solcast's, beyond the
        per-hour correction: "fog now", "grey spell", both, or "none"."""
        at = self.nowcast.at
        reasons = []
        if self.nowcast.active and at is not None and at.astimezone(tz).date() == day:
            reasons.append("fog now")
        if self.recent.factor(day) != 1.0:
            reasons.append("grey spell")
        return ", ".join(reasons) or "none"

    def as_dict(self) -> dict[str, Any]:
        """For diagnostics and the sensor: what is applied, and why."""
        today = self.recent.today
        at = self.nowcast.at
        return {
            "active": self.active,
            "today": today.isoformat() if today else None,
            "recent_ratio": _round(self.recent.ratio),
            "leads": [
                {
                    "active": lead.active,
                    "weight": lead.weight,
                    "factor": _round(lead.factor),
                    "days": lead.days,
                    "raw_error_kwh": _round(lead.raw_error_kwh),
                    "corrected_error_kwh": _round(lead.corrected_error_kwh),
                }
                for lead in self.recent.leads
            ],
            "nowcast": {
                "active": self.nowcast.active,
                "at": at.isoformat() if at else None,
                "ratio": _round(self.nowcast.ratio),
            },
        }


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 3)
