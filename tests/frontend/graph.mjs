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
plot.listeners.pointerdown[0]({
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
off.hass = hass;
await tick();
assert.equal(off._stale, true);
assert.equal(off._pts, null);
[card, bad, off].forEach((c) => c.disconnectedCallback());

console.log("ok");
process.exit(0);
