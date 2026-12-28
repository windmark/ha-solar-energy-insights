"""The notification blueprint is one Home Assistant accepts, and makes a valid
automation once its inputs are filled in."""

from __future__ import annotations

import ast
from pathlib import Path
from unittest.mock import patch

from homeassistant.components.automation.config import async_validate_config_item
from homeassistant.components.blueprint.models import Blueprint, BlueprintInputs
from homeassistant.components.blueprint.schemas import BLUEPRINT_SCHEMA
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from homeassistant.util.yaml import load_yaml_dict

from custom_components.solar_energy_insights import const
from custom_components.solar_energy_insights.core.achievements import moments

BLUEPRINT = (
    Path(__file__).parent.parent
    / "blueprints/automation/solar_energy_insights/announce_achievements.yaml"
)


def blueprint() -> Blueprint:
    return Blueprint(
        load_yaml_dict(str(BLUEPRINT)),
        expected_domain="automation",
        schema=BLUEPRINT_SCHEMA,
    )


def test_the_blueprint_is_valid_and_listens_for_achievements() -> None:
    bp = blueprint()

    assert set(bp.inputs) == {"notify_device", "kinds", "recap_page"}
    assert bp.data["triggers"][0]["event_type"] == const.EVENT_ACHIEVEMENT


async def test_the_attention_blueprint_makes_a_valid_automation(
    hass: HomeAssistant,
) -> None:
    path = BLUEPRINT.with_name("tell_me_what_needs_attention.yaml")
    bp = Blueprint(
        load_yaml_dict(str(path)),
        expected_domain="automation",
        schema=BLUEPRINT_SCHEMA,
    )
    assert set(bp.inputs) == {"notify_device", "page"}
    assert bp.data["triggers"][0]["event_type"] == const.EVENT_ALERT
    assert await async_setup_component(hass, "automation", {})
    inputs = BlueprintInputs(
        bp,
        {
            "use_blueprint": {
                "path": f"solar_energy_insights/{path.name}",
                "input": {"notify_device": "abc123"},
            }
        },
    )
    inputs.validate()
    with patch(
        "homeassistant.components.device_automation.action.async_validate_action_config",
        side_effect=lambda _hass, config: config,
    ):
        config = await async_validate_config_item(
            hass, "attention", {"alias": "Attention", **inputs.async_substitute()}
        )
    assert config is not None


def announced_kinds() -> set[str]:
    """Every "kind" a moment in moments.py is made with."""
    tree = ast.parse(Path(moments.__file__).read_text())
    return {
        str(value.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Dict)
        for key, value in zip(node.keys, node.values, strict=True)
        if isinstance(key, ast.Constant)
        and key.value == "kind"
        and isinstance(value, ast.Constant)
    }


def test_it_offers_every_kind_the_integration_announces() -> None:
    options = blueprint().inputs["kinds"]["selector"]["select"]["options"]

    kinds = announced_kinds()
    assert "recap" in kinds
    assert {o["value"] for o in options} == kinds


async def test_filled_in_it_makes_a_valid_automation(hass: HomeAssistant) -> None:
    """Its trigger, condition and templates validate; the phone notification is
    the mobile app's own action, which needs the app's integration to check."""
    assert await async_setup_component(hass, "automation", {})
    inputs = BlueprintInputs(
        blueprint(),
        {
            "use_blueprint": {
                "path": "solar_energy_insights/announce_achievements.yaml",
                "input": {"notify_device": "abc123", "kinds": ["badge", "record"]},
            }
        },
    )
    inputs.validate()

    with patch(
        "homeassistant.components.device_automation.action.async_validate_action_config",
        side_effect=lambda _hass, config: config,
    ):
        config = await async_validate_config_item(
            hass, "test", inputs.async_substitute()
        )

    assert config is not None
    assert config.validation_status.name == "OK", config.validation_error
