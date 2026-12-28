"""What an inverter's fault codes mean for the battery, the night and the sun.

The codes are EcoFlow PowerOcean's, as EF-PowerOcean-TcpModbus names them. Each
one shows on the tile it touches, in a few words. Some are no fault at all: a
module reporting that it is on, or the low power mode of every empty night.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum


class Where(StrEnum):
    """The tile a fault shows on."""

    BATTERY = "battery"
    NIGHT = "night"
    SOLAR = "solar"


@dataclass(frozen=True, slots=True)
class Fault:
    text: str
    where: Where
    tone: str = "bad"


# The inverter can't reach the battery: also for an hour or two every morning
# after an empty night, until the sun wakes it.
NO_ANSWER = 521
SWITCHED_OFF = 583
OFF_GRID = (100, 700)

# The most serious first.
FAULTS: dict[int, Fault] = {
    100: Fault("Power outage", Where.NIGHT),
    700: Fault("Running off the grid", Where.NIGHT, "warn"),
    145: Fault("Grid relay overcurrent", Where.NIGHT),
    149: Fault("Backup port overloaded", Where.NIGHT),
    101: Fault("Grid voltage too low", Where.NIGHT, "warn"),
    102: Fault("Grid voltage too high", Where.NIGHT, "warn"),
    105: Fault("Grid frequency too low", Where.NIGHT, "warn"),
    140: Fault("Grid voltage jumped", Where.NIGHT, "warn"),
    139: Fault("Grid voltage flickers", Where.NIGHT, "warn"),
    156: Fault("Reconnecting to the grid", Where.NIGHT, "warn"),
    SWITCHED_OFF: Fault("Battery switched off", Where.BATTERY),
    NO_ANSWER: Fault("Battery not responding", Where.BATTERY),
    256: Fault("Battery too cold", Where.BATTERY, "warn"),
    80: Fault("String 3 overcurrent", Where.SOLAR),
    75: Fault("String 1 voltage too low", Where.SOLAR, "warn"),
    128: Fault("Inverter overvoltage", Where.SOLAR),
    163: Fault("12 V supply fault", Where.SOLAR),
    532: Fault("12 V supply fault", Where.SOLAR),
}
# Named, but news rather than trouble: a module came on, or the battery sleeps.
NEWS = frozenset({179, 203, 702, 703})


def codes_in(text: str | None) -> frozenset[int]:
    """The codes in a sensor's state, such as "521, 702"."""
    return frozenset(int(code) for code in re.findall(r"\d+", text or ""))


def faults_of(codes: frozenset[int]) -> tuple[Fault, ...]:
    """What is wrong, the most serious first, each said once."""
    return tuple(dict.fromkeys(f for code, f in FAULTS.items() if code in codes))
