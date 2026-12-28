"""What the dashboard says: real moments word for word, and every moment
within its limits and without contradicting itself."""

from __future__ import annotations

import itertools
from dataclasses import replace
from datetime import date, datetime, timedelta
from typing import Any

import pytest

from custom_components.solar_energy_insights.core.faults import (
    FAULTS,
    NEWS,
    codes_in,
    faults_of,
)
from custom_components.solar_energy_insights.core.summary import (
    CLAUSE_MAX,
    HEADLINE_MAX,
    Call,
    Facts,
    Row,
    call,
    summarize,
)
from tests.core.helpers import TZ

DAY = date(2026, 11, 2)


def at(hour: int, minute: int = 0, day: date = DAY) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=TZ)


def facts(hour: int, minute: int = 0, **kw: Any) -> Facts:
    now = at(hour, minute) if hour >= 3 else at(hour, minute, DAY + timedelta(days=1))
    base = Facts(
        now=now,
        tz=TZ,
        sun_up=8 <= hour < 17,
        soc=60.0,
        outlook="lasts",
        replayed=14,
        recent_nights=14,
        recent_lasted=10,
        evening_budget=6.1,
        usual_evening=4.2,
        peak=100,
        peak_cloudy=88,
        full_at=None,
        sunset_pct=90,
        spare=1.4,
        grid_kwh=0.0,
    )
    return replace(base, **kw)


def row(s: Any, label: str) -> Row:
    return next(r for r in s.rows if r.label == label)


def test_monday_morning_after_the_guests() -> None:
    # 2 Nov, 09:16: 7 of 14 nights short from 92 % at sunset.
    s = summarize(
        facts(
            9,
            16,
            outlook="borderline",
            evening_budget=5.68,
            usual_evening=4.3,
            short_evenings=(3.8, 7.8, 6.0, 3.8, 6.4, 7.9, 6.4),
            full_at=at(13, 26),
        )
    )

    tonight = row(s, "Tonight")
    assert tonight.main == "Borderline tonight"
    assert tonight.detail == (
        "7 of 14 short, 2 after ordinary evenings",
        "keep the evening under ~5.7 kWh",
    )


def test_november_afternoon_with_charging_over() -> None:
    s = summarize(
        facts(
            16,
            42,
            soc=66.0,
            peak=66,
            peak_cloudy=66,
            sunset_pct=66,
            this_morning={
                "said_full_at": at(12, 59).isoformat(),
                "solar_kwh": None,
                "forecast_kwh": 9.1,
            },
        )
    )

    assert row(s, "Battery").main == "No more charging today"
    assert row(s, "Battery").detail == ("this morning expected full ~12:59",)
    assert row(s, "Heavy loads").main == "No spare sun left today"
    assert row(s, "Surplus").main == "No surplus left today"


def test_a_charging_battery_is_never_said_to_be_done() -> None:
    """28 Dec, 13:13: more sun and less use than expected, so the plan's peak was
    where the battery already was while it charged at 0.6 kW."""
    now = facts(13, 13, soc=28.0, peak=28, peak_cloudy=28, sunset_pct=16)

    charging = summarize(replace(now, charging_kw=0.6))

    assert row(charging, "Battery").main == "Charging now"
    assert row(charging, "Battery").detail == (
        "28% now",
        "little more expected today",
    )
    assert row(charging, "Heavy loads").main == "No spare sun today"
    for idle in (0.0, None):
        s = summarize(replace(now, charging_kw=idle))
        assert row(s, "Battery").main == "No more charging today"


def test_what_the_battery_does_is_said_as_surely_as_it_is_known() -> None:
    now = facts(13, 13, soc=28.0, peak=28, peak_cloudy=28, sunset_pct=16, fills=Call.NO)

    no = summarize(replace(now, charges=Call.NO, peak_high=29))
    maybe = summarize(replace(now, charges=Call.MAYBE, peak_high=36))
    yes = summarize(replace(now, charges=Call.YES, peak=34, peak_high=39))

    assert row(no, "Battery").main == "No more charging today"
    assert row(maybe, "Battery").main == "May reach 36% today"
    assert row(maybe, "Battery").detail == ("28% now", "likely 28–36%")
    assert row(maybe, "Heavy loads").main == "No spare sun today"
    assert row(yes, "Battery").main == "Peaks at 34%"
    assert row(yes, "Battery").detail == ("likely 28–39%",)


def test_a_battery_that_fills_on_some_days_only_may_fill() -> None:
    now = facts(10, full_at=at(13, 40), peak=100, peak_cloudy=74, peak_high=100)

    maybe = summarize(replace(now, charges=Call.YES, fills=Call.MAYBE))
    yes = summarize(
        replace(now, charges=Call.YES, fills=Call.YES, full_cloudy=at(14, 30))
    )
    # The expected day doesn't fill it, most past days did: neither is certain.
    split = summarize(replace(now, charges=Call.YES, fills=Call.YES, full_at=None))

    assert row(maybe, "Battery").main == "May fill ~13:40"
    assert row(maybe, "Battery").detail[0] == "likely 74–100%"
    assert row(yes, "Battery").main == "Full ~13:40"
    assert row(yes, "Battery").detail[0] == "likely by ~14:30"
    assert row(split, "Battery").main == "May fill today"


def note(s: Any, label: str) -> str:
    """What the small tile says."""
    return row(s, label).as_dict()["note"]


def test_the_battery_tile_by_day() -> None:
    noon = facts(12, 50, soc=62.0, reserve=10.0, peak=100, peak_high=100)
    sure = replace(noon, charges=Call.YES, fills=Call.YES, full_at=at(13, 40))
    full = replace(noon, soc=100.0, full_at=at(12, 50))
    free: dict[str, Any] = {"free": True, "free_until": at(14, 50)}
    over = replace(
        noon, charges=Call.NO, fills=Call.NO, soc=26.0, peak=26, sunset_pct=17
    )

    for situation, said in (
        (sure, "Full ~13:40"),
        (replace(sure, fills=Call.MAYBE), "May fill ~13:40"),
        (replace(over, charges=Call.YES, peak=34), "Peaks at 34% today"),
        (replace(over, charges=Call.MAYBE, peak_high=36), "May reach 36% today"),
        (replace(over, charging_kw=0.4), "Charging now"),
        (over, "Done charging, 17% by sunset"),
        (replace(over, soc=10.0, peak=10, sunset_pct=10), "Reserve reached"),
        (full, "Full now"),
        (replace(full, **free), "Full, free power until 14:50"),
        (replace(full, soc=80.0, limit=80.0), "At the 80% limit"),
        (
            replace(full, soc=80.0, limit=80.0, **free),
            "At the 80% limit, free power until 14:50",
        ),
    ):
        assert note(summarize(situation), "Battery") == said


def test_the_battery_tile_after_sunset_never_repeats_its_number() -> None:
    evening = facts(20, soc=72.0, reserve=10.0, usable=6.35)
    empty = replace(evening, soc=10.0, usable=0.0)

    for situation, said in (
        (evening, "6.3 kWh left to use"),
        (empty, "Reserve reached"),
        # A little under it is no other story.
        (replace(empty, soc=8.0), "Reserve reached"),
        (replace(empty, asleep=True), "Reserve reached, asleep"),
        (replace(empty, soc=0.0, reserve=0.0), "Empty"),
        (replace(empty, charging_kw=1.2), "Charging now"),
    ):
        assert note(summarize(situation), "Battery") == said
    assert row(summarize(empty), "Battery").main == "Reserve reached"
    assert row(summarize(empty), "Battery").detail[0] == "10% now"


def test_a_battery_out_of_reach_says_so_day_and_night() -> None:
    for hour in (12, 20):
        now = facts(hour, soc=72.0, reserve=10.0, usable=6.35, full_at=at(14))
        lost = summarize(replace(now, lost=True, reserve=72.0, usable=0.0))
        silent = summarize(replace(now, silent=True))

        assert row(lost, "Battery").main == "Battery disconnected"
        assert row(lost, "Battery").tone == "bad"
        assert row(lost, "Battery").detail[0] == "last seen at 72%"
        assert note(lost, "Battery") == "Disconnected"
        assert note(silent, "Battery") == "No live reading"


def test_a_battery_asleep_in_the_morning_still_says_what_is_coming() -> None:
    morning = facts(8, 30, soc=10.0, reserve=10.0, usable=0.0, peak=14, peak_high=36)
    asleep = replace(morning, asleep=True, charges=Call.MAYBE, fills=Call.NO)

    assert note(summarize(asleep), "Battery") == "Asleep, may reach 36% today"
    awake = summarize(replace(asleep, charging_kw=0.3))
    assert note(awake, "Battery") == "May reach 36% today"
    just_above = facts(22, soc=11.0, reserve=10.0, usable=0.1, asleep=True)
    assert note(summarize(just_above), "Battery") == "Reserve reached, asleep"
    # No reading at the reserve is the same sleep, as other inverters show it.
    night = facts(22, soc=10.0, reserve=10.0, usable=0.0, silent=True)
    assert note(summarize(night), "Battery") == "Reserve reached, asleep"


# Every code EF-PowerOcean-TcpModbus 2.14.4 has a name for.
NAMED = """75 80 100 101 102 105 128 139 140 145 149 156 163 179 203 256 521 532
583 700 702 703"""


def test_every_named_fault_code_has_its_place() -> None:
    assert codes_in(NAMED) == set(FAULTS) | NEWS
    assert codes_in("none") == codes_in("unavailable") == codes_in(None) == set()
    # A module coming on, or the low power mode of an empty night, is no fault.
    assert faults_of(NEWS) == ()
    # The most serious first, and two codes with the same words once.
    assert [f.text for f in faults_of(codes_in("163, 532, 156, 100"))] == [
        "Power outage",
        "Reconnecting to the grid",
        "12 V supply fault",
    ]
    for code, fault in FAULTS.items():
        for hour in (12, 20):
            s = summarize(facts(hour, faults=(fault,), reserve=10.0, usable=5.0))
            told = [r for r in s.rows if r.main == fault.text]
            assert told, code
            assert told[0].tone == fault.tone
            assert len(fault.text) <= HEADLINE_MAX
            assert (str(fault.where) in s.faults) == (fault.where != "battery")


def test_in_an_outage_the_night_is_not_about_the_grid() -> None:
    out = facts(20, faults=faults_of(codes_in("100, 80")), off_grid=True, usable=5.0)

    s = summarize(out)

    assert row(s, "Tonight").main == "Power outage"
    assert row(s, "Tonight").detail == ("5.0 kWh in the battery",)
    assert s.home_main == "Power outage"
    assert row(s, "Fault").detail == ("String 3 overcurrent",)


def test_a_battery_switched_off_by_hand_says_so() -> None:
    s = summarize(facts(20, soc=72.0, lost=True, switched_off=True))

    assert row(s, "Battery").main == "Battery switched off"
    assert note(s, "Battery") == "Switched off"


def test_the_tomorrow_tile_is_as_sure_as_the_plan() -> None:
    full_at = at(13, 40, DAY + timedelta(days=1))
    dull = facts(
        20, peak=14, peak_cloudy=10, peak_high=45, charges=Call.YES, fills=Call.NO
    )
    bright = replace(dull, peak=100, peak_high=100, full_at=full_at)

    for situation, said in (
        (dull, "battery likely 10–45%"),
        (replace(dull, peak_high=18), "battery peaks at 14%"),
        (replace(bright, fills=Call.YES), "battery full ~13:40"),
        (replace(bright, fills=Call.MAYBE), "battery may fill ~13:40"),
    ):
        assert note(summarize(situation), "Tomorrow") == said


def test_in_the_evening_tomorrow_may_fill() -> None:
    s = summarize(
        facts(
            20,
            full_at=at(13, 40, DAY + timedelta(days=1)),
            peak_cloudy=55,
            peak_high=100,
            charges=Call.YES,
            fills=Call.MAYBE,
        )
    )

    assert row(s, "Tomorrow").main == "May fill ~13:40 tomorrow"
    assert len(row(s, "Tomorrow").main) <= HEADLINE_MAX


def test_a_chance_around_a_bound_keeps_its_words() -> None:
    bounds = (0.2, 0.7)

    assert call(0.18, bounds) is Call.NO
    assert call(0.18, bounds, Call.MAYBE) is Call.MAYBE
    assert call(0.22, bounds, Call.NO) is Call.NO
    assert call(0.30, bounds, Call.NO) is Call.MAYBE
    assert call(0.72, bounds, Call.MAYBE) is Call.MAYBE
    assert call(0.90, bounds, Call.MAYBE) is Call.YES


def test_the_heavy_loads_spare_sun_is_counted_like_the_surplus() -> None:
    """The window's spare sun is what's left once the battery is full, the same
    as the surplus, so the two rows add up."""

    def spare(**kw: Any) -> tuple[str, ...]:
        s = summarize(
            facts(
                9,
                11,
                window_start=at(9),
                window_end=at(16),
                window_kwh=30.0,
                **kw,
            )
        )
        return row(s, "Heavy loads").detail

    assert spare(window_free=21.4, surplus=23.0) == ("~21 of the 23 kWh to spare",)
    assert spare(window_free=22.8, surplus=23.0) == ("~23 kWh to spare in it",)
    assert spare(window_free=0.1, surplus=23.0) == ("the battery takes this sun first",)
    assert spare(window_free=None, surplus=None) == (
        "~30 kWh more sun than the house uses",
    )


def test_on_the_grid_after_midnight() -> None:
    s = summarize(
        facts(
            0,
            48,
            soc=0.0,
            outlook="grid",
            reserve_at=at(0, 47, DAY + timedelta(days=1)),
            grid_kwh=2.6,
            full_at=at(13, 19, DAY + timedelta(days=1)),
        )
    )

    tonight = row(s, "Tonight")
    assert tonight.main == "On the grid now"
    assert tonight.detail == (
        "~2.6 kWh until the sun",
        "10 of the last 14 nights lasted",
    )
    assert s.label == "Night"


def test_an_evening_spending_its_budget() -> None:
    s = summarize(
        facts(20, 30, soc=80.0, evening_used=2.1, evening_budget=4.7, spare=3.2)
    )

    assert row(s, "Tonight").detail == (
        "~4.7 kWh left until midnight",
        "~3.2 kWh spare at sunrise",
    )
    assert s.label == "Evening"


def test_a_turned_night_says_what_it_was_and_why() -> None:
    s = summarize(
        facts(
            20,
            10,
            outlook="grid",
            reserve_at=at(23, 10) + timedelta(hours=4),
            grid_kwh=0.6,
            evening_used=3.9,
            evening_budget=0.0,
            changed_tonight={
                "was": {"outlook": "lasts", "grid_from": None, "spare_kwh": 0.8},
                "since": at(19, 52).isoformat(),
                "cause": "house used 1.1 kWh more than usual",
            },
        )
    )

    tonight = row(s, "Tonight")
    assert tonight.was == "Lasts the night"
    assert tonight.change == "since 19:52 · house used 1.1 kWh more than usual"


def test_last_nights_call_each_morning() -> None:
    call = {
        "said_spare_kwh": 0.0,
        "said_lasts": False,
        "spare_kwh": 0.0,
        "lasted": False,
        "right_calls": 2,
        "calls": 2,
    }

    morning = summarize(facts(8, 50, last_night=call))
    afternoon = summarize(facts(13, 0, last_night=call))

    last = row(morning, "Last night")
    assert last.main == "Needed the grid"
    assert last.detail == (
        "21:00 said it would need the grid",
        "2 of the last 2 calls right",
    )
    assert all(r.label != "Last night" for r in afternoon.rows)


MOMENTS = [(9, 0), (12, 30), (15, 30), (16, 45), (19, 30), (23, 0), (2, 0)]
MIX = {
    "none": (),
    "heavy": (7.5, 6.8, 7.9),
    "mixed": (7.5, 6.8, 4.1, 3.9),
    "most": (7.5, 6.8, 6.1, 4.1, 3.9, 4.4, 4.0, 3.8, 5.0),
}
MARGIN = {"comfortable": 6.5, "tight": 4.8, "over": 3.6}
# What the plan can produce together.
OUTLOOKS = {
    "lasts": (("none", "heavy"), ("comfortable",)),
    "borderline": (("heavy", "mixed", "most"), ("comfortable", "tight")),
    "grid": (("most",), ("tight", "over")),
}


def moments() -> list[tuple[str, Facts]]:
    out = []
    for (h, m), (
        outlook,
        (mixes, margins),
    ), left, battery, drift, window, money in itertools.product(
        MOMENTS,
        OUTLOOKS.items(),
        (None, 3.0, 0.6, 0.0),
        ("fills", "full", "peaks", "done"),
        ("none", "later", "earlier"),
        ("none", "started", "later"),
        (True, False),
    ):
        day = 8 <= h < 17
        if (
            (left is None) != (day or h < 12)
            or (outlook == "grid" and left == 3.0)
            or (outlook == "lasts" and left == 0.0)
        ):
            continue
        if battery == "done" and (not day or h < 15 or window != "none"):
            continue
        if battery == "full" and not day:
            continue
        if not day and (drift != "none" or window == "started"):
            continue
        for mix, margin in itertools.product(mixes, margins):
            f = facts(h, m)
            now = f.now
            soc = {"fills": 55.0, "full": 100.0, "peaks": 55.0, "done": 66.0}[battery]
            full_at = now + timedelta(hours=2) if battery == "fills" else None
            said = (
                (
                    now + timedelta(hours=1)
                    if drift == "later"
                    else now + timedelta(hours=3)
                )
                if full_at
                else now
            )
            f = replace(
                f,
                soc=soc,
                outlook=outlook,
                short_evenings=MIX[mix],
                evening_budget=MARGIN[margin] if left is None else left,
                evening_used=None if left is None else 3.5,
                full_at=full_at,
                peak={"peaks": 78, "done": 66}.get(battery, 100),
                peak_cloudy={"peaks": 61, "done": 66}.get(battery, 88),
                sunset_pct=64 if battery == "done" else 92,
                reserve_at=now + timedelta(hours=5) if outlook == "grid" else None,
                heavy_at=now + timedelta(hours=6),
                grid_kwh=1.6 if outlook == "grid" else 0.0,
                grid_cost=0.49 if outlook == "grid" else 0.0,
                spare=1.4 if outlook == "lasts" else 0.2,
                window_start=None
                if window == "none"
                else now - timedelta(minutes=30)
                if window == "started"
                else now + timedelta(hours=1),
                window_end=None if window == "none" else now + timedelta(hours=3),
                window_kwh=6.3,
                free=battery == "full" and window != "none",
                free_until=now + timedelta(hours=2),
                surplus=4.2 if battery == "full" or window != "none" else 0.1,
                saving=0.97 if money else None,
                exported=0.32 if money else None,
                this_morning=None
                if drift == "none"
                else {
                    "said_full_at": said.isoformat(),
                    "solar_kwh": 6.4,
                    "forecast_kwh": 8.5,
                },
            )
            out.append(
                (
                    f"{h:02d}:{m:02d} {outlook} {mix} {margin} left={left} "
                    f"{battery} drift={drift} win={window}",
                    f,
                )
            )
    return out


CASES = moments()


def test_the_grid_of_moments_is_broad() -> None:
    assert len(CASES) > 1000


@pytest.mark.parametrize(("name", "f"), CASES[::7], ids=[n for n, _ in CASES[::7]])
def test_every_row_is_a_headline_and_two_short_clauses(name: str, f: Facts) -> None:
    for r in summarize(f).rows:
        assert len(r.main) <= HEADLINE_MAX, (name, r.main)
        assert len(r.detail) <= 2, (name, r.detail)
        for clause in r.detail:
            assert clause, name
            assert len(clause) <= CLAUSE_MAX, (name, clause)


def test_no_row_contradicts_itself_or_the_others() -> None:
    for name, f in CASES:
        s = summarize(f)
        tonight = row(s, "Tonight")
        text = " · ".join(tonight.detail)
        if tonight.main == "Lasts the night":
            assert "won't fit" not in text, name
        if tonight.main.startswith("Grid from") and s.phase != "day":
            assert "left until midnight" not in text, name
        battery = s.rows[0]
        if battery.main.startswith("Full ~") and "this morning expected" in " ".join(
            battery.detail
        ):
            said, fills = f.this_morning["said_full_at"], f.full_at  # type: ignore[index]
            reason = " ".join(battery.detail)
            if fills is not None and fills < datetime.fromisoformat(said):
                assert "less sun" not in reason, name
            if fills is not None and fills > datetime.fromisoformat(said):
                assert "more sun" not in reason, name
        if s.phase == "day" and battery.main == "No more charging today":
            assert row(s, "Heavy loads").main != "No spare sun today", name
        assert len(s.home_main) <= HEADLINE_MAX, name


def test_in_the_evening_tomorrows_row_says_when_the_sun_gets_going() -> None:
    sun = at(9, 37, DAY + timedelta(days=1))

    evening = summarize(
        facts(
            20,
            full_at=at(11, 30, DAY + timedelta(days=1)),
            solar_from=sun,
            solar_from_kw=1.0,
        )
    )
    night = summarize(facts(2, solar_from=sun, solar_from_kw=1.0))
    before_six = summarize(facts(17, 30, solar_from=sun, solar_from_kw=1.0))

    assert row(evening, "Tomorrow").detail[0] == "1 kW of sun from ~09:35"
    assert row(night, "Today").detail[0] == "1 kW of sun from ~09:35"
    assert not any("kW of sun" in d for r in before_six.rows for d in r.detail)


def test_the_sun_level_is_the_one_configured() -> None:
    s = summarize(
        facts(21, solar_from=at(10, 12, DAY + timedelta(days=1)), solar_from_kw=2.5)
    )

    assert row(s, "Tomorrow").detail[0] == "2.5 kW of sun from ~10:10"


def test_the_house_line_says_the_battery_sleeps_and_how_sure_tomorrow_is() -> None:
    night = facts(
        20,
        soc=10.0,
        reserve=10.0,
        usable=0.0,
        asleep=True,
        peak=14,
        peak_cloudy=10,
        peak_high=45,
        charges=Call.YES,
        fills=Call.NO,
        outlook="grid",
        reserve_at=at(20),
    )
    s = summarize(night)

    assert s.battery_state == "asleep"
    assert s.home_main == "On the grid, battery asleep"
    assert s.home_sub == "Battery likely 10–45% tomorrow · no spare sun"
    assert row(s, "Tomorrow").main == "Likely 10–45% tomorrow"
    assert not any("likely" in x for x in row(s, "Tomorrow").detail)


@pytest.mark.parametrize("hour", (12, 20))
def test_the_house_line_starts_with_what_is_wrong(hour: int) -> None:
    lost = summarize(facts(hour, soc=72.0, lost=True))
    fault = FAULTS[163]
    broken = summarize(facts(hour, faults=(fault,), reserve=10.0, usable=5.0))

    assert (lost.battery_state, lost.home_main) == (
        "disconnected",
        "Battery disconnected",
    )
    assert broken.home_main == fault.text
    assert summarize(facts(hour)).battery_state is None
