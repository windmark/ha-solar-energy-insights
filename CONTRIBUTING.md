# Contributing

## Setup

The project and CI use Python 3.14. [`uv`](https://docs.astral.sh/uv/) is recommended:

```shell
uv venv --python 3.14
uv pip install -r requirements-development.txt
uv run pre-commit install
```

## Checks

```shell
uv run pytest -n auto
uv run mypy
uv run pre-commit run --all-files
```

The Home Assistant tests run against a real Home Assistant and recorder from [pytest-homeassistant-custom-component](https://github.com/MatthewFlamm/pytest-homeassistant-custom-component); `tests/common.py` records past days into it.

## Releases

Note user-facing changes under the `Unreleased` heading in [CHANGELOG.md](CHANGELOG.md). Once `Validate` passes on `main`, the `Release` workflow publishes everything in `custom_components/` that changed since the last release: it bumps the minor version, moves the Unreleased section under a dated version heading, commits both to `main`, tags `v<version>` and attaches `solar_energy_insights.zip`, which HACS installs. The release description is that changelog section, followed by GitHub's generated notes.

For a patch or major release instead, set `version` in `manifest.json` to it in the pull request; a version that is not released yet is released as it is. The workflow can also be run by hand from the Actions tab.

## Architecture

- `core/` holds the logic as plain Python, with no Home Assistant imports:
  - `battery.py`: steps the battery through solar and load;
  - `forecast.py`: reads Solcast;
  - `nights.py`: lays recent days over the hours ahead;
  - `plan.py`: the answers;
  - `batch.py`: many battery runs at once, with numpy; `tests/core/test_engine.py` holds it to the original step-by-step loop in `tests/core/reference.py`;
  - `backtest.py`: replays recent evenings to score the night answer and learn the hidden load and heavy share;
  - `sky/`: corrections for the weather Solcast misses: fog that holds for days
    lowers the morning's forecast, then what the panels do takes over. The
    rest of the integration only learns a `Sky`, lets it observe the solar
    counter and passes the forecast through `Sky.apply`;
  - `estimate.py`: learns from past days how the last hours tell the next ones, for
    the sun and the house, and replays what it missed by for the likely range;
  - `faults.py`: what the inverter's fault codes mean, and which tile shows them;
  - `trials.py`: judges the signals on trial against what luck would give;
  - `live.py`: scores the plan's own saved answers;
  - and more beside them: the summary's wording, appliances, checkpoints, the scenario lab and the achievements.
- `memory.py`: the small store for what the recorder can't give back.
- `signals.py`: records the signals on trial and each update of today's forecast.
- `coordinator.py`: reads the states, re-reads the house's hourly use from the recorder once an hour, and recomputes the plan when the battery or the forecast changes.
- On top: the entities, the `simulate` action, the WebSocket command and the config flow.

Besides tests of single situations, `tests/core/test_invariants.py` checks properties that must hold across a grid of seasons, skies, houses, battery levels and times of day, and `tests/core/test_relations.py` checks how plans relate (more charge never hurts, nothing jumps at sunset or midnight). A new answer should get both kinds of test.

### Replaying a real moment

When the dashboard shows something that looks wrong, download diagnostics (Settings → Devices & services → Solar Energy Insights → ⋮ → Download diagnostics). The file holds everything the plan was made from: the battery, Solcast's forecast, the house's hourly use and the scored evenings.

1. Save it in `tests/fixtures/` under a name that says what looked wrong. From then on, `tests/test_replays.py` replays it and runs every check on it.
2. To pin down the fix, add a test that loads it with `tests/replay.py` and asserts what the answer should have been. The test fails first, then passes once the fix is in.

The file holds your energy data, entity ids, settings and time zone, and Home Assistant adds its own system information.

Keep it this size. A new input or model earns its place only by fixing a miss the current answers show. Tests state what the integration does (a cloudier day fills the battery later), not how.
