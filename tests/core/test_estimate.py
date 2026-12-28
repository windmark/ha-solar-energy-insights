"""The estimate learns how the last hours tell the next ones, and how far off
it usually is."""

from __future__ import annotations

import math
import random
from collections.abc import Callable
from dataclasses import replace
from datetime import date, timedelta

import numpy as np
import pytest

from custom_components.solar_energy_insights.core.estimate import (
    Expected,
    Learned,
    history_of,
    learn,
    sun_features,
)
from custom_components.solar_energy_insights.core.plan import PlanInputs, plan
from custom_components.solar_energy_insights.core.sky import Sky
from tests.core.checks import ALL
from tests.core.helpers import TZ, at
from tests.core.scenarios import HOUSES, SEASONS, inputs

SUMMER, WINTER = SEASONS
TODAY = WINTER.day
PEAK_KW = 4.0


def bell(hour: int) -> float:
    """Sun from 8 to 16."""
    return PEAK_KW * math.sin(math.pi * (hour - 7.5) / 9) if 8 <= hour <= 16 else 0.0


def usual_use(hour: int) -> float:
    return 1.2 if 17 <= hour < 22 else 0.4


def taught(
    count: int,
    share: Callable[[int, int], float],
    use: Callable[[int, int], float] = lambda _n, hour: usual_use(hour),
    runs: Callable[[int, int], float] = lambda _n, _hour: 0.0,
    cap_kw: float | None = None,
) -> Learned:
    """Learned from *count* days that made *share* of the same forecast."""
    days = tuple(TODAY - timedelta(days=n) for n in range(count, 0, -1))
    back = {(d, h): (TODAY - d).days for d in days for h in range(24)}
    return learn(
        history_of(
            days,
            {d: [bell(h) for h in range(24)] for d in days},
            {(d, h): bell(h) * share(n, h) for (d, h), n in back.items()},
            {(d, h): use(n, h) + runs(n, h) for (d, h), n in back.items()},
            {(d, h): runs(n, h) for (d, h), n in back.items()},
            {},
            cap_kw=cap_kw,
        ),
        TODAY,
    )


def of_the_day(n: int, _hour: int) -> float:
    """Whole days a third to two times their forecast."""
    return math.exp(random.Random(n).uniform(-1.1, 0.7))


def of_the_hour(n: int, hour: int) -> float:
    return math.exp(random.Random(n * 100 + hour).uniform(-0.7, 0.7))


def next_hour(learned: Learned, share: float, ahead_h: float = 0.5) -> float:
    """What the forecast is moved to after hours that made *share* of theirs."""
    x = sun_features((3 * share, 3.0), (8 * share, 8.0), 1.0, learned.history.soft)
    return math.exp(learned.sun_log(x, ahead_h))


def test_weather_that_holds_moves_the_rest_of_the_day_both_ways() -> None:
    learned = taught(40, of_the_day)

    assert learned.sun_ready
    assert next_hour(learned, 0.4) < 0.55
    assert next_hour(learned, 1.8) > 1.4
    assert next_hour(learned, 1.0) == pytest.approx(1.0, abs=0.05)


def test_weather_that_changes_every_hour_is_hardly_followed() -> None:
    learned = taught(40, of_the_hour)

    assert 0.75 < next_hour(learned, 0.4, ahead_h=4.5) <= 1.1


def test_a_few_days_teach_nothing() -> None:
    learned = taught(8, of_the_day)

    assert not learned.sun_ready
    assert learned.misses(12, at(TODAY, 12), judged=True) is None


def test_hours_held_at_the_feed_in_cap_are_not_dull_weather() -> None:
    def capped(_n: int, hour: int) -> float:
        return min(1.0, 2.0 / bell(hour)) if bell(hour) else 0.0

    assert next_hour(taught(40, capped, cap_kw=2.0), 1.0) == pytest.approx(1, abs=0.05)


def test_the_range_holds_about_four_days_in_five() -> None:
    """Judged on days it never saw."""
    held = 0
    total = 60
    for seed in range(total):
        others = 1000 * (seed + 1)

        def of_others(n: int, hour: int, others: int = others) -> float:
            return of_the_day(n + others, hour)

        learned = taught(40, of_others)
        misses = learned.misses(11, at(TODAY, 11), judged=True)
        assert misses is not None
        times = tuple(at(TODAY, h) for h in range(11, 17))
        # Today turns out like another day: a new share, the same all day.
        share = of_the_day(seed, 0)
        estimate = np.array(
            [bell(h) * next_hour(learned, share, h - 11 + 0.5) for h in range(11, 17)]
        )
        sums = misses.suns(times, estimate).sum(axis=1)
        low, high = np.quantile(sums, (0.1, 0.9))
        held += low - 0.3 <= sum(bell(h) * share for h in range(11, 17)) <= high + 0.3
    assert held / total >= 0.75


def test_a_busy_house_is_expected_to_stay_busy_and_a_run_is_not() -> None:
    def busy_days(n: int, hour: int) -> float:
        return usual_use(hour) + (0.5 if n % 3 == 0 else 0.0)

    def noon_run(n: int, hour: int) -> float:
        return 1.5 if hour == 11 and n % 2 else 0.0

    learned = taught(40, of_the_day, busy_days, noon_run)
    usual = learned.usual
    quiet = np.zeros(24)
    ran = quiet.copy()
    ran[11] = 1.5

    as_usual = learned.use_ahead(usual, quiet, 12)[0]

    assert learned.use_ahead(usual + 0.5, quiet, 12)[0] > as_usual + 0.25
    assert learned.use_ahead(usual, ran, 12)[0] < as_usual + 0.2


def situation(hour: int, soc: float = 40.0, *, judged: bool = True) -> PlanInputs:
    learned = taught(40, of_the_day, HOUSES["erratic"])
    now = at(TODAY, hour, 20)
    use = {
        (d, h): float(learned.history.use[k, h])
        for k, d in enumerate(learned.history.days)
        for h in range(24)
    }
    start = at(TODAY, hour)
    use_kw = (
        tuple(learned.use_ahead(learned.usual, np.zeros(24), hour)) if judged else None
    )
    return inputs(
        WINTER,
        now,
        peak_kw=PEAK_KW,
        use=use,
        soc=soc,
        expected=Expected(start, use_kw, learned.misses(hour, start, judged=judged)),
    )


@pytest.mark.parametrize("hour", (2, 9, 12, 15, 19, 23))
@pytest.mark.parametrize("soc", (8.0, 40.0, 97.0))
def test_every_answer_holds_together_with_the_range(hour: int, soc: float) -> None:
    i = situation(hour, soc, judged=9 <= hour <= 16)
    p = plan(i)

    for check in ALL:
        check(f"{hour}:20 from {soc} %", i, p)
    s = p.spread
    assert s is not None
    assert s.replays >= 14
    assert (soc - 0.1 if i.sun_up else 0) <= s.peak_low_pct <= s.peak_high_pct <= 100
    assert s.sunset_low_pct <= s.sunset_high_pct
    assert 0 <= s.chance_full <= 1
    if soc < 99 and i.sun_up:
        assert s.chance_full <= s.chance_more
    assert s.pv_low_kwh <= s.pv_high_kwh


def test_more_charge_never_lowers_the_chance_to_fill() -> None:
    i = situation(9)
    chances = []
    for soc in (20.0, 50.0, 80.0, 95.0):
        p = plan(replace(i, battery=replace(i.battery, soc_pct=soc)))
        assert p.spread is not None
        chances.append(p.spread.chance_full)

    assert chances == sorted(chances)


def test_the_night_starts_where_the_day_is_expected_to_end() -> None:
    """One estimate: the battery at sunset and the night's replays agree."""
    p = plan(situation(12))

    assert p.night is not None
    assert p.charge.sunset_pct is not None
    k = next(n for n, t in enumerate(p.night.times) if t >= p.sunset)
    at_sunset = [level[k] for level in p.night.levels]
    assert min(at_sunset) - 1 <= p.charge.sunset_pct <= max(at_sunset) + 1
    assert float(np.median(at_sunset)) == pytest.approx(p.charge.sunset_pct, abs=6)


def test_the_sky_follows_the_panels_and_keeps_to_them_through_a_gap() -> None:
    forecast = inputs(WINTER, at(TODAY, 12), peak_kw=PEAK_KW, use={}, soc=40).pv
    sky = replace(Sky.none(), learned=taught(40, of_the_day))
    counter, last = 100.0, at(TODAY, 8)
    for minutes in range(10, 245, 10):
        now = at(TODAY, 8) + timedelta(minutes=minutes)
        counter += 1.6 * forecast.energy(last, now)
        last = now
        sky = sky.observe(now, counter, forecast, TZ)

    followed = sky.apply(forecast, TZ)
    ahead = at(TODAY, 13)
    assert followed.kw_at(ahead) > 1.2 * forecast.kw_at(ahead)
    assert followed.kw_at(at(TODAY, 10)) == forecast.kw_at(at(TODAY, 10))
    tomorrow = at(TODAY + timedelta(days=1), 12)
    assert followed.kw_at(tomorrow) == forecast.kw_at(tomorrow)
    assert sky.reason(TODAY, TZ) == "more sun now"
    # The counter goes quiet for a while: nothing jumps back to the forecast.
    quiet = sky.observe(last + timedelta(minutes=40), None, forecast, TZ)
    assert quiet.apply(forecast, TZ).kw_at(ahead) == followed.kw_at(ahead)
    # A new day starts from its own forecast.
    morning = quiet.observe(at(TODAY + timedelta(days=1), 7), None, forecast, TZ)
    assert not morning.follows
    held = sky.observe(last + timedelta(minutes=5), counter, forecast, TZ, capped=True)
    assert not held.follows


def test_days_that_are_not_there_do_not_count() -> None:
    learned = taught(40, of_the_day)
    gap = history_of(
        (*learned.history.days, date(2027, 1, 5)), {}, {}, {}, {}, {}, None
    )

    assert not learn(gap, TODAY).sun_ready
