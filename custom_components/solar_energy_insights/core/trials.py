"""Signals on trial: does cloud cover, who is home or an appliance's remaining
time explain what the estimate still misses?

Every signal is judged as it would have been used: each day by what the days
before it taught, on the miss over the next three hours. Try many signals and
the best of them looks useful by luck alone, so the days are also shuffled, and
a signal is used only once it beats what the best of them all gains by luck.
Until then it is only recorded.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

import numpy as np

from .estimate import HOURS, Floats

# Days with the signal and the miss before it is judged.
MIN_DAYS = 30
# Days learned from before the first one is judged.
WARM_UP = 10
SHUFFLES = 60
LUCK_SHARE = 0.95
# A signal must also take away this much of the miss, %, to be worth following.
LEAST_GAIN_PCT = 3.0
# Pulls a signal's weight towards nothing, in readings.
PRIOR = 35.0
# A reading counts up to this far from its hour's usual, in deviations.
FAR = 2.5
# What a used signal adds holds this many hours and is gone after as many more.
HOLDS_H = 3.0


@dataclass(frozen=True, slots=True)
class Trial:
    """How one signal does on one miss: the sun's or the house's."""

    signal: str
    days: int
    # How much of the miss it takes away, and what luck takes away, in %.
    gain_pct: float | None = None
    luck_pct: float | None = None
    weight: float = 0.0
    usual: Floats = field(
        default_factory=lambda: np.full(HOURS, np.nan), repr=False, compare=False
    )
    spread: Floats = field(
        default_factory=lambda: np.full(HOURS, np.nan), repr=False, compare=False
    )

    @property
    def used(self) -> bool:
        return (
            self.gain_pct is not None
            and self.luck_pct is not None
            and self.gain_pct > max(self.luck_pct, LEAST_GAIN_PCT)
        )

    def adds(self, hour: int, value: float | None) -> float:
        """What the signal's value now says of the next hours."""
        if not self.used or value is None:
            return 0.0
        usual, spread = self.usual[hour], self.spread[hour]
        if np.isnan(usual) or np.isnan(spread) or spread <= 0:
            return 0.0
        return float(self.weight * np.clip((value - usual) / spread, -FAR, FAR))


def holds(ahead_h: float) -> float:
    """How much of what a signal adds is left *ahead_h* hours on."""
    return float(np.clip(2 - ahead_h / HOLDS_H, 0.0, 1.0))


def _running(values: Floats) -> tuple[Floats, Floats]:
    """Each hour's mean and deviation over the days before each day, and after
    the last one: (days + 1, 24)."""
    known = ~np.isnan(values)
    filled = np.where(known, values, 0.0)

    def before(rows: Floats) -> Floats:
        return np.vstack([np.zeros(rows.shape[1]), np.cumsum(rows, axis=0)])

    count = before(known.astype(float))
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = np.where(count > 1, before(filled) / count, np.nan)
        square = before(filled**2) / count - mean**2
    return mean, np.sqrt(np.maximum(square, 0.0))


def _walk(values: Floats, miss: Floats) -> tuple[float, float]:
    """The gain, in %, of using a signal day by day, and its weight now."""
    usual, spread = _running(values)
    with np.errstate(invalid="ignore", divide="ignore"):
        x = np.clip((values - usual[:-1]) / spread[:-1], -FAR, FAR)
    ok = ~np.isnan(x) & ~np.isnan(miss)
    x, y = np.where(ok, x, 0.0), np.where(ok, miss, 0.0)
    xy = np.concatenate([[0.0], np.cumsum((x * y).sum(axis=1))])
    xx = np.concatenate([[0.0], np.cumsum((x * x).sum(axis=1))])
    weights = xy / (xx + PRIOR)
    judged = ok.copy()
    judged[:WARM_UP] = False
    if not judged.any():
        return 0.0, 0.0
    without = np.abs(y[judged]).mean()
    left = np.abs(y - weights[:-1, None] * x)[judged].mean()
    return 100 * (1 - left / without) if without > 0 else 0.0, float(weights[-1])


def judge(signals: Mapping[str, Floats], miss: Floats) -> tuple[Trial, ...]:
    """Every signal, (days, 24) like *miss*, against the same miss."""
    trials, enough = [], {}
    known = ~np.isnan(miss)
    for name, values in sorted(signals.items()):
        days = int((known & ~np.isnan(values)).any(axis=1).sum())
        if days >= MIN_DAYS:
            enough[name] = values
        else:
            trials.append(Trial(name, days))
    if not enough:
        return tuple(trials)
    rng = np.random.default_rng(len(miss))
    best = []
    for _ in range(SHUFFLES):
        order = rng.permutation(len(miss))
        best.append(max(_walk(values[order], miss)[0] for values in enough.values()))
    luck = float(np.quantile(best, LUCK_SHARE))
    for name, values in enough.items():
        gain, weight = _walk(values, miss)
        usual, spread = _running(values)
        days = int((known & ~np.isnan(values)).any(axis=1).sum())
        trials.append(Trial(name, days, gain, luck, weight, usual[-1], spread[-1]))
    return tuple(sorted(trials, key=lambda t: t.signal))
