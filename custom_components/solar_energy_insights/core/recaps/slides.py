"""What a recap is made of, and numbers as people read them."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import asdict, dataclass
from datetime import date
from enum import StrEnum
from typing import Any


class Tone(StrEnum):
    """What a slide is about, which picks its colour."""

    SUN = "sun"
    SKY = "sky"
    NIGHT = "night"
    HOME = "home"
    MONEY = "money"
    ROOF = "roof"
    PLUM = "plum"


@dataclass(frozen=True, slots=True)
class Bars:
    values: tuple[float | None, ...]
    labels: tuple[str, ...]
    unit: str
    # The bar to pick out.
    mark: int | None = None


@dataclass(frozen=True, slots=True)
class Row:
    label: str
    values: tuple[float, ...]


@dataclass(frozen=True, slots=True)
class Grid:
    """Rows of cells, stronger where the value is higher."""

    labels: tuple[str, ...]
    rows: tuple[Row, ...]


@dataclass(frozen=True, slots=True)
class Slide:
    key: str
    tone: Tone
    eyebrow: str
    big: str
    text: str
    chart: Bars | None = None
    grid: Grid | None = None
    # Small print: how it was worked out, or what to make of it.
    note: str | None = None
    # Which page has the details: solar, history, forecast, health, achievements.
    about: str | None = None


def day_text(d: date) -> str:
    return f"{d.day} {d:%B}"


def weekday(d: date) -> str:
    return f"{d:%A} {d.day} {d:%b}"


def kwh(value: float) -> str:
    return f"{value:,.0f} kWh" if abs(value) >= 10 else f"{value:.1f} kWh"


def pct(share: float) -> str:
    return f"{share * 100:.0f} %"


def total(values: Iterable[float | None]) -> float:
    return sum(v for v in values if v is not None)


def times(ratio: float) -> str:
    return f"{ratio:.0f} times" if ratio >= 3 else f"{ratio:.1f} times"


SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "JPY": "¥"}


def money(value: float, currency: str) -> str:
    sign = SYMBOLS.get(currency)
    amount = f"{value:,.0f}" if abs(value) >= 20 else f"{value:,.2f}"
    return f"{sign}{amount}" if sign else f"{amount} {currency}".strip()


def names(items: Sequence[str]) -> str:
    """A, B and C."""
    *most, last = items
    return f"{', '.join(most)} and {last}" if most else last


def slide_dict(slide: Slide) -> dict[str, Any]:
    out = asdict(slide)
    out["tone"] = str(slide.tone)
    return {k: v for k, v in out.items() if v is not None}
