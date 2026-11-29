"""The zoomable charts and tap readouts in the integration's script, run in Node."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_the_charts_open_load_and_keep_their_scale() -> None:
    script = Path(__file__).parent / "charts.mjs"
    result = subprocess.run(
        ["node", str(script)], capture_output=True, text=True, timeout=60, check=False
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"
