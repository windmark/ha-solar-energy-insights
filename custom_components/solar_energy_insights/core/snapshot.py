"""Everything a plan was made from, as JSON, and back.

Diagnostics carry a snapshot, so a moment that looked wrong on a real
dashboard can be replayed offline, exactly, as a test. The format is plain
JSON with a version, so old files stay readable.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from .backtest import Evening
from .battery import Battery
from .estimate import Expected, Misses
from .forecast import PvForecast, Slot
from .plan import HEAVY_SHARE, PlanInputs

VERSION = 1


def _iso(t: datetime) -> str:
    return t.isoformat()


def _time(value: str) -> datetime:
    return datetime.fromisoformat(value)


def to_snapshot(
    i: PlanInputs,
    evenings: Sequence[Evening] = (),
    reported_floor_pct: float | None = None,
) -> dict[str, Any]:
    """The plan's inputs, and the evenings the night answer was scored on.

    An extra load (from the simulate action) is not part of a snapshot: it is a
    question asked of the plan, not something the plan was made from. While the
    battery is held, the plan's floor is the held level, but the evenings are
    scored against the floor the battery reports: *reported_floor_pct*.
    """
    held = reported_floor_pct is not None and reported_floor_pct != i.battery.floor_pct
    return {
        **({"reported_floor_pct": reported_floor_pct} if held else {}),
        "version": VERSION,
        "now": _iso(i.now),
        "tz": str(i.tz),
        "sunrise": _iso(i.sunrise),
        "sunset": _iso(i.sunset),
        "battery": {
            "capacity_kwh": i.battery.capacity_kwh,
            "soc_pct": i.battery.soc_pct,
            "floor_pct": i.battery.floor_pct,
            "max_power_kw": i.battery.max_power_kw,
            "round_trip": i.battery.round_trip,
            "ceiling_pct": i.battery.ceiling_pct,
        },
        "export_kw": i.export_kw,
        "charge_limit_now_pct": i.charge_limit_now_pct,
        "export_cap_kw": i.export_cap_kw,
        "solar_from_kw": i.solar_from_kw,
        "expected": _expected(i.expected),
        "nights": i.nights,
        "standby_kw": i.standby_kw,
        "heavy_share": i.heavy_share,
        "forecast": [[_iso(s.start), s.p50, s.p10, s.p90] for s in i.pv.slots],
        # The house's use per local clock hour: [date, hour, kWh].
        "use": [[d.isoformat(), hour, kwh] for (d, hour), kwh in sorted(i.use.items())],
        "evenings": [
            [e.day.isoformat(), e.start_soc, _iso(e.sunrise), e.lowest_soc, e.floor_pct]
            for e in evenings
        ],
    }


def _expected(e: Expected | None) -> dict[str, Any] | None:
    if e is None:
        return None
    m = e.misses
    return {
        "start": _iso(e.start),
        "use_kw": None if e.use_kw is None else [round(kw, 4) for kw in e.use_kw],
        "misses": None
        if m is None
        else {
            "soft": m.soft,
            # Hundredths: a replay per row, an hour per column.
            "sun": [[round(v * 100) for v in row] for row in m.sun.tolist()],
            "use": [[round(v * 100) for v in row] for row in m.use.tolist()],
        },
    }


def _expected_from(data: Mapping[str, Any] | None) -> Expected | None:
    if data is None:
        return None
    start, m = _time(data["start"]), data["misses"]
    return Expected(
        start,
        None if data["use_kw"] is None else tuple(data["use_kw"]),
        None
        if m is None
        else Misses(
            start, np.array(m["sun"]) / 100, np.array(m["use"]) / 100, m["soft"]
        ),
    )


def _payload(data: Mapping[str, Any]) -> Mapping[str, Any]:
    """Accept a snapshot, our diagnostics, or a whole diagnostics download."""
    for key in ("data", "replay"):
        if key in data and isinstance(data[key], Mapping):
            return _payload(data[key])
    return data


def from_snapshot(data: Mapping[str, Any]) -> PlanInputs:
    """Rebuild the plan's inputs, so plan() gives the same answers again."""
    s = _payload(data)
    version = s.get("version")
    if version != VERSION:
        msg = f"Unsupported snapshot version {version!r}"
        raise ValueError(msg)
    return PlanInputs(
        now=_time(s["now"]),
        tz=ZoneInfo(s["tz"]),
        sunrise=_time(s["sunrise"]),
        sunset=_time(s["sunset"]),
        battery=Battery(**s["battery"]),
        pv=PvForecast(
            Slot(_time(start), p50, p10, p90) for start, p50, p10, p90 in s["forecast"]
        ),
        use={
            (date.fromisoformat(d), int(hour)): float(kwh) for d, hour, kwh in s["use"]
        },
        nights=int(s["nights"]),
        export_kw=float(s["export_kw"]),
        # Absent in files saved before the hidden load was learned.
        standby_kw=float(s.get("standby_kw", 0.0)),
        heavy_share=float(s.get("heavy_share", HEAVY_SHARE)),
        # Absent in files saved before a lowered limit was told apart.
        charge_limit_now_pct=None
        if s.get("charge_limit_now_pct") is None
        else float(s["charge_limit_now_pct"]),
        # Absent in files saved before the feed-in cap was read.
        export_cap_kw=None
        if s.get("export_cap_kw") is None
        else float(s["export_cap_kw"]),
        # Absent in files saved before the sun level was an option.
        solar_from_kw=None
        if s.get("solar_from_kw") is None
        else float(s["solar_from_kw"]),
        # Absent in files saved before the estimate was learned.
        expected=_expected_from(s.get("expected")),
    )


def reported_floor_from_snapshot(data: Mapping[str, Any]) -> float | None:
    """The floor the battery reported, where it differs from the plan's (the
    battery was held); else None."""
    value = _payload(data).get("reported_floor_pct")
    return None if value is None else float(value)


def evenings_from_snapshot(data: Mapping[str, Any]) -> list[Evening]:
    """The evenings the night answer was scored on, for replaying the backtest."""
    return [
        # Absent in files saved before each night's reserve was kept.
        Evening(
            date.fromisoformat(d),
            float(start),
            _time(sunrise),
            float(lowest),
            floor[0] if floor else None,
        )
        for d, start, sunrise, lowest, *floor in _payload(data).get("evenings", [])
    ]
