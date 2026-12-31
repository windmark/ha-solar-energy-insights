# Changelog

## Unreleased

## [0.83.0] - 2026-12-31

- Internal changes only.

## [0.82.0] - 2026-12-31

- Internal changes only.

## [0.81.0] - 2026-12-31

- Internal changes only.

## [0.80.0] - 2026-12-29

- Internal changes only.

## [0.79.0] - 2026-12-28

- Internal changes only.

## [0.78.0] - 2026-12-28

- Internal changes only.

## [0.77.0] - 2026-12-28

- Internal changes only.

## [0.76.0] - 2026-12-28

- Internal changes only.

## [0.75.0] - 2026-12-28

- Internal changes only.

## [0.74.0] - 2026-12-28

- Internal changes only.

## [0.73.0] - 2026-12-28

### Added

- Inverter fault codes: a setting filled in for EcoFlow PowerOcean (Active Fault Codes). Every
  code the integration names shows on the tile it touches, such as "Power outage", "Battery too
  cold" or "String 3 overcurrent", and as a Fault row. Modules coming on and the low power mode
  of an empty night stay quiet.
- The missing answer of a battery waking up in the morning (521) counts as sleep, until four hours
  after sunrise.

## [0.72.0] - 2026-12-28

### Added

- Battery connected: a setting for the sensor that says whether the inverter reaches the battery,
  filled in for EcoFlow PowerOcean (BMS Connected). Off at the reserve, the tile says the battery
  is asleep. Off above it, it says "Disconnected", and tonight counts on nothing from it.
- A battery whose level can't be read says "No live reading", unless it sleeps at its reserve.

## [0.71.0] - 2026-12-28

### Changed

- Solar at a glance: the battery tile no longer repeats its number in the evening. It says what
  is left to use, or that the reserve is reached.
- By day it is as sure as the plan: "May fill" or "May reach 36% today" where that isn't certain,
  "Full, free power until 14:50", and the level by sunset once charging is over. So is the
  Tomorrow tile.
- A battery held at a charge limit says "At the 80% limit" instead of "Full now".

## [0.70.0] - 2026-12-28

### Fixed

- In the evening, tomorrow's peak no longer counts the level the battery has now.

## [0.69.0] - 2026-12-28

### Added

- Battery: how sure an answer is. "No more charging today" is said only when fewer than one in
  five past days went on charging from here; in between it is "May charge a bit more" or "May
  fill", with the likely range.
- Battery full at: the chance to fill, and the likely range of the highest level and at sunset.
- A signal on trial is used once it has clearly beaten chance over a month or more. How each one
  does is in diagnostics.

### Changed

- One estimate for the rest of the day, for every tile. It follows what the panels and the house
  did in the last hours, up as well as down, with weights learned from your own past days. It
  takes over from the fixed rules after two weeks of history.
- The likely range comes from how far the estimate was off on past days at the same hour, instead
  of Solcast's cloudy case.

### Fixed

- A restart no longer forgets what the panels and the battery did in the last hours.

## [0.68.0] - 2026-12-28

### Added

- Signals on trial: who is home, your weather entities' cloud cover and the entities you choose
  under Sun and forecast are recorded once an hour, with every update of today's forecast, to
  find out whether they explain what the estimate misses.

### Fixed

- Battery: says "Charging now" while the battery charges, instead of "No more charging today"
  when no more was expected.
- The battery's size no longer halves for a night while one of its modules sleeps.
- Past nights are judged by the reserve they had, not by today's.

## [0.67.0] - 2026-12-27

### Fixed

- At a glance showed "attr is not defined" instead of its tiles in the evening.

## [0.66.0] - 2026-12-26

### Fixed

- At a glance and the Daytime card count today up to now, like the other cards, instead of
  only the finished hours.
- The Power chart, and today's forecast in History, draw the same forecast as Solar today.
- The battery's reason says the sun is compared with the forecast "so far".

## [0.65.0] - 2026-12-26

### Fixed

- Solar forecast today, and its likely range, are what was made so far plus what is still to
  come. A dull morning no longer counts as if it had been sunny.
- At a glance: Solar today goes by the same forecast instead of Solcast's.

## [0.64.0] - 2026-12-25

### Changed

- The solar forecast is steadier: the last two days' miss only ever lowers it, instead of
  also raising it after good days, and it no longer switches on and off from day to day.
- Once the panels make enough to tell, their last hour alone corrects the rest of today.
- Solar today: the forecast shows its likely range, and "so far", the chart and the week use
  the same forecast as the headline.
- Can I trust the forecast: shows how much following the last days cuts Solcast's miss.

### Removed

- The per-hour correction to Solcast, and `factors_by_hour` on the Solcast correction gain
  sensor.

## [0.63.0] - 2026-12-24

- Internal changes only.

## [0.62.0] - 2026-12-24

### Added

- Scenario lab: the flow temperature starts from the one that [House Fingerprint](https://github.com/windmark/house-fingerprint) measured, if it is installed.

### Changed

- Scenario lab: the flow temperature goes up to 70 °C.

## [0.61.0] - 2026-12-20

### Fixed

- A history refresh that overlapped another could return before last night's results were in.

## [0.60.0] - 2026-12-20

### Added

- Today's energy shows the night since last sunset until 09:00, split at midnight into the
  evening and the night so far. `night_until` sets the hour; 0 turns it off.

## [0.59.0] - 2026-12-19

### Changed

- A tap on a chart shows its readout with a button that opens the day or month, instead of
  waiting for a second tap on the same bar.
- Would a bigger battery pay: a tap on a month's bar or a day's square shows its figures under
  it; they were only in tooltips, which a phone doesn't show.
- Records and Level say what their marks mean on the card: the tick for the same day last
  year, and the quest level next to its dots.

## [0.58.0] - 2026-12-15

### Changed

- An appliance with its own counter that has already run today is no longer expected to
  run again tonight as it usually does. Each past night is asked the same: a day that had
  also run it by this hour keeps its later runs, as the second runs they were, so a second
  dishwasher or wash still comes as often as it used to. The evenings the plan learns from
  are replayed the same way.

## [0.57.0] - 2026-12-15

### Fixed

- The typical and heavy night no longer jump by hours when a nearby night takes the middle
  rank. The time the grid is needed, the kWh left and the grid energy are each ranked on
  their own across the replayed nights, so more load never moves the time later.

### Changed

- Until sunrise: the rows read "As usual", "Dishwasher now" and "All now" instead of "House
  only" and "+ Dishwasher". Each row starts its appliance now instead of when it usually
  runs, so a row can rightly come out better than as usual when it moves an evening run into
  the sun. All rows come from one replay of the same moment, in one request.

## [0.56.0] - 2026-12-12

### Fixed

- The zoomable popups of Power and Solar today showed today's power a thousand times too
  small for sensors in W.

## [0.55.0] - 2026-12-12

### Changed

- While a price or feed-in sensor is chosen in the settings, the integration's own
  Electricity price or Feed-in tariff entity isn't there, so no unused number is shown.

## [0.54.0] - 2026-12-12

### Added

- The prices and a battery offer are entities of the integration (Electricity price,
  Feed-in tariff, Battery offer size and price), to change from a dashboard without
  helpers. The History page prices each day from their history, and Would a bigger
  battery pay? judges the offer when the card has none of its own.

### Fixed

- A price entity in a currency per kWh is no longer read as cents on the History page.

## [0.53.0] - 2026-12-12

### Added

- Four cards that began as dashboard tiles, in full: Power (the last and next hours,
  with a zoomable popup), Solar today (so far against yesterday and the forecast, per
  string, per hour and the week), Would a bigger battery pay? (offers replayed over
  your real hours) and Battery over time (cycles and round trip per month). Anything
  specific to one home is an optional card setting.
- Until sunrise's chart marks sunset and the reserve, says what the typical and heavy
  night keep, and what each needs.
- The settings the cards read include the prices.

## [0.52.0] - 2026-12-11

### Added

- Ready-made charts: `preset: power`, `strings` or `battery` on the Solar chart builds it
  from the integration's settings, with no series to write.
- Until sunrise draws the recent nights replayed from tonight's battery as a chart.
- Can I trust the forecast? shows what was learned about Solcast on your roof, hour by
  hour, and whether that correction is in use.
- The Scenario lab shows what each size of extra battery would save, and what the next
  step adds. The scenario action returns it with `battery_curve: true`.

## [0.51.0] - 2026-12-11

### Changed

- Setup asks for the inverter's device, and whether to use Solcast and achievements;
  a supported inverter fills in its sensors, and only what is missing is asked next.
  Inverters are supported through profiles, so others can be added.
- Solcast is optional. Without it the forecast isn't shown; Reconfigure turns it on or
  off.
- The settings are a menu of pages instead of one long form: prices, battery, sun and
  forecast, strings and roofs, features, and counters. A page saves only its own
  settings.
- The History cards' period and day are the integration's own entities (History period
  and History day), so no helpers have to be made by hand.

## [0.50.0] - 2026-12-11

### Changed

- The Energy flow card puts the battery in the middle, so solar → battery → home reads
  left to right. Under it: what went in and out, the least of the charge that was
  certainly sun, and what the battery held from before and kept. `layout: sides` keeps
  the battery on both sides.

### Added

- Battery stored energy, an optional setting for what the Energy flow card says the
  battery carried in and kept. EF-PowerOcean-TcpModbus's Battery Remaining Energy is
  filled in.

## [0.49.0] - 2026-12-11

### Added

- Cards draw at once when a page opens again: what they showed last is kept on the
  device and shown while the recorder answers, with a small ring in the corner. A failed
  refresh keeps what is shown. Tiles of your own can do the same with
  `SolarGraph.data.keep`.

### Changed

- Charts of raw history show 5-minute means by default, as the inverter's own app does.
  `aggregate: raw` gives every state again.

## [0.48.0] - 2026-12-11

### Fixed

- The Today's energy card is up to date. It reads daily counters, which start again at
  midnight, live: before, it added up hourly statistics and missed the hour in progress.
  New optional settings take these counters; EF-PowerOcean-TcpModbus's are filled in.

## [0.47.0] - 2026-12-10

### Fixed

- A battery that ran down to 0 % stays at 0 % when the reserve is raised afterwards, such
  as to let it charge but not discharge. Before, it read as sitting at the new reserve.

## [0.46.0] - 2026-12-09

### Added

- A Solar forecast today sensor: Solcast with this roof's corrections, as the plan uses
  it, with what is still to come, tomorrow, Solcast's own figures and why they differ.

## [0.45.0] - 2026-12-09

### Added

- A nowcast for the rest of today: when the last hour made under 70 % of its forecast,
  such as under fog that holds, the rest of today is lowered by that share, easing back
  over six hours. It only ever lowers, and stands down while output is held at the
  feed-in cap.

## [0.44.0] - 2026-12-09

### Added

- A weather correction on top of the per-hour one: on grey spells, such as fog under
  an inversion, today's and tomorrow's forecast follow the last two days' miss. Each
  lead time is learned and judged on past mornings, and used only where it cuts the
  error by at least 10 %. Diagnostics show it under `weather_correction`.

## [0.43.0] - 2026-12-05

### Fixed

- The zoomable chart (`SolarChart.open`) draws and reads the hourly history behind the last ten days' five-minute statistics, and a history read that never answers no longer leaves it loading for good.

## [0.42.0] - 2026-12-05

### Fixed

- Two live history charts on the same sensor with different spans no longer take each other's data away.
- A step line (a sensor holding its value) goes on to now, or to the end of a past window, and a tap there reads it.
- Change bars over several counters add up hour by hour, instead of counting a missing hour's previous value again.
- Scrolling the page over a chart no longer opens a bar; with `tooltip: false` a tap opens at once.
- A readout opened by a tap stays through a live chart's repaints.
- A history series that falls back to statistics is drawn as a line, not as steps half a bucket off.
- Seconds before midnight, a live chart that starts at the day no longer loads again on every new state.
- Bars outside the window no longer stretch a chart's scale.
- The energy flow card keeps a tapped flow through its refresh, and doesn't refresh in the background.
- `show: false` no longer shifts the other series' default names and colours; spans of 0 or less are refused.

### Changed

- `SolarGraph.core.bucketMs`, `SolarGraph.data.forget`, `forgetHistory` and `within` are gone; nothing used them.

### Fixed

- A page left open across a month's end reads the month again, so its last days are whole.
- In a week, month or year in progress, "compared with last week" and "last year" count the matching day only up to the same time of day, instead of a whole day against today so far.
- A failed price read keeps the prices already known instead of valuing past days at the current price for half an hour.
- The typical day no longer stamps two hours at 03:30 on the day the clocks go forward.

### Changed

- `SolarChart.stats` is no longer exported; nothing used it.

## [0.41.0] - 2026-12-05

### Fixed

- Two Until sunrise or Appliances cards with different appliances no longer ask for simulations without end, and each shows its own.
- Cards removed from the page (previews, editors, cards rebuilt after saving) are no longer kept and redrawn in the background.
- "% own power today" and "today X kWh" on the Now card follow the day instead of keeping the first reading, and no card shows yesterday's totals after midnight.
- A request or the settings that never answer give up after a while and are asked again, instead of leaving a card "Reading…" for the session; the settings are also read again every ten minutes, so new appliance runs and options reach an open page.
- A failed scenario replay is tried again instead of showing the error for an hour.
- West of UTC, quest days, recap months and record dates no longer show a day or a month early.
- Until sunrise no longer shows "2 h 60 min".
- Cards find the integration's sensors when they have been renamed.
- `SolarDash.stringHours` rejects when the strings' statistics can't be read, instead of giving zero for every string.

### Changed

- `SolarDash.monthDays` and `monthDaysSync` read the same day rows as the period cards. `SolarDash.own(key)` gives one of the integration's entities as it is named now, and `SolarDash.todayHours(hass)` today's hours.

## [0.40.0] - 2026-12-05

### Fixed

- Saving the options no longer brings back discovered sensors you cleared, nor appliance suggestions you rejected.
- "House used X kWh more than usual" compares with the usual use of the most recent days.
- A charge limit held for more than a day and then lowered still counts as the day's limit.
- Forecast checkpoints are judged only on days the solar counter recorded in full, so a missed day or a counter glitch no longer reads as a day without sun or a huge one.
- The "full at" score no longer gets one day wrong where the five-minute statistics start.
- String energy history rebuilt after setting the solar counter no longer gets a spike or a negative hour.
- Renamed string sensors keep working: the yield sensor and the dashboard find them by their unique id. The dashboard settings (`solar_energy_insights/config`) also list the integration's own entities as they are named now (`own`).
- Reconfiguring checks the Solcast forecast sensors, as setting up does.
- Diagnostics can be downloaded while setup is being retried.
- Removing the integration also removes each string's backfill record and its repairs.
- Free power is announced when it starts, not again on each restart or reload during it.
- The options show Solcast's array size instead of filling it in, so Solcast's later changes still count.
- Sensors an option no longer asks for (feed-in cap, achievements, a string) are removed instead of staying unavailable.

## [0.39.0] - 2026-12-05

### Fixed

- The monthly recap is announced once a month closes; it never was.
- Days older than the last few keep what they were built with, such as the exact time the battery filled, instead of being rebuilt every day with today's settings.
- Photo finish can be earned: the spare is measured above the 1 % a night needs to count as lasted.
- An update that rebuilds the achievements keeps the saved forecasts and answers older than 90 days, and days older than 400.
- A record that moves back to an older day after a rebuild is no longer announced as new.
- A counter added later fills in its whole history, without announcing every badge and record it brings at once.
- Last night's results (grid-free night quest, streak, night badges) count the same morning instead of a day later.
- The oldest day the five-minute statistics keep no longer loses its full battery.
- A badge between tiers shows its rarity.
- "This season" in records is this year's season, and "yesterday: top X%" is only shown for yesterday.
- A fill-the-battery quest is met on the share of similar days its level aims at, counting days that never filled; one most days never reach is not set.
- A quest that can never be judged expires instead of staying open.
- A missing day breaks an off-grid week.
- A day with house hours missing can no longer be the thriftiest day.

## [0.38.0] - 2026-12-05

### Fixed

- On the nights the clocks change, the evening's budget counts the real hours until morning.
- A change that spans midnight is no longer blamed on Solcast, nor on a house counter that resets at midnight.
- Right after installing, the day ahead is planned on today's use so far instead of a house using nothing.
- A thermometer added recently no longer stops the scenario lab from filling the year for battery and string comparisons.
- Nights with a wallbox charging the car above 15 kWh an hour count in full instead of being dropped as a glitch.
- For two weeks after the clocks go back, the replayed night no longer doubles its 02:00 hour.

## [0.37.0] - 2026-12-05

### Fixed

- Solar charts keep their last data when a refresh fails, saying so under the chart, instead of replacing it with the error.
- Live charts fill in what they missed while off screen or in the background, break the line when a sensor is unavailable, and move on to the new day at midnight.
- Charts and tiles asking for the same history at the same moment share one request; a window still to come asks for nothing; long-running pages no longer keep days of history they don't show.
- Hour labels stay on whole hours on the days the clocks change, and hourly statistics start at the local hour.
- Bars from a single point keep their width (series `bucket`), and bands keep their high when aligned.
- The energy flow card keeps its diagram when a refresh fails, retries, says what it's waiting for after half a minute, and gives each flow's share of its own source.

## [0.36.0] - 2026-12-05

### Fixed

- Today's energy no longer stays at "Reading today's counters…": an empty answer is asked again within 15 seconds instead of kept for five minutes, and a request that never answers gives up after a minute.
- Requests from the charts and the day's statistics give up when the recorder doesn't answer, so cards ask again instead of waiting for good (`SolarDash.within`).

## [0.35.0] - 2026-12-05

### Added

- Solar charts take `rows` from one function for several series (`field`), a `band` type for a usual range, legend `group`s, a `tap` that opens a day or month on the History page (a click, or a second tap on the same bar), and a `note` under the chart.
- Drawing helpers for an at-a-glance tile: what the home ran on hour by hour, a calendar of days, and an hour-by-week heatmap (`SolarGraph.core`).
- `SolarPeriod.profile` gives the usual range, solar used directly and the same period a year earlier, and the hourly data now keeps export and battery charge and discharge.

## [0.34.0] - 2026-12-04

### Added

- An Energy flow card: where the energy came from and went to as a Sankey, with self-sufficiency and solar kept, for the History page's day, week, month or year. See [Energy flow](docs/cards.md#energy-flow).

## [0.33.0] - 2026-12-04

### Added

- Solar charts can draw raw history (`source: history`): every recorded state instead of 5-minute means, updated as each new state arrives. Series can add up several entities, and `SolarGraph.data.history` gives dashboard templates the same shared, topped-up history.

## [0.32.0] - 2026-12-04

### Added

- A Solar chart card: lines, areas and bars over time from the recorder's statistics or a function, drawn at the card's own width so it reads as well on a phone as on a desktop, with a readout on tap, a legend that hides series, two axes, stacked bars and colours below or above a threshold. Charts asking for the same time share one request, closed periods aren't fetched again, and charts off screen wait. It is its own script and replaces what dashboards used ApexCharts for. See [Solar chart](docs/cards.md#solar-chart).

## [0.31.0] - 2026-12-04

### Changed

- Solar at a glance follows the battery through the day: its charge and when it fills, the time it runs out tonight and the grid after it, and today's solar against the forecast. Each tile draws its number as a thin bar instead of a picture, which looked broken on wide screens. The house's power option is gone, as the Now tile is.

## [0.30.0] - 2026-12-03

### Added

- A Solar at a glance card: now, tonight and the next day as three tiles that fit one row on a phone, with the live power under them.
- A Today's energy card: where the house's power came from and where the solar power went, as two bars together.
- A Solar pages card: buttons between a dashboard's pages that wrap instead of scrolling sideways.
- Every card takes a `tint` and a `scene` for its bottom edge, and `SolarDash.scene` draws the same scenes for dashboard tiles.

### Fixed

- Today's energy on the Now card follows the day instead of the first hours read after the page opened.

## [0.29.0] - 2026-11-29

### Added

- `window.SolarChart` for dashboards: a chart that opens over the whole screen from any card, with range buttons, pinch and wheel zoom, panning past the range picked through the history around it, a y axis that holds still while you pan, and a marker that reads every series. It reads the recorder's statistics, so any entity can go in it. See [Building your own](docs/cards.md#zoomable-charts-and-tap-readouts).
- `SolarChart.tips(card)` shows an element's `data-tip` on a tap, for readouts that were only a hover title and so never showed on a phone.

## [0.28.0] - 2026-11-21

### Changed

- The scenario lab reads the outdoor thermometer for the whole year, also before the solar and the house's meter were set up. Filled days keep its own readings, and a day it measured cold borrows a cold day's sun, so the winter's heat comes from the winter that was, not an estimate from the summer.

## [0.27.0] - 2026-11-21

### Added

- The scenario lab fills the days the recorder doesn't have yet from recorded days with a similar sun, moved to their season, so half a year replays as a whole one with a winter in it. Before, it scaled the recorded days up, which for a summer and an autumn made a heat pump look less than half its size and twice as sunny.
- The scenario lab shows the heat pump's heat for rooms and hot water, its electricity, its seasonal performance factor and its share from the roof, month by month, and what it saves against gas (`gas_price`). A year's gas works out the house's heat loss as it is.
- The heat pump can be given a size (above it, a heating rod adds the rest), its datasheet COP at A2/W35, its flow temperature on the coldest day, and hot water heated in the sunniest hours.
- The battery shows its cycles a year.

### Changed

- The scenario lab's sliders show their value as they move, and what you set is kept across reloads, per dashboard and card.
- The heat pump's COP follows the published curve of real air-source heat pumps (Ruhnau et al. 2019) at the flow temperature the heating curve asks for, in place of a fixed line. Heating days are decided by the day's mean temperature, as degree days count them, and hot water is set at 8 kWh a day in the card unless changed.
- With both a bigger battery and a heat pump, each is priced on its own: the battery's payback no longer includes the heat pump's cost, and the heat pump's roof share no longer counts the bigger battery's.

## [0.26.0] - 2026-11-20

### Added

- Badges get harder as they climb: bronze asks what the badge asked before, and silver and gold ask for better days, not only more of them. Winter warrior wants one winter day at 80 % self-sufficient, then ten at 85 %, then thirty at 90 %.
- Seasonal badges are played in editions, one per season, against last year's. Earn one on clearly more days than last winter (a tenth more, and at least two days) and this winter earns a crown and 150 XP. A new `crown` announcement says so, and the blueprint offers it. Badges ranked against your own days show last season but earn no crown.
- Four badges unlock a harder one once complete: Perfect streak, Harvest moon, Winter legend and Oracle.
- New badges: Bluebird day, which compares a day with what a clear sky would have given; Sun sponge, which compares how much of the day's own sun the house used with other days like it; Wheel of the year; and a hidden one.
- Where Solcast's rooftop sites give the planes' directions, each day is compared with what a clear sky would have made, so a bright December day counts as much as a bright June one.
- The last seven days are compared with the same week a year ago (score, self-sufficiency, yield, grid-free nights and house use), and today's yield with the same day last year.
- Quests have a level, from 1 to 6. Each quest met makes the next ones a little harder and pay a little more; each one missed makes them easier. The quest shows its level, and the quest sensor has it as an attribute.

### Changed

- A day's self-sufficiency, and whether it was grid-free, now count from sunrise. The hours before belong to the night, which the night badges and streaks judge, so a night that ran the battery down no longer puts the day's quest or badges out of reach before the sun is up. The days kept are worked out again from the recorder, without announcing anything.
- The steady trickle an inverter draws from the grid while the battery carries the house no longer counts as grid use. It is learned from your own hours with plenty in the battery (at most 100 W), so a day with nothing else from the grid is 100 % self-sufficient and grid-free.
- The badges card shows this season's badges first, each racing its last season, and says what each badge's next tier asks. A tapped badge shows its ladder and its seasons. The records card chases the same day last year and ends with the last week against a year ago (`year_ago: false` hides it).
- Badge tiers are worked out again under the new rules, so some may move once. No badge got easier: bronze asks what it asked before. Nothing is announced for that.

## [0.25.0] - 2026-11-20

### Changed

- The cards preview with your own data in the dashboard's card picker. The moments card, which hides with nothing new, previews an example.
- The card docs show each card as drawn, what it answers and its editor settings, with the YAML folded underneath.

## [0.24.0] - 2026-11-18

### Fixed

- Appliance suggestions: one per appliance, even when it shows up through several devices or integrations, with the socket's own meter preferred. Estimated or learned counters are no longer suggested, and an appliance that already has a counter gets no more suggestions.

### Changed

- An appliance suggestion now asks Reject or Submit. A rejected one is remembered and not suggested again.
- An appliance's energy counter is all it needs: its runs are found in the counter's last ten days, and their median energy and mean duration replace the typical figures. The separate energy-per-run sensor is gone.

## [0.23.0] - 2026-11-18

### Added

- An appliance can have its own energy counter, such as its plug's. The "if you run…" rows then take its past runs out of the replayed nights before adding tonight's run, so a dishwasher your evenings already had is not counted twice. "House only" still replays your nights as they were.
- Energy counters that look like appliances (a dishwasher's or dryer's plug, in English or German) are suggested. Adding an appliance starts from them, prefilled, and a repair offers to add each one, or to give an appliance of the same name its counter. Nothing is added without you, and an ignored suggestion stays ignored.

## [0.22.0] - 2026-11-16

### Changed

- Every sensor taken from another integration is now an option you can see and change: each string's power, the battery's charged and discharged counters, Solcast's rooftop sites, its "last polled" sensor and its forecasts from day 3 on. Discovery only fills them in, once, on the first start after the update and in the options form; a field you clear stays clear. Nothing reads another integration's sensors by a name worked out in code any more.

## [0.21.0] - 2026-11-16

## [0.20.0] - 2026-11-15

### Added

- A `string_worth` answer replays the recorded year with and without one string: what it made, the grid's import and export, self-sufficiency and grid-free nights each way, and what it was worth. It applies the feed-in cap and gives the grid meters' totals over the same hours, to check the replay against. Hours before the string readings start are left out rather than guessed.
- A Comparisons section in the options: single out a string, choose what it is compared against and give it a name, and choose which strings should produce alike. The dashboard settings carry these choices, so the cards no longer guess or assume the wiring.

### Fixed

- History cards could show Loading for a long time. Their months were all requested at once, and the later ones timed out while waiting for the recorder, then were requested again. Now two months are requested at a time, newest first, and each timeout starts when its request is sent.

### Changed

- Months that are over are kept in the browser, so opening the dashboard again doesn't read them from the recorder again.

## [0.19.0] - 2026-11-15

### Fixed

- The history's energy per string now comes from each string's power, whose statistics are complete, rather than from the per-string energy sensors. Their stored history from before 0.17 carried the previous day into the morning, so past days' split by string was wrong.

## [0.18.0] - 2026-11-15

### Added

- From 18:00 and through the night, the Solar now card's row for the coming day says when the sun reaches a level you choose in the options ("Sun worth starting things on", 1 kW by default): "1 kW of sun from ~09:35". It comes from the same corrected forecast as the rest of the plan. The plan answer carries it as `solar_from` with its `kw`, and the dashboard settings carry `solar_from_kw`, so charts can mark the same time.

## [0.17.0] - 2026-11-15

### Added

- A moments card, `custom:solar-energy-insights-moments`, shows what was just achieved with a line on why: from when it happened until a day later, each on its own clock, and hidden when there is nothing new. The achievements answer carries the last two days' `moments`, kept across restarts, and each achievement event now has an `explain` line too.

### Fixed

- Each string's energy today starts at local midnight. In the first hour of the day (two in summer) it took UTC's date, counted yesterday's whole day, and then held on to it until today's sun beat it, so the strings could show tens of kWh before sunrise. The curtailment check had the same slip.

## [0.16.0] - 2026-11-14

### Fixed

- The Now card's heavy loads and surplus rows agree. The window's spare sun counted what the battery still takes; it now shows what's left once the battery is full, the same as the surplus, as "~21 of the 23 kWh to spare".

## [0.15.0] - 2026-11-13

### Fixed

- The strings' energy no longer comes out at zero for the month and year they were installed in. After the backfill the recorder started its own running total again at zero; the integration now finds that drop and lifts every later hour back into line, at startup and then every hour.
- Today's energy per string no longer dips for a moment just after the hour, which the recorder could read as a meter reset and count the day twice.

## [0.14.0] - 2026-11-13

### Fixed

- The chart of spare sun in Best time to run and the Appliances card shows its bars and times again. Moving theme colours into a style dropped the closing slash of self-closing shapes, so the browser nested every later shape inside the first one and drew none of them.

## [0.13.0] - 2026-11-13

### Added

- An Appliances card: best time to run and until sunrise in one card, sharing one list of appliances, with a Today / Tonight switch. It opens on today while the sun is up and on tonight after sunset; a view picked by hand holds until that day or night is over. The two cards stay as they are.
- Tapping a row of the Now card sends a `sei-jump` event with the row's target before scrolling, so a card with views can open the one the row is about; the Appliances card opens tonight for the tonight row.

### Fixed

- A battery held above its reserve is recognised right after a restart or after its level was unavailable for a while. Both gave the level a new last change, so the 15 minutes started over; the wait now follows the level itself, read back from the recorder at startup.

## [0.12.0] - 2026-11-09

### Fixed

- A battery that stops discharging a percent or so above the reserve it reports, such as a PowerOcean stuck at 1 % while the house runs on the grid, now counts as empty. Once its level has sat at 2 % or less for 15 minutes while the grid supplies the house, the plan takes that level as its floor, so it no longer says the battery runs out in a few minutes, over and over. Past nights are still judged against the reported reserve. "Charge needed for the night" shows it as `battery_held`, and diagnostics as `battery_held_pct`.

## [0.11.0] - 2026-11-08

### Added

- "Typical day": the house's typical day, with its mean use for each hour of the week over the last five weeks as an attribute, for charts of the week.
- With achievements on, "Sun against the forecast", the sun of the last 30 days against each morning's forecast, energy-weighted, with each day and today so far, and "Battery size", whether the battery is the right size: of the days it got full over the last 60, how many ran out at night, with each day's verdict.

## [0.10.0] - 2026-11-08

### Added

- A scenario lab: the `scenario` action replays the last year's recorded solar and house use through the battery, as it is and with more capacity or a heat pump, and says per year what would be bought and exported, the self-sufficiency, the nights without the grid, the saving and the payback. A heat pump needs the outdoor thermometer, now an option again; its load is the heat lost below the heating limit at each hour's temperature, divided by a coefficient of performance that falls in the cold. The `custom:solar-energy-insights-scenario-lab` card has sliders for both.

## [0.9.0] - 2026-11-08

### Added

- Appliances can be added under the integration with **Add appliance**: a name, an icon, what a run takes, and optionally a sensor that learns it. Each is its own device with a "Best start" sensor, the start until sunset that takes the most from free sun, and a "Good time to start" binary sensor, on while starting now takes at least half the run from free sun and about as much as the best start. Cards without appliances of their own show them.
- A blueprint, `start_appliance.yaml`, that starts an appliance once it is a good time, and optionally once it is ready to be started remotely.

## [0.8.0] - 2026-11-08

### Changed

- A charge limit lowered for part of the day no longer counts as the day's. The plan, the charge needed and the night use the highest the limit has been over the last day, read back from the recorder after a restart, so an automation that keeps room for midday doesn't make the morning's answers pessimistic. A limit kept lower for a whole day is the limit. Free power follows the limit as it is now, and "Charge needed for the night" shows it as `charge_limit_now`.

## [0.7.0] - 2026-11-08

### Added

- A feed-in cap in the options, prefilled with PowerOcean's _Maximum feed-in Power_. With it, "Clipping until sunset" says how much solar the cap would curtail with the battery running by itself, and from when until when, and "Curtailed today" estimates what it held back so far: while the export sits at the cap, the forecast less what the roof made. They show whether holding battery room for midday is worth it.

## [0.6.0] - 2026-11-08

### Added

- A feed-in entity in the options, beside the price entity: it overrides the feed-in tariff while it has a value, read as cents when its unit starts with ct. Costs and savings follow it at once, and their sensors show where the tariff came from (`feed_in_source`).

## [0.5.0] - 2026-11-08

### Added

- `SolarPeriod.setPrices()` gives day rows their value in € at the price that applied that day: what wasn't bought, what was fed in and what was spent, summed into weeks, months and years. Prices come from the entities' long-term statistics or their recorded history.

## [0.4.0] - 2026-11-08

### Changed

- Plans are worked out about a fifth faster, with the same results.

## [0.3.0] - 2026-11-08

## [0.2.0] - 2026-11-08

### Fixed

- Week, month and year totals and the day calendar leave out counter jumps. A counter that drops out and comes back makes the recorder book its whole total in one hour; the daily and monthly statistics keep those hours, so a summer month could show several times its real yield. Day totals are now summed from the hourly statistics, dropping such hours the way the integration's own records do; the day view's hourly figures (`loadHourly`) drop them too.
- Today's row in the week, month and year view comes from the five-minute statistics. It read the configured counters' states, which are lifetime totals, so today showed the whole system's yield.

## [0.1.0] - 2026-11-08

### Changed

- A shorter README with pictures of the tiles; the reference moved to `docs/reference.md`.

- "Longest off the grid" is the longest consecutive stretch off the grid, across midnight and across days, instead of the most off-grid hours within one day, which stopped at 24.
- Load spikes no longer count as grid use. When a load switches on, the inverter takes a moment to ramp the battery up and the grid covers it. An hour the battery carried (above its reserve all hour) whose import was only that small share of the house's use counts as off the grid. The share is learned from hours the battery had plenty (their 95th percentile, at most 10 %), and shows as the diagnostic sensor "Grid share during load spikes". It applies to the record, Island mode, grid-free days and the self-sufficiency streak, which leave out only the import excused this way. Stored facts are rebuilt once with it.

- A string's size is asked as its number of panels and the watts per panel, two whole numbers, instead of kWp. Some phone keypads offer only a comma for decimals, which the field does not accept, so a size like 5.06 could not be entered. A kWp value set before still counts.

- Requires Home Assistant 2026.9 or newer, and so Python 3.14 (was 2025.12). CI tests the oldest supported release, the pinned one and the newest; the workaround for 2025.12's repairs is gone.

### Added

- `window.SolarPeriod` in the shipped script, for a history page that switches between day, week, month and year: the period's totals, the one before and the same one last year, day and month series for charts, a typical day by the hour, and taps that move between periods. Day totals come from the daily statistics a month at a time, shared by every period; today's row uses the live day counters. Nothing is fetched before the integration's settings arrive. A typical year (PVGIS, say) can be passed with `setTypical()`.

- Card settings, in the dashboard's visual editor: which rows the now card shows and in what order, its header and taps; until sunrise's columns and notes; best time's chart; which forecast checkpoints show; the level card's quest and recap; which badge sections show. `docs/cards.md` lists them and shows how to build your own card from the Summary sensor.

- The cards follow the theme: text, divider and card colours from Home Assistant, status colours chosen for light or dark themes, and `--sei-good`, `--sei-warn`, `--sei-bad`, `--sei-info` and `--sei-track` to override them.

- The solar cards ship with the integration: `custom:solar-energy-insights-now`, `-until-sunrise`, `-best-time` and `-forecast-trust`. Appliances (name, icon, typical kWh and hours, optionally a sensor that learns energy per run) and an appliance already running are card settings; without them the cards show the house alone. Everything else comes from the integration's settings.

- Quests carry the plan's advice for meeting them, as it stood when they were set: tonight's "get to sunrise without the grid" what is left of the evening's budget, tomorrow's "keep the sun at home" and "be self-sufficient" the best window for heavy loads, "fill the battery before" that heavy loads after then won't slow it.
- The achievements answer gives last week in one line (nights without the grid, the best day, the sun kept at home and what it was worth, badges earned) and what yesterday was the best at in a while ("best day since 12 Oct", or "on record" with a month behind it; gaps under a week are not news). The level card shows both, and the quest's advice.

- The achievement cards ship with the integration as real cards: `custom:solar-energy-insights-level`, `-streaks`, `-records` and `-badges`, each one line in a dashboard and listed in the card picker. The achievements answer's `today` carries the sun so far (`solar_kwh`), so the records card needs no sensor of its own. They draw into their own card, so taps, redraws and what is selected work the ordinary way, and are tested in CI.

- Each badge in the achievements view says when it can next be earned (`season_from`, `season_until`: the window it is in, or the next one, found with the same rule that decides "in season"), whether it is `complete`, and the count its next tier needs (`next_tier_at`), for dashboards that group badges into within reach, coming up and complete.

- Forecast checkpoints: Solcast's forecast is frozen at 18:00 and 21:00 (for tomorrow), 06:00 (for today) and 12:00 (for the afternoon), with when Solcast last refreshed. Once a day is over, each is judged against the solar counter on the stretch it was about. The Forecast checkpoints sensor gives, per checkpoint over the last 30 days: the typical miss in kWh and as a share of a day, the lean (optimistic or pessimistic), how often the real sun fell inside the forecast's range, the same split by what the forecast said (sunny, mixed or dull, against a clear day's energy from the roofs), the same weeks last year once there is a year, and whether waiting from 18:00 to 21:00 or from 06:00 to 12:00 cuts the miss. Scores appear after 10 days (8 per group); it needs the solar energy counter.

- Each PowerOcean string found gets three sensors (power per kWp writes a change of 0.01 kW/kWp at once and smaller drift at most every 30 s, since every write goes into the recorder): energy today, power per kWp and yield today, from its own power and its size in the options. The energy sensor's long-term statistics are filled in from the string's power history on first start, so charts keep every past day. Each string can be placed on one of the Solcast sites ("Roof of string PV1"), so dashboards compare strings on the same roof.
- A Morning forecast sensor: Solcast's forecast for today as it stood in the morning, with past mornings as attributes (each day's total and hourly profile), for charts of forecast against actual.

- The dashboard helpers ship with the integration and load on every page: nothing in /config/www, no resource to add, updated with the integration. What they used to hardcode comes from the integration's settings through `solar_energy_insights/config`: the configured counters, the first day with statistics, and PowerOcean's per-string power sensors, found on the same installation as the battery (their hourly mean power is the hour's energy, so no template sensors are needed). Each string found gets an optional size in the options, explained in plain words.

- A Summary sensor: what the dashboard says, as rows (Battery, Tonight, Heavy loads, Surplus, and Last night in the morning), each a headline and at most two short clauses chosen by the time of day. The wording lived in the dashboard's JavaScript, copied into two cards and untested; it is now in `core/summary.py`, with real moments word for word and over a thousand day scenarios checked in CI for length and for not contradicting itself. The day's phases come from the plan's own sunset and sunrise.

- How long a changed answer stays shown is an option, from 30 minutes to 2 hours.
- "Battery full at" carries `this_morning` in the day: the full time the plan said this morning, the sun so far (with the solar counter) and the morning forecast for those hours.
- "Night outlook" carries `last_night`: what the plan said at 21:00, what happened, and how many of the recent calls were right.

- What changed in the last half hour: when tonight's outlook, the grid time, the spare at sunrise or the time the battery is full moves meaningfully (15 minutes, 0.3 kWh, or a different outlook), "Night outlook" and "Battery full at" carry a `changed` attribute with the earlier answer, since when, and the likely cause (the house using more or less than usual, or Solcast expecting more or less sun). It clears itself after half an hour.

- Tonight's budget, on "Night outlook": what the battery can deliver from sunset to its reserve, how much of it the evening may use (leaving your usual after-midnight use), your usual evening, the house's use since sunset, live, and the recent nights that ran short with their evening's use. A borderline night says why and what keeps it covered.

### Removed

- The fallback to the dashboard's `input_number.electricity_price` and `input_number.feed_in_tariff` helpers. Prices come from a price entity, else the options, else the default.

Complications that, measured on real data, did not earn their place:

- Weighting past nights by similarity (the afternoon so far, weekday or weekend, outdoor temperature, presence), the choice between weightings and its stored state, and the temperature and presence options. On a month of real evenings, counting every night equally predicted better (0.48 against 0.53 kWh).
- Battery health and cycle counts from the EcoFlow cloud integration, and the "Cycle master" badge. The plan uses the nominal capacity; the learned hidden load absorbs a steady shortfall.
- The battery's live charge and discharge limits. The plan steps in hourly averages, and real houses rarely average more than the battery's limit over an hour; the fixed power limit option remains.

### Added

- The array is read from Solcast's rooftop sites: its size, and where each plane faces. Per-kWp badges scale with a plane's yearly yield against an ideal roof, so east–west and north-facing arrays earn them at their own pace. The array's size is no longer estimated from output.
- The options prefill what is found in EF-PowerOcean-TcpModbus and Solcast.
- A blueprint that announces achievements on your phone, and the value of the sun kept at home in each monthly recap.
- Achievements, optional: a daily score, XP and named levels, ranks that follow the season, four streaks with a weather shield, records, 22 badges relative to the home and seasonal by hemisphere, daily and weekly quests sized from your own days, monthly recaps, and an achievement event. Backfilled from the history on first start. Design: docs/achievements.md.

- The battery's answers: when it fills (expected and cloudy), its level at sunset, the best window for heavy loads, and free power with until when.
- The night, by replaying the house's recent nights from the recorder: nights covered, reserve time and spare energy on a typical and a heavy night, a three-way outlook (lasts, borderline, needs the grid), and the charge needed for the night (at sunset in the day, now at night; 100 % with the shortfall when even full is not enough).
- Learning from the last 30 evenings (about a month): a hidden load the house counter never sees (such as the inverter's standby), and how heavy a heavy night is. Both are kept only when they predict evenings they were not fitted on better.
- Battery readings below the floor (a glitch, or a battery asleep at its reserve) are cleaned and counted.
- A small store keeps Solcast's morning forecast, and the plan's own answers. It gives a live full-at error, live night scores, and, with a solar energy counter, a per-hour Solcast correction for the roof once it beats raw Solcast on left-out days.
- Prices: a fixed price and feed-in tariff (falling back to the dashboard's helpers until saved), with an optional price entity for dynamic tariffs; grid cost until sunrise and the saving from using the surplus. Prices never change the plan.
- The plan reply shows the day's working for dashboards: solar and house use until sunset, the cloudy curve, any reserve time before sunset, and expected solar and house power per half hour.
- The `simulate` action for an extra load; WebSocket commands `plan` (with each replayed night's battery curve) and `backtest`; diagnostics that replay the exact moment offline.
- numpy batches every replay: a plan takes about 7 ms, calibration about 25 ms.
- A charge limit, from an entity (PowerOcean's Charge Limit SOC is found at setup) or the options. Charging stops there and "full" means reaching it, for the day, charge needed, free power and the full-at score; what the battery no longer takes counts as surplus.
- Setup prefilled from EF-PowerOcean-TcpModbus and Solcast.

### Fixed

- The shipped appliance cards shared a cache name with dashboard tiles built from the same code, and overwrote their results in a new shape ("undefined is not an object (evaluating 'both.full_at')"). They keep their own now.

- The badges card's progress bar had no width and didn't show.
- The streaks card's explanation and the streaks' and records' descriptions ran off the card on a phone: they now wrap.

- Dashboard tiles showed "Could not read the plan: 3" after Home Assistant restarted or the app lost its connection: 3 is the frontend's code for a lost connection, and a failed request replaced the last good answer with the error. A failed request now keeps the last answer, retries by itself after 5 s and then longer, retries at once when the connection is back, and says in words what happened when there is nothing to show yet.
- The shipped script's address carried the integration's version, which did not change between updates, so browsers could keep an old copy. It now carries a fingerprint of the script itself.

- "Night prediction error" and "Full-at error" are diagnostic sensors, beside "Forecast correction" and "Days of history": they describe the integration's own accuracy, not the house.

- The day and the night are stepped by one engine. The step-by-step day simulation is now one battery through the same code as the nights, which keeps the books the day needs (when the battery filled, export before and after, the peak and when, the low, the level at sunset). The original loop is kept in the tests as an independent reference; the engine agrees with it on every result, over 1,000 random days in CI and 3,000 checked by hand.

- "Last night" and the live night score now read one record of each night's call and outcome. They disagreed: the live score counts only nights that could have gone either way, "last night" counts every call, and each took the outcome from a different place.
- Options an earlier version had are dropped when the integration loads.
- When the reserve comes from PowerOcean's plain limit and its effective reserve exists, a repair under Settings offers to switch, in one click. The plain limit can read 0 % while the app keeps a higher backup reserve.

- A battery switched off below its reserve reports nothing, which stopped the integration from starting ("The battery's capacity is not available"). Its last good capacity, state of charge and reserve are now kept and stand in until it reports again; before any are stored, the recorder's last values are used. Only a battery never seen at all is waited for. The level used is shown on "Charge needed" (`battery_now`, `battery_remembered`).

- "Nights covered" is a replay from the battery as it is now, so once the battery reaches its reserve at night it reads 0 %, which looked like "no night lasts". It now also carries what really happened: how many of the recent nights lasted until sunrise, and whether last night did.

- A counter that first reports 0 and then its lifetime total no longer counts as one enormous hour. Records showed it as the best day and the most exported, and the array's size learned from it made every per-kWp badge unreachable; stored achievement facts are rebuilt once, quietly. The Solcast correction, reading the same counter, is protected too.

- During the day, the night is measured from sunset: this morning's reserve is not a failed night, and a heavy night never ends better than a typical one.
- The day's usual load and the fill-in for missing hours come from the recent days replayed, not the whole history read for scoring.
- A day the recorder mostly missed is skipped, not replayed as a night.
- A 0 % reading from a battery asleep at its reserve is taken as the reserve.
- Every saved morning is learned from, however far apart, and large solar hours are kept.
- A failed read from the recorder keeps the answers already made instead of making every entity unavailable.
- Numeric answers keep long-term statistics.
- Calibration looks back a month, not two: two months reached into a different season, whose noisier nights hid the current bias, so the learned hidden load was dropped and the plan turned optimistic again.
