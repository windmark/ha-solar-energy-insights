# Cards

The integration ships its cards: there is nothing else to install. To add one,
open a dashboard, choose **Edit dashboard › Add card**, and search for
**Solar**. Each card previews with your own data in the picker and has its
settings in the visual editor; every setting is optional.

| Card                                                       | Answers                                                   |
| ---------------------------------------------------------- | --------------------------------------------------------- |
| [Solar at a glance](#solar-at-a-glance)                    | Now, tonight and the next day, in one row                 |
| [Solar now](#solar-now)                                    | How does today look, from the battery to tonight?         |
| [Power](#power)                                            | The last and next hours: battery, solar, forecast, house  |
| [Solar today](#solar-today)                                | Today's solar so far, per string, per hour, and the week  |
| [Until sunrise](#until-sunrise)                            | Will the battery last the night, and with the dishwasher? |
| [Best time to run](#best-time-to-run)                      | When should I start my appliances today?                  |
| [Appliances](#appliances)                                  | The two above in one card, today and tonight              |
| [Can I trust the forecast?](#can-i-trust-the-forecast)     | How far off is Solcast, usually?                          |
| [Scenario lab](#scenario-lab)                              | Would a bigger battery or a heat pump pay?                |
| [Would a bigger battery pay?](#would-a-bigger-battery-pay) | Each size and offer, replayed over your real hours        |
| [Battery over time](#battery-over-time)                    | Cycles and round trip, month by month                     |
| [Solar moments](#solar-moments)                            | What did I just achieve?                                  |
| [Roof check](#roof-check)                                  | Is every string alive and well?                           |
| [Solar recap](#solar-recap)                                | How did the week, month and year go?                      |
| [New solar recap](#new-solar-recap)                        | Is there a new one to look at?                            |
| [Solar level](#solar-level)                                | My level, today's score and quest                         |
| [Solar streaks](#solar-streaks)                            | How long have I kept it up?                               |
| [Solar records](#solar-records)                            | My best days                                              |
| [Solar badges](#solar-badges)                              | Which badges are within reach?                            |
| [Today's energy](#todays-energy)                           | Where the house's power came from, and the solar's        |
| [Solar pages](#solar-pages)                                | Buttons between a dashboard's pages                       |
| [Solar chart](#solar-chart)                                | Any statistic over time, as lines, areas or bars          |
| [Energy flow](#energy-flow)                                | Where the energy came from and went to, as a Sankey       |

The pictures are drawn from a recorded morning by `scripts/screenshots.py`.

## Solar at a glance

Three tiles that follow the battery through the day and fit one row on a phone:
the **battery**'s charge and when it fills (or how high it gets today);
**tonight**, the time it runs out and the grid after it, or how many recent
nights would last, or the spare at sunrise; and the **solar**, today's so far
against Solcast's forecast, or tomorrow's forecast in the evening. A thin bar
along each tile's bottom draws its number. The live power can sit under them.
Tap a tile to jump to the card that explains it.

**In the card editor**

- **The battery's power**: optional, for the live power; taken as positive
  while charging, unless told otherwise.
- **Show the live power under the tiles**
- **Tapping a tile**: jump to the card that explains it, or nothing.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-glance
battery_power: sensor.battery_power # optional
invert_battery: false
live: true
tap: jump # or none
```

</details>

## Solar now

<img src="images/now.png" width="380" alt="Solar now card">

The day at a glance, worded for the time of day: the battery, tonight, today or
tomorrow, heavy loads, surplus and last night, each with a headline and why.
Tap a row to jump to the card that explains it.

**In the card editor**

- **Rows**: which rows, in the order you pick them.
- **Show the time and today's own power**: the line at the top.
- **Tapping a row**: jump to the card that explains it, or nothing.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-now
rows: [battery, tonight, next_day, loads, surplus, last_night]
header: true
tap: jump # or none
```

</details>

## Power

The last and next 24 hours, or 4 with **8 h**: the battery's level and the plan
for it, solar and Solcast's forecast with its likely range, and the house. It
marks when the battery will be full and when the sun reaches the level set under
**Battery** in the settings. Tap the chart for a full-size one to pinch, zoom
and pan, over 8 hours, today, 48 hours or 7 days. The choice of 8 h or 48 h is
kept on the device.

Without a house power sensor the house is worked out from solar, grid and the
battery's power; with neither, it is left out. The footer shows the battery's
size, full cycles and round trip, and its temperature and modules if given.

**In the card editor**

- **The house's power**: empty to work it out.
- **The battery's power** and **positive while discharging**: for the house,
  and the popup's charging and discharging.
- **The battery's temperature** and **each module's level**: for the footer.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-power
house_power: sensor.inverter_house_power # optional
battery_power: sensor.inverter_battery_power # optional
invert_battery: false
battery_temperature: sensor.inverter_battery_temperature # optional
battery_modules: # optional
  - sensor.inverter_battery_1_soc
  - sensor.inverter_battery_2_soc
```

</details>

## Solar today

Today's solar so far, against yesterday at this time and against the forecast,
with the likely range, what is still to come and what the 06:00 forecast said.
Three views, kept on the device: **Strings** (each string's power today, the
total and the forecast, with each string's energy, share and yield per kWp),
**Hourly** (each string's energy per hour against the forecast's) and **Week**
(the next seven days from Solcast). Tap the chart for a zoomable one per string.

The hours shown follow the sun unless set. Solcast's forecast field follows
Solcast's own **Use forecast field** setting unless set.

**In the card editor**

- **First view**: until one is picked on the card.
- **Hours shown**: from-to, such as `7-17`, or **a sensor** with `start` and
  `end` attributes.
- **Solcast's forecast field**: estimate, low or high.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-solar-today
view: strings
hours: 7-17 # optional: from the sun
window_entity: sensor.solar_chart_window # optional
forecast_field: auto
```

</details>

## Until sunrise

<img src="images/until-sunrise.png" width="380" alt="Until sunrise card">

Your last nights replayed from the battery as it is now, for a typical night and
a heavy one: a tick and the kWh left above the reserve, or the time the grid
takes over. A row for each appliance shows what starting it tonight would leave.
Above them, each recent night as a line from tonight's battery, the typical and
heavy one drawn out with what they keep, red where one reached the reserve, and
sunset marked; under it, what a typical and a heavy night need. Once the battery
is at its reserve for the night, or is disconnected, one line takes their place:
what the grid gives until sunrise, and what it costs.

**In the card editor**

- **Columns**: typical night, heavy night, or both.
- **Show the recent nights as a chart**
- **Show the notes underneath**: the key, the appliances' figures and the
  nights that ran short.
- **Appliances you might start**: leave empty to use the
  [appliances added under the integration](#appliances-under-the-integration),
  or list some for this card only.
- **An appliance that may already be running**: an entity and its running
  state, so the card says it is already in the battery level.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-until-sunrise
columns: [typical, heavy]
chart: true
footnotes: true
appliances: # optional: empty uses the integration's appliances
  - name: Dishwasher
    icon: mdi:dishwasher
    kwh: 1.0 # typical per run
    hours: 2.5
running: # optional
  entity: sensor.washing_machine_operation_state
  state: run
  name: Washing machine
```

</details>

## Best time to run

<img src="images/best-time.png" width="380" alt="Best time to run card">

When spare sun is coming today, and the start that takes the most from it for
each appliance. Green is sun that would be exported with the battery full, and
so free; amber would charge the battery.

**In the card editor**

- **Show the chart of spare sun**
- **Appliances**: as for Until sunrise.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-best-time
chart: true
appliances: [] # empty: the integration's appliances
```

</details>

## Appliances

<img src="images/appliances.png" width="380" alt="Appliances card">

Best time to run and Until sunrise in one card, sharing one list of appliances,
with a Today / Tonight switch. It opens on today while the sun is up and on
tonight after sunset; a view picked by hand holds until that day or night is
over. The Now card's tonight row opens it on tonight.

**In the card editor**

- **Opens on**: today while the sun is up then tonight, always today, or always
  tonight.
- **Today: show the chart of spare sun**
- **Tonight: columns** and **Tonight: show the notes underneath**
- **Appliances** and **An appliance that may already be running**: as for
  Until sunrise.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-appliances
view: auto # or today, tonight
chart: true
columns: [typical, heavy]
footnotes: true
appliances: [] # empty: the integration's appliances
running: # optional, as for Until sunrise
```

</details>

### Appliances under the integration

Appliances are best added once, under the integration: **Settings › Devices &
services › Solar Energy Insights › Add appliance**. Every card without a list
of its own then shows them, and each gets a "Best start" sensor and a "Good time
to start" binary sensor for automations (the `start_appliance.yaml` blueprint
starts one when it is a good time).

Give an appliance its **energy counter**, such as its smart plug's. Its runs are
then learned from the counter, in place of the typical figures, and taken out of
the nights a run is added to, so tonight's run is not counted twice. Counters
that look like appliances are suggested when you add one, and under
**Settings › Repairs**.

## Can I trust the forecast?

<img src="images/forecast-trust.png" width="380" alt="Can I trust the forecast card">

Solcast's forecast is frozen at 18:00, 21:00, 06:00 and 12:00 and scored against
what came: how far off it usually is at each, which way it leans, and how often
the day stayed inside its range. Under them, what the integration learned about
Solcast on your roof, hour by hour, whether that correction is in use, and how
the signals on trial are doing.

**In the card editor**

- **Checkpoints**: which of the four to show.
- **Show what was learned about Solcast on your roof**
- **Show the notes underneath**: what waiting buys, and today's frozen figures.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-forecast-trust
checkpoints: ["18:00", "21:00", "06:00", "12:00"]
correction: true
footnotes: true
```

</details>

## Scenario lab

<img src="images/scenario-lab.png" width="380" alt="Scenario lab card">

A year in your house again, with a bigger battery or a heat pump, against the
house as it is: what you would have bought, exported and saved, and for a heat
pump its heat, its electricity, how much of it the roof covers, month by month,
and what it saves against gas. Needs the solar energy counter, and for a heat
pump an outdoor thermometer, in the integration's options.

The days the recorder doesn't have yet are filled from recorded days with a
similar sun, at the temperatures your outdoor thermometer measured then, or
moved to their season where it has none, so even half a year gives a year with
a winter in it. The header says how many days were recorded and how many filled;
filled months are drawn lighter.

Each slider shows its value as it moves, and the year is replayed when you let
go. What you set is kept, per dashboard and card, until **Back to the card's
settings**.

- **Heat loss**: the _effective_ one, as from a heating bill, with the sun's and
  the household's heat already in it. Under **Against gas, and from your gas
  bill**, enter a year's gas and the card works it out for the house as it is.
  An energy consultant's heat load ÷ (20 °C − the design temperature) is higher,
  as it leaves those out; scale it by your bill.
- **Heating limit**: the daily mean temperature from which the house needs no
  heating, about 15 °C for an older house and 12–13 °C once well insulated.
- **Hot water**: about 2 kWh of heat a day per person.
- **The heat pump itself**: the flow temperature on the coldest day, its size
  (above it, a heating rod adds the rest), the COP at A2/W35 from its datasheet,
  and whether it heats the hot water in the sunniest hours.

See [the scenario action](reference.md#actions) for how the year is filled and
the heat pump modelled.

**In the card editor**

- **Extra battery to start from**, **Heat loss to start from** (0: no heat
  pump), **Heating limit**, **Hot water heat per day**, **Flow temperature on
  the coldest day**, **Heat pump size** and **COP at A2/W35**: where the sliders
  start. With [House Fingerprint](https://github.com/windmark/house-fingerprint)
  installed and no flow temperature set here, it starts from the measured one.
- **The coldest day the heating is designed for**: −12 °C by default.
- **Heat the hot water in the sunniest hours**
- **Gas price per kWh** and **Gas standing charge**: to compare with gas.
- **Battery price per kWh**: for the payback.
- **Show the saving for each battery size**: with extra battery, a curve of what
  each size from 1 to 20 kWh would save on its own, and what the next step adds.
  With a price, a dashed line shows what each size must save to pay for itself
  in 15 years.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-scenario-lab
extra_battery_kwh: 5
heat_loss_w_per_k: 150 # 0: no heat pump
heating_limit_c: 12.5
hot_water_kwh_per_day: 8
design_flow_c: 45
design_outdoor_c: -12
heat_pump_kw: 7 # optional, 0: always enough
rated_cop: 4.5 # optional, 0: an average heat pump
hot_water_at_noon: true
gas_price: 0.11 # optional
gas_standing_charge: 150 # optional
battery_price_per_kwh: 400 # optional
battery_curve: true
```

</details>

## Would a bigger battery pay?

A virtual extra battery on top of yours, replayed over your real hourly import
and export since the start: it charges only from what you exported and gives
only into what you bought, so your own battery stays as it was. For each offer:
a year's saving, the payback, the last 30 days and the saving so far. Under them
the most any battery could save, a curve of a year's saving by size with what
each offer must save to pay back in 15 years, the chosen size month by month,
the last 30 days it would have helped, and a data check against the History
page's days.

With no settings it judges the integration's battery offer (the Battery offer
size and price entities, changed from a dashboard), once and twice; set your own
offers to compare several.
The months not lived yet come from a typical year if given (PVGIS, say), else
the months lived are scaled to a year. Prices come from the integration's
settings.

**In the card editor**

- **Offers**: each with `kwh` and `price`, as numbers or entities such as the
  integration's offer entities; `modules: 2` for two of one. Empty: the
  integration's offer. Tapping an offer whose
  price is an entity opens it.
- **The size to judge**: kWh or an entity; the first offer if empty.
- **The extra battery's lowest level** and **its most power**: 5 % and 5 kW by
  default.
- **A typical year's solar**: 12 monthly kWh.
- **Use the hours from**: a date, else all recorded.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-battery-upgrade
offers: # optional
  - kwh: 5
    price: 1700
  - kwh: number.solar_energy_insights_battery_offer_size
    price: number.solar_energy_insights_battery_offer_price
  - kwh: number.solar_energy_insights_battery_offer_size
    price: number.solar_energy_insights_battery_offer_price
    modules: 2
highlight: number.solar_energy_insights_battery_offer_size # optional
min_soc: 5
max_kw: 5
typical_kwh: [446, 653, 1074, 1461, 1667, 1810, 1828, 1570, 1172, 800, 470, 407] # optional
since: "2026-05-08" # optional
```

</details>

## Battery over time

Full cycles over the last 12 whole months and per month, the round trip
(discharged ÷ charged) per month, and the last three months' round trip against
the same months a year earlier, where ageing would show. Needs the battery's
charged and discharged counters, and its capacity for the cycles.

```yaml
type: custom:solar-energy-insights-battery-over-time
```

## Solar moments

<img src="images/moments.png" width="380" alt="Solar moments card">

What was just achieved (a level, a badge tier, a record, a quest met), each with a line on why, from when it happened until a day later.
Several at once, or one after another, each keep their own time. With nothing
new the card hides itself, so put it at the top of a view.

**In the card editor**

- **Show each for**: hours, 24 by default.
- **At most, before "+ more"**
- **Tap opens**: a dashboard path, such as your achievements view.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-moments
hours: 24
max: 3
navigation_path: solar-achievements # optional
```

</details>

## Roof check

<img src="images/roof.png" width="380" alt="Roof check card">

Whether every string is alive and keeps its voltage. Strings of the same panels
on the same roof see the same sky, so the ratio of their voltages hardly moves.
When a panel section fails, one string's voltage steps away from its usual value
and stays there: the dot leaves the green part. Needs each string's power;
their voltages for the rest.

Four things raise an alert, each with what to do about it:

- a string without voltage while the others work
- a string at least 2 % below its usual voltage on three bright days in a row
- a battery the inverter hasn't reached for an hour, with sun to wake it
- high grid voltage that stopped the inverter on two days or more in a month and
  cost at least 1 kWh

Each is told once, also under **Settings → Repairs**, and goes away by itself.
The **Needs attention** sensor is on meanwhile. For a notification, use the
[Tell me what needs attention](../blueprints/automation/solar_energy_insights/tell_me_what_needs_attention.yaml)
blueprint.

**In the card editor**

- **Show each string**
- **Hide it while all is well**

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-roof
strings: true
only_trouble: false
```

</details>

## Solar recap

<img src="images/recap.png" width="380" alt="Solar recap card">

A week, a month or a year told in a few slides, one thing on each: how much sun,
the best and the darkest day, what it was worth, how good the forecast was, one
tip. A slide with nothing to say is left out.

With each string's power and voltage set, it also tells of shade by hour and
month, power past the panels' rating at a cloud's edge, and what the heat took.
**Worth a look** holds the time against your own usual and names what drifted:
a string's voltage, what the battery gives back, the house's use at night, the
inverter's heat and the forecast.
Next, Back or a swipe goes through
them, and earlier recaps wait under it, with this month and this year so far.
Needs achievements switched on, which keep the days it is told from.

Give it a page of its own. `?recap=2026-12` after the page's address opens that
one, so a notification can lead straight to it: the
[announcement blueprint](achievements.md) does so with its **Recap page** set.

**In the card editor**

- **Opens with**: the newest month or year, or this one so far.
- **Show earlier recaps under it**
- **"Details" on … opens**: the pages with your own cards, for the "See the
  details" link on each kind of slide.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-recap
show: newest # or year, month
archive: true
page_solar: /my-dashboard/solar # optional, as are the others
page_history: /my-dashboard/history
page_forecast: /my-dashboard/forecast
page_health: /my-dashboard/health
page_achievements: /my-dashboard/achievements
```

</details>

## New solar recap

<img src="images/new-recap.png" width="380" alt="New solar recap card">

For the top of your solar page: last week in one look, or a new month or year to
open, for a few days after it got ready at 9 in the morning. Hidden otherwise,
and once you put it away with the cross.

**In the card editor**

- **The page with the Solar recap card**: where a tap goes.
- **Show each for**: days, 4 by default.
- **Show last week's too**

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-new-recap
navigation_path: /my-dashboard/recap
days: 4
weeks: true
```

</details>

## Solar level

<img src="images/level.png" width="380" alt="Solar level card">

Your level and rank, today's score and what makes it up, and today's quest.
[How achievements work](achievements.md).

**In the card editor**

- **Show the quest**
- **Show yesterday and last week**

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-level
quest: true
recap: true
```

</details>

## Solar streaks

<img src="images/streaks.png" width="380" alt="Solar streaks card">

Your streaks, with the shields that absorb a break the weather caused. No
settings.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-streaks
```

</details>

## Solar records

<img src="images/records.png" width="380" alt="Solar records card">

Your best days, all time and this season, and how today compares with the
record and with the same day last year. It ends with the last week against the
same week a year ago.

**In the card editor**

- **The last week against a year ago**: off hides that comparison.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-records
year_ago: true
```

</details>

## Solar badges

<img src="images/badges.png" width="380" alt="Solar badges card">

This season's badges first, each racing its last season with a tick where that
one ended, then badges within reach with what their next tier asks ("Silver · 5
days at 65 %"), any time, later in the year and complete. Tap one for each
tier's step, the seasons it was played and what follows it.

**In the card editor**

- **Sections**: which, in the order you pick them.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-badges
sections: [this_season, within_reach, any_time, later, complete]
```

</details>

## Today's energy

Where the house's power came from (solar, the battery, the grid) and where the
solar power went (the house, the battery, the grid), as two bars one above the
other, with autarky and self-use beside the title. Read from the counters in
the integration's settings; without the battery's counters the house's own
power is one share.

In the morning, until `night_until` (09:00 by default), the house's bar covers
the night since last sunset instead: the evening before midnight faded, a line at
midnight, then the night so far, each with its total. `night_until: 0` keeps it
to today.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-energy
title: Today's energy # optional
shares: true
night_until: 9 # hour; 0 for today only
```

</details>

## Solar pages

A row of buttons between a dashboard's pages, the one open marked. It wraps onto
a second line rather than scrolling sideways. A path without a leading slash is
a page of the same dashboard.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-pages
pages:
  - name: Overview
    path: solar
  - name: History
    path: solar-history
  - name: Energy
    path: /energy # another dashboard
```

</details>

## Solar chart

Lines, areas and bars over time from the recorder's long-term statistics, so any
sensor with a state class works, or from a function of your own. It draws at
the card's own width with text at its real size, so it reads the same on a
phone and a wide screen; a tap or hover reads every series at that moment, and
the legend hides and shows series. Charts on a page that ask for the same time
share one request, closed periods are kept rather than fetched again, and a
chart below the fold waits until it comes near. Raw history is fetched once and
then only what is new. What a chart showed is kept on the device, so a page
opened again draws at once, with a small ring in the corner until the recorder
answers.

Three ready-made charts come from the integration's settings, with no series
to write:

| `preset`  | What it shows                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `power`   | The last and next 24 hours: solar, the house, the battery level and the plan for it, and Solcast's forecast if it is set up.              |
| `strings` | Each string's power today; `per_kwp: true` divides by its size, so strings of different sizes compare.                                    |
| `battery` | The last 12 months: charged above the line, discharged below, with the round trip and full cycles under it. Needs the battery's counters. |

Any other option written next to a preset changes it, for example
`span: 8h` or `height: 300`.

```yaml
type: custom:solar-energy-insights-chart
preset: power
```

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-chart
title: Yesterday
span: 1d # how long: 30min, 24h, 7d, 2w, 1mo, 1y
start: day # from the start of the hour, day, week, month or year…
offset: -1d # …moved by this; without start, the chart ends now
height: 220
axes:
  left: { unit: kW, min: 0, max: ~6 } # ~6: at least 6, more if needed
  right: { unit: kWh, decimals: 1 }
series:
  - entity: sensor.solar_power
    name: Solar
    type: area # line, area or bar
    show_value: true # the latest value next to the title
    unit: kW
  - entity: sensor.solar_energy
    name: Made
    type: bar # bars count the change per hour, day or month
    axis: right
    stack: energy # bars with the same stack go on top of each other
  - name: Price
    type: bar
    entity: sensor.epex_spot_price
    align: start # the points mark where each hour starts
    thresholds: [{ below: 0, color: "#ff5c5c" }]
    data: |
      return entity.attributes.data.map((e) =>
        [new Date(e.start_time).getTime(), e.price_per_kwh * 100]);
```

</details>

| Option                                             | What it does                                                                                                                                                                                                            |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `span`, `start`, `offset`                          | The time shown, as above. Calendar units follow your time zone and summer time.                                                                                                                                         |
| `period`                                           | `5minute`, `hour`, `day`, `week` or `month`; by default from the span and type.                                                                                                                                         |
| `height`, `font_size`                              | The plot's height and its labels' size, in pixels.                                                                                                                                                                      |
| `axes.left`, `axes.right`                          | `unit`, `min`, `max` (a number, or `~n` for at least n), `decimals`, `show`.                                                                                                                                            |
| `legend`, `tooltip`, `now`                         | `false` hides the legend, the tap readout or the line at the current time.                                                                                                                                              |
| `update_interval`                                  | How often series from a function are asked again, and history series topped up; 5 minutes by default.                                                                                                                   |
| `empty`                                            | The words shown when there is nothing to draw; "Nothing recorded for this time yet." by default.                                                                                                                        |
| series `stat`                                      | `mean`, `min`, `max` or `change`; `change` for bars, `mean` for the rest.                                                                                                                                               |
| series `source`                                    | `statistics` (the default) or `history`: every recorded state, shown as 5-minute means that take each new state as it comes. Older than the recorder keeps states, it shows statistics.                                 |
| series `aggregate`                                 | For `source: history`: the span each point is the mean of, `5min` by default, or `raw` for every state as steps.                                                                                                        |
| series `entity` as a list                          | Adds the entities up, e.g. two strings as one roof.                                                                                                                                                                     |
| series `units`                                     | What power and energy are shown in: `{ power: W }`; kW and kWh by default.                                                                                                                                              |
| series `color`, `width`, `dash`, `fill`, `opacity` | How it's drawn; `dash` as in SVG, `"4 4"`.                                                                                                                                                                              |
| series `scale`                                     | Multiplies every value: `-1` to draw use below the line, `1000` for watts.                                                                                                                                              |
| series `data`                                      | A function body given `hass`, `start`, `end`, `entity` and `ctx`, returning `[[time, value], …]`. It may `await`, and `ctx` has `SolarPeriod` and `SolarDash`.                                                          |
| series `align`, `bucket`                           | Where a function's points sit in their bar: `start`, `end` or the middle; and how long a bar is (`hour`, `day`, `week`, `month` or milliseconds), for series with a single point.                                       |
| series `hidden`, `legend`                          | Start hidden, or leave it out of the legend.                                                                                                                                                                            |
| series `tooltip`                                   | `false` leaves the series out of the tap readout.                                                                                                                                                                       |
| series `unit`, `decimals`                          | How the series reads in the tap readout.                                                                                                                                                                                |
| series `step`                                      | Draw in steps, each value held until the next; on by default for `source: history` with `aggregate: raw`.                                                                                                               |
| series `period`                                    | This series' own `period`, instead of the chart's.                                                                                                                                                                      |
| series `thresholds`                                | Bar colours by value: `[{ below: 0, color: red }, { above: 5, color: green }]`.                                                                                                                                         |
| series `show`                                      | `false` leaves the series out, for templates that switch series.                                                                                                                                                        |
| `rows`                                             | A function body given `hass`, `start`, `end` and `ctx`, returning rows `[{ t, … }]`; series then take a `field` of them. One request feeds many series.                                                                 |
| series `field`                                     | The row key a series draws; a band takes two, `[low, high]`.                                                                                                                                                            |
| series type `band`                                 | The area between a low and a high line, like a usual range; `data` returns `[time, low, high]`.                                                                                                                         |
| series `group`                                     | Series with the same group share one legend entry and show and hide together.                                                                                                                                           |
| `tap`, `tap_hint`                                  | A function body given `hass`, `t`, `row` and `ctx`, run on a mouse click, or from the readout's button after a tap; `ctx.open("Day", "2026-11-04")` opens that period on the History page. `tap_hint` names the button. |
| `note`                                             | A function body given `hass` and `series` (points by name), returning a line of text shown under the chart.                                                                                                             |

Theme variables `--sei-chart-axis`, `--sei-chart-grid`, `--sei-chart-now` and
`--sei-chart-tip` change its colours. The chart is its own script,
`solar-chart.js`, with its parts on `window.SolarGraph`: `core` lays out and
draws without a page, and `data` asks the recorder for every chart at once.
`data.keep(key, { every, scope, el }, fetch)` gives a tile of your own the same
behaviour as the charts: the last answer at once (from the device on a new
visit), a new one when due, and the last one kept when a read fails;
`core.spinner()` draws the ring and `core.buckets()` the 5-minute means.
For at-a-glance tiles of your own, `core.coverage` and `core.coverageSvg` draw
what the home ran on hour by hour, `core.calendarSvg` a calendar of days, and
`core.heatSvg` an hour-by-week heatmap.

## Energy flow

Where the energy came from and went to, as a Sankey: solar and grid on the left,
the battery in the middle, home and what was sold on the right, so solar →
battery → home reads left to right once. Each band is as thick as its kWh; tap
one for its share. Above it, how self-sufficient the home was and how much of the
solar was kept rather than sold.

Under the diagram, the battery's figures: what went in and came out; the least
of its charge that was certainly sun (each hour, charging beyond what was
bought); and, when either is over 0.2 kWh, what it held from before the period
and what is left at its end. Those two count from the lowest the battery was in
between, from its stored energy's hourly statistics (or its state of charge and
capacity). They show only when known to 0.1 kWh and when they add up with what
was charged and discharged. `layout: sides` shows the battery on both sides
instead, as before.

By default it follows the History page's day, week, month or year
(the integration's History period and History day entities). Periods
are split day by day and added up, so a sunny day doesn't hide a dark one.
Export counts as solar before battery, and charging as solar before grid.

<details>
<summary>YAML</summary>

```yaml
type: custom:solar-energy-insights-flow
title: Energy flow
height: 220
# Optional: totals of your own instead of the History page's period.
# A function body given hass and ctx, returning { y, i, e, bc, bd }
# (solar, grid import, export, battery charged, discharged) or a list. Home
# is what they leave, so an `h` is not needed.
# data: return { y: 12, i: 2, e: 4, bc: 3, bd: 2 }
# when: Today
```

</details>

| Option            | What it does                                                                |
| ----------------- | --------------------------------------------------------------------------- |
| `title`, `height` | The heading and the diagram's height in pixels.                             |
| `stats`           | `false` hides self-sufficiency and solar kept.                              |
| `layout`          | `through` (the default): the battery in the middle. `sides`: on both sides. |
| `colors`          | `solar`, `grid`, `battery`, `house`.                                        |
| `data`, `when`    | Totals from a function instead of the History page, and their label.        |

## Tints and scenes

Every card here takes a `tint`, a background colour, and a `scene`, a small
picture along its bottom edge drawn in shades of that tint: `day`, `dusk`,
`night`, `morning`, `home`, `money`, `trophy`, `battery` or `climate`. A scene
without a tint brings its own. For a page's first card, so it says at a glance
what the page is about:

```yaml
type: custom:solar-energy-insights-level
scene: trophy
```

Dashboard tiles of your own can draw the same: `SolarDash.scene(kind, { tint,
height })` returns the picture as SVG and `SolarDash.tint(kind)` its colour.

## Colours

The cards follow your theme, light or dark. To change the status colours, see
[Card colours](reference.md#card-colours).

## Building your own

`sensor.solar_energy_insights_summary` holds what the Now card shows: `rows`,
each with a `label`, `main` (the headline), `detail` (up to two clauses), a
`tone` (`good`, `warn`, `bad`, `neutral`) and an `icon`. A Markdown card:

```yaml
type: markdown
content: >
  {% for row in state_attr('sensor.solar_energy_insights_summary', 'rows') %}
  **{{ row.label }}:** {{ row.main }}{% if row.detail %} · {{ row.detail | join(' · ') }}{% endif %}

  {% endfor %}
```

A card of your own can be a target for the Now card's taps: put
`SolarDash.jumpMark(key)` in it, with `battery`, `sunrise`, `today` or
`forecast`. Before scrolling, the tap sends a `sei-jump` event on `window` with
the key in `detail.key`, so a card with views can open the one the row is about.

The other sensors are in the [reference](reference.md). For everything the
cards draw, the `solar_energy_insights/plan` WebSocket command returns the full
plan.

### History by week, month and year

The shipped script also provides `window.SolarPeriod`, for button-card and
chart cards on a history page. The page's period and day are the integration's own
entities: History period (`select.solar_energy_insights_history_period`: `Day`,
`Week`, `Month`, `Year`) and History day (`date.solar_energy_insights_history_day`),
kept across restarts; `SolarPeriod.PERIOD_ENTITY` and `SolarPeriod.DAY_ENTITY` give
their ids as they are now. `SolarPeriod.view(hass, states, this)` returns the
selected period's totals with the previous period and the same period last year;
`SolarPeriod.series(hass, key)` and `SolarPeriod.profile(hass, key, opts)` feed
a chart's `data`: the profile is the period's typical day, per hour, for any key
with hours (`y`, `h`, `i`, `e`, `bc`, `bd`, strings) or `direct` (solar the home
used the hour it was made); `opts.stat` `lo` or `hi` gives the usual range, and
`opts.back: 1` the same period a year earlier. Pass a typical year, kWh per month, with
`SolarPeriod.setTypical([...])` to compare a year with it. To value days in €, pass the
price entities (ct/kWh) with `SolarPeriod.setPrices({ buy, sell, buyDefault,
sellDefault })`: each day then carries `v` (€ saved), `va` (not bought), `ve` (fed
in) and `vb` (spent) at that day's price. Prices come from the entity's long-term
statistics, else its recorded history, which the recorder keeps only for its purge
window.

### Zoomable charts and tap readouts

The shipped script also provides `window.SolarChart`, for charts that open over the
whole screen from any card. `SolarChart.open(spec)` takes the series and the
ranges; everything is read from the recorder's statistics, so no entity is built in:

```js
SolarChart.open({
  title: "Power",
  ranges: [
    { label: "8 h", last: "4h", ahead: "4h" }, // around now
    { label: "Day", day: true }, // the anchor's day
    { label: "Week", days: 7 }, // 7 days up to the end of the anchor's day
    { label: "Year", months: 12 }, // 12 months up to the end of its month
  ],
  anchor: "date.solar_energy_insights_history_day", // optional: the day the ranges count from
  axes: { left: { unit: "kW" }, right: { min: 0, max: 100, unit: "%" } },
  series: [
    { name: "Solar", color: "#f5b83d", type: "area", stat: "sensor.solar_power" },
    { name: "Battery", color: "#8be36a", axis: "right", stat: "sensor.battery_soc" },
  ],
});
```

A series reads a statistic (`stat`, its `mean` by default), sums and subtracts
others (`calc: { add: [keys], sub: [keys] }`) or returns its own points
(`data: (ctx) => [[t, v], …]`, a band `[[t, lo, hi], …]`). Types are `line`,
`area`, `band` and `bar`; bars read the statistic's `change` per hour, day or month,
stack by `stack`, and with `kind: "mean", integrate: true` turn a power into its
energy. A range sets the view it opens on: the chart loads the history around it,
so you can pan past it, and its y axis fits everything loaded, so it holds still
while you pan. A tap places a marker that reads every series; `fmt(v, at)` words a
series' reading (`at(key)` reads another one), and `link: { label, run }` adds an
action for the marker's time. `SolarChart.tapped(ev)` tells a tap from the end of a
scroll, for chart libraries that report taps on `touchend`.

`SolarChart.tips(card)` makes any element with a `data-tip` (HTML) show it on a tap,
or on hover with a mouse; sliding a finger along a row of them reads each one.
Elements with `data-tap` or `data-more-info` keep their own action.
