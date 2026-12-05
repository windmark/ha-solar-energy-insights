// SolarChart reaching back past the five-minute statistics: the hourly means
// before them still draw as a line and read under the marker.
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
const now = Date.now(),
  D = 864e5;
SC.open({
  id: "mix",
  ranges: [{ key: "x", view: () => [now - 9 * D, now - 8.5 * D] }],
  series: [{ key: "a", name: "Solar", color: "#f00", stat: "sensor.a" }],
});
await settle();
const ov = body.children.find((c) => c.id === "sei-chart-mix");
const ch = ov.parts.chart;
const pathOf = () =>
  (ch.html.match(/<path d="([^"]*)" fill="none"/) || [])[1] || "";
check("five-minute means draw a line", (pathOf().match(/L/g) || []).length > 0);
// pan back a day and a half, into the hourly means: drag to the right
ch.fire("pointerdown", { pointerId: 1, clientX: 0 });
for (let x = 10; x <= 1640; x += 10)
  ch.fire("pointermove", { pointerId: 1, clientX: x });
ch.fire("pointerup", { pointerId: 1, clientX: 1640, type: "pointerup" });
check("hourly means draw a line too", (pathOf().match(/L/g) || []).length > 10);
ch.fire("pointerdown", { pointerId: 2, clientX: 290 });
ch.fire("pointerup", { pointerId: 2, clientX: 290, type: "pointerup" });
check("and read under the marker", /Solar/.test(ov.parts.info.textContent));
console.log("ok");
