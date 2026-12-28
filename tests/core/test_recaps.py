"""Weeks, months and years told in slides."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta

import pytest

from custom_components.solar_energy_insights.core.achievements.facts import DayFacts
from custom_components.solar_energy_insights.core.recaps import (
    Extras,
    Period,
    Slide,
    headline,
    longest,
    money,
    slide_dict,
    span_from,
    spans,
    tell,
)
from tests.core.achievements.homes import home

TODAY = date(2027, 1, 1)
X = Extras(price=0.3, feed_in=0.08, currency="EUR")


def year(days: int = 238, **kwargs: float) -> list[DayFacts]:
    return home(days, TODAY - timedelta(days=1), **kwargs)  # type: ignore[arg-type]


def told(key: str, days: list[DayFacts], x: Extras = X) -> dict[str, Slide]:
    span = span_from(key)
    assert span is not None
    return {s.key: s for s in tell(span, days, TODAY, x)}


def day(d: date, solar: float, sold: float, bought: float, use: float) -> DayFacts:
    return DayFacts(
        day=d, house_kwh=use, solar_kwh=solar, export_kwh=sold, import_kwh=bought
    )


@pytest.mark.parametrize(
    ("key", "period", "first", "last"),
    (
        ("2026", Period.YEAR, date(2026, 1, 1), date(2026, 12, 31)),
        ("2026-02", Period.MONTH, date(2026, 2, 1), date(2026, 2, 28)),
        ("2026-12", Period.MONTH, date(2026, 12, 1), date(2026, 12, 31)),
        # The year a week belongs to is not always the year of its days.
        ("2026-W53", Period.WEEK, date(2026, 12, 28), date(2027, 1, 3)),
    ),
)
def test_a_key_names_a_period(
    key: str, period: Period, first: date, last: date
) -> None:
    span = span_from(key)
    assert span is not None
    assert (span.key, span.period, span.first, span.last) == (key, period, first, last)


@pytest.mark.parametrize("key", ("", "x", "2026-13", "2026-W99", "2026-W", "0"))
def test_a_made_up_key_names_nothing(key: str) -> None:
    assert span_from(key) is None


def test_only_closed_periods_are_listed_the_newest_and_longest_first() -> None:
    found = [s.key for s in spans(year(), TODAY)]

    assert found[:3] == ["2026", "2026-12", "2026-W52"]
    assert "2027" not in found
    assert "2026-W53" not in found
    assert found[-1] == "2026-05"
    assert sum("-W" in k for k in found) == 12


def test_too_few_days_are_not_told() -> None:
    assert [s.key for s in spans(year(9), TODAY)] == ["2026-W52"]


def test_a_year_that_started_late_says_since_when() -> None:
    slides = told("2026", year())

    assert slides["sun"].eyebrow == "Your roof in 2026"
    assert "since 8 May" in slides["sun"].text
    assert slides["sun"].chart is not None
    assert slides["sun"].chart.labels[0] == "May"
    assert len(slides["sun"].chart.values) == 8
    assert {"best_day", "persona", "worth", "bursts", "tip"} <= set(slides)
    # No year before it.
    assert "last_year" not in slides


def test_a_running_year_says_so_far() -> None:
    span = span_from("2026")
    assert span is not None
    first = tell(span, year(), date(2026, 12, 31), X)[0]
    assert first.eyebrow == "Your roof in 2026 so far"


def test_last_year_is_compared_on_the_days_known_in_both() -> None:
    days = year(365 + 200)
    better = [
        replace(f, solar_kwh=(f.solar_kwh or 0) * (1.1 if f.day.year == 2026 else 1))
        for f in days
    ]

    slide = told("2026", better)["last_year"]

    assert slide.note is not None
    assert "days known in both years" in slide.note
    assert slide.big.endswith("more")


def test_a_month_in_the_dark_has_nothing_to_move() -> None:
    december = [
        day(date(2026, 12, 1) + timedelta(days=k), 3.0, 0.0, 8.0, 11.0)
        for k in range(31)
    ]
    assert told("2026-12", december)["tip"].big == "Change nothing"


def test_power_sold_and_bought_on_the_same_day_could_have_met() -> None:
    october = [
        day(date(2026, 10, 1) + timedelta(days=k), 20.0, 6.0, 4.0, 14.0)
        for k in range(31)
    ]
    tip = told("2026-10", october)["tip"]

    assert tip.big == "Follow the sun"
    # 31 days of 4 kWh, at 22 cents apart.
    assert "124 kWh" in tip.text
    assert "€27" in tip.text


def test_a_day_the_recorder_missed_is_not_the_darkest() -> None:
    days = [
        day(date(2026, 8, 1) + timedelta(days=k), 40.0 + k, 9, 1, 9) for k in range(31)
    ]
    days[27] = replace(days[27], solar_kwh=0.0, house_complete=False)

    assert "Saturday 1 Aug" in told("2026-08", days)["best_day"].text


def test_a_week_is_one_slide_with_one_surprise() -> None:
    days = year()
    span = span_from("2026-W52")
    assert span is not None
    slides = tell(span, days, TODAY, X)

    assert [s.key for s in slides] == ["week"]
    assert slides[0].eyebrow == "Week 52, 21 to 27 Dec"
    assert slides[0].chart is not None
    assert len(slides[0].chart.values) == 7


def test_a_sunny_week_after_a_long_gloom_says_so() -> None:
    first = date(2026, 11, 2)
    days = [day(first + timedelta(days=k), 5.0, 0.0, 6.0, 11.0) for k in range(56)]
    days[2] = replace(days[2], solar_kwh=30.0)
    days[-3] = replace(days[-3], solar_kwh=25.0)

    assert "sunniest day in 7 weeks" in told("2026-W52", days)["week"].text


def test_badges_only_count_in_their_own_time() -> None:
    x = replace(
        X, badges=(("Old", date(2025, 6, 1)), ("Night owl (gold)", date(2026, 6, 1)))
    )
    slide = told("2026", year(), x)["badges"]
    assert slide.big == "1"
    assert "Night owl" in slide.text


def test_without_prices_nothing_is_said_of_money() -> None:
    slides = told("2026", year(), Extras())
    assert "worth" not in slides
    assert "€" not in "".join(s.text for s in slides.values())


def test_a_run_is_broken_by_a_missing_day() -> None:
    d = date(2026, 6, 1)
    days = [day(d + timedelta(days=k), 9, 0, 0, 9) for k in (0, 1, 2, 4, 5)]
    assert longest(days, lambda _f: True) == (d, d + timedelta(days=2))


@pytest.mark.parametrize(
    ("value", "currency", "said"),
    ((1707.4, "EUR", "€1,707"), (4.6, "EUR", "€4.60"), (92.0, "SEK", "92 SEK")),
)
def test_money(value: float, currency: str, said: str) -> None:
    assert money(value, currency) == said


@pytest.mark.parametrize("kwp", (2.0, 10.0, 25.0))
@pytest.mark.parametrize("battery", (5.0, 15.0))
def test_every_slide_of_any_home_reads_as_a_sentence(
    kwp: float, battery: float
) -> None:
    days = year(kwp=kwp, battery_kwh=battery)
    for span in spans(days, TODAY):
        slides = tell(span, days, TODAY, X)
        assert slides
        assert headline(slides)
        for s in slides:
            assert s.text.endswith(".")
            assert "nan" not in s.text
            assert len(s.big) <= 30
            as_sent = slide_dict(s)
            assert as_sent["tone"] == str(s.tone)
            if s.chart:
                assert len(s.chart.values) == len(s.chart.labels)
