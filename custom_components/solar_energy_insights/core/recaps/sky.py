"""Slides about the sky and the panels under it: the strings' readings, and
each day against what a clear sky would have given."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from datetime import date, datetime

from ..achievements.facts import DayFacts
from ..roof import Hours, StringInfo, size
from .slides import (
    Bars,
    Grid,
    Row,
    Slide,
    Tone,
    day_text,
    kwh,
    money,
    pct,
)
from .story import Story

# Shade: how much of a string's year has to go missing, and how one-sided.
SHADE_SHARE = 0.01
SHADE_MIN_KWH = 10.0
SHADE_ONE_SIDE = 0.65
NOON = 13
# Silicon loses about 0.3 % of its working voltage per degree.
VOLTS_PER_DEGREE = 0.003
STRONG_SUN = 0.35
MIN_STRONG_HOURS = 200
MIN_DEGREES = 15
# Against the clear days the roof itself has shown, not the model's.
CLEAR_FROM = 0.75
GREY_BELOW = 0.35
SNOWED_IN_BELOW = 0.03
# Panels lose about half a percent a year.
MIN_AGEING_MONTHS = 6
CLEAREST = 3


def _shade_of(
    a: StringInfo, b: StringInfo, hours: Hours
) -> tuple[dict[tuple[int, int], float], float]:
    """What *a* made less than its twin *b* would have it, by month and hour,
    and what it made: kWh."""
    size_a, size_b = size(a, hours), size(b, hours)
    lost: dict[tuple[int, int], float] = defaultdict(float)
    made = 0.0
    if not size_a or not size_b:
        return {}, 0.0
    for at, now in hours.items():
        if a.n in now and b.n in now:
            made += now[a.n].kw
            lost[at.month, at.hour] += now[b.n].kw / size_b * size_a - now[a.n].kw
    return dict(lost), made


def shade(s: Story) -> Slide | None:
    """Something that stands in one string's sun but not in its twin's."""
    infos, hours = {i.n: i for i in s.x.readings.strings}, s.hours
    found = [
        (sum(lost.values()), a, infos[t], lost, made)
        for a in infos.values()
        for t in a.twins
        if t in infos
        for lost, made in [_shade_of(a, infos[t], hours)]
        if made
    ]
    if not found:
        return None
    gone, a, _twin, lost, made = max(found, key=lambda f: f[0])
    late = sum(v for (_, h), v in lost.items() if h >= NOON)
    west = late >= SHADE_ONE_SIDE * gone
    if gone < max(SHADE_SHARE * made, SHADE_MIN_KWH) or (
        not west and gone - late < SHADE_ONE_SIDE * gone
    ):
        return None
    side = {k: v for k, v in lost.items() if (k[1] >= NOON) == west}
    per_hour: dict[int, float] = defaultdict(float)
    for (_, h), v in side.items():
        per_hour[h] += v
    worst = max(per_hour, key=lambda h: per_hour[h])
    counts = [h for h in sorted(per_hour) if per_hour[h] >= 0.35 * per_hour[worst]]
    shown = range(counts[0], counts[-1] + 1)
    months = sorted({m for m, _ in side})
    cost = sum(side.values())
    value = (
        f", {money(cost * s.x.feed_in, s.x.currency)} at your feed-in price"
        if s.x.feed_in is not None
        else ""
    )
    return Slide(
        "shade",
        Tone.ROOF,
        "Something stands in the light",
        f"Look {'west' if west else 'east'} at {worst}:00",
        f"Something there shades {a.name} between {counts[0]}:00 and "
        f"{counts[-1] + 1}:00. It took {kwh(cost)}{value}.",
        grid=Grid(
            tuple(str(h) for h in shown),
            tuple(
                Row(
                    f"{date(2000, m, 1):%b}",
                    tuple(round(max(side.get((m, h), 0.0), 0.0), 2) for h in shown),
                )
                for m in months
            ),
        ),
        about="health",
    )


def peak(s: Story) -> Slide | None:
    """More than the panels are rated for, in the light at a cloud's edge."""
    hours = s.hours
    top: tuple[float, datetime, StringInfo] | None = None
    bright: dict[int, set[date]] = {}
    for info in s.x.readings.strings:
        if not info.kwp:
            continue
        for at, now in hours.items():
            if info.n not in now:
                continue
            share = now[info.n].peak_kw / info.kwp
            if share > 1:
                bright.setdefault(info.n, set()).add(at.date())
            if top is None or share > top[0]:
                top = (share, at, info)
    # A glitch isn't a sunbeam: nothing gets past half as much again.
    if top is None or not 1.02 <= top[0] <= 1.5:
        return None
    share, at, info = top
    kw = share * (info.kwp or 0.0)
    days = len(bright.get(info.n, ()))
    often = f" It went past its rating on {days} days." if days > 1 else ""
    return Slide(
        "peak",
        Tone.SKY,
        "Brighter than bright",
        pct(share),
        f"On {day_text(at.date())} {info.name} briefly gave {kw:.2f} kW from "
        f"{info.kwp:.2f} kW of panels. The edge of a cloud works like a mirror."
        f"{often}",
        Bars((info.kwp or 0.0, round(kw, 2)), ("Rated", "That moment"), "kW", 1),
        about="health",
    )


def _shares(days: Sequence[DayFacts]) -> list[float]:
    """Each day's share of a clear sky, by the clearest days on this roof."""
    found = [v for f in days if (v := f.sky_share) is not None]
    if len(found) < 60:
        return []
    clear = sorted(found)[int(len(found) * 0.93)]
    return [v / clear for v in found] if clear > 0 else []


def skies(s: Story) -> Slide | None:
    shares = _shares(s.whole)
    if not shares:
        return None
    clear = sum(1 for v in shares if v >= CLEAR_FROM)
    grey = sum(1 for v in shares if v < GREY_BELOW)
    mixed = len(shares) - clear - grey
    snow = sum(1 for v in shares if v < SNOWED_IN_BELOW)
    white = (
        f" On {snow} of them the roof made almost nothing, as under snow."
        if snow
        else ""
    )
    return Slide(
        "skies",
        Tone.SKY,
        "The sky above you",
        f"{clear} sunny days",
        f"{mixed} were mixed and {grey} grey all day.{white}",
        Bars((clear, mixed, grey), ("Sunny", "Mixed", "Grey"), "days", 0),
        note="By how much of a clear day's power each one made.",
        about="history",
    )


def shifts(s: Story) -> Slide | None:
    """The longest and the shortest day at work."""
    whole = {f.day for f in s.whole}
    worked: dict[date, int] = defaultdict(int)
    for at, now in s.hours.items():
        if at.date() in whole and sum(r.kw for r in now.values()) > 0.02:
            worked[at.date()] += 1
    if len(worked) < 60:
        return None
    most, least = max(worked.values()), min(worked.values())
    if most - least < 4:
        return None
    long_day = next(f.day for f in s.whole if worked.get(f.day) == most)
    short_day = next(f.day for f in s.whole if worked.get(f.day) == least)
    _, labels, values = s.by_month(
        lambda m: (
            round(sum(h) / len(h))
            if (h := [worked[f.day] for f in m if f.day in worked])
            else None
        )
    )
    return Slide(
        "shifts",
        Tone.SUN,
        "Your roof's longest shift",
        f"{most} hours",
        f"on {day_text(long_day)}. The shortest, on {day_text(short_day)}, was "
        f"over after {least}. Below, an average day in each month.",
        Bars(values, labels, "hours"),
        about="history",
    )


def heat(s: Story) -> Slide | None:
    """How far apart the panels' hottest and coldest bright hours were, by
    the voltage, which falls as they warm up."""
    hours = s.hours
    for info in s.x.readings.strings:
        rated = size(info, hours)
        seen = sorted(
            (r.volts, at)
            for at, now in hours.items()
            if (r := now.get(info.n)) and r.volts and r.kw >= STRONG_SUN * rated > 0
        )
        if len(seen) < MIN_STRONG_HOURS:
            continue
        hot, cold = seen[len(seen) // 50], seen[-1 - len(seen) // 50]
        drop = 1 - hot[0] / cold[0]
        degrees = drop / VOLTS_PER_DEGREE
        if degrees < MIN_DEGREES:
            return None
        return Slide(
            "heat",
            Tone.ROOF,
            "Hot panels work less",
            f"{round(degrees, -1):.0f} degrees",
            f"lay between your panels' hottest and coldest sunny hours. On a day "
            f"like {day_text(hot[1].date())} the heat took about {pct(drop)} of "
            "their voltage, and about as much of their power.",
            note="Worked out from the voltage, which falls as panels warm up.",
            about="health",
        )
    return None


def ageing(s: Story) -> Slide | None:
    """The clearest days of each month against the same months a year before:
    the shade and the sun's path are the same, so what is left is the panels."""

    def clearest(days: Sequence[DayFacts], year: int) -> dict[int, float]:
        months: dict[int, list[float]] = defaultdict(list)
        for f in days:
            if f.day.year == year and (v := f.sky_share) is not None:
                months[f.day.month].append(v)
        return {
            m: sum(sorted(v)[-CLEAREST:]) / CLEAREST
            for m, v in months.items()
            if len(v) >= 20
        }

    year = s.span.first.year
    now, then = clearest(s.days, year), clearest(s.earlier, year - 1)
    both = [now[m] / then[m] for m in now if then.get(m)]
    if len(both) < MIN_AGEING_MONTHS:
        return None
    change = sum(both) / len(both) - 1
    if abs(change) < 0.01:
        big, text = "As good as new", "Under a clear sky the panels gave the same"
    else:
        big = f"{abs(change) * 100:.0f} % {'more' if change > 0 else 'less'}"
        text = "under a clear sky"
    return Slide(
        "ageing",
        Tone.ROOF,
        "Are the panels getting older?",
        big,
        f"{text} as in {year - 1}, on the clearest days of {len(both)} months."
        if abs(change) < 0.01
        else f"{text} than in {year - 1}, on the clearest days of {len(both)} months.",
        note="Panels lose about half a percent a year. Dirt can take a few.",
        about="health",
    )
