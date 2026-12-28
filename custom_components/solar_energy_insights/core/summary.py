"""What the dashboard says: each answer as a headline and at most two clauses.

Phases come from the plan's own sunset and sunrise, so every row agrees on
whether it is day, evening or after midnight.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, tzinfo
from enum import StrEnum
from typing import Any

from .faults import Fault, Where

HEAVY_EVENING_FACTOR = 1.3
MOVED_AT_LEAST = timedelta(minutes=15)
# Below this much spare, a budget "just fits"; at or below none, it is spent.
JUST_FITS_KWH = 1.0
SPENT_KWH = 0.05
MORNING_UNTIL_HOUR = 12
NIGHT_FROM_HOUR = 22
# From this hour (and after midnight) the next day's row says when the sun gets going.
SOLAR_FROM_HOUR = 18

# A chance below the first is said as no, above the second as yes, between them
# as maybe; what was said stays until the chance is this far past the bound.
CHARGE_BOUNDS = (0.2, 0.7)
FILL_BOUNDS = (0.3, 0.7)
CHANCE_MARGIN = 0.05
# A likely range this wide says more than its middle, in points.
WIDE_PCT = 10
# The battery is at its reserve up to this far above it, in points.
AT_RESERVE_PCT = 0.5

HEADLINE_MAX = 25
CLAUSE_MAX = 45


class Call(StrEnum):
    """What a chance is said as."""

    NO = "no"
    MAYBE = "maybe"
    YES = "yes"


def call(chance: float, bounds: tuple[float, float], was: Call | None = None) -> Call:
    """The words for a chance, steady while it hovers around a bound."""

    def said(value: float) -> Call:
        low, high = bounds
        return Call.NO if value < low else Call.YES if value > high else Call.MAYBE

    if was in (said(chance - CHANCE_MARGIN), said(chance + CHANCE_MARGIN)):
        return was
    return said(chance)


@dataclass(frozen=True, slots=True)
class Facts:
    """What the summary is made from: the plan's answers, and what the
    integration knows beside them."""

    now: datetime
    tz: tzinfo
    sun_up: bool
    soc: float | None
    # Switched off at its reserve; out of the inverter's reach above it; and
    # whether its level is the last one known, with no reading now.
    asleep: bool = False
    lost: bool = False
    switched_off: bool = False
    silent: bool = False
    # What the inverter reports as wrong, the most serious first.
    faults: tuple[Fault, ...] = ()
    off_grid: bool = False
    # What the battery charges at right now, kW, as measured; None if unknown.
    charging_kw: float | None = None
    limit: float = 100.0
    # The battery's reserve, and what it holds above it, kWh.
    reserve: float | None = None
    usable: float | None = None
    outlook: str | None = None
    replayed: int | None = None
    recent_nights: int | None = None
    recent_lasted: int | None = None
    evening_budget: float | None = None
    usual_evening: float | None = None
    evening_used: float | None = None
    short_evenings: tuple[float, ...] = ()
    full_at: datetime | None = None
    full_cloudy: datetime | None = None
    # When the expected sun next reaches solar_from_kw.
    solar_from: datetime | None = None
    solar_from_kw: float | None = None
    peak: float | None = None
    peak_cloudy: float | None = None
    # From past days' misses: whether it charges more and fills by sunset, and
    # the highest level's likely range. None without enough past days.
    charges: Call | None = None
    fills: Call | None = None
    peak_high: float | None = None
    sunset_pct: float | None = None
    spare: float | None = None
    grid_kwh: float | None = None
    reserve_at: datetime | None = None
    heavy_at: datetime | None = None
    needed: float | None = None
    needed_for: str | None = None
    window_start: datetime | None = None
    window_end: datetime | None = None
    window_kwh: float | None = None
    # The window's part of the surplus: what's left once the battery is full.
    window_free: float | None = None
    surplus: float | None = None
    saving: float | None = None
    exported: float | None = None
    grid_cost: float | None = None
    free: bool = False
    free_until: datetime | None = None
    changed_tonight: dict[str, Any] | None = None
    changed_full: dict[str, Any] | None = None
    this_morning: dict[str, Any] | None = None
    last_night: dict[str, Any] | None = None
    currency: str = "€"


@dataclass(frozen=True, slots=True)
class Row:
    label: str
    icon: str
    tone: str
    main: str
    detail: tuple[str, ...] = ()
    # Where a tap leads on the Solar page.
    target: str = ""
    # What a small tile says beside the number it shows itself; empty: main.
    note: str = ""
    # Before a recent change, and since when and why it changed.
    was: str | None = None
    change: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "icon": self.icon,
            "tone": self.tone,
            "main": self.main,
            "detail": list(self.detail),
            "target": self.target,
            "note": self.note or self.main,
            "was": self.was,
            "change": self.change,
        }


@dataclass(frozen=True, slots=True)
class Summary:
    phase: str
    label: str
    time: str
    rows: tuple[Row, ...]
    ring: str
    home_main: str
    home_sub: str
    soc: float | None = None
    asleep: bool = False
    # Why the battery can't be used or read now: "asleep", "disconnected",
    # "switched off" or "no reading"; None while it works.
    battery_state: str | None = None
    # What is wrong, by the tile it shows on: its words and its tone.
    faults: dict[str, dict[str, str]] = field(default_factory=dict)

    def as_dict(self) -> dict[str, Any]:
        return {
            "phase": self.phase,
            "label": self.label,
            "time": self.time,
            "rows": [r.as_dict() for r in self.rows],
            "ring": self.ring,
            "home": {"main": self.home_main, "sub": self.home_sub},
            "soc": self.soc,
            "asleep": self.asleep,
            "battery_state": self.battery_state,
            "faults": self.faults,
        }


def _round(x: float) -> int:
    """Half up, as people round."""
    return math.floor(x + 0.5)


def kwh(v: float) -> str:
    return f"{v:.0f}" if v >= 10 else f"{v:.1f}"


class _Words:
    """The facts, with the small judgements every row shares."""

    def __init__(self, f: Facts) -> None:
        self.f = f
        local = f.now.astimezone(f.tz)
        self.hour = local.hour
        self.after_midnight = not f.sun_up and self.hour < MORNING_UNTIL_HOUR
        self.phase = (
            "day"
            if f.sun_up
            else "evening"
            if MORNING_UNTIL_HOUR <= self.hour < NIGHT_FROM_HOUR
            else "late"
        )
        self.full = f.soc is not None and f.soc >= f.limit - 0.5
        # At or under the reserve there is nothing left to use.
        self.empty = f.asleep or (
            f.soc is not None
            and f.reserve is not None
            and f.soc <= f.reserve + AT_RESERVE_PCT
        )
        self.asleep = f.asleep or (f.silent and self.empty)
        self.charging = f.charging_kw is not None and f.charging_kw > 0
        self.fills = f.fills
        if f.fills is not None and (f.full_at is None) == (f.fills is Call.YES):
            # The expected day and the chance disagree: neither is certain.
            self.fills = Call.MAYBE
        # Charging is over: most past days say so, or without them, the expected
        # peak is where the battery is now. A battery that is charging wins over
        # what was expected.
        no_more = (
            f.sun_up
            and not self.full
            and f.peak is not None
            and f.soc is not None
            and (
                (f.full_at is None and f.peak <= f.soc + 0.5)
                if f.charges is None
                else f.charges is Call.NO and self.fills is Call.NO
            )
        )
        self.done_charging = no_more and not self.charging
        self.charging_anyway = no_more and self.charging
        self.next_day = (
            "today" if f.sun_up or self.hour < MORNING_UNTIL_HOUR else "tomorrow"
        )
        self.night_tight = f.outlook in ("borderline", "grid")
        eb = f.evening_budget
        self.live = (
            None
            if f.evening_used is None or eb is None or self.after_midnight
            else {"over": eb <= SPENT_KWH, "near": eb < JUST_FITS_KWH}
        )

    def hm(self, t: datetime | None) -> str:
        return t.astimezone(self.f.tz).strftime("%H:%M") if t else "–"

    def money(self, v: float) -> str:
        return f"{self.f.currency}{v:.2f}"

    def same_day(self, t: datetime) -> bool:
        return t.astimezone(self.f.tz).date() == self.f.now.astimezone(self.f.tz).date()

    def solar_from(self) -> str:
        """In the evening and at night: when tomorrow's sun reaches a useful level,
        to the nearest five minutes."""
        f = self.f
        if (
            f.solar_from is None
            or f.solar_from_kw is None
            or not (self.hour >= SOLAR_FROM_HOUR or self.after_midnight)
        ):
            return ""
        t = f.solar_from.astimezone(f.tz)
        t = (t + timedelta(minutes=2, seconds=30)).replace(second=0, microsecond=0)
        t -= timedelta(minutes=t.minute % 5)
        return f"{f.solar_from_kw:g} kW of sun from ~{t:%H:%M}"

    def range(self) -> str:
        """The highest level's likely range."""
        f = self.f
        if f.peak_high is None or f.peak_cloudy is None:
            return ""
        low, high = _round(f.peak_cloudy), _round(f.peak_high)
        return f"likely {low}–{high}%" if high > low else ""

    def cloudy_note(self) -> str:
        f = self.f
        if f.fills is not None:
            if self.fills is not Call.YES:
                return self.range()
            if f.full_cloudy is not None:
                return f"likely by ~{self.hm(f.full_cloudy)}"
            return (
                "" if f.peak_cloudy is None else f"may stop at {_round(f.peak_cloudy)}%"
            )
        if f.full_cloudy is not None:
            return f"cloudier: ~{self.hm(f.full_cloudy)}"
        if (
            f.peak_cloudy is not None
            and f.soc is not None
            and f.peak_cloudy > f.soc + 0.5
        ):
            return f"cloudier: only {_round(f.peak_cloudy)}%"
        return "cloudier: won’t fill"

    def tonight(self) -> Row:
        f = self.f
        n, k = f.replayed, len(f.short_evenings)
        usual, eb = f.usual_evening, f.evening_budget
        heavy_n = (
            sum(1 for e in f.short_evenings if e > HEAVY_EVENING_FACTOR * usual)
            if usual is not None
            else k
        )
        ordinary = k - heavy_n
        headroom = eb - usual if eb is not None and usual is not None else None
        why = (
            ""
            if not n or not k
            else f"{k} of {n} short, all after heavy evenings"
            if ordinary == 0
            else f"{k} of {n} recent nights short"
            if 2 * k > n
            else f"{k} of {n} short, {ordinary} after ordinary evenings"
        )
        act = (
            ""
            if self.after_midnight or eb is None
            else f"even a usual evening (~{kwh(usual)} kWh) won't fit"
            if headroom is not None and usual is not None and headroom < 0
            else f"a usual evening (~{kwh(usual)} kWh) just fits"
            if headroom is not None and usual is not None and headroom < JUST_FITS_KWH
            else f"keep the evening under ~{kwh(eb)} kWh"
        )
        live = self.live
        live_text = (
            ""
            if live is None or eb is None
            else f"~{kwh(eb)} kWh left until midnight"
            if eb > SPENT_KWH
            else "evening budget spent"
        )
        cost = (
            ""
            if f.grid_kwh is None
            else f"~{kwh(f.grid_kwh)} kWh from the grid"
            + (f" ({self.money(f.grid_cost)})" if f.grid_cost else "")
        )
        spare = "" if f.spare is None else f"~{kwh(f.spare)} kWh spare at sunrise"
        history = (
            f"{f.recent_lasted} of the last {f.recent_nights} nights lasted"
            if f.recent_nights
            else ""
        )
        evening = live is not None
        if f.outlook == "grid":
            already = f.reserve_at is not None and f.reserve_at <= f.now + timedelta(
                minutes=5
            )
            if already:
                return Row(
                    "Tonight",
                    "mdi:transmission-tower-import",
                    "bad",
                    "On the grid now",
                    _two(
                        ""
                        if f.grid_kwh is None
                        else f"~{kwh(f.grid_kwh)} kWh until the sun",
                        history,
                    ),
                )
            detail = (
                (cost, "every kWh saved delays it")
                if evening
                else (cost,)
                if self.after_midnight
                else (cost, "a lighter evening delays it")
            )
            return Row(
                "Tonight",
                "mdi:transmission-tower-import",
                "bad",
                f"Grid from ~{self.hm(f.reserve_at)}",
                _two(*detail),
            )
        if f.outlook == "borderline":
            over = bool(live and live["over"])
            main = (
                (
                    f"Grid likely from ~{self.hm(f.heavy_at)}"
                    if f.heavy_at
                    else "Grid likely tonight"
                )
                if over
                else "Borderline tonight"
            )
            detail = (
                (live_text, "" if over else "stay within it to last")
                if evening
                else (
                    f"a heavy night: grid from ~{self.hm(f.heavy_at)}"
                    if f.heavy_at
                    else "",
                )
                if self.after_midnight
                else (why, act)
            )
            return Row(
                "Tonight",
                "mdi:weather-night",
                "bad" if over else "warn",
                main,
                _two(*detail),
            )
        if f.outlook == "lasts":
            tone = "warn" if live and live["near"] else "good"
            detail = (
                (live_text, spare)
                if evening
                else (
                    spare,
                    act if headroom is not None and headroom < JUST_FITS_KWH else "",
                )
            )
            return Row(
                "Tonight", "mdi:weather-night", tone, "Lasts the night", _two(*detail)
            )
        return Row(
            "Tonight",
            "mdi:weather-night",
            "neutral",
            "Learning your nights",
            ("needs a day of history",),
        )

    def drift(self) -> tuple[str, str] | None:
        """This morning's expectation, when the full time has moved since."""
        f, m = self.f, self.f.this_morning
        if not m or not f.sun_up:
            return None
        said = _when(m.get("said_full_at"))
        moved = (said is None) != (f.full_at is None) or (
            said is not None
            and f.full_at is not None
            and abs(said - f.full_at) >= MOVED_AT_LEAST
        )
        if not moved:
            return None
        solar, forecast = m.get("solar_kwh"), m.get("forecast_kwh")
        sun = None if solar is None or forecast is None else solar - forecast
        # The sun is a reason only if it points the way the full time moved.
        later = f.full_at is None or (said is not None and f.full_at > said)
        fits = sun is not None and abs(sun) >= 0.5 and (sun < 0) == later
        what = (
            f"this morning expected full ~{self.hm(said)}"
            if said
            else "this morning expected no full battery"
        )
        why = (
            f"{kwh(abs(sun))} kWh {'less' if sun < 0 else 'more'} sun"
            " than forecast so far"
            if fits and sun is not None
            else ""
        )
        return what, why

    def reserve_reached(self) -> str:
        return "Reserve reached" if (self.f.reserve or 0) >= 1 else "Empty"

    def out_of_reach(self) -> Row | None:
        """The battery can't be read or used: that comes before its plan."""
        f = self.f
        fault = self.fault_on(Where.BATTERY)
        if not f.lost and not (f.silent and not self.asleep):
            if fault is None or self.asleep:
                return None
            return Row(
                "Battery",
                "mdi:battery-alert-variant-outline",
                fault.tone,
                fault.text,
                _two("" if f.soc is None else f"{_round(f.soc)}% now"),
                "battery",
            )
        level = "" if f.soc is None else f"last seen at {_round(f.soc)}%"
        return Row(
            "Battery",
            "mdi:battery-off-outline" if f.lost else "mdi:battery-unknown",
            "bad" if f.lost else "warn",
            "No live reading"
            if not f.lost
            else "Battery switched off"
            if f.switched_off
            else "Battery disconnected",
            _two(level, "it gives no power" if f.lost else "planned from that"),
            "battery",
            ("Switched off" if f.switched_off else "Disconnected") if f.lost else "",
        )

    def fault_on(self, where: Where) -> Fault | None:
        return next((x for x in self.f.faults if x.where is where), None)

    def outage(self) -> Row | None:
        """Without the grid, the night is not about when it takes over."""
        f = self.f
        fault = self.fault_on(Where.NIGHT)
        if not f.off_grid or fault is None:
            return None
        return Row(
            "Tonight",
            "mdi:transmission-tower-off",
            fault.tone,
            fault.text,
            _two("" if f.usable is None else f"{kwh(f.usable)} kWh in the battery"),
        )

    def trouble(self) -> Row | None:
        """What is wrong beside the battery."""
        found = [x for x in self.f.faults if x.where is not Where.BATTERY]
        if not found:
            return None
        return Row(
            "Fault",
            "mdi:alert-outline",
            found[0].tone,
            found[0].text,
            _two(*(x.text for x in found[1:])),
        )

    def battery_state(self) -> str | None:
        f = self.f
        if f.lost:
            return "switched off" if f.switched_off else "disconnected"
        if self.asleep and not self.charging:
            return "asleep"
        return "no reading" if f.silent else None

    def home(self, rows: list[Row]) -> tuple[str, str]:
        """The one line for a page about the whole house. What is wrong comes
        first, then the battery by day and the night after it."""
        battery, tonight = rows[0], rows[1]
        wrong = self.outage()
        if wrong is None:
            wrong = self.out_of_reach() or self.trouble()
        if self.phase == "day":
            main = battery.note if self.asleep and battery.note else battery.main
            told = (tonight.main, rows[2].main)
        else:
            main = tonight.main
            if self.asleep and main == "On the grid now":
                main = "On the grid, battery asleep"
            next_day = rows[2].note or rows[2].main
            if self.next_day not in next_day:
                next_day += f" {self.next_day}"
            loads = rows[3].main.removesuffix(" tomorrow")
            told = (_upper(next_day), f"{loads[0].lower()}{loads[1:]}")
        if wrong is not None and wrong.main != main:
            return wrong.main, f"{main} · {told[0]}"
        return main, " · ".join(told)

    def battery_by_day(self) -> Row:
        if (lost := self.out_of_reach()) is not None:
            return lost
        row = self.battery()
        if not self.asleep or self.charging:
            return row
        said = row.note or row.main
        return replace(row, note=f"Asleep, {said[0].lower()}{said[1:]}")

    def battery(self) -> Row:
        f = self.f
        drift = self.drift()
        at_sunset = (
            f"{_round(f.sunset_pct)}% at sunset"
            if f.sun_up and f.sunset_pct is not None
            else ""
        )
        if self.done_charging and f.soc is not None:
            sinks = f.sunset_pct is not None and _round(f.sunset_pct) < _round(f.soc)
            detail = (
                drift
                if drift
                else (f"{_round(f.soc)}% now", at_sunset if sinks else "")
            )
            return Row(
                "Battery",
                "mdi:battery-clock-outline",
                "warn",
                "No more charging today",
                _two(*detail),
                "battery",
                self.reserve_reached()
                if self.empty
                else f"Done charging, {_round(f.sunset_pct)}% by sunset"
                if sinks and f.sunset_pct is not None
                else "",
            )
        if self.charging_anyway and f.soc is not None:
            return Row(
                "Battery",
                "mdi:battery-charging-50",
                "warn",
                "Charging now",
                _two(f"{_round(f.soc)}% now", "little more expected today"),
                "battery",
            )
        if self.full:
            limited = f.limit < 99.5
            main = f"At the {_round(f.limit)}% limit" if limited else "Full now"
            spare = f.free and f.free_until
            return Row(
                "Battery",
                "mdi:battery-check",
                "good",
                main,
                _two(
                    f"free power until {self.hm(f.free_until)}" if spare else "",
                    at_sunset,
                ),
                "battery",
                f"{main if limited else 'Full'}, free power until"
                f" {self.hm(f.free_until)}"
                if spare
                else "",
            )
        if self.fills is Call.MAYBE:
            return self.may_fill("Battery", "battery", at_sunset)
        level = f.peak is None or f.soc is None or f.peak <= f.soc + 0.5
        if f.full_at is None and (
            f.charges is Call.MAYBE or (f.charges is Call.YES and level)
        ):
            high = None if f.peak_high is None else _round(f.peak_high)
            return Row(
                "Battery",
                "mdi:battery-charging-50",
                "warn",
                "May charge a bit more"
                if high is None or f.soc is None or high <= _round(f.soc)
                else f"May reach {high}% today",
                _two("" if f.soc is None else f"{_round(f.soc)}% now", self.range()),
                "battery",
            )
        if f.full_at is not None:
            tomorrow = "" if self.same_day(f.full_at) else " tomorrow"
            detail = (
                (drift[0], drift[1] or at_sunset)
                if drift
                else (self.cloudy_note(), at_sunset)
            )
            return Row(
                "Battery",
                "mdi:battery-charging-high",
                "good",
                f"Full ~{self.hm(f.full_at)}{tomorrow}",
                _two(*detail),
                "battery",
            )
        peak = "–" if f.peak is None else str(_round(f.peak))
        later = " tomorrow" if self.next_day == "tomorrow" else ""
        cloudier = (
            f"cloudier: {_round(f.peak_cloudy)}%"
            if f.peak_cloudy is not None
            and f.peak is not None
            and f.peak_cloudy < f.peak - 0.5
            else ""
        )
        detail = (
            drift
            if drift
            else (
                cloudier if f.peak_high is None else self.range(),
                f"charge limit {_round(f.limit)}%" if f.limit < 100 else "",
            )
        )
        return Row(
            "Battery",
            "mdi:battery-charging-50",
            "warn",
            f"Peaks at {peak}%{later}",
            _two(*detail),
            "battery",
            f"Peaks at {peak}% {self.next_day}",
        )

    def may_fill(self, label: str, target: str, other: str) -> Row:
        """The battery fills on some past days and not on others."""
        f = self.f
        same = f.full_at is None or self.same_day(f.full_at)
        day = " tomorrow" if self.next_day == "tomorrow" and same is False else ""
        when = f" ~{self.hm(f.full_at)}{day}" if f.full_at else f" {self.next_day}"
        return Row(
            label,
            "mdi:battery-charging-high",
            "warn",
            f"May fill{when}",
            _two(self.range(), other),
            target,
            "" if label == "Battery" else f"battery may fill{when.removesuffix(day)}",
        )

    def battery_now(self) -> Row:
        f = self.f
        if (lost := self.out_of_reach()) is not None:
            return lost
        enough = (
            f.soc >= f.needed
            if f.needed is not None and f.soc is not None and f.needed_for == "now"
            else None
        )
        tone = (
            "neutral"
            if enough is None
            else "good"
            if enough
            else "bad"
            if f.outlook == "grid"
            else "warn"
        )
        level = "–" if f.soc is None else str(_round(f.soc))
        main = f"{level}% now{', asleep' if self.asleep else ''}"
        left = "" if f.usable is None else f"{kwh(f.usable)} kWh left to use"
        now = ""
        if self.charging:
            main, now, left = "Charging now", main, ""
        elif self.empty:
            now, left = f"{level}% now", ""
            main = self.reserve_reached() + (", asleep" if self.asleep else "")
        need = (
            f"a heavy night needs {_round(f.needed)}%"
            if f.needed is not None and f.needed_for == "now"
            else ""
        )
        return Row(
            "Battery",
            "mdi:home-battery-outline",
            tone,
            main,
            _two(now or left, need),
            "battery",
            left,
        )

    def next_battery(self, label: str) -> Row:
        f = self.f
        if self.fills is Call.MAYBE:
            return self.may_fill(label, "forecast", self.solar_from())
        if f.full_at is not None:
            when = "" if self.same_day(f.full_at) else " tomorrow"
            return Row(
                label,
                "mdi:battery-charging-high",
                "good",
                f"Full ~{self.hm(f.full_at)}{when}",
                _two(self.solar_from(), self.cloudy_note()),
                "forecast",
                f"battery full ~{self.hm(f.full_at)}",
            )
        low, high = f.peak_cloudy, f.peak_high
        wide = low is not None and high is not None and high - low >= WIDE_PCT
        peak = "–" if f.peak is None else str(_round(f.peak))
        later = " tomorrow" if self.next_day == "tomorrow" else ""
        likely = self.range() if wide else ""
        note = self.cloudy_note()
        return Row(
            label,
            "mdi:battery-charging-50",
            "warn",
            f"{_upper(likely)}{later}" if likely else f"Peaks at {peak}%{later}",
            _two(self.solar_from(), "" if note == likely else note),
            "forecast",
            f"battery {likely}" if likely else f"battery peaks at {peak}%",
        )

    def window_spare(self) -> str:
        """The window's spare sun in the surplus row's terms: what's left once
        the battery is full, so the two rows add up."""
        f = self.f
        if f.window_free is not None and f.surplus is not None and f.surplus >= 0.3:
            if f.window_free < 0.3:
                return "the battery takes this sun first"
            w, s = kwh(f.window_free), kwh(f.surplus)
            return (
                f"~{s} kWh to spare in it"
                if w == s
                else f"~{w} of the {s} kWh to spare"
            )
        if f.window_kwh is None:
            return ""
        return f"~{kwh(f.window_kwh)} kWh more sun than the house uses"

    def loads(self, tomorrow: bool) -> Row:
        f = self.f
        target = "forecast" if tomorrow else "today"
        if self.done_charging and f.window_start is None and not tomorrow:
            return Row(
                "Heavy loads",
                "mdi:washing-machine",
                "neutral",
                "No spare sun left today",
                _two(
                    "tonight they would run on the battery" if self.night_tight else ""
                ),
                target,
            )
        if f.free:
            until = f" until {self.hm(f.free_until)}" if f.free_until else " now"
            return Row(
                "Heavy loads",
                "mdi:white-balance-sunny",
                "good",
                f"Free power{until}",
                _two(
                    "battery full, the rest is exported",
                    "better now than this evening" if self.night_tight else "",
                ),
                target,
            )
        if f.window_start is not None:
            started = f.window_start <= f.now
            spare = self.window_spare()
            act = (
                ""
                if not self.night_tight
                else "not tonight: the battery is short"
                if tomorrow
                else "better now than this evening"
                if started
                else "run them then, not this evening"
            )
            main = (
                f"Now until {self.hm(f.window_end)}"
                if started
                else f"Best {self.hm(f.window_start)}–{self.hm(f.window_end)}"
                + (" tomorrow" if tomorrow else "")
            )
            return Row(
                "Heavy loads",
                "mdi:washing-machine",
                "good" if started else "neutral",
                main,
                _two(spare, act),
                target,
            )
        return Row(
            "Heavy loads",
            "mdi:washing-machine",
            "neutral",
            f"No spare sun {'tomorrow' if tomorrow else 'today'}",
            _two("the house and battery take it all"),
            target,
        )

    def surplus(self) -> Row:
        f = self.f
        if f.surplus is not None and f.surplus >= 0.3:
            worth = (
                f"{self.money(f.saving)} if used, {self.money(f.exported)} if sold"
                if f.saving is not None and f.exported is not None
                else ""
            )
            return Row(
                "Surplus",
                "mdi:solar-power-variant",
                "good",
                f"{kwh(f.surplus)} kWh to spare",
                _two(worth),
                "today",
            )
        if self.done_charging:
            return Row(
                "Surplus",
                "mdi:solar-power-variant",
                "neutral",
                "No surplus left today",
                (),
                "today",
            )
        return Row(
            "Surplus",
            "mdi:solar-power-variant",
            "neutral",
            "Little surplus today",
            _two("the battery takes the rest"),
            "today",
        )

    def last_night(self) -> Row | None:
        c = self.f.last_night
        if not c or self.hour >= MORNING_UNTIL_HOUR:
            return None
        right = c["said_lasts"] == c["lasted"]
        said = (
            f"21:00 said {kwh(c['said_spare_kwh'])} kWh"
            if c["said_lasts"]
            else "21:00 said it would need the grid"
        )
        if c["said_lasts"] and c["lasted"]:
            said += f", off by {kwh(abs(c['said_spare_kwh'] - c['spare_kwh']))}"
        main = (
            f"Lasted, {kwh(c['spare_kwh'])} kWh to spare"
            if c["lasted"]
            else "Needed the grid"
        )
        return Row(
            "Last night",
            "mdi:target" if right else "mdi:target-variant",
            "good" if right else "warn",
            main,
            _two(said, f"{c['right_calls']} of the last {c['calls']} calls right"),
            "sunrise",
        )

    def mark_changes(self, rows: list[Row]) -> list[Row]:
        """An answer that changed recently shows what it was, since when, and why."""
        f = self.f
        rows = list(rows)
        if f.changed_tonight:
            c, k = f.changed_tonight, 1
            was = _night_text(c["was"], self.hm)
            shown = was if was and was != rows[k].main else None
            before = c["was"].get("spare_kwh")
            moved = (
                before is not None
                and f.spare is not None
                and abs(before - f.spare) >= 0.3
            )
            extra = (
                f"spare {kwh(before)} → {kwh(f.spare)} kWh"
                if shown is None
                and moved
                and before is not None
                and f.spare is not None
                else ""
            )
            rows[k] = replace(rows[k], was=shown, change=self._chip(c, extra))
        if f.changed_full:
            # By day the battery row; at night the next day's.
            c, k = f.changed_full, 0 if self.phase == "day" else 2
            when = _when(c["was"].get("full_at"))
            was = f"Full ~{self.hm(when)}" if when else "Not full"
            shown = was if was != rows[k].main.removesuffix(" tomorrow") else None
            rows[k] = replace(rows[k], was=shown, change=self._chip(c, ""))
        return rows

    def _chip(self, c: dict[str, Any], extra: str) -> str:
        return " · ".join(
            x
            for x in (
                f"since {self.hm(_when(c.get('since')))}",
                extra,
                c.get("cause") or "",
            )
            if x
        )


def _when(value: Any) -> datetime | None:
    if value is None or isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def _night_text(was: dict[str, Any], hm: Any) -> str | None:
    outlook = was.get("outlook")
    if outlook == "lasts":
        return "Lasts the night"
    if outlook == "borderline":
        return "Borderline tonight"
    if outlook == "grid":
        grid_from = _when(was.get("grid_from"))
        return f"Grid from ~{hm(grid_from)}" if grid_from else "Grid tonight"
    return None


def _upper(text: str) -> str:
    return text[:1].upper() + text[1:]


def _two(*clauses: str) -> tuple[str, ...]:
    """At most two clauses, the empty ones dropped."""
    return tuple(c for c in clauses if c)[:2]


def summarize(f: Facts) -> Summary:
    """The rows for the moment, in the order they are shown."""
    w = _Words(f)
    if w.phase == "day":
        rows = [w.battery_by_day(), w.tonight(), w.loads(False), w.surplus()]
    else:
        label = "Today" if w.next_day == "today" else "Tomorrow"
        rows = [
            w.battery_now(),
            w.tonight(),
            w.next_battery(label),
            w.loads(w.next_day == "tomorrow"),
        ]
    rows = w.mark_changes(rows)
    rows[1] = replace(w.outage() or rows[1], target="sunrise")
    last = w.last_night()
    if last is not None:
        rows.append(last)
    if (trouble := w.trouble()) is not None:
        rows.append(trouble)
    ring = {"lasts": "good", "borderline": "warn", "grid": "bad"}.get(
        f.outlook or "", "neutral"
    )
    home_main, home_sub = w.home(rows)
    label = {"day": "Daytime", "evening": "Evening"}.get(w.phase, "Night")
    return Summary(
        phase=w.phase,
        label=label,
        time=f.now.astimezone(f.tz).strftime("%H:%M"),
        rows=tuple(rows),
        ring=ring,
        home_main=home_main,
        home_sub=home_sub,
        soc=None if f.soc is None else round(f.soc, 1),
        asleep=w.asleep,
        battery_state=w.battery_state(),
        faults={
            str(where): {"text": fault.text, "tone": fault.tone}
            for where in (Where.NIGHT, Where.SOLAR)
            if (fault := w.fault_on(where)) is not None
        },
    )
