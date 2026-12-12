"""Settings that are also entities: the prices and a battery offer.

Each is one of the integration's options, shown as a number entity so it can be
changed from a dashboard and its history is recorded. Changing one saves the
option without reloading the integration.
"""

from __future__ import annotations

from dataclasses import dataclass

from .const import (
    CONF_FEED_IN,
    CONF_FEED_IN_ENTITY,
    CONF_PRICE,
    CONF_PRICE_ENTITY,
    DEFAULT_FEED_IN_CT,
    DEFAULT_PRICE_CT,
)

CONF_OFFER_KWH = "battery_offer_kwh"
CONF_OFFER_PRICE = "battery_offer_price"
DEFAULT_OFFER_KWH = 5.0


@dataclass(frozen=True, slots=True)
class Setting:
    key: str  # the entity's key, also its translation key
    option: str
    default: float
    unit: str | None  # None: the home's currency
    low: float
    high: float
    step: float
    # A sensor chosen in the settings that takes its place: then not shown.
    instead: str | None = None


SETTINGS = (
    Setting(
        "electricity_price",
        CONF_PRICE,
        DEFAULT_PRICE_CT,
        "ct/kWh",
        0,
        200,
        0.01,
        CONF_PRICE_ENTITY,
    ),
    Setting(
        "feed_in_tariff",
        CONF_FEED_IN,
        DEFAULT_FEED_IN_CT,
        "ct/kWh",
        0,
        100,
        0.01,
        CONF_FEED_IN_ENTITY,
    ),
    Setting(
        "battery_offer_kwh", CONF_OFFER_KWH, DEFAULT_OFFER_KWH, "kWh", 0.5, 100, 0.5
    ),
    # 0: no price, so no payback is shown.
    Setting("battery_offer_price", CONF_OFFER_PRICE, 0.0, None, 0, 100000, 10),
)
