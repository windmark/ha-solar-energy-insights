"""The shipped scripts' tests, each run in Node: it prints "ok" when every check
holds. They run in Berlin's time zone, so the clock-change paths run in CI too."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

HERE = Path(__file__).parent

SCRIPTS = (
    # The achievement cards draw and take taps.
    "cards.mjs",
    # The zoomable charts open, load and keep their scale.
    "charts.mjs",
    # Panned back past the five-minute statistics, the hourly means still
    # draw and read.
    "chart_history.mjs",
    # The chart module (solar-chart.js) lays out, shares requests and draws.
    "graph.mjs",
    # The history is asked for two months at a time, the newest first, and
    # months that are over are kept in the browser.
    "loading.mjs",
    # Week, month and year helpers: nothing is fetched before the settings
    # arrive, periods add up their days, today uses five-minute statistics.
    "periods.mjs",
    # The release script picks the next version and moves the changelog's
    # Unreleased notes under it.
    "release.mjs",
    # Requests: a lost connection keeps the last answer, says what happened,
    # and retries; one that never answers gives up.
    "requests.mjs",
    # A page left open across a month's end reads the month again.
    "rollover.mjs",
    # The solar cards draw from a real morning's plan and summary.
    "solar_cards.mjs",
    # The cards that began as dashboard tiles draw from the settings alone,
    # and their optional settings add their parts.
    "tiles.mjs",
)

# Without Node the tests would skip, and CI would pass without running them.
needs_node = pytest.mark.skipif(
    shutil.which("node") is None and not os.environ.get("CI"),
    reason="needs Node.js",
)


@needs_node
@pytest.mark.parametrize("script", SCRIPTS)
def test_the_script_passes_its_checks(script: str) -> None:
    result = subprocess.run(
        ["node", str(HERE / script)],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env={**os.environ, "TZ": "Europe/Berlin"},
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"


def test_every_script_is_run() -> None:
    """A new .mjs test is listed here, or it would never run."""
    found = {p.name for p in HERE.glob("*.mjs")} - {"forms.mjs"}
    assert found == set(SCRIPTS)
