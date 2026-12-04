"""The chart module (solar-chart.js) on its own, run in Node."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_the_chart_module_lays_out_shares_requests_and_draws() -> None:
    script = Path(__file__).parent / "graph.mjs"
    result = subprocess.run(
        ["node", str(script)], capture_output=True, text=True, timeout=60, check=False
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"
