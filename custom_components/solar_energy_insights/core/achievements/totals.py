"""Days added up: shared by the trophy room's months, last week and the recaps."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from .facts import DayFacts


def _sum(values: Iterable[float | None]) -> float:
    return sum(v for v in values if v is not None)


@dataclass(frozen=True, slots=True)
class Totals:
    days: int
    solar: float
    house: float
    bought: float
    sold: float

    @property
    def covered(self) -> float:
        """The share of the house's use that didn't come from the grid."""
        return max(0.0, 1 - self.bought / self.house) if self.house > 0 else 0.0

    @property
    def own_use(self) -> float:
        return max(self.house - self.bought, 0.0)

    @property
    def sold_share(self) -> float:
        return min(self.sold / self.solar, 1.0) if self.solar > 0 else 0.0


def totals(days: Sequence[DayFacts]) -> Totals | None:
    """Over the days whose meters are all known; None without any."""
    known = [
        f
        for f in days
        if f.solar_kwh is not None
        and f.import_kwh is not None
        and f.export_kwh is not None
    ]
    if not known:
        return None
    return Totals(
        len(known),
        _sum(f.solar_kwh for f in known),
        _sum(f.house_kwh for f in known),
        _sum(f.import_kwh for f in known),
        _sum(f.export_kwh for f in known),
    )


def best_day(days: Sequence[DayFacts]) -> DayFacts | None:
    sunny = [f for f in days if f.solar_kwh is not None]
    return max(sunny, key=lambda f: f.solar_kwh or 0.0) if sunny else None


def kept_kwh(days: Sequence[DayFacts]) -> float | None:
    """The sun that stayed at home; None without a day that tells."""
    known = [
        f.solar_kwh - f.export_kwh
        for f in days
        if f.solar_kwh is not None and f.export_kwh is not None
    ]
    return round(sum(known), 1) if known else None


def nights(days: Sequence[DayFacts]) -> tuple[int, int]:
    """Nights the battery lasted until sunrise, of the nights known."""
    known = [f.night_lasted for f in days if f.night_lasted is not None]
    return sum(known), len(known)
