// The chart module (solar-chart.js) on its own: the pure core, the shared
// statistics requests and the card's life, with a minimal stand-in for the DOM.
process.env.TZ = "Europe/Berlin";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(
  join(
    here,
    "../../custom_components/solar_energy_insights/frontend/solar-chart.js",
  ),
  "utf8",
);

// ── a small DOM stand-in ─────────────────────────────────────────────────────
class Node_ {
  constructor(cls) {
    this.cls = cls;
    this.innerHTML = "";
    this.style = {};
    this.dataset = {};
    this.hidden = false;
    this.listeners = {};
    this.children = {};
    this.clientWidth = 360;
    this.offsetWidth = 120;
  }
  addEventListener(n, f) {
    (this.listeners[n] = this.listeners[n] || []).push(f);
  }
  querySelector(sel) {
    const k = sel.replace(/^\./, "");
    return (this.children[k] = this.children[k] || new Node_(k));
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 360, height: 200 };
  }
}
globalThis.HTMLElement = class {
  constructor() {
    this.isConnected = true;
  }
  attachShadow() {
    this.shadowRoot = new Node_("root");
    return this.shadowRoot;
  }
};
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (h) => clearTimeout(h);
globalThis.document = {
  hidden: false,
  addEventListener() {},
  removeEventListener() {},
};
const win = {};
new Function("window", src)(win);
const G = win.SolarGraph;
assert.ok(G && G.v >= 1, "SolarGraph is defined");
const C = G.core;
const tick = () => new Promise((r) => setTimeout(r, 5));

const at = (s) => new Date(s).getTime();
const HOUR = 36e5,
  DAY = 864e5;

// ── spans and the calendar ───────────────────────────────────────────────────
assert.deepEqual(C.parseSpan("24h"), { n: 24, unit: "h" });
assert.deepEqual(C.parseSpan("-1d"), { n: -1, unit: "d" });
assert.deepEqual(C.parseSpan("1mo"), { n: 1, unit: "mo" });
assert.equal(C.parseSpan("soon"), null);
// a day across the change to summer time is 23 hours, and still midnight to midnight
const mar30 = at("2025-03-30T00:00:00+01:00");
assert.equal(C.addSpan(mar30, { n: 1, unit: "d" }) - mar30, 23 * HOUR);
assert.equal(
  C.startOf(at("2025-06-18T15:20:00+02:00"), "week"),
  at("2025-06-16T00:00:00+02:00"),
);
assert.equal(
  C.startOf(at("2025-06-18T15:20:00+02:00"), "month"),
  at("2025-06-01T00:00:00+02:00"),
);
// yesterday, from the start of today moved back a day
const now = at("2025-06-18T15:20:00+02:00");
assert.deepEqual(C.windowOf({ span: "1d", start: "day", offset: "-1d" }, now), [
  at("2025-06-17T00:00:00+02:00"),
  at("2025-06-18T00:00:00+02:00"),
]);
assert.deepEqual(C.windowOf({ span: "24h" }, now), [now - 24 * HOUR, now]);
// periods: bars count per hour/day/month, lines as fine as the recorder keeps
assert.equal(C.autoPeriod(now - DAY, now, true, now), "hour");
assert.equal(C.autoPeriod(now - 30 * DAY, now, true, now), "day");
assert.equal(C.autoPeriod(now - 365 * DAY, now, true, now), "month");
assert.equal(C.autoPeriod(now - DAY, now, false, now), "5minute");
assert.equal(C.autoPeriod(now - 40 * DAY, now - 39 * DAY, false, now), "hour");
assert.equal(C.autoPeriod(now - 7 * DAY, now, false, now), "hour");

// ── scales ───────────────────────────────────────────────────────────────────
let y = C.yScale(0.3, 7.6, { zero: true, ticks: 4 });
assert.equal(y.min, 0);
assert.ok(y.max >= 7.6 && y.max <= 10, `max ${y.max}`);
assert.ok(
  [1, 2, 2.5, 5].includes(
    y.step / Math.pow(10, Math.floor(Math.log10(y.step))),
  ),
);
y = C.yScale(2, 5, { min: 0, max: "~6" });
assert.equal(y.min, 0);
assert.ok(y.max >= 6);
y = C.yScale(2, 9, { max: "~6" });
assert.ok(y.max >= 9, "a soft bound gives way to the data");
y = C.yScale(2, 9, { max: 6 });
assert.equal(y.max, 6, "a hard bound holds");
y = C.yScale(3, 3, {});
assert.ok(y.max > y.min, "a flat line still has a scale");
y = C.yScale(-4, 12, { zero: true });
assert.ok(y.ticks.includes(0) && y.min <= -4 && y.max >= 12);

// time ticks fit the width: never more labels than room for them
for (const [span, w] of [
  [DAY, 320],
  [DAY, 900],
  [7 * DAY, 320],
  [31 * DAY, 320],
  [365 * DAY, 320],
  [2 * HOUR, 320],
]) {
  const t = C.timeTicks(now - span, now, w, 56);
  assert.ok(t.ticks.length >= 1, `ticks for ${span}`);
  assert.ok(
    t.ticks.length <= Math.floor(w / 56) + 1,
    `${t.ticks.length} ticks in ${w}px for ${span / HOUR}h`,
  );
  t.ticks.forEach((v) => assert.ok(v >= now - span && v <= now));
}
// hours land on whole local hours, months on the 1st
C.timeTicks(now - DAY, now, 320, 56).ticks.forEach((t) => {
  const d = new Date(t);
  assert.equal(d.getMinutes(), 0);
});
C.timeTicks(now - 365 * DAY, now, 320, 56).ticks.forEach((t) =>
  assert.equal(new Date(t).getDate(), 1),
);

// ── thinning keeps the shape ─────────────────────────────────────────────────
const many = [];
for (let i = 0; i < 20000; i++)
  many.push([i * 1000, Math.sin(i / 50) * 10 + (i === 12345 ? 100 : 0)]);
const thin = C.thin(many, 0, 20000 * 1000, 300);
assert.ok(thin.length <= 300 * 4 + 4, `thinned to ${thin.length}`);
assert.ok(
  thin.some((p) => p[1] > 99),
  "a spike survives thinning",
);
for (let i = 1; i < thin.length; i++)
  assert.ok(thin[i][0] >= thin[i - 1][0], "still in time order");
assert.equal(
  C.thin(
    [
      [0, 1],
      [1, 2],
    ],
    0,
    1,
    300,
  ).length,
  2,
  "short lines stay as they are",
);

// ── stacking ─────────────────────────────────────────────────────────────────
const st = C.stackBars([
  {
    type: "bar",
    stack: "a",
    pts: [
      [1, 2],
      [2, -1],
    ],
  },
  {
    type: "bar",
    stack: "a",
    pts: [
      [1, 3],
      [2, -2],
    ],
  },
  { type: "line", pts: [[1, 9]] },
  { type: "bar", pts: [[1, 5]] },
]);
assert.deepEqual(st.bars[0], [
  [1, 2, 0],
  [2, -1, 0],
]);
assert.deepEqual(st.bars[1], [
  [1, 3, 2],
  [2, -2, -1],
]);
assert.equal(st.bars[2], null);
assert.deepEqual(st.bars[3], [[1, 5, 0]], "a bar without a stack stands alone");

// buckets from point spacing
assert.equal(
  C.bucketOf({
    pts: [
      [at("2025-01-15"), 1],
      [at("2025-02-14"), 1],
      [at("2025-03-16"), 1],
    ],
  }),
  "month",
);
assert.equal(
  C.bucketOf({
    pts: [
      [0, 1],
      [DAY, 1],
      [2 * DAY, 1],
    ],
  }),
  "day",
);
assert.equal(
  C.bucketOf({
    pts: [
      [0, 1],
      [HOUR, 1],
    ],
  }),
  HOUR,
);
assert.equal(C.bucketOf({ period: "hour", pts: [] }), "hour");
// points at the start of their hour move to its middle
assert.deepEqual(
  C.centre(
    [
      [0, 1],
      [HOUR, 2],
    ],
    "start",
  ),
  [
    [HOUR / 2, 1],
    [1.5 * HOUR, 2],
  ],
);
assert.deepEqual(
  C.centre(
    [
      [HOUR, 1],
      [2 * HOUR, 2],
    ],
    "end",
  ),
  [
    [HOUR / 2, 1],
    [1.5 * HOUR, 2],
  ],
);
const jan = at("2025-01-01T00:00:00+01:00");
assert.equal(
  C.centre([[jan, 1]], "start", "month")[0][0],
  (jan + at("2025-02-01T00:00:00+01:00")) / 2,
);

// ── layout, drawing and reading ──────────────────────────────────────────────
const a = at("2025-06-18T00:00:00+02:00"),
  b = a + DAY;
const pts = [];
for (let t = a; t < b; t += 5 * 60e3)
  pts.push([t, Math.max(0, Math.sin(((t - a) / DAY) * Math.PI) * 6)]);
const bars = [];
for (let t = a + HOUR / 2; t < b; t += HOUR)
  bars.push([t, 1 + (Math.floor((t - a) / HOUR) % 3)]);
const model = {
  id: 1,
  window: [a, b],
  now: a + 15 * HOUR,
  axes: { left: { unit: "kW" }, right: { unit: "kWh" } },
  series: [
    { name: "Solar", type: "area", color: "#f5b83d", pts },
    {
      name: "Used",
      type: "bar",
      axis: "right",
      color: "#4c7cf3",
      pts: bars,
      period: "hour",
      thresholds: [{ below: 1.5, color: "red" }],
    },
    {
      name: "Forecast",
      type: "line",
      color: "#fff",
      dash: "4 4",
      pts: pts.map(([t, v]) => [t, v * 0.9]),
    },
    {
      name: "Gap",
      type: "line",
      color: "#0f0",
      pts: [
        [a, 1],
        [a + HOUR, null],
        [a + 2 * HOUR, 2],
      ],
    },
  ],
};
for (const [w, h] of [
  [300, 180],
  [360, 220],
  [1200, 260],
]) {
  const L = C.layout(model, w, h);
  assert.ok(
    L.plot.w > 100 && L.plot.x > 0 && L.plot.x + L.plot.w <= w,
    `plot fits ${w}`,
  );
  assert.ok(L.plot.y + L.plot.h < h, "room for time labels");
  const svg = C.draw(model, L);
  assert.ok(
    svg.startsWith("<svg") && svg.includes(`width="${w}"`),
    "drawn at its width",
  );
  assert.ok(!/NaN|Infinity|undefined/.test(svg), `no broken numbers at ${w}px`);
  assert.ok(svg.includes('fill="red"'), "a threshold colours the low bars");
  assert.ok(svg.includes('stroke-dasharray="4 4"'));
  // text is always 11px, whatever the width
  assert.ok(
    [...svg.matchAll(/font-size="(\d+)"/g)].every((m) => m[1] === "11"),
  );
  // the gap in a line stays a gap: two moves in its path
  const gapPath =
    svg.match(/stroke="#0f0"[^>]*/) &&
    svg.split('stroke="#0f0"')[0].split('<path d="').pop();
  assert.equal((gapPath.match(/M/g) || []).length, 2, "a line breaks at a gap");
  const r = C.readAt(model, L, L.X(a + 12 * HOUR + 60e3));
  assert.ok(r && r.rows.length >= 3, "a tap reads every series there");
  assert.equal(r.rows.find((x) => x.name === "Used").value, bars[12][1]);
  assert.equal(C.readAt(model, L, -50), null);
}
// a sensor that went to 0 and stayed there: its step line goes on to now,
// and a tap later on still reads it
{
  const sa = at("2025-06-18T20:00:00+02:00");
  const stepModel = {
    window: [sa, sa + 100 * 60e3],
    now: sa + 90 * 60e3,
    series: [
      {
        type: "line",
        step: true,
        color: "#f0f",
        name: "Heat",
        pts: [
          [sa, 5],
          [sa + 20 * 60e3, 0],
        ],
      },
    ],
  };
  const SL = C.layout(stepModel, 360, 200);
  const stepPath = C.draw(stepModel, SL)
    .split('stroke="#f0f"')[0]
    .split('<path d="')
    .pop();
  const lastX = +stepPath.match(/H([\d.]+)[^H]*$/)[1];
  assert.ok(
    Math.abs(lastX - SL.X(stepModel.now)) < 1,
    "a step line is held to now",
  );
  const late = C.readAt(stepModel, SL, SL.X(sa + 80 * 60e3));
  assert.equal(late.rows[0].value, 0, "and read there");
}
// a bar outside the window doesn't stretch the scale
{
  const ba = at("2025-06-18T00:00:00+02:00");
  const outside = {
    window: [ba, ba + 3 * HOUR],
    series: [
      {
        type: "bar",
        period: "hour",
        pts: [
          [ba + HOUR / 2, 5],
          [ba + 1.5 * HOUR, 6],
          [ba + 10.5 * HOUR, 50],
        ],
      },
    ],
  };
  assert.ok(
    C.layout(outside, 360, 200).ys.left.max < 20,
    "scaled to what shows",
  );
}
// hidden series aren't drawn or read
const hid = {
  ...model,
  series: model.series.map((s, i) => ({ ...s, hidden: i === 1 })),
};
const Lh = C.layout(hid, 360, 200);
assert.ok(!/<rect [^>]*rx=/.test(C.draw(hid, Lh)), "hidden bars aren't drawn");
assert.ok(
  !C.readAt(hid, Lh, Lh.X(a + 12 * HOUR)).rows.some((x) => x.name === "Used"),
);
// no data at all still lays out
const empty = C.layout(
  { window: [a, b], series: [{ type: "line", pts: [] }] },
  320,
  200,
);
assert.ok(
  !/NaN/.test(
    C.draw({ window: [a, b], series: [{ type: "line", pts: [] }] }, empty),
  ),
);

// ── shared statistics requests ───────────────────────────────────────────────
const calls = [];
let fail = false;
const hass = {
  states: { "sensor.x": { state: "3", attributes: {} } },
  locale: { language: "en" },
  callWS: async (msg) => {
    calls.push(msg);
    if (fail) throw new Error("boom");
    const out = {};
    msg.statistic_ids.forEach((id, k) => {
      out[id] = [
        {
          start: at("2024-01-01T00:00:00+01:00"),
          end: at("2024-01-01T01:00:00+01:00"),
          mean: k + 1,
          change: 2,
        },
        {
          start: at("2024-01-01T01:00:00+01:00"),
          end: at("2024-01-01T02:00:00+01:00"),
          mean: k + 2,
          change: 3,
        },
      ];
    });
    return out;
  },
};
const D = G.data;
const pa = at("2024-01-01T00:00:00+01:00"),
  pb = at("2024-01-02T00:00:00+01:00");
const [r1, r2] = await Promise.all([
  D.statistics(hass, "sensor.a", pa, pb, "hour", ["mean"]),
  D.statistics(hass, "sensor.b", pa, pb, "hour", ["mean"]),
]);
assert.equal(calls.length, 1, "two charts asking at once make one request");
assert.deepEqual(calls[0].statistic_ids, ["sensor.a", "sensor.b"]);
assert.equal(r1[0].mean, 1);
assert.equal(r2[0].mean, 2);
await D.statistics(hass, "sensor.a", pa, pb, "hour", ["mean"]);
assert.equal(calls.length, 1, "a closed past window is kept");
// the same id asked twice in one moment is asked once
await Promise.all([
  D.statistics(hass, "sensor.c", pa, pb, "day", ["change"]),
  D.statistics(hass, "sensor.c", pa, pb, "day", ["change"]),
]);
assert.equal(calls.length, 2);
assert.deepEqual(calls[1].statistic_ids, ["sensor.c"]);
// a failure isn't kept: the next ask goes out again
fail = true;
await assert.rejects(D.statistics(hass, "sensor.d", pa, pb, "hour", ["mean"]));
fail = false;
await D.statistics(hass, "sensor.d", pa, pb, "hour", ["mean"]);
assert.equal(calls.length, 4);
// a window that is still open goes stale within minutes
const n0 = Date.now();
assert.ok(D.nextChange(n0 - DAY, n0, "hour", n0) - n0 <= 17 * 60e3);
assert.equal(D.nextChange(pa, pb, "hour", n0), Infinity);
// points sit in the middle of their buckets, scaled if asked
const sp = await G.statPoints(
  hass,
  { entity: "sensor.a", type: "bar", scale: 1000 },
  pa,
  pb,
  "hour",
);
assert.deepEqual(sp[0], [pa + HOUR / 2, 2000]);

// two counters' changes add up per hour: one missing an hour gave nothing then
{
  const t0 = at("2025-06-10T00:00:00+02:00");
  const gappy = {
    states: {},
    callWS: async (m) => ({
      "sensor.ca": [0, 1, 2, 3].map((h) => ({
        start: t0 + h * HOUR,
        end: t0 + (h + 1) * HOUR,
        change: 1,
      })),
      "sensor.cb": [1, 3].map((h) => ({
        start: t0 + h * HOUR,
        end: t0 + (h + 1) * HOUR,
        change: 5,
      })),
    }),
  };
  const both = await G.statPoints(
    gappy,
    { entities: ["sensor.ca", "sensor.cb"], type: "bar" },
    t0,
    t0 + 4 * HOUR,
    "hour",
  );
  assert.deepEqual(
    both.map((p) => p[1]),
    [1, 6, 1, 6],
    "changes add up hour by hour",
  );
}

// ── settings ─────────────────────────────────────────────────────────────────
assert.throws(() => G.normalise({}), /at least one series/);
assert.throws(() => G.normalise({ series: [{}] }), /needs an entity/);
assert.throws(
  () => G.normalise({ series: [{ entity: "s", type: "pie" }] }),
  /type is one of/,
);
assert.throws(
  () => G.normalise({ span: "lots", series: [{ entity: "s" }] }),
  /isn't a length/,
);
assert.throws(
  () => G.normalise({ series: [{ data: "return [[" }] }),
  /doesn't read as JavaScript/,
);
assert.equal(
  G.normalise({ series: [{ entity: "a", show: false }, { entity: "b" }] })
    .series.length,
  1,
);
assert.throws(
  () => G.normalise({ span: "0h", series: [{ entity: "s" }] }),
  /isn't a length/,
);
assert.throws(
  () => G.normalise({ span: "-1d", series: [{ entity: "s" }] }),
  /isn't a length/,
);
// series keep the numbers they're written with when one is left out
assert.throws(
  () => G.normalise({ series: [{ entity: "a", show: false }, {}] }),
  /Series 2 needs/,
);
assert.equal(
  G.normalise({ series: [{ entity: "a", show: false }, { data: "return []" }] })
    .series[0].name,
  "Series 2",
);
assert.throws(
  () => G.normalise({ series: [{ entity: "a", show: "false" }] }),
  /show: false/,
);
const norm = G.normalise({
  series: [{ entity: "a" }, { entity: "b", axis: "right" }],
});
assert.notEqual(
  norm.series[0].color,
  norm.series[1].color,
  "series get their own colours",
);

// ── the card ─────────────────────────────────────────────────────────────────
const card = new G.Card();
card.connectedCallback();
card.setConfig({
  title: "Power",
  span: "1d",
  start: "day",
  offset: "-1d",
  height: 200,
  series: [
    {
      entity: "sensor.a",
      name: "Solar",
      type: "area",
      show_value: true,
      unit: "kW",
    },
    {
      name: "Made",
      data: "return [[start.getTime() + 36e5, 4], [start.getTime() + 2*36e5, entity ? +entity.state : 0]]",
      entity: "sensor.x",
      type: "bar",
    },
  ],
});
card.hass = hass;
await tick();
await tick();
const plot = card._plotEl;
assert.ok(
  plot.innerHTML.startsWith("<svg"),
  `drawn: ${plot.innerHTML.slice(0, 80)}`,
);
assert.ok(
  card._legendEl.innerHTML.includes("Solar") &&
    card._legendEl.innerHTML.includes("Made"),
);
assert.ok(card._header.innerHTML.includes("Power"));
assert.equal(
  card._pts[1].pts[1][1],
  3,
  "a function gets hass, the window and its entity",
);
assert.deepEqual(card.getGridOptions().columns, 12);
// tapping the legend hides a series and redraws
card._legendEl.listeners.click[0]({ target: { dataset: { i: "1" } } });
await tick();
assert.ok(card._legendEl.innerHTML.includes('aria-pressed="false"'));
assert.ok(!/<rect [^>]*rx=/.test(plot.innerHTML), "the hidden bars are gone");
// a tap shows the readout
card._legendEl.listeners.click[0]({ target: { dataset: { i: "1" } } });
await tick();
plot.listeners.click[0]({
  pointerType: "touch",
  clientX: card._L.X(card._window[0] + 36e5),
});
assert.equal(plot.querySelector(".tip").hidden, false);
// an unchanged config doesn't ask again; a failing recorder says so in words
const before = calls.length;
card.setConfig(card._raw);
await tick();
assert.equal(calls.length, before);
const bad = new G.Card();
bad.connectedCallback();
bad.setConfig({ span: "24h", series: [{ entity: "sensor.zz" }] });
bad.hass = {
  ...hass,
  callWS: async () => {
    throw new Error("Recorder is busy");
  },
};
await tick();
await tick();
assert.ok(bad._plotEl.innerHTML.includes("Recorder is busy"));
// off screen, it waits instead of asking
const off = new G.Card();
off.connectedCallback();
off._visible = false;
off.setConfig({ span: "24h", series: [{ entity: "sensor.yy" }] });
const offCalls = calls.length;
off.hass = hass;
await tick();
assert.equal(calls.length, offCalls, "nothing is asked while off screen");
assert.ok(!off._plotEl.innerHTML.includes("<svg"), "and draws nothing yet");
[card, bad, off].forEach((c) => c.disconnectedCallback());

// ── raw history ──────────────────────────────────────────────────────────────
// sums of sensors that each hold their value until it changes
assert.deepEqual(
  C.sumSteps([
    [
      [0, 1],
      [10, 2],
    ],
    [
      [5, 10],
      [20, null],
    ],
  ]),
  [
    [5, 11],
    [10, 12],
    [20, null],
  ],
);
assert.equal(
  C.indexAt(
    [
      [0, 1],
      [10, 2],
      [20, 3],
    ],
    15,
  ),
  1,
);
assert.equal(C.indexAt([[0, 1]], -5), -1);
const hcalls = [];
const T0 = Date.now() - 2 * HOUR;
let rawRows = (id, a, b) => {
  const out = [];
  for (
    let t = Math.ceil(a / 60e3) * 60e3;
    t <= Math.min(b, Date.now());
    t += 60e3
  )
    out.push({
      s:
        id.includes("bad") && t > a + 5 * 60e3
          ? "unavailable"
          : id === "sensor.p2"
            ? "2"
            : "1500",
      lu: t / 1000,
    });
  return out;
};
const hh = {
  states: {
    "sensor.p1": {
      state: "1500",
      attributes: { unit_of_measurement: "W" },
      last_updated: new Date().toISOString(),
    },
    "sensor.p2": {
      state: "2",
      attributes: { unit_of_measurement: "kW" },
      last_updated: new Date().toISOString(),
    },
    "sensor.bad": { state: "1500", attributes: { unit_of_measurement: "W" } },
  },
  callWS: async (m) => {
    hcalls.push(m);
    const out = {};
    m.entity_ids.forEach(
      (id) =>
        (out[id] = rawRows(
          id,
          new Date(m.start_time).getTime(),
          new Date(m.end_time).getTime(),
        )),
    );
    return out;
  },
};
const H = G.data.history;
const [g1, g2] = await Promise.all([
  H(hh, "sensor.p1", T0, T0 + HOUR),
  H(hh, "sensor.p2", T0, T0 + HOUR),
]);
assert.equal(
  hcalls.length,
  1,
  "history for several charts goes out as one request",
);
assert.deepEqual(hcalls[0].entity_ids, ["sensor.p1", "sensor.p2"]);
assert.equal(
  hcalls[0].significant_changes_only,
  false,
  "every state, not only big changes",
);
assert.equal(g1["sensor.p1"][0][1], 1.5, "W become kW");
assert.equal(g2["sensor.p2"][0][1], 2, "a kW sensor stays in kW");
assert.equal(
  (await H(hh, "sensor.p1", T0, T0 + HOUR, { power: "W" }))["sensor.p1"][0][1],
  1500,
);
assert.equal(hcalls.length, 1, "a window already kept isn't asked for again");
// asking for more of the same window fetches only what's new
await H(hh, "sensor.p1", T0, Date.now());
assert.equal(hcalls.length, 2);
assert.ok(
  new Date(hcalls[1].start_time).getTime() >= T0 + HOUR - 2 * 60e3,
  "only the new part is fetched",
);
const all = (await H(hh, "sensor.p1", T0, Date.now()))["sensor.p1"];
for (let i = 1; i < all.length; i++)
  assert.ok(all[i][0] > all[i - 1][0], "no point twice after a top-up");
const gaps = (await H(hh, "sensor.bad", T0, T0 + HOUR))["sensor.bad"];
assert.ok(
  gaps.some((p) => p[1] === null),
  "a state that isn't a number is a gap",
);

// a raw series, asked for as such: drawn in steps, added up, taking new states as they come
const live = new G.Card();
live.connectedCallback();
live.setConfig({
  span: "2h",
  series: [
    {
      entity: ["sensor.p1", "sensor.p2"],
      source: "history",
      aggregate: "raw",
      name: "Both",
      type: "area",
    },
  ],
});
live.hass = hh;
await tick();
await tick();
assert.ok(live._plotEl.innerHTML.startsWith("<svg"), "a raw series draws");
assert.ok(/H[\d.]+V/.test(live._plotEl.innerHTML), "drawn in steps");
const lp = live._pts[0].pts;
assert.equal(lp[lp.length - 1][1], 3.5, "1.5 kW + 2 kW");
const n0len = lp.length;
const later = new Date(Date.now() + 1000).toISOString();
live.hass = {
  ...hh,
  states: {
    ...hh.states,
    "sensor.p1": {
      ...hh.states["sensor.p1"],
      state: "500",
      last_updated: later,
    },
  },
};
assert.equal(
  live._pts[0].pts.length,
  n0len + 1,
  "a new state joins the line at once",
);
assert.equal(live._pts[0].pts[n0len][1], 2.5);
live.hass = {
  ...hh,
  states: {
    ...hh.states,
    "sensor.p1": {
      ...hh.states["sensor.p1"],
      state: "500",
      last_updated: later,
    },
  },
};
assert.equal(
  live._pts[0].pts.length,
  n0len + 1,
  "the same state isn't added twice",
);
// a tap on a step line reads the value held there
const Lr = C.layout(
  {
    window: [0, 100],
    series: [
      {
        type: "line",
        step: true,
        pts: [
          [0, 1],
          [50, 2],
        ],
      },
    ],
  },
  300,
  200,
);
assert.equal(
  C.readAt(
    {
      window: [0, 100],
      series: [
        {
          type: "line",
          step: true,
          name: "s",
          pts: [
            [0, 1],
            [50, 2],
          ],
        },
      ],
    },
    Lr,
    Lr.X(45),
  ).rows[0].value,
  1,
);
// old windows the recorder no longer has states for fall back to statistics
const old = new G.Card();
old.connectedCallback();
old.setConfig({
  span: "1d",
  start: "day",
  offset: "-30d",
  series: [{ entity: "sensor.gone", source: "history" }],
});
old.hass = {
  ...hass,
  callWS: async (m) =>
    m.type === "history/history_during_period" ? {} : hass.callWS(m),
};
await tick();
await tick();
assert.ok(old._pts[0].period, "statistics stand in for purged history");
assert.throws(
  () => G.normalise({ series: [{ entity: "s", source: "raw" }] }),
  /source is statistics or history/,
);
[live, old].forEach((c) => c.disconnectedCallback());

// ── energy flow ──────────────────────────────────────────────────────────────
const close = (a, b) => Math.abs(a - b) < 1e-9;
// a sunny day: export and charging come from solar first
let F = C.energyFlows({ y: 38, h: 14.1, i: 0.4, e: 22.9, bc: 7, bd: 5.6 });
assert.ok(close(F.s2e, 22.9) && close(F.s2b, 7) && close(F.s2h, 8.1));
assert.ok(close(F.g2h, 0.4) && close(F.b2h, 5.6) && F.g2b === 0 && F.b2e === 0);
assert.ok(close(F.house, 14.1), "what reached the house adds up to its use");
assert.equal(Math.round(F.autarky * 100), 97);
assert.equal(Math.round(F.selfUse * 100), 40);
// charging beyond what solar made came from the grid; selling beyond it from the battery
F = C.energyFlows({ y: 2, i: 9, e: 3, bc: 5, bd: 4 });
assert.ok(
  close(F.s2e, 2) &&
    close(F.b2e, 1) &&
    close(F.s2b, 0) &&
    close(F.g2b, 5) &&
    close(F.g2h, 4) &&
    close(F.b2h, 3),
);
// a period is the sum of its days, split day by day
const two = C.energyFlows([
  { y: 10, e: 10 },
  { y: 0, i: 10 },
]);
assert.ok(
  close(two.s2e, 10) && close(two.g2h, 10) && two.s2h === 0,
  "a sunny day doesn't cover a dark one",
);
assert.equal(C.energyFlows([]).autarky, null);
// layout: nodes don't overlap, bands start and end inside their nodes
for (const [w, h] of [
  [340, 220],
  [900, 260],
]) {
  const S = C.energySankey(
    C.energyFlows({ y: 38, h: 14.1, i: 0.4, e: 22.9, bc: 7, bd: 5.6 }),
    w,
    h,
    null,
    { layout: "sides" },
  );
  [S.left, S.right].forEach((ns) => {
    for (let j = 1; j < ns.length; j++)
      assert.ok(ns[j].y >= ns[j - 1].y + ns[j - 1].h, "nodes don't overlap");
    ns.forEach((n) => assert.ok(n.y >= 0 && n.y + n.h <= h + 0.5, "nodes fit"));
  });
  S.bands.forEach((b) => {
    const a = S.left.find((n) => n.id === b.from),
      z = S.right.find((n) => n.id === b.to);
    assert.ok(
      b.y0 - b.w / 2 >= a.y - 0.01 && b.y0 + b.w / 2 <= a.y + a.h + 0.01,
      `${b.label} leaves inside its source`,
    );
    assert.ok(
      b.y1 - b.w / 2 >= z.y - 0.01 && b.y1 + b.w / 2 <= z.y + z.h + 0.01,
      `${b.label} arrives inside its target`,
    );
  });
  // a node of 0.4 kWh still has room for its label
  const g = S.left.find((n) => n.id === "grid");
  const next = S.left[S.left.indexOf(g) + 1];
  assert.ok(!next || next.y - g.y >= 30, "room for a small node's label");
  const svg = C.drawSankey(S, { hot: 0 });
  assert.ok(svg.startsWith("<svg") && !/NaN|undefined/.test(svg));
  assert.equal((svg.match(/<path /g) || []).length, S.bands.length);
}
// nothing to show: no nodes, no bands
const none = C.energySankey(C.energyFlows([]), 300, 200);
assert.equal(
  none.left.length + none.right.length + none.mid.length + none.bands.length,
  0,
);

// ── the battery in the middle: solar → battery → home reads left to right ──
{
  const F2 = C.energyFlows({ y: 12.1, i: 4.8, e: 1.2, bc: 6.04, bd: 5.83 });
  for (const [w, h] of [
    [340, 220],
    [900, 260],
  ]) {
    const S = C.energySankey(F2, w, h, null, {
      sun: { all: 6.04, sun: 5.9, share: 0.977 },
      carry: { from: 2, left: 2, lost: 0.2 },
    });
    assert.deepEqual(
      S.left.map((n) => n.id),
      ["solar", "grid"],
      "the battery isn't a source",
    );
    assert.deepEqual(
      S.right.map((n) => n.id),
      ["house", "grid"],
    );
    const bat = S.mid[0];
    assert.equal(bat.id, "battery");
    assert.ok(S.left[0].x < bat.x && bat.x < S.right[0].x, "in the middle");
    const node = (ref) =>
      ({ l: S.left, m: S.mid, r: S.right })[ref[0]].find(
        (n) => n.id === ref.slice(2),
      );
    S.bands.forEach((b) => {
      const a = node(b.from),
        z = node(b.to);
      assert.ok(
        b.y0 - b.w / 2 >= a.y - 0.01 && b.y0 + b.w / 2 <= a.y + a.h + 0.01,
        `${b.label} leaves inside its source`,
      );
      assert.ok(
        b.y1 - b.w / 2 >= z.y - 0.01 && b.y1 + b.w / 2 <= z.y + z.h + 0.01,
        `${b.label} arrives inside its target`,
      );
    });
    // Solar's bands leave home first, battery next, sold last: no crossing there
    const fromSolar = S.bands.filter((b) => b.from === "l:solar");
    assert.deepEqual(
      fromSolar.map((b) => b.to),
      ["r:house", "m:battery", "r:grid"],
    );
    assert.ok(
      fromSolar[0].y0 < fromSolar[1].y0 && fromSolar[1].y0 < fromSolar[2].y0,
    );
    assert.deepEqual(bat.lines, [
      "6.0 in · 5.8 out",
      "≥ 97 % of it from sun",
      "2.0 from before · 2.0 left",
    ]);
    const svg = C.drawSankey(S, { bg: "#000" });
    assert.ok(!/NaN|undefined/.test(svg));
    assert.equal((svg.match(/<path /g) || []).length, S.bands.length);
    const height = +svg.match(/height="(\d+)"/)[1];
    assert.ok(height > h, "the battery's lines get room under the diagram");
    assert.ok(svg.includes(">2.0 from before · 2.0 left</text>"));
  }
  // Small or unknown carry-over and too little charge: only in and out
  const plain = C.energySankey(F2, 340, 220, null, {
    carry: { from: 0.1, left: 0, lost: 0.2 },
    sun: { all: 0.1, sun: 0.1, share: 1 },
  });
  assert.deepEqual(plain.mid[0].lines, ["6.0 in · 5.8 out"]);
  // No battery: no middle column
  const sunOnly = C.energySankey(C.energyFlows({ y: 5, i: 1, e: 2 }), 340, 220);
  assert.equal(sunOnly.mid.length, 0);

  // Charging beyond what was bought in the hour is certainly sun
  const sc = C.sunCharged({
    "2026-12-10": {
      bc: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4.3, 1, ...new Array(12).fill(0)],
      i: [0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, ...new Array(12).fill(0)],
    },
  });
  assert.ok(
    close(sc.all, 5.3) && close(sc.sun, 1.3),
    "the grid's 4 kWh can't count",
  );
  assert.equal(C.sunCharged(null), null);
  assert.equal(C.sunCharged({ d: { bc: [0], i: [0] } }), null);

  // What the battery held at midnight: where the hour before and after meet
  const HR = 36e5,
    t = 10 * HR;
  const rows = [
    { start: t - HR, min: 3.4, max: 3.9 },
    { start: t, min: 3.0, max: 3.4 },
    { start: t + HR, min: 2.8, max: 3.0 },
  ];
  const at = C.heldAt(rows, t);
  assert.ok(close(at.v, 3.4) && at.err === 0, "falling across midnight: exact");
  assert.ok(close(C.heldAt([{ start: t, min: 2, max: 2.1 }], t).err, 0.05));
  assert.equal(C.heldAt([], t), null);
  // Carried in and kept, above the lowest point; dropped when they don't add up
  const day = [
    { start: t - HR, min: 5, max: 5 },
    { start: t, min: 4, max: 5 },
    { start: t + HR, min: 3, max: 4 },
  ];
  const cy = C.carryOf(day, t, t + 2 * HR, 4.5, 1, 1.4);
  assert.ok(close(cy.from, 2) && close(cy.left, 1.5), JSON.stringify(cy));
  assert.ok(close(cy.lost, 0.1));
  assert.equal(
    C.carryOf(day, t, t + 2 * HR, 4.5, 1, 0.2),
    null,
    "1.2 kWh unaccounted for: no stubs",
  );
  assert.equal(
    C.carryOf([{ start: t, min: 1, max: 3 }], t, t + HR, 2, 0, 0),
    null,
    "not known to 0.1 kWh",
  );
}

// the card follows the History page's period through SolarPeriod
win.SolarPeriod = {
  ready: () => true,
  sel: (st) => ({
    P: st["select.solar_energy_insights_history_period"].state,
    start: "2026-11-01",
    upto: "2026-11-03",
  }),
  labels: () => ({ label: "This month" }),
  daysSync: (h, a, b, host) => ({
    "2026-11-01": { y: 10, h: 8, i: 2, e: 4, bc: 2, bd: 1 },
    "2026-11-02": { y: 4, h: 9, i: 5, e: 0, bc: 0, bd: 1 },
  }),
};
const fc = new G.FlowCard();
fc.setConfig({ title: "Energy flow" });
fc.connectedCallback();
fc._width = 360;
fc.hass = {
  states: {
    "select.solar_energy_insights_history_period": { state: "Month" },
    "date.solar_energy_insights_history_day": { state: "2026-11-02" },
  },
};
await tick();
assert.ok(
  fc._plotEl.innerHTML.startsWith("<svg"),
  `flow drawn: ${fc._plotEl.innerHTML.slice(0, 60)}`,
);
assert.equal(fc._whenEl.textContent, "This month");
assert.ok(fc._statsEl.innerHTML.includes("Self-sufficient"));
assert.ok(close(fc._F.g2h, 7) && close(fc._F.s2h, 8));
fc._plotEl.listeners.click[0]({
  target: { getAttribute: (k) => (k === "data-i" ? "0" : null) },
});
assert.equal(fc._hot, 0);
assert.ok(fc._noteEl.textContent.startsWith("Solar → home"));
fc.disconnectedCallback();
const fd = new G.FlowCard();
fd.setConfig({
  data: "return { y: 5, h: 5, i: 0, e: 0, bc: 0, bd: 0 }",
  when: "Custom",
});
fd.connectedCallback();
fd._width = 300;
fd.hass = { states: {} };
await tick();
assert.ok(close(fd._F.s2h, 5) && fd._whenEl.textContent === "Custom");
fd.disconnectedCallback();
assert.throws(
  () => new G.FlowCard().setConfig({ data: "return {" }),
  /doesn't read as JavaScript/,
);

// ── rows, bands, groups and taps ─────────────────────────────────────────────
let opened = null;
win.SolarPeriod = { ...win.SolarPeriod, go: (arg) => (opened = arg) };
const rc = new G.Card();
rc.connectedCallback();
rc.setConfig({
  span: "3d",
  start: "day",
  offset: "-3d",
  rows: "const d0 = start.getTime(); return [0, 1, 2].map((k) => ({ t: d0 + k * 864e5 + 432e5, up: 2 + k, down: 1, lo: 1, hi: 3, d: 'day' + k }))",
  tap: "ctx.open('Day', row.d)",
  series: [
    { field: "up", name: "Made", type: "bar", stack: "f", group: "Solar" },
    {
      field: "down",
      name: "Used",
      type: "bar",
      stack: "f",
      scale: -1,
      group: "Solar",
    },
    { field: ["lo", "hi"], name: "Range", type: "band" },
  ],
});
rc.hass = hass;
await tick();
await tick();
assert.ok(rc._plotEl.innerHTML.startsWith("<svg"), "rows feed the series");
assert.deepEqual(
  rc._pts[0].pts.map((p) => p[1]),
  [2, 3, 4],
);
assert.deepEqual(
  rc._pts[1].pts.map((p) => p[1]),
  [-1, -1, -1],
  "a field can be scaled below the line",
);
assert.deepEqual(
  rc._pts[2].pts[0].slice(1),
  [1, 3],
  "a band keeps its low and high",
);
assert.ok(
  /fill-opacity="0.16"/.test(rc._plotEl.innerHTML),
  "the band is drawn",
);
// one legend chip for the group, which hides both
assert.equal((rc._legendEl.innerHTML.match(/<button/g) || []).length, 2);
rc._legendEl.listeners.click[0]({ target: { dataset: { i: "0,1" } } });
await tick();
assert.equal(
  (rc._legendEl.innerHTML.match(/aria-pressed="false"/g) || []).length,
  1,
  "the group's chip is off",
);
rc._legendEl.listeners.click[0]({ target: { dataset: { i: "0,1" } } });
await tick();
assert.ok(!rc._legendEl.innerHTML.includes('aria-pressed="false"'));
await tick();
// a tap shows the readout, a second tap on the same bar opens it
const xOf = (k) => rc._L.X(rc._window[0] + k * 864e5 + 432e5);
const touch = (k) =>
  rc._plotEl.listeners.click[0]({ pointerType: "touch", clientX: xOf(k) });
touch(1);
assert.equal(opened, null, "the first tap only reads");
assert.ok(
  rc._plotEl.querySelector(".tip").innerHTML.includes("data-open>Open day ›"),
  "the readout has a button to open the day",
);
assert.ok(
  rc._plotEl.querySelector(".tip").innerHTML.includes("1.00–3.00"),
  "a band reads low–high",
);
touch(1);
await tick();
assert.equal(opened, "Day|day1", "the second tap opens that day");
opened = null;
// so does the readout's button
touch(2);
rc._plotEl.listeners.click[0]({
  pointerType: "touch",
  clientX: 0,
  composedPath: () => [{ dataset: { open: "" } }],
});
await tick();
assert.equal(opened, "Day|day2", "the button opens the day it reads");
opened = null;
touch(0);
touch(2);
assert.equal(opened, null, "a tap on another bar reads it instead");
// a pan gives the browser no click: only a pointerdown, which does nothing
assert.equal(rc._plotEl.listeners.pointerdown, undefined);
// a mouse click opens at once
rc._plotEl.listeners.click[0]({ pointerType: "mouse", clientX: xOf(0) });
await tick();
assert.equal(opened, "Day|day0");
rc.disconnectedCallback();
assert.throws(
  () => G.normalise({ rows: "return [", series: [{ field: "x" }] }),
  /rows doesn't read/,
);
assert.throws(
  () => G.normalise({ series: [{ field: "x" }] }),
  /needs an entity/,
);
assert.throws(
  () =>
    G.normalise({ rows: "return []", series: [{ field: "x", type: "band" }] }),
  /a band needs/,
);

// ── at a glance ──────────────────────────────────────────────────────────────
const hrs24 = (f) => Array.from({ length: 24 }, (_, i) => f(i));
const cov = C.coverage({
  y: hrs24((i) => (i >= 9 && i < 17 ? 2 : 0)),
  h: hrs24((i) => (i === 5 ? null : 0.5)),
  i: hrs24((i) => (i === 19 ? 0.4 : 0)),
  e: hrs24((i) => (i >= 9 && i < 17 ? 1 : 0)),
  bc: hrs24((i) => (i >= 9 && i < 17 ? 0.5 : 0)),
  bd: hrs24((i) => (i < 9 || i >= 17 ? (i === 19 ? 0.1 : 0.5) : 0)),
});
assert.equal(cov.cells[5], null, "an unknown hour stays unknown");
assert.equal(cov.known, 23);
assert.equal(cov.free, 22, "every hour but 19:00 ran without the grid");
assert.ok(close(cov.cells[12].s2h, 0.5) && cov.cells[12].net > 0);
assert.ok(close(cov.cells[19].g2h, 0.4) && close(cov.cells[19].b2h, 0.1));
const cs = C.coverageSvg(cov);
assert.ok(cs.startsWith("<svg") && !/NaN|undefined/.test(cs));
assert.ok(
  cs.includes("19:00 · 0.50 kWh used: 0 % solar, 20 % battery, 80 % grid"),
);
const cal = C.calendarSvg(
  [
    { d: "2026-11-01", v: 0.9, tip: "a" },
    { d: "2026-11-02", v: null },
    { d: "2026-11-03", v: 0.2, today: true },
  ],
  { tap: true },
);
assert.ok(cal.includes('data-d="2026-11-01"') && !/NaN/.test(cal));
// 1 November 2026 is a Sunday: the last column of the first row
assert.ok(/<rect x="240" y="0"/.test(cal), "weeks start on Monday");
assert.ok(/<rect x="0" y="40"/.test(cal), "Monday starts the next row");
const heat = C.heatSvg([
  [0, 0.5, null],
  [1, null, 0.25],
]);
assert.equal((heat.match(/<rect /g) || []).length, 6);

// a click before anything is drawn does nothing
const early = new G.Card();
early.connectedCallback();
early.setConfig({
  span: "1d",
  tap: "return 1",
  series: [{ entity: "sensor.a" }],
});
early._mouse = true;
early._plotEl.listeners.click[0]({ pointerType: "mouse", clientX: 10 });
early.disconnectedCallback();
// a note under the chart, from its series by name
const nc = new G.Card();
nc.connectedCallback();
nc.setConfig({
  span: "1d",
  start: "day",
  offset: "-1d",
  note: "return 'Peak ' + Math.max(...series.A.map((p) => p[1]));",
  series: [
    {
      name: "A",
      data: "return [[start.getTime() + 36e5, 2], [start.getTime() + 72e5, 5]]",
    },
  ],
});
nc.hass = hass;
await tick();
await tick();
assert.equal(nc._noteEl.textContent, "Peak 5");
nc.disconnectedCallback();

// a recorder that never answers: the request fails in time, and the next ask goes out again
{
  const D2 = G.data;
  let n = 0;
  const silent = { states: {}, callWS: () => (n++, new Promise(() => {})) };
  const realSet = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms) => realSet(f, ms >= 45e3 ? 5 : ms);
  await assert.rejects(
    D2.statistics(silent, "sensor.slow", pa, pb, "hour", ["mean"]),
    /took too long/,
  );
  await assert.rejects(
    D2.history(silent, "sensor.slow", Date.now() - HOUR, Date.now()),
    /took too long/,
  );
  await assert.rejects(
    D2.statistics(silent, "sensor.slow", pa, pb, "hour", ["mean"]),
    /took too long/,
  );
  globalThis.setTimeout = realSet;
  assert.equal(n, 3, "each ask after a timeout goes out again");
}

// ── loading edge cases ───────────────────────────────────────────────────────
{
  // hour ticks on the day the clocks change stay on whole local hours
  const dst0 = at("2026-03-29T00:00:00+01:00"),
    dst1 = at("2026-03-30T00:00:00+02:00");
  const tk = C.timeTicks(dst0, dst1, 260, 56);
  assert.equal(tk.unit, "h");
  tk.ticks.forEach((t) =>
    assert.equal(
      new Date(t).getHours() % tk.n,
      0,
      "ticks on multiples of the step",
    ),
  );
  // a series can say how long its bars are; one row alone can't
  assert.equal(C.bucketOf({ bucket: "month", pts: [[0, 1]] }), "month");
  assert.equal(C.bucketOf({ pts: [[0, 1]] }), "hour");
  // centring keeps a band's high
  assert.deepEqual(C.centre([[0, 1, 3]], "start", HOUR), [[HOUR / 2, 1, 3]]);

  // history: compressed rows with only lc; a window still to come asks nothing
  let asked2 = 0;
  const lch = {
    states: {},
    callWS: async (m) => {
      asked2++;
      const o = {};
      m.entity_ids.forEach(
        (id) => (o[id] = [{ s: "5", lc: (Date.now() - 6e5) / 1000 }]),
      );
      return o;
    },
  };
  const got = await G.data.history(
    lch,
    "sensor.lc",
    Date.now() - HOUR,
    Date.now(),
  );
  assert.equal(got["sensor.lc"].length, 1, "a row with only lc is read");
  const future = await G.data.history(
    lch,
    "sensor.later",
    Date.now() + HOUR,
    Date.now() + 2 * HOUR,
  );
  assert.deepEqual(future["sensor.later"], []);
  assert.equal(asked2, 1, "a window still to come isn't asked for");
  // charts asking in the same moment, a few ms apart, share one request
  const sh = {
    states: {},
    n: 0,
    callWS: async (m) => {
      sh.n++;
      const o = {};
      m.entity_ids.forEach((id) => (o[id] = []));
      return o;
    },
  };
  const t0s = Date.now() - HOUR;
  await Promise.all([
    G.data.history(sh, "sensor.s1", t0s, Date.now()),
    G.data.history(sh, "sensor.s2", t0s, Date.now() + 3),
  ]);
  assert.equal(sh.n, 1, "asks a few ms apart go out together");
  // a short live chart topping up keeps what a long one on the same entity needs
  const rows = {
    states: {},
    n: 0,
    callWS: async (m) => {
      rows.n++;
      const a = new Date(m.start_time).getTime();
      const b = new Date(m.end_time).getTime();
      const o = {};
      m.entity_ids.forEach((id) => {
        o[id] = [];
        for (let t = a; t < b; t += HOUR) o[id].push({ s: "1", lu: t / 1000 });
      });
      return o;
    },
  };
  const longA = Date.now() - 3 * DAY;
  await G.data.history(rows, "sensor.both", longA, Date.now());
  const realNow = Date.now;
  Date.now = () => realNow() + 60e3;
  await G.data.history(rows, "sensor.both", Date.now() - 2 * HOUR, Date.now());
  const asked3 = rows.n;
  const kept3 = (await G.data.history(rows, "sensor.both", longA, Date.now()))[
    "sensor.both"
  ];
  Date.now = realNow;
  assert.equal(rows.n, asked3, "the long window is still kept");
  assert.equal(kept3[0][0], longA, "from its start");
}

{
  // a failed refresh keeps the chart and says so; a first failure fills the chart with why
  let fail2 = false;
  const fh = {
    ...hass,
    callWS: async (m) => {
      if (fail2) throw new Error("Recorder is busy");
      return hass.callWS(m);
    },
  };
  const fc2 = new G.Card();
  fc2.connectedCallback();
  fc2.setConfig({
    span: "1d",
    start: "day",
    offset: "-1d",
    series: [
      {
        name: "F",
        data: "if (ctx.hass.fail) throw new Error('Recorder is busy'); return [[start.getTime() + 36e5, 2]]",
      },
    ],
  });
  fc2.hass = fh;
  await tick();
  await tick();
  assert.ok(fc2._plotEl.innerHTML.startsWith("<svg"));
  fh.fail = true;
  await fc2._load();
  await tick();
  assert.ok(
    fc2._plotEl.innerHTML.startsWith("<svg"),
    "the last good chart stays",
  );
  assert.ok(
    fc2._noteEl.textContent.startsWith("Couldn't refresh: Recorder is busy"),
  );
  fh.fail = false;
  await fc2._load();
  await tick();
  assert.equal(fc2._noteEl.textContent, "", "a good answer clears it");
  fc2.disconnectedCallback();

  // live: an unavailable state breaks the line, once
  const lv = new G.Card();
  lv.connectedCallback();
  lv.setConfig({
    span: "2h",
    series: [{ entity: "sensor.p1", source: "history", aggregate: "raw" }],
  });
  lv.hass = hh;
  await tick();
  await tick();
  const n0 = lv._pts[0].pts.length;
  const off = {
    ...hh.states["sensor.p1"],
    state: "unavailable",
    last_updated: new Date(Date.now() + 2000).toISOString(),
  };
  lv.hass = { ...hh, states: { ...hh.states, "sensor.p1": off } };
  lv.hass = {
    ...hh,
    states: {
      ...hh.states,
      "sensor.p1": {
        ...off,
        last_updated: new Date(Date.now() + 3000).toISOString(),
      },
    },
  };
  assert.equal(lv._pts[0].pts.length, n0 + 1, "one gap, not one per update");
  assert.equal(lv._pts[0].pts[n0][1], null);
  lv.disconnectedCallback();

  // live: a window from the start of the day that moved on loads the new day
  const roll = new G.Card();
  roll.connectedCallback();
  roll.setConfig({
    span: "1d",
    start: "day",
    series: [{ entity: "sensor.p1", source: "history" }],
  });
  roll.hass = hh;
  await tick();
  await tick();
  const today0 = roll._window[0];
  roll._window = [roll._window[0] - DAY, roll._window[1] - DAY];
  roll.hass = {
    ...hh,
    states: {
      ...hh.states,
      "sensor.p1": {
        ...hh.states["sensor.p1"],
        state: "900",
        last_updated: new Date(Date.now() + 5000).toISOString(),
      },
    },
  };
  await tick();
  await tick();
  assert.equal(roll._window[0], today0, "the new day is loaded");
  roll.disconnectedCallback();

  // seconds before midnight, loading and following live see the same day
  const realNow = Date.now;
  const midnight = C.startOf(realNow(), "day") + DAY;
  Date.now = () => midnight - 10e3;
  const late = new G.Card();
  late.connectedCallback();
  late.setConfig({
    span: "1d",
    start: "day",
    series: [{ entity: "sensor.p1", source: "history" }],
  });
  let lateAsks = 0;
  const lh = {
    ...hh,
    callWS: (m) => {
      lateAsks++;
      return hh.callWS(m);
    },
  };
  late.hass = lh;
  await tick();
  await tick();
  const lateWindow = late._window[0];
  const asksBefore = lateAsks;
  let reloads = 0;
  const load = late._load.bind(late);
  late._load = () => {
    reloads++;
    return load();
  };
  for (let k = 1; k <= 3; k++)
    late.hass = {
      ...lh,
      states: {
        ...hh.states,
        "sensor.p1": {
          ...hh.states["sensor.p1"],
          state: String(900 + k),
          last_updated: new Date(Date.now() + k * 1000).toISOString(),
        },
      },
    };
  await tick();
  assert.equal(late._window[0], lateWindow, "the day it loaded");
  assert.equal(lateAsks, asksBefore, "nothing asked again");
  assert.equal(reloads, 0, "and no new load for each new state");
  Date.now = realNow;
  late.disconnectedCallback();
}
{
  // the flow card keeps its diagram when a refresh fails, and shares are of each flow's source
  let boom = false;
  win.SolarPeriod = {
    ready: () => true,
    sel: () => ({ start: "a", upto: "b" }),
    labels: () => ({ label: "x" }),
    daysSync: () => {
      if (boom) throw new Error("no");
      return { d: { y: 10, h: 8, i: 2, e: 4, bc: 2, bd: 1 } };
    },
  };
  const f3 = new G.FlowCard();
  f3.setConfig({});
  f3.connectedCallback();
  f3._width = 340;
  f3.hass = {
    states: {
      "select.solar_energy_insights_history_period": { state: "Month" },
    },
  };
  await tick();
  const grid = f3._S.bands.findIndex((b) => b.from === "l:grid");
  f3._hot = grid;
  f3._paint();
  assert.ok(
    f3._noteEl.textContent.endsWith("100 % of what came from the grid"),
    f3._noteEl.textContent,
  );
  boom = true;
  f3._key = null;
  await f3._update();
  assert.ok(f3._F && !f3._msg, "the diagram stays after a failed refresh");
  f3.disconnectedCallback();
}

// ── 5-minute means, kept on the device, a ring while loading ──────────────────
{
  // A held value, as the time-weighted mean per bucket
  const M = 60e3;
  const b5 = C.buckets(
    [
      [0, 1],
      [2.5 * M, 3],
      [7 * M, null],
      [8 * M, 2],
    ],
    5 * M,
    0,
    12 * M,
  );
  assert.deepEqual(
    b5.map((p) => p[1]),
    [2, 2.5, 2],
    "half at 1 and half at 3 is 2; a gap doesn't count",
  );
  assert.deepEqual(
    b5.map((p) => p[0]),
    [2.5 * M, 7.5 * M, 11 * M],
    "at each bucket's middle; the one under way at the middle of what passed",
  );
  assert.deepEqual(C.buckets([[0, null]], 5 * M, 0, 5 * M), [[2.5 * M, null]]);
  assert.ok(
    C.spinner().includes("animateTransform"),
    "the ring turns by itself",
  );

  // Raw history is drawn as 5-minute means by default
  const agg = new G.Card();
  agg.connectedCallback();
  agg.setConfig({
    span: "2h",
    series: [{ entity: "sensor.p1", source: "history", type: "line" }],
  });
  agg.hass = hh;
  await tick();
  await tick();
  assert.ok(
    agg._pts[0].raw,
    "the states are kept to top up the bucket under way",
  );
  assert.ok(
    agg._pts[0].pts.every((p, i, a) => !i || p[0] - a[i - 1][0] <= 5 * M),
    "one point per 5 minutes",
  );
  assert.ok(
    !/H[\d.]+V/.test(agg._plotEl.innerHTML),
    "means are a line, not steps",
  );
  assert.throws(
    () =>
      agg.setConfig({
        span: "2h",
        series: [
          { entity: "sensor.p1", source: "history", aggregate: "often" },
        ],
      }),
    /aggregate is raw or a span/,
  );

  // keep: the last answer at once, then the new one; a failure keeps it
  const mem = {};
  globalThis.localStorage = {
    get length() {
      return Object.keys(mem).length;
    },
    key: (i) => Object.keys(mem)[i],
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => (mem[k] = String(v)),
    removeItem: (k) => delete mem[k],
  };
  win.localStorage = globalThis.localStorage;
  const K = G.data.keep;
  let woke = 0;
  let r = K("t1", { scope: "d1", el: () => woke++ }, async () => [1, 2]);
  assert.equal(r.v, undefined, "nothing at first");
  assert.ok(r.loading);
  await tick();
  r = K("t1", { scope: "d1" }, async () => [9]);
  assert.deepEqual(
    r.v,
    [1, 2],
    "the answer, and not asked again before it's due",
  );
  assert.ok(r.fresh && !r.loading);
  assert.equal(woke, 1, "the card is redrawn when the answer comes");
  assert.ok(G.data.store.get("t1", "d1"), "kept on the device");
  assert.equal(G.data.store.get("t1", "d2"), null, "another day reads as none");
  r = K("t1", { scope: "d1", every: 0 }, async () => {
    throw new Error("offline");
  });
  await tick();
  r = K("t1", { scope: "d1", every: 0, retry: 1e9 }, async () => [7]);
  assert.deepEqual(r.v, [1, 2], "a failed read keeps what is shown");
  assert.equal(r.error, "offline");
  assert.ok(!r.loading, "and isn't asked again before the retry");

  // A chart draws what it showed last at once, with a ring until the answer
  const cfg = {
    span: "2h",
    series: [{ entity: "sensor.p1", source: "history", type: "line" }],
  };
  const first = new G.Card();
  first.connectedCallback();
  first.setConfig(cfg);
  first.hass = hh;
  await tick();
  await tick();
  assert.ok(
    Object.keys(mem).some((k) => k.startsWith("sg1:chart:")),
    "kept",
  );
  let answer;
  const slowH = {
    ...hh,
    callWS: (q) =>
      q.type === "history/history_during_period"
        ? new Promise((res) => (answer = () => res({})))
        : hh.callWS(q),
  };
  const second = new G.Card();
  second.connectedCallback();
  second.setConfig({ ...cfg, title: "again" });
  second._raw = first._raw;
  second._pts = null;
  second._width = 360;
  second.hass = slowH;
  // Before anything is answered (even from this page's own memory)
  assert.ok(
    second._pts && second._kept,
    "drawn from the device before the answer",
  );
  second._paintNow();
  assert.ok(second._plotEl.innerHTML.startsWith("<svg"), "as a chart");
  assert.ok(second._plotEl.innerHTML.includes('class="spin"'), "with a ring");
  if (answer) answer();
  await tick();
  await tick();
  assert.ok(!second._kept, "then this page's answer");
  assert.ok(
    !second._plotEl.innerHTML.includes('class="spin"'),
    "no ring once answered",
  );
}

// ── the flow card: carried in and kept from the battery's stored energy ──
{
  const d0 = new Date("2026-12-10T00:00").getTime(),
    d1 = new Date("2026-12-11T00:00").getTime(),
    HR = 36e5;
  win.SolarDash = {
    config: () => ({ entities: { battery_energy: "sensor.bat_kwh" } }),
  };
  win.SolarPeriod = {
    ready: () => true,
    sel: () => ({ start: "2026-12-10", upto: "2026-12-11" }),
    labels: () => ({ label: "10 Dec" }),
    daysSync: () => ({ "2026-12-10": { y: 12, i: 4, e: 1, bc: 6, bd: 6.3 } }),
    hoursSync: () => ({
      "2026-12-10": { bc: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6], i: [4] },
    }),
  };
  let asked = 0;
  const fh = new G.FlowCard();
  fh.setConfig({});
  fh.connectedCallback();
  fh._width = 360;
  fh.hass = {
    states: { "select.solar_energy_insights_history_period": { state: "Day" } },
    callWS: async (q) => {
      asked++;
      assert.equal(q.statistic_ids[0], "sensor.bat_kwh");
      const out = [];
      for (let t = d0 - HR; t <= d1; t += HR) {
        // 5.1 at midnight, down to 3.1 by morning, 4.4 again at the next midnight
        const v =
          t < d0 + 6 * HR
            ? 5.1 - Math.max(0, (t - d0) / HR) * 0.4
            : t >= d1 - HR
              ? 4.4
              : 3.1;
        out.push({
          start: t,
          min: v - (t >= d0 && t < d0 + 5 * HR ? 0.4 : 0),
          max: v,
        });
      }
      return { "sensor.bat_kwh": out };
    },
  };
  await tick();
  await tick();
  fh._paint();
  const lines = fh._S.mid[0].lines;
  assert.ok(asked >= 1, "the battery's statistics are asked for");
  assert.ok(
    lines.includes("2.0 from before · 1.3 left"),
    "carried in and kept, above the day's lowest: " + JSON.stringify(lines),
  );
  assert.ok(
    lines.includes("≥ 100 % of it from sun"),
    "nothing bought while charging",
  );
  fh.disconnectedCallback();
  // The old layout, kept: the battery on both sides
  const fo = new G.FlowCard();
  fo.setConfig({ layout: "sides" });
  fo.connectedCallback();
  fo._width = 360;
  fo.hass = {
    states: { "select.solar_energy_insights_history_period": { state: "Day" } },
  };
  await tick();
  assert.ok(!fo._S.mid, "no middle column");
  assert.ok(
    fo._S.left.some((n) => n.id === "battery") &&
      fo._S.right.some((n) => n.id === "battery"),
  );
  fo.disconnectedCallback();
}

// ── presets: ready-made charts from the integration's settings ──────────────
{
  const S = {
    entities: {
      solar: "sensor.solar_total",
      house: "sensor.house_total",
      soc: "sensor.soc",
      battery_charged: "sensor.charged_total",
      battery_discharged: "sensor.discharged_total",
      battery_capacity: "sensor.capacity",
      solcast_today: "sensor.solcast_today",
    },
    strings: [
      {
        n: 1,
        name: "PV1",
        power: "sensor.pv1",
        power_per_kwp: "sensor.pv1_kwp",
      },
      {
        n: 2,
        name: "PV2",
        power: "sensor.pv2",
        power_per_kwp: "sensor.pv2_kwp",
      },
    ],
  };
  const before = win.SolarDash;
  win.SolarDash = undefined;
  assert.equal(
    G.presetConfig({ preset: "power" }),
    null,
    "a preset waits for the settings",
  );
  win.SolarDash = { config: () => S };
  const power = G.presetConfig({ preset: "power", height: 300 });
  const names = power.series.map((s) => s.name);
  assert.deepEqual(names, ["Solar", "Forecast", "House", "Battery", "Plan"]);
  assert.equal(power.height, 300, "an option written next to it wins");
  assert.equal(power.series[0].scale, 12, "kWh per 5 minutes as kW");
  G.normalise(power);
  const strings = G.presetConfig({ preset: "strings", per_kwp: true });
  assert.deepEqual(
    strings.series.map((s) => s.entity),
    ["sensor.pv1_kwp", "sensor.pv2_kwp"],
  );
  assert.ok(!("per_kwp" in strings), "the preset's own options are used up");
  G.normalise(strings);
  const battery = G.presetConfig({ preset: "battery" });
  assert.equal(battery.series[1].scale, -1, "discharged below the line");
  const note = new Function("hass", "series", battery.note);
  assert.equal(
    note(
      { states: { "sensor.capacity": { state: "10", attributes: {} } } },
      {
        Charged: [
          [0, 100],
          [1, 100],
        ],
        Discharged: [
          [0, -90],
          [1, -90],
        ],
      },
    ),
    "Round trip 90 % (discharged ÷ charged) · 18 full cycles.",
  );
  G.normalise(battery);
  win.SolarDash = { config: () => ({ entities: {}, strings: [] }) };
  assert.throws(
    () => G.presetConfig({ preset: "battery" }),
    /charged and discharged/,
  );
  assert.throws(() => G.presetConfig({ preset: "strings" }), /power sensor/);
  assert.throws(() => G.presetConfig({ preset: "nope" }), /preset is one of/);
  // A card with a preset builds itself once the settings are there
  win.SolarDash = undefined;
  const pc = new G.Card();
  pc.setConfig({ preset: "strings" });
  assert.equal(pc._config, undefined, "nothing to draw before the settings");
  win.SolarDash = { config: () => S };
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(pc._config.series.length, 2, "built from the settings");
  clearTimeout(pc._presetT);
  win.SolarDash = before;
}

console.log("ok");
process.exit(0);
