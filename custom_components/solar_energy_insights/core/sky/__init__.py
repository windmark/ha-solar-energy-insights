"""Corrections to Solcast for the weather it misses.

Solcast is close on clear days, but on grey winter days it can expect two or
three times what the roof makes: low stratus under an inversion is the classic
miss of every PV forecast, and so is snow on the panels. These corrections sit
on top of the forecast the rest of the integration uses, after the per-hour
correction in ``core/correction.py``, and each is used only once it beats that
forecast on past days.

Everything the rest of the integration needs is ``Sky``: learn it from past
days, let it observe the solar counter, and pass the forecast through
``Sky.apply``.
"""

from __future__ import annotations

from .nowcast import Nowcast
from .recent import RecentWeather
from .sky import Sky

__all__ = ["Nowcast", "RecentWeather", "Sky"]
