"""Diagnostics: the settings, how much history is in use, and the plan."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from homeassistant.core import HomeAssistant

from .coordinator import InsightsConfigEntry
from .core.nights import days_covered
from .serialize import backtest_dict, live_dict, plan_dict

if TYPE_CHECKING:
    from .coordinator import InsightsCoordinator


async def async_get_config_entry_diagnostics(
    _hass: HomeAssistant, entry: InsightsConfigEntry
) -> dict[str, Any]:
    coordinator = getattr(entry, "runtime_data", None)
    if coordinator is None:
        # Not set up (yet), such as while setup is retried: what is known.
        return {
            "entities": dict(entry.data),
            "options": dict(entry.options),
            "state": entry.state.value,
        }
    current = coordinator.plan
    return {
        "entities": dict(entry.data),
        "options": dict(entry.options),
        "days_of_history": days_covered(coordinator.use),
        # The plan's inputs, to replay this moment as a test (tests/replay.py).
        "replay": coordinator.snapshot(),
        "backtest": backtest_dict(coordinator.calibration),
        "corrected_readings": coordinator.corrected_readings,
        "heavy_share": coordinator.heavy_share,
        "array": _array(coordinator),
        # The level the battery is held at, giving nothing; None while it is not.
        "battery_held_pct": coordinator.held_pct,
        "battery_remembered": {
            key: coordinator.memory.memory.battery.get(key)
            for key in sorted(coordinator.remembered)
        },
        "achievements": None
        if not coordinator.achievements.enabled
        else {
            "days": len(coordinator.memory.memory.facts),
            "quests": len(coordinator.memory.memory.quests),
            "view": coordinator.achievements.view,
        },
        "memory": {
            "mornings": len(coordinator.memory.memory.forecasts),
            "night_answers": len(coordinator.memory.memory.nights),
        },
        "live": live_dict(coordinator.live_nights, coordinator.live_full),
        "forecast_correction": {
            "active": coordinator.correction.active,
            "days": coordinator.correction.days,
            "raw_error_kwh": coordinator.correction.raw_error_kwh,
            "corrected_error_kwh": coordinator.correction.corrected_error_kwh,
            "factors": [float(f) for f in coordinator.correction.factors],
        },
        "weather_correction": coordinator.sky.as_dict(),
        "price_source": coordinator.price_source,
        "feed_in_source": coordinator.feed_in_source,
        "plan": plan_dict(
            current, detail=False, prices=(coordinator.price, coordinator.feed_in)
        )
        if current is not None
        else None,
    }


def _array(coordinator: InsightsCoordinator) -> dict[str, Any]:
    """The array as read from Solcast's sites."""
    array = coordinator.array
    return {
        "kwp": array.kwp,
        "relative_yield": round(array.relative_yield, 3),
        "planes": [
            {"kwp": p.kwp, "compass": p.compass_deg, "tilt": p.tilt_deg}
            for p in array.planes
        ],
    }
