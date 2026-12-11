import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
let now = 1_000_000;
const timers = [];
const RealDate = Date;
const check = (what, ok) => {
  if (!ok) {
    console.error("FAILED: " + what);
    process.exit(1);
  }
};
globalThis.Date = class extends RealDate {
  constructor(...a) {
    super(...(a.length ? a : [now]));
  }
  static now() {
    return now;
  }
};
globalThis.setTimeout = (f, ms) => timers.push({ at: now + ms, f });
globalThis.window = {};
globalThis.document = { querySelector: () => null };
eval(
  fs.readFileSync(
    path.join(
      ROOT,
      "custom_components/solar_energy_insights/frontend/solar-energy-insights.js",
    ),
    "utf8",
  ),
);
const tick = async (ms) => {
  now += ms;
  for (const t of timers.splice(0)) t.at <= now ? t.f() : timers.push(t);
  await new Promise((r) => setImmediate(r));
};
let mode = "ok",
  calls = 0;
const ready = [];
const hass = {
  callWS: async (q) => {
    if (q.type === "solar_energy_insights/config") return {};
    calls++;
    if (mode === "lost") throw 3;
    return { at: now };
  },
  connection: { addEventListener: (ev, f) => ev === "ready" && ready.push(f) },
};
const ui = () => window.SolarDash.ui({ requestUpdate() {} }, hass, {});
const W = () => window.__sei;
ui().ws("plan", "solar_energy_insights/plan", 60);
await tick(0);
const first = W().plan.data.at;
check("a first answer", !!W().plan.data);
mode = "lost";
await tick(61_000);
ui().ws("plan", "solar_energy_insights/plan", 60);
await tick(0);
check("a lost connection keeps the last answer", W().plan.data.at === first);
check(
  "and says so in words",
  W().plan.error === "the connection to Home Assistant was lost; retrying",
);
check("and retries in 5 s", W().plan.retryS === 5);
const before = calls;
await tick(3000);
ui().ws("plan", "solar_energy_insights/plan", 60);
await tick(0);
check("no retry before 5 s", calls === before);
await tick(2100);
ui().ws("plan", "solar_energy_insights/plan", 60);
await tick(0);
check("a retry after 5 s", calls === before + 1);
check("then waits longer", W().plan.retryS === 10);
mode = "ok";
ready.forEach((f) => f());
ui().ws("plan", "solar_energy_insights/plan", 60);
await tick(0);
check(
  "the connection back retries at once",
  calls === before + 2 &&
    W().plan.error === undefined &&
    W().plan.data.at === now,
);
delete W().other;
mode = "lost";
const u = ui();
u.ws("other", "solar_energy_insights/backtest", 600);
await tick(0);
check(
  "with nothing yet, the tile says what happened",
  u.waiting("other", "the backtest").replace(/<[^>]+>/g, "") ===
    "Could not read the backtest: the connection to Home Assistant was lost; retrying",
);

// A request that never answers gives up after 30 s and is asked again.
mode = "hang";
const hanging = hass.callWS;
hass.callWS = (q) =>
  mode === "hang" && q.type !== "solar_energy_insights/config"
    ? new Promise(() => {})
    : hanging(q);
delete W().slow;
ui().ws("slow", "solar_energy_insights/plan", 60);
await tick(0);
check("a request waits for its answer", W().slow.pending === true);
await tick(30_001);
check(
  "a request that never answers gives up",
  W().slow.error === "The request took too long" && W().slow.retryS === 5,
);
mode = "ok";
await tick(5_100);
ui().ws("slow", "solar_energy_insights/plan", 60);
await tick(0);
check("and is asked again", W().slow.data && !W().slow.error);
hass.callWS = hanging;

// A card taken off the page is no longer drawn when data arrives.
let drawn = 0;
const card = { requestUpdate: () => drawn++, isConnected: true };
window.SolarDash.ui(card, hass, {});
card.isConnected = false;
delete W().gone;
ui().ws("gone", "solar_energy_insights/plan", 60);
await tick(0);
check("a card off the page is let go", drawn === 0 && !W().cards.has(card));

// Settings that never come give up too, and are asked for again later.
const G = window.__solarDash;
delete G.cfg;
delete G.cfgFail;
let configAsks = 0;
const stuck = {
  callWS: (q) => {
    if (q.type === "solar_energy_insights/config") configAsks++;
    return new Promise(() => {});
  },
};
const settings = window.SolarDash.loadConfig(stuck);
await tick(20_001);
check("settings that never come give up", (await settings) === null);
await tick(30_001);
window.SolarDash.loadConfig(stuck);
check("and are asked for again", configAsks === 2);
await tick(20_001);

// Today's hours are read again during the day, not kept from the first read.
let houseKwh = 1;
const today = {
  callWS: async (q) => {
    if (q.type === "solar_energy_insights/config")
      return { entities: { house: "sensor.house", import: "sensor.import" } };
    const out = {};
    for (const id of q.statistic_ids)
      out[id] = [
        {
          start: new Date(q.start_time).getTime() + 3600e3,
          change: id === "sensor.house" ? houseKwh : 0.1,
        },
      ];
    return out;
  },
};
delete G.cfg;
delete G.cfgFail;
delete W().todayH;
await window.SolarDash.loadConfig(today);
window.SolarDash.todayHours(today);
await tick(0);
const hoursNow = window.SolarDash.todayHours(today);
check("today's hours", hoursNow && hoursNow.house[1] === 1);
houseKwh = 2;
await tick(301_000);
window.SolarDash.todayHours(today);
await tick(0);
check(
  "today's hours are read again after five minutes",
  window.SolarDash.todayHours(today).house[1] === 2,
);
// A page opened again: today's hours and the settings from the device at once,
// before the recorder answers, and read again straight away.
const devMem = new Map();
window.SolarGraph = {
  data: {
    store: {
      get: (k, scope) => {
        const e = devMem.get(k);
        return e && (scope === undefined || e.scope === (scope ?? null))
          ? e
          : null;
      },
      set: (k, v, scope) => devMem.set(k, { v, scope: scope ?? null }),
    },
  },
};
houseKwh = 3;
await tick(301_000);
window.SolarDash.todayHours(today);
await tick(0);
check("kept on the device", devMem.has("sei:todayHours"));
delete W().todayH;
delete G.cfg;
houseKwh = 4;
let asked = 0;
const slow = {
  ...today,
  callWS: (q) => {
    asked++;
    return new Promise(() => {});
  },
};
const atOnce = window.SolarDash.todayHours(slow);
check(
  "today's hours drawn from the device at once",
  atOnce && atOnce.house[1] === 3,
);
check("and read again straight away", asked === 1);
check("the settings too", !!window.SolarDash.config());
console.log("ok");
