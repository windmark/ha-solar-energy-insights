"""The scenario action: the recorded weeks again, with more battery or a heat pump."""

from __future__ import annotations

import itertools
import math
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any

import pytest
from homeassistant.components.recorder.models import (
    StatisticData,
    StatisticMeanType,
    StatisticMetaData,
)
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from custom_components.solar_energy_insights import const
from tests.common import local, recent, record_energy, record_house, set_states
from tests.common import setup_entry as setup
from tests.test_dashboard import powerocean_strings

SOLAR = "sensor.solar_energy"
OUTDOOR = "sensor.outdoor_temperature"
DAYS = recent(30)


def evening(hour: int) -> float:
    """A house whose evenings and nights take more than the battery holds."""
    return 3.0 if 19 <= hour < 24 else 1.0


def sun(_day: date, hour: int) -> float:
    return 6.0 * math.sin(math.pi * (hour - 5) / 15) if 5 <= hour < 20 else 0.0


async def record_temperature(
    home: HomeAssistant,
    celsius: float | Callable[[date], float],
    days: list[date] = DAYS,
) -> None:
    def at(day: date) -> float:
        return celsius(day) if callable(celsius) else celsius

    # Hour by hour in UTC: a year of local hours repeats one in October.
    start = dt_util.as_utc(local(days[0], 0))
    end = dt_util.as_utc(local(days[-1] + timedelta(days=1), 0))
    rows = []
    t = start
    while t < end:
        c = at(dt_util.as_local(t).date())
        rows.append(StatisticData(start=t, mean=c, min=c, max=c))
        t += timedelta(hours=1)
    async_import_statistics(
        home,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": OUTDOOR,
            "unit_class": "temperature",
            "unit_of_measurement": "°C",
        },
        rows,
    )
    await async_wait_recording_done(home)


async def setup_entry(home: HomeAssistant, **options: Any) -> None:
    await record_house(home, DAYS, evening)
    await record_energy(home, SOLAR, DAYS, sun)
    set_states(home)
    await setup(home, {const.CONF_SOLAR_ENERGY: SOLAR, **options})


async def scenario(home: HomeAssistant, **data: Any) -> Any:
    return await home.services.async_call(
        const.DOMAIN, "scenario", data, blocking=True, return_response=True
    )


async def test_more_battery_buys_less_from_the_grid(home: HomeAssistant) -> None:
    await setup_entry(home)

    result = await scenario(
        home, extra_battery_kwh=5, battery_price=2500, fill_year=False
    )

    assert result["days"] == pytest.approx(30, abs=1)
    assert not result["year"]["filled"]
    assert result["changed"]["import_kwh"] < result["now"]["import_kwh"]
    assert (
        result["changed"]["self_sufficiency_pct"]
        > result["now"]["self_sufficiency_pct"]
    )
    assert result["saving_per_year"] > 0
    assert result["payback_years"] > 0


async def test_each_next_kwh_of_battery_saves_less(home: HomeAssistant) -> None:
    await setup_entry(home)

    result = await scenario(
        home, extra_battery_kwh=7, battery_curve=True, fill_year=False
    )

    curve = result["battery_curve"]
    sizes = [p["kwh"] for p in curve]
    savings = [p["saving_per_year"] for p in curve]
    # The lab's own size is in it, and it saves what the lab says it does.
    assert 7 in sizes
    here = curve[sizes.index(7)]["saving_per_year"]
    assert here == pytest.approx(result["battery_saving_per_year"], abs=0.5)
    # More battery never saves less (beyond a euro where it levels off), and
    # the steps get smaller.
    assert all(b >= a - 1 for a, b in itertools.pairwise(savings))
    assert savings[1] - savings[0] >= savings[-1] - savings[-2]


async def test_the_curve_is_only_made_when_asked(home: HomeAssistant) -> None:
    await setup_entry(home)

    result = await scenario(home, extra_battery_kwh=5, fill_year=False)

    assert "battery_curve" not in result


async def test_nothing_changed_saves_nothing(home: HomeAssistant) -> None:
    await setup_entry(home)

    result = await scenario(home)

    assert result["now"] == result["changed"]
    assert result["saving_per_year"] == 0
    assert result["payback_years"] is None


async def test_a_heat_pump_in_the_cold_uses_more_than_the_roof_gives(
    home: HomeAssistant,
) -> None:
    await record_temperature(home, 2.0)
    await setup_entry(home, **{const.CONF_OUTDOOR_TEMPERATURE: OUTDOOR})

    result = await scenario(
        home, heat_loss_w_per_k=180, hot_water_kwh_per_day=6, gas_price=0.12
    )

    changed = result["changed"]
    assert changed["heat_pump_kwh"] > 5_000
    assert changed["import_kwh"] > result["now"]["import_kwh"]
    assert result["saving_per_year"] < 0
    assert 0 <= result["heat_pump_solar_pct"] <= 100
    # A steady 2 °C: every day a heating day, 18 K below 20 °C every hour.
    assert changed["space_heat_kwh"] == pytest.approx(
        180 * 18 * 24 * 365 / 1000, rel=0.02
    )
    assert 2 < changed["seasonal_cop"] < 4
    assert result["degree_hours"]["15"] == pytest.approx(18 * 24 * 365, rel=0.02)
    gas = result["gas"]
    assert gas["cost_per_year"] == pytest.approx(
        (changed["space_heat_kwh"] + changed["hot_water_heat_kwh"]) / 0.9 * 0.12,
        rel=0.01,
    )
    assert gas["saving_per_year"] == pytest.approx(
        gas["cost_per_year"] - result["heat_pump_cost_per_year"], abs=1
    )


async def test_a_short_history_is_filled_to_a_year(home: HomeAssistant) -> None:
    days = recent(45)
    await record_house(home, days, evening)
    await record_energy(home, SOLAR, days, sun)
    set_states(home)
    await setup(home, {const.CONF_SOLAR_ENERGY: SOLAR})

    result = await scenario(home, extra_battery_kwh=5)

    year = result["year"]
    assert year["filled"]
    assert result["days"] == pytest.approx(365)
    assert year["measured_days"] + year["filled_days"] == pytest.approx(365)
    assert year["filled_days"] > 300
    assert len(result["months"]) == 12
    assert result["changed"]["import_kwh"] < result["now"]["import_kwh"]


def season(day: date) -> float:
    """A steady day at the season's mean: 9 °C ± 9 K, coldest mid-January."""
    n = day.timetuple().tm_yday
    return 9.0 - 9.0 * math.cos(2 * math.pi * (n - 17) / 365.25)


async def test_the_thermometer_fills_the_year_with_its_own_readings(
    home: HomeAssistant,
) -> None:
    # The thermometer is older than the solar and the house's meter.
    await record_temperature(home, season, recent(360))
    days = recent(45)
    await record_house(home, days, evening)
    await record_energy(home, SOLAR, days, sun)
    set_states(home)
    await setup(
        home, {const.CONF_SOLAR_ENERGY: SOLAR, const.CONF_OUTDOOR_TEMPERATURE: OUTDOOR}
    )

    result = await scenario(home, heat_loss_w_per_k=150, hot_water_kwh_per_day=0)

    year = result["year"]
    assert year["filled"]
    assert year["measured_temperature_pct"] > 90
    # The heat follows the thermometer's year, not a guess from 45 days.
    last_year = [DAYS[-1] - timedelta(days=k) for k in range(365)]
    kelvin_hours = sum((20 - season(d)) * 24 for d in last_year if season(d) < 15)
    assert result["changed"]["space_heat_kwh"] == pytest.approx(
        150 * kelvin_hours / 1000, rel=0.03
    )


async def test_a_heat_pump_needs_the_outdoor_temperature(home: HomeAssistant) -> None:
    await setup_entry(home)

    with pytest.raises(ServiceValidationError) as err:
        await scenario(home, heat_loss_w_per_k=180)

    assert err.value.translation_key == "needs_temperature"


async def test_the_scenario_needs_the_solar_counter(home: HomeAssistant) -> None:
    await record_house(home, DAYS, evening)
    set_states(home)
    await setup(home)

    with pytest.raises(ServiceValidationError) as err:
        await scenario(home, extra_battery_kwh=5)

    assert err.value.translation_key == "needs_solar_counter"


async def test_too_little_history_is_refused(home: HomeAssistant) -> None:
    await record_house(home, recent(3), evening)
    await record_energy(home, SOLAR, recent(3), sun)
    set_states(home)
    await setup(home, {const.CONF_SOLAR_ENERGY: SOLAR})

    with pytest.raises(ServiceValidationError) as err:
        await scenario(home, extra_battery_kwh=5)

    assert err.value.translation_key == "too_little_history"


async def record_strings(home: HomeAssistant, strings: dict[int, str]) -> None:
    """Each hour's solar split over the strings: the north one (3) a fifth."""
    share = {1: 0.4, 2: 0.4, 3: 0.2}
    for n, entity_id in strings.items():
        rows = [
            StatisticData(
                start=local(day, hour),
                mean=(kw := sun(day, hour) * share[n]),
                min=kw,
                max=kw,
            )
            for day in DAYS
            for hour in range(24)
        ]
        async_import_statistics(
            home,
            StatisticMetaData(
                has_mean=True,
                has_sum=False,
                mean_type=StatisticMeanType.ARITHMETIC,
                name=None,
                source="recorder",
                statistic_id=entity_id,
                unit_class="power",
                unit_of_measurement="kW",
            ),
            rows,
        )
    await async_wait_recording_done(home)


async def string_worth(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator, string: int
) -> dict[str, Any]:
    client = await hass_ws_client(home)
    await client.send_json_auto_id(
        {"type": f"{const.DOMAIN}/string_worth", "string": string}
    )
    return await client.receive_json()


async def test_a_string_is_worth_what_the_grid_would_have_given_without_it(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await record_strings(home, powerocean_strings(home, (1, 2, 3)))
    await setup_entry(home)

    response = await string_worth(home, hass_ws_client, 3)

    assert response["success"], response
    result = response["result"]
    made = sum(sun(day, hour) for day in DAYS for hour in range(24)) * 0.2
    assert result["made_kwh"] == pytest.approx(made, rel=0.02)
    assert result["without"]["import_kwh"] > result["with"]["import_kwh"]
    assert result["without"]["solar_kwh"] < result["with"]["solar_kwh"]
    assert 0 < result["value"] <= result["made_kwh"] * result["price"]
    assert result["check"]["hours"] >= 29 * 24


async def test_without_string_readings_there_is_no_answer(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    await setup_entry(home)

    response = await string_worth(home, hass_ws_client, 3)

    assert not response["success"]
    assert response["error"]["code"] == "too_little_history"
