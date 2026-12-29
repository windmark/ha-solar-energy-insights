"""Weeks, months and years told in slides."""

from __future__ import annotations

import math
from dataclasses import replace
from datetime import date, datetime, time, timedelta
from typing import Any

import pytest

from custom_components.solar_energy_insights.core.achievements.facts import DayFacts
from custom_components.solar_energy_insights.core.recaps import (
    MONTH,
    YEAR,
    Earned,
    Extras,
    Period,
    Readings,
    Slide,
    headline,
    slide_dict,
    span_from,
    spans,
    tell,
)
from custom_components.solar_energy_insights.core.recaps.checks import CHECKS
from custom_components.solar_energy_insights.core.recaps.slides import money
from custom_components.solar_energy_insights.core.recaps.story import longest
from custom_components.solar_energy_insights.core.roof import Reading, StringInfo
from tests.core.achievements.homes import home
from tests.core.helpers import TZ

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
    assert slides[0].eyebrow == "Your week, 21–27 Dec"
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
        X,
        earned=(
            Earned("Old", 2, date(2025, 6, 1)),
            Earned("Early bird", 0, date(2026, 5, 20)),
            Earned("Night owl", 0, date(2026, 6, 1)),
            Earned("Night owl", 1, date(2026, 6, 9)),
        ),
    )
    slide = told("2026", year(), x)["badges"]
    # Each badge once, at its best, the best first.
    assert slide.big == "2"
    assert slide.text == "Night owl (silver) and Early bird (bronze)."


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


def test_a_stray_day_is_not_where_the_year_begins() -> None:
    days = year()
    stray = replace(days[0], day=date(2026, 4, 26))
    assert "since 8 May" in told("2026", [stray, *days])["sun"].text


def test_a_day_without_its_solar_still_counts_for_the_house() -> None:
    days = year()
    known = told("2026", days)
    k = next(n for n, f in enumerate(days) if f.day == date(2026, 8, 31))
    days[k] = replace(days[k], solar_kwh=None, export_kwh=None)
    without = told("2026", days)
    assert without["streak"].text == known["streak"].text
    assert without["sun"].note is None


def test_missing_days_are_admitted() -> None:
    days = [f for f in year() if f.day not in (date(2026, 8, 3), date(2026, 8, 9))]
    assert told("2026-08", days)["sun"].note == "2 days are missing from the records."


# ------------------------------------------------- slides from the readings

SOUTH = StringInfo(1, "PV1", 5.0, 11, (2,))
OTHER = StringInfo(2, "PV2", 4.0, 8, (1,))


def hourly(
    days: list[DayFacts],
    shaded: float = 1.0,
    volts: float = 1.0,
    since: date = date(2026, 12, 1),
) -> dict[datetime, dict[int, Reading]]:
    """Two strings from 7 to 18; PV2 at *shaded* of its power from 15:00, and
    at *volts* of its voltage from *since* on. Warm panels have less voltage."""
    out = {}
    for f in days:
        month = f.day.month
        warm = 1 - 0.13 * math.sin(math.pi * (month - 3) / 6) if 3 < month < 9 else 1.0
        for h in range(7, 19):
            sun = 0.8 * math.sin(math.pi * (h - 6) / 13)
            low = shaded if h >= 15 else 1.0
            weak = volts if f.day >= since else 1.0
            out[datetime.combine(f.day, time(h), TZ)] = {
                1: Reading(5.0 * sun, 5.0 * sun * 1.1, 33.0 * 11 * warm),
                2: Reading(4.0 * sun * low, 4.0 * sun * low, 33.0 * 8 * warm * weak),
            }
    return out


def with_readings(**kwargs: Any) -> Extras:
    return replace(X, readings=Readings(strings=(SOUTH, OTHER), **kwargs))


def test_shade_in_the_west_is_drawn_by_hour_and_month() -> None:
    days = year()
    slide = told("2026", days, with_readings(hours=hourly(days, shaded=0.8)))["shade"]

    assert slide.big == "Look west at 15:00"
    assert "shades PV2 between 15:00" in slide.text
    assert slide.grid is not None
    assert next(r.label for r in slide.grid.rows) == "May"
    assert all(len(r.values) == len(slide.grid.labels) for r in slide.grid.rows)


def test_without_shade_or_twins_there_is_no_such_slide() -> None:
    days = year()
    assert "shade" not in told("2026", days, with_readings(hours=hourly(days)))
    alone = Readings(
        strings=(replace(SOUTH, twins=()),), hours=hourly(days, shaded=0.5)
    )
    assert "shade" not in told("2026", days, replace(X, readings=alone))


def test_the_heat_shows_in_the_voltage() -> None:
    days = year()
    slide = told("2026", days, with_readings(hours=hourly(days)))["heat"]
    assert slide.big == "40 degrees"
    assert "13 %" in slide.text


def test_past_its_rating_at_a_cloud_edge() -> None:
    days = year()
    hours = hourly(days)
    at = datetime(2026, 7, 5, 13, tzinfo=TZ)
    hours[at] = {**hours[at], 1: Reading(4.0, 6.4, 330.0)}
    x = with_readings(hours=hours)

    slide = told("2026", days, x)["peak"]
    assert slide.big == "128 %"
    assert "On 5 July PV1 briefly gave 6.40 kW from 5.00 kW" in slide.text
    assert "peak" in told("2026-07", days, x)
    assert "peak" not in told("2026-08", days, x)
    # A glitch is no sunbeam.
    hours[at] = {**hours[at], 1: Reading(4.0, 64.0, 330.0)}
    assert "peak" not in told("2026", days, with_readings(hours=hours))


def test_the_sky_is_measured_by_the_roofs_own_clear_days() -> None:
    days = [replace(f, clear_kwh=(f.solar_kwh or 0) / 0.6) for f in year()]
    for k in range(60):
        days[k] = replace(days[k], solar_kwh=(days[k].solar_kwh or 0) * 0.2)
    slide = told("2026", days)["skies"]
    assert slide.big == f"{len(days) - 60} sunny days"
    assert "60 grey" in slide.text


def test_the_panels_against_themselves_a_year_younger() -> None:
    days = [replace(f, clear_kwh=(f.solar_kwh or 0) / 0.9) for f in year(365 + 238)]
    assert told("2026", days)["ageing"].big == "As good as new"
    older = [
        replace(f, solar_kwh=(f.solar_kwh or 0) * 0.95) if f.day.year == 2026 else f
        for f in days
    ]
    assert told("2026", older)["ageing"].big == "5 % less"
    # Not from a few months.
    assert "ageing" not in told("2026", days[300:])


# ---------------------------------------------------------- worth a look


def worth_a_look(x: Extras, days: list[DayFacts] | None = None) -> Slide | None:
    return told("2026-12", days or year(), x).get("worth_a_look")


def house(night_kw: float, since: date) -> dict[datetime, float]:
    return {
        datetime.combine(f.day, time(h), TZ): night_kw if f.day >= since else 0.15
        for f in year()
        for h in range(24)
    }


def unforecast() -> list[DayFacts]:
    return [replace(f, forecast_kwh=None) for f in year()]


def test_with_nothing_to_check_nothing_is_claimed() -> None:
    assert worth_a_look(X, unforecast()) is None


def test_it_names_only_what_it_looked_at() -> None:
    hours = hourly(year())
    slide = worth_a_look(with_readings(hours=hours), unforecast())
    assert slide is not None
    assert slide.big == "Nothing"
    assert slide.text == "Checked against your usual: the strings."


def test_a_voltage_that_slips_too_little_for_an_alert() -> None:
    slide = worth_a_look(with_readings(hours=hourly(year(), volts=0.988)))
    assert slide is not None
    assert slide.big == "PV2 is slipping"
    assert "1.2 %" in slide.text


def test_nights_that_got_busier() -> None:
    start = date(2026, 12, 1)
    slide = worth_a_look(replace(X, readings=Readings(house_kwh=house(0.25, start))))
    assert slide is not None
    assert slide.big == "Something runs at night"
    assert "250 W, up from 150 W" in slide.text
    fine = worth_a_look(replace(X, readings=Readings(house_kwh=house(0.17, start))))
    assert fine is not None
    assert fine.big == "Nothing"


def test_a_battery_against_itself_a_year_ago() -> None:
    days = year(365 + 60)
    into = {datetime.combine(f.day, time(12), TZ): 8.0 for f in days}
    out = {t: 7.0 if t.year == 2025 else 6.4 for t in into}
    x = replace(X, readings=Readings(charged_kwh=into, discharged_kwh=out))
    slide = worth_a_look(x, days)
    assert slide is not None
    assert "80 %" in slide.text
    assert "88 %" in slide.text


def test_several_findings_are_one_slide() -> None:
    days = [replace(f, forecast_kwh=(f.solar_kwh or 0) * 1.4 + 0.1) for f in year()]
    hot = {datetime(2026, 12, 5, 13, tzinfo=TZ): 74.2}
    slide = worth_a_look(replace(X, readings=Readings(inverter_c=hot)), days)
    assert slide is not None
    assert slide.big == "The inverter reached 74 °C"
    assert slide.note == "Also: the forecast promises too much."
    shy = [replace(f, forecast_kwh=(f.solar_kwh or 0) * 0.7) for f in year()]
    slide = worth_a_look(X, shy)
    assert slide is not None
    assert slide.big == "The forecast is too shy"


def test_every_slide_and_check_is_told_once() -> None:
    assert len(set(MONTH)) == len(MONTH)
    assert len(set(YEAR)) == len(YEAR)
    assert len({what for what, _ in CHECKS}) == len(CHECKS)


def test_the_longest_shift() -> None:
    days = year()
    hours = hourly(days)
    for h in (4, 5, 6, 19, 20):
        hours[datetime.combine(date(2026, 6, 6), time(h), TZ)] = {
            1: Reading(0.1, 0.1, 330.0)
        }
    slide = told("2026", days, with_readings(hours=hours))["shifts"]
    assert slide.big == "17 hours"
    assert "6 June" in slide.text
    assert "over after 12" in slide.text


def test_a_week_goes_by_its_dates() -> None:
    names = [s.name for key in ("2026-W52", "2026-W49") if (s := span_from(key))]
    assert names == ["21–27 Dec", "30 Nov – 6 Dec"]
