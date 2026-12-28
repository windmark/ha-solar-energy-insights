"""Recaps: a week, a month or a year told in a few slides.

Each slide says one thing in large type, with a sentence or two under it, and
is made by one function from a Story; with nothing to say it returns None and
is left out. To add one, write the function and name it in MONTH or YEAR: the
card draws whatever it is given. All of it comes from what is kept, so a recap
can be told again at any time.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import date

from ..achievements.facts import DayFacts
from . import energy, sky
from .checks import worth_a_look
from .slides import Slide, slide_dict
from .spans import Period, Span, span_dict, span_from, spans
from .story import Earned, Extras, Readings, Story, story

type Teller = Callable[[Story], Slide | None]

WEEK: tuple[Teller, ...] = (energy.week,)
MONTH: tuple[Teller, ...] = (
    energy.hero,
    energy.best_and_worst,
    energy.last_year,
    sky.peak,
    energy.forecast,
    energy.battery,
    worth_a_look,
    energy.tip,
)
YEAR: tuple[Teller, ...] = (
    energy.hero,
    energy.best_and_worst,
    energy.persona,
    energy.worth,
    energy.streak,
    energy.own_power,
    energy.last_year,
    energy.bursts,
    sky.skies,
    sky.shifts,
    sky.peak,
    sky.heat,
    sky.shade,
    sky.ageing,
    energy.forecast,
    energy.badges,
    worth_a_look,
    energy.tip,
)
TOLD = {Period.WEEK: WEEK, Period.MONTH: MONTH, Period.YEAR: YEAR}


def tell(
    span: Span, history: Sequence[DayFacts], today: date, x: Extras
) -> list[Slide]:
    """The slides of one period, in the order they are told; empty with
    nothing to tell. *history* is every day known, oldest first."""
    s = story(span, history, today, x)
    if s is None:
        return []
    return [slide for tell in TOLD[span.period] if (slide := tell(s)) is not None]


def headline(slides: Sequence[Slide]) -> str:
    """The recap in a sentence, for a notification."""
    return f"{slides[0].big} {slides[0].text}" if slides else ""


__all__ = (
    "Earned",
    "Extras",
    "Period",
    "Readings",
    "Slide",
    "Span",
    "headline",
    "slide_dict",
    "span_dict",
    "span_from",
    "spans",
    "tell",
)
