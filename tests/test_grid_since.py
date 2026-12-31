"""Since when the house has been on the grid tonight."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import patch

from freezegun.api import FrozenDateTimeFactory
from homeassistant.components.recorder.statistics import statistics_during_period
from homeassistant.core import HomeAssistant

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.core.live import stopped_at
from tests.common import DAY, local, recent, record_house, set_states, setup_entry
from tests.test_answers import evening_load

MODULE = "custom_components.solar_energy_insights.coordinator"
COUNTER = "sensor.battery_discharged"


def test_the_battery_stopped_when_it_last_gave_anything() -> None:
    at = datetime(2026, 12, 31, 4, 30, tzinfo=UTC)
    given = {at + timedelta(minutes=5 * k): 0.03 if k < 2 else 0.0 for k in range(9)}
    assert stopped_at(given) == at + timedelta(minutes=10)
    assert stopped_at({at: 0.0}) is None
    assert stopped_at({}) is None


async def test_the_plan_says_since_when(
    home: HomeAssistant, freezer: FrozenDateTimeFactory
) -> None:
    await record_house(home, recent(14), evening_load)
    freezer.move_to(local(DAY, 23, 30))
    empty = local(DAY, 22)

    def statistics(*args: Any) -> Any:
        if args[3] != {COUNTER}:
            return statistics_during_period(*args)
        return {
            COUNTER: [
                {"start": (empty - timedelta(minutes=m)).timestamp(), "change": 0.03}
                for m in (10, 5)
            ]
            + [{"start": empty.timestamp(), "change": 0.0}]
        }

    with patch(f"{MODULE}.statistics_during_period", statistics):
        set_states(home, soc=10, reserve=10)
        entry = await setup_entry(home, {const.CONF_BATTERY_DISCHARGED_ENERGY: COUNTER})
        assert entry.runtime_data.grid_since == empty

        # Charged again: no longer on the grid.
        set_states(home, soc=90, reserve=10)
        freezer.tick(timedelta(minutes=5))
        await entry.runtime_data.async_refresh()
        assert entry.runtime_data.grid_since is None
