"""Corrections to Solcast for the weather it misses.

Solcast is close on clear days, but on grey winter days it can expect two or
three times what the roof makes: low stratus under an inversion is the classic
miss of every PV forecast, and so is snow on the panels. Until
the panels have made enough today to tell, the last days' miss lowers the
forecast, while that beats Solcast on past days. From then on, the panels' own
last hours do: by weights learned from past days (``estimate.py``) once there
are enough of them, and by a fixed rule until then.

Everything the rest of the integration needs is ``Sky``: learn it from past
days, let it observe the solar counter, and pass the forecast through
``Sky.apply``.
"""

from __future__ import annotations

from .nowcast import Nowcast
from .recent import RecentWeather, grey_share
from .sky import Sky

__all__ = ["Nowcast", "RecentWeather", "Sky", "grey_share"]
