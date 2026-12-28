"""Slides about the energy: from the day facts alone, so for every home."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from datetime import timedelta

from ..achievements.facts import DayFacts
from ..achievements.totals import Totals, best_day, nights, totals
from .slides import (
    Bars,
    Slide,
    Tone,
    day_text,
    kwh,
    money,
    names,
    pct,
    times,
    total,
    weekday,
)
from .spans import MIN_MONTH_DAYS, MIN_WEEK_DAYS, MIN_YEAR_DAYS
from .story import SELF_SUFFICIENT, Story, longest, on_its_own

# A forecast this close is a good call.
CLOSE_CALL = 0.2
TIERS = ("bronze", "silver", "gold")


def hero(s: Story) -> Slide:
    t = s.totals
    since = s.sunny[0].day
    value = s.money(t)
    labels: tuple[str, ...]
    values: tuple[float | None, ...]
    name = s.span.name if s.closed else f"{s.span.name} so far"
    if s.yearly:
        _, labels, values = s.by_month(
            lambda m: round(total(f.solar_kwh for f in m), 1)
        )
        late = (since - s.span.first).days > 1
        text = (
            f"of sun{f' since {day_text(since)}' if late else ''}. The house used "
            f"{kwh(t.house)}, and {pct(t.covered)} of that was your own."
        )
        eyebrow = f"Your roof in {name}"
    else:
        labels = tuple(str(f.day.day) for f in s.sunny)
        values = tuple(round(f.solar_kwh or 0.0, 1) for f in s.sunny)
        text = f"of sun, and {pct(t.covered)} of what the house used was your own."
        if value is not None:
            text += f" Worth {money(sum(value), s.x.currency)}."
        eyebrow = name
    known = [v or 0.0 for v in values]
    gaps = (
        None
        if not s.missing
        else "One day is missing from the records."
        if s.missing == 1
        else f"{s.missing} days are missing from the records."
    )
    return Slide(
        "sun",
        Tone.SUN,
        eyebrow,
        kwh(t.solar),
        text,
        Bars(values, labels, "kWh", known.index(max(known))),
        note=gaps,
        about="history",
    )


def best_and_worst(s: Story) -> Slide | None:
    whole = s.whole
    best = best_day(whole)
    if best is None or len(whole) < 2 or not best.solar_kwh:
        return None
    worst = min(whole, key=lambda f: f.solar_kwh or 0.0)
    top, low = best.solar_kwh, worst.solar_kwh or 0.0
    versus = (
        f"That is {times(top / low)} your darkest day, {weekday(worst.day)}, "
        f"which made {kwh(low)}."
        if low >= 0.1
        else f"Your darkest, {weekday(worst.day)}, made almost nothing."
    )
    average = total(f.solar_kwh for f in whole) / len(whole)
    return Slide(
        "best_day",
        Tone.HOME,
        "Your best day",
        kwh(top),
        f"{weekday(best.day)}. {versus}",
        Bars(
            (round(low, 1), round(average, 1), round(top, 1)),
            ("Darkest", "Average", "Best"),
            "kWh",
            2,
        ),
        about="history",
    )


type Fits = Callable[[Totals, float], bool]
PERSONAS: tuple[tuple[Fits, str, str], ...] = (
    (
        lambda t, _n: t.sold_share >= 0.5 and t.covered >= 0.7,
        "The generous neighbour",
        "You sent {sold} of your sun to the street, and still covered {covered} "
        "of your own use.",
    ),
    (
        lambda t, _n: t.covered >= 0.9,
        "The islander",
        "{covered} of what the house used came from your own roof. The grid was "
        "only there for company.",
    ),
    (
        lambda t, _n: t.sold_share <= 0.3,
        "The squirrel",
        "You kept {kept} of your sun at home. Hardly a ray got away.",
    ),
    (
        lambda _t, lasted: lasted >= 0.7,
        "The night owl",
        "{nights} of your nights ran on sunshine from the day before.",
    ),
    (
        lambda _t, _n: True,
        "The all-rounder",
        "You kept {kept} of your sun, sold {sold}, and covered {covered} of the "
        "house's use.",
    ),
)


def persona(s: Story) -> Slide:
    t = s.totals
    lasted, known = nights(s.days)
    share = lasted / known if known else 0.0
    name, text = next((name, text) for fits, name, text in PERSONAS if fits(t, share))
    return Slide(
        "persona",
        Tone.PLUM,
        "You are",
        name,
        text.format(
            sold=pct(t.sold_share),
            kept=pct(1 - t.sold_share),
            covered=pct(t.covered),
            nights=pct(share),
        ),
        Bars(
            (
                round(100 * (1 - t.sold_share)),
                round(100 * t.sold_share),
                round(100 * t.covered),
            ),
            ("Sun kept", "Sun sold", "Own power"),
            "%",
        ),
        about="history",
    )


def worth(s: Story) -> Slide | None:
    value = s.money(s.totals)
    if value is None:
        return None
    avoided, sold = value

    def of(month: Sequence[DayFacts]) -> float | None:
        m = totals(month)
        both = None if m is None else s.money(m)
        return None if both is None else round(sum(both))

    _, labels, values = s.by_month(of)
    known = [v or 0.0 for v in values]
    return Slide(
        "worth",
        Tone.MONEY,
        "What it was worth",
        money(avoided + sold, s.x.currency),
        f"{money(avoided, s.x.currency)} you didn't have to spend on power, and "
        f"{money(sold, s.x.currency)} for what you sold.",
        Bars(values, labels, s.x.currency, known.index(max(known))),
        note="At today's prices.",
        about="history",
    )


def streak(s: Story) -> Slide | None:
    run = longest(s.days, on_its_own)
    if run is None or (n := (run[1] - run[0]).days + 1) < 5:
        return None
    _, labels, values = s.by_month(lambda m: sum(1 for f in m if on_its_own(f)))
    return Slide(
        "streak",
        Tone.HOME,
        "Your longest streak",
        f"{n} days",
        f"in a row on your own power, from {day_text(run[0])} to "
        f"{day_text(run[1])}. Below, the days like that in each month.",
        Bars(values, labels, "days"),
        note=f"At least {pct(SELF_SUFFICIENT)} of each day without the grid.",
        about="achievements",
    )


def bursts(s: Story) -> Slide | None:
    """Half the sun comes on few days."""
    made = sorted((f.solar_kwh or 0.0 for f in s.sunny), reverse=True)
    half, so_far, n = sum(made) / 2, 0.0, 0
    while so_far < half:
        so_far += made[n]
        n += 1
    return Slide(
        "bursts",
        Tone.SUN,
        "Sunshine comes in bursts",
        f"{n} days",
        f"made half of all your power. The other {len(made) - n} days made the "
        "other half.",
        about="history",
    )


def own_power(s: Story) -> Slide | None:
    def share(month: Sequence[DayFacts]) -> float | None:
        t = totals(month)
        return None if t is None else round(t.covered * 100)

    months, labels, values = s.by_month(share)
    known = [(v, k) for k, v in enumerate(values) if v is not None]
    if len(known) < 3:
        return None
    low, at = min(known)
    all_of = sum(1 for v, _ in known if v >= 99)
    text = (
        f"{all_of} months ran almost entirely on your own power. " if all_of > 1 else ""
    )
    return Slide(
        "own_power",
        Tone.HOME,
        "Power of your own",
        f"{max(known)[0]:.0f} % to {low:.0f} %",
        f"{text}{months[at]:%B} leaned on the grid the most.",
        Bars(values, labels, "%", at),
        about="history",
    )


def last_year(s: Story) -> Slide | None:
    """Against the same dates a year earlier, only those known in both."""
    year = s.span.first.year - 1
    then = {
        (f.day.month, f.day.day): f.solar_kwh
        for f in s.earlier
        if f.day.year == year and f.solar_kwh is not None
    }
    pairs = [
        (f.solar_kwh, before)
        for f in s.days
        if (before := then.get((f.day.month, f.day.day))) is not None
    ]
    least = MIN_YEAR_DAYS if s.yearly else MIN_MONTH_DAYS
    a, b = total(x for x, _ in pairs), total(y for _, y in pairs)
    if len(pairs) < least or b <= 0:
        return None
    change = a / b - 1
    if abs(change) < 0.02:
        big, text = "The same", f"as {year}: {kwh(a)} against {kwh(b)}."
    else:
        big = f"{abs(change) * 100:.0f} % {'more' if change > 0 else 'less'}"
        text = f"sun than in {year}: {kwh(a)} against {kwh(b)}."
    return Slide(
        "last_year",
        Tone.SKY,
        "Against last year",
        big,
        text,
        Bars((round(b), round(a)), (str(year), str(year + 1)), "kWh", 1),
        note=f"Over the {len(pairs)} days known in both years."
        if len(pairs) < len(s.sunny)
        else None,
        about="history",
    )


def forecast(s: Story) -> Slide | None:
    """How the morning's forecast and the plan's answers turned out."""
    judged = [f for f in s.days if f.forecast_kwh and f.solar_kwh is not None]
    if len(judged) < MIN_MONTH_DAYS:
        return None
    pairs = [(f.forecast_kwh or 0.0, f.solar_kwh or 0.0) for f in judged]
    # A day of 2 kWh missed by one is no worse than a day of 60 missed by 10.
    close = sum(
        1 for said, made in pairs if abs(made - said) <= max(CLOSE_CALL * said, 1)
    )
    off = sum(m for _, m in pairs) / sum(f for f, _ in pairs) - 1
    lean = (
        "Over the whole time it was spot on."
        if abs(off) < 0.03
        else f"In all, the sun gave {abs(off) * 100:.0f} % "
        f"{'more' if off > 0 else 'less'} than promised."
    )
    calls = [
        (f.said_outlook == "lasts") == f.night_lasted
        for f in judged
        if f.said_outlook in ("lasts", "grid") and f.night_lasted is not None
    ]
    night = (
        f" Whether the battery would last the night was right {sum(calls)} times "
        f"out of {len(calls)}."
        if len(calls) >= MIN_MONTH_DAYS
        else ""
    )
    late = judged[0].day - s.days[0].day > timedelta(days=7)
    kept = f"Kept since {day_text(judged[0].day)}. " if late else ""
    return Slide(
        "plan",
        Tone.SKY,
        "How good was the forecast?",
        f"{close} of {len(judged)} days",
        f"came close to what the morning's forecast said. {lean}{night}",
        note=f"{kept}Close: within {CLOSE_CALL * 100:.0f} %, or 1 kWh on a dark day.",
        about="forecast",
    )


def battery(s: Story) -> Slide | None:
    filled = [f.full for f in s.days if f.full is not None]
    lasted, known = nights(s.days)
    if len(filled) < MIN_WEEK_DAYS or known < MIN_WEEK_DAYS:
        return None
    if lasted == known:
        text = "Every single night ran on the battery until sunrise."
    elif lasted == 0:
        text = "No night made it to sunrise without the grid."
    else:
        text = "nights ran on the battery until sunrise."
    full = sum(filled)
    charged = (
        f"It filled up on {full} of {len(filled)} days." if full else "It never filled."
    )
    return Slide(
        "battery",
        Tone.NIGHT,
        "Your battery",
        f"{lasted} of {known}" + ("" if 0 < lasted < known else " nights"),
        f"{text} {charged}",
        about="solar",
    )


def badges(s: Story) -> Slide | None:
    """The badges earned, each at its highest tier; the golden ones first."""
    best: dict[str, int] = {}
    for e in s.x.earned:
        if s.span.holds(e.on):
            best[e.name] = max(e.tier, best.get(e.name, 0))
    if not best:
        return None
    ranked = sorted(best, key=lambda name: -best[name])
    shown = [f"{name} ({TIERS[best[name]]})" for name in ranked[:3]]
    if more := len(ranked) - len(shown):
        shown.append(f"{more} more")
    level = f" You are now {s.x.level}." if s.x.level else ""
    return Slide(
        "badges",
        Tone.SUN,
        "Badges earned",
        str(len(ranked)),
        f"{names(shown)}.{level}",
        about="achievements",
    )


def tip(s: Story) -> Slide:
    """The one thing the house can do something about: power bought on days
    that also sold some, which a load moved into the sun would have met."""
    t, x = s.totals, s.x
    eyebrow = (
        f"One thing for {s.span.first.year + 1}"
        if s.yearly
        else "One thing for next time"
    )
    movable = total(
        min(f.export_kwh, f.import_kwh)
        for f in s.days
        if f.export_kwh is not None and f.import_kwh is not None
    )
    if movable >= max(0.02 * t.house, 1.0):
        gain = (
            f", worth {money(movable * (x.price - x.feed_in), x.currency)}"
            if x.price is not None and x.feed_in is not None
            else ""
        )
        return Slide(
            "tip",
            Tone.PLUM,
            eyebrow,
            "Follow the sun",
            f"Up to {kwh(movable)} was bought on days that also sold power{gain}. "
            "Start the dishwasher, washing machine and dryer when the sun is out.",
            about="solar",
        )
    if t.bought < 0.05 * t.house:
        text = f"The grid gave only {kwh(t.bought)}. Run things when it suits you."
    else:
        text = (
            f"Almost all of the {kwh(t.bought)} from the grid came on days with no "
            "sun to spare. Other hours for the dishwasher wouldn't have helped."
        )
    return Slide("tip", Tone.PLUM, eyebrow, "Change nothing", text, about="solar")


# ---------------------------------------------------------------- the week


def _sunniest_in_weeks(s: Story) -> str | None:
    best = best_day(s.days)
    if best is None or best.solar_kwh is None:
        return None
    since = [
        f
        for f in s.earlier
        if f.solar_kwh is not None and f.solar_kwh >= best.solar_kwh
    ]
    if since and (gap := (best.day - since[-1].day).days) >= 21:
        return f"{best.day:%A} was your sunniest day in {gap // 7} weeks."
    return None


def _earned(s: Story) -> str | None:
    for e in s.x.earned:
        if s.span.holds(e.on):
            return f"You earned {e.name} ({TIERS[e.tier]})."
    return None


def _against_the_week_before(s: Story) -> str | None:
    before = [
        f.solar_kwh
        for f in s.earlier
        if f.solar_kwh is not None and (s.span.first - f.day).days <= 7
    ]
    b = sum(before)
    if len(before) < 5 or b <= 1:
        return None
    ratio = s.totals.solar / b
    if ratio >= 1.9:
        return f"It had {times(ratio)} the sun of the week before."
    if 0.8 < ratio < 1.25:
        return None
    word = "more" if ratio > 1 else "less"
    return f"It had {abs(ratio - 1) * 100:.0f} % {word} sun than the week before."


def _every_night(s: Story) -> str | None:
    lasted, known = nights(s.days)
    if known and lasted == known:
        return "Every night ran on the battery until sunrise."
    return None


def _own_days(s: Story) -> str | None:
    n = sum(1 for f in s.days if on_its_own(f))
    if not n:
        return None
    return f"{'One day' if n == 1 else f'{n} days'} ran on your own power."


def _best(s: Story) -> str | None:
    best = best_day(s.days)
    if best is None:
        return None
    return f"{best.day:%A} brought the most sun, {kwh(best.solar_kwh or 0.0)}."


# The first with something to say is the week's surprise.
SURPRISES: tuple[Callable[[Story], str | None], ...] = (
    _sunniest_in_weeks,
    _earned,
    _against_the_week_before,
    _every_night,
    _own_days,
    _best,
)


def week(s: Story) -> Slide:
    t, first, last = s.totals, s.span.first, s.span.last
    by_day = {f.day: round(f.solar_kwh or 0.0, 1) for f in s.sunny}
    days = [first + timedelta(days=k) for k in range(7)]
    top = max(by_day, key=lambda d: by_day[d])
    surprise = next(said for tell in SURPRISES if (said := tell(s)))
    start = f"{first.day}" if first.month == last.month else f"{first.day} {first:%b}"
    return Slide(
        "week",
        Tone.SUN if t.covered >= 0.8 else Tone.SKY,
        f"{s.span.name}, {start} to {last.day} {last:%b}",
        kwh(t.solar),
        f"of sun. {kwh(t.bought)} came from the grid, so {pct(t.covered)} of your "
        f"power was your own. {surprise}",
        Bars(
            tuple(by_day.get(d) for d in days),
            tuple(f"{d:%a}" for d in days),
            "kWh",
            days.index(top),
        ),
        about="history",
    )
