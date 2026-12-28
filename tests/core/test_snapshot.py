"""A saved moment replays exactly: same inputs, same answers."""

from __future__ import annotations

import json
from dataclasses import MISSING, fields, replace

import numpy as np
import pytest

from custom_components.solar_energy_insights.core.backtest import (
    Evening,
    score,
)
from custom_components.solar_energy_insights.core.battery import Battery
from custom_components.solar_energy_insights.core.estimate import Expected, Misses
from custom_components.solar_energy_insights.core.plan import PlanInputs, plan
from custom_components.solar_energy_insights.core.snapshot import (
    evenings_from_snapshot,
    from_snapshot,
    reported_floor_from_snapshot,
    to_snapshot,
)
from tests.core.helpers import at
from tests.core.scenarios import HOUSES, SEASONS, SKIES, history, inputs, moments

SUMMER, WINTER = SEASONS


def sample() -> list:
    """A spread of the grid."""
    out: list[PlanInputs] = []
    for season in SEASONS:
        for house, peak in zip(HOUSES.values(), SKIES.values(), strict=True):
            use = history(season.day, house)
            out.extend(
                inputs(season, now, peak_kw=peak, use=use, soc=35)
                for now in moments(season)[::3]
            )
    # With a feed-in cap, so what would be clipped replays too, and a sun level.
    use = history(SUMMER.day, HOUSES["flat"])
    out.extend(
        inputs(
            SUMMER,
            now,
            peak_kw=12.0,
            use=use,
            soc=60,
            export_cap_kw=9.1,
            solar_from_kw=1.5,
        )
        for now in moments(SUMMER)[::4]
    )
    return out


def through_json(data: dict) -> dict:
    return json.loads(json.dumps(data))


@pytest.mark.parametrize("original", sample(), ids=lambda i: f"{i.now:%m-%d %H:%M}")
def test_a_replayed_moment_gives_the_same_answers(original) -> None:
    restored = from_snapshot(through_json(to_snapshot(original)))

    assert plan(restored) == plan(original)


def test_the_scored_evenings_replay_too() -> None:
    use = history(WINTER.day, HOUSES["erratic"])
    original = inputs(WINTER, at(WINTER.day, 21), peak_kw=0, use=use, soc=50)
    evenings = [
        Evening(
            WINTER.day.replace(day=d), 70.0, at(WINTER.day.replace(day=d + 1), 8), 20.0
        )
        for d in (5, 6, 7, 8)
    ]

    data = through_json(to_snapshot(original, evenings))
    restored = from_snapshot(data)

    assert evenings_from_snapshot(data) == evenings
    assert score(restored.use, restored.tz, evenings, restored.battery, 7) == score(
        use, original.tz, evenings, original.battery, 7
    )


def test_a_whole_diagnostics_download_is_accepted() -> None:
    original = inputs(SUMMER, at(SUMMER.day, 9), peak_kw=8, use={}, soc=40)
    download = {
        "home_assistant": {"version": "2026.10.3"},
        "data": {"options": {}, "replay": to_snapshot(original)},
    }

    assert from_snapshot(through_json(download)) == original


def test_an_unknown_format_is_refused_rather_than_misread() -> None:
    data = to_snapshot(inputs(SUMMER, at(SUMMER.day, 9), peak_kw=8, use={}, soc=40))
    data["version"] = 99

    with pytest.raises(ValueError, match="version"):
        from_snapshot(data)


def test_every_input_survives_the_round_trip() -> None:
    """Every field but the extra load (a question, not an input) is kept."""
    use = history(SUMMER.day, HOUSES["flat"])
    base = inputs(SUMMER, at(SUMMER.day, 10), peak_kw=6.0, use=use, soc=35)
    start = at(SUMMER.day, 10)
    misses = Misses(start, np.array([[0.5, -0.25]]), np.array([[0.1, 1.5]]), soft=0.15)
    original = replace(
        base,
        battery=Battery(
            capacity_kwh=12.5,
            soc_pct=35.0,
            floor_pct=12.0,
            max_power_kw=4.2,
            round_trip=0.9,
            ceiling_pct=95.0,
        ),
        nights=10,
        export_kw=1.2,
        standby_kw=0.07,
        heavy_share=0.75,
        charge_limit_now_pct=80.0,
        export_cap_kw=7.5,
        solar_from_kw=2.0,
        expected=Expected(start, (0.5, 1.25), misses),
    )
    for f in fields(PlanInputs):
        if f.name != "extra" and f.default is not MISSING:
            assert getattr(original, f.name) != f.default, f.name

    restored = from_snapshot(through_json(to_snapshot(original)))

    assert restored.pv.slots == original.pv.slots
    assert replace(restored, pv=original.pv) == original
    assert restored.expected is not None
    assert restored.expected.misses is not None
    assert (restored.expected.misses.sun == misses.sun).all()
    assert (restored.expected.misses.use == misses.use).all()


def test_a_held_batterys_reported_floor_is_kept_for_the_backtest() -> None:
    """Held, the plan's floor is the held level; the evenings are scored
    against the floor the battery reports."""
    use = history(WINTER.day, HOUSES["flat"])
    held = inputs(WINTER, at(WINTER.day, 21), peak_kw=0, use=use, soc=30)

    kept = through_json(to_snapshot(held, (), reported_floor_pct=5.0))
    same = through_json(to_snapshot(held, (), held.battery.floor_pct))

    assert reported_floor_from_snapshot(kept) == 5.0
    assert reported_floor_from_snapshot(same) is None
    assert reported_floor_from_snapshot({"data": kept}) == 5.0
