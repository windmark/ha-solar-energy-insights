# Solar Energy Insights

> [!NOTE]
> This integration was vibe coded. It's just a fun side project of
> mine to formalize and share my solar tiles and logic.

[![HACS Custom](https://img.shields.io/badge/HACS-Custom-41BDF5?style=flat-square&logo=homeassistantcommunitystore&logoColor=white)](https://hacs.xyz/docs/faq/custom_repositories)
[![Home Assistant](https://img.shields.io/badge/Home%20Assistant-2026.9.0%2B-18BCF2?style=flat-square&logo=homeassistant&logoColor=white)](https://www.home-assistant.io/)
[![Status](https://img.shields.io/badge/status-alpha-orange?style=flat-square)](#)
[![Validate](https://img.shields.io/github/actions/workflow/status/windmark/ha-solar-energy-insights/validate.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=validate)](https://github.com/windmark/ha-solar-energy-insights/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/github/license/windmark/ha-solar-energy-insights?style=flat-square&color=lightgrey)](LICENSE)

> **Alpha.** Built for an EcoFlow PowerOcean read through
> [EF-PowerOcean-TcpModbus](https://github.com/MaxGrmm/EF-PowerOcean-TcpModbus), with Solcast.
> Other batteries may work, but aren't tested.

A Home Assistant integration that turns battery and solar numbers into answers:
will the battery last the night, when to run the dishwasher, and how far to
trust the forecast.

<table>
<tr>
<td><img src="docs/images/now.png" width="260" alt="Solar now: the day at a glance"></td>
<td><img src="docs/images/until-sunrise.png" width="260" alt="Until sunrise: will the battery last"></td>
<td><img src="docs/images/appliances.png" width="260" alt="Appliances: when to start them"></td>
</tr>
<tr>
<td><img src="docs/images/forecast-trust.png" width="260" alt="Can I trust the forecast?"></td>
<td><img src="docs/images/scenario-lab.png" width="260" alt="Scenario lab: a bigger battery or a heat pump"></td>
<td><img src="docs/images/level.png" width="260" alt="Solar level, quest and last week"></td>
</tr>
</table>

## What it does

- **Tonight.** Replays your last 14 real nights from the battery as it is now:
  does it last, when does the grid take over, and how much the evening may use.
- **Today.** When the battery will be full, and the best window for heavy loads.
- **The forecast.** Freezes Solcast at 18:00, 21:00, 06:00 and 12:00 and scores
  each against what came, so you know how far to trust it when you decide.
  On grey spells, when Solcast keeps expecting more than the panels make, the
  last two days' miss lowers this morning's forecast and tomorrow's, while that
  beats Solcast on past days. Once the panels make enough to tell, their last
  hour takes over for the rest of today.
- **Strings.** Energy and yield per kWp for each string, adding up to the
  solar counter.
- **Appliances.** When to start the dishwasher on spare sun, and what it leaves
  of the battery tonight, learned from its energy counter.
- **Achievements** (optional). Levels, streaks, records and badges. Badges
  climb ladders of better days, seasonal ones are played against last season,
  and quests follow how you do.

It learns from your own history, and only keeps what a backtest shows predicts
better. Everything is a sensor, so it works in automations too.

## Installation

### Via HACS (recommended)

[![Open your Home Assistant instance and open the repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=windmark&repository=ha-solar-energy-insights&category=integration)

Or add it from within HACS:

1. Open **HACS** in Home Assistant
2. Open the menu (⋮) › **Custom repositories**
3. Add `https://github.com/windmark/ha-solar-energy-insights` with type **Integration**
4. Search for **Solar Energy Insights**, open it and click **Download**
5. Restart Home Assistant

### Manual

1. Download the repository
2. Copy the `custom_components/solar_energy_insights` folder to your HA `config/custom_components/` directory
3. Restart Home Assistant

### Setup

[![Open your Home Assistant instance and start setting up Solar Energy Insights.](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=solar_energy_insights)

Or **Settings › Devices & services › Add integration › Solar Energy Insights**.

1. Pick your inverter's device, and whether to use Solcast and achievements.
   A supported inverter (EcoFlow PowerOcean through EF-PowerOcean-TcpModbus) fills
   in its sensors, and Solcast's are found where it names them.
2. Only what wasn't found is asked for next: with a PowerOcean, usually nothing.
   For another inverter, pick its battery, capacity and house energy sensors.

Without Solcast, the battery, history and string cards work; what is forecast
isn't shown. Turn it on or off later with **Reconfigure**.

The settings are a menu of pages: prices, battery, sun and forecast, strings and
roofs, features, and the energy counters. A field left empty turns off what it is
for.

Requires Home Assistant 2026.9, the recorder, Solcast PV Forecast and
[EF-PowerOcean-TcpModbus](https://github.com/MaxGrmm/EF-PowerOcean-TcpModbus).

## Cards

The cards ship with the integration. Open a dashboard, choose
**Edit dashboard › Add card** and search for **Solar**: each card previews with
your own data and has its settings in the visual editor.

| Card                                           | Answers                                                   |
| ---------------------------------------------- | --------------------------------------------------------- |
| Solar at a glance                              | Now, tonight and the next day, in one row                 |
| Solar now                                      | How does today look, from the battery to tonight?         |
| Power                                          | The last and next hours: battery, solar, forecast, house  |
| Solar today                                    | Today's solar so far, per string, per hour, and the week  |
| Until sunrise                                  | Will the battery last the night, and with the dishwasher? |
| Best time to run                               | When should I start my appliances today?                  |
| Appliances                                     | Both of the above in one card                             |
| Can I trust the forecast?                      | How far off is Solcast, usually?                          |
| Scenario lab                                   | Would a bigger battery or a heat pump pay?                |
| Would a bigger battery pay?                    | Each size and offer, replayed over your real hours        |
| Battery over time                              | Cycles and round trip, month by month                     |
| Roof check                                     | Whether every string is alive and keeps its voltage       |
| Solar recap, New solar recap                   | Weeks, months and years told in slides                    |
| Solar moments, level, streaks, records, badges | Achievements, if turned on                                |
| Today's energy                                 | Where the house's power came from, and the solar's        |
| Solar pages                                    | Buttons between a dashboard's pages                       |
| Solar chart                                    | Any statistic over time, as lines, areas or bars          |
| Energy flow                                    | Where the energy came from and went to, as a Sankey       |

[Every card, its settings and its YAML](docs/cards.md).

Add your appliances under the integration (**Add appliance** on its page), with
their energy counters: the cards show them, and each gets sensors for
automations. For cards of your own, `sensor.solar_energy_insights_summary` has
each row's headline and details as attributes.

## More

- [The cards: what each shows, its settings and YAML](docs/cards.md)
- [Entities, options and actions](docs/reference.md)
- [How achievements work](docs/achievements.md)

Something looks wrong? Download the diagnostics from the integration's page
and attach them to an issue.
