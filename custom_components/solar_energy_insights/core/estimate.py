"""The rest of the day, from Solcast and what the house and panels just did.

One estimate that corrects itself, instead of rules that switch on and off:

- The sun: this morning's forecast, moved up or down by how the last hour and
  the last three compare with it, and by how the last two days came out. How
  much each counts, and how fast it fades, is learned per hour ahead from past
  days; on this roof the last hour counts for about 70 % an hour ahead and for
  20 % five hours ahead.
- The house: each clock hour's usual use without the appliances that have their
  own counter, moved by the last hours' use in the same way. An appliance's run
  says little about the hour after it, so runs are kept apart.
- The range: what the same estimate missed by on past days, at the same time of
  day. Each past day's misses, sun and house together, are replayed on today's
  battery, so the share of them that ends a certain way is the chance of it.

Each day's misses are judged by weights learned without that day, so the range
isn't flattered by having seen the answer.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta

import numpy as np
from numpy.typing import NDArray

type Floats = NDArray[np.float64]

HOURS = 24
# Fewer past days than this teach nothing.
MIN_DAYS = 14
# The usual use of an hour: the median of this many days.
USUAL_DAYS = 14
# How far ahead the weights are learned; further ahead the last one holds.
SUN_LEADS = 8
USE_LEADS = 16
# Pulls the weights towards what is expected of any roof: the last hour counts,
# less and less the further ahead.
SUN_PRIOR, SUN_PRIOR_WEIGHT = np.array([0.5, 0.2, 0.0]), 5.0
SUN_PRIOR_FADE = 0.8
USE_PRIOR_WEIGHT = 10.0
# Added to both sides of a ratio, as a share of the array: near dawn and dusk
# next to nothing is made, and ratios of it say nothing.
SOFT_SHARE = 0.01
DEFAULT_KWP = 15.0
# The forecast hour before must hold this much light to be judged, and the hour
# learned from this much.
JUDGED_FROM_KWH = 0.2
LEARNED_FROM_KWH = 0.1
# The most the estimate moves the forecast, as logs: to a tenth, and to e times.
SUN_LIMITS = (-2.3, 1.0)
MISS_LIMITS = (-2.3, 1.2)
# A burst of use counts up to this much, kW.
USE_LIMIT_KW = 1.5
RUN_LIMIT_KW = 2.0
LEAST_USE_KW = 0.05
# Past days replayed for the range, and the hours beside this one.
REPLAYED_DAYS = 45
BESIDE = (-1, 0, 1)
# Past misses are a little smaller than the next ones: as they were, 76 % of
# this roof's afternoons fell in the range meant to hold 80 %; widened, 84 %.
WIDEN = 1.2
# The misses reach this many hours ahead: from an evening to the next sunset.
MISS_HOURS = 48
# A signal on trial is judged on the miss over this many hours.
MISSED_HOURS = 3
NO_SUN_KW = 0.005


@dataclass(frozen=True, slots=True, eq=False)
class History:
    """Past days by local clock hour, oldest first: (days, 24), kWh."""

    days: tuple[date, ...]
    # The forecast saved that morning; NaN where none was.
    forecast: Floats
    made: Floats
    use: Floats
    # What the appliances with their own counter took of it.
    runs: Floats
    # What the two days before each day made against their forecast, at most 1.
    grey: Floats
    kwp: float | None = None
    # Whether that share lowers the forecast while the panels can't tell yet.
    follows_grey: bool = True

    @property
    def soft(self) -> float:
        return SOFT_SHARE * (self.kwp or DEFAULT_KWP)


@dataclass(frozen=True, slots=True)
class Misses:
    """What past days did against their estimate, from this hour on: one row
    per replay, one column per hour from *start*."""

    start: datetime
    # The log of what was made against the estimate, and kW of use beside it.
    sun: Floats = field(repr=False, compare=False)
    use: Floats = field(repr=False, compare=False)
    soft: float

    def __len__(self) -> int:
        return len(self.sun)

    def _hour(self, t: datetime) -> int:
        ahead = (t.astimezone(UTC) - self.start.astimezone(UTC)) / timedelta(hours=1)
        return min(max(int(ahead), 0), self.sun.shape[1] - 1)

    def suns(self, times: tuple[datetime, ...], sun: Floats) -> Floats:
        """The sun as each past day would have had it: (replays, times), kW."""
        logs = WIDEN * self.sun[:, [self._hour(t) for t in times]]
        out = np.maximum((sun + self.soft) * np.exp(logs) - self.soft, 0.0)
        return np.where(sun > NO_SUN_KW, out, 0.0)

    def loads(self, times: tuple[datetime, ...], load: Floats) -> Floats:
        beside = WIDEN * self.use[:, [self._hour(t) for t in times]]
        return np.maximum(load + beside, LEAST_USE_KW)


def _usual(use: Floats) -> Floats:
    """Each hour's median over the days before each day; NaN before the third."""
    out = np.full_like(use, np.nan)
    for i in range(3, len(use)):
        out[i] = _nanmedian(use[max(i - USUAL_DAYS, 0) : i])
    return out


def _nanmedian(rows: Floats) -> Floats:
    """The median of each column, NaN where a column has none."""
    known = ~np.isnan(rows).all(axis=0)
    out = np.full(rows.shape[1], np.nan)
    if known.any():
        out[known] = np.nanmedian(rows[:, known], axis=0)
    return out


def sun_features(
    last: tuple[float, float], three: tuple[float, float], grey: float, soft: float
) -> Floats:
    """How the last hour and the last three compare with their forecast, and the
    last two days, as logs; each as (made, forecast), kWh."""
    return np.array(
        [
            math.log((last[0] + soft) / (last[1] + soft)),
            math.log((three[0] + 2 * soft) / (three[1] + 2 * soft)),
            math.log(grey),
        ]
    )


def _sun_then(
    forecast: Floats, made: Floats, hour: int, grey: float, soft: float
) -> Floats:
    """The features at *hour* of a past day, from its hours."""
    since = max(hour - 3, 0)
    return sun_features(
        (made[hour - 1], forecast[hour - 1]),
        (made[since:hour].sum(), forecast[since:hour].sum()),
        grey,
        soft,
    )


def moved(kw: float, log: float, soft: float) -> float:
    """A forecast moved by *log*: next to nothing stays next to nothing."""
    return max((kw + soft) * math.exp(log) - soft, 0.0)


def use_features(base: Floats, usual: Floats, runs: Floats, hour: int) -> Floats:
    """The last hour's and the last four hours' use beside the usual, that there
    is always some more, and what the appliances just took."""
    since = max(hour - 4, 0)
    beside = np.nan_to_num(base[since:hour] - usual[since:hour])
    last = float(np.clip(beside[-1], -USE_LIMIT_KW, USE_LIMIT_KW))
    four = float(np.clip(beside.mean(), -USE_LIMIT_KW, USE_LIMIT_KW))
    return np.array([last, four, 1.0, min(float(runs[hour - 1]), RUN_LIMIT_KW)])


@dataclass(slots=True)
class _Sums:
    """One ridge fit per hour ahead, with each day's share kept so that it can
    be left out again."""

    # (days, leads, k, k) and (days, leads, k).
    a: Floats
    b: Floats
    count: Floats

    @classmethod
    def empty(cls, days: int, leads: int, k: int) -> _Sums:
        return cls(
            np.zeros((days, leads, k, k)),
            np.zeros((days, leads, k)),
            np.zeros((days, leads)),
        )

    def add(self, day: int, lead: int, x: Floats, y: float, w: float = 1.0) -> None:
        self.a[day, lead] += w * np.outer(x, x)
        self.b[day, lead] += w * x * y
        self.count[day, lead] += 1

    def solve(self, prior: Floats, weight: float) -> tuple[Floats, Floats]:
        """The weights from every day, and those without each day in turn."""
        eye = np.eye(prior.shape[-1]) * weight
        a, b = self.a.sum(axis=0) + eye, self.b.sum(axis=0) + weight * prior
        everything = np.linalg.solve(a, b[..., None])[..., 0]
        without = np.linalg.solve(a - self.a, (b - self.b)[..., None])[..., 0]
        return everything, without


@dataclass(slots=True, eq=False)
class Learned:
    """What the past days taught, ready for today."""

    today: date
    history: History
    sun_weights: Floats
    use_weights: Floats
    sun_days: int
    use_days: int
    # Today's usual use per clock hour, without the appliances.
    usual: Floats
    _sun_without: Floats = field(repr=False)
    _use_without: Floats = field(repr=False)
    _usual_then: Floats = field(repr=False)
    # The same with the appliances.
    _all_then: Floats = field(repr=False)
    _misses: dict[tuple[int, bool], tuple[Floats, Floats]] = field(
        default_factory=dict, repr=False
    )

    @property
    def sun_ready(self) -> bool:
        return self.sun_days >= MIN_DAYS

    @property
    def use_ready(self) -> bool:
        return self.use_days >= MIN_DAYS

    def sun_log(self, features: Floats, ahead_h: float) -> float:
        """How far the forecast *ahead_h* hours from now is moved, as a log."""
        lead = min(max(ahead_h - 0.5, 0.0), SUN_LEADS - 1.0)
        low = min(int(lead), SUN_LEADS - 2)
        share = lead - low
        weights = (
            self.sun_weights[low] * (1 - share) + self.sun_weights[low + 1] * share
        )
        return float(np.clip(weights @ features, *SUN_LIMITS))

    def use_ahead(self, base: Floats, runs: Floats, hour: int) -> Floats:
        """The house's use per hour from *hour* (after the day's first) on, kW."""
        x = use_features(base, self.usual, runs, hour)
        return _use_ahead(self.usual, self.use_weights, x, hour)

    def misses(self, hour: int, start: datetime, *, judged: bool) -> Misses | None:
        """The past days' misses at this clock hour, which began at *start*;
        None with too few. *judged*: the panels could already tell, so the
        estimate followed them; before that, it is the usual."""
        key = (hour, judged)
        if key not in self._misses:
            self._misses[key] = self._replay(hour, judged)
        sun, use = self._misses[key]
        if not (self.sun_ready and self.use_ready) or len(sun) < MIN_DAYS:
            return None
        return Misses(start, sun, use, self.history.soft)

    def missed(self) -> tuple[Floats, Floats]:
        """What the estimate missed over the next three hours, for each past day
        and hour the panels could tell: the sun's as a log, the house's in kW.
        NaN elsewhere. Signals on trial are judged on these."""
        h = self.history
        sun = np.full((len(h.days), HOURS), np.nan)
        use = np.full((len(h.days), HOURS), np.nan)
        for i in range(len(h.days)):
            for hour in range(1, HOURS - MISSED_HOURS):
                if not self._judged(i, hour):
                    continue
                miss = self._miss(i, hour, judged=True)
                if miss is not None:
                    sun[i, hour] = miss[0][:MISSED_HOURS].mean()
                    if not np.isnan(self._usual_then[i]).any():
                        use[i, hour] = miss[1][:MISSED_HOURS].mean()
        return sun, use

    def _replay(self, hour: int, judged: bool) -> tuple[Floats, Floats]:
        h = self.history
        suns, uses = [], []
        n = len(h.days)
        for i in range(max(n - REPLAYED_DAYS, 0), n):
            if np.isnan(self._usual_then[i]).any():
                continue
            for beside in BESIDE if judged else (0,):
                at = hour + beside
                if not 0 <= at < HOURS or (judged and not self._judged(i, at)):
                    continue
                miss = self._miss(i, at, judged)
                if miss is not None:
                    suns.append(miss[0])
                    uses.append(miss[1])
        if not suns:
            empty = np.zeros((0, MISS_HOURS))
            return empty, empty
        return np.array(suns), np.array(uses)

    def _judged(self, i: int, hour: int) -> bool:
        before = self.history.forecast[i, hour - 1] if hour > 0 else 0.0
        return bool(before >= JUDGED_FROM_KWH)

    def _miss(self, i: int, hour: int, judged: bool) -> tuple[Floats, Floats] | None:
        """How day *i* and the day after it went from *hour* on, against what
        would have been estimated then without knowing that day."""
        h = self.history
        follows = i + 1 < len(h.days) and h.days[i + 1] - h.days[i] == timedelta(days=1)
        if np.isnan(h.forecast[i, hour:]).any() or np.isnan(h.made[i, hour:]).any():
            return None
        soft = h.soft
        grey = h.grey[i] if h.follows_grey else 1.0
        # The sun.
        logs = np.zeros(2 * HOURS)
        if judged:
            x = _sun_then(h.forecast[i], h.made[i], hour, h.grey[i], soft)
            leads = np.minimum(np.arange(HOURS - hour), SUN_LEADS - 1)
            factor = np.exp(np.clip(self._sun_without[i][leads] @ x, *SUN_LIMITS))
            expected = np.maximum((h.forecast[i, hour:] + soft) * factor - soft, 0.0)
        else:
            expected = h.forecast[i, hour:] * grey
        logs[hour:HOURS] = np.log((h.made[i, hour:] + soft) / (expected + soft))
        if follows:
            expected = h.forecast[i + 1] * grey
            logs[HOURS:] = np.log((h.made[i + 1] + soft) / (expected + soft))
        # The house: until the panels can tell, the plan takes its usual use.
        if judged:
            base = np.maximum(h.use[i] - h.runs[i], 0.0)
            x = use_features(base, self._usual_then[i], h.runs[i], hour)
            ahead = _use_ahead(self._usual_then[i], self._use_without[i], x, hour)
        else:
            clock = (hour + np.arange(MISS_HOURS)) % HOURS
            ahead = self._all_then[i, clock]
        used = np.concatenate(
            [h.use[i], h.use[i + 1] if follows else np.full(HOURS, np.nan)]
        )
        beside = np.nan_to_num(used[hour:] - ahead[: 2 * HOURS - hour])
        sun, use = np.zeros(MISS_HOURS), np.zeros(MISS_HOURS)
        sun[: 2 * HOURS - hour] = np.clip(np.nan_to_num(logs[hour:]), *MISS_LIMITS)
        use[: 2 * HOURS - hour] = beside
        return sun, use


@dataclass(frozen=True, slots=True)
class Expected:
    """What the plan takes for the hours until sunset, and how past days went
    beside it."""

    # The start of the clock hour now.
    start: datetime
    # The house's use per hour from then, kW; None: its usual use.
    use_kw: tuple[float, ...] | None = None
    misses: Misses | None = None

    def use_at(self, t: datetime) -> float:
        assert self.use_kw is not None
        ahead = (t.astimezone(UTC) - self.start.astimezone(UTC)) / timedelta(hours=1)
        return self.use_kw[min(max(int(ahead), 0), len(self.use_kw) - 1)]


def _use_ahead(usual: Floats, weights: Floats, x: Floats, hour: int) -> Floats:
    leads = np.arange(MISS_HOURS)
    base = np.nan_to_num(usual[(hour + leads) % HOURS])
    more = weights[np.minimum(leads, USE_LEADS - 1)] @ x
    out: Floats = np.maximum(base + more, LEAST_USE_KW)
    return out


def learn(history: History, today: date) -> Learned:
    """Fit the weights on every past day."""
    h = history
    n = len(h.days)
    soft = h.soft
    base = np.maximum(h.use - h.runs, 0.0)
    usual_then = _usual(base)
    suns = _Sums.empty(n, SUN_LEADS, 3)
    uses = _Sums.empty(n, USE_LEADS, 4)
    for i in range(n):
        f, y = h.forecast[i], h.made[i]
        if not np.isnan(f).any() and not np.isnan(y).any():
            for hour in range(1, HOURS):
                if f[hour - 1] < JUDGED_FROM_KWH:
                    continue
                x = _sun_then(f, y, hour, h.grey[i], soft)
                for k in range(hour, min(hour + SUN_LEADS, HOURS)):
                    if f[k] >= LEARNED_FROM_KWH:
                        miss = math.log((y[k] + soft) / (f[k] + soft))
                        suns.add(i, k - hour, x, miss, f[k])
        if np.isnan(usual_then[i]).any() or np.isnan(h.use[i]).any():
            continue
        for hour in range(7, HOURS):
            x = use_features(base[i], usual_then[i], h.runs[i], hour)
            for k in range(hour, min(hour + USE_LEADS, HOURS)):
                uses.add(i, k - hour, x, h.use[i, k] - usual_then[i, k])
    fade = SUN_PRIOR_FADE ** np.arange(SUN_LEADS)
    sun_weights, sun_without = suns.solve(
        SUN_PRIOR[None, :] * fade[:, None], SUN_PRIOR_WEIGHT
    )
    use_weights, use_without = uses.solve(np.zeros((USE_LEADS, 4)), USE_PRIOR_WEIGHT)
    return Learned(
        today=today,
        history=h,
        sun_weights=sun_weights,
        use_weights=use_weights,
        sun_days=int((suns.count.sum(axis=1) > 0).sum()),
        use_days=int((uses.count.sum(axis=1) > 0).sum()),
        usual=_nanmedian(base[-USUAL_DAYS:]) if n else np.full(HOURS, np.nan),
        _sun_without=sun_without,
        _use_without=use_without,
        _usual_then=usual_then,
        _all_then=_usual(h.use),
    )


def history_of(
    days: tuple[date, ...],
    forecast: Mapping[date, list[float]],
    made: Mapping[tuple[date, int], float],
    use: Mapping[tuple[date, int], float],
    runs: Mapping[tuple[date, int], float],
    grey: Mapping[date, float],
    kwp: float | None = None,
    *,
    follows_grey: bool = True,
    cap_kw: float | None = None,
) -> History:
    """Lay the recorder's hours out by day. An hour held back at the feed-in cap
    says nothing about the weather, so it counts as made as forecast."""

    def rows(series: Mapping[tuple[date, int], float], missing: float) -> Floats:
        return np.array(
            [[series.get((d, h), missing) for h in range(HOURS)] for d in days],
            dtype=float,
        ).reshape(len(days), HOURS)

    f = np.array(
        [forecast.get(d, [np.nan] * HOURS) for d in days], dtype=float
    ).reshape(len(days), HOURS)
    y = rows(made, np.nan)
    if cap_kw is not None:
        with np.errstate(invalid="ignore"):
            y = np.where((y >= 0.95 * cap_kw) & (f > y), f, y)
    return History(
        days=days,
        forecast=f,
        made=y,
        use=rows(use, np.nan),
        runs=rows(runs, 0.0),
        grey=np.array([grey.get(d, 1.0) for d in days], dtype=float),
        kwp=kwp,
        follows_grey=follows_grey,
    )


__all__ = [
    "Expected",
    "History",
    "Learned",
    "Misses",
    "history_of",
    "learn",
    "moved",
    "sun_features",
]
