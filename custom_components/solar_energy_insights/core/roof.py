"""The roof check: is every string alive, and does each keep its voltage?

Strings of the same panels on the same roof see the same sky, so the ratio of
their voltages hardly moves from one day to the next, whatever the weather. A
panel section that fails takes its share of one string's voltage with it, and
the ratio steps away from its usual value and stays there.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
from enum import StrEnum
from statistics import median
from typing import Any

# Midday, when neither string is in a low sun's shadow, and enough light for
# the inverter to hold both at their working point.
MIDDAY = range(9, 14)
ENOUGH_LIGHT = 0.10
MIN_MIDDAY_HOURS = 2
# Days before the usual ratio means anything, and the days in a row that prove
# a change: one odd day is a cloud or a bird.
MIN_USUAL_DAYS = 14
DAYS_TO_PROVE = 3
PROVEN_WITHIN = timedelta(days=21)
# Over 234 days of a healthy roof, a day strays 0.4 % on average, and no three
# in a row stray a third as far as this. One of a panel's three sections is
# 4 % of an 8-panel string and 2 % of a 16-panel one.
VOLTAGE_LOST = 0.02
SECTIONS_PER_PANEL = 3

# A string without a word while another one works.
SILENT = 0.01
OTHERS_WORK = 0.05
# A live panel has 30 V or more, even under snow; an open switch none.
DEAD_BELOW_V_PER_PANEL = 5.0
DEAD_BELOW_V = 30.0
DEAD_HOURS = 2
# Without a voltage to tell a switched-off string from a covered one.
SILENT_HOURS = 12


@dataclass(frozen=True, slots=True)
class Reading:
    """One string over one hour: mean and highest power, and its voltage."""

    kw: float
    peak_kw: float
    volts: float | None = None


# Local hour start → string number → its reading.
type Hours = Mapping[datetime, Mapping[int, Reading]]


@dataclass(frozen=True, slots=True)
class StringInfo:
    n: int
    name: str
    kwp: float | None = None
    panels: int | None = None
    # Strings that see the same sky with the same panels.
    twins: tuple[int, ...] = ()


class Life(StrEnum):
    WORKING = "working"
    # Too dark to tell.
    RESTING = "resting"
    # Voltage but no power while others work: snow, leaves or deep shade.
    COVERED = "covered"
    # No voltage in daylight.
    DEAD = "dead"


@dataclass(frozen=True, slots=True)
class Drift:
    """A string's voltage against its twin's, as a share of the usual."""

    n: int
    twin: int
    # Days the usual ratio was learned from, and the ratio.
    days: int
    usual: float
    # The last days judged: (day, share off the usual), oldest first.
    recent: tuple[tuple[date, float], ...]
    # Volts at midday on the last day judged, and what the twin says it
    # should have been.
    volts: float | None = None
    expected: float | None = None

    @property
    def off(self) -> float | None:
        """Over the last days needed to prove a change."""
        last = [v for _, v in self.recent[-DAYS_TO_PROVE:]]
        return median(last) if last else None

    @property
    def lost(self) -> bool:
        last = self.recent[-DAYS_TO_PROVE:]
        return (
            len(last) == DAYS_TO_PROVE
            and last[-1][0] - last[0][0] <= PROVEN_WITHIN
            and all(v <= -VOLTAGE_LOST for _, v in last)
        )


@dataclass(frozen=True, slots=True)
class StringHealth:
    n: int
    name: str
    life: Life
    # Since when it has been dead or covered.
    since: datetime | None = None
    volts: float | None = None
    drift: Drift | None = None


def size(info: StringInfo, hours: Hours) -> float:
    """What its power is measured against: its panels, else its best hour."""
    if info.kwp:
        return info.kwp
    return max((h[info.n].peak_kw for h in hours.values() if info.n in h), default=0.0)


def _midday_volts(
    hours: Hours, a: StringInfo, b: StringInfo
) -> dict[date, list[tuple[float, float]]]:
    """Both strings' volts in the bright midday hours of each day."""
    size_a, size_b = size(a, hours), size(b, hours)
    out: dict[date, list[tuple[float, float]]] = {}
    for at, now in hours.items():
        if at.hour not in MIDDAY or a.n not in now or b.n not in now:
            continue
        x, y = now[a.n], now[b.n]
        if (
            x.volts
            and y.volts
            and x.kw >= ENOUGH_LIGHT * size_a > 0
            and y.kw >= ENOUGH_LIGHT * size_b > 0
        ):
            out.setdefault(at.date(), []).append((x.volts, y.volts))
    return {d: v for d, v in out.items() if len(v) >= MIN_MIDDAY_HOURS}


def drift(
    hours: Hours,
    a: StringInfo,
    b: StringInfo,
    known: float | None = None,
    last: int = 30,
) -> Drift | None:
    """*a* against its twin *b*; None before the usual ratio is known.

    The usual is the middle of every day on record but the last few, so a
    string that has just lost some voltage doesn't call that its usual. While
    it stays lost, *known* is the ratio from before: in time, most days on
    record would be days without it."""
    volts = _midday_volts(hours, a, b)
    ratios = {d: median(x / y for x, y in v) for d, v in sorted(volts.items())}
    before = list(ratios.values())[: -DAYS_TO_PROVE or None]
    if len(before) < MIN_USUAL_DAYS:
        return None
    usual = known or median(before)
    day = max(ratios)
    return Drift(
        a.n,
        b.n,
        len(before),
        usual,
        tuple((d, round(r / usual - 1, 4)) for d, r in list(ratios.items())[-last:]),
        round(median(x for x, _ in volts[day]), 1),
        round(median(y for _, y in volts[day]) * usual, 1),
    )


def _life(
    info: StringInfo, hours: Hours, infos: Sequence[StringInfo]
) -> tuple[Life, datetime | None]:
    """Alive, by the last hours in which another string worked."""
    sizes = {i.n: size(i, hours) for i in infos}
    mine = sizes[info.n]
    silent: list[tuple[datetime, Reading]] = []
    newest = max(hours, default=None)
    if newest is None or mine <= 0:
        return Life.RESTING, None
    for at in sorted(hours, reverse=True):
        now = hours[at]
        if info.n not in now:
            continue
        others = max(
            (r.kw / sizes[n] for n, r in now.items() if n != info.n and sizes.get(n)),
            default=0.0,
        )
        if now[info.n].kw >= SILENT * mine:
            if not silent and at.date() == newest.date():
                return Life.WORKING, None
            break
        if others < OTHERS_WORK:
            continue
        silent.append((at, now[info.n]))
        if len(silent) >= SILENT_HOURS:
            break
    if not silent:
        return Life.RESTING, None
    since = silent[-1][0]
    volts = [r.volts for _, r in silent[:DEAD_HOURS]]
    if all(v is not None for v in volts):
        limit = DEAD_BELOW_V_PER_PANEL * info.panels if info.panels else DEAD_BELOW_V
        if len(volts) >= DEAD_HOURS and all((v or 0.0) < limit for v in volts):
            return Life.DEAD, since
    elif len(silent) >= SILENT_HOURS:
        return Life.DEAD, since
    return Life.COVERED, since


def pair(a: int, b: int) -> str:
    return f"{a}/{b}"


def health(
    hours: Hours,
    infos: Sequence[StringInfo],
    known: Mapping[str, float] | None = None,
) -> list[StringHealth]:
    """*known*: the usual ratios to hold on to, by pair."""
    known = known or {}
    by_n = {i.n: i for i in infos}
    newest = max(hours, default=None)
    out = []
    for info in infos:
        life, since = _life(info, hours, infos)
        found = [
            d
            for t in info.twins
            if t in by_n
            and (d := drift(hours, info, by_n[t], known.get(pair(info.n, t))))
        ]
        # Low against every twin is its own loss; low against one of several
        # is that one's gain.
        worst = max(found, key=lambda d: d.off or 0.0, default=None)
        reading = hours[newest].get(info.n) if newest else None
        out.append(
            StringHealth(
                info.n,
                info.name,
                life,
                since,
                None if reading is None else reading.volts,
                worst,
            )
        )
    return out


# ---------------------------------------------------------------- alerts


@dataclass(frozen=True, slots=True)
class Alert:
    """Something to act on: what is wrong and what to do about it."""

    key: str
    title: str
    message: str
    action: str

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _names(infos: Iterable[str]) -> str:
    *most, last = infos
    return f"{', '.join(most)} and {last}" if most else last


def string_alerts(
    found: Sequence[StringHealth], infos: Sequence[StringInfo], today: date
) -> list[Alert]:
    by_n = {i.n: i for i in infos}
    out = []
    for s in found:
        if s.life is Life.DEAD and s.since is not None:
            when = f"{s.since:%H:%M}" if s.since.date() == today else f"{s.since:%A}"
            out.append(
                Alert(
                    f"string_dead_{s.n}",
                    f"{s.name} makes no power",
                    f"No sign of life from {s.name} since {when}, while the rest "
                    "of the roof is working.",
                    "Check whether its DC switch is on. If it is, call your "
                    "installer: a plug or cable may have come loose.",
                )
            )
        elif (d := s.drift) is not None and d.lost and d.volts and d.expected:
            share = -(d.off or 0.0)
            panels = by_n[s.n].panels
            sections = (
                max(round(share * panels * SECTIONS_PER_PANEL), 1) if panels else None
            )
            means = (
                ""
                if sections is None
                else " That is about one section of one panel."
                if sections == 1
                else f" That is about {sections} panel sections."
            )
            out.append(
                Alert(
                    f"string_volts_{s.n}",
                    f"{s.name} lost {share * 100:.0f} % of its voltage",
                    f"On {DAYS_TO_PROVE} bright days in a row {s.name} ran below "
                    f"its usual voltage: {d.volts:.0f} V at midday, where "
                    f"{by_n[d.twin].name} says {d.expected:.0f} V.{means}",
                    "Send this to your installer. A failed bypass diode or a "
                    "bad plug looks like this, and panels are under warranty.",
                )
            )
    return out


def battery_alert(
    away: timedelta | None, sun_kw: float | None, *, told: bool = False
) -> Alert | None:
    """A battery that stays away while there is sun to wake it. Once *told*, a
    cloud doesn't take it back; only the battery does."""
    sun_kw = sun_kw or 0.0
    if away is None or (not told and (away < BATTERY_AWAY or sun_kw < WAKING_SUN_KW)):
        return None
    return Alert(
        "battery_away",
        "The battery hasn't come back",
        f"The inverter hasn't reached it for {_long(away)}, though the sun is "
        f"giving {sun_kw:.1f} kW.",
        "Look at the battery in your inverter's app. If it is offline there too, "
        "switch it off and on, and call your installer if it stays away.",
    )


BATTERY_AWAY = timedelta(hours=1)
WAKING_SUN_KW = 0.3


def _long(t: timedelta) -> str:
    hours = round(t.total_seconds() / 3600)
    return "an hour" if hours <= 1 else f"{hours} hours"


# Stops within this long count together.
GRID_WINDOW_DAYS = 30
GRID_DAYS = 2
GRID_LOST_KWH = 1.0


def grid_alert(stops: Mapping[date, float], today: date) -> Alert | None:
    """The inverter stopped for high grid voltage, on more than one day, and
    it cost something. *stops*: the solar lost on each day, kWh."""
    recent = {
        d: kwh
        for d, kwh in stops.items()
        if timedelta(0) <= today - d <= timedelta(days=GRID_WINDOW_DAYS)
    }
    lost = sum(recent.values())
    if len(recent) < GRID_DAYS or lost < GRID_LOST_KWH:
        return None
    days = _names(f"{d.day} {d:%b}" for d in sorted(recent)[-5:])
    return Alert(
        "grid_voltage",
        "High grid voltage costs you solar",
        f"The inverter had to stop on {len(recent)} days this month because the "
        f"grid's voltage was too high ({days}). About {lost:.0f} kWh was lost.",
        "Write to your grid operator with these days and ask them to check the "
        "voltage at your connection: keeping it in range is their job.",
    )


def health_dict(s: StringHealth) -> dict[str, Any]:
    d = s.drift
    return {
        "n": s.n,
        "name": s.name,
        "life": str(s.life),
        "since": s.since.isoformat() if s.since else None,
        "volts": s.volts,
        "drift": None
        if d is None
        else {
            "twin": d.twin,
            "days": d.days,
            "off_pct": None if d.off is None else round(d.off * 100, 2),
            "lost": d.lost,
            "volts": d.volts,
            "expected": d.expected,
            "recent": [[day.isoformat(), round(v * 100, 2)] for day, v in d.recent],
        },
    }
