"""A signal is used only once it clearly explains what the estimate misses."""

from __future__ import annotations

import numpy as np

from custom_components.solar_energy_insights.core.trials import (
    MIN_DAYS,
    holds,
    judge,
)

DAYS = 60


def situation() -> tuple[np.ndarray, dict[str, np.ndarray]]:
    rng = np.random.default_rng(7)
    miss = np.full((DAYS, 24), np.nan)
    miss[:, 9:16] = rng.normal(0, 0.4, (DAYS, 1)) + rng.normal(0, 0.1, (DAYS, 7))
    signals = {
        "clouds": 50 - 60 * np.nan_to_num(miss) + rng.normal(0, 10, miss.shape),
        **{f"noise_{k}": rng.normal(0, 1, miss.shape) for k in range(8)},
        "constant": np.ones(miss.shape),
    }
    return miss, signals


def test_a_signal_that_tells_is_used_and_noise_is_not() -> None:
    miss, signals = situation()

    trials = {t.signal: t for t in judge(signals, miss)}

    assert [name for name, t in trials.items() if t.used] == ["clouds"]
    clouds = trials["clouds"]
    # Cloudier than usual: less sun than estimated.
    assert clouds.adds(12, 90.0) < -0.1
    assert clouds.adds(12, 10.0) > 0.1
    assert clouds.adds(12, None) == 0.0
    assert trials["noise_1"].adds(12, 3.0) == 0.0


def test_a_month_must_pass_first() -> None:
    miss, signals = situation()
    short = MIN_DAYS - 1

    trials = judge({k: v[:short] for k, v in signals.items()}, miss[:short])

    assert not any(t.used for t in trials)
    assert {t.days for t in trials} == {short}
    assert all(t.gain_pct is None for t in trials)


def test_what_a_signal_adds_fades() -> None:
    assert holds(0.5) == holds(3.0) == 1.0
    assert 0 < holds(4.5) < 1
    assert holds(6.0) == holds(12.0) == 0.0
