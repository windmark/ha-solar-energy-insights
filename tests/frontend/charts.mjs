// SolarChart, in Node with a minimal stand-in for the browser: the chart opens
// over the page, reads the recorder's statistics for the range picked and the
// history around it, keeps its y axis while the range changes view, and closes.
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

class Node {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.attrs = {};
    this.style = {};
    this.html = "";
    this.parent = null;
  }
  set innerHTML(v) {
    this.html = v;
    // the chart's parts, found by their data-c
    this.parts = {};
    for (const m of v.matchAll(/data-c="(\w+)"/g)) {
      const n = new Node("div");
      n.attrs["data-c"] = m[1];
      n.parent = this;
      this.parts[m[1]] = n;
    }
  }
  get innerHTML() {
    return this.html;
  }
  set textContent(v) {
    this.html = String(v);
  }
  get textContent() {
    return this.html.replace(/<[^>]+>/g, "");
  }
  get clientWidth() {
    return 600;
  }
  get offsetWidth() {
    return 100;
  }
  get offsetHeight() {
    return 20;
  }
  getBoundingClientRect() {
    return {
      left: 0,
      top: 0,
      right: 600,
      bottom: 300,
      width: 600,
      height: 300,
    };
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  querySelector(sel) {
    const m = /data-c="(\w+)"/.exec(sel);
    return m && this.parts ? this.parts[m[1]] : null;
  }
  addEventListener(t, f) {
    (this.listeners[t] = this.listeners[t] || []).push(f);
  }
  fire(t, ev) {
    (this.listeners[t] || []).forEach((f) => f(ev));
  }
  appendChild(n) {
    n.parent = this;
    this.children.push(n);
    return n;
  }
  remove() {
    if (this.parent)
      this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  setPointerCapture() {}
  contains() {
    return false;
  }
}

const body = new Node("body");
const calls = [];
const H = 3600e3;
const hass = {
  states: {},
  callWS: async (q) => {
    calls.push(q);
    const step = { "5minute": 300e3, hour: H, day: 864e5 }[q.period] || H;
    const a = new Date(q.start_time).getTime(),
      b = new Date(q.end_time).getTime(),
      out = {};
    q.statistic_ids.forEach((id) => {
      const rows = [];
      for (let t = Math.floor(a / step) * step; t < b; t += step)
        rows.push({
          start: t,
          end: t + step,
          mean: id === "sensor.big" ? 7 : 1,
          change: 2,
        });
      out[id] = rows;
    });
    return out;
  },
};
globalThis.window = globalThis;
globalThis.innerWidth = 800;
globalThis.innerHeight = 600;
globalThis.SVGElement = class {};
globalThis.document = {
  body,
  documentElement: {},
  addEventListener() {},
  removeEventListener() {},
  createElement: (t) => new Node(t),
  getElementById: (id) => body.children.find((c) => c.id === id) || null,
  querySelector: (s) => (s === "home-assistant" ? { hass } : null),
};
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
eval(
  fs.readFileSync(
    path.join(
      ROOT,
      "custom_components/solar_energy_insights/frontend/solar-energy-insights.js",
    ),
    "utf8",
  ),
);
const settle = () => new Promise((r) => setTimeout(r, 5));
const SC = window.SolarChart;
check("SolarChart is exposed", SC && typeof SC.open === "function");
check("durations read", SC.dur("3h") === 3 * H && SC.dur("7d") === 7 * 864e5);

const chart = SC.open({
  id: "t",
  ranges: [
    { key: "8h", label: "8 h", last: "4h", ahead: "4h" },
    { key: "7d", label: "7 days", last: "7d" },
  ],
  axes: { left: { unit: "kW" }, right: { min: 0, max: 100, unit: "%" } },
  series: [
    {
      key: "a",
      name: "Solar",
      color: "#f5b83d",
      type: "area",
      stat: "sensor.a",
    },
    { key: "b", name: "Big", color: "#fff", stat: "sensor.big" },
    { key: "c", name: "Sum", color: "#0f0", calc: { add: ["a", "b"] } },
    {
      key: "s",
      name: "Battery",
      color: "#8be36a",
      axis: "right",
      stat: "sensor.soc",
    },
  ],
});
check("opens once", chart && !SC.open({ id: "t" }));
const ov = body.children.find((c) => c.id === "sei-chart-t");
check("the chart is on the page", !!ov);
await settle();
const svg = ov.parts.chart.html;
check("draws the series", (svg.match(/<path/g) || []).length >= 4);
// 8 h asks five-minute means for the week before (what the recorder keeps),
// so the view can pan back past the range
const first = calls.find((q) => q.period === "5minute") || {};
check("five-minute statistics", first.period === "5minute");
check(
  "history before the range is loaded",
  Date.now() - new Date(first.start_time).getTime() > 6.9 * 864e5,
);
check("power asked in kW", first.units && first.units.power === "kW");
// fixed scale: fits the biggest value loaded (Sum = 8) and doesn't change.
// Only the y axis: a time on the x axis can be anchored at its end too, at
// some hours of the day.
const labels = (h) =>
  [...h.matchAll(/text-anchor="end"[^>]*>([^<]+)</g)]
    .map((m) => m[1])
    .filter((l) => !/\d:\d\d/.test(l))
    .join(",");
check("y axis fits everything loaded", /8/.test(labels(svg)));
const info = ov.parts.info.textContent;
check("shows the range in view", / – /.test(info));
// a tap puts the marker and reads every series
const chartEl = ov.parts.chart;
chartEl.fire("pointerdown", { pointerId: 1, clientX: 300 });
chartEl.fire("pointerup", { pointerId: 1, clientX: 300, type: "pointerup" });
const read = ov.parts.info.innerHTML;
check(
  "the marker reads the series",
  /Solar 1\.00 kW/.test(read) && /Sum 8\.00 kW/.test(read),
);
check("right axis series in its unit", /Battery 1\.00 %/.test(read));
// panning keeps the y axis
chartEl.fire("pointerdown", { pointerId: 2, clientX: 300 });
for (let x = 310; x < 500; x += 10)
  chartEl.fire("pointermove", { pointerId: 2, clientX: x });
chartEl.fire("pointerup", { pointerId: 2, clientX: 500, type: "pointerup" });
check(
  "the y axis stays while panning",
  labels(ov.parts.chart.html) === labels(svg),
);
// another range: hourly means and its own history
calls.length = 0;
ov.parts.ranges.fire("click", { target: { getAttribute: () => "7d" } });
await settle();
check(
  "7 days reads hourly means",
  calls.length && calls.every((q) => q.period === "hour"),
);
ov.parts.close.fire("click", {});
check("closes", !body.children.includes(ov));

// bars: energy per day, stacked, with a link from the marker
let linked = null;
SC.open({
  id: "bars",
  ranges: [{ key: "m", label: "Month", days: 30 }],
  series: [
    {
      key: "p",
      name: "PV",
      color: "#f5b83d",
      type: "bar",
      stack: "sol",
      stat: "sensor.a",
      kind: "mean",
      integrate: true,
    },
    {
      key: "h",
      name: "House",
      color: "#4c7cf3",
      type: "bar",
      stat: "sensor.h",
    },
  ],
  link: { label: () => "Open day", run: (t, p) => (linked = p) },
});
await settle();
const bars = body.children.find((c) => c.id === "sei-chart-bars");
check(
  "daily buckets",
  calls.some((q) => q.period === "day"),
);
check("bars drawn", (bars.parts.chart.html.match(/<rect /g) || []).length > 30);
bars.parts.chart.fire("pointerdown", { pointerId: 1, clientX: 400 });
bars.parts.chart.fire("pointerup", {
  pointerId: 1,
  clientX: 400,
  type: "pointerup",
});
check(
  "a day's mean power is its energy",
  /PV 24\.0/.test(bars.parts.info.innerHTML),
);
check("the link is offered", /Open day/.test(bars.parts.info.innerHTML));
bars.parts.info.fire("click", {
  target: { getAttribute: (k) => (k === "data-c" ? "link" : null) },
});
check("the link gets the bar", linked && linked.length === 3);

// a touch that scrolled is not a tap
check(
  "a tap counts once",
  SC.tapped({ type: "mouseup" }) && !SC.tapped({ type: "mouseup" }),
);
console.log("ok");
