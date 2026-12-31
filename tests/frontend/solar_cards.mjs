// The solar cards, in Node with a minimal stand-in for the browser: drawn from a
// real morning's plan and summary, with and without appliances.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const check = (what, ok, got) => {
  if (!ok) {
    console.error("FAILED: " + what + (got ? "\n" + got : ""));
    process.exit(1);
  }
};
const data = JSON.parse(fs.readFileSync(path.join(HERE, "solar.json"), "utf8"));
const NOW = new Date(data.now).getTime();
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) {
    super(...(a.length ? a : [NOW]));
  }
  static now() {
    return NOW;
  }
};
const registry = new Map();
class Element {
  constructor() {
    this.listeners = {};
  }
  attachShadow() {
    let html = "";
    const listeners = {};
    const found = {};
    this.shadowRoot = {
      get innerHTML() {
        return html;
      },
      set innerHTML(v) {
        html = v;
      },
      appendChild() {},
      addEventListener(type, f) {
        (listeners[type] = listeners[type] || []).push(f);
      },
      // An event on an element in the card, as the browser would bubble it.
      fire(type, target) {
        (listeners[type] || []).forEach((f) => f({ type, target }));
      },
      // Only what the scenario lab asks for: its readouts.
      querySelector(sel) {
        const m = /data-out="([^"]+)"/.exec(sel);
        if (!m) return null;
        return (found[m[1]] = found[m[1]] || {
          textContent: "",
          innerHTML: "",
        });
      },
      found,
    };
    return this.shadowRoot;
  }
  addEventListener(type, f) {
    (this.listeners[type] = this.listeners[type] || []).push(f);
  }
  dispatchEvent() {}
}
globalThis.HTMLElement = Element;
const windowListeners = {};
const stored = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (stored.has(k) ? stored.get(k) : null),
    setItem: (k, v) => stored.set(k, String(v)),
    removeItem: (k) => stored.delete(k),
  },
  customElements: {
    get: (t) => registry.get(t),
    define: (t, c) => registry.set(t, c),
  },
  addEventListener: (type, f) =>
    (windowListeners[type] = windowListeners[type] || []).push(f),
  dispatchEvent: (ev) => (windowListeners[ev.type] || []).forEach((f) => f(ev)),
};
globalThis.customElements = window.customElements;
globalThis.document = { querySelector: () => null, createElement: () => ({}) };
eval(
  fs.readFileSync(
    path.join(
      ROOT,
      "custom_components/solar_energy_insights/frontend/solar-energy-insights.js",
    ),
    "utf8",
  ),
);

const tonightCalls = [];
const tonight = (q) => {
  tonightCalls.push(q);
  const n = { ...data.plan.night };
  return {
    at: data.plan.at,
    as_usual: n,
    each: q.appliances.map(() => n),
    all: q.appliances.length > 1 ? n : null,
  };
};
const outcome = (imported, offGrid, pump = 0) => ({
  import_kwh: imported,
  export_kwh: 9000,
  use_kwh: 4200 + pump,
  heat_pump_kwh: pump,
  space_heat_kwh: pump ? 12400 : 0,
  hot_water_heat_kwh: pump ? 3000 : 0,
  heating_rod_kwh: 0,
  seasonal_cop: pump ? 3.2 : null,
  heating_days: pump ? 210 : 0,
  battery_cycles: 250,
  self_sufficiency_pct: Math.round((1 - imported / (4200 + pump)) * 1000) / 10,
  nights: 365,
  nights_off_grid: offGrid,
});
const scenarioCalls = [];
const scenario = (sd) => {
  scenarioCalls.push(sd);
  const pump = sd.heat_loss_w_per_k ? 4800 : 0;
  const battery = 12 * sd.extra_battery_kwh;
  return {
    response: {
      days: 365,
      now: outcome(900, 240),
      changed: outcome(
        900 - 40 * sd.extra_battery_kwh + pump * 0.78,
        240 + sd.extra_battery_kwh,
        pump,
      ),
      saving_per_year: battery - (pump ? 1100 : 0),
      battery_saving_per_year: battery,
      heat_pump_cost_per_year: pump ? 1100 : null,
      heat_pump_solar_pct: pump ? 22 : null,
      payback_years: sd.battery_price ? sd.battery_price / battery : null,
      gas: sd.gas_price ? { cost_per_year: 1900, saving_per_year: 800 } : null,
      degree_hours: { 12: 80000, 13: 84000, 15: 90000 },
      degree_hours_g20_15: 91000,
      year: {
        filled: true,
        measured_days: 197,
        filled_days: 168,
        filled_by_month: [100, 100, 100, 100, 80, 0, 0, 0, 0, 0, 30, 100],
      },
      months: Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        import_now_kwh: 75,
        import_kwh: 70,
        heat_pump_kwh: pump ? 400 : 0,
        heat_pump_solar_kwh: pump ? 90 : 0,
        measured_pct: i >= 5 && i <= 9 ? 100 : 0,
      })),
      price: 0.3,
      feed_in: 0.08,
      ...(sd.battery_curve
        ? {
            battery_curve: [2, 4, sd.extra_battery_kwh, 10, 20]
              .sort((a, b) => a - b)
              .map((kwh) => ({
                kwh,
                saving_per_year: Math.round(400 * (1 - Math.exp(-kwh / 6))),
              })),
          }
        : {}),
    },
  };
};
const hourly = (q) => {
  const out = {};
  for (const id of q.statistic_ids) {
    const rows = [];
    for (let h = 0; h < 10; h++) {
      const start = new RealDate(q.start_time).getTime() + h * 3600e3;
      const change = id.includes("house")
        ? 1.0
        : id.includes("import")
          ? 0.3
          : id.includes("solar")
            ? 0.5
            : 0;
      rows.push({ start, end: start + 3600e3, change, mean: 50 });
    }
    out[id] = rows;
  }
  return out;
};
const hass = {
  states: data.states,
  config: { currency: "EUR" },
  callWS: async (q) =>
    q.type === "solar_energy_insights/plan"
      ? data.plan
      : q.type === "solar_energy_insights/config"
        ? data.config
        : q.type === "solar_energy_insights/tonight"
          ? tonight(q)
          : q.type === "call_service" && q.service === "scenario"
            ? scenario(q.service_data)
            : q.type === "recorder/statistics_during_period"
              ? hourly(q)
              : {},
};
const settle = () => new Promise((r) => setTimeout(r, 0));
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const draw = async (key, config = {}) => {
  const card = new (registry.get("solar-energy-insights-" + key))();
  card.setConfig(config);
  for (let k = 0; k < 6; k++) {
    card.hass = hass;
    await settle();
  }
  return text(card.shadowRoot.innerHTML);
};
await window.SolarDash.loadConfig(hass);

const TWO = {
  appliances: [
    { name: "Dishwasher", icon: "mdi:dishwasher", kwh: 1.0, hours: 2.5 },
    { name: "Dryer", icon: "mdi:tumble-dryer", kwh: 1.5, hours: 2.0 },
  ],
  running: {
    entity: "sensor.washer_state",
    state: "run",
    name: "Washing machine",
  },
};
check(
  "all five solar cards are defined",
  ["now", "until-sunrise", "best-time", "appliances", "forecast-trust"].every(
    (k) => registry.has("solar-energy-insights-" + k),
  ),
);

const now = await draw("now");
check(
  "the now card shows the summary's rows",
  now.includes("Battery") && now.includes("Tonight"),
);
check(
  "and own power today from the configured counters",
  now.includes("70% own power today") || now.includes("importing 0.3 kW"),
);

const plain = await draw("until-sunrise");
check(
  "until sunrise without appliances shows the house only",
  plain.includes("As usual") && !plain.includes("Both now"),
);
{
  // At the reserve with the night ahead, nothing that runs changes the answer
  const { night, sunset, costs } = data.plan;
  const spent = { lasts: false, reserve_at: data.plan.at, grid_kwh: 5.1 };
  data.plan.night = { ...night, outlook: "grid", typical: spent, heavy: spent };
  data.plan.sunset = new Date(
    new Date(data.plan.sunrise).getTime() + 8 * 3600e3,
  ).toISOString();
  data.plan.costs = { ...costs, night_grid: 1.57 };
  const facts = hass.states["sensor.solar_energy_insights_summary"].attributes;
  facts.battery_state = "asleep";
  const grid = await draw("until-sunrise");
  check(
    "until sunrise: at the reserve, one answer and no chart",
    grid.includes("On the grid until the sun") &&
      grid.includes("~5.1 kWh · €1.57 · battery asleep at its reserve") &&
      !grid.includes("If you run"),
    grid,
  );
  data.plan.night = night;
  facts.battery_state = "disconnected";
  const cut = await draw("until-sunrise");
  check(
    "until sunrise: a disconnected battery carries nothing",
    cut.includes("On the grid until the sun") &&
      cut.includes("battery disconnected") &&
      !cut.includes("kWh"),
    cut,
  );
  delete facts.battery_state;
  Object.assign(data.plan, { sunset, costs });
}
const two = await draw("until-sunrise", TWO);
check(
  "with two appliances, a row each and both",
  two.includes("Dishwasher now") &&
    two.includes("Dryer now") &&
    two.includes("Both now"),
);
check(
  "the appliance running is named",
  two.includes("Washing machine is running"),
);
check(
  "and their figures",
  two.includes("Dishwasher 1.0 kWh over 2.5 h · Dryer 1.5 kWh over 2.0 h"),
);

const best = await draw("best-time", { appliances: [TWO.appliances[0]] });
check(
  "best time to run shows the appliance",
  best.includes("Dishwasher") && best.includes("1.0 kWh · 2.5 h"),
);
const bestPlain = await draw("best-time");
check(
  "and without appliances only the sun",
  bestPlain.includes("Best time to run") && !bestPlain.includes("Dishwasher"),
);

const trust = await draw("forecast-trust");
check(
  "the forecast card shows its scores",
  trust.includes("Can I trust the forecast?") && trust.includes("±3.1 kWh"),
);
// Theme colours: deep tones on a light theme, pastels on dark, and a theme's
// own --sei-* values win over both because the cards only set the *-auto ones.
const themed = async (darkMode) => {
  const card = new (registry.get("solar-energy-insights-best-time"))();
  card.setConfig({ appliances: [TWO.appliances[0]] });
  for (let k = 0; k < 6; k++) {
    card.hass = { ...hass, themes: { darkMode } };
    await settle();
  }
  return card.shadowRoot.innerHTML;
};
const light = await themed(false),
  dark = await themed(true);
check(
  "a light theme gets deep status colours",
  light.includes("--sei-good-auto:#2e7d32"),
);
check("a dark theme gets pastels", dark.includes("--sei-good-auto:#8be36a"));
check(
  "a theme's own colour wins",
  light.includes("var(--sei-good, var(--sei-good-auto"),
);
check(
  "svg colours arrive as styles, never as attributes",
  !/\s(fill|stroke)="var\(/.test(light) && /style="fill:var\(/.test(light),
);
check(
  "and a self-closing shape stays closed, so the shapes after it are drawn",
  /<rect[^>]*style="fill:var\([^"]*"\/>/.test(light) &&
    !/<(rect|line|path|circle)[^>]*\/ style=/.test(light),
);
// Settings: each does what it says, and the editor's defaults look like none.
const html = async (key, config) => {
  const card = new (registry.get("solar-energy-insights-" + key))();
  card.setConfig(config);
  for (let k = 0; k < 6; k++) {
    card.hass = hass;
    await settle();
  }
  return card.shadowRoot.innerHTML;
};
for (const key of [
  "now",
  "until-sunrise",
  "best-time",
  "appliances",
  "forecast-trust",
  "glance",
  "pages",
  "energy",
]) {
  const Card = registry.get("solar-energy-insights-" + key);
  const stub = Card.getStubConfig();
  const plainHtml = await html(key, {});
  const stubHtml = await html(key, stub);
  check(
    key + ": the editor's defaults look like no settings",
    plainHtml === stubHtml,
  );
  const names = Card.getConfigForm().schema.map((f) => f.name);
  check(
    key + ": every default has a field in the editor",
    Object.keys(stub).every((k) => names.includes(k)),
  );
}
const rows = text(await html("now", { rows: ["tonight", "battery"] }));
check(
  "now: rows filtered and ordered",
  rows.indexOf("Tonight") < rows.indexOf("Battery") &&
    !rows.includes("Heavy loads"),
);
check(
  "now: the header can go",
  !text(await html("now", { header: false })).includes("own power"),
);
check(
  "now: taps can be switched off",
  !(await html("now", { tap: "none" })).includes('data-tap="jump"'),
);
const typicalOnly = text(await html("until-sunrise", { columns: ["typical"] }));
check(
  "until sunrise: one column",
  typicalOnly.includes("Typical night") && !typicalOnly.includes("Heavy night"),
);
const sunriseHtml = await html("until-sunrise", {});
check(
  "until sunrise: the recent nights replayed as a chart",
  sunriseHtml.includes("Recent nights replayed") &&
    (sunriseHtml.match(/<path /g) || []).length === 14,
);
check(
  "until sunrise: the chart can go",
  !(await html("until-sunrise", { chart: false })).includes(
    "Recent nights replayed",
  ),
);
hass.states["sensor.solar_energy_insights_forecast_correction"] = {
  state: "18",
  attributes: {
    active: true,
    days: 40,
    raw_error_kwh: 4.5,
    corrected_error_kwh: 3.7,
    follows: true,
    estimate_days: 52,
    trials: {
      sun: [{ signal: "sensor.a", days: 12, gain_pct: null, used: false }],
      house: [
        { signal: "sensor.a", days: 12, gain_pct: null, used: false },
        { signal: "sensor.b", days: 9, gain_pct: null, used: false },
        { signal: "weekend", days: 40, gain_pct: 1.1, used: false },
      ],
    },
  },
};
const trusted = text(await html("forecast-trust", {}));
check(
  "forecast trust: what was learned about Solcast on the roof",
  trusted.includes("Solcast on your roof") &&
    trusted.includes("cuts the miss by 18 %") &&
    trusted.includes("3.7 kWh a day against Solcast’s 4.5"),
);
check(
  "forecast trust: what the day itself teaches, and the signals on trial",
  trusted.includes("learned from 52 days") &&
    trusted.includes(
      "2 signals on trial, 12 of 30 days recorded. 1 signal tried, no better than luck so far.",
    ),
  trusted,
);
check(
  "forecast trust: the correction can go",
  !text(await html("forecast-trust", { correction: false })).includes(
    "Solcast on your roof",
  ),
);
hass.states["sensor.solar_energy_insights_forecast_correction"] = {
  state: "unknown",
  attributes: { active: false, days: 5 },
};
check(
  "forecast trust: still learning",
  text(await html("forecast-trust", {})).includes("Learning"),
);
delete hass.states["sensor.solar_energy_insights_forecast_correction"];
check(
  "until sunrise: notes can go",
  !text(await html("until-sunrise", { footnotes: false })).includes(
    "kWh left above the reserve",
  ),
);
check(
  "best time: the chart can go",
  !(await html("best-time", { chart: false })).includes("<svg"),
);
const six = text(await html("forecast-trust", { checkpoints: ["06:00"] }));
check(
  "forecast: checkpoints filtered",
  six.includes("06:00") && !six.includes("18:00 for tomorrow"),
);
check(
  "forecast: notes can go",
  !text(await html("forecast-trust", { footnotes: false })).includes(
    "Frozen for today",
  ),
);
// The shipped cards keep their own cache: a dashboard tile's `sims`, in its own
// shape, must survive them drawing.
window.__sei.sims = {
  key: "tile",
  data: { dw: {}, dr: {}, both: { full_at: "x" } },
};
await html("until-sunrise", TWO);
await html("best-time", TWO);
check(
  "a dashboard tile's own cache is left alone",
  window.__sei.sims.data.both.full_at === "x",
);
// Appliances added under the integration show on cards without their own.
window.SolarDash.config().appliances = [
  { name: "Heat pump boost", icon: "mdi:heat-pump", kwh: 2.0, hours: 1.0 },
];
const added = await draw("best-time");
check(
  "a card without appliances shows the integration's",
  added.includes("Heat pump boost") && added.includes("2.0 kWh · 1.0 h"),
);
const own = await draw("best-time", { appliances: [TWO.appliances[0]] });
check(
  "and a card's own appliances win",
  own.includes("Dishwasher") && !own.includes("Heat pump boost"),
);
window.SolarDash.config().appliances = [];

// Appliances: best time and until sunrise in one card with a Today / Tonight switch.
const appliances = async (config = TWO) => {
  const card = new (registry.get("solar-energy-insights-appliances"))();
  card.setConfig(config);
  for (let k = 0; k < 6; k++) {
    card.hass = hass;
    await settle();
  }
  return card;
};
const tap = (card, view) =>
  card.listeners.click.forEach((f) =>
    f({
      composedPath: () => [
        { getAttribute: (a) => (a === "data-sei-view" ? view : null) },
      ],
    }),
  );
const redraw = async (card) => {
  for (let k = 0; k < 3; k++) {
    card.hass = hass;
    await settle();
  }
  return card.shadowRoot.innerHTML;
};
const day = await appliances();
const dayHtml = day.shadowRoot.innerHTML;
check(
  "appliances: in daylight it opens on today, with the best start per appliance",
  text(dayHtml).includes("1.0 kWh · 2.5 h") &&
    text(dayHtml).includes("until sunset") &&
    !text(dayHtml).includes("As usual"),
);
check(
  "appliances: one switch, no second title",
  dayHtml.includes('data-sei-view="today"') &&
    dayHtml.includes('data-sei-view="tonight"') &&
    !text(dayHtml).includes("Best time to run") &&
    !text(dayHtml).includes("Until sunrise"),
);
check(
  "appliances: the tonight row of the Now card can land on it in either view",
  dayHtml.includes('data-solar-jump="sunrise"'),
);
tap(day, "tonight");
const nightHtml = text(await redraw(day));
check(
  "appliances: a tap shows tonight, the same appliances replayed through the night",
  nightHtml.includes("As usual") &&
    nightHtml.includes("Dishwasher now") &&
    nightHtml.includes("Both now") &&
    !nightHtml.includes("1.0 kWh · 2.5 h"),
);
check(
  "appliances: and the choice holds for a card drawn later the same day",
  text((await appliances()).shadowRoot.innerHTML).includes("As usual"),
);
tap(day, "today");
await redraw(day);
check(
  "appliances: a choice by hand wins over the card's setting",
  !text(
    (await appliances({ ...TWO, view: "tonight" })).shadowRoot.innerHTML,
  ).includes("As usual"),
);
window.__sei.applianceView = null;
check(
  "appliances: a card set to open on tonight does",
  text(
    (await appliances({ ...TWO, view: "tonight" })).shadowRoot.innerHTML,
  ).includes("As usual"),
);
window.SolarDash.jump("sunrise");
check(
  "appliances: jumping to tonight from the Now card switches to tonight",
  text(await redraw(day)).includes("As usual"),
);
window.__sei.applianceView = { view: "today", phase: "tonight" };
check(
  "appliances: a choice from the night before is forgotten by day",
  text(await redraw(day)).includes("1.0 kWh · 2.5 h"),
);
const untouched = text(await html("until-sunrise", TWO));
check(
  "the until sunrise card keeps its own title",
  untouched.includes("Until sunrise") && !untouched.includes("Tonight Today"),
);

// The scenario lab: the year with the card's starting values.
const LAB = { extra_battery_kwh: 5, battery_price_per_kwh: 400 };
const drawLab = async (config) => {
  const card = new (registry.get("solar-energy-insights-scenario-lab"))();
  card.setConfig(config);
  for (let k = 0; k < 6; k++) {
    card.hass = hass;
    await settle();
  }
  return card;
};
const labCard = await drawLab(LAB);
const lab = text(labCard.shadowRoot.innerHTML);
check(
  "the scenario lab compares the year as it is and with more battery",
  lab.includes("Bought from the grid") &&
    lab.includes("900 kWh") &&
    lab.includes("700 kWh") &&
    lab.includes("245 of 365"),
);
check(
  "and says what it saves and when it pays back",
  lab.includes("saves about") && lab.includes("paid back in 33.3 years"),
);
check(
  "and how much of the year was recorded",
  lab.includes("197 days recorded, 168 filled"),
);
check(
  "and what each size of battery would save, against what it must to pay back",
  scenarioCalls.at(-1).battery_curve === true &&
    lab.includes("Saving per year by extra battery") &&
    lab.includes("Going from +5 to +10 kWh adds about") &&
    lab.includes("pay for itself in 15 years"),
);
const noCurve = await drawLab({ ...LAB, battery_curve: false });
check(
  "the size curve can be switched off",
  !text(noCurve.shadowRoot.innerHTML).includes("Saving per year by extra"),
);
// Dragging the slider shows its value at once, without asking again.
const asked = scenarioCalls.length;
const before = labCard.shadowRoot.innerHTML;
labCard.shadowRoot.fire("input", {
  dataset: { lab: "battery" },
  value: "7.5",
  type: "range",
});
check(
  "a slider shows the value it is moving to",
  labCard.shadowRoot.found.battery?.textContent === "+7.5 kWh" &&
    labCard.shadowRoot.innerHTML === before &&
    scenarioCalls.length === asked,
);
// Letting go asks for that value and keeps it.
labCard.shadowRoot.fire("change", {
  dataset: { lab: "battery" },
  value: "7.5",
  type: "range",
});
for (let k = 0; k < 4; k++) {
  labCard.hass = hass;
  await settle();
}
check(
  "letting go replays the year with it",
  scenarioCalls.some((c) => c.extra_battery_kwh === 7.5) &&
    text(labCard.shadowRoot.innerHTML).includes("+7.5 kWh"),
);
const reloaded = text((await drawLab(LAB)).shadowRoot.innerHTML);
check(
  "and a reload keeps what was set",
  reloaded.includes("+7.5 kWh") && reloaded.includes("7.5 kWh more battery"),
);
const other = text(
  (await drawLab({ ...LAB, extra_battery_kwh: 3 })).shadowRoot.innerHTML,
);
check("another card keeps its own", other.includes("+3 kWh"));

// With a heat pump: its heat, electricity and roof share, against gas.
const pumpCard = await drawLab({
  heat_loss_w_per_k: 150,
  heating_limit_c: 12.5,
  gas_price: 0.11,
});
const pumpText = text(pumpCard.shadowRoot.innerHTML);
check(
  "a heat pump shows its heat, its electricity and its roof share",
  pumpText.includes("12,400 + 3,000 kWh") &&
    pumpText.includes("4,800 kWh, SPF 3.2") &&
    pumpText.includes("22%") &&
    pumpText.includes("from the roof"),
);
check(
  "with a common flow temperature",
  scenarioCalls.at(-1).design_flow_c === 45 &&
    !("design_outdoor_c" in scenarioCalls.at(-1)),
);
// House Fingerprint's measurement is where the flow temperature starts.
const plainStates = hass.states;
hass.entities = {
  "sensor.flow": {
    platform: "house_fingerprint",
    translation_key: "needed_flow",
  },
};
hass.states = {
  ...plainStates,
  "sensor.flow": { state: "56.7", attributes: { design_temperature: -14 } },
};
await drawLab({ heat_loss_w_per_k: 151 });
check(
  "a measured flow temperature is where the lab starts",
  scenarioCalls.some(
    (c) =>
      c.heat_loss_w_per_k === 151 &&
      c.design_flow_c === 57 &&
      c.design_outdoor_c === -14,
  ),
);
await drawLab({ heat_loss_w_per_k: 152, design_flow_c: 40 });
check(
  "but the card's own setting comes first",
  scenarioCalls.some(
    (c) =>
      c.heat_loss_w_per_k === 152 &&
      c.design_flow_c === 40 &&
      !("design_outdoor_c" in c),
  ),
);
delete hass.entities;
hass.states = plainStates;
check(
  "and what it saves against gas",
  pumpText.includes("gas for the same heat costs") &&
    pumpText.includes("it saves about"),
);
const sent = scenarioCalls.find((c) => c.heat_loss_w_per_k === 150);
check(
  "and asks with the hot water and the heating limit",
  sent.heating_limit_c === 12.5 &&
    sent.hot_water_kwh_per_day === 8 &&
    sent.gas_price === 0.11,
);
check(
  "the months are drawn",
  (pumpCard.shadowRoot.innerHTML.match(/<rect/g) || []).length >= 24,
);
pumpCard.shadowRoot.fire("input", {
  dataset: { lab: "loss" },
  value: "200",
  type: "range",
});
check(
  "moving the heat loss shows the year's heat before asking",
  pumpCard.shadowRoot.found.loss?.textContent === "200 W/K" &&
    pumpCard.shadowRoot.found.estimate?.textContent.includes(
      // 200 W/K × 82,000 Kh at 12.5 °C
      "16,400 kWh of heating",
    ),
);
pumpCard.shadowRoot.fire("input", {
  dataset: { lab: "bill" },
  value: "29000",
  type: "number",
});
check(
  "a year's gas gives today's heat loss",
  // (29,000 × 0.9 − 8 × 365) / 91,000 Kh = 254.7 W/K
  pumpCard.shadowRoot.found.bill?.innerHTML.includes("255 W/K"),
);
// Scenes: any card can sit on a tinted tile with a scene along its bottom edge.
const SD = window.SolarDash;
for (const kind of [
  "day",
  "dusk",
  "night",
  "morning",
  "home",
  "money",
  "trophy",
  "battery",
  "climate",
]) {
  const art = SD.scene(kind);
  check(
    kind + ": a scene is one svg in shades of its tint",
    art.startsWith("<svg") &&
      art.endsWith("</svg>") &&
      !art.includes("undefined") &&
      !art.includes("NaN"),
  );
}
check(
  "an unknown scene falls back to the night",
  SD.scene("x") === SD.scene("night"),
);
check(
  "shades mix with black and white",
  SD.shade("#808080", 0.5) === "#404040" &&
    SD.shade("#000000", 2) === "#ffffff",
);
const sceneHtml = await html("forecast-trust", { scene: "night" });
check(
  "a card with a scene takes its tint and draws it",
  sceneHtml.includes("background:" + SD.tint("night")) &&
    sceneHtml.includes('preserveAspectRatio="xMidYMax slice"'),
);
check(
  "a tint of its own wins",
  (await html("forecast-trust", { scene: "night", tint: "#123456" })).includes(
    "background:#123456",
  ),
);
check(
  "and without either the card looks as before",
  !(await html("forecast-trust", {})).includes("xMidYMax slice"),
);
// At a glance: now, tonight and the next day in one row.
check(
  "the glance card is defined",
  registry.has("solar-energy-insights-glance"),
);
window.__sei.todayH = null;
const glanceRaw = await html("glance", {});
const glance = text(glanceRaw);
check(
  "glance: the battery, tonight and the solar, by day",
  glance.includes("Battery") &&
    glance.includes("Tonight") &&
    glance.includes("Solar today") &&
    !glance.includes("Tomorrow"),
);
check(
  "glance: the battery's charge, in the integration's words",
  glance.includes("68 %") &&
    glance.includes("No more charging today") &&
    !glance.includes("full ~"),
);
check(
  "glance: a borderline night counts the nights that last",
  glance.includes("7 /14") && glance.includes("recent nights last"),
);
check(
  "glance: today's solar so far against the forecast",
  glance.includes("5.0 / 16 kWh") && /\d+ % of the forecast/.test(glance),
);
check(
  "glance: each tile draws its number as a bar, without pictures",
  (glanceRaw.match(/class="b"/g) || []).length === 3 &&
    !glanceRaw.includes("xMidYMax slice"),
);
{
  // On the grid already: since when
  const { night, costs } = data.plan;
  const spent = {
    lasts: false,
    reserve_at: "2026-01-01T00:00:00Z",
    grid_kwh: 0.3,
  };
  data.plan.night = { ...night, outlook: "grid", typical: spent };
  data.plan.costs = { ...costs, night_grid: 0.08 };
  window.__sei.plan = null;
  const since = new Date(2026, 11, 31, 5, 40).toISOString();
  const without = text(await html("glance", {}));
  check(
    "glance: on the grid, without a time if it isn't known",
    without.includes("0.3 kWh grid · €0.08 until sunrise"),
    without,
  );
  data.plan.grid_since = since;
  window.__sei.plan = null;
  const known = text(await html("glance", {}));
  check(
    "glance: on the grid since when",
    known.includes("since 05:40 · 0.3 kWh grid · €0.08 to sunrise"),
    known,
  );
  data.plan.night = night;
  data.plan.costs = costs;
  delete data.plan.grid_since;
  window.__sei.plan = null;
}
// After sunset the solar tile turns to tomorrow, whatever hour the tests run at
{
  const states = data.states;
  const OWN = "sensor.solar_energy_insights_solar_forecast_today";
  const SUMMARY = Object.keys(states).find((id) => id.endsWith("_summary"));
  const day = states[SUMMARY],
    before = states[OWN],
    getHours = Date.prototype.getHours;
  Date.prototype.getHours = () => 20;
  const said = (label, note) => ({ label, tone: "warn", main: "long", note });
  states[SUMMARY] = {
    state: "evening",
    attributes: {
      ...day.attributes,
      rows: [
        said("Battery", "Reserve reached"),
        said("Tomorrow", "battery likely 10–45%"),
      ],
    },
  };
  states[OWN] = { state: "5.6", attributes: { tomorrow_kwh: 7.8 } };
  const evening = await draw("glance");
  check(
    "glance: tomorrow's forecast in the evening",
    evening.includes("Tomorrow") && evening.includes("7.8 kWh"),
  );
  check(
    "glance: each tile says the row's short text",
    evening.includes("Reserve reached") &&
      evening.includes("battery likely 10–45%") &&
      !evening.includes("long"),
  );
  states[SUMMARY].attributes.faults = {
    night: { text: "Power outage", tone: "bad" },
    solar: { text: "String 3 overcurrent", tone: "bad" },
  };
  const wrong = await draw("glance");
  check(
    "glance: a fault takes its tile's words",
    wrong.includes("Power outage") &&
      wrong.includes("String 3 overcurrent") &&
      !wrong.includes("battery likely"),
  );
  delete states[OWN];
  check(
    "glance: and without the integration's own forecast",
    (await draw("glance")).includes("Tomorrow"),
  );
  if (before) states[OWN] = before;
  states[SUMMARY] = day;
  Date.prototype.getHours = getHours;
}
const liveHass = {
  ...hass,
  states: {
    ...hass.states,
    "sensor.house_power": { state: "724", attributes: {} },
    "sensor.battery_power": { state: "-729", attributes: {} },
    "sensor.ecoflow_powerocean_grid_power": { state: "6", attributes: {} },
    "sensor.solar_power": {
      state: "0",
      attributes: { unit_of_measurement: "W" },
    },
  },
};
window.SolarDash.config().entities.solar_power = "sensor.solar_power";
const glanceLive = async (config) => {
  const card = new (registry.get("solar-energy-insights-glance"))();
  card.setConfig(config);
  for (let k = 0; k < 6; k++) {
    card.hass = liveHass;
    await settle();
  }
  return text(card.shadowRoot.innerHTML);
};
const onBattery = await glanceLive({
  house_power: "sensor.house_power",
  battery_power: "sensor.battery_power",
});
check(
  "glance: the live strip shows solar, battery and grid",
  onBattery.includes("Solar") &&
    onBattery.includes("↑729") &&
    onBattery.includes("Grid"),
);
check(
  "glance: an inverted battery sensor charges instead",
  (
    await glanceLive({
      house_power: "sensor.house_power",
      battery_power: "sensor.battery_power",
      invert_battery: true,
    })
  ).includes("↓729"),
);
check(
  "glance: the live strip can go",
  !(await glanceLive({ live: false })).includes("Grid"),
);
check(
  "glance: tiles jump unless told not to",
  (await html("glance", {})).includes('data-jump="sunrise"') &&
    !(await html("glance", { tap: "none" })).includes("data-jump"),
);
delete window.SolarDash.config().entities.solar_power;
// Pages: buttons between a dashboard's pages, the open one marked.
const PAGES = {
  pages: [
    { name: "Overview", path: "solar" },
    { name: "History", path: "solar-history", icon: "mdi:chart-bar" },
    { name: "Energy", path: "/energy" },
  ],
};
window.location = { pathname: "/dashboard-home/solar-history" };
let pushed = null;
window.history = { pushState: (_s, _t, url) => (pushed = url) };
const pagesCard = new (registry.get("solar-energy-insights-pages"))();
pagesCard.setConfig(PAGES);
pagesCard.hass = hass;
await settle();
const pagesHtml = pagesCard.shadowRoot.innerHTML;
check(
  "pages: a button for each, within the same dashboard or a whole one",
  pagesHtml.includes('href="/dashboard-home/solar"') &&
    pagesHtml.includes('href="/dashboard-home/solar-history"') &&
    pagesHtml.includes('href="/energy"'),
);
check(
  "pages: the open one is marked, and only it",
  (pagesHtml.match(/aria-current="page"/g) || []).length === 1 &&
    /aria-current="page"[^>]*>[^<]*<ha-icon[^>]*><\/ha-icon>History/.test(
      pagesHtml,
    ),
);
check(
  "pages: they wrap rather than scroll",
  pagesHtml.includes("flex-wrap:wrap"),
);
let changed = 0;
window.addEventListener("location-changed", () => changed++);
pagesCard.shadowRoot.fire("click", { dataset: { page: "solar" } });
check(
  "pages: a tap opens the page in place",
  pushed === "/dashboard-home/solar" && changed === 1,
);
check(
  "pages: without pages the card says what to do",
  text(await html("pages", {})).includes("Add the pages"),
);
// Today's energy: the house's sources and the solar's uses, as two bars.
const energy = text(await html("energy", {}));
check(
  "energy: without battery counters, own power and the grid",
  energy.includes("Today's energy") &&
    energy.includes("House used 10 kWh") &&
    energy.includes("Own power 7.0 70 %") &&
    energy.includes("Grid 3.0 30 %"),
);
check(
  "energy: and the solar split between the house and the grid",
  energy.includes("Solar made 5.0 kWh") &&
    energy.includes("House and battery 5.0 100 %"),
);
check("energy: autarky beside the title", energy.includes("70 % autarky"));
check(
  "energy: which can go",
  !text(await html("energy", { shares: false })).includes("autarky"),
);
window.SolarDash.config().entities.battery_discharged = "sensor.bat_discharged";
window.SolarDash.config().entities.battery_charged = "sensor.bat_charged";
window.__sei.todayH = null;
const energyBat = text(await html("energy", { title: "Energy" }));
check(
  "energy: with battery counters, solar, battery and grid",
  energyBat.includes("Energy") &&
    energyBat.includes("Solar 7.0 70 %") &&
    energyBat.includes("Battery 0.0 0 %") &&
    energyBat.includes("House 5.0 100 %"),
);
delete window.SolarDash.config().entities.battery_discharged;
delete window.SolarDash.config().entities.battery_charged;
// Daily counters are read live, so the hour in progress counts.
window.SolarDash.config().today = {
  solar: "sensor.t_solar",
  house: "sensor.t_house",
  import: "sensor.t_import",
  export: "sensor.t_export",
};
Object.assign(hass.states, {
  "sensor.t_solar": {
    state: "5.5",
    attributes: { unit_of_measurement: "kWh" },
  },
  "sensor.t_house": {
    state: "6850",
    attributes: { unit_of_measurement: "Wh" },
  },
  "sensor.t_import": {
    state: "4.45",
    attributes: { unit_of_measurement: "kWh" },
  },
  "sensor.t_export": { state: "unavailable", attributes: {} },
});
window.__sei.todayH = null;
const energyLive = text(await html("energy", {}));
check(
  "energy: daily counters read live, in kWh whatever their unit",
  energyLive.includes("Solar made 5.5 kWh") &&
    energyLive.includes("House used 6.9 kWh") &&
    energyLive.includes("Grid 4.5 65 %"),
);
check(
  "energy: a counter without a number falls back to the hours",
  energyLive.includes("Grid 0.0"),
);
delete window.SolarDash.config().today;
// Until the cutoff hour, the night since last sunset: the evening faded, then
// a line at midnight, then today. It is 09:10.
hass.states["sun.sun"] = {
  state: "below_horizon",
  attributes: { next_setting: new RealDate(2026, 10, 2, 16, 30).toISOString() },
};
const fullDay = hass.callWS;
hass.callWS = async (q) => {
  if (q.type !== "recorder/statistics_during_period") return fullDay(q);
  const out = {};
  for (const id of q.statistic_ids) {
    out[id] = Array.from({ length: 24 }, (_, h) => {
      const start = new RealDate(q.start_time).getTime() + h * 3600e3;
      return {
        start,
        end: start + 3600e3,
        change: id.includes("house") ? 1.0 : id.includes("import") ? 0.3 : 0,
        mean: 50,
      };
    });
  }
  return out;
};
const yday = new RealDate(2026, 10, 1);
const ydayIso = window.SolarDash.isoDay(yday);
delete window.__solarDash.hourlyP[ydayIso];
delete window.__solarDash.hourly[ydayIso];
window.__sei.nightH = null;
const night = text(await html("energy", { night_until: 10 }));
check(
  "energy: before the cutoff, the house's use since last sunset",
  night.includes("Used since sunset 18 kWh") && !night.includes("House used"),
  night,
);
check(
  "energy: split at midnight into the evening and the night so far",
  night.includes("Evening 7.5 · 16:30–24:00") &&
    night.includes("Night 10 · 00:00–09:10"),
  night,
);
check(
  "energy: its sources over both",
  night.includes("Own power 12 70 %") && night.includes("Grid 5.3 30 %"),
  night,
);
check(
  "energy: from the cutoff on, today only",
  text(await html("energy", {})).includes("House used 10 kWh") &&
    text(await html("energy", { night_until: 0 })).includes(
      "House used 10 kWh",
    ),
);
hass.callWS = fullDay;
delete hass.states["sun.sun"];
// Two cards with other appliances each keep their own answers, asked once.
const washer = {
  appliances: [
    { name: "Washer", icon: "mdi:washing-machine", kwh: 1, hours: 2 },
  ],
};
const dryer = {
  appliances: [{ name: "Dryer", icon: "mdi:tumble-dryer", kwh: 3, hours: 2 }],
};
const askedBefore = tonightCalls.length;
const washerCard = text(await draw("until-sunrise", washer));
const dryerCard = text(await draw("until-sunrise", dryer));
await draw("until-sunrise", washer);
await draw("until-sunrise", dryer);
check(
  "two cards with other appliances each ask once",
  tonightCalls.length - askedBefore === 2 &&
    washerCard.includes("Washer") &&
    dryerCard.includes("Dryer"),
);
// A request that never answers gives up, so a card asks again instead of waiting for good
const never = new Promise(() => {});
let gaveUp = null;
await window.SolarDash.within(never, 20, "The test").catch(
  (e) => (gaveUp = e.message),
);
check(
  "a request without an answer gives up",
  gaveUp === "The test took too long",
);
check(
  "an answer in time comes through",
  (await window.SolarDash.within(Promise.resolve(7), 50)) === 7,
);
console.log("ok");
