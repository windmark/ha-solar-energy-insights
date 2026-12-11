// A page left open across a month's end, with a fake clock: the month read
// while it ran is read again once it is over, and a failed read keeps its rows.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const check = (what, ok) => {
  if (!ok) {
    console.error("FAILED: " + what);
    process.exit(1);
  }
};
const RealDate = Date;
let NOW = new RealDate(2026, 10, 30, 18, 0).getTime(); // 30 Nov, 18:00
globalThis.Date = class extends RealDate {
  constructor(...a) {
    if (a.length) super(...a);
    else super(NOW);
  }
  static now() {
    return NOW;
  }
};
const CONFIG = {
  entities: { solar: "sensor.s", house: "sensor.h" },
  prefix: "sensor.",
  history_start: "2026-01-01",
  strings: [],
};
let asked = 0;
let fail = false;
// One kWh an hour, for every hour the recorder has compiled.
const hass = {
  states: {},
  callService() {},
  callWS: async (q) => {
    if (q.type === "solar_energy_insights/config") return CONFIG;
    if (q.type !== "recorder/statistics_during_period") return {};
    asked++;
    if (fail) throw new Error("down");
    const step = q.period === "hour" ? 3600e3 : 3e5;
    const end = Math.min(new RealDate(q.end_time).getTime(), NOW - 3600e3);
    const rows = [];
    for (let t = new RealDate(q.start_time).getTime(); t < end; t += step)
      rows.push({ start: t, change: q.period === "hour" ? 1 : 1 / 12 });
    return { "sensor.s": rows, "sensor.h": rows };
  },
};
globalThis.window = {};
globalThis.document = { querySelector: () => ({ hass }) };
eval(
  fs.readFileSync(
    path.join(
      ROOT,
      "custom_components/solar_energy_insights/frontend/solar-energy-insights.js",
    ),
    "utf8",
  ),
);
const SP = window.SolarPeriod;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
SP.ready();
await pause(20);
const days = async (a, b) => {
  for (let k = 0; k < 50; k++) {
    const r = SP.daysSync(hass, a, b, null);
    if (r) return r;
    await pause(5);
  }
  return null;
};

let r = await days("2026-11-24", "2026-12-01");
check("30 November so far", Math.round(r["2026-11-30"].h) === 17);

// Monday evening: this week so far against last week up to the same time,
// not against the whole of last Monday.
hass.states["select.solar_energy_insights_history_period"] = { state: "week" };
hass.states["date.solar_energy_insights_history_day"] = { state: "2026-11-30" };
let week = null;
for (let k = 0; k < 50 && !(week && week.prev); k++) {
  week = SP.view(hass, hass.states, null);
  await pause(5);
}
check(
  "last week is cut to the same time of day",
  Math.round(week.prev.h) === 18,
);

// Two days later, the page still open: 30 November is read again, whole.
NOW = new RealDate(2026, 11, 2, 12, 0).getTime();
asked = 0;
await days("2026-11-24", "2026-12-01");
await pause(30);
r = await days("2026-11-24", "2026-12-01");
check("a month read while it ran is read again once over", asked > 0);
check("so its last day is whole", Math.round(r["2026-11-30"].h) === 24);

// Read once it was over, a month is final.
asked = 0;
NOW += 3600e3;
await days("2026-11-24", "2026-12-01");
await pause(30);
check("a month read after its end is not read again", asked === 0);

// A failed read of the running month keeps the rows it had.
NOW = new RealDate(2026, 11, 2, 12, 10).getTime();
await days("2026-12-01", "2026-12-03");
NOW += 10 * 60e3;
fail = true;
SP.daysSync(hass, "2026-12-01", "2026-12-03", null);
await pause(30);
check(
  "a failed read keeps the rows it had",
  !!SP.daysSync(hass, "2026-12-01", "2026-12-03", null),
);
// The typical day on the day the clocks go forward: one point an hour that
// exists, in order.
NOW = new RealDate(2026, 2, 29, 12, 0).getTime();
fail = false;
hass.states["date.solar_energy_insights_history_day"] = { state: "2026-03-29" };
const day = await SP.profile(hass, "h");
const times = day.map(([t]) => t);
check(
  "the typical day's hours are in order",
  times.every((t, k) => k === 0 || t > times[k - 1]),
);
console.log("ok");
