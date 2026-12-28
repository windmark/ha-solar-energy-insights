// The cards that began as dashboard tiles (Power, Solar today, Battery over
// time, Would a bigger battery pay?), in Node with a minimal stand-in for the
// browser and generated statistics: they draw with only the integration's
// settings, and the optional settings add their parts.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const check = (what, ok, more) => {
  if (!ok) {
    console.error("FAILED: " + what + (more ? "\n" + more : ""));
    process.exit(1);
  }
};
const NOW = new Date("2026-07-15T13:20:00+02:00").getTime();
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
    this.isConnected = true;
  }
  attachShadow() {
    let html = "";
    this.shadowRoot = {
      get innerHTML() {
        return html;
      },
      set innerHTML(v) {
        html = v;
      },
      appendChild() {},
      addEventListener() {},
      querySelector: () => null,
    };
    return this.shadowRoot;
  }
  addEventListener(type, f) {
    (this.listeners[type] = this.listeners[type] || []).push(f);
  }
  dispatchEvent(ev) {
    (this.dispatched = this.dispatched || []).push(ev);
  }
  // A tap on a part of the card marked with `attr`.
  tap(attr, value) {
    const target = { getAttribute: (a) => (a === attr ? value : null) };
    const ev = { clientX: 0, clientY: 0, composedPath: () => [target] };
    (this.listeners.pointerdown || []).forEach((f) => f(ev));
    (this.listeners.pointerup || []).forEach((f) => f(ev));
  }
}
globalThis.HTMLElement = Element;
globalThis.CustomEvent = class {
  constructor(type, o) {
    this.type = type;
    this.detail = o && o.detail;
  }
};
const stored = new Map();
const popups = [];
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
  addEventListener() {},
  dispatchEvent() {},
};
globalThis.localStorage = window.localStorage;
globalThis.customElements = window.customElements;
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (h) => clearTimeout(h);
globalThis.innerHeight = 800;
// The popup's overlay: enough of an element for it to draw into.
const node = () => {
  const n = {
    style: {},
    innerHTML: "",
    textContent: "",
    clientWidth: 600,
    children: {},
    listeners: {},
    addEventListener(t, f) {
      (n.listeners[t] = n.listeners[t] || []).push(f);
    },
    querySelector(sel) {
      return (n.children[sel] = n.children[sel] || node());
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 300 }),
    setPointerCapture() {},
    remove() {
      n.removed = true;
    },
  };
  return n;
};
globalThis.document = {
  hidden: false,
  body: {
    appendChild: (n) => popups.push(n),
  },
  getElementById: (id) => popups.find((p) => p.id === id && !p.removed) || null,
  createElement: () => node(),
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
};
for (const f of ["solar-chart.js", "solar-energy-insights.js"])
  eval(
    fs.readFileSync(
      path.join(ROOT, "custom_components/solar_energy_insights/frontend", f),
      "utf8",
    ),
  );

// ── A home: the integration's settings, and the states the cards read ──────
const P = "sensor.inv_";
const CONFIG = {
  entities: {
    solar: P + "solar_total",
    house: P + "house_total",
    import: P + "import_total",
    export: P + "export_total",
    soc: P + "soc",
    battery_capacity: P + "capacity",
    solar_power: P + "solar_power",
    grid_power: P + "grid_power",
    battery_charged: P + "charged_total",
    battery_discharged: P + "discharged_total",
    solcast_today: "sensor.solcast_today",
    solcast_tomorrow: "sensor.solcast_tomorrow",
    solcast_days: ["sensor.solcast_day_3"],
  },
  today: {
    solar: P + "solar_today",
    import: P + "import_today",
    export: P + "export_today",
  },
  prices: { buy: null, sell: null, buy_ct: 32, sell_ct: 7.9 },
  own: {},
  history: {},
  history_start: "2025-07-01",
  strings: [
    {
      n: 1,
      name: "PV1",
      power: P + "pv1_power",
      kwp: 5.06,
      energy: "sensor.solar_energy_insights_pv1_energy_today",
    },
    {
      n: 2,
      name: "PV2",
      power: P + "pv2_power",
      kwp: 3.68,
      energy: "sensor.solar_energy_insights_pv2_energy_today",
    },
  ],
  roofs: [],
  forecasts: {},
  solar_from_kw: 1.5,
};
const st = (state, attributes = {}) => ({ state: String(state), attributes });
const half = (day, scale) =>
  Array.from({ length: 48 }, (_, k) => {
    const t = new RealDate(day + "T00:00:00+02:00").getTime() + k * 1800e3;
    const h = k / 2;
    const v =
      h > 6 && h < 20
        ? Math.max(0, Math.sin(((h - 6) / 14) * Math.PI) * scale)
        : 0;
    return {
      period_start: new RealDate(t).toISOString(),
      pv_estimate: v,
      pv_estimate10: v * 0.7,
      pv_estimate90: v * 1.2,
    };
  });
const states = {
  [P + "soc"]: st(64, { unit_of_measurement: "%" }),
  [P + "capacity"]: st(10240, { unit_of_measurement: "Wh" }),
  [P + "solar_power"]: st(5200, { unit_of_measurement: "W" }),
  [P + "grid_power"]: st(-1500, { unit_of_measurement: "W" }),
  [P + "charged_total"]: st(2400, { unit_of_measurement: "kWh" }),
  [P + "discharged_total"]: st(2160, { unit_of_measurement: "kWh" }),
  [P + "solar_today"]: st(21.4, { unit_of_measurement: "kWh" }),
  [P + "pv1_power"]: st(3100, { unit_of_measurement: "W" }),
  [P + "pv2_power"]: st(2100, { unit_of_measurement: "W" }),
  "sensor.solar_energy_insights_pv1_energy_today": st(12.6, {
    unit_of_measurement: "kWh",
  }),
  "sensor.solar_energy_insights_pv2_energy_today": st(8.8, {
    unit_of_measurement: "kWh",
  }),
  "sensor.solcast_today": st(38.5, {
    estimate: 38.5,
    estimate10: 30,
    estimate90: 44,
    detailedForecast: half("2026-07-15", 7),
  }),
  "sensor.solcast_tomorrow": st(41.2, {
    estimate: 41.2,
    estimate10: 33,
    estimate90: 47,
    detailedForecast: half("2026-07-16", 7.4),
  }),
  "sensor.solcast_day_3": st(12.1, {
    estimate: 12.1,
    estimate10: 8,
    estimate90: 18,
  }),
  "select.solcast_pv_forecast_use_forecast_field": st("estimate10"),
  "sun.sun": st("above_horizon", {
    next_rising: "2026-07-16T05:21:00+02:00",
    next_setting: "2026-07-15T21:12:00+02:00",
  }),
  "input_number.upgrade_kwh": st(8),
  "input_number.upgrade_price": st(1800),
};
// Statistics for any id and period: a sunny day's shape, every day the same.
const asked = [];
const stats = (q) => {
  asked.push(q);
  const step = {
    "5minute": 300e3,
    hour: 3600e3,
    day: 864e5,
    month: 30 * 864e5,
  }[q.period];
  const a = new RealDate(q.start_time).getTime(),
    b = q.end_time ? new RealDate(q.end_time).getTime() : NOW;
  const out = {};
  for (const id of q.statistic_ids) {
    const rows = [];
    for (let t = a; t < b && rows.length < 20000; t += step) {
      const h = new RealDate(t).getHours() + new RealDate(t).getMinutes() / 60;
      const sun = h > 6 && h < 20 ? Math.sin(((h - 6) / 14) * Math.PI) : 0;
      const per = step / 3600e3;
      const change = id.includes("import")
        ? (sun ? 0 : 0.4) * per
        : id.includes("export")
          ? sun * 3 * per
          : id.includes("charged")
            ? sun * 1.2 * per
            : id.includes("discharged")
              ? (sun ? 0 : 0.6) * per
              : sun * 5 * per;
      const mean = id.includes("soc") ? 30 + sun * 60 : sun * 5;
      rows.push({
        start: t,
        end: t + step,
        change,
        mean,
        min: mean,
        max: mean,
      });
    }
    out[id] = rows;
  }
  return out;
};
// Every state since midnight, in the sensors' own unit (W): one each 5 minutes.
const historyRows = (q) => {
  const a = new RealDate(q.start_time).getTime(),
    b = new RealDate(q.end_time).getTime();
  const out = {};
  for (const id of q.entity_ids) {
    const v = parseFloat(states[id]?.state);
    if (!Number.isFinite(v)) continue;
    out[id] = [];
    for (let t = a; t <= b; t += 300e3)
      out[id].push({ s: String(v), lu: t / 1000 });
  }
  return out;
};
const hass = {
  states,
  config: { currency: "EUR" },
  callWS: async (q) =>
    q.type === "solar_energy_insights/config"
      ? CONFIG
      : q.type === "solar_energy_insights/plan"
        ? {
            at: new RealDate(NOW).toISOString(),
            sunset: "2026-07-15T21:12:00+02:00",
            sunrise: "2026-07-16T05:21:00+02:00",
            curve: [
              ["2026-07-15T13:20:00+02:00", 64],
              ["2026-07-15T16:00:00+02:00", 100],
              ["2026-07-16T05:00:00+02:00", 40],
            ],
            charge: { full_at: "2026-07-15T16:00:00+02:00" },
            charge_limit_pct: 100,
          }
        : q.type === "recorder/statistics_during_period"
          ? stats(q)
          : q.type === "history/history_during_period"
            ? historyRows(q)
            : {},
};
const settle = () => new Promise((r) => setTimeout(r, 5));
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const card = async (key, config = {}, rounds = 12) => {
  const c = new (registry.get("solar-energy-insights-" + key))();
  c.setConfig(config);
  for (let k = 0; k < rounds; k++) {
    c.hass = hass;
    await settle();
  }
  return c;
};
const html = (c) => c.shadowRoot.innerHTML;
// DUMP=dir writes each card as drawn, to look at in a browser.
const dump = (name, c) => {
  if (process.env.DUMP)
    fs.writeFileSync(path.join(process.env.DUMP, name + ".html"), html(c));
};
await window.SolarDash.loadConfig(hass);

check(
  "the four cards are defined",
  ["power", "solar-today", "battery-over-time", "battery-upgrade"].every((k) =>
    registry.has("solar-energy-insights-" + k),
  ),
);

// ── Power ─────────────────────────────────────────────────────────────────
{
  const c = await card("power");
  dump("power", c);
  const h = html(c),
    t = text(h);
  check(
    "power: the last and next 24 hours",
    t.includes("Last 24 h · next 24 h"),
    t,
  );
  check(
    "power: battery, solar and forecast drawn, no house without its power",
    t.includes("Battery") &&
      t.includes("Solar") &&
      t.includes("Forecast") &&
      !t.includes("House"),
    t,
  );
  check(
    "power: when the battery is full, from the plan",
    t.includes("full 16:00"),
    t,
  );
  check(
    "power: when the sun reaches the level in the settings",
    / 1\.5 kW ~/.test(t),
    t,
  );
  check(
    "power: the footer's battery facts from the settings",
    t.includes("10.2 kWh") &&
      t.includes("211 cycles") &&
      t.includes("90 % round trip"),
    t,
  );
  check(
    "power: the means in kW",
    asked.some((q) => q.units?.power === "kW"),
  );
  c.tap("data-span", "4");
  await settle();
  c.hass = hass;
  await settle();
  check(
    "power: 8 h switches to 4 h either side",
    text(html(c)).includes("4 h back · 4 h ahead"),
  );
  check("power: and is remembered", stored.get("sei_power_span") === "4");
  c.tap("data-zoom", "1");
  await settle();
  await settle();
  check(
    "power: tapping the chart opens the zoomable one",
    popups.some((p) => p.id === "sei-power-pop"),
  );
  const pop = popups.find((p) => p.id === "sei-power-pop");
  check(
    "power: it opens on the card's span",
    pop.innerHTML.includes("Reset zoom"),
  );
  pop.remove();

  const full = await card("power", {
    battery_power: P + "battery_power",
    battery_temperature: P + "battery_temp",
    battery_modules: [P + "m1", P + "m2"],
  });
  states[P + "battery_power"] = st(1200, { unit_of_measurement: "W" });
  states[P + "battery_temp"] = st(24, { unit_of_measurement: "°C" });
  states[P + "m1"] = st(63);
  states[P + "m2"] = st(66);
  full.hass = hass;
  await settle();
  full.hass = hass;
  await settle();
  dump("power-full", full);
  const ft = text(html(full));
  check(
    "power: the house worked out from solar, grid and battery",
    ft.includes("House"),
    ft,
  );
  check(
    "power: the optional footer facts",
    ft.includes("2 modules within 3 %") && ft.includes("24 °C"),
    ft,
  );
  // Asleep, the inverter reports zeros for what it can't measure
  const SUMMARY = "sensor.solar_energy_insights_summary";
  const before = states[SUMMARY];
  states[SUMMARY] = st("evening", { battery_state: "asleep" });
  full.hass = { ...hass };
  await settle();
  const asleep = text(html(full));
  check(
    "power: a sleeping battery's zeros are left out",
    asleep.includes("kWh · asleep · ") &&
      !asleep.includes("modules") &&
      !asleep.includes("°C"),
    asleep,
  );
  if (before) states[SUMMARY] = before;
  else delete states[SUMMARY];
}

// ── Solar today ───────────────────────────────────────────────────────────
{
  const c = await card("solar-today");
  dump("solar-today", c);
  const t = text(html(c));
  check(
    "solar today: today's yield from the daily counter",
    t.includes("21.4 kWh today"),
    t,
  );
  check(
    "solar today: the forecast and its range",
    t.includes("likely 30–44"),
    t,
  );
  check("solar today: still to come", /\d+\.\d kWh still to come/.test(t), t);
  check(
    "solar today: each string's share and yield per kWp",
    t.includes("PV1") && t.includes("12.6") && t.includes("/kWp"),
    t,
  );
  check(
    "solar today: the three views",
    t.includes("Strings") && t.includes("Hourly") && t.includes("Week"),
    t,
  );
  check(
    "solar today: the hours from the sun",
    html(c).includes(">04h<") && html(c).includes(">20h<"),
  );
  c.tap("data-view", "week");
  await settle();
  c.hass = hass;
  await settle();
  dump("solar-week", c);
  const w = text(html(c));
  check(
    "solar today: the week ahead",
    w.includes("Next 7 days") && w.includes("Today") && w.includes("41"),
    w,
  );
  c.tap("data-view", "hourly");
  for (let k = 0; k < 6; k++) {
    c.hass = hass;
    await settle();
  }
  dump("solar-hourly", c);
  check("solar today: per hour", text(html(c)).includes("Today per hour"));
  // The integration's own forecast: the headline, its range, "so far" and the
  // chart all come from it, not from Solcast's
  const OWN = "sensor.solar_energy_insights_solar_forecast_today";
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  states[OWN] = st(24, {
    remaining_kwh: 4,
    tomorrow_kwh: 9,
    low_kwh: 12,
    high_kwh: 44,
    solcast_kwh: 38.5,
    reason: "grey spell",
    // 21.4 made, twice what this has by now
    half_hours: [
      [midnight.toISOString(), 21.4],
      [new Date(midnight.getTime() + 23.5 * 3600e3).toISOString(), 26.6],
    ],
  });
  const mine = text(html(await card("solar-today")));
  check(
    "solar today: one forecast throughout",
    mine.includes("Forecast 24.0 kWh , likely 12–44") &&
      mine.includes("+100 % so far") &&
      mine.includes("Solcast 38.5 · grey spell"),
    mine,
  );
  // Every other card goes by the same total and the same forecast
  const SD = window.SolarDash;
  const day = states["sensor.solcast_today"].attributes.detailedForecast;
  const shown = new Date(
    day[Math.floor(day.length / 2)].period_start,
  ).getTime();
  states[OWN].attributes.solcast_tomorrow_kwh = 18;
  states[OWN].attributes.half_hours.push([new Date(shown).toISOString(), 0.7]);
  const theirs = states["sensor.solcast_tomorrow"].attributes.detailedForecast;
  const mineNow = SD.forecastSlots(states);
  const noon = theirs[Math.floor(theirs.length / 2)];
  check(
    "one forecast: tomorrow scaled to the integration's own total",
    Math.abs(
      mineNow.find((p) => p.t === new Date(noon.period_start).getTime()).v -
        noon.pv_estimate / 2,
    ) < 1e-9,
  );
  check(
    "one forecast: today by the integration's half hours",
    mineNow.find((p) => p.t === shown).v === 0.7,
  );
  states[OWN].attributes.half_hours.pop();
  await SD.loadFc(hass);
  const today = [
    midnight.getFullYear(),
    String(midnight.getMonth() + 1).padStart(2, "0"),
    String(midnight.getDate()).padStart(2, "0"),
  ].join("-");
  check(
    "one forecast: History's hours of today too",
    Math.abs(SD.fcHourly({}, today)[0] - 10.7) < 1e-9,
  );
  check(
    "one total: today's counter as it reads now",
    SD.todayTotals(hass).total("solar") === 21.4,
  );
  const top = text(html(await card("glance")));
  check(
    "one total: at a glance has Solar today's kWh",
    top.includes("21 / 24 kWh") || top.includes("Tomorrow"),
    top,
  );
  states[OWN] = st(21.4, { ...states[OWN].attributes, remaining_kwh: 0 });
  const done = text(html(await card("solar-today")));
  check(
    "solar today: once the sun is down, how the day did",
    done.includes("+100 % against the forecast") &&
      !done.includes("Forecast 21.4"),
    done,
  );
  const MORNING = "sensor.solar_energy_insights_morning_forecast";
  const kept = states[MORNING];
  const moh = new Array(24).fill(0);
  moh[0] = 14;
  states[MORNING] = st(14, { today: { d: today, mo: 14, moh } });
  const by6 = text(html(await card("solar-today")));
  check(
    "solar today: held against the 06:00 forecast, which can't move",
    by6.includes("+53 % on the 06:00 forecast") &&
      by6.includes("06:00 said 14.0 · Solcast 38.5") &&
      !by6.includes("grey spell"),
    by6,
  );
  if (kept) states[MORNING] = kept;
  else delete states[MORNING];
  delete states[OWN];
  const set = await card("solar-today", {
    hours: "7-17",
    forecast_field: "estimate",
  });
  check(
    "solar today: hours from the card",
    html(set).includes(">07h<") && html(set).includes(">15h<"),
    html(set).slice(0, 300),
  );
  set.tap("data-view", "strings");
  await settle();
  set.tap("data-zoom", "1");
  await settle();
  await settle();
  check(
    "solar today: the zoomable per-string chart",
    popups.some((p) => p.id === "sei-solar-pop" && !p.removed),
  );
  // Today's states come from the history in W, shown in kW: tap ten minutes ago
  const pop = popups.find((p) => p.id === "sei-solar-pop" && !p.removed);
  for (let k = 0; k < 10; k++) await settle();
  const chart = pop.querySelector(".zp-chart");
  const v0 = NOW - 3 * 3600e3,
    v1 = NOW + (3 * 3600e3 * 3) / 17;
  const x = 40 + ((NOW - 600e3 - v0) / (v1 - v0)) * (600 - 48);
  chart.listeners.pointerdown.forEach((f) => f({ pointerId: 1, clientX: x }));
  chart.listeners.pointerup.forEach((f) => f({ pointerId: 1, clientX: x }));
  const line = pop.querySelector(".zp-info").innerHTML;
  check(
    "solar today: the popup's strings today in kW",
    line.includes("5.20 kW") &&
      line.includes("PV1 3.10") &&
      line.includes("PV2 2.10"),
    line,
  );
  pop.remove();
}

// ── Battery over time ─────────────────────────────────────────────────────
{
  const c = await card("battery-over-time", {}, 40);
  dump("battery-over-time", c);
  const t = text(html(c));
  check("battery over time: the full cycles", t.includes("full cycles"), t);
  check(
    "battery over time: the per-month charts",
    t.includes("Full cycles per month") && t.includes("Round trip per month"),
    t,
  );
  check(
    "battery over time: the round trip, a year earlier too",
    t.includes("Round trip (discharged ÷ charged)"),
    t,
  );
}

// ── Would a bigger battery pay? ───────────────────────────────────────────
{
  const bare = await card("battery-upgrade", {}, 40);
  dump("upgrade-bare", bare);
  const b = text(html(bare));
  check(
    "upgrade: works with no offers",
    b.includes("+5 kWh would save about €"),
    b,
  );
  check("upgrade: no payback without a price", !b.includes("payback"), b);
  check(
    "upgrade: the curve and the ceiling",
    b.includes("Value per year by added capacity") && b.includes("unlimited"),
    b,
  );
  check(
    "upgrade: a full year lived stands for itself",
    b.includes("the months lived, replayed"),
    b,
  );
  const c = await card(
    "battery-upgrade",
    {
      offers: [
        { kwh: 5, price: 1700 },
        {
          kwh: "input_number.upgrade_kwh",
          price: "input_number.upgrade_price",
        },
        {
          kwh: "input_number.upgrade_kwh",
          price: "input_number.upgrade_price",
          modules: 2,
        },
      ],
      highlight: "input_number.upgrade_kwh",
      typical_kwh: [
        446, 653, 1074, 1461, 1667, 1810, 1828, 1570, 1172, 800, 470, 407,
      ],
      min_soc: 5,
      max_kw: 5,
    },
    40,
  );
  dump("upgrade", c);
  const t = text(html(c));
  check(
    "upgrade: each offer, the doubled one too",
    t.includes("+5 kWh · €1,700") &&
      t.includes("+8 kWh · €1,800") &&
      t.includes("+16 kWh · €3,600"),
    t,
  );
  check(
    "upgrade: the highlighted offer's verdict",
    /\+8 kWh (pays|wouldn)/.test(t),
    t,
  );
  check(
    "upgrade: a full year needs no estimate",
    t.includes("the months lived, replayed") &&
      !t.includes("0 months not lived"),
    t,
  );
  check(
    "upgrade: the last 30 days",
    t.includes("Days +8 kWh would have helped"),
    t,
  );
  check("upgrade: the data check", t.includes("Data check"), t);
  c.tap("data-more", "input_number.upgrade_price");
  check(
    "upgrade: tapping an offer opens its price",
    (c.dispatched || []).some(
      (e) =>
        e.type === "hass-more-info" &&
        e.detail.entityId === "input_number.upgrade_price",
    ),
  );
  // A day's square or a month's bar: its figures in a strip, on a tap
  check(
    "upgrade: no strip before a tap",
    !text(html(c)).includes("would have kept"),
  );
  c.tap("data-uppick", "d:29");
  await settle();
  check(
    "upgrade: a day's figures on a tap",
    /would have kept \d+\.\d kWh more of the solar · about €\d+\.\d\d/.test(
      text(html(c)),
    ),
    text(html(c)),
  );
  c.tap("data-uppick", "m:11");
  await settle();
  const tm = text(html(c));
  check(
    "upgrade: a month's figures replace the day's",
    /€\d+ with \+8 kWh/.test(tm) && !tm.includes("would have kept"),
    tm,
  );
  c.tap("data-uppick", "m:11");
  await settle();
  check(
    "upgrade: a second tap clears it",
    !/€\d+ with \+8 kWh/.test(text(html(c))),
  );
}

// ── A home with four months recorded ──────────────────────────────────────
{
  const young = await card(
    "battery-upgrade",
    {
      since: "2026-03-15",
      typical_kwh: [
        446, 653, 1074, 1461, 1667, 1810, 1828, 1570, 1172, 800, 470, 407,
      ],
    },
    40,
  );
  const t = text(html(young));
  check(
    "upgrade: the months not lived from the typical year",
    /estimate from your typical year for the \d+ months not lived yet/.test(t),
    t,
  );
  check(
    "upgrade: estimated months drawn dashed",
    html(young).includes("dashed"),
    "",
  );
  const bare = await card("battery-upgrade", { since: "2026-03-15" }, 40);
  check(
    "upgrade: without a typical year, the lived months scaled",
    text(html(bare)).includes("scaled to 12"),
    text(html(bare)),
  );
}

// ── The integration's own offer and prices, with nothing set on the card ──
{
  const S = window.SolarDash.config();
  S.offer = {
    kwh: "number.solar_energy_insights_battery_offer_size",
    price: "number.solar_energy_insights_battery_offer_price",
  };
  states[S.offer.kwh] = st(8, { unit_of_measurement: "kWh" });
  states[S.offer.price] = st(1500, { unit_of_measurement: "EUR" });
  const c = await card("battery-upgrade", {}, 40);
  const t = text(html(c));
  check(
    "upgrade: the integration's offer, once and twice",
    t.includes("+8 kWh · €1,500") && t.includes("+16 kWh · €3,000"),
    t,
  );
  check("upgrade: and judged", /\+8 kWh (pays|wouldn)/.test(t), t);
  c.tap("data-more", S.offer.price);
  check(
    "upgrade: tapping it opens the offer's price",
    (c.dispatched || []).some(
      (e) => e.type === "hass-more-info" && e.detail.entityId === S.offer.price,
    ),
  );
  states[S.offer.price] = st(0, { unit_of_measurement: "EUR" });
  const free = await card("battery-upgrade", {}, 20);
  check(
    "upgrade: an offer without a price has no payback",
    !text(html(free)).includes("payback"),
    text(html(free)),
  );

  // The History page's € figures at the integration's prices, with no setPrices
  S.prices = {
    buy: "number.solar_energy_insights_electricity_price",
    sell: "number.solar_energy_insights_feed_in_tariff",
    buy_ct: 30,
    sell_ct: 8,
  };
  states[S.prices.buy] = st(40, { unit_of_measurement: "ct/kWh" });
  states[S.prices.sell] = st(10, { unit_of_measurement: "ct/kWh" });
  const row = window.SolarPeriod.valueOf(hass, "2026-07-10", {
    h: 10,
    i: 4,
    e: 20,
  });
  check(
    "history: valued at the integration's prices",
    Math.abs(row.va - 2.4) < 1e-9 && Math.abs(row.ve - 2) < 1e-9,
    JSON.stringify(row),
  );
  states[S.prices.buy] = st(0.5, { unit_of_measurement: "EUR/kWh" });
  const eur = window.SolarPeriod.valueOf(hass, "2026-07-10", {
    h: 10,
    i: 4,
    e: 0,
  });
  check(
    "history: a price in a currency per kWh",
    Math.abs(eur.va - 3) < 1e-9,
    JSON.stringify(eur),
  );
}

console.log("ok");
process.exit(0);
