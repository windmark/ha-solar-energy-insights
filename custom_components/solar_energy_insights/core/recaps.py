"""Recaps: a week, a month or a year told in a few slides.

Each slide says one thing in large type, with a sentence or two under it. A
slide with nothing to say is left out. All from the day facts already kept, so
a recap can be told again at any time.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from enum import StrEnum
from typing import Any

from .achievements.facts import DayFacts

# A month or year needs this much of it known to be worth telling.
MIN_WEEK_DAYS = 4
MIN_MONTH_DAYS = 10
MIN_YEAR_DAYS = 60
WEEKS_KEPT = 12
# As the streak of the same name.
SELF_SUFFICIENT = 0.95
# A forecast this close is a good call.
CLOSE_CALL = 0.2


class Period(StrEnum):
    WEEK = "week"
    MONTH = "month"
    YEAR = "year"


class Tone(StrEnum):
    """What a slide is about, which picks its colour."""

    SUN = "sun"
    SKY = "sky"
    NIGHT = "night"
    HOME = "home"
    MONEY = "money"
    ROOF = "roof"
    PLUM = "plum"


@dataclass(frozen=True, slots=True)
class Bars:
    values: tuple[float | None, ...]
    labels: tuple[str, ...]
    unit: str
    # The bar to pick out.
    mark: int | None = None


@dataclass(frozen=True, slots=True)
class Slide:
    key: str
    tone: Tone
    eyebrow: str
    big: str
    text: str
    chart: Bars | None = None
    # Small print: how it was worked out, or what to make of it.
    note: str | None = None
    # Which page has the details: solar, history, forecast, health, achievements.
    about: str | None = None


@dataclass(frozen=True, slots=True)
class Span:
    """A calendar week, month or year, by its key: 2026-W52, 2026-12, 2026."""

    period: Period
    key: str
    first: date
    last: date

    @property
    def name(self) -> str:
        if self.period is Period.WEEK:
            return f"Week {self.first.isocalendar().week}"
        if self.period is Period.MONTH:
            return f"{self.first:%B %Y}"
        return str(self.first.year)

    @property
    def short(self) -> str:
        """Without the year, for a recap that just got ready."""
        return f"{self.first:%B}" if self.period is Period.MONTH else self.name

    def holds(self, day: date) -> bool:
        return self.first <= day <= self.last


@dataclass(frozen=True, slots=True)
class Extras:
    """What the day facts don't hold."""

    price: float | None = None
    feed_in: float | None = None
    currency: str = ""
    level: str | None = None
    # (badge and tier, the day it was earned).
    badges: tuple[tuple[str, date], ...] = ()
    # Slides made elsewhere, such as from the strings' readings.
    slides: tuple[Slide, ...] = field(default=())


def week_of(day: date) -> Span:
    monday = day - timedelta(days=day.weekday())
    year, week, _ = day.isocalendar()
    return Span(Period.WEEK, f"{year}-W{week:02d}", monday, monday + timedelta(days=6))


def month_of(day: date) -> Span:
    first = day.replace(day=1)
    after = (first + timedelta(days=32)).replace(day=1)
    return Span(Period.MONTH, f"{day:%Y-%m}", first, after - timedelta(days=1))


def year_of(day: date) -> Span:
    return Span(
        Period.YEAR, str(day.year), date(day.year, 1, 1), date(day.year, 12, 31)
    )


SPANS: tuple[tuple[Callable[[date], Span], int], ...] = (
    (year_of, MIN_YEAR_DAYS),
    (month_of, MIN_MONTH_DAYS),
    (week_of, MIN_WEEK_DAYS),
)


def spans(days: Sequence[DayFacts], today: date) -> list[Span]:
    """Every closed period with enough days to tell, the newest first; on the
    same day the longer one first. Weeks only from the last few months."""
    out: list[Span] = []
    for of, least in SPANS:
        count: dict[Span, int] = {}
        for f in days:
            if f.solar_kwh is not None:
                span = of(f.day)
                count[span] = count.get(span, 0) + 1
        out += [s for s, n in count.items() if n >= least and s.last < today]
    oldest_week = today - timedelta(weeks=WEEKS_KEPT, days=today.weekday())
    rank = {Period.WEEK: 0, Period.MONTH: 1, Period.YEAR: 2}
    return sorted(
        (s for s in out if s.period is not Period.WEEK or s.first >= oldest_week),
        key=lambda s: (s.last, rank[s.period]),
        reverse=True,
    )


def span_from(key: str) -> Span | None:
    """The period a key names, whether or not it has closed."""
    try:
        if "-W" in key:
            year, week = key.split("-W")
            return week_of(date.fromisocalendar(int(year), int(week), 1))
        if "-" in key:
            year, month = key.split("-")
            return month_of(date(int(year), int(month), 1))
        return year_of(date(int(key), 1, 1))
    except ValueError:
        return None


# ---------------------------------------------------------------- numbers


def _day(d: date) -> str:
    return f"{d.day} {d:%B}"


def _weekday(d: date) -> str:
    return f"{d:%A} {d.day} {d:%b}"


def _kwh(value: float) -> str:
    return f"{value:,.0f} kWh" if abs(value) >= 10 else f"{value:.1f} kWh"


def _pct(share: float) -> str:
    return f"{share * 100:.0f} %"


def _sum(values: Iterable[float | None]) -> float:
    return sum(v for v in values if v is not None)


def _times(ratio: float) -> str:
    return f"{ratio:.0f} times" if ratio >= 3 else f"{ratio:.1f} times"


SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "JPY": "¥"}


def money(value: float, currency: str) -> str:
    sign = SYMBOLS.get(currency)
    amount = f"{value:,.0f}" if abs(value) >= 20 else f"{value:,.2f}"
    return f"{sign}{amount}" if sign else f"{amount} {currency}".strip()


@dataclass(frozen=True, slots=True)
class Totals:
    days: int
    solar: float
    house: float
    bought: float
    sold: float

    @property
    def covered(self) -> float:
        """The share of the house's use that didn't come from the grid."""
        return max(0.0, 1 - self.bought / self.house) if self.house > 0 else 0.0

    @property
    def own_use(self) -> float:
        return max(self.house - self.bought, 0.0)

    @property
    def sold_share(self) -> float:
        return min(self.sold / self.solar, 1.0) if self.solar > 0 else 0.0


def totals(days: Sequence[DayFacts]) -> Totals | None:
    """Over the days whose meters are all known; None without any."""
    known = [
        f
        for f in days
        if f.solar_kwh is not None
        and f.import_kwh is not None
        and f.export_kwh is not None
    ]
    if not known:
        return None
    return Totals(
        len(known),
        _sum(f.solar_kwh for f in known),
        _sum(f.house_kwh for f in known),
        _sum(f.import_kwh for f in known),
        _sum(f.export_kwh for f in known),
    )


def worth(t: Totals, x: Extras) -> tuple[float, float] | None:
    """What wasn't bought, and what was sold, in money."""
    if x.price is None or x.feed_in is None:
        return None
    return t.own_use * x.price, t.sold * x.feed_in


def longest(
    days: Sequence[DayFacts], holds: Callable[[DayFacts], bool | None]
) -> tuple[date, date] | None:
    """The longest run of days in a row for which *holds* is true."""
    best: tuple[date, date] | None = None
    start: date | None = None
    before: date | None = None
    for f in days:
        if not holds(f):
            start = None
            continue
        if start is None or before is None or f.day - before != timedelta(days=1):
            start = f.day
        before = f.day
        if best is None or f.day - start > best[1] - best[0]:
            best = (start, f.day)
    return best


def _by_month(
    days: Sequence[DayFacts], of: Callable[[Sequence[DayFacts]], float | None]
) -> tuple[tuple[str, ...], tuple[float | None, ...]]:
    months = sorted({f.day.replace(day=1) for f in days})
    return (
        tuple(f"{m:%b}" for m in months),
        tuple(of([f for f in days if f.day.replace(day=1) == m]) for m in months),
    )


# ---------------------------------------------------------------- slides


def _best_and_worst(sunny: list[DayFacts]) -> Slide | None:
    # A day the recorder missed part of isn't a dark one.
    whole = [f for f in sunny if f.house_complete is not False]
    if len(whole) < 2:
        return None
    best = max(whole, key=lambda f: f.solar_kwh or 0.0)
    worst = min(whole, key=lambda f: f.solar_kwh or 0.0)
    top, low = best.solar_kwh or 0.0, worst.solar_kwh or 0.0
    if top <= 0:
        return None
    versus = (
        f" That is {_times(top / low)} your darkest day, {_weekday(worst.day)}, "
        f"which made {_kwh(low)}."
        if low >= 0.1
        else f" Your darkest, {_weekday(worst.day)}, made almost nothing."
    )
    average = _sum(f.solar_kwh for f in whole) / len(whole)
    return Slide(
        "best_day",
        Tone.HOME,
        "Your best day",
        _kwh(top),
        f"{_weekday(best.day)}.{versus}",
        Bars(
            (round(low, 1), round(average, 1), round(top, 1)),
            ("Darkest", "Average", "Best"),
            "kWh",
            2,
        ),
        about="history",
    )


def _plan(days: Sequence[DayFacts]) -> Slide | None:
    """How the morning's forecast and the plan's answers turned out."""
    judged = [
        (f.forecast_kwh, f.solar_kwh)
        for f in days
        if f.forecast_kwh and f.solar_kwh is not None
    ]
    if len(judged) < MIN_MONTH_DAYS:
        return None
    # A day of 2 kWh missed by one is no worse than a day of 60 missed by 10.
    close = sum(
        1 for said, made in judged if abs(made - said) <= max(CLOSE_CALL * said, 1.0)
    )
    said, made = sum(s for s, _ in judged), sum(m for _, m in judged)
    off = made / said - 1
    lean = (
        "Over the whole time it was spot on."
        if abs(off) < 0.03
        else f"In all, the sun gave {abs(off) * 100:.0f} % "
        f"{'more' if off > 0 else 'less'} than promised."
    )
    nights = [
        (f.said_outlook == "lasts", bool(f.night_lasted))
        for f in days
        if f.said_outlook in ("lasts", "grid") and f.night_lasted is not None
    ]
    right = sum(1 for a, b in nights if a == b)
    night = (
        f" Whether the battery would last the night was right {right} times "
        f"out of {len(nights)}."
        if len(nights) >= MIN_MONTH_DAYS
        else ""
    )
    return Slide(
        "plan",
        Tone.SKY,
        "How good was the forecast?",
        f"{close} of {len(judged)} days",
        f"came close to what the morning's forecast said. {lean}{night}",
        note=f"Close: within {CLOSE_CALL * 100:.0f} %, or 1 kWh on a dark day.",
        about="forecast",
    )


def _battery(days: Sequence[DayFacts]) -> Slide | None:
    filled = [f.full for f in days if f.full is not None]
    nights = [f.night_lasted for f in days if f.night_lasted is not None]
    if len(filled) < MIN_WEEK_DAYS or len(nights) < MIN_WEEK_DAYS:
        return None
    lasted = sum(nights)
    full = sum(filled)
    if lasted == len(nights):
        text = "Every single night ran on the battery until sunrise."
    elif lasted == 0:
        text = "No night made it to sunrise without the grid."
    else:
        text = "nights ran on the battery until sunrise."
    charged = (
        "It never filled up."
        if full == 0
        else f"It filled up on {full} of {len(filled)} days."
    )
    return Slide(
        "battery",
        Tone.NIGHT,
        "Your battery",
        f"{lasted} of {len(nights)}" + ("" if 0 < lasted < len(nights) else " nights"),
        f"{text} {charged}",
        about="solar",
    )


def _tip(days: Sequence[DayFacts], t: Totals, x: Extras, eyebrow: str) -> Slide:
    """The one thing the house can do something about: power bought on days
    that also sold some, which a load moved into the sun would have met."""
    movable = _sum(
        min(f.export_kwh, f.import_kwh)
        for f in days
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
            f"Up to {_kwh(movable)} was bought on days that also sold "
            f"power{gain}. Start the dishwasher, washing machine and dryer when "
            "the sun is out.",
            about="solar",
        )
    if t.bought < 0.05 * t.house:
        text = f"The grid gave only {_kwh(t.bought)}. Run things when it suits you."
    else:
        text = (
            f"Almost all of the {_kwh(t.bought)} from the grid came on days "
            "with no sun to spare. Other hours for the dishwasher wouldn't have "
            "helped."
        )
    return Slide("tip", Tone.PLUM, eyebrow, "Change nothing", text, about="solar")


def _worth(days: Sequence[DayFacts], t: Totals, x: Extras) -> Slide | None:
    value = worth(t, x)
    if value is None:
        return None
    avoided, sold = value

    def of(month: Sequence[DayFacts]) -> float | None:
        m = totals(month)
        both = None if m is None else worth(m, x)
        return None if both is None else round(sum(both))

    labels, values = _by_month(days, of)
    return Slide(
        "worth",
        Tone.MONEY,
        "What it was worth",
        money(avoided + sold, x.currency),
        f"{money(avoided, x.currency)} you didn't have to spend on power, and "
        f"{money(sold, x.currency)} for what you sold.",
        Bars(
            values, labels, x.currency, values.index(max(values, key=lambda v: v or 0))
        ),
        note="At today's prices.",
        about="history",
    )


PERSONAS: tuple[tuple[Callable[[Totals, float], bool], str, str], ...] = (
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
        lambda _t, nights: nights >= 0.7,
        "The night owl",
        "{nights} of your nights ran on sunshine from the day before.",
    ),
)


def _persona(t: Totals, days: Sequence[DayFacts]) -> Slide:
    known = [f.night_lasted for f in days if f.night_lasted is not None]
    nights = sum(known) / len(known) if known else 0.0
    name, text = next(
        ((name, text) for fits, name, text in PERSONAS if fits(t, nights)),
        (
            "The all-rounder",
            "You kept {kept} of your sun, sold {sold}, and covered {covered} of "
            "the house's use.",
        ),
    )
    return Slide(
        "persona",
        Tone.PLUM,
        "You are",
        name,
        text.format(
            sold=_pct(t.sold_share),
            kept=_pct(1 - t.sold_share),
            covered=_pct(t.covered),
            nights=_pct(nights),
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


def _on_its_own(f: DayFacts) -> bool:
    return (s := f.self_sufficiency) is not None and s >= SELF_SUFFICIENT


def _streak(days: Sequence[DayFacts]) -> Slide | None:
    run = longest(days, _on_its_own)
    if run is None or (n := (run[1] - run[0]).days + 1) < 5:
        return None
    labels, values = _by_month(days, lambda m: sum(1 for f in m if _on_its_own(f)))
    return Slide(
        "streak",
        Tone.HOME,
        "Your longest streak",
        f"{n} days",
        f"in a row on your own power, from {_day(run[0])} to {_day(run[1])}. "
        "Below, the days like that in each month.",
        Bars(values, labels, "days"),
        note=f"At least {_pct(SELF_SUFFICIENT)} of each day without the grid.",
        about="achievements",
    )


def _bursts(sunny: list[DayFacts]) -> Slide | None:
    """Half the sun comes on few days."""
    made = sorted((f.solar_kwh or 0.0 for f in sunny), reverse=True)
    half, so_far = sum(made) / 2, 0.0
    if not half:
        return None
    n = 0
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


def _covered_by_month(days: Sequence[DayFacts]) -> Slide | None:
    def share(month: Sequence[DayFacts]) -> float | None:
        t = totals(month)
        return None if t is None else round(t.covered * 100)

    labels, values = _by_month(days, share)
    names = sorted({f.day.replace(day=1) for f in days})
    known = [(v, k) for k, v in enumerate(values) if v is not None]
    if len(known) < 3:
        return None
    low, at = min(known)
    all_of = [labels[k] for v, k in known if v >= 99]
    text = (
        f"{len(all_of)} months ran almost entirely on your own power. "
        if len(all_of) > 1
        else ""
    )
    return Slide(
        "own_power",
        Tone.HOME,
        "Power of your own",
        f"{max(known)[0]:.0f} % to {low:.0f} %",
        f"{text}{names[at]:%B} leaned on the grid the most.",
        Bars(values, labels, "%", at),
        about="history",
    )


def _against_last_year(
    days: Sequence[DayFacts], before: Sequence[DayFacts], span: Span
) -> Slide | None:
    """Against the same dates a year earlier, only those known in both."""

    def date_of(d: date) -> tuple[int, int]:
        return d.month, d.day

    then = {date_of(f.day): f for f in before if f.solar_kwh is not None}
    pairs = [
        (f.solar_kwh, then[date_of(f.day)].solar_kwh)
        for f in days
        if f.solar_kwh is not None and date_of(f.day) in then
    ]
    least = MIN_YEAR_DAYS if span.period is Period.YEAR else MIN_MONTH_DAYS
    a, b = _sum(x for x, _ in pairs), _sum(y for _, y in pairs)
    if len(pairs) < least or b <= 0:
        return None
    change = a / b - 1
    year = span.first.year - 1
    if abs(change) < 0.02:
        big, text = "The same", f"as {year}: {_kwh(a)} against {_kwh(b)}."
    else:
        word = "more" if change > 0 else "less"
        big = f"{abs(change) * 100:.0f} % {word}"
        text = f"sun than in {year}: {_kwh(a)} against {_kwh(b)}."
    return Slide(
        "last_year",
        Tone.SKY,
        "Against last year",
        big,
        text,
        Bars((round(b), round(a)), (str(year), str(year + 1)), "kWh", 1),
        note=f"Over the {len(pairs)} days known in both years."
        if len(pairs) < len(days)
        else None,
        about="history",
    )


def _trophies(span: Span, x: Extras) -> Slide | None:
    earned = [name for name, on in x.badges if span.holds(on)]
    if not earned:
        return None
    shown = list(dict.fromkeys(reversed(earned)))[:4]
    more = len(set(earned)) - len(shown)
    listed = ", ".join(shown) + (f" and {more} more" if more > 0 else "")
    level = f" You are now {x.level}." if x.level else ""
    return Slide(
        "badges",
        Tone.SUN,
        "Badges earned",
        str(len(set(earned))),
        f"{listed}.{level}",
        about="achievements",
    )


def _hero(
    span: Span, t: Totals, sunny: list[DayFacts], x: Extras, closed: bool
) -> Slide:
    since = sunny[0].day
    late = (since - span.first).days > 1
    name = span.name if closed else f"{span.name} so far"
    value = worth(t, x)
    if span.period is Period.YEAR:
        labels, values = _by_month(
            sunny, lambda m: round(_sum(f.solar_kwh for f in m), 1)
        )
        text = (
            f"of sun{f' since {_day(since)}' if late else ''}. The house used "
            f"{_kwh(t.house)}, and {_pct(t.covered)} of that was your own."
        )
        eyebrow = f"Your roof in {name}"
    else:
        labels = tuple(str(f.day.day) for f in sunny)
        values = tuple(round(f.solar_kwh or 0.0, 1) for f in sunny)
        text = f"of sun, and {_pct(t.covered)} of what the house used was your own."
        if value is not None:
            text += f" Worth {money(sum(value), x.currency)}."
        eyebrow = name
    known = [v if v is not None else 0.0 for v in values]
    return Slide(
        "sun",
        Tone.SUN,
        eyebrow,
        _kwh(t.solar),
        text,
        Bars(values, labels, "kWh", known.index(max(known))),
        about="history",
    )


def _week_surprise(
    week: list[DayFacts], earlier: Sequence[DayFacts], x: Extras, span: Span
) -> str:
    """The one thing about the week worth a sentence."""
    best = max(week, key=lambda f: f.solar_kwh or 0.0)
    since = [
        f
        for f in earlier
        if f.solar_kwh is not None and f.solar_kwh >= (best.solar_kwh or 0.0)
    ]
    if since and (gap := (best.day - since[-1].day).days) >= 21:
        return f"{best.day:%A} was your sunniest day in {gap // 7} weeks."
    earned = list(dict.fromkeys(n for n, on in x.badges if span.holds(on)))
    if earned:
        return f"You earned {earned[0]}."
    before = [
        f
        for f in earlier
        if f.solar_kwh is not None and 1 <= (span.first - f.day).days <= 7
    ]
    a = _sum(f.solar_kwh for f in week)
    b = _sum(f.solar_kwh for f in before)
    if len(before) >= 5 and b > 1 and not 0.8 < a / b < 1.25:
        ratio = a / b
        size = (
            f"{_times(ratio)} the sun"
            if ratio >= 1.9
            else f"{abs(ratio - 1) * 100:.0f} % {'more' if ratio > 1 else 'less'} sun"
        )
        return f"It had {size} {'of' if ratio >= 1.9 else 'than'} the week before."
    known = [f.night_lasted for f in week if f.night_lasted is not None]
    if known and all(known):
        return "Every night ran on the battery until sunrise."
    ran = [f for f in week if _on_its_own(f)]
    if ran:
        days = "One day" if len(ran) == 1 else f"{len(ran)} days"
        return f"{days} ran on your own power."
    return f"{best.day:%A} brought the most sun, {_kwh(best.solar_kwh or 0.0)}."


def _week(
    span: Span,
    week: list[DayFacts],
    t: Totals,
    earlier: Sequence[DayFacts],
    x: Extras,
) -> list[Slide]:
    best = max(week, key=lambda f: f.solar_kwh or 0.0)
    by_day = {f.day: f.solar_kwh for f in week}
    span_days = [span.first + timedelta(days=k) for k in range(7)]
    until = f"{span.last.day} {span.last:%b}"
    start = (
        f"{span.first.day}"
        if span.first.month == span.last.month
        else f"{span.first.day} {span.first:%b}"
    )
    return [
        Slide(
            "week",
            Tone.SUN if t.covered >= 0.8 else Tone.SKY,
            f"{span.name}, {start} to {until}",
            _kwh(t.solar),
            f"of sun. {_kwh(t.bought)} came from the grid, so {_pct(t.covered)} of "
            f"your power was your own. {_week_surprise(week, earlier, x, span)}",
            Bars(
                tuple(
                    None if (v := by_day.get(d)) is None else round(v, 1)
                    for d in span_days
                ),
                tuple(f"{d:%a}" for d in span_days),
                "kWh",
                (best.day - span.first).days,
            ),
            about="history",
        )
    ]


def tell(
    span: Span, history: Sequence[DayFacts], today: date, x: Extras
) -> list[Slide]:
    """The slides of one period, in the order they are told; empty with too
    little to tell. *history* is every day known, oldest first."""
    days = [f for f in history if span.holds(f.day)]
    sunny = [f for f in days if f.solar_kwh is not None]
    t = totals(days)
    if t is None or not sunny or t.solar <= 0:
        return []
    closed = span.last < today
    earlier = [f for f in history if f.day < span.first]
    if span.period is Period.WEEK:
        return _week(span, sunny, t, earlier, x)
    hero = _hero(span, t, sunny, x, closed)
    versus = _against_last_year(
        days, [f for f in earlier if f.day.year == span.first.year - 1], span
    )
    if span.period is Period.MONTH:
        told = [
            hero,
            _best_and_worst(sunny),
            versus,
            _plan(days),
            _battery(days),
            *x.slides,
            _tip(days, t, x, "One thing for next time"),
        ]
    else:
        told = [
            hero,
            _best_and_worst(sunny),
            _persona(t, days),
            _worth(days, t, x),
            _streak(days),
            _covered_by_month(days),
            _bursts(sunny),
            versus,
            _plan(days),
            *x.slides,
            _trophies(span, x),
            _tip(days, t, x, f"One thing for {span.first.year + 1}"),
        ]
    return [s for s in told if s is not None]


def headline(slides: Sequence[Slide]) -> str:
    """The recap in a sentence, for a notification."""
    if not slides:
        return ""
    first = slides[0]
    return f"{first.big} {first.text}"


def slide_dict(slide: Slide) -> dict[str, Any]:
    out = asdict(slide)
    out["tone"] = str(slide.tone)
    return {k: v for k, v in out.items() if v is not None}


def span_dict(span: Span) -> dict[str, Any]:
    return {
        "key": span.key,
        "period": str(span.period),
        "name": span.name,
        "from": span.first.isoformat(),
        "until": span.last.isoformat(),
    }
