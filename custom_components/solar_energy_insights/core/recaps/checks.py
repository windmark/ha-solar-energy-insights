"""Worth a look: what drifted away from this home's own normal.

Slower and smaller than what raises an alert, so it waits for a recap. Each
check says what it found, or nothing. Add one by writing it and naming it in
CHECKS.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from statistics import median

from ..roof import DAYS_TO_PROVE, VOLTAGE_LOST, drift
from .slides import Slide, Tone, day_text, names
from .story import Story

# A string's daily voltage strays 0.4 %; the middle of many days far less.
CREEPING = 0.008
MIN_BRIGHT_DAYS = 8
# The dead of night: what runs then runs all the time.
NIGHT = range(1, 5)
MIN_NIGHTS = 20
NIGHTS_BEFORE = timedelta(days=60)
MORE_AT_NIGHT = 1.25
MORE_WATTS = 40.0
# Losses weigh more in the dark months, so a battery is held against the same
# months a year before.
MIN_CHARGED_KWH = 60.0
GIVES_LESS = 0.03
HOT_INVERTER_C = 70.0
FORECAST_OFF = 0.20
MIN_FORECASTS = 20


@dataclass(frozen=True, slots=True)
class Finding:
    title: str
    text: str


class Fine:
    """Looked at, and as usual."""


FINE = Fine()
# None: not enough known to tell.
type Verdict = Finding | Fine | None


def voltage_creeping(s: Story) -> Verdict:
    infos = {i.n: i for i in s.x.readings.strings}
    until = {t: v for t, v in s.x.readings.hours.items() if t.date() <= s.span.last}
    verdict: Verdict = None
    for info in infos.values():
        for twin in info.twins:
            if twin not in infos:
                continue
            d = drift(until, info, infos[twin], last=400)
            if d is None or d.lost:
                continue
            here = [v for day, v in d.recent if s.span.holds(day)]
            if len(here) < MIN_BRIGHT_DAYS:
                continue
            off = median(here[-max(MIN_BRIGHT_DAYS, 3 * DAYS_TO_PROVE) :])
            if -VOLTAGE_LOST < off <= -CREEPING:
                return Finding(
                    f"{info.name} is slipping",
                    f"Its voltage ended {-off * 100:.1f} % below its usual, "
                    f"measured against {infos[twin].name}. Too little for an "
                    "alert, but worth watching.",
                )
            verdict = FINE
    return verdict


def _given_back(
    charged: Mapping[datetime, float],
    discharged: Mapping[datetime, float],
    holds: Callable[[date], bool],
) -> float | None:
    into = sum(v for t, v in charged.items() if holds(t.date()))
    out = sum(v for t, v in discharged.items() if holds(t.date()))
    return out / into if into >= MIN_CHARGED_KWH else None


def battery_gives_less(s: Story) -> Verdict:
    r, year = s.x.readings, s.span.first.year - 1
    known = {(f.day.month, f.day.day) for f in s.days}
    now = _given_back(r.charged_kwh, r.discharged_kwh, s.span.holds)
    then = _given_back(
        r.charged_kwh,
        r.discharged_kwh,
        lambda d: d.year == year and (d.month, d.day) in known,
    )
    if now is None or then is None:
        return None
    if then - now < GIVES_LESS:
        return FINE
    return Finding(
        "The battery gives back less",
        f"{now * 100:.0f} % of what went in came out again, against "
        f"{then * 100:.0f} % a year before.",
    )


def busier_nights(s: Story) -> Verdict:
    by_night: dict[date, list[float]] = {}
    for t, kwh in s.x.readings.house_kwh.items():
        if t.hour in NIGHT:
            by_night.setdefault(t.date(), []).append(kwh)
    watts = {
        d: 1000 * sum(v) / len(v) for d, v in by_night.items() if len(v) == len(NIGHT)
    }
    here = [w for d, w in watts.items() if s.span.holds(d)]
    before = [
        w for d, w in watts.items() if s.span.first - NIGHTS_BEFORE <= d < s.span.first
    ]
    if len(here) < MIN_NIGHTS or len(before) < MIN_NIGHTS:
        return None
    now, then = median(here), median(before)
    if now < MORE_AT_NIGHT * then or now - then < MORE_WATTS:
        return FINE
    a_year = (now - then) * 8.76
    return Finding(
        "Something runs at night",
        f"Between 1 and 5 o'clock the house used {now:.0f} W, up from "
        f"{then:.0f} W before. Kept up, that is {a_year:.0f} kWh a year.",
    )


def hot_inverter(s: Story) -> Verdict:
    here = [
        (c, t) for t, c in s.x.readings.inverter_c.items() if s.span.holds(t.date())
    ]
    if not here:
        return None
    top = max(here)
    if top[0] < HOT_INVERTER_C:
        return FINE
    return Finding(
        f"The inverter reached {top[0]:.0f} °C",
        f"That was on {day_text(top[1].date())}. Keep the space around it free: "
        "in the heat an inverter protects itself by making less.",
    )


def forecast_leans(s: Story) -> Verdict:
    known = [
        (f.forecast_kwh, f.solar_kwh)
        for f in s.days
        if f.forecast_kwh and f.solar_kwh is not None
    ]
    if len(known) < MIN_FORECASTS:
        return None
    off = sum(made for _, made in known) / sum(said for said, _ in known) - 1
    if abs(off) < FORECAST_OFF:
        return FINE
    if off > 0:
        return Finding(
            "The forecast is too shy",
            f"The sun gave {off * 100:.0f} % more than promised. Check the size "
            "of your roof in the forecast's settings.",
        )
    return Finding(
        "The forecast promises too much",
        f"The sun gave {-off * 100:.0f} % less than promised. A low sun behind "
        "houses or trees does that, and the forecast doesn't know them.",
    )


# What each looks at, the one that matters most first.
CHECKS: tuple[tuple[str, Callable[[Story], Verdict]], ...] = (
    ("the strings", voltage_creeping),
    ("the battery", battery_gives_less),
    ("the nights", busier_nights),
    ("the inverter", hot_inverter),
    ("the forecast", forecast_leans),
)


def worth_a_look(s: Story) -> Slide | None:
    """The findings, or that there are none, if anything could be checked."""
    verdicts = [(what, check(s)) for what, check in CHECKS]
    found = [v for _, v in verdicts if isinstance(v, Finding)]
    fine = [what for what, v in verdicts if v is FINE]
    if found:
        first, *rest = found
        return Slide(
            "worth_a_look",
            Tone.ROOF,
            "Worth a look",
            first.title,
            first.text,
            note=f"Also: {names([_small(f.title) for f in rest])}." if rest else None,
            about="health",
        )
    if not fine:
        return None
    return Slide(
        "worth_a_look",
        Tone.HOME,
        "Worth a look",
        "Nothing",
        f"Checked against your usual: {names(fine)}.",
        about="health",
    )


def _small(title: str) -> str:
    return title[0].lower() + title[1:] if title.startswith("The ") else title
