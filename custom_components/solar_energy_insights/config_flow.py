"""Set up from existing entities, prefilled for EF-PowerOcean-TcpModbus and Solcast."""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.components.sensor import SensorDeviceClass
from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryFlow,
    OptionsFlow,
    SubentryFlowResult,
)
from homeassistant.const import CONF_ICON, CONF_NAME
from homeassistant.core import HomeAssistant, callback
from homeassistant.data_entry_flow import section
from homeassistant.helpers.selector import (
    BooleanSelector,
    EntitySelector,
    EntitySelectorConfig,
    IconSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
)

from .appliance_discovery import found_appliances
from .array import array_of
from .const import (
    CONF_ACHIEVEMENTS,
    CONF_APPLIANCE_ENERGY,
    CONF_ARRAY_KWP,
    CONF_BATTERY_CAPACITY,
    CONF_BATTERY_CHARGED_ENERGY,
    CONF_BATTERY_CHARGED_TODAY,
    CONF_BATTERY_DISCHARGED_ENERGY,
    CONF_BATTERY_DISCHARGED_TODAY,
    CONF_BATTERY_ENERGY,
    CONF_BATTERY_RESERVE,
    CONF_BATTERY_SOC,
    CONF_CHARGE_LIMIT,
    CONF_DISCOVERED,
    CONF_FEED_IN,
    CONF_FEED_IN_CAP,
    CONF_FEED_IN_ENTITY,
    CONF_GRID_EXPORT_ENERGY,
    CONF_GRID_EXPORT_TODAY,
    CONF_GRID_IMPORT_ENERGY,
    CONF_GRID_IMPORT_TODAY,
    CONF_GRID_POWER,
    CONF_HOUSE_ENERGY,
    CONF_HOUSE_TODAY,
    CONF_IMPORT_POSITIVE,
    CONF_LOOKBACK,
    CONF_MAX_CHARGE,
    CONF_MAX_POWER,
    CONF_MIN_RESERVE,
    CONF_NIGHTS,
    CONF_OUTDOOR_TEMPERATURE,
    CONF_PRICE,
    CONF_PRICE_ENTITY,
    CONF_REJECTED_APPLIANCES,
    CONF_ROUND_TRIP,
    CONF_RUN_HOURS,
    CONF_RUN_KWH,
    CONF_SOLAR_ENERGY,
    CONF_SOLAR_FROM,
    CONF_SOLAR_POWER,
    CONF_SOLAR_TODAY,
    CONF_SOLCAST_DAYS,
    CONF_SOLCAST_POLLED,
    CONF_SOLCAST_SITES,
    CONF_SOLCAST_TODAY,
    CONF_SOLCAST_TOMORROW,
    DEFAULT_FEED_IN_CT,
    DEFAULT_LOOKBACK_MIN,
    DEFAULT_MAX_CHARGE_PCT,
    DEFAULT_MAX_POWER_KW,
    DEFAULT_MIN_RESERVE_PCT,
    DEFAULT_NIGHTS,
    DEFAULT_PRICE_CT,
    DEFAULT_ROUND_TRIP_PCT,
    DEFAULT_RUN_HOURS,
    DEFAULT_RUN_KWH,
    DEFAULT_SOLAR_FROM_KW,
    DOMAIN,
    SUBENTRY_APPLIANCE,
)
from .dashboard import (
    COMPARE_AGAINST,
    COMPARE_NAME,
    COMPARE_STRING,
    COMPARISONS,
    MATCHED_STRINGS,
    roofs,
    string_panel_w_key,
    string_panels_key,
    string_roof_key,
)
from .discovery import STRINGS, powerocean, string_power_key, suggestions

# PowerOcean unique ids end in _<key>; preferred first.
POWEROCEAN_KEYS: dict[str, tuple[str, ...]] = {
    CONF_BATTERY_SOC: ("battery_soc",),
    CONF_BATTERY_CAPACITY: ("battery_capacity",),
    CONF_BATTERY_RESERVE: ("battery_reserve_effective", "min_soc_limit"),
    # A number entity: the limit set while Modbus control is on.
    CONF_CHARGE_LIMIT: ("charge_limit_soc",),
    CONF_HOUSE_ENERGY: ("house_energy_total",),
    CONF_GRID_POWER: ("grid_power",),
}
SOLCAST_IDS = {
    CONF_SOLCAST_TODAY: "sensor.solcast_pv_forecast_forecast_today",
    CONF_SOLCAST_TOMORROW: "sensor.solcast_pv_forecast_forecast_tomorrow",
}


def _sensor(device_class: SensorDeviceClass | None = None) -> EntitySelector:
    if device_class is None:
        return EntitySelector(EntitySelectorConfig(domain="sensor"))
    return EntitySelector(
        EntitySelectorConfig(domain="sensor", device_class=str(device_class))
    )


def _number(low: float, high: float, step: float, unit: str) -> NumberSelector:
    return NumberSelector(
        NumberSelectorConfig(
            min=low,
            max=high,
            step=step,
            unit_of_measurement=unit,
            mode=NumberSelectorMode.BOX,
        )
    )


SCHEMA = vol.Schema(
    {
        vol.Required(CONF_BATTERY_SOC): _sensor(SensorDeviceClass.BATTERY),
        vol.Required(CONF_BATTERY_CAPACITY): _sensor(),
        vol.Optional(CONF_BATTERY_RESERVE): _sensor(),
        vol.Optional(CONF_CHARGE_LIMIT): EntitySelector(
            EntitySelectorConfig(domain=["number", "sensor", "input_number"])
        ),
        vol.Required(CONF_HOUSE_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_GRID_POWER): _sensor(SensorDeviceClass.POWER),
        vol.Required(CONF_SOLCAST_TODAY): _sensor(),
        vol.Required(CONF_SOLCAST_TOMORROW): _sensor(),
    }
)

OPTIONS_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_PRICE, default=DEFAULT_PRICE_CT): _number(
            0, 500, 0.01, "ct/kWh"
        ),
        vol.Required(CONF_FEED_IN, default=DEFAULT_FEED_IN_CT): _number(
            0, 500, 0.01, "ct/kWh"
        ),
        vol.Optional(CONF_PRICE_ENTITY): EntitySelector(
            EntitySelectorConfig(domain=["sensor", "input_number"])
        ),
        vol.Optional(CONF_FEED_IN_ENTITY): EntitySelector(
            EntitySelectorConfig(domain=["sensor", "input_number"])
        ),
        vol.Optional(CONF_SOLAR_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_OUTDOOR_TEMPERATURE): _sensor(SensorDeviceClass.TEMPERATURE),
        vol.Required(CONF_LOOKBACK, default=DEFAULT_LOOKBACK_MIN): _number(
            30, 120, 15, "min"
        ),
        vol.Required(CONF_ACHIEVEMENTS, default=False): BooleanSelector(),
        vol.Optional(CONF_GRID_IMPORT_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_GRID_EXPORT_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_SOLAR_POWER): _sensor(SensorDeviceClass.POWER),
        vol.Optional(CONF_BATTERY_CHARGED_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_BATTERY_DISCHARGED_ENERGY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_SOLAR_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_HOUSE_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_GRID_IMPORT_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_GRID_EXPORT_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_BATTERY_CHARGED_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_BATTERY_DISCHARGED_TODAY): _sensor(SensorDeviceClass.ENERGY),
        vol.Optional(CONF_BATTERY_ENERGY): _sensor(SensorDeviceClass.ENERGY_STORAGE),
        vol.Optional(CONF_SOLCAST_SITES): EntitySelector(
            EntitySelectorConfig(domain="sensor", multiple=True)
        ),
        vol.Optional(CONF_SOLCAST_POLLED): _sensor(),
        vol.Optional(CONF_SOLCAST_DAYS): EntitySelector(
            EntitySelectorConfig(domain="sensor", multiple=True)
        ),
        vol.Optional(CONF_FEED_IN_CAP): EntitySelector(
            EntitySelectorConfig(domain=["sensor", "number", "input_number"])
        ),
        vol.Optional(CONF_ARRAY_KWP): _number(0.1, 1000, 0.01, "kWp"),
        vol.Required(CONF_NIGHTS, default=DEFAULT_NIGHTS): _number(3, 60, 1, "nights"),
        vol.Required(CONF_SOLAR_FROM, default=DEFAULT_SOLAR_FROM_KW): _number(
            0.1, 50, 0.1, "kW"
        ),
        vol.Required(CONF_MIN_RESERVE, default=DEFAULT_MIN_RESERVE_PCT): _number(
            0, 50, 1, "%"
        ),
        vol.Required(CONF_MAX_POWER, default=DEFAULT_MAX_POWER_KW): _number(
            0.5, 50, 0.1, "kW"
        ),
        vol.Required(CONF_MAX_CHARGE, default=DEFAULT_MAX_CHARGE_PCT): _number(
            50, 100, 1, "%"
        ),
        vol.Required(CONF_ROUND_TRIP, default=DEFAULT_ROUND_TRIP_PCT): _number(
            70, 100, 1, "%"
        ),
        vol.Required(CONF_IMPORT_POSITIVE, default=True): BooleanSelector(),
    }
)


def _array_size(hass: HomeAssistant, sites: list[str]) -> str:
    """The array's DC size from Solcast's rooftop sites, to show by the field:
    suggested in it, the first save would keep it as set by hand."""
    kwp = array_of(hass, sites).kwp
    return f"{kwp:.2f} kWp" if kwp else "no size given"


def suggested_entities(hass: HomeAssistant) -> dict[str, Any]:
    """Prefill from EF-PowerOcean-TcpModbus and Solcast where they are installed."""
    out: dict[str, Any] = powerocean(hass, POWEROCEAN_KEYS)
    out.update({field: e for field, e in SOLCAST_IDS.items() if hass.states.get(e)})
    return out


class InsightsConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    def _solcast_errors(self, user_input: dict[str, Any]) -> dict[str, str]:
        """The forecast fields that aren't Solcast's, with its half hours."""
        errors: dict[str, str] = {}
        for field in (CONF_SOLCAST_TODAY, CONF_SOLCAST_TOMORROW):
            state = self.hass.states.get(user_input[field])
            if state is None or not state.attributes.get("detailedForecast"):
                errors[field] = "not_solcast"
        return errors

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            errors = self._solcast_errors(user_input)
            if not errors:
                return self.async_create_entry(
                    title="Solar Energy Insights", data=user_input
                )
        return self.async_show_form(
            step_id="user",
            data_schema=self.add_suggested_values_to_schema(
                SCHEMA, user_input or suggested_entities(self.hass)
            ),
            errors=errors,
        )

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            errors = self._solcast_errors(user_input)
            if not errors:
                return self.async_update_reload_and_abort(entry, data=user_input)
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(
                SCHEMA, user_input or dict(entry.data)
            ),
            errors=errors,
        )

    @staticmethod
    @callback
    def async_get_options_flow(_config_entry: ConfigEntry) -> InsightsOptionsFlow:
        return InsightsOptionsFlow()

    @classmethod
    @callback
    def async_get_supported_subentry_types(
        cls, _config_entry: ConfigEntry
    ) -> dict[str, type[ConfigSubentryFlow]]:
        return {SUBENTRY_APPLIANCE: ApplianceFlow}


def _slider(low: float, high: float, step: float, unit: str) -> NumberSelector:
    # Sliders, not boxes: some phone keypads can't type a decimal point.
    return NumberSelector(
        NumberSelectorConfig(
            min=low,
            max=high,
            step=step,
            unit_of_measurement=unit,
            mode=NumberSelectorMode.SLIDER,
        )
    )


APPLIANCE_SCHEMA = vol.Schema(
    {
        vol.Required(CONF_NAME): TextSelector(),
        vol.Optional(CONF_ICON): IconSelector(),
        vol.Required(CONF_RUN_KWH, default=DEFAULT_RUN_KWH): _slider(
            0.1, 10, 0.1, "kWh"
        ),
        vol.Required(CONF_RUN_HOURS, default=DEFAULT_RUN_HOURS): _slider(
            0.5, 8, 0.5, "h"
        ),
        vol.Optional(CONF_APPLIANCE_ENERGY): _sensor(SensorDeviceClass.ENERGY),
    }
)


MANUAL = "manual"


class ApplianceFlow(ConfigSubentryFlow):
    """An appliance to start in the sun: its name, and what a run takes."""

    _suggested: dict[str, Any] | None = None

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        """Suggestions first, when energy counters look like appliances."""
        found = [
            f for f in found_appliances(self.hass, self._get_entry()) if not f.existing
        ]
        if user_input is None and self._suggested is None and found:
            return await self.async_step_pick()
        return await self.async_step_details()

    async def async_step_pick(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        found = [
            f for f in found_appliances(self.hass, self._get_entry()) if not f.existing
        ]
        if user_input is not None:
            chosen = next(
                (f for f in found if f.energy == user_input["appliance"]), None
            )
            self._suggested = chosen.data() if chosen else {}
            return await self.async_step_details()
        return self.async_show_form(
            step_id="pick",
            data_schema=vol.Schema(
                {
                    vol.Required("appliance", default=found[0].energy): SelectSelector(
                        SelectSelectorConfig(
                            options=[
                                SelectOptionDict(
                                    value=f.energy, label=f"{f.name} ({f.energy})"
                                )
                                for f in found
                            ]
                            + [SelectOptionDict(value=MANUAL, label="Something else")],
                            mode=SelectSelectorMode.LIST,
                            # Translates "Something else"; the found ones keep
                            # their labels.
                            translation_key="appliance",
                        )
                    )
                }
            ),
        )

    async def async_step_details(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        if user_input is not None:
            return self.async_create_entry(title=user_input[CONF_NAME], data=user_input)
        return self.async_show_form(
            step_id="details",
            data_schema=self.add_suggested_values_to_schema(
                APPLIANCE_SCHEMA, self._suggested or {}
            ),
        )

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> SubentryFlowResult:
        subentry = self._get_reconfigure_subentry()
        if user_input is not None:
            return self.async_update_and_abort(
                self._get_entry(),
                subentry,
                title=user_input[CONF_NAME],
                data=user_input,
            )
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(
                APPLIANCE_SCHEMA, dict(subentry.data)
            ),
        )


class InsightsOptionsFlow(OptionsFlow):
    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            chosen = user_input.get(COMPARISONS) or {}
            single = chosen.get(COMPARE_STRING)
            if single and single in (chosen.get(COMPARE_AGAINST) or []):
                errors["base"] = "compared_with_itself"
            else:
                # What discovery filled and the appliances refused aren't on
                # the form: kept, so a cleared field stays cleared.
                kept = {
                    k: v
                    for k, v in self.config_entry.options.items()
                    if k in (CONF_DISCOVERED, CONF_REJECTED_APPLIANCES)
                }
                return self.async_create_entry(data={**user_input, **kept})
        entry = self.config_entry
        # Only what discovery hasn't filled before: one the user cleared isn't
        # suggested again.
        done = set(entry.options.get(CONF_DISCOVERED) or [])
        found = {
            k: v for k, v in suggestions(self.hass, entry).items() if k not in done
        }
        shown = {**found, **entry.options}
        sites = shown.get(CONF_SOLCAST_SITES) or []
        strings = [n for n in STRINGS if shown.get(string_power_key(n))]
        roof_choices = [
            SelectOptionDict(
                value=r["name"],
                label=(
                    f"{r['name']} (facing {r['facing']}, "
                    f"{r['tilt']:.0f}° tilt, {r['kwp']:g} kWp)"
                ),
            )
            for r in roofs(self.hass, sites)
        ]
        fields: dict[Any, Any] = {
            vol.Optional(string_power_key(n)): _sensor(SensorDeviceClass.POWER)
            for n in STRINGS
        }
        for n in strings:
            fields[vol.Optional(string_panels_key(n))] = _number(1, 200, 1, "panels")
            fields[vol.Optional(string_panel_w_key(n))] = _number(50, 1000, 1, "W")
            if roof_choices:
                fields[vol.Optional(string_roof_key(n))] = SelectSelector(
                    SelectSelectorConfig(
                        options=roof_choices, mode=SelectSelectorMode.DROPDOWN
                    )
                )
        if len(strings) >= 2:
            pick = [SelectOptionDict(value=str(n), label=f"PV{n}") for n in strings]
            fields[vol.Optional(COMPARISONS)] = section(
                vol.Schema(
                    {
                        vol.Optional(COMPARE_STRING): SelectSelector(
                            SelectSelectorConfig(
                                options=pick, mode=SelectSelectorMode.DROPDOWN
                            )
                        ),
                        vol.Optional(COMPARE_AGAINST): SelectSelector(
                            SelectSelectorConfig(
                                options=pick,
                                multiple=True,
                                mode=SelectSelectorMode.LIST,
                            )
                        ),
                        vol.Optional(COMPARE_NAME): TextSelector(),
                        vol.Optional(MATCHED_STRINGS): SelectSelector(
                            SelectSelectorConfig(
                                options=pick,
                                multiple=True,
                                mode=SelectSelectorMode.LIST,
                            )
                        ),
                    }
                ),
                {"collapsed": False},
            )
        schema = OPTIONS_SCHEMA.extend(fields)
        return self.async_show_form(
            step_id="init",
            errors=errors,
            data_schema=self.add_suggested_values_to_schema(
                schema, {**found, **entry.options}
            ),
            description_placeholders={"solcast_kwp": _array_size(self.hass, sites)},
        )
