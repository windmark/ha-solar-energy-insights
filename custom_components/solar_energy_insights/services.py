"""The simulate action: the same plan, with an extra load started now; and the
scenario action: the last year again, with a bigger battery or a heat pump."""

from __future__ import annotations

from datetime import datetime

import voluptuous as vol
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.update_coordinator import UpdateFailed
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .coordinator import InsightsCoordinator
from .core.battery import Rate
from .core.plan import plan
from .core.scenario import (
    CURVE_SIZES,
    Gas,
    HeatPump,
    Scenario,
    battery_curve,
    compare,
)
from .scenario_lab import comparison_dict
from .serialize import plan_dict

SIMULATE_SCHEMA = vol.Schema(
    {
        vol.Required("extra_kwh"): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=100)
        ),
        vol.Optional("extra_hours", default=1.0): vol.All(
            vol.Coerce(float), vol.Range(min=0.1, max=24)
        ),
        # Appliance energy counters whose past runs to take out of the nights,
        # so a run added on top is not counted twice.
        vol.Optional("without_runs", default=list): vol.All(
            cv.ensure_list, [cv.entity_id]
        ),
    }
)


# Too few days say nothing about a year.
MIN_SCENARIO_DAYS = 7

SCENARIO_SCHEMA = vol.Schema(
    {
        vol.Optional("extra_battery_kwh", default=0.0): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=100)
        ),
        vol.Optional("heat_loss_w_per_k", default=0.0): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=2000)
        ),
        vol.Optional("heating_limit_c", default=15.0): vol.All(
            vol.Coerce(float), vol.Range(min=5, max=22)
        ),
        vol.Optional("indoor_c", default=20.0): vol.All(
            vol.Coerce(float), vol.Range(min=15, max=25)
        ),
        vol.Optional("hot_water_kwh_per_day", default=0.0): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=50)
        ),
        vol.Optional("battery_price"): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=1_000_000)
        ),
        vol.Optional("design_flow_c", default=45.0): vol.All(
            vol.Coerce(float), vol.Range(min=25, max=75)
        ),
        vol.Optional("design_outdoor_c", default=-12.0): vol.All(
            vol.Coerce(float), vol.Range(min=-30, max=5)
        ),
        vol.Optional("heat_pump_kw"): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=50)
        ),
        vol.Optional("rated_cop"): vol.All(vol.Coerce(float), vol.Range(min=2, max=7)),
        vol.Optional("hot_water_at_noon", default=False): cv.boolean,
        vol.Optional("gas_price"): vol.All(vol.Coerce(float), vol.Range(min=0, max=2)),
        vol.Optional("boiler_efficiency", default=0.9): vol.All(
            vol.Coerce(float), vol.Range(min=0.5, max=1.1)
        ),
        vol.Optional("gas_standing_charge", default=0.0): vol.All(
            vol.Coerce(float), vol.Range(min=0, max=10_000)
        ),
        # What each size of extra battery would save, for the lab's curve.
        vol.Optional("battery_curve", default=False): cv.boolean,
        # Fill the days the recorder lacks, so the year has a winter.
        vol.Optional("fill_year", default=True): cv.boolean,
    }
)


def coordinator_for(hass: HomeAssistant) -> InsightsCoordinator:
    for entry in hass.config_entries.async_entries(DOMAIN):
        if entry.state is ConfigEntryState.LOADED:
            coordinator: InsightsCoordinator = entry.runtime_data
            return coordinator
    raise ServiceValidationError(
        translation_domain=DOMAIN, translation_key="not_loaded"
    )


def extra_load(start: datetime, kwh: float, hours: float) -> Rate:
    def kw(t: datetime) -> float:
        elapsed = (t - start).total_seconds() / 3600
        return kwh / hours if 0 <= elapsed < hours else 0.0

    return kw


async def _simulate(call: ServiceCall) -> ServiceResponse:
    coordinator = coordinator_for(call.hass)
    now = dt_util.utcnow()
    extra = extra_load(now, call.data["extra_kwh"], call.data["extra_hours"])
    try:
        inputs = coordinator.inputs(extra, now, call.data["without_runs"])
    except UpdateFailed as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="not_ready",
            translation_placeholders={"reason": str(err)},
        ) from err
    return plan_dict(plan(inputs), prices=(coordinator.price, coordinator.feed_in))


def _refuse(key: str) -> ServiceValidationError:
    return ServiceValidationError(translation_domain=DOMAIN, translation_key=key)


async def _scenario(call: ServiceCall) -> ServiceResponse:
    coordinator = coordinator_for(call.hass)
    data = call.data
    pump = (
        HeatPump(
            heat_loss_w_per_k=data["heat_loss_w_per_k"],
            heating_limit_c=data["heating_limit_c"],
            indoor_c=data["indoor_c"],
            hot_water_kwh_per_day=data["hot_water_kwh_per_day"],
            design_flow_c=data["design_flow_c"],
            design_outdoor_c=data["design_outdoor_c"],
            capacity_kw=data.get("heat_pump_kw") or None,
            hot_water_at_noon=data["hot_water_at_noon"],
            rated_cop_a2w35=data.get("rated_cop"),
        )
        if data["heat_loss_w_per_k"] > 0 or data["hot_water_kwh_per_day"] > 0
        else None
    )
    lab = coordinator.scenario_lab
    if lab.solar is None:
        raise _refuse("needs_solar_counter")
    if pump is not None and lab.temperature is None:
        raise _refuse("needs_temperature")
    try:
        battery = coordinator.battery(as_reported=True)
    except UpdateFailed as err:
        raise ServiceValidationError(
            translation_domain=DOMAIN,
            translation_key="not_ready",
            translation_placeholders={"reason": str(err)},
        ) from err
    hours = await lab.async_hours()
    if len(hours) < MIN_SCENARIO_DAYS * 24:
        raise _refuse("too_little_history")
    year = await lab.async_year() if data["fill_year"] else None
    # A heat pump needs borrowed days moved to their season's temperature.
    if year is not None and (
        not year.filled or (pump is not None and year.cycle is None)
    ):
        year = None
    scenario = Scenario(extra_battery_kwh=data["extra_battery_kwh"], heat_pump=pump)
    try:
        result = await call.hass.async_add_executor_job(
            compare,
            year.hours if year is not None else hours,
            battery,
            scenario,
            coordinator.price,
            coordinator.feed_in,
        )
    except ValueError as err:
        raise _refuse("needs_temperature") from err
    gas = (
        Gas(data["gas_price"], data["boiler_efficiency"], data["gas_standing_charge"])
        if data.get("gas_price")
        else None
    )
    answer = comparison_dict(
        result, data["extra_battery_kwh"], data.get("battery_price"), gas, year
    )
    if data["battery_curve"]:
        extra = data["extra_battery_kwh"]
        sizes = sorted(
            {s for s in CURVE_SIZES if s <= max(20.0, extra)}
            | ({extra} if extra else set())
        )
        curve = await call.hass.async_add_executor_job(
            battery_curve,
            year.hours if year is not None else hours,
            battery,
            sizes,
            coordinator.price,
            coordinator.feed_in,
        )
        answer["battery_curve"] = [
            {"kwh": kwh, "saving_per_year": round(saving, 2)} for kwh, saving in curve
        ]
    return answer


def async_setup_services(hass: HomeAssistant) -> None:
    hass.services.async_register(
        DOMAIN,
        "simulate",
        _simulate,
        schema=SIMULATE_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "scenario",
        _scenario,
        schema=SCENARIO_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
