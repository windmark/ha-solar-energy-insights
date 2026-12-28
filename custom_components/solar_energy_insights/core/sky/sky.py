"""The weather corrections together, as the rest of the integration uses them."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import date, datetime, time, timedelta, tzinfo
from typing import TYPE_CHECKING, Any

from ..estimate import Learned, moved, sun_features
from ..trials import holds
from . import nowcast, recent
from .nowcast import Nowcast, Seen
from .recent import Lead, RecentWeather

if TYPE_CHECKING:
    from ..estimate import Floats
    from ..forecast import PvForecast, Slot

# Below or above this share of the forecast the reason is named.
NAMED = (0.8, 1.25)


@dataclass(frozen=True, slots=True, eq=False)
class Followed:
    """How the panels did up to *at* beside the forecast, and the weights that
    say what that means for the hours after it."""

    at: datetime
    features: Floats
    learned: Learned
    # What the signals that earned their place add, as a log.
    hint: float = 0.0

    def _log(self, ahead_h: float) -> float:
        log = self.learned.sun_log(self.features, ahead_h)
        return log + self.hint * holds(ahead_h)

    def factor(self, slot: Slot) -> float:
        if slot.start < self.at or slot.p50 <= 0:
            return 1.0
        soft = self.learned.history.soft
        ahead = (slot.start - self.at) / timedelta(hours=1) + 0.25
        return moved(slot.p50, self._log(ahead), soft) / slot.p50

    @property
    def share(self) -> float:
        """What the next hour is moved to, as a share of its forecast."""
        return math.exp(self._log(0.5))


@dataclass(frozen=True, slots=True)
class Sky:
    """What the weather corrections make of Solcast for this roof: the last
    days' miss for this morning and tomorrow, then what the panels do for the
    rest of today. Once enough days are learned from, that is the estimate's
    learned weights; until then, a fixed rule on the last hour."""

    recent: RecentWeather
    nowcast: Nowcast = field(default_factory=Nowcast.none)
    # The solar counter's recent readings, for the nowcast.
    seen: Seen = ()
    # From here the panels' own last hour is judged today, so the last days'
    # miss stops: following both lowered the same fog twice.
    handover: datetime | None = None
    learned: Learned | None = None
    # Today's last judgement, kept through the evening and any gap: the
    # weights fade it by themselves.
    followed: Followed | None = None

    @classmethod
    def none(cls) -> Sky:
        return cls(RecentWeather.none())

    def learned_from(
        self, forecast: Mapping[date, float], actual: Mapping[date, float], today: date
    ) -> Sky:
        """Learn from past days: Solcast's forecast each morning, and what the
        panels made, in kWh per day."""
        return replace(self, recent=recent.learn(forecast, actual, today))

    def observe(
        self,
        now: datetime,
        counter_kwh: float | None,
        forecast: PvForecast,
        tz: tzinfo,
        *,
        capped: bool = False,
        hint: float = 0.0,
    ) -> Sky:
        """Take a reading of the solar counter and judge the last hour against
        *forecast*, as it stands before these corrections. Output held back at
        the feed-in cap is not weather, so the nowcast stands down then."""
        seen = nowcast.remember(self.seen, now, counter_kwh)
        latest = Nowcast.none() if capped else nowcast.nowcast(seen, forecast, now)
        return replace(
            self,
            nowcast=latest,
            seen=seen,
            handover=self._handover(latest, forecast, now, tz),
            followed=None
            if capped
            else self._follow(latest, seen, forecast, now, tz, hint),
        )

    def _follow(
        self,
        latest: Nowcast,
        seen: Seen,
        forecast: PvForecast,
        now: datetime,
        tz: tzinfo,
        hint: float,
    ) -> Followed | None:
        kept = self.followed
        if kept and kept.at.astimezone(tz).date() != now.astimezone(tz).date():
            kept = None
        if self.learned is None or not self.learned.sun_ready:
            return None
        if latest.at is None:
            return kept
        last = nowcast.made_over(seen, forecast, nowcast.WINDOW)
        three = nowcast.made_over(seen, forecast, nowcast.LONGER)
        if last is None or three is None:
            return kept
        features = sun_features(
            last, three, self.recent.grey, self.learned.history.soft
        )
        return Followed(latest.at, features, self.learned, hint)

    @property
    def follows(self) -> bool:
        """Whether the learned estimate follows the panels now."""
        return self.followed is not None

    def _handover(
        self, latest: Nowcast, forecast: PvForecast, now: datetime, tz: tzinfo
    ) -> datetime | None:
        """Kept once the day's first hour is judged, so a dim afternoon does not
        hand back."""
        today = now.astimezone(tz).date()
        if self.handover and self.handover.astimezone(tz).date() == today:
            return self.handover
        start = nowcast.judged_from(forecast, today, tz)
        if latest.at is None:
            # Started after the sun was gone: the day was judged without us, and
            # its hours keep the forecast they had.
            midnight = datetime.combine(today + timedelta(days=1), time(), tz)
            over = start is not None and start <= now
            return start if over and forecast.energy(now, midnight) <= 0 else None
        return latest.at if start is None else min(start, latest.at)

    @property
    def active(self) -> bool:
        return self.recent.active or self.nowcast.active or self.follows

    @property
    def today(self) -> Lead:
        """How following the last days' miss does on the day itself."""
        return self.recent.leads[0]

    def factor(self, day: date) -> float:
        """How much the last days' miss scales the forecast for *day*."""
        return self.recent.factor(day)

    def apply(self, forecast: PvForecast, tz: tzinfo) -> PvForecast:
        steady = self.recent.apply(forecast, tz, self.handover)
        if self.followed is None:
            return self.nowcast.apply(steady)
        followed = self.followed
        today = followed.at.astimezone(tz).date()
        return steady.mapped(
            lambda slot: (
                followed.factor(slot)
                if slot.start.astimezone(tz).date() == today
                else 1.0
            )
        )

    def reason(self, day: date, tz: tzinfo) -> str:
        """Why the forecast for *day* differs from Solcast's: "less sun now",
        "more sun now", "fog now", "grey spell" or "none"."""
        at = self.nowcast.at
        reasons = []
        followed = self.followed
        if followed is not None:
            if followed.at.astimezone(tz).date() == day:
                low, high = NAMED
                if followed.share < low:
                    reasons.append("less sun now")
                elif followed.share > high:
                    reasons.append("more sun now")
        elif self.nowcast.active and at is not None and at.astimezone(tz).date() == day:
            reasons.append("fog now")
        handed_over = (
            self.handover is not None and self.handover.astimezone(tz).date() == day
        )
        if self.recent.factor(day) != 1.0 and not handed_over:
            reasons.append("grey spell")
        return ", ".join(reasons) or "none"

    def as_dict(self) -> dict[str, Any]:
        """For diagnostics and the sensor: what is applied, and why."""
        today = self.recent.today
        at = self.nowcast.at
        return {
            "active": self.active,
            "today": today.isoformat() if today else None,
            "recent_ratio": _round(self.recent.ratio),
            "leads": [
                {
                    "active": lead.active,
                    "factor": _round(lead.factor),
                    "days": lead.days,
                    "raw_error_kwh": _round(lead.raw_error_kwh),
                    "corrected_error_kwh": _round(lead.corrected_error_kwh),
                }
                for lead in self.recent.leads
            ],
            "handover": self.handover.isoformat() if self.handover else None,
            "nowcast": {
                "active": self.nowcast.active,
                "at": at.isoformat() if at else None,
                "ratio": _round(self.nowcast.ratio),
            },
            "estimate": self._estimate_dict(),
        }

    def _estimate_dict(self) -> dict[str, Any]:
        learned, followed = self.learned, self.followed
        return {
            "sun_days": learned.sun_days if learned else 0,
            "use_days": learned.use_days if learned else 0,
            # Per hour ahead: the last hour's, the last three's and the last
            # two days' weight.
            "sun_weights": [
                [round(float(w), 2) for w in row] for row in learned.sun_weights
            ]
            if learned
            else [],
            "followed_at": followed.at.isoformat() if followed else None,
            "next_hour_share": _round(followed.share) if followed else None,
        }


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 3)
