"""WebSocket command for cards: the plan with every night and the battery curve."""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.update_coordinator import UpdateFailed
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .core.plan import night
from .core.scenario import string_worth
from .dashboard import dashboard_config
from .recaps import Recaps
from .scenario_lab import string_worth_dict
from .serialize import backtest_dict, iso, live_dict, night_dict, plan_dict
from .services import MIN_SCENARIO_DAYS, coordinator_for, extra_load


@callback
def async_setup_websocket(hass: HomeAssistant) -> None:
    websocket_api.async_register_command(hass, ws_plan)
    websocket_api.async_register_command(hass, ws_backtest)
    websocket_api.async_register_command(hass, ws_achievements)
    websocket_api.async_register_command(hass, ws_roof)
    websocket_api.async_register_command(hass, ws_recaps)
    websocket_api.async_register_command(hass, ws_recap)
    websocket_api.async_register_command(hass, ws_config)
    websocket_api.async_register_command(hass, ws_string_worth)
    websocket_api.async_register_command(hass, ws_tonight)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/plan"})
@callback
def ws_plan(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    current = coordinator.plan
    connection.send_result(
        msg["id"],
        {
            **plan_dict(current, prices=(coordinator.price, coordinator.feed_in)),
            "grid_since": iso(coordinator.grid_since),
        }
        if current is not None
        else None,
    )


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/backtest"})
@callback
def ws_backtest(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Every scored evening, what the recent evenings taught, and how the plan's
    own answers did: for drawing how the plan has done."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    result = backtest_dict(coordinator.calibration) or {}
    result["live"] = live_dict(coordinator.live_nights, coordinator.live_full)
    result["evenings"] = [
        {"day": e.day.isoformat(), "start_soc": e.start_soc, "lowest_soc": e.lowest_soc}
        for e in coordinator.evenings
    ]
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/achievements"})
@callback
def ws_achievements(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The whole trophy room: score, level, rank, streaks, records, badges,
    quests and monthly recaps."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    if not coordinator.achievements.enabled:
        connection.send_error(
            msg["id"], "disabled", "Achievements are off in the options"
        )
        return
    connection.send_result(msg["id"], coordinator.achievements.view)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/roof"})
@callback
def ws_roof(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Each string's health, and what needs attention."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    connection.send_result(msg["id"], coordinator.roof.as_dict())


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/recaps"})
@callback
def ws_recaps(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Every week, month and year that can be told, the newest first, each with
    when it got ready."""
    if (recaps := _recaps(hass, connection, msg)) is not None:
        connection.send_result(msg["id"], {"recaps": recaps.listed()})


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/recap", vol.Required("key"): str}
)
@websocket_api.async_response
async def ws_recap(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The slides of one recap: a week (2026-W52), a month (2026-12) or a year
    (2026). One still running is told as far as it has come."""
    if (recaps := _recaps(hass, connection, msg)) is None:
        return
    told = await recaps.async_tell(msg["key"])
    if told is None:
        connection.send_error(msg["id"], "not_found", "Nothing is known of that time")
        return
    connection.send_result(msg["id"], told)


def _recaps(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> Recaps | None:
    """The recaps, or None with the reason sent."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return None
    if not coordinator.achievements.enabled:
        connection.send_error(
            msg["id"], "disabled", "Achievements are off in the options"
        )
        return None
    return coordinator.recaps


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/config"})
@websocket_api.async_response
async def ws_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """What a dashboard needs about this home: the configured counters, the
    first day of history, PowerOcean's strings with their sizes, and the saved
    morning forecasts."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    connection.send_result(msg["id"], await dashboard_config(coordinator))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/string_worth",
        vol.Required("string"): vol.All(int, vol.Range(min=1, max=3)),
    }
)
@websocket_api.async_response
async def ws_string_worth(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """The recorded year replayed with and without one string: what it made,
    what the grid would have given and taken without it, and the meters to
    check the replay against."""
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    lab = coordinator.scenario_lab
    if lab.solar is None:
        connection.send_error(
            msg["id"], "needs_solar_counter", "Set the solar energy counter first"
        )
        return
    try:
        battery = coordinator.battery(as_reported=True)
    except UpdateFailed as err:
        connection.send_error(msg["id"], "not_ready", str(err))
        return
    hours = [h for h in await lab.async_hours() if h.strings]
    if len(hours) < MIN_SCENARIO_DAYS * 24:
        connection.send_error(
            msg["id"],
            "too_little_history",
            "Needs a week of string readings",
        )
        return
    result = await hass.async_add_executor_job(
        string_worth,
        hours,
        battery,
        msg["string"],
        coordinator.price,
        coordinator.feed_in,
        coordinator.export_cap_kw(),
    )
    connection.send_result(msg["id"], string_worth_dict(result))


APPLIANCE_SCHEMA = vol.Schema(
    {
        vol.Required("kwh"): vol.All(vol.Coerce(float), vol.Range(min=0, max=100)),
        vol.Required("hours"): vol.All(vol.Coerce(float), vol.Range(min=0.1, max=24)),
        vol.Optional("energy"): cv.entity_id,
    }
)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/tonight",
        vol.Required("appliances"): vol.All([APPLIANCE_SCHEMA], vol.Length(max=10)),
    }
)
@callback
def ws_tonight(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Tonight as usual, with each appliance started now, and with all of them.

    Every row is replayed from the same moment and battery. An appliance
    started now doesn't run again tonight, so its past runs come out of the
    nights it is replayed against; the others keep running as they usually do.
    """
    try:
        coordinator = coordinator_for(hass)
    except ServiceValidationError:
        connection.send_error(
            msg["id"], "not_loaded", "Solar Energy Insights is not loaded"
        )
        return
    now = dt_util.utcnow()
    apps = msg["appliances"]

    def row(started: list[dict[str, Any]]) -> dict[str, Any] | None:
        extra = (
            extra_load(
                now,
                sum(a["kwh"] for a in started),
                max(a["hours"] for a in started),
            )
            if started
            else None
        )
        result = night(
            coordinator.inputs(
                extra, now, [a["energy"] for a in started if a.get("energy")]
            )
        )
        return None if result is None else night_dict(result)

    try:
        result = {
            "at": now.isoformat(),
            "as_usual": row([]),
            "each": [row([a]) for a in apps],
            "all": row(apps) if len(apps) > 1 else None,
        }
    except UpdateFailed as err:
        connection.send_error(msg["id"], "not_ready", str(err))
        return
    connection.send_result(msg["id"], result)
