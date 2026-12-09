"""The weather corrections together, as the rest of the integration uses them."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, tzinfo
from typing import TYPE_CHECKING, Any

from . import recent
from .recent import RecentWeather

if TYPE_CHECKING:
    from ..forecast import PvForecast


@dataclass(frozen=True, slots=True)
class Sky:
    """What the weather corrections make of Solcast for this roof."""

    recent: RecentWeather

    @classmethod
    def none(cls) -> Sky:
        return cls(RecentWeather.none())

    @classmethod
    def learn(
        cls, forecast: Mapping[date, float], actual: Mapping[date, float], today: date
    ) -> Sky:
        """Learn from past days: the forecast each morning, as the integration
        used it, and what the panels made, in kWh per day."""
        return cls(recent.learn(forecast, actual, today))

    @property
    def active(self) -> bool:
        return self.recent.active

    def factor(self, day: date) -> float:
        """How much the forecast for *day* is scaled."""
        return self.recent.factor(day)

    def apply(self, forecast: PvForecast, tz: tzinfo) -> PvForecast:
        return self.recent.apply(forecast, tz)

    def as_dict(self) -> dict[str, Any]:
        """For diagnostics and the sensor: what is applied, and why."""
        today = self.recent.today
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
        }


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 3)
