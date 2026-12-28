"""Is every string alive, and does each keep its voltage?"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date, datetime, timedelta

import pytest

from custom_components.solar_energy_insights.core.roof import (
    Drift,
    Life,
    Reading,
    StringInfo,
    battery_alert,
    drift,
    grid_alert,
    health,
    health_dict,
    string_alerts,
)
from tests.core.helpers import TZ

FIRST = date(2026, 6, 1)
A = StringInfo(1, "PV1", 5.0, 11, (2,))
B = StringInfo(2, "PV2", 3.6, 8, (1,))
NORTH = StringInfo(3, "PV3", 6.0, 14)
ALL = (A, B, NORTH)

type Change = Callable[[datetime, int, Reading], Reading | None]


def roof(
    days: int, change: Change = lambda _t, _n, r: r, until: int = 24
) -> dict[datetime, dict[int, Reading]]:
    """Sunny days from 6 to 20 o'clock; the last one until *until*. The
    voltage wanders with the heat, both strings' alike."""
    out: dict[datetime, dict[int, Reading]] = {}
    for d in range(days):
        day = FIRST + timedelta(days=d)
        for h in range(24 if d < days - 1 else until):
            at = datetime(day.year, day.month, day.day, h, tzinfo=TZ)
            sun = max(0.0, 1 - abs(h - 13) / 7) * 0.8
            per_panel = (32 - d % 5 * 0.4) if sun else 0.0
            now = {}
            for s in ALL:
                assert s.kwp
                assert s.panels
                kw = sun * s.kwp
                r = change(at, s.n, Reading(kw, kw, per_panel * s.panels))
                if r is not None:
                    now[s.n] = r
            out[at] = now
    return out


def weaker(n: int, since: int, share: float) -> Change:
    start = FIRST + timedelta(days=since)
    return lambda t, m, r: (
        Reading(r.kw, r.peak_kw, (r.volts or 0) * (1 - share))
        if m == n and t.date() >= start
        else r
    )


def off(n: int, hour: int, volts: float | None, day: int = 20) -> Change:
    start = FIRST + timedelta(days=day)
    return lambda t, m, r: (
        Reading(0.0, 0.0, volts)
        if m == n and (t.date(), t.hour) >= (start, hour)
        else r
    )


def keys(days: int, change: Change, until: int = 24) -> list[str]:
    today = FIRST + timedelta(days=days - 1)
    return [
        a.key for a in string_alerts(health(roof(days, change, until), ALL), ALL, today)
    ]


def test_a_healthy_roof_is_quiet() -> None:
    found = health(roof(30, until=15), ALL)

    assert [s.life for s in found] == [Life.WORKING] * 3
    assert found[0].drift is not None
    assert found[0].drift.off == pytest.approx(0, abs=1e-3)
    # The north roof has nothing like it to be held against.
    assert found[2].drift is None
    assert string_alerts(found, ALL, FIRST) == []


@pytest.mark.parametrize("n", (1, 2))
def test_a_failed_section_shows_on_the_third_bright_day(n: int) -> None:
    change = weaker(n, 20, 0.035)
    assert keys(22, change) == []
    assert keys(23, change) == [f"string_volts_{n}"]


def test_a_weak_string_says_what_it_should_have() -> None:
    found = health(roof(30, weaker(2, 20, 1 / 24)), ALL)
    [alert] = string_alerts(found, ALL, FIRST + timedelta(days=29))

    assert alert.title == "PV2 lost 4 % of its voltage"
    assert "one section of one panel" in alert.message
    assert "installer" in alert.action
    d = found[1].drift
    assert d is not None
    assert d.volts is not None
    assert d.volts / d.expected == pytest.approx(23 / 24, abs=0.002)  # type: ignore[operator]
    assert health_dict(found[1])["drift"]["lost"] is True


def test_a_long_loss_stays_lost_by_the_usual_from_before() -> None:
    hours = roof(80, weaker(2, 20, 0.04))
    d = drift(hours, B, A)
    assert d is not None
    assert not d.lost
    d = drift(hours, B, A, known=8 / 11)
    assert d is not None
    assert d.lost


def test_odd_days_far_apart_prove_nothing() -> None:
    days = [FIRST + timedelta(days=k) for k in (0, 20, 40)]
    assert not Drift(1, 2, 60, 1.0, tuple((d, -0.04) for d in days)).lost
    assert Drift(
        1, 2, 60, 1.0, tuple((FIRST + timedelta(k), -0.04) for k in range(3))
    ).lost


def test_a_switched_off_string_is_dead_after_two_hours() -> None:
    change = off(3, 10, 0.0)
    assert keys(21, change, until=11) == []
    assert keys(21, change, until=12) == ["string_dead_3"]
    # At night it is still off, and in the morning too.
    assert keys(21, change) == ["string_dead_3"]
    assert keys(22, change, until=5) == ["string_dead_3"]
    [alert] = string_alerts(
        health(roof(21, change), ALL), ALL, FIRST + timedelta(days=20)
    )
    assert "since 10:00" in alert.message
    assert "DC switch" in alert.action


def test_a_snowed_in_string_is_covered_not_dead() -> None:
    found = health(roof(21, off(3, 10, 440.0), until=16), ALL)
    assert found[2].life is Life.COVERED
    assert string_alerts(found, ALL, FIRST) == []


def test_without_a_voltage_only_a_long_silence_counts() -> None:
    change = off(3, 10, None)
    assert keys(21, change, until=16) == []
    assert keys(22, change) == ["string_dead_3"]


def test_the_whole_roof_dark_says_nothing_of_a_string() -> None:
    def dark(t, _n, r):
        return Reading(0.0, 0.0, 0.0) if t.date() >= FIRST + timedelta(days=20) else r

    found = health(roof(21, dark), ALL)
    assert {s.life for s in found} == {Life.RESTING}
    assert health({}, ALL)[0].life is Life.RESTING


@pytest.mark.parametrize(
    ("away", "sun", "told", "says"),
    (
        (None, 3.0, True, False),
        (0.5, 3.0, False, False),
        (2, 0.1, False, False),
        (2, None, False, False),
        (2, 1.4, False, True),
        # A cloud doesn't take it back.
        (3, 0.0, True, True),
    ),
)
def test_a_battery_that_stays_away_in_the_sun(
    away: float | None, sun: float | None, told: bool, says: bool
) -> None:
    alert = battery_alert(
        None if away is None else timedelta(hours=away), sun, told=told
    )
    assert (alert is not None) == says


def test_the_grid_is_told_on_once_it_cost_something_twice() -> None:
    today = date(2026, 7, 20)
    ago = {k: today - timedelta(days=k) for k in (0, 3, 40)}
    assert grid_alert({}, today) is None
    assert grid_alert({ago[0]: 5.0}, today) is None
    assert grid_alert({ago[0]: 0.2, ago[3]: 0.3}, today) is None
    assert grid_alert({ago[0]: 2.0, ago[40]: 3.0}, today) is None
    alert = grid_alert({ago[0]: 2.0, ago[3]: 3.0}, today)
    assert alert is not None
    assert "17 Jul and 20 Jul" in alert.message
    assert "5 kWh" in alert.message
