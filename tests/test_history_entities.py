"""The History page's period and day, as the integration's own entities."""

from __future__ import annotations

from datetime import date, timedelta

from homeassistant.core import HomeAssistant, State
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import mock_restore_cache
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from tests.common import set_states, setup_entry
from tests.test_dashboard import config_of

def state(home: HomeAssistant, entity_id: str) -> State:
    found = home.states.get(entity_id)
    assert found is not None
    return found


PERIOD = "select.solar_energy_insights_history_period"
DAY = "date.solar_energy_insights_history_day"


async def test_the_period_and_day_are_there_from_the_start(home: HomeAssistant) -> None:
    set_states(home)
    await setup_entry(home)

    assert state(home, PERIOD).state == "Day"
    assert state(home, PERIOD).attributes["options"] == [
        "Day",
        "Week",
        "Month",
        "Year",
    ]
    assert state(home, DAY).state == dt_util.now().date().isoformat()


async def test_they_are_kept_through_a_restart(home: HomeAssistant) -> None:
    before = (dt_util.now().date() - timedelta(days=40)).isoformat()
    mock_restore_cache(home, [State(PERIOD, "Month"), State(DAY, before)])
    set_states(home)
    await setup_entry(home)

    assert state(home, PERIOD).state == "Month"
    assert state(home, DAY).state == before


async def test_a_day_after_today_is_today(home: HomeAssistant) -> None:
    set_states(home)
    await setup_entry(home)
    later = dt_util.now().date() + timedelta(days=5)

    await home.services.async_call(
        "date",
        "set_value",
        {"entity_id": DAY, "date": later.isoformat()},
        blocking=True,
    )
    await home.services.async_call(
        "select",
        "select_option",
        {"entity_id": PERIOD, "option": "Week"},
        blocking=True,
    )

    assert date.fromisoformat(state(home, DAY).state) == dt_util.now().date()
    assert state(home, PERIOD).state == "Week"


async def test_the_cards_get_their_ids(
    home: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    set_states(home)
    await setup_entry(home)

    history = (await config_of(home, hass_ws_client))["history"]

    assert history == {"period": PERIOD, "day": DAY}
