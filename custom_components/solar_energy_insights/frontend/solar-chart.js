/* ── Solar charts (window.SolarGraph) ─────────────────────────────────────────────
   A small chart card for dashboards, `custom:solar-energy-insights-chart`: lines,
   areas and bars over time from the recorder's long-term statistics, or from a
   function. It is its own module, in three layers that can be tested apart:

   - core: pure functions, no DOM and no Home Assistant. Time windows and the
     calendar, scales and ticks, stacking, thinning long series, and drawing a
     model as SVG markup at the exact size it will be shown.
   - data: one place that asks the recorder. Requests made in the same moment by
     any number of charts go out as one; answers are kept until the period they
     cover can still change, and closed periods are kept for good.
   - kept: what a card showed last, kept on the device, so a page opened again
     draws at once and then tops up; a failed read keeps what is shown.
   - the card: reads its settings, asks for the data, draws at its own width
     (redrawn when that changes), only while on screen, and answers taps and
     hovers with a readout of every series at that moment.

   SVG rather than canvas: crisp at any pixel density, styled by the theme, and
   cheap for the hundreds of points a dashboard chart shows. Text is drawn at its
   real size, never scaled with the picture, so it reads the same on every
   screen. */
(function (root) {
  "use strict";
  const VER = 5;
  if (root.SolarGraph && root.SolarGraph.v >= VER) return;

  const MIN = 60e3,
    HOUR = 36e5,
    DAY = 864e5;
  // The recorder keeps five-minute statistics for 10 days by default.
  const SHORT_TERM = 9.5 * DAY;

  /* ══ core ═════════════════════════════════════════════════════════════════════ */

  // "24h", "7d", "2w", "30min", "1mo", "1y", "-1d", "+6h" → { n, unit }
  const UNITS = {
    m: "min",
    min: "min",
    h: "h",
    d: "d",
    w: "w",
    mo: "mo",
    month: "mo",
    y: "y",
    year: "y",
  };
  const parseSpan = (s) => {
    if (s === null || s === undefined || s === "") return null;
    if (typeof s === "number") return { n: s / HOUR, unit: "h" };
    const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*([a-z]+)\s*$/i.exec(String(s));
    if (!m || !UNITS[m[2].toLowerCase()]) return null;
    return { n: +m[1], unit: UNITS[m[2].toLowerCase()] };
  };
  // Calendar units go by the local calendar, so DST and month lengths hold.
  const addSpan = (t, sp, times) => {
    const k = (times === undefined ? 1 : times) * sp.n;
    const d = new Date(t);
    switch (sp.unit) {
      case "min":
        return t + k * MIN;
      case "h":
        return t + k * HOUR;
      case "d":
        d.setDate(d.getDate() + k);
        return d.getTime();
      case "w":
        d.setDate(d.getDate() + 7 * k);
        return d.getTime();
      case "mo":
        d.setMonth(d.getMonth() + k);
        return d.getTime();
      case "y":
        d.setFullYear(d.getFullYear() + k);
        return d.getTime();
    }
    return t;
  };
  const startOf = (t, unit) => {
    const d = new Date(t);
    switch (unit) {
      case "minute":
        d.setSeconds(0, 0);
        break;
      case "hour":
        d.setMinutes(0, 0, 0);
        break;
      case "day":
        d.setHours(0, 0, 0, 0);
        break;
      case "week":
        d.setHours(0, 0, 0, 0);
        d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
        break;
      case "month":
        d.setHours(0, 0, 0, 0);
        d.setDate(1);
        break;
      case "year":
        d.setHours(0, 0, 0, 0);
        d.setMonth(0, 1);
        break;
      default:
        return t;
    }
    return d.getTime();
  };

  /* The window a chart shows: `span` long; from the start of the current `start`
     unit (day, week, month, year, hour) moved by `offset`, or else ending now
     moved by `offset`. */
  const windowOf = (cfg, now) => {
    const span = parseSpan(cfg.span || "24h") || { n: 24, unit: "h" };
    const off = parseSpan(cfg.offset);
    let a, b;
    if (cfg.start && cfg.start !== "now") {
      a = startOf(now, cfg.start);
      if (off) a = addSpan(a, off);
      b = addSpan(a, span);
    } else {
      b = off ? addSpan(now, off) : now;
      a = addSpan(b, span, -1);
    }
    return [a, b];
  };

  const STEP = {
    "5minute": 5 * MIN,
    hour: HOUR,
    day: DAY,
    week: 7 * DAY,
    month: 30 * DAY,
  };
  // A bucket's end: days, weeks and months by the calendar.
  const bucketEnd = (t, period) =>
    period === "month"
      ? addSpan(t, { n: 1, unit: "mo" })
      : period === "week"
        ? addSpan(t, { n: 1, unit: "w" })
        : period === "day"
          ? addSpan(t, { n: 1, unit: "d" })
          : t + (STEP[period] || HOUR);
  /* The statistics period that suits a window: bars count energy per hour, day
     or month; lines and areas show the mean at the finest detail the recorder
     still holds for that window. */
  const autoPeriod = (a, b, bars, now) => {
    const span = b - a;
    if (bars)
      return span <= 2 * DAY ? "hour" : span <= 92 * DAY ? "day" : "month";
    if (span <= 2 * DAY && a >= (now || Date.now()) - SHORT_TERM)
      return "5minute";
    return span <= 31 * DAY ? "hour" : span <= 400 * DAY ? "day" : "month";
  };

  // Nice steps: 1, 2, 2.5, 5 × a power of ten.
  const niceStep = (span, n) => {
    const raw = Math.max(span, 1e-9) / Math.max(n, 1),
      p = Math.pow(10, Math.floor(Math.log10(raw)));
    return (
      [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw * 0.999) ||
      10 * p
    );
  };
  // A bound: a number is fixed; "~6" is at least 6 (more if the data needs it).
  const bound = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const s = String(v).trim();
    const soft = s.startsWith("~");
    const n = parseFloat(soft ? s.slice(1) : s);
    return Number.isFinite(n) ? { n, soft } : null;
  };
  /* The scale of one y axis: from the data's range, the bounds asked for and
     zero for bars and areas; `ticks` is how many lines fit the height. */
  const yScale = (lo, hi, opts) => {
    const o = opts || {};
    const bmin = bound(o.min),
      bmax = bound(o.max);
    let a = Number.isFinite(lo) ? lo : 0,
      b = Number.isFinite(hi) ? hi : 1;
    if (o.zero) {
      a = Math.min(a, 0);
      b = Math.max(b, 0);
    }
    if (bmin) a = bmin.soft ? Math.min(a, bmin.n) : bmin.n;
    if (bmax) b = bmax.soft ? Math.max(b, bmax.n) : bmax.n;
    if (!(b > a)) {
      const c = a;
      a = c - (Math.abs(c) || 1) * 0.5;
      b = c + (Math.abs(c) || 1) * 0.5;
      if (o.zero && c >= 0) a = 0;
    }
    const step = niceStep(b - a, Math.max(2, o.ticks || 4));
    const lo2 = bmin && !bmin.soft ? a : Math.floor(a / step + 1e-9) * step;
    const hi2 = bmax && !bmax.soft ? b : Math.ceil(b / step - 1e-9) * step;
    const ticks = [];
    for (
      let v = Math.ceil(lo2 / step - 1e-9) * step;
      v <= hi2 + step * 1e-6;
      v += step
    )
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
    return { min: lo2, max: hi2, step, ticks };
  };

  /* Time ticks that fit the width: the smallest step that leaves room for each
     label, on round local times (whole hours, days, Mondays, months). */
  const TIME_STEPS = [
    [5, "min"],
    [15, "min"],
    [30, "min"],
    [1, "h"],
    [2, "h"],
    [3, "h"],
    [4, "h"],
    [6, "h"],
    [12, "h"],
    [1, "d"],
    [2, "d"],
    [7, "w"],
    [14, "w"],
    [1, "mo"],
    [2, "mo"],
    [3, "mo"],
    [6, "mo"],
    [1, "y"],
  ];
  const approx = (n, unit) =>
    n *
    { min: MIN, h: HOUR, d: DAY, w: DAY, mo: 30.4 * DAY, y: 365 * DAY }[unit];
  const timeTicks = (a, b, width, labelPx) => {
    const room = Math.max(1, Math.floor(width / (labelPx || 56)));
    const span = b - a;
    const pick =
      TIME_STEPS.find(([n, u]) => span / approx(n, u) <= room) ||
      TIME_STEPS[TIME_STEPS.length - 1];
    const [n, u] = pick;
    const ticks = [];
    let t;
    if (u === "min") {
      const ms = approx(n, u);
      t = Math.ceil(a / ms - 1e-9) * ms;
      for (; t <= b; t += ms) ticks.push(t);
    } else if (u === "h") {
      // Whole hours on the local clock, on multiples of the step from midnight,
      // so the day the clocks change still reads 00, 06, 12, 18.
      t = startOf(a, "hour");
      if (t < a) t += HOUR;
      for (; t <= b; t += HOUR)
        if (new Date(t).getHours() % n === 0) ticks.push(t);
    } else if (u === "d") {
      t = startOf(a, "day");
      if (t < a) t = addSpan(t, { n: 1, unit: "d" });
      for (; t <= b; t = addSpan(t, { n, unit: "d" })) ticks.push(t);
    } else if (u === "w") {
      t = startOf(a, "week");
      if (t < a) t = addSpan(t, { n: 1, unit: "w" });
      for (; t <= b; t = addSpan(t, { n: n / 7, unit: "w" })) ticks.push(t);
    } else {
      const months = u === "y" ? 12 * n : n;
      t = startOf(a, "month");
      if (t < a) t = addSpan(t, { n: 1, unit: "mo" });
      // Months on multiples of the step from January, so labels line up.
      while (new Date(t).getMonth() % months)
        t = addSpan(t, { n: 1, unit: "mo" });
      for (; t <= b; t = addSpan(t, { n: months, unit: "mo" })) ticks.push(t);
    }
    return { ticks, unit: u, n };
  };
  // A tick's label in the locale: times of day (the weekday at midnight), days
  // with the month on the 1st and at the first tick, months with the year in
  // January and at the first tick.
  const tickLabel = (t, unit, first, locale) => {
    const d = new Date(t);
    const fmt = (o) => {
      try {
        return new Intl.DateTimeFormat(locale || undefined, o).format(d);
      } catch (x) {
        return new Intl.DateTimeFormat(undefined, o).format(d);
      }
    };
    if (unit === "min" || unit === "h") {
      if (d.getHours() === 0 && d.getMinutes() === 0)
        return fmt({ weekday: "short" });
      return fmt({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    }
    if (unit === "d" || unit === "w")
      return d.getDate() === 1 || first
        ? fmt({ day: "numeric", month: "short" })
        : fmt({ day: "numeric" });
    return d.getMonth() === 0 || first
      ? fmt({ month: "short", year: "2-digit" })
      : fmt({ month: "short" });
  };

  /* Long lines thinned to what the width can show: per pixel column the first,
     lowest, highest and last point, in time order, so peaks stay and the shape
     doesn't change. Gaps (null) are kept. */
  const thin = (pts, a, b, width) => {
    if (pts.length <= width * 2) return pts;
    const out = [];
    let col = null,
      bucket = [];
    const flush = () => {
      if (!bucket.length) return;
      if (bucket.length <= 4) {
        out.push(...bucket);
      } else {
        let lo = bucket[0],
          hi = bucket[0];
        for (const p of bucket) {
          if (p[1] < lo[1]) lo = p;
          if (p[1] > hi[1]) hi = p;
        }
        const keep = [bucket[0], lo, hi, bucket[bucket.length - 1]];
        const seen = new Set();
        keep
          .sort((x, y) => x[0] - y[0])
          .forEach((p) => {
            if (!seen.has(p)) {
              seen.add(p);
              out.push(p);
            }
          });
      }
      bucket = [];
    };
    for (const p of pts) {
      if (p[1] === null || p[1] === undefined) {
        flush();
        out.push(p);
        col = null;
        continue;
      }
      const c = Math.floor(((p[0] - a) / (b - a)) * width);
      if (c !== col) {
        flush();
        col = c;
      }
      bucket.push(p);
    }
    flush();
    return out;
  };

  /* Bars on top of each other: per stack, positive values build up from zero and
     negative ones down, each bar keeping its base. Returns, per series index,
     [t, v, base] points. */
  // The stack a bar series is in: its own, without a `stack` setting.
  const stackKey = (s, i) =>
    s.stack === undefined || s.stack === null ? "#" + i : String(s.stack);
  const stackBars = (series) => {
    const out = series.map(() => null);
    const groups = {};
    series.forEach((s, i) => {
      if (s.type !== "bar" || s.hidden) return;
      const g = stackKey(s, i);
      (groups[g] = groups[g] || []).push(i);
    });
    Object.values(groups).forEach((idx) => {
      const up = new Map(),
        down = new Map();
      idx.forEach((i) => {
        out[i] = series[i].pts.map(([t, v]) => {
          if (v === null || v === undefined || !Number.isFinite(v))
            return [t, null, 0];
          const m = v >= 0 ? up : down;
          const base = m.get(t) || 0;
          m.set(t, base + v);
          return [t, v, base];
        });
      });
    });
    return { bars: out };
  };

  // How long one bar's bucket is, from its period or, for points from a
  // function, from the gaps between them (a month when they're a month apart).
  const bucketOf = (s) => {
    if (s.period) return s.period;
    if (s.bucket) return s.bucket;
    const ts = s.pts.map((p) => p[0]).sort((x, y) => x - y);
    const gaps = [];
    for (let i = 1; i < ts.length; i++)
      if (ts[i] > ts[i - 1]) gaps.push(ts[i] - ts[i - 1]);
    if (!gaps.length) return "hour";
    gaps.sort((x, y) => x - y);
    const g = gaps[Math.floor(gaps.length / 2)];
    return g >= 27 * DAY
      ? "month"
      : g >= 6.5 * DAY
        ? "week"
        : g >= 0.9 * DAY
          ? "day"
          : g;
  };
  /* Points from a function at the start (or end) of their bucket, moved to its
     middle, where bars and readouts expect them. */
  const centre = (pts, align, bucket) => {
    if (align !== "start" && align !== "end") return pts;
    const bk = bucket || bucketOf({ pts });
    return pts.map(([t, ...v]) => {
      const t0 =
        align === "start"
          ? t
          : typeof bk === "string"
            ? addSpan(t, {
                n: -1,
                unit: { month: "mo", week: "w", day: "d" }[bk] || "h",
              })
            : t - bk;
      const t1 = typeof bk === "string" ? bucketEnd(t0, bk) : t0 + bk;
      return [(t0 + t1) / 2, ...v];
    });
  };

  const esc = (s) =>
    String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const fmtNum = (v, decimals) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return "–";
    if (decimals !== undefined && decimals !== null) return v.toFixed(decimals);
    const a = Math.abs(v);
    return a >= 100 || a === 0
      ? v.toFixed(0)
      : a >= 10
        ? v.toFixed(1)
        : v.toFixed(2);
  };
  const r1 = (v) => Math.round(v * 10) / 10;

  /* Everything a chart needs to be drawn, laid out for a width and height: the
     scales, where each series' points and bars go, the ticks. Kept apart from
     the drawing so a tap can be read against the same layout. */
  const layout = (model, width, height) => {
    const theme = model.theme || {};
    const font = theme.font || 11;
    const charW = font * 0.6;
    const axes = model.axes || {};
    const series = model.series.filter((s) => !s.hidden);
    const [a, b] = model.window;
    const hasRight = series.some((s) => s.axis === "right");
    // y ranges per axis, with stacked bars counted as they stand
    const { bars } = stackBars(model.series);
    const range = { left: [Infinity, -Infinity], right: [Infinity, -Infinity] };
    const zero = { left: false, right: false };
    model.series.forEach((s, i) => {
      if (s.hidden) return;
      const ax = s.axis === "right" ? "right" : "left";
      const r = range[ax];
      if (s.type === "bar" || s.type === "area") zero[ax] = true;
      if (s.type === "band") {
        for (const p of s.pts) {
          if (p[0] < a || p[0] > b) continue;
          [p[1], p[2]].forEach((v) => {
            if (v === null || v === undefined || !Number.isFinite(v)) return;
            r[0] = Math.min(r[0], v);
            r[1] = Math.max(r[1], v);
          });
        }
        return;
      }
      const pts =
        s.type === "bar" ? bars[i] : s.pts.map((p) => [p[0], p[1], 0]);
      for (const p of pts) {
        if (p[1] === null || p[1] === undefined || !Number.isFinite(p[1]))
          continue;
        if (s.type !== "bar" && (p[0] < a || p[0] > b)) continue;
        // A bar counts while any of its bucket is in the window.
        if (s.type === "bar") {
          const bk = bucketOf(s);
          const half =
            (typeof bk === "string" ? bucketEnd(p[0], bk) - p[0] : bk) / 2;
          if (p[0] + half <= a || p[0] - half >= b) continue;
        }
        const top = p[2] + p[1];
        r[0] = Math.min(r[0], top, p[2]);
        r[1] = Math.max(r[1], top, p[2]);
      }
    });
    const head = Math.max(font + 4, 14);
    const plotH = Math.max(40, height - head - (font + 10));
    const nTicks = Math.max(2, Math.min(6, Math.floor(plotH / 36)));
    const ys = {};
    ["left", "right"].forEach((ax) => {
      const o = axes[ax] || {};
      ys[ax] = yScale(range[ax][0], range[ax][1], {
        min: o.min,
        max: o.max,
        zero: zero[ax],
        ticks: nTicks,
      });
    });
    // One number of decimals per axis, as many as its step needs: 0, 2, 4, not 0.00, 2.00.
    const stepDecimals = (step) => {
      for (let d = 0; d < 6; d++)
        if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-6)
          return d;
      return 6;
    };
    const label = (ax, v) => {
      const o = axes[ax] || {};
      const d =
        o.decimals === undefined || o.decimals === null
          ? stepDecimals(ys[ax].step)
          : o.decimals;
      return fmtNum(v, d) + (o.unit ? " " + o.unit : "");
    };
    const wOf = (ax) =>
      Math.max(...ys[ax].ticks.map((v) => label(ax, v).length)) * charW + 8;
    const left = Math.ceil(
      axes.left && axes.left.show === false ? 4 : wOf("left"),
    );
    const right = Math.ceil(
      hasRight && !(axes.right && axes.right.show === false) ? wOf("right") : 6,
    );
    const plot = {
      x: left,
      y: head / 2,
      w: Math.max(20, width - left - right),
      h: plotH,
    };
    const X = (t) => plot.x + ((t - a) / (b - a)) * plot.w;
    const Y = (ax, v) => {
      const s = ys[ax];
      return plot.y + plot.h - ((v - s.min) / (s.max - s.min || 1)) * plot.h;
    };
    const tt = timeTicks(a, b, plot.w, Math.max(48, charW * 9));
    // bars: side by side per bucket unless stacked
    const barSeries = model.series
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.type === "bar" && !s.hidden);
    const slots = [...new Set(barSeries.map(({ s, i }) => stackKey(s, i)))];
    return {
      width,
      height,
      plot,
      X,
      Y,
      ys,
      label,
      window: [a, b],
      ticks: tt,
      bars,
      slots,
      stackKey,
      series: model.series,
    };
  };

  // A sensor holds its last value: a step line goes on to now, or to the
  // window's end once it is over.
  const held = (se, a, b, now) => {
    const last = se.pts[se.pts.length - 1];
    if (!se.step || !last || last[1] === null || last[1] === undefined)
      return se.pts;
    const end = Math.min(b, now || b);
    return last[0] < end ? [...se.pts, [end, last[1]]] : se.pts;
  };
  // A path through points, broken at gaps; areas close down to their base.
  const linePath = (pts, X, Yv, step) => {
    let d = "",
      pen = false,
      prev = null;
    for (const p of pts) {
      if (p[1] === null || p[1] === undefined || !Number.isFinite(p[1])) {
        pen = false;
        prev = null;
        continue;
      }
      const x = r1(X(p[0])),
        y = r1(Yv(p[1]));
      if (!pen) d += `M${x} ${y}`;
      else if (step && prev) d += `H${x}V${y}`;
      else d += `L${x} ${y}`;
      pen = true;
      prev = [x, y];
    }
    return d;
  };
  const runs = (pts) => {
    const out = [];
    let cur = [];
    for (const p of pts) {
      if (p[1] === null || p[1] === undefined || !Number.isFinite(p[1])) {
        if (cur.length) out.push(cur);
        cur = [];
      } else cur.push(p);
    }
    if (cur.length) out.push(cur);
    return out;
  };

  /* The chart as SVG markup, at exactly width × height. */
  const draw = (model, L) => {
    const theme = model.theme || {};
    const font = theme.font || 11;
    const { plot, X, Y, ys, label } = L;
    const [a, b] = L.window;
    const grid = theme.grid || "rgba(142,142,147,.25)";
    const axisC = theme.axis || "#8e8e93";
    let s = "";
    const clip = `c${model.id || 0}`;
    s += `<defs><clipPath id="${clip}"><rect x="${plot.x}" y="${
      plot.y - 1
    }" width="${plot.w}" height="${plot.h + 2}"/></clipPath>`;
    // gradients for areas
    model.series.forEach((se, i) => {
      if (se.type === "area" && !se.hidden)
        s += `<linearGradient id="${clip}g${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${esc(
          se.color,
        )}" stop-opacity="${
          se.fill === undefined ? 0.35 : se.fill
        }"/><stop offset="1" stop-color="${esc(se.color)}" stop-opacity="${
          se.fill === undefined ? 0.04 : se.fill / 8
        }"/></linearGradient>`;
    });
    s += `</defs>`;
    // y grid and labels
    const yax = model.series.some((x) => x.axis !== "right" && !x.hidden)
      ? "left"
      : "right";
    ys[yax].ticks.forEach((v) => {
      const y = r1(Y(yax, v));
      s += `<line x1="${plot.x}" x2="${
        plot.x + plot.w
      }" y1="${y}" y2="${y}" stroke="${grid}" stroke-width="1"${
        v === 0 ? "" : ' stroke-dasharray="2 4"'
      }/>`;
    });
    const axes = model.axes || {};
    if (
      !(axes.left && axes.left.show === false) &&
      model.series.some((x) => x.axis !== "right" && !x.hidden)
    )
      ys.left.ticks.forEach((v) => {
        s += `<text x="${plot.x - 6}" y="${r1(
          Y("left", v) + font * 0.35,
        )}" text-anchor="end" font-size="${font}" fill="${axisC}">${esc(
          label("left", v),
        )}</text>`;
      });
    if (
      !(axes.right && axes.right.show === false) &&
      model.series.some((x) => x.axis === "right" && !x.hidden)
    )
      ys.right.ticks.forEach((v) => {
        s += `<text x="${plot.x + plot.w + 6}" y="${r1(
          Y("right", v) + font * 0.35,
        )}" text-anchor="start" font-size="${font}" fill="${axisC}">${esc(
          label("right", v),
        )}</text>`;
      });
    // x labels
    const base = plot.y + plot.h;
    L.ticks.ticks.forEach((t, k) => {
      const x = X(t);
      if (x < plot.x - 1 || x > plot.x + plot.w + 1) return;
      const anchor =
        x < plot.x + 20 ? "start" : x > plot.x + plot.w - 20 ? "end" : "middle";
      s += `<text x="${r1(x)}" y="${r1(
        base + font + 6,
      )}" text-anchor="${anchor}" font-size="${font}" fill="${axisC}">${esc(
        tickLabel(t, L.ticks.unit, k === 0, model.locale),
      )}</text>`;
    });
    s += `<g clip-path="url(#${clip})">`;
    // bars first, then areas and lines over them
    const nSlots = L.slots.length;
    model.series.forEach((se, i) => {
      if (se.type !== "bar" || se.hidden) return;
      const ax = se.axis === "right" ? "right" : "left";
      const bk = bucketOf(se);
      const slot = L.slots.indexOf(L.stackKey(se, i));
      const pts = L.bars[i] || [];
      for (const [t, v, base0] of pts) {
        if (v === null || !Number.isFinite(v)) continue;
        // centred on its bucket (points from statistics are moved to the middle)
        const half = (typeof bk === "string" ? bucketEnd(t, bk) - t : bk) / 2;
        const x0 = X(t - half),
          x1 = X(t + half);
        const full = Math.max(1, x1 - x0);
        const gap = Math.min(full * 0.25, 6);
        const w = Math.max(1, (full - gap) / nSlots);
        const x = x0 + gap / 2 + slot * w;
        const ya = Y(ax, base0),
          yb = Y(ax, base0 + v);
        const top = Math.min(ya, yb),
          h = Math.max(Math.abs(yb - ya), v === 0 ? 0 : 1);
        let col = se.color;
        (se.thresholds || []).forEach((th) => {
          if (th.below !== undefined && v < th.below) col = th.color;
          if (th.above !== undefined && v > th.above) col = th.color;
        });
        const rad = Math.min(3, w / 3, h / 2);
        s += `<rect x="${r1(x)}" y="${r1(top)}" width="${r1(
          Math.max(w - (nSlots > 1 ? 1 : 0), 1),
        )}" height="${r1(h)}" rx="${r1(rad)}" fill="${esc(col)}"${
          se.opacity !== undefined ? ` fill-opacity="${se.opacity}"` : ""
        }/>`;
      }
    });
    // Bands: the area between a low and a high line, under the lines
    model.series.forEach((se) => {
      if (se.type !== "band" || se.hidden) return;
      const ax = se.axis === "right" ? "right" : "left";
      const ok = (v) => v !== null && v !== undefined && Number.isFinite(v);
      let run = [];
      const flush = () => {
        if (run.length > 1) {
          const up = run.map((p) => `${r1(X(p[0]))} ${r1(Y(ax, p[2]))}`);
          const dn = run
            .map((p) => `${r1(X(p[0]))} ${r1(Y(ax, p[1]))}`)
            .reverse();
          s += `<path d="M${up.join("L")}L${dn.join("L")}Z" fill="${esc(
            se.color,
          )}" fill-opacity="${
            se.fill === undefined ? 0.16 : se.fill
          }" stroke="none"/>`;
        }
        run = [];
      };
      se.pts.forEach((p) => (ok(p[1]) && ok(p[2]) ? run.push(p) : flush()));
      flush();
    });
    model.series.forEach((se, i) => {
      if (se.type === "bar" || se.type === "band" || se.hidden) return;
      const ax = se.axis === "right" ? "right" : "left";
      const pts = thin(held(se, a, b, model.now), a, b, plot.w);
      const Yv = (v) => Y(ax, v);
      if (se.type === "area") {
        runs(pts).forEach((run) => {
          const d = linePath(run, X, Yv, se.step);
          const y0 = r1(Y(ax, Math.max(ys[ax].min, Math.min(0, ys[ax].max))));
          s += `<path d="${d}V${y0}H${r1(
            X(run[0][0]),
          )}Z" fill="url(#${clip}g${i})" stroke="none"/>`;
        });
      }
      const d = linePath(pts, X, Yv, se.step);
      if (d)
        s += `<path d="${d}" fill="none" stroke="${esc(
          se.color,
        )}" stroke-width="${
          se.width || 2
        }" stroke-linejoin="round" stroke-linecap="round"${
          se.dash ? ` stroke-dasharray="${esc(se.dash)}"` : ""
        }${
          se.opacity !== undefined ? ` stroke-opacity="${se.opacity}"` : ""
        }/>`;
    });
    s += `</g>`;
    // now
    const now = model.now;
    if (now && now > a && now < b) {
      const x = r1(X(now));
      s += `<line x1="${x}" x2="${x}" y1="${plot.y}" y2="${base}" stroke="${
        theme.now || "#ffffff"
      }" stroke-opacity=".6" stroke-width="1"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${
      L.width
    }" height="${L.height}" viewBox="0 0 ${L.width} ${
      L.height
    }" role="img" aria-label="${esc(
      model.label || "Chart",
    )}" style="display:block;overflow:visible">${s}</svg>`;
  };

  /* What a tap or hover at x reads: the moment under it and each shown series'
     value there (the bar whose bucket holds it, or the nearest point of a line
     within half its spacing). */
  const readAt = (model, L, x) => {
    const { plot } = L;
    const [a, b] = L.window;
    const t = a + ((x - plot.x) / plot.w) * (b - a);
    if (t < a || t > b) return null;
    const rows = [];
    let at = null,
      from = null;
    model.series.forEach((se) => {
      if (se.hidden || se.tooltip === false || !se.pts.length) return;
      let hit = null;
      if (se.type === "bar") {
        const bk = bucketOf(se);
        for (const p of se.pts) {
          const half =
            (typeof bk === "string" ? bucketEnd(p[0], bk) - p[0] : bk) / 2;
          if (t >= p[0] - half && t < p[0] + half) {
            hit = p;
            if (from === null) from = [p[0] - half, p[0] + half];
            break;
          }
        }
      } else {
        const k = indexAt(se.pts, t);
        let best = null,
          dist = Infinity;
        if (se.step) {
          // A sensor holds its value until the next change.
          if (k >= 0) {
            best = se.pts[k];
            dist = 0;
          }
        } else
          [k, k + 1].forEach((j) => {
            const p = se.pts[j];
            if (p && Math.abs(p[0] - t) < dist) {
              dist = Math.abs(p[0] - t);
              best = p;
            }
          });
        const spacing =
          se.pts.length > 1
            ? (se.pts[se.pts.length - 1][0] - se.pts[0][0]) /
              (se.pts.length - 1)
            : Infinity;
        if (
          best &&
          (se.step
            ? t <=
              Math.max(
                se.pts[se.pts.length - 1][0] + 15 * MIN,
                Math.min(b, model.now || b),
              )
            : dist <= Math.max(spacing, ((b - a) / plot.w) * 8))
        )
          hit = best;
      }
      if (hit && hit[1] !== null && hit[1] !== undefined) {
        rows.push({
          name: se.name,
          color: se.color,
          // A series drawn below the line (scale < 0) reads as its amount
          value: +se.scale < 0 ? -hit[1] : hit[1],
          high: se.type === "band" ? hit[2] : undefined,
          unit: se.unit,
          decimals: se.decimals,
        });
        if (at === null) at = hit[0];
      }
    });
    return {
      t: at === null ? t : at,
      x: L.X(at === null ? t : at),
      rows,
      from,
    };
  };

  /* Several series added up, each holding its last value until it changes (as a
     sensor's state does): a point wherever any of them changes, once all have
     a value. A gap in any of them is a gap in the sum. */
  const sumSteps = (lists) => {
    if (lists.length === 1) return lists[0];
    const ts = [...new Set(lists.flatMap((l) => l.map((p) => p[0])))].sort(
      (x, y) => x - y,
    );
    const at = lists.map(() => 0),
      cur = lists.map(() => undefined);
    const out = [];
    for (const t of ts) {
      lists.forEach((l, k) => {
        while (at[k] < l.length && l[at[k]][0] <= t) cur[k] = l[at[k]++][1];
      });
      if (cur.some((v) => v === undefined)) continue;
      out.push([
        t,
        cur.some((v) => v === null) ? null : cur.reduce((x, v) => x + v, 0),
      ]);
    }
    return out;
  };
  // The index of the last point at or before t, in points sorted by time.
  const indexAt = (pts, t) => {
    let lo = 0,
      hi = pts.length - 1,
      r = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (pts[m][0] <= t) {
        r = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    return r;
  };

  /* A series that holds each value until the next, as the mean over each `step`
     (time-weighted, as the recorder's own means are), placed at the middle of
     the part of its bucket that has passed: [[t, mean], …] from a to b. A bucket
     with no number in it is a gap. */
  const buckets = (pts, step, a, b) => {
    const out = [];
    if (!pts || !pts.length || !(step > 0) || !(b > a)) return out;
    let i = 0;
    const s0 = Math.floor(Math.max(a, pts[0][0]) / step) * step;
    for (let s = s0; s < b; s += step) {
      const lo = Math.max(s, a),
        hi = Math.min(s + step, b);
      while (i + 1 < pts.length && pts[i + 1][0] <= lo) i++;
      let sum = 0,
        dur = 0;
      for (let j = i; j < pts.length && pts[j][0] < hi; j++) {
        const from = Math.max(pts[j][0], lo),
          to = j + 1 < pts.length ? Math.min(pts[j + 1][0], hi) : hi;
        const v = pts[j][1];
        if (to > from && v !== null && v !== undefined && Number.isFinite(v)) {
          sum += v * (to - from);
          dur += to - from;
        }
      }
      if (hi > lo) out.push([(lo + hi) / 2, dur > 0 ? sum / dur : null]);
    }
    return out;
  };

  /* A small turning ring for "loading", as SVG that animates itself, so it works
     in any card or popup without a stylesheet. */
  const spinner = (o) => {
    const k = o || {},
      px = k.size || 16;
    return `<svg width="${px}" height="${px}" viewBox="0 0 20 20" role="status" aria-label="Loading" style="display:block;${esc(
      k.style || "",
    )}"><circle cx="10" cy="10" r="8" fill="none" stroke="${esc(
      k.track || "rgba(142,142,147,.35)",
    )}" stroke-width="2.4"/><path d="M10 2a8 8 0 0 1 8 8" fill="none" stroke="${esc(
      k.color || "currentColor",
    )}" stroke-width="2.4" stroke-linecap="round"><animateTransform attributeName="transform" type="rotate" from="0 10 10" to="360 10 10" dur="0.8s" repeatCount="indefinite"/></path></svg>`;
  };

  const core = {
    buckets,
    spinner,
    sumSteps,
    indexAt,
    parseSpan,
    addSpan,
    startOf,
    windowOf,
    bucketEnd,
    autoPeriod,
    niceStep,
    bound,
    yScale,
    timeTicks,
    tickLabel,
    thin,
    stackBars,
    bucketOf,
    centre,
    layout,
    draw,
    readAt,
    fmtNum,
    esc,
    SHORT_TERM,
  };

  /* A request that never answers (the app sent to the background mid-request, a
     dropped connection) fails after `ms` instead, so whoever asked can ask again. */
  const within = (p, ms, what) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error((what || "The recorder") + " took too long")),
        ms,
      );
      p.then(
        (v) => {
          clearTimeout(t);
          resolve(v);
        },
        (e) => {
          clearTimeout(t);
          reject(e);
        },
      );
    });

  /* A short, stable name for a long string, such as a card's settings. */
  const hashOf = (str) => {
    let h1 = 0x811c9dc5,
      h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  };

  /* ══ data ═════════════════════════════════════════════════════════════════════ */

  /* Statistics from the recorder, shared by every chart on the page. A request
     waits one moment for others that cover the same window, period and kinds,
     then goes out with all their ids at once. Answers are kept per id: until the
     window's last bucket can no longer change for windows in the past, else
     until the next bucket closes (and at most a few minutes). */
  const data = (() => {
    const kept = new Map(); // key → { until, rows }
    const waiting = new Map(); // key → promise of rows
    let queue = [];
    let scheduled = false;
    const MAX_KEPT = 400;
    const unitsKey = (u) => JSON.stringify(u || {});
    const keyOf = (id, a, b, period, types, units) =>
      [id, a, b, period, types.join(","), unitsKey(units)].join("|");
    const freshness = (b, period, now) => {
      const step = STEP[period] || HOUR;
      // Closed: the last bucket ended a while ago, and the recorder has written it.
      if (b <= now - step - 15 * MIN) return Infinity;
      const next = Math.ceil(now / step) * step;
      const soon =
        period === "5minute" ? 5 * MIN : period === "hour" ? 15 * MIN : HOUR;
      return Math.min(now + soon, next + 2 * MIN);
    };
    const trim = () => {
      // Answers gone stale go first: rolling windows make a new key each time.
      const now = Date.now();
      for (const [k, v] of kept) if (v.until <= now) kept.delete(k);
      if (kept.size <= MAX_KEPT) return;
      // Then the oldest answers (a Map keeps the order they came in).
      for (const k of kept.keys()) {
        kept.delete(k);
        if (kept.size <= MAX_KEPT * 0.8) break;
      }
    };
    const flush = () => {
      scheduled = false;
      const groups = new Map();
      for (const q of queue) {
        const g = [
          q.a,
          q.b,
          q.period,
          q.types.join(","),
          unitsKey(q.units),
        ].join("|");
        if (!groups.has(g))
          groups.set(g, {
            hass: q.hass,
            a: q.a,
            b: q.b,
            period: q.period,
            types: q.types,
            units: q.units,
            items: [],
          });
        groups.get(g).items.push(q);
      }
      queue = [];
      groups.forEach((g) => {
        const ids = [...new Set(g.items.map((q) => q.id))];
        let call;
        try {
          call = within(
            Promise.resolve(
              g.hass.callWS({
                type: "recorder/statistics_during_period",
                start_time: new Date(g.a).toISOString(),
                end_time: new Date(g.b).toISOString(),
                statistic_ids: ids,
                period: g.period,
                types: g.types,
                units: g.units || { energy: "kWh", power: "kW" },
              }),
            ),
            45e3,
            "The statistics",
          );
        } catch (e) {
          call = Promise.reject(e);
        }
        call.then(
          (res) => {
            const now = Date.now();
            g.items.forEach((q) => {
              const rows = (res && res[q.id]) || [];
              kept.delete(q.key);
              kept.set(q.key, { until: freshness(g.b, g.period, now), rows });
              q.resolve(rows);
            });
            trim();
          },
          (err) => g.items.forEach((q) => q.reject(err)),
        );
      });
    };
    const statistics = (hass, id, a, b, period, types, units) => {
      const key = keyOf(id, a, b, period, types, units);
      const k = kept.get(key);
      if (k && k.until > Date.now()) return Promise.resolve(k.rows);
      if (waiting.has(key)) return waiting.get(key);
      const p = new Promise((resolve, reject) => {
        queue.push({
          hass,
          id,
          a,
          b,
          period,
          types,
          units,
          key,
          resolve,
          reject,
        });
        if (!scheduled) {
          scheduled = true;
          Promise.resolve().then(flush);
        }
      }).finally(() => waiting.delete(key));
      waiting.set(key, p);
      return p;
    };
    // When kept answers for a window go stale, so a chart can ask again then.
    const nextChange = (a, b, period, now) =>
      freshness(b, period, now || Date.now());
    return { statistics, nextChange };
  })();

  /* Converts a state's number to the unit asked for: W to kW, Wh to kWh, … */
  const FACTORS = {
    W: 1,
    kW: 1e3,
    MW: 1e6,
    Wh: 1,
    kWh: 1e3,
    MWh: 1e6,
  };
  const KIND = {
    W: "power",
    kW: "power",
    MW: "power",
    Wh: "energy",
    kWh: "energy",
    MWh: "energy",
  };
  const convert = (from, units) => {
    const to = from && KIND[from] && (units || {})[KIND[from]];
    return to && FACTORS[to] ? FACTORS[from] / FACTORS[to] : 1;
  };
  const DEFAULT_UNITS = { power: "kW", energy: "kWh" };

  /* Every recorded state, unaveraged, from the recorder's history. Kept per
     entity and topped up: a chart that asks again for a window it has asked for
     before fetches only what came since. Requests in the same moment go out
     together. Values come back as numbers in `units` (kW and kWh unless asked
     otherwise); states that aren't numbers are gaps. */
  const history = (() => {
    const kept = new Map(); // id → { from, to, raw: [[t, value in its own unit]] }
    let queue = [];
    let scheduled = false;
    const flush = () => {
      scheduled = false;
      const groups = new Map();
      queue.forEach((q) => {
        const g = q.a + "|" + q.b;
        if (!groups.has(g))
          groups.set(g, { hass: q.hass, a: q.a, b: q.b, items: [] });
        groups.get(g).items.push(q);
      });
      queue = [];
      groups.forEach((g) => {
        const ids = [...new Set(g.items.map((q) => q.id))];
        let call;
        try {
          call = within(
            Promise.resolve(
              g.hass.callWS({
                type: "history/history_during_period",
                start_time: new Date(g.a).toISOString(),
                end_time: new Date(g.b).toISOString(),
                entity_ids: ids,
                minimal_response: true,
                no_attributes: true,
                significant_changes_only: false,
              }),
            ),
            60e3,
            "The history",
          );
        } catch (e) {
          call = Promise.reject(e);
        }
        call.then(
          (res) =>
            g.items.forEach((q) => {
              const rows = (res && res[q.id]) || [];
              q.resolve(
                rows
                  .map((x) => {
                    // Compressed rows carry seconds (lu, or lc when only that); full rows dates
                    const t =
                      x.lu !== undefined
                        ? x.lu * 1000
                        : x.lc !== undefined
                          ? x.lc * 1000
                          : new Date(
                              x.last_updated || x.last_changed,
                            ).getTime();
                    const v = parseFloat(x.s !== undefined ? x.s : x.state);
                    return [t, Number.isFinite(v) ? v : null];
                  })
                  .filter((p) => Number.isFinite(p[0])),
              );
            }),
          (err) => g.items.forEach((q) => q.reject(err)),
        );
      });
    };
    const ask = (hass, id, a, b) =>
      new Promise((resolve, reject) => {
        queue.push({ hass, id, a, b, resolve, reject });
        if (!scheduled) {
          scheduled = true;
          Promise.resolve().then(flush);
        }
      });
    const waiting = new Map();
    // The window starts each entity was asked for lately: a top-up trims to
    // the oldest of them, so a long chart keeps what a short one doesn't need.
    const asked = new Map();
    const ASKED_MS = 15 * 60e3;
    const oldestAsked = (id, a) => {
      const m = asked.get(id) || new Map();
      asked.set(id, m);
      m.set(a, Date.now());
      let oldest = a;
      m.forEach((t, start) => {
        if (Date.now() - t > ASKED_MS) m.delete(start);
        else oldest = Math.min(oldest, start);
      });
      return oldest;
    };
    // One entity's raw points over [a, b], fetching only what isn't kept yet.
    const one = (hass, id, a, b) => {
      const k = kept.get(id);
      const oldest = oldestAsked(id, a);
      // Up to now, rounded up to 15 s, so charts asking in the same moment share one request
      const nowR = Math.ceil(Date.now() / 15e3) * 15e3;
      const end = b >= Date.now() - 15e3 ? nowR : b;
      if (end <= a) return Promise.resolve([]); // a window still to come: nothing yet
      if (k && k.from <= a && k.to >= end) return Promise.resolve(k.raw);
      const key = id + "|" + a + "|" + end;
      if (waiting.has(key)) return waiting.get(key);
      let p;
      if (k && k.from <= a && k.to >= a) {
        // Top up: from a minute before what we have, so nothing falls between.
        const from = k.to - MIN;
        p = ask(hass, id, from, end).then((add) => {
          const last = k.raw.length ? k.raw[k.raw.length - 1][0] : -Infinity;
          // The first row is the state at `from`, already kept; keep only what's newer.
          add.forEach((q) => {
            if (q[0] > last) k.raw.push(q);
          });
          k.to = end;
          // A live chart tops up for days: drop what's well before any window
          // asked lately, keeping the state held at its start
          if (k.from < oldest - 2 * DAY) {
            const i = Math.max(0, indexAt(k.raw, oldest - DAY));
            k.raw = k.raw.slice(i);
            k.from = oldest - DAY;
          }
          return k.raw;
        });
      } else {
        p = ask(hass, id, a, end).then((raw) => {
          kept.set(id, { from: a, to: end, raw });
          return raw;
        });
      }
      p = p.finally(() => waiting.delete(key));
      waiting.set(key, p);
      return p;
    };
    /* { id: [[t, v], …] } for each id over [a, b], in `units`. The state's own
       unit comes from hass.states. */
    const get = async (hass, ids, a, b, units) => {
      const list = Array.isArray(ids) ? ids : [ids];
      const raws = await Promise.all(list.map((id) => one(hass, id, a, b)));
      const out = {};
      list.forEach((id, n) => {
        const st = hass.states && hass.states[id];
        const f = convert(
          st && st.attributes && st.attributes.unit_of_measurement,
          units === undefined ? DEFAULT_UNITS : units,
        );
        const raw = raws[n];
        // The state held at a, then every change up to b.
        let i = indexAt(raw, a);
        if (i < 0) i = 0;
        const pts = [];
        for (; i < raw.length && raw[i][0] <= b; i++)
          pts.push([
            Math.max(raw[i][0], a),
            raw[i][1] === null ? null : raw[i][1] * f,
          ]);
        out[id] = pts;
      });
      return out;
    };
    return { get, convert };
  })();

  /* ══ kept ═════════════════════════════════════════════════════════════════════ */

  /* Answers kept in the browser's storage, by key, so a page opened again has
     what it showed last. Small on purpose: an answer over 256 kB isn't kept,
     and once all together pass 1.5 MB the oldest go first. A `scope` (such as
     the day) is kept with each; an answer from another scope reads as none. */
  const store = (() => {
    const P = "sg1:",
      MAX_ONE = 256e3,
      MAX_ALL = 1.5e6;
    const ls = () => {
      try {
        return root.localStorage || null;
      } catch (e) {
        return null;
      }
    };
    const get = (key, scope) => {
      const st = ls();
      if (!st) return null;
      try {
        const e = JSON.parse(st.getItem(P + key) || "null");
        if (!e || typeof e !== "object" || e.v === undefined) return null;
        if (scope !== undefined && (e.scope ?? null) !== (scope ?? null))
          return null;
        return e;
      } catch (x) {
        return null;
      }
    };
    const trim = (st, budget) => {
      const all = [];
      for (let i = 0; i < st.length; i++) {
        const k = st.key(i);
        if (!k || !k.startsWith(P)) continue;
        const txt = st.getItem(k) || "";
        let t = 0;
        try {
          t = JSON.parse(txt).t || 0;
        } catch (x) {
          t = 0;
        }
        all.push({ k, n: txt.length, t });
      }
      let total = all.reduce((a, x) => a + x.n, 0);
      all.sort((x, y) => x.t - y.t);
      for (const x of all) {
        if (total <= budget) break;
        st.removeItem(x.k);
        total -= x.n;
      }
    };
    const set = (key, v, scope) => {
      const st = ls();
      if (!st) return false;
      let txt;
      try {
        txt = JSON.stringify({ t: Date.now(), scope: scope ?? null, v });
      } catch (x) {
        return false;
      }
      if (!txt || txt.length > MAX_ONE) return false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          st.setItem(P + key, txt);
          trim(st, MAX_ALL);
          return true;
        } catch (x) {
          // Full: make room once, then give up quietly
          try {
            st.removeItem(P + key);
            trim(st, MAX_ALL / 2);
          } catch (y) {
            return false;
          }
        }
      }
      return false;
    };
    const drop = (key) => {
      const st = ls();
      try {
        if (st) st.removeItem(P + key);
      } catch (x) {
        /* nothing to drop */
      }
    };
    return { get, set, drop };
  })();

  /* What a card shows, the way every card should get it: the last answer at
     once (this page's, else the one kept on the device), a new one asked for
     when it is due, and on a failure the last answer stays while it asks again
     soon. One request per key however many cards ask.

       const r = SolarGraph.data.keep(key, { every, scope, el }, fetch);
       // r.v: the answer or undefined; r.fresh: asked for on this page;
       // r.loading: a request is out; r.error: why the last one failed.

     `fetch(last)` returns the new answer (or a promise of it); `last` is the
     answer shown, for a fetch that only tops up. `el` is redrawn (its
     requestUpdate, or itself if a function) when an answer comes and when the
     next one is due. `scope`, such as the day, keeps answers apart: one from
     another scope is not shown. `every` is how old an answer may get (default
     5 min), `retry` how soon a failed one is asked again (20 s). `persist:
     false` keeps it on this page only. */
  const keep = (() => {
    const mem = new Map();
    const wake = (e) => {
      const w = [...e.waiters];
      e.waiters.clear();
      w.forEach((f) => {
        try {
          if (typeof f === "function") f();
          else if (f && f.requestUpdate) f.requestUpdate("_config");
        } catch (x) {
          /* a card gone from the page */
        }
      });
    };
    const later = (e, at) => {
      if (e.timer && e.timerAt <= at) return;
      clearTimeout(e.timer);
      e.timerAt = at;
      e.timer = setTimeout(
        () => {
          e.timer = null;
          wake(e);
        },
        Math.max(1000, at - Date.now()),
      );
    };
    return (key, opts, fetch) => {
      const o = opts || {};
      const scope = o.scope === undefined ? null : o.scope;
      const every = o.every === undefined ? 5 * MIN : o.every;
      const retry = o.retry === undefined ? 20e3 : o.retry;
      const persist = o.persist !== false;
      let e = mem.get(key);
      if (e && e.scope !== scope) {
        clearTimeout(e.timer);
        mem.delete(key);
        e = null;
      }
      if (!e) {
        e = {
          v: undefined,
          t: 0,
          scope,
          fresh: false,
          p: null,
          err: null,
          failed: 0,
          waiters: new Set(),
          timer: null,
          timerAt: 0,
        };
        const kept = persist ? store.get(key, scope) : null;
        if (kept) {
          e.v = kept.v;
          e.t = kept.t;
        }
        mem.set(key, e);
      }
      const now = Date.now();
      const due = !e.fresh || now - e.t >= every;
      const may = !e.failed || now - e.failed >= retry;
      if (due && may && !e.p && fetch) {
        e.p = Promise.resolve()
          .then(() => fetch(e.v, e))
          .then(
            (v) => {
              if (mem.get(key) !== e) return;
              e.v = v;
              e.t = Date.now();
              e.fresh = true;
              e.err = null;
              e.failed = 0;
              if (persist && v !== undefined) store.set(key, v, scope);
            },
            (err) => {
              if (mem.get(key) !== e) return;
              e.err =
                (err && (err.message || err.code)) || String(err || "failed");
              e.failed = Date.now();
            },
          )
          .finally(() => {
            e.p = null;
            wake(e);
          });
      }
      if (o.el) {
        e.waiters.add(o.el);
        // Redrawn when the next answer is due, or a failed one may be asked again
        if (!e.p) later(e, e.failed ? e.failed + retry : e.t + every);
      }
      return {
        v: e.v,
        t: e.t,
        fresh: e.fresh,
        loading: !!e.p,
        error: e.err,
      };
    };
  })();

  /* One series' points [[t, v], …] from the recorder: the mean (lines, areas) or
     the change per bucket (bars), placed at the bucket's middle. */
  const statPoints = async (hass, se, a, b, period) => {
    const kind = se.stat || (se.type === "bar" ? "change" : "mean");
    // Ask from the bucket the window starts in, so the first bar is whole.
    const a0 =
      period === "5minute"
        ? Math.floor(a / STEP[period]) * STEP[period]
        : period === "hour"
          ? startOf(a, "hour")
          : startOf(
              a,
              period === "month" ? "month" : period === "week" ? "week" : "day",
            );
    const ids = se.entities || [se.entity];
    const lists = await Promise.all(
      ids.map((id) =>
        data.statistics(hass, id, a0, b, period, [kind], se.units),
      ),
    );
    const k = se.scale === undefined ? 1 : +se.scale;
    const each = lists.map((rows) =>
      rows.map((r) => {
        const t0 =
          typeof r.start === "number" ? r.start : new Date(r.start).getTime();
        const t1 = r.end
          ? typeof r.end === "number"
            ? r.end
            : new Date(r.end).getTime()
          : bucketEnd(t0, period);
        const v = r[kind];
        return [(t0 + t1) / 2, v === null || v === undefined ? null : v * k];
      }),
    );
    if (kind !== "change") return sumSteps(each);
    // Changes add up per bucket: an entity missing an hour gave nothing then
    // (not its hour before again); null only where all are missing.
    if (each.length === 1) return each[0];
    const by = new Map();
    each.forEach((l) =>
      l.forEach(([t, v]) => {
        const was = by.has(t) ? by.get(t) : null;
        by.set(t, v === null ? was : (was || 0) + v);
      }),
    );
    return [...by.entries()].sort((x, y) => x[0] - y[0]);
  };

  /* One series' raw points from history: every state, its entities added up. */
  const historyPoints = async (hass, se, a, b) => {
    const ids = se.entities || [se.entity];
    const got = await history.get(hass, ids, a, b, se.units);
    const k = se.scale === undefined ? 1 : +se.scale;
    const sum = sumSteps(ids.map((id) => got[id] || []));
    return k === 1 ? sum : sum.map(([t, v]) => [t, v === null ? null : v * k]);
  };
  /* The value a series' entities hold right now, from hass.states, and when it
     last changed; null if any isn't a number. */
  const liveValue = (hass, se) => {
    let v = 0,
      t = 0;
    for (const id of se.entities || []) {
      const st = hass.states && hass.states[id];
      const x = st ? parseFloat(st.state) : NaN;
      // Unavailable or unknown: a gap from when it changed
      if (!Number.isFinite(x))
        return st
          ? [new Date(st.last_updated || st.last_changed).getTime() || 0, null]
          : null;
      v +=
        x *
        history.convert(
          st.attributes && st.attributes.unit_of_measurement,
          se.units === undefined ? DEFAULT_UNITS : se.units,
        );
      t = Math.max(
        t,
        new Date(st.last_updated || st.last_changed).getTime() || 0,
      );
    }
    const k = se.scale === undefined ? 1 : +se.scale;
    return [t, v * k];
  };

  /* ══ the card ═════════════════════════════════════════════════════════════════ */

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const TYPES = ["line", "area", "bar", "band"];
  const PALETTE = [
    "#f5b83d",
    "#4c7cf3",
    "#8be36a",
    "#b07cf0",
    "#5ac8fa",
    "#f0742e",
    "#ff8a80",
    "#8e8e93",
  ];

  /* Settings checked once, with errors in words the card editor shows. */
  const normalise = (config) => {
    if (!config || typeof config !== "object")
      throw new Error("The chart needs settings.");
    const series = config.series;
    if (!Array.isArray(series) || !series.length)
      throw new Error(
        "Add at least one series: an entity, or data from a function.",
      );
    // `show: false` leaves a series out, for settings that change with the page.
    // Numbered as written, so names, colours and messages don't shift with it.
    const hidden = (s) => s && (s.show === false || s.show === "false");
    if (series.every(hidden)) throw new Error("Every series has show: false.");
    const out = series
      .map((s, i) => {
        if (hidden(s)) return null;
        if (!s || typeof s !== "object")
          throw new Error(`Series ${i + 1} is empty.`);
        if (
          (!s.entity || (Array.isArray(s.entity) && !s.entity.length)) &&
          !s.data &&
          !(s.field && config.rows)
        )
          throw new Error(
            `Series ${
              i + 1
            } needs an entity (a statistic), data, or a field of the chart's rows.`,
          );
        if (
          s.type === "band" &&
          !s.data &&
          !(Array.isArray(s.field) && s.field.length === 2)
        )
          throw new Error(
            `Series ${
              i + 1
            }: a band needs data returning [time, low, high] or field: [low, high].`,
          );
        const type = s.type || "line";
        if (!TYPES.includes(type))
          throw new Error(
            `Series ${i + 1}: type is one of ${TYPES.join(
              ", ",
            )}, not "${type}".`,
          );
        let fn = null;
        if (s.data) {
          try {
            fn = new AsyncFunction(
              "hass",
              "start",
              "end",
              "entity",
              "ctx",
              String(s.data),
            );
          } catch (e) {
            throw new Error(
              `Series ${i + 1}: its data function doesn't read as JavaScript (${
                e.message
              }).`,
            );
          }
        }
        const source = s.source || "statistics";
        if (!["statistics", "history"].includes(source))
          throw new Error(
            `Series ${
              i + 1
            }: source is statistics or history, not "${source}".`,
          );
        // Raw history is drawn as 5-minute means unless `aggregate: raw` (or
        // another span) is asked for: the detail of the inverter's own app.
        const rawAsked = s.aggregate === "raw" || s.aggregate === false;
        const agg =
          source !== "history" || s.data || rawAsked
            ? null
            : s.aggregate === undefined
              ? 5 * MIN
              : parseSpan(String(s.aggregate))
                ? addSpan(0, parseSpan(String(s.aggregate)))
                : null;
        if (
          s.aggregate !== undefined &&
          source === "history" &&
          !s.data &&
          !rawAsked &&
          !agg
        )
          throw new Error(
            `Series ${i + 1}: aggregate is raw or a span such as 5min, not "${
              s.aggregate
            }".`,
          );
        return {
          ...s,
          source,
          aggregate: agg,
          // A sensor holds its value until it changes: raw history is drawn in
          // steps; its means as a line.
          step:
            s.step === undefined
              ? source === "history" && !s.data && !agg
              : !!s.step,
          entities: s.entity
            ? Array.isArray(s.entity)
              ? s.entity
              : [s.entity]
            : [],
          type,
          name:
            s.name ||
            (Array.isArray(s.entity) ? s.entity.join(" + ") : s.entity) ||
            `Series ${i + 1}`,
          color: s.color || PALETTE[i % PALETTE.length],
          axis: s.axis === "right" ? "right" : "left",
          fn,
        };
      })
      .filter(Boolean);
    const compile = (what, args, body) => {
      if (!body) return null;
      try {
        return new AsyncFunction(...args, String(body));
      } catch (e) {
        throw new Error(`${what} doesn't read as JavaScript (${e.message}).`);
      }
    };
    const rowsFn = compile(
      "rows",
      ["hass", "start", "end", "ctx"],
      config.rows,
    );
    const tapFn = compile("tap", ["hass", "t", "row", "ctx"], config.tap);
    const noteFn = compile("note", ["hass", "series", "ctx"], config.note);
    // A span is a length of time ahead: 0h or -1d draws nothing sensible.
    if (config.span && !((parseSpan(config.span) || { n: 0 }).n > 0))
      throw new Error(
        `span "${config.span}" isn't a length of time like 24h, 7d or 1y.`,
      );
    if (config.offset && !parseSpan(config.offset))
      throw new Error(
        `offset "${config.offset}" isn't a length of time like -1d or +6h.`,
      );
    return { ...config, series: out, rowsFn, tapFn, noteFn };
  };

  /* Legend entries: one per series, or one per `group` for series that show and
     hide together (a flow drawn above and below the line, say). */
  const legendItems = (series) => {
    const out = [],
      seen = new Map();
    series.forEach((s, i) => {
      if (s.legend === false && !s.group) return;
      const key = s.group ? "g:" + s.group : "#" + i;
      if (seen.has(key)) {
        seen.get(key).idx.push(i);
        return;
      }
      if (s.legend === false) return;
      const g = {
        name: s.group || s.name,
        color: s.color,
        type: s.type,
        idx: [i],
      };
      seen.set(key, g);
      out.push(g);
    });
    return out;
  };
  /* Opens a period on the History page: ("Day", "2026-11-04") or "Month|2026-11-01". */
  const openPeriod = (P, d) => {
    const SP = root.SolarPeriod;
    if (!SP || !SP.go) return;
    SP.go(d === undefined ? String(P) : `${P}|${d}`);
  };

  const STYLE = `
    :host{display:block}
    ha-card{display:block;background:var(--ha-card-background,var(--card-background-color,#1c1c1e));border-radius:var(--ha-card-border-radius,18px);border:none;box-shadow:none;padding:14px 16px 12px;color:var(--primary-text-color,#e5e5e7);font-family:var(--ha-font-family-body,Roboto,sans-serif);overflow:hidden}
    .head{display:flex;align-items:baseline;gap:8px;min-height:0;margin-bottom:6px}
    .head:empty{display:none}
    .title{font-size:15px;font-weight:600}
    .value{margin-left:auto;font-size:15px;font-weight:600;white-space:nowrap}
    .plot{position:relative;touch-action:pan-y;-webkit-tap-highlight-color:transparent;user-select:none}
    .spin{position:absolute;top:2px;right:2px;pointer-events:none;color:var(--secondary-text-color,#8e8e93);z-index:1}
    .msg{display:flex;align-items:center;justify-content:center;font-size:13px;color:var(--secondary-text-color,#8e8e93);text-align:center;padding:0 12px}
    .tip .open{pointer-events:auto;cursor:pointer;margin-top:6px;padding:5px 9px;border-radius:8px;background:var(--sei-chart-open,rgba(255,255,255,.16));text-align:center}
    .tip{position:absolute;top:0;pointer-events:none;background:var(--sei-chart-tip,rgba(44,44,46,.96));color:var(--primary-text-color,#fff);border-radius:10px;padding:7px 9px;font-size:12px;line-height:1.45;white-space:nowrap;box-shadow:0 4px 14px rgba(0,0,0,.35);z-index:2}
    .tip b{font-weight:600}
    .tip i{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
    .cross{position:absolute;top:0;width:1px;pointer-events:none;background:var(--secondary-text-color,#8e8e93);opacity:.7}
    .note{font-size:12px;line-height:1.45;color:var(--secondary-text-color,#c7c7cc);margin-top:6px}
    .note:empty{display:none}
    .legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:12px;color:var(--secondary-text-color,#c7c7cc)}
    .legend button{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:5px;min-height:24px}
    .legend button[aria-pressed=false]{opacity:.4}
    .legend i{display:inline-block;width:10px;height:10px;border-radius:3px}
    .legend i.l{height:3px;border-radius:2px;width:14px}
  `;

  /* The card's clock: now rounded up to 15 s, so charts loading in the same
     moment ask for the same window, and a live chart sees the window its
     load chose. */
  const clock = () => Math.ceil(Date.now() / 15e3) * 15e3;
  /* Ready-made charts from the integration's settings: `preset: power`,
     `strings` or `battery`, with any other option written next to it winning.
     Null while the settings are not read yet; an error when this home lacks
     what the chart needs. */
  const PRESET_COLOURS = {
    solar: "#f5b83d",
    house: "#4c7cf3",
    battery: "#8be36a",
    out: "#ff9f43",
  };
  const STRING_COLOURS = [
    "#f5b83d",
    "#5ac8fa",
    "#bf5af2",
    "#ff6b6b",
    "#8be36a",
    "#ffd60a",
  ];
  // The integration's forecast for today and tomorrow in kW, half-hourly, or
  // Solcast's until the cards' script is there.
  const forecastData = (ids) =>
    `const SD = window.SolarDash;
if (SD && SD.forecastSlots && SD.config()) return SD.forecastSlots(hass.states).map((p) => [p.t + 900e3, p.v]);
const out = [];
for (const id of ${JSON.stringify(ids)}) {
  const f = hass.states[id]?.attributes?.detailedForecast || [];
  f.forEach((e) => out.push([new Date(e.period_start).getTime() + 900e3, +e.pv_estimate]));
}
return out.sort((a, b) => a[0] - b[0]);`;
  const PRESETS = {
    power: (S) => {
      const E = S.entities || {};
      if (!E.soc && !E.solar && !E.house)
        throw new Error(
          "The power chart needs the battery level or a solar or house counter in the settings.",
        );
      const fc = [E.solcast_today, E.solcast_tomorrow].filter(Boolean);
      return {
        title: "Power",
        span: "48h",
        offset: "+24h",
        height: 220,
        axes: {
          left: { unit: "kW", min: 0, max: "~1" },
          right: { unit: "%", min: 0, max: 100, decimals: 0 },
        },
        series: [
          E.solar_power
            ? {
                name: "Solar",
                entity: E.solar_power,
                source: "history",
                type: "area",
                color: PRESET_COLOURS.solar,
              }
            : E.solar && {
                name: "Solar",
                entity: E.solar,
                stat: "change",
                period: "5minute",
                scale: 12,
                unit: "kW",
                type: "area",
                color: PRESET_COLOURS.solar,
              },
          fc.length && {
            name: "Forecast",
            data: forecastData(fc),
            dash: "5 4",
            unit: "kW",
            color: PRESET_COLOURS.solar,
          },
          E.house && {
            name: "House",
            entity: E.house,
            stat: "change",
            period: "5minute",
            scale: 12,
            unit: "kW",
            color: PRESET_COLOURS.house,
          },
          E.soc && {
            name: "Battery",
            entity: E.soc,
            source: "history",
            axis: "right",
            unit: "%",
            decimals: 0,
            color: PRESET_COLOURS.battery,
          },
          E.soc && {
            name: "Plan",
            axis: "right",
            unit: "%",
            decimals: 0,
            dash: "2 3",
            color: PRESET_COLOURS.battery,
            data: `const p = await hass.callWS({ type: "solar_energy_insights/plan" });
return (p && p.curve || []).map(([t, v]) => [new Date(t).getTime(), v]);`,
          },
        ].filter(Boolean),
      };
    },
    strings: (S, cfg) => {
      const list = (S.strings || []).filter((s) => s.power);
      if (!list.length)
        throw new Error(
          "The strings chart needs each string's power sensor in the settings.",
        );
      const per = !!cfg.per_kwp;
      return {
        title: per ? "Solar per string · W per kWp" : "Solar per string",
        span: "1d",
        start: "day",
        height: 200,
        axes: { left: { unit: per ? "W/kWp" : "kW", min: 0 } },
        series: list.map((s, i) => ({
          name: s.name,
          entity: per ? s.power_per_kwp : s.power,
          source: "history",
          color: STRING_COLOURS[i % STRING_COLOURS.length],
          ...(per ? { unit: "W/kWp", decimals: 0 } : {}),
        })),
      };
    },
    battery: (S) => {
      const E = S.entities || {};
      if (!E.battery_charged || !E.battery_discharged)
        throw new Error(
          "Battery over time needs the battery's charged and discharged counters in the settings.",
        );
      return {
        title: "Battery · charged ↑ discharged ↓ · kWh",
        span: "1y",
        start: "month",
        offset: "-11mo",
        period: "month",
        height: 170,
        axes: { left: { unit: "kWh" } },
        series: [
          {
            name: "Charged",
            entity: E.battery_charged,
            type: "bar",
            color: PRESET_COLOURS.battery,
          },
          {
            name: "Discharged",
            entity: E.battery_discharged,
            type: "bar",
            scale: -1,
            color: PRESET_COLOURS.out,
          },
        ],
        // Round trip and full cycles, over the months shown
        note: `const sum = (a) => (a || []).reduce((s, p) => s + Math.abs(p[1] || 0), 0);
const c = sum(series["Charged"]), d = sum(series["Discharged"]);
if (!(c > 0)) return "";
const cap = parseFloat(hass.states[${JSON.stringify(
          E.battery_capacity || "",
        )}]?.state);
const unit = hass.states[${JSON.stringify(
          E.battery_capacity || "",
        )}]?.attributes?.unit_of_measurement;
const kwh = unit === "Wh" ? cap / 1000 : cap;
return "Round trip " + Math.round(d / c * 100) + " % (discharged ÷ charged)"
  + (kwh > 0 ? " · " + Math.round(d / kwh) + " full cycles" : "") + ".";`,
      };
    },
  };
  const presetConfig = (config) => {
    const make = PRESETS[config.preset];
    if (!make)
      throw new Error(
        `preset is one of ${Object.keys(PRESETS).join(", ")}, not "${
          config.preset
        }".`,
      );
    const SD = root.SolarDash;
    const S = SD && SD.config && SD.config();
    if (!S) return null;
    const base = make(S, config);
    const own = { ...config };
    delete own.preset;
    delete own.per_kwp;
    return {
      ...base,
      ...own,
      axes: { ...(base.axes || {}), ...(own.axes || {}) },
    };
  };
  class SolarChartCard extends HTMLElement {
    constructor() {
      super();
      this._hidden = new Set();
      this._pts = null;
      this._width = 0;
      this._visible = true;
      this._gen = 0;
    }
    static getStubConfig() {
      return { preset: "power" };
    }
    setConfig(config) {
      if (config && config.preset) {
        this._preset = config;
        const full = presetConfig(config);
        if (!full) {
          this._awaitPreset();
          return;
        }
        config = full;
      } else this._preset = null;
      const c = normalise(config);
      const changed = JSON.stringify(config) !== JSON.stringify(this._raw);
      this._raw = config;
      this._config = c;
      if (changed) {
        this._pts = null;
        this._error = null;
        this._note = "";
        this._hidden = new Set(
          c.series.map((s, i) => (s.hidden ? i : -1)).filter((i) => i >= 0),
        );
        this._load();
      }
    }
    /* A preset waits for the integration's settings, asking for them once
       there is a connection, then builds itself. */
    _awaitPreset() {
      if (this._presetT) return;
      let tries = 0;
      const tick = () => {
        this._presetT = null;
        const SD = root.SolarDash;
        if (!this._preset) return;
        if (SD && SD.config && SD.config()) {
          try {
            this.setConfig(this._preset);
          } catch (e) {
            this._error = e.message;
            if (this._noteEl) this._noteEl.textContent = e.message;
          }
          return;
        }
        if (SD && SD.loadConfig && this._hass) SD.loadConfig(this._hass);
        if (++tries < 200) this._presetT = setTimeout(tick, 300);
      };
      this._presetT = setTimeout(tick, 0);
    }
    set hass(h) {
      const first = !this._hass;
      this._hass = h;
      if (first) this._load();
      else if (!this._live(h) && this._header) this._paintHead();
    }
    /* Raw series that end now take each new state as it comes, and the chart
       redraws at most every few seconds while on screen. */
    _live(h) {
      const c = this._config;
      if (!c || !this._pts || !this._visible) return false;
      let moved = false;
      c.series.forEach((se, i) => {
        const got = this._pts[i];
        if (!got || !got.live || se.source !== "history") return;
        const p = liveValue(h, se);
        const list = got.raw || got.pts;
        const last = list[list.length - 1];
        if (
          p &&
          p[0] &&
          (!last || p[0] > last[0]) &&
          !(p[1] === null && last && last[1] === null)
        ) {
          list.push(p);
          // Means: the bucket under way again, from its states so far
          if (got.raw && this._window)
            got.pts = buckets(
              got.raw,
              se.aggregate,
              this._window[0],
              Math.min(this._window[1], Date.now()),
            );
          moved = true;
        }
      });
      if (!moved) return false;
      const w = windowOf(c, clock());
      // A window from the start of the day (or week…) that moved on: load the new one
      if (
        c.start &&
        c.start !== "now" &&
        this._window &&
        w[0] !== this._window[0]
      ) {
        this._load();
        return true;
      }
      this._window = w;
      if (!this._liveTimer) {
        const wait = Math.max(0, (this._livePainted || 0) + 3000 - Date.now());
        this._liveTimer = setTimeout(() => {
          this._liveTimer = null;
          this._livePainted = Date.now();
          this._paint();
        }, wait);
      }
      return true;
    }
    get hass() {
      return this._hass;
    }
    getCardSize() {
      return Math.ceil(((this._config && this._config.height) || 200) / 50) + 1;
    }
    getGridOptions() {
      return { columns: 12, min_columns: 4 };
    }
    connectedCallback() {
      if (!this.shadowRoot) this._build();
      try {
        this._ro = new ResizeObserver((entries) => {
          const w = Math.floor(entries[0].contentRect.width);
          if (w && w !== this._width) {
            this._width = w;
            this._paint();
          }
        });
        this._ro.observe(this._plotEl);
      } catch (x) {}
      try {
        // Charts below the fold ask for their data as they come near.
        this._io = new IntersectionObserver(
          (entries) => {
            const v = entries.some((e) => e.isIntersecting);
            if (v && !this._visible) {
              this._visible = true;
              // Live series missed states while away: top them up
              if (
                this._stale ||
                (this._pts && this._pts.some((p) => p && p.live))
              )
                this._load();
            } else this._visible = v;
          },
          { rootMargin: "300px 0px" },
        );
        this._io.observe(this);
        this._visible = false;
        this._stale = true;
      } catch (x) {}
      this._onVis = () => {
        if (document.hidden) return;
        if (this._stale || (this._pts && this._pts.some((p) => p && p.live)))
          this._load();
      };
      document.addEventListener("visibilitychange", this._onVis);
      if (this._config && this._hass && !this._pts) this._load();
    }
    disconnectedCallback() {
      if (this._ro) this._ro.disconnect();
      if (this._io) this._io.disconnect();
      document.removeEventListener("visibilitychange", this._onVis);
      clearTimeout(this._timer);
      clearTimeout(this._liveTimer);
      this._liveTimer = null;
    }
    _build() {
      this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card><div class="head"></div><div class="plot"></div><div class="note"></div><div class="legend"></div></ha-card>`;
      this._header = this.shadowRoot.querySelector(".head");
      this._plotEl = this.shadowRoot.querySelector(".plot");
      this._legendEl = this.shadowRoot.querySelector(".legend");
      this._noteEl = this.shadowRoot.querySelector(".note");
      const read = (ev) => this._read(ev);
      this._plotEl.addEventListener("pointermove", (ev) => {
        if (ev.pointerType === "mouse") {
          this._mouse = true;
          read(ev);
        }
      });
      // A click, not a pointerdown: none follows a pan, so scrolling the page
      // over the chart neither reads nor opens it.
      this._plotEl.addEventListener("click", (ev) => {
        const tapFn = this._config.tapFn;
        if (!this._L) return;
        // The readout's own button opens what it shows
        const path = ev.composedPath ? ev.composedPath() : [ev.target];
        if (
          tapFn &&
          this._shown &&
          path.some((n) => n && n.dataset && n.dataset.open !== undefined)
        ) {
          this._tap(this._shown);
          return;
        }
        const mouse =
          ev.pointerType === "mouse" || (!ev.pointerType && this._mouse);
        // A mouse click opens at once, as does a tap without a readout to show
        if (mouse || this._config.tooltip === false) {
          if (!tapFn) return;
          const r = readAt(
            this._M,
            this._L,
            ev.clientX - this._plotEl.getBoundingClientRect().left,
          );
          if (r && r.rows.length) this._tap(r);
          return;
        }
        // A tap shows the readout; the same bar again within a few seconds opens it
        const before = this._lastRead;
        const r = read(ev);
        if (
          r &&
          before &&
          before.t === r.t &&
          Date.now() - before.at < 6000 &&
          tapFn
        )
          this._tap(r);
      });
      this._plotEl.addEventListener("pointerleave", (ev) => {
        if (ev.pointerType === "mouse") this._hideTip();
      });
      this._legendEl.addEventListener("click", (ev) => {
        const btn = (ev.composedPath ? ev.composedPath() : [ev.target]).find(
          (n) => n && n.dataset && n.dataset.i !== undefined,
        );
        if (!btn) return;
        // A group's series show and hide together
        const idx = String(btn.dataset.i).split(",").map(Number);
        const show = idx.every((i) => this._hidden.has(i));
        idx.forEach((i) =>
          show ? this._hidden.delete(i) : this._hidden.add(i),
        );
        this._paint();
      });
    }
    _height() {
      return Math.max(80, +((this._config && this._config.height) || 200));
    }
    _period(se, a, b) {
      const c = this._config;
      const asked = se.period || c.period;
      return asked && asked !== "auto"
        ? asked
        : autoPeriod(a, b, se.type === "bar");
    }
    /* Ask for every series' points; draw when they're in. Only while on screen
       and the page is shown: otherwise it waits and asks on return. */
    async _load() {
      const c = this._config,
        h = this._hass;
      if (!c || !h || !this.isConnected) return;
      if (
        !this._visible ||
        (typeof document !== "undefined" && document.hidden)
      ) {
        this._stale = true;
        return;
      }
      this._stale = false;
      clearTimeout(this._timer);
      const gen = ++this._gen;
      const now = clock();
      const [a, b] = windowOf(c, now);
      this._window = [a, b];
      // Nothing drawn yet: what this chart showed last on this device, while
      // the recorder answers; only if it overlaps the window now shown.
      const devKey = "chart:" + hashOf(JSON.stringify(this._raw || {}));
      if (!this._pts) {
        const k = store.get(devKey);
        if (
          k &&
          k.v &&
          Array.isArray(k.v.pts) &&
          k.v.pts.length === c.series.length &&
          k.v.b >= a
        ) {
          this._pts = k.v.pts;
          this._kept = true;
        }
      }
      this._loading = true;
      this._paint();
      let next = Infinity;
      // Functions and history are asked again on this clock (history only for
      // what's new); statistics when theirs change.
      const every =
        (parseSpan(c.update_interval) &&
          addSpan(0, parseSpan(c.update_interval)) - 0) ||
        5 * MIN;
      const ctxOf = () => ({
        hass: h,
        start: a,
        end: b,
        SolarPeriod: root.SolarPeriod,
        SolarDash: root.SolarDash,
        core,
        open: openPeriod,
      });
      const num = (v) =>
        v === null || v === undefined || v === "" || !Number.isFinite(+v)
          ? null
          : +v;
      try {
        let rows = null;
        if (c.rowsFn) {
          const r = await c.rowsFn(h, new Date(a), new Date(b), ctxOf());
          rows = (Array.isArray(r) ? r : [])
            .filter((x) => x && Number.isFinite(+x.t))
            .sort((x, y) => x.t - y.t);
        }
        this._rows = rows;
        const pts = await Promise.all(
          c.series.map(async (se) => {
            if (se.field && rows) {
              const k = se.scale === undefined ? 1 : +se.scale;
              const f = Array.isArray(se.field) ? se.field : [se.field];
              const got = rows.map((r) => {
                const v = f.map((key) => num(r[key]));
                return [+r.t, ...v.map((x) => (x === null ? null : x * k))];
              });
              return { pts: centre(got, se.align, se.bucket), period: null };
            }
            if (se.fn) {
              const ctx = ctxOf();
              const entity = se.entities.length
                ? h.states[se.entities[0]]
                : undefined;
              const r = await se.fn(h, new Date(a), new Date(b), entity, ctx);
              const k = se.scale === undefined ? 1 : +se.scale;
              const val = (v) => (num(v) === null ? null : num(v) * k);
              const got = Array.isArray(r)
                ? r
                    .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]))
                    .map((p) =>
                      se.type === "band"
                        ? [+p[0], val(p[1]), val(p[2])]
                        : [+p[0], val(p[1])],
                    )
                    .sort((x, y) => x[0] - y[0])
                : [];
              return { pts: centre(got, se.align, se.bucket), period: null };
            }
            if (se.source === "history") {
              const raw = await historyPoints(h, se, a, b);
              // Older than the recorder keeps states for: its statistics instead.
              if (raw.some((p) => p[1] !== null) || a > now - 2 * DAY) {
                next = Math.min(next, now + every);
                const live = b >= now;
                if (!se.aggregate) return { pts: raw, period: null, live };
                return {
                  pts: buckets(raw, se.aggregate, a, Math.min(b, Date.now())),
                  raw,
                  period: null,
                  live,
                };
              }
            }
            const period = this._period(se, a, b);
            next = Math.min(next, data.nextChange(a, b, period, now));
            return { pts: await statPoints(h, se, a, b, period), period };
          }),
        );
        if (gen !== this._gen) return;
        this._pts = pts;
        this._kept = false;
        this._error = null;
        // Kept on the device without the raw states: the means are enough to draw
        store.set(devKey, {
          a,
          b,
          pts: pts.map((x) => ({ pts: x.pts, period: x.period })),
        });
        // A line of text under the chart, from its series' points by name
        this._note = "";
        if (c.noteFn) {
          const byName = {};
          c.series.forEach((se, i) => (byName[se.name] = pts[i].pts));
          let note = "";
          try {
            note = String((await c.noteFn(h, byName, ctxOf())) || "");
          } catch (e) {
            note = "";
          }
          // A newer load started while the note was worked out: it is that one's.
          if (gen !== this._gen) return;
          this._note = note;
        }
      } catch (e) {
        if (gen !== this._gen) return;
        // With data on screen, keep it and say so; with none, the reason fills the chart
        this._error =
          (e && (e.message || e.code)) || "The recorder didn't answer.";
        next = Date.now() + 30e3;
      }
      if (gen === this._gen) this._loading = false;
      // Functions are asked again on a clock; statistics when theirs change.
      if (c.rowsFn || c.series.some((s) => s.fn))
        next = Math.min(next, Date.now() + every);
      if (Number.isFinite(next))
        this._timer = setTimeout(
          () => this._load(),
          Math.max(10e3, next - Date.now()),
        );
      this._paint();
    }
    _model() {
      const c = this._config;
      const cs = (() => {
        try {
          return getComputedStyle(this);
        } catch (x) {
          return null;
        }
      })();
      const v = (n, f) => (cs && cs.getPropertyValue(n).trim()) || f;
      return {
        id: this._uid || (this._uid = ++SolarChartCard.n),
        window: this._window,
        now: c.now === false ? null : Date.now(),
        axes: c.axes || {},
        locale:
          (this._hass && this._hass.locale && this._hass.locale.language) ||
          undefined,
        label: c.title || "Chart",
        theme: {
          font: +c.font_size || 11,
          axis: v("--sei-chart-axis", "#8e8e93"),
          grid: v("--sei-chart-grid", "rgba(142,142,147,.25)"),
          now: v("--sei-chart-now", v("--primary-text-color", "#ffffff")),
        },
        series: c.series.map((se, i) => ({
          ...se,
          pts: (this._pts && this._pts[i] && this._pts[i].pts) || [],
          period: (this._pts && this._pts[i] && this._pts[i].period) || null,
          // Fallen back to statistics, a history series is bucket means, not
          // states held until the next change.
          step:
            !!se.step && !(this._pts && this._pts[i] && this._pts[i].period),
          hidden: this._hidden.has(i),
        })),
      };
    }
    _paintHead() {
      const c = this._config;
      if (!c || !this._header) return;
      let value = "";
      const vi = c.series.findIndex((s) => s.show_value);
      if (vi >= 0 && this._pts && this._pts[vi]) {
        const se = c.series[vi];
        const now = Date.now();
        const pts = this._pts[vi].pts.filter((p) => p[1] !== null);
        // The bar whose bucket has begun, or the last point of a line so far.
        const bk =
          se.type === "bar"
            ? bucketOf({ period: this._pts[vi].period, pts })
            : null;
        const lead = (q) =>
          bk === null
            ? 0
            : (typeof bk === "string" ? bucketEnd(q[0], bk) - q[0] : bk) / 2;
        let p = null;
        for (const q of pts)
          if (q[0] - lead(q) <= now + (bk === null ? 5 * MIN : 0)) p = q;
        if (p)
          value = `<span class="value" style="color:${esc(se.color)}">${esc(
            fmtNum(p[1], se.decimals),
          )}${se.unit ? " " + esc(se.unit) : ""}</span>`;
      }
      const html =
        (c.title ? `<span class="title">${esc(c.title)}</span>` : "") + value;
      if (html !== this._headHtml)
        this._header.innerHTML = this._headHtml = html;
    }
    _paint() {
      if (!this._plotEl || !this._config) return;
      cancelAnimationFrame(this._raf);
      this._raf = requestAnimationFrame(() => this._paintNow());
    }
    _paintNow() {
      const c = this._config;
      const H = this._height();
      this._paintHead();
      // As wide as it is now: the last measure can be from a layout still settling
      const W = this._plotEl.clientWidth || this._width || 0;
      if (!W) return;
      // Loading what isn't on screen yet: a ring in the corner, not over the lines
      const spin =
        this._loading && (this._kept || !this._pts)
          ? `<div class="spin">${spinner({ size: 14 })}</div>`
          : "";
      if (!this._pts) {
        // Nothing drawn: no readouts or taps on what was there before
        this._L = this._M = null;
        this._plotEl.innerHTML = `<div class="msg" style="height:${H}px">${esc(
          this._error || "Loading…",
        )}</div>${spin}`;
        if (this._noteEl) this._noteEl.textContent = "";
        return;
      }
      const model = this._model();
      if (
        !model.series.some((s) =>
          s.pts.some((p) => p[1] !== null && p[1] !== undefined),
        )
      ) {
        this._L = this._M = null;
        this._plotEl.innerHTML = `<div class="msg" style="height:${H}px">${esc(
          c.empty || "Nothing recorded for this time yet.",
        )}</div>${spin}`;
      } else {
        const L = layout(model, W, H);
        // A readout showing (a tap on a live chart) is shown again over the
        // new drawing, rather than vanish with the old one.
        const tip = this._plotEl.querySelector(".tip");
        const showing = tip && !tip.hidden && this._tipAt ? this._tipAt : null;
        this._L = L;
        this._M = model;
        this._plotEl.innerHTML =
          draw(model, L) +
          `<div class="cross" hidden></div><div class="tip" hidden></div>` +
          spin;
        if (showing) {
          const last = this._lastRead;
          this._read(showing);
          this._lastRead = last;
        }
      }
      if (this._noteEl)
        this._noteEl.textContent = this._error
          ? `Couldn't refresh: ${this._error}. Trying again shortly.`
          : this._note || "";
      if (c.legend === false) this._legendEl.innerHTML = "";
      else
        this._legendEl.innerHTML = legendItems(c.series)
          .map(
            (g) =>
              `<button type="button" data-i="${g.idx.join(
                ",",
              )}" aria-pressed="${!g.idx.every((i) =>
                this._hidden.has(i),
              )}"><i class="${
                g.type === "line" ? "l" : ""
              }" style="background:${esc(g.color)}"></i>${esc(
                g.name,
              )}</button>`,
          )
          .join("");
    }
    // The row of the chart's rows nearest to t, for a tap
    _rowAt(t) {
      const rows = this._rows || [];
      let best = null,
        d = Infinity;
      rows.forEach((r) => {
        if (Math.abs(r.t - t) < d) {
          d = Math.abs(r.t - t);
          best = r;
        }
      });
      return best;
    }
    async _tap(r) {
      const c = this._config;
      try {
        await c.tapFn(this._hass, r.t, this._rowAt(r.t), {
          hass: this._hass,
          SolarPeriod: root.SolarPeriod,
          SolarDash: root.SolarDash,
          core,
          open: openPeriod,
          window: this._window,
        });
      } catch (e) {
        if (typeof console !== "undefined") console.warn("Solar chart tap:", e);
      }
      this._lastRead = null;
      this._hideTip();
    }
    _read(ev) {
      if (!this._L || this._config.tooltip === false) return null;
      const box = this._plotEl.getBoundingClientRect();
      const x = ev.clientX - box.left;
      this._tipAt = { clientX: ev.clientX };
      const r = readAt(this._M, this._L, x);
      const tip = this._plotEl.querySelector(".tip"),
        cross = this._plotEl.querySelector(".cross");
      if (!tip || !cross) return null;
      if (!r || !r.rows.length) {
        this._lastRead = null;
        this._hideTip();
        return null;
      }
      this._lastRead = { t: r.t, at: Date.now() };
      const when = new Date(r.t);
      const span = this._window[1] - this._window[0];
      const fmtT = (o, t) => {
        const d = t === undefined ? when : new Date(t);
        try {
          return new Intl.DateTimeFormat(this._M.locale, o).format(d);
        } catch (x) {
          return d.toLocaleString();
        }
      };
      const hm = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
      // A bar's whole bucket (10:00–11:00, a day, a month); a line's moment.
      const width = r.from ? r.from[1] - r.from[0] : 0;
      let head;
      if (r.from && width >= 27 * DAY)
        head = fmtT({ month: "long", year: "numeric" }, r.from[0]);
      else if (r.from && width >= 0.9 * DAY)
        head = fmtT(
          { weekday: "short", day: "numeric", month: "short" },
          r.from[0],
        );
      else if (r.from) head = `${fmtT(hm, r.from[0])}–${fmtT(hm, r.from[1])}`;
      else
        head =
          span > 92 * DAY
            ? fmtT({ day: "numeric", month: "short", year: "numeric" })
            : span > 2 * DAY
              ? fmtT({
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  ...hm,
                })
              : fmtT(hm);
      tip.innerHTML =
        `<div style="opacity:.7">${esc(head)}</div>` +
        r.rows
          .map(
            (w) =>
              `<div><i style="background:${esc(w.color)}"></i>${esc(
                w.name,
              )} <b>${esc(fmtNum(w.value, w.decimals))}${
                w.high !== undefined && w.high !== null
                  ? "–" + esc(fmtNum(w.high, w.decimals))
                  : ""
              }${w.unit ? " " + esc(w.unit) : ""}</b></div>`,
          )
          .join("") +
        (this._config.tapFn && this._config.tap_hint !== false
          ? this._mouse
            ? `<div style="opacity:.7;margin-top:3px">${esc(
                this._config.tap_hint || "Click to open",
              )}</div>`
            : // On a touch screen, a button: a second tap on a bar is hard to guess
              `<div class="open" data-open>${esc(
                this._config.tap_hint ||
                  (width >= 27 * DAY ? "Open month" : "Open day"),
              )} ›</div>`
          : "");
      this._shown = r;
      tip.hidden = false;
      cross.hidden = false;
      cross.style.left = `${Math.round(r.x)}px`;
      cross.style.top = `${this._L.plot.y}px`;
      cross.style.height = `${this._L.plot.h}px`;
      // beside the line, on whichever side has room
      const tw = tip.offsetWidth || 120;
      const left = r.x + 12 + tw > this._L.width ? r.x - 12 - tw : r.x + 12;
      tip.style.left = `${Math.max(0, Math.round(left))}px`;
      tip.style.top = `${Math.round(this._L.plot.y)}px`;
      return r;
    }
    _hideTip() {
      this._shown = null;
      const tip = this._plotEl && this._plotEl.querySelector(".tip"),
        cross = this._plotEl && this._plotEl.querySelector(".cross");
      if (tip) tip.hidden = true;
      if (cross) cross.hidden = true;
    }
  }
  SolarChartCard.n = 0;

  /* ══ energy flow (Sankey) ═════════════════════════════════════════════════════ */

  /* Where each kWh came from and went to, from a day's totals: solar (y), house
     (h), grid import (i) and export (e), battery charged (bc) and discharged
     (bd). Export is solar first, then battery; charging is solar first, then
     grid; the house gets what's left of each. Rows are split one by one and
     added up, so a sunny day doesn't hide a dark one in the same month. */
  const energyFlows = (rows) => {
    const f = { s2h: 0, s2b: 0, s2e: 0, g2h: 0, g2b: 0, b2h: 0, b2e: 0 };
    (Array.isArray(rows) ? rows : [rows]).forEach((r) => {
      if (!r) return;
      const n = (k) => Math.max(0, +r[k] || 0);
      const y = n("y"),
        e = n("e"),
        bc = n("bc"),
        bd = n("bd"),
        i = n("i");
      const s2e = Math.min(e, y),
        b2e = Math.min(e - s2e, bd);
      const s2b = Math.min(bc, y - s2e),
        g2b = Math.min(bc - s2b, i);
      f.s2e += s2e;
      f.b2e += b2e;
      f.s2b += s2b;
      f.g2b += g2b;
      f.s2h += Math.max(0, y - s2e - s2b);
      f.b2h += Math.max(0, bd - b2e);
      f.g2h += Math.max(0, i - g2b);
    });
    const house = f.s2h + f.g2h + f.b2h,
      solar = f.s2h + f.s2b + f.s2e;
    return {
      ...f,
      solar,
      house,
      // Self-sufficiency: the share of the house's use that didn't come from the grid
      autarky: house > 0 ? 1 - f.g2h / house : null,
      // Self-use: the share of solar kept rather than sold
      selfUse: solar > 0 ? (f.s2h + f.s2b) / solar : null,
    };
  };

  /* The least of the battery's charge that can only have come from the sun:
     each hour, charging beyond what was bought. From hourly rows
     { day: { bc: [24], i: [24] } }; null without them. */
  const sunCharged = (hours) => {
    if (!hours) return null;
    let all = 0,
      sun = 0;
    Object.values(hours).forEach((d) => {
      const bc = (d && d.bc) || [],
        im = (d && d.i) || [];
      bc.forEach((v, h) => {
        if (!(v > 0)) return;
        all += v;
        sun += Math.max(0, v - Math.max(0, +im[h] || 0));
      });
    });
    return all > 0 ? { all, sun, share: sun / all } : null;
  };

  /* What the battery held at a moment, from the hourly statistics around it:
     the value at a full hour is within both the hour before's range and the
     hour after's, so where the two ranges meet it is known, to half their
     overlap. rows: [{ start, min, max }] sorted, in kWh. */
  const heldAt = (rows, t) => {
    const before = rows.find((r) => r.start === t - HOUR),
      after = rows.find((r) => r.start === t);
    const rs = [before, after].filter(
      (r) => r && Number.isFinite(r.min) && Number.isFinite(r.max),
    );
    if (!rs.length) return null;
    const lo = Math.max(...rs.map((r) => r.min)),
      hi = Math.min(...rs.map((r) => r.max));
    if (lo > hi + 1e-6) return null;
    return { v: (lo + hi) / 2, err: Math.max(0, hi - lo) / 2 };
  };

  /* What the battery carried into a period and kept at its end, counted above
     the lowest it was in between (what never moved isn't drawn). Each figure is
     dropped if it isn't known to within 0.1 kWh, and both if they don't add up
     with what was charged and discharged: then the counters and the battery
     disagree, and no stub is better than a wrong one. */
  const carryOf = (rows, a, b, live, bc, bd) => {
    if (!rows || !rows.length) return null;
    const s0 = heldAt(rows, a),
      s1 =
        live !== null && live !== undefined
          ? { v: live, err: 0 }
          : heldAt(rows, b);
    const inside = rows.filter((r) => r.start >= a && r.start < b);
    const mins = inside.map((r) => r.min).filter(Number.isFinite);
    if (live !== null && live !== undefined) mins.push(live);
    if (!s0 || !s1 || !mins.length) return null;
    if (s0.err > 0.1 || s1.err > 0.1) return null;
    const floor = Math.min(...mins, s0.v, s1.v);
    const from = s0.v - floor,
      left = s1.v - floor;
    // In + charged = out + kept + what the round trip lost
    const lost = from + (bc || 0) - (bd || 0) - left;
    if (
      lost < -Math.max(0.2, 0.03 * (bc || 0)) ||
      lost > 0.15 * (bc || 0) + 0.2
    )
      return null;
    return { from, left, lost: Math.max(0, lost) };
  };

  /* A two-column Sankey: sources on the left, uses on the right, each node as
     tall as its total, each flow a band from one to the other. Bands leave a
     source in the order of their targets and arrive in the order of their
     sources, so they don't cross more than they must. Small nodes get room for
     their label. */
  const sankey = (left, right, flows, width, height, opts) => {
    const o = opts || {};
    const gap = o.gap || 12,
      minH = o.minLabel || 30,
      nodeW = o.nodeW || 10;
    const labelW = o.labelW || 92;
    const xL = labelW,
      xR = width - labelW - nodeW;
    const live = flows.filter((f) => f.value > 1e-9);
    const total = (id, side) =>
      live
        .filter((f) => (side === "l" ? f.from : f.to) === id)
        .reduce((s, f) => s + f.value, 0);
    const col = (nodes, side) =>
      nodes
        .map((n) => ({ ...n, side, value: total(n.id, side) }))
        .filter((n) => n.value > 1e-9);
    const L = col(left, "l"),
      R = col(right, "r");
    // One scale for both sides, after giving small nodes room for a label
    const scaleFor = (ns) => {
      const sum = ns.reduce((s, n) => s + n.value, 0) || 1;
      let room = height - gap * Math.max(0, ns.length - 1),
        rest = sum;
      let k = room / sum;
      for (let pass = 0; pass < 3; pass++) {
        const small = ns.filter((n) => n.value * k < minH);
        room = height - gap * Math.max(0, ns.length - 1) - small.length * minH;
        rest = sum - small.reduce((s, n) => s + n.value, 0);
        k = rest > 0 ? Math.max(0, room) / rest : k;
      }
      return k;
    };
    const k = Math.min(scaleFor(L), scaleFor(R));
    const place = (ns, x) => {
      const slots = ns.map((n) => Math.max(n.value * k, minH));
      const used = slots.reduce((s, v) => s + v, 0) + gap * (ns.length - 1);
      let y = Math.max(0, (height - used) / 2);
      ns.forEach((n, j) => {
        n.h = Math.max(n.value * k, 2);
        n.slot = slots[j];
        n.y = y + (slots[j] - n.h) / 2;
        n.x = x;
        y += slots[j] + gap;
      });
    };
    place(L, xL);
    place(R, xR);
    const at = (ns, id) => ns.find((n) => n.id === id);
    const li = (id) => L.findIndex((n) => n.id === id),
      ri = (id) => R.findIndex((n) => n.id === id);
    const bands = live
      .filter((f) => at(L, f.from) && at(R, f.to))
      .map((f) => ({ ...f, w: f.value * k }));
    L.forEach((n) => {
      let y = n.y;
      bands
        .filter((b) => b.from === n.id)
        .sort((a, b) => ri(a.to) - ri(b.to))
        .forEach((b) => {
          b.y0 = y + b.w / 2;
          y += b.w;
        });
    });
    R.forEach((n) => {
      let y = n.y;
      bands
        .filter((b) => b.to === n.id)
        .sort((a, b) => li(a.from) - li(b.from))
        .forEach((b) => {
          b.y1 = y + b.w / 2;
          y += b.w;
        });
    });
    bands.forEach((b) => {
      const x0 = xL + nodeW,
        x1 = xR,
        cx = (x0 + x1) / 2;
      b.d = `M${r1(x0)} ${r1(b.y0)}C${r1(cx)} ${r1(b.y0)} ${r1(cx)} ${r1(
        b.y1,
      )} ${r1(x1)} ${r1(b.y1)}`;
    });
    return { left: L, right: R, bands, k, nodeW, width, height };
  };

  /* A Sankey with a middle column: sources on the left, uses on the right, and
     what energy passes through (the battery) in between, so solar → battery →
     home reads left to right once. Flows name their ends as "l:solar",
     "m:battery", "r:house". A middle node is as tall as the more of what went
     in and came out, set level with what it joins; bands from left to right
     pass behind it. */
  const sankey3 = (left, mid, right, flows, width, height, opts) => {
    const o = opts || {};
    const gap = o.gap || 12,
      minH = o.minLabel || 30,
      nodeW = o.nodeW || 10;
    const labelW = o.labelW || 92;
    const xL = labelW,
      xR = width - labelW - nodeW,
      xM = Math.round((xL + xR) / 2 - nodeW / 2);
    const live = flows.filter((f) => f.value > 1e-9);
    const sideOf = (ref) => ref.split(":")[0],
      idOf = (ref) => ref.split(":")[1];
    const sum = (pred) =>
      live.filter(pred).reduce((acc, f) => acc + f.value, 0);
    const L = left
      .map((n) => ({
        ...n,
        side: "l",
        value: sum((f) => f.from === "l:" + n.id),
      }))
      .filter((n) => n.value > 1e-9);
    const R = right
      .map((n) => ({
        ...n,
        side: "r",
        value: sum((f) => f.to === "r:" + n.id),
      }))
      .filter((n) => n.value > 1e-9);
    const M = mid
      .map((n) => {
        const vin = sum((f) => f.to === "m:" + n.id),
          vout = sum((f) => f.from === "m:" + n.id);
        return { ...n, side: "m", vin, vout, value: Math.max(vin, vout) };
      })
      .filter((n) => n.value > 1e-9);
    const scaleFor = (ns) => {
      const total = ns.reduce((acc, n) => acc + n.value, 0) || 1;
      let room = height - gap * Math.max(0, ns.length - 1),
        rest = total;
      let k = room / total;
      for (let pass = 0; pass < 3; pass++) {
        const small = ns.filter((n) => n.value * k < minH);
        room = height - gap * Math.max(0, ns.length - 1) - small.length * minH;
        rest = total - small.reduce((acc, n) => acc + n.value, 0);
        k = rest > 0 ? Math.max(0, room) / rest : k;
      }
      return k;
    };
    const k = Math.min(
      scaleFor(L),
      scaleFor(R),
      ...M.map((n) => (height * 0.7) / n.value),
    );
    const place = (ns, x) => {
      const slots = ns.map((n) => Math.max(n.value * k, minH));
      const used = slots.reduce((acc, v) => acc + v, 0) + gap * (ns.length - 1);
      let y = Math.max(0, (height - used) / 2);
      ns.forEach((n, j) => {
        n.h = Math.max(n.value * k, 2);
        n.y = y + (slots[j] - n.h) / 2;
        n.x = x;
        y += slots[j] + gap;
      });
    };
    place(L, xL);
    place(R, xR);
    const node = (ref) => {
      const list = { l: L, m: M, r: R }[sideOf(ref)];
      return list ? list.find((n) => n.id === idOf(ref)) : null;
    };
    const mid0 = (n) => n.y + n.h / 2;
    const bands = live
      .filter((f) => node(f.from) && node(f.to))
      .map((f) => ({ ...f, w: f.value * k }));
    // Bands leave a node in the order they are given (home first, then the
    // battery, then sold), so the one through the battery runs between the two
    const leave = (n) => {
      let y = n.y;
      bands
        .filter((b) => b.from === n.side + ":" + n.id)
        .forEach((b) => {
          b.y0 = y + b.w / 2;
          b.x0 = n.x + nodeW;
          y += b.w;
        });
    };
    L.forEach(leave);
    // A middle node sits level between where its energy leaves the left and the
    // middle of where it goes on the right
    M.forEach((n) => {
      const ins = bands.filter((b) => b.to === "m:" + n.id),
        outs = bands.filter((b) => b.from === "m:" + n.id);
      const ys = [
        ...ins.map((b) => b.y0),
        ...outs.map((b) => mid0(node(b.to))),
      ];
      const c = ys.length
        ? ys.reduce((acc, v) => acc + v, 0) / ys.length
        : height / 2;
      n.h = Math.max(n.value * k, 2);
      n.y = Math.min(Math.max(0, c - n.h / 2), Math.max(0, height - n.h));
      n.x = xM;
    });
    M.forEach(leave);
    [...M, ...R].forEach((n) => {
      let y = n.y;
      bands
        .filter((b) => b.to === n.side + ":" + n.id)
        .sort((a, b) => mid0(node(a.from)) - mid0(node(b.from)))
        .forEach((b) => {
          b.y1 = y + b.w / 2;
          b.x1 = n.x;
          y += b.w;
        });
    });
    bands.forEach((b) => {
      const cx = (b.x0 + b.x1) / 2;
      b.d = `M${r1(b.x0)} ${r1(b.y0)}C${r1(cx)} ${r1(b.y0)} ${r1(cx)} ${r1(
        b.y1,
      )} ${r1(b.x1)} ${r1(b.y1)}`;
    });
    return { left: L, mid: M, right: R, bands, k, nodeW, width, height };
  };

  const fmtKwh = (v) =>
    v >= 1000
      ? Math.round(v).toLocaleString("en-GB")
      : v >= 100
        ? v.toFixed(0)
        : v.toFixed(1);

  /* The Sankey as SVG markup; `hot` is the index of a band to bring forward. */
  const drawSankey = (S, opts) => {
    const o = opts || {};
    const unit = o.unit === undefined ? "kWh" : o.unit;
    const font = o.font || 12;
    const fmt = o.format || fmtKwh;
    let s = "";
    S.bands.forEach((b, i) => {
      const op =
        o.hot === undefined || o.hot === null ? 0.4 : o.hot === i ? 0.75 : 0.12;
      s += `<path data-i="${i}" d="${b.d}" fill="none" stroke="${esc(
        b.color,
      )}" stroke-opacity="${op}" stroke-width="${r1(
        Math.max(1.5, b.w),
      )}"><title>${esc(b.label || "")}: ${esc(fmt(b.value))} ${esc(
        unit,
      )}</title></path>`;
    });
    const label = (n, x, anchor) =>
      `<text x="${r1(x)}" y="${r1(
        n.y + n.h / 2 - 2,
      )}" text-anchor="${anchor}" font-size="${font}" fill="${
        o.text || "#e5e5e7"
      }">${esc(n.label)}</text>` +
      `<text x="${r1(x)}" y="${r1(
        n.y + n.h / 2 + font,
      )}" text-anchor="${anchor}" font-size="${font - 1}" fill="${
        o.sub || "#8e8e93"
      }">${esc(fmt(n.value))} ${esc(unit)}</text>`;
    S.left.forEach((n) => {
      s +=
        `<rect x="${r1(n.x)}" y="${r1(n.y)}" width="${S.nodeW}" height="${r1(
          n.h,
        )}" rx="2" fill="${esc(n.color)}"/>` + label(n, n.x - 8, "end");
    });
    S.right.forEach((n) => {
      s +=
        `<rect x="${r1(n.x)}" y="${r1(n.y)}" width="${S.nodeW}" height="${r1(
          n.h,
        )}" rx="2" fill="${esc(n.color)}"/>` +
        label(n, n.x + S.nodeW + 8, "start");
    });
    // A middle node in front of the bands that pass it; its text under the whole
    // diagram, in line with it, where no band runs: the name, then its lines
    let bottom = S.height;
    (S.mid || []).forEach((n) => {
      const lines = [n.label, ...(n.lines || [])];
      const lh = font + 4;
      const top = S.height + 10 + font;
      bottom = Math.max(bottom, top + (lines.length - 1) * lh + 6);
      const cx = n.x + S.nodeW / 2;
      s += `<rect x="${r1(n.x)}" y="${r1(n.y)}" width="${S.nodeW}" height="${r1(
        n.h,
      )}" rx="2" fill="${esc(n.color)}" stroke="${esc(
        o.bg || "#1c1c1e",
      )}" stroke-width="2" paint-order="stroke"/>`;
      lines.forEach((t, j) => {
        s += `<text x="${r1(cx)}" y="${r1(
          top + j * lh,
        )}" text-anchor="middle" font-size="${j ? font - 1 : font}" fill="${
          j ? o.sub || "#8e8e93" : o.text || "#e5e5e7"
        }">${esc(t)}</text>`;
      });
    });
    const H = Math.ceil(bottom);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${
      S.width
    }" height="${H}" viewBox="0 0 ${S.width} ${H}" role="img" aria-label="${esc(
      o.label || "Energy flow",
    )}" style="display:block;overflow:visible">${s}</svg>`;
  };

  const FLOW_COLOURS = {
    solar: "#f5b83d",
    grid: "#b07cf0",
    battery: "#8be36a",
    house: "#4c7cf3",
  };
  // The energy model's nodes and bands, coloured by where the energy came from.
  const energySankey = (F, width, height, colours, opts) => {
    const C = { ...FLOW_COLOURS, ...(colours || {}) };
    const o = opts || {};
    if (o.layout !== "sides") {
      // The battery once, in the middle: what went in on its left, what came
      // out on its right, and in words what it carried in, kept and how much of
      // its charge was certainly sun
      const band = (from, to, value, label, colour) => ({
        from,
        to,
        value,
        color: C[colour],
        label,
      });
      const lines = [];
      const bc = F.s2b + F.g2b,
        bd = F.b2h + F.b2e;
      lines.push(`${fmtKwh(bc)} in · ${fmtKwh(bd)} out`);
      const sun = o.sun;
      if (sun && sun.all >= 0.2)
        lines.push(`≥ ${Math.floor(sun.share * 100)} % of it from sun`);
      const cy = o.carry;
      if (cy && (cy.from >= 0.2 || cy.left >= 0.2))
        lines.push(`${fmtKwh(cy.from)} from before · ${fmtKwh(cy.left)} left`);
      return sankey3(
        [
          { id: "solar", label: "Solar", color: C.solar },
          { id: "grid", label: "Grid", color: C.grid },
        ],
        [{ id: "battery", label: "Battery", color: C.battery, lines }],
        [
          { id: "house", label: "Home", color: C.house },
          { id: "grid", label: "Sold", color: C.grid },
        ],
        [
          band("l:solar", "r:house", F.s2h, "Solar → home", "solar"),
          band("l:solar", "m:battery", F.s2b, "Solar → battery", "solar"),
          band("l:solar", "r:grid", F.s2e, "Solar → sold", "solar"),
          band("l:grid", "m:battery", F.g2b, "Grid → battery", "grid"),
          band("l:grid", "r:house", F.g2h, "Grid → home", "grid"),
          band("m:battery", "r:house", F.b2h, "Battery → home", "battery"),
          band("m:battery", "r:grid", F.b2e, "Battery → sold", "battery"),
        ],
        width,
        height,
        o,
      );
    }
    const left = [
      { id: "solar", label: "Solar", color: C.solar },
      { id: "grid", label: "Grid", color: C.grid },
      { id: "battery", label: "Battery", color: C.battery },
    ];
    const right = [
      { id: "house", label: "Home", color: C.house },
      { id: "battery", label: "Battery", color: C.battery },
      { id: "grid", label: "Sold", color: C.grid },
    ];
    const band = (from, to, value, label) => ({
      from,
      to,
      value,
      color: C[from],
      label,
    });
    const flows = [
      band("solar", "house", F.s2h, "Solar → home"),
      band("solar", "battery", F.s2b, "Solar → battery"),
      band("solar", "grid", F.s2e, "Solar → sold"),
      band("grid", "house", F.g2h, "Grid → home"),
      band("grid", "battery", F.g2b, "Grid → battery"),
      band("battery", "house", F.b2h, "Battery → home"),
      band("battery", "grid", F.b2e, "Battery → sold"),
    ];
    return sankey(left, right, flows, width, height, opts);
  };

  const FLOW_STYLE = `
    :host{display:block}
    ha-card{display:block;background:var(--ha-card-background,var(--card-background-color,#1c1c1e));border-radius:var(--ha-card-border-radius,18px);border:none;box-shadow:none;padding:16px 18px 14px;color:var(--primary-text-color,#e5e5e7);font-family:var(--ha-font-family-body,Roboto,sans-serif);overflow:hidden}
    .head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
    .title{font-size:17px;font-weight:500}
    .when{margin-left:auto;font-size:12px;color:var(--secondary-text-color,#8e8e93)}
    .stats{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 12px}
    .stats span{background:var(--sei-chip,#2c2c2e);border-radius:12px;padding:3px 10px;font-size:12px;color:var(--secondary-text-color,#c7c7cc)}
    .stats b{font-weight:600;color:var(--primary-text-color,#fff)}
    .plot{position:relative;-webkit-tap-highlight-color:transparent}
    .plot path{cursor:pointer}
    .note{min-height:18px;margin-top:6px;font-size:12px;color:var(--secondary-text-color,#8e8e93);text-align:center}
    .msg{font-size:12px;color:var(--secondary-text-color,#8e8e93);padding:8px 0}
  `;

  /* custom:solar-energy-insights-flow — where the energy came from and went to,
     as a Sankey. By default it follows the History page's day, week, month or
     year (the integration's History period and day entities),
     reading each day's totals from window.SolarPeriod. `data` instead is a
     function body given (hass, ctx) that returns totals { y, h, i, e, bc, bd }
     or a list of them. */
  class SolarFlowCard extends HTMLElement {
    constructor() {
      super();
      this._width = 0;
      this._hot = null;
    }
    static getStubConfig() {
      return { title: "Energy flow" };
    }
    setConfig(config) {
      const c = { ...(config || {}) };
      if (c.data) {
        try {
          c.fn = new AsyncFunction("hass", "ctx", String(c.data));
        } catch (e) {
          throw new Error(`data doesn't read as JavaScript (${e.message}).`);
        }
      }
      this._config = c;
      this._key = null;
      this._hot = null;
      if (this._hass) this._update();
    }
    set hass(h) {
      this._hass = h;
      this._update();
    }
    getCardSize() {
      return 5;
    }
    getGridOptions() {
      return { columns: 12, min_columns: 6 };
    }
    connectedCallback() {
      if (!this.shadowRoot) {
        this.attachShadow({ mode: "open" });
        this.shadowRoot.innerHTML = `<style>${FLOW_STYLE}</style><ha-card><div class="head"><span class="title"></span><span class="when"></span></div><div class="stats"></div><div class="plot"></div><div class="note"></div></ha-card>`;
        const q = (s) => this.shadowRoot.querySelector(s);
        this._titleEl = q(".title");
        this._whenEl = q(".when");
        this._statsEl = q(".stats");
        this._plotEl = q(".plot");
        this._noteEl = q(".note");
        this._plotEl.addEventListener("click", (ev) => {
          const path = (ev.composedPath ? ev.composedPath() : [ev.target]).find(
            (n) => n && n.getAttribute && n.getAttribute("data-i") !== null,
          );
          const i = path ? +path.getAttribute("data-i") : null;
          this._hot = i === this._hot ? null : i;
          this._paint();
        });
      }
      try {
        this._ro = new ResizeObserver((e) => {
          const w = Math.floor(e[0].contentRect.width);
          if (w && w !== this._width) {
            this._width = w;
            this._paint();
          }
        });
        this._ro.observe(this._plotEl);
      } catch (x) {}
      this._tick = setInterval(() => {
        // Not while the page is in the background: it reads again when back.
        if (typeof document !== "undefined" && document.hidden) return;
        this._key = null;
        this._update();
      }, 120e3);
      this._update();
    }
    disconnectedCallback() {
      if (this._ro) this._ro.disconnect();
      clearInterval(this._tick);
      clearTimeout(this._retry);
    }
    // Totals for what's shown, and a label for when; null while loading.
    async _totals() {
      const c = this._config,
        h = this._hass;
      const SP = root.SolarPeriod;
      if (c.fn) {
        const r = await c.fn(h, {
          SolarPeriod: SP,
          SolarDash: root.SolarDash,
          core,
        });
        return { rows: r, when: c.when || "" };
      }
      if (!SP || !SP.ready || !SP.ready()) return null;
      const S = SP.sel(h.states);
      const L = SP.labels ? SP.labels(S) : {};
      const host = {
        requestUpdate: () => ((this._key = null), this._update()),
      };
      const rows = SP.daysSync(h, S.start, S.upto, host);
      if (!rows) return null;
      // The hours, for how much of the charge was certainly sun: shown once there
      const hours = SP.hoursSync
        ? SP.hoursSync(h, S.start, S.upto, host)
        : null;
      return {
        rows: Object.values(rows),
        hours,
        start: S.start,
        upto: S.upto,
        when: L.label || S.start,
      };
    }
    async _update() {
      const c = this._config,
        h = this._hass;
      if (!c || !h || !this._plotEl) return;
      // Ask again when the page's period or day changes, or every two minutes.
      const SPh = root.SolarPeriod;
      const key = [
        SPh ? SPh.PERIOD_ENTITY : "select.solar_energy_insights_history_period",
        SPh ? SPh.DAY_ENTITY : "date.solar_energy_insights_history_day",
      ]
        .map((id) => h.states[id] && h.states[id].state)
        .join("|");
      if (key === this._key) return;
      this._key = key;
      const gen = (this._gen = (this._gen || 0) + 1);
      try {
        const T = await this._totals();
        if (gen !== this._gen) return;
        if (!T) {
          // Still loading: ask again, every second at first, then every 10 s,
          // and after half a minute say what it's waiting for
          this._waitSince = this._waitSince || Date.now();
          const long = Date.now() - this._waitSince > 30e3;
          this._F = null;
          this._msg = long
            ? "Waiting for Solar Energy Insights' day totals…"
            : "Loading…";
          this._key = null;
          clearTimeout(this._retry);
          this._retry = setTimeout(() => this._update(), long ? 10e3 : 1000);
        } else {
          this._waitSince = null;
          this._F = energyFlows(T.rows);
          this._sun = sunCharged(T.hours);
          this._span = T.start && T.upto ? [T.start, T.upto] : null;
          this._when = T.when;
          this._msg =
            this._F.solar + this._F.house > 0
              ? null
              : "Nothing recorded for this time.";
        }
      } catch (e) {
        if (gen !== this._gen) return;
        // Keep what's shown if there is something; either way, try again in 30 s
        if (!this._F)
          this._msg = (e && e.message) || "Couldn't read the totals.";
        this._key = null;
        clearTimeout(this._retry);
        this._retry = setTimeout(() => this._update(), 30e3);
      }
      // A flow tapped stays picked through a refresh of the same period.
      if (key !== this._hotFor) this._hot = null;
      this._hotFor = key;
      this._paint();
    }
    /* What the battery carried in and kept, from its stored energy's hourly
       statistics around the period's ends (the live value for a period not
       over yet); null until known or where it can't be. Kept on the device. */
    _carry(F) {
      const h = this._hass,
        span = this._span,
        K = data.keep;
      const cfg =
        (root.SolarDash && root.SolarDash.config && root.SolarDash.config()) ||
        {};
      const E = cfg.entities || {};
      const id = E.battery_energy || E.soc;
      if (!h || !span || !id || !h.callWS) return null;
      const a = new Date(span[0] + "T00:00").getTime(),
        b = new Date(span[1] + "T00:00").getTime();
      const asPct = !E.battery_energy;
      // Capacity for a state of charge: the capacity sensor's value, in kWh
      let cap = null;
      if (asPct) {
        const cs = E.battery_capacity && h.states[E.battery_capacity];
        const cv = cs ? parseFloat(cs.state) : NaN;
        const unit =
          cs && cs.attributes ? cs.attributes.unit_of_measurement : "";
        cap = Number.isFinite(cv)
          ? unit === "Wh"
            ? cv / 1000
            : unit === "MWh"
              ? cv * 1000
              : cv
          : null;
        if (!cap) return null;
      }
      const toKwh = (v) => (asPct ? (v / 100) * cap : v);
      const now = Date.now();
      const r = K(
        `flow:held:${id}:${span[0]}:${span[1]}`,
        {
          every: b > now ? 10 * MIN : 24 * 3600e3,
          el:
            this._host || (this._host = { requestUpdate: () => this._paint() }),
        },
        () =>
          h
            .callWS({
              type: "recorder/statistics_during_period",
              start_time: new Date(a - HOUR).toISOString(),
              end_time: new Date(Math.min(b + HOUR, now)).toISOString(),
              statistic_ids: [id],
              period: "hour",
              types: ["min", "max"],
            })
            .then((res) =>
              ((res && res[id]) || []).map((x) => ({
                start:
                  typeof x.start === "number" ? x.start : Date.parse(x.start),
                min: x.min,
                max: x.max,
              })),
            ),
      );
      if (!r.v) return null;
      const rows = r.v.map((x) => ({
        start: x.start,
        min: toKwh(x.min),
        max: toKwh(x.max),
      }));
      let live = null;
      if (b > now) {
        const st = h.states[id];
        const lv = st ? parseFloat(st.state) : NaN;
        if (!Number.isFinite(lv)) return null;
        live = toKwh(lv);
      }
      return carryOf(rows, a, b, live, F.s2b + F.g2b, F.b2h + F.b2e);
    }
    _paint() {
      const c = this._config;
      if (!this._plotEl || !c) return;
      this._titleEl.textContent =
        c.title === undefined ? "Energy flow" : c.title;
      this._whenEl.textContent = this._when || "";
      const F = this._F;
      if (!F || this._msg) {
        this._statsEl.innerHTML = "";
        this._plotEl.innerHTML = `<div class="msg">${esc(
          this._msg || "Loading…",
        )}</div>`;
        this._noteEl.textContent = "";
        return;
      }
      const pct = (v) => (v === null ? "–" : Math.round(v * 100) + " %");
      this._statsEl.innerHTML =
        c.stats === false
          ? ""
          : `<span>Self-sufficient <b>${pct(
              F.autarky,
            )}</b></span><span>Solar kept <b>${pct(F.selfUse)}</b></span>`;
      // As wide as it is now: the last measure can be from a layout still settling
      const W = this._plotEl.clientWidth || this._width || 0;
      if (!W) return;
      const H = Math.max(140, +c.height || 220);
      const layout = c.layout === "sides" ? "sides" : "through";
      const carry = layout === "through" ? this._carry(F) : null;
      const S = energySankey(F, W, H, c.colors, {
        labelW: Math.min(96, Math.max(70, W * 0.24)),
        layout,
        sun: this._sun,
        carry,
      });
      this._S = S;
      let cs = null;
      try {
        cs = getComputedStyle(this);
      } catch (x) {}
      const v = (n, f) => (cs && cs.getPropertyValue(n).trim()) || f;
      this._plotEl.innerHTML = drawSankey(S, {
        hot: this._hot,
        text: v("--primary-text-color", "#e5e5e7"),
        sub: v("--secondary-text-color", "#8e8e93"),
        bg: v("--ha-card-background", v("--card-background-color", "#1c1c1e")),
        label: `Energy flow, ${this._when || ""}`,
      });
      const b = (this._hot !== null && S.bands[this._hot]) || null;
      // A flow's share of everything that left its source
      const src =
        b &&
        [...S.left, ...(S.mid || [])].find(
          (n) => n.id === b.from || (n.side && n.side + ":" + n.id === b.from),
        );
      const what = {
        solar: "the solar",
        grid: "what came from the grid",
        battery: "what the battery gave",
      };
      const fromId = b ? String(b.from).split(":").pop() : null;
      const srcTotal = src ? (src.side === "m" ? src.vout : src.value) : 1;
      this._noteEl.textContent = b
        ? `${b.label}: ${fmtKwh(b.value)} kWh · ${Math.round(
            (b.value / (srcTotal || 1)) * 100,
          )} % of ${what[fromId] || fromId}`
        : "Tap a flow for its share";
    }
  }
  Object.assign(core, {
    energyFlows,
    sankey,
    sankey3,
    drawSankey,
    energySankey,
    sunCharged,
    heldAt,
    carryOf,
  });

  /* ══ at a glance: what the home ran on ════════════════════════════════════════ */

  /* Per hour of a day, what the home ran on: hours is { y, h, i, e, bc, bd }, each
     24 kWh values (null where unknown). Each hour's flows as in energyFlows. */
  const coverage = (hours) => {
    const H = hours || {};
    const at = (k, i) => (H[k] && H[k][i] !== undefined ? H[k][i] : null);
    const cells = [];
    let free = 0,
      known = 0;
    for (let i = 0; i < 24; i++) {
      const house = at("h", i);
      if (house === null) {
        cells.push(null);
        continue;
      }
      const F = energyFlows({
        y: at("y", i),
        h: house,
        i: at("i", i),
        e: at("e", i),
        bc: at("bc", i),
        bd: at("bd", i),
      });
      known++;
      if ((at("i", i) || 0) - F.g2b < 0.02) free++;
      cells.push({
        house,
        solar: at("y", i) || 0,
        s2h: F.s2h,
        b2h: F.b2h,
        g2h: F.g2h,
        net: (at("y", i) || 0) - house,
      });
    }
    return { cells, free, known };
  };

  const rgba = (hex, a) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a.toFixed(2)})`;
  };

  /* The day as 24 bars, each the share of the hour's use from solar, battery and
     grid, with a strip below: spare solar (solar colour) or shortfall (home
     colour), stronger the bigger. SVG that scales to its width. */
  const coverageSvg = (cov, opts) => {
    const o = opts || {};
    const C = { ...FLOW_COLOURS, ...(o.colors || {}) };
    const W = 480,
      bw = W / 24,
      bh = o.height || 84,
      gap = 8,
      sh = 12;
    const big = Math.max(
      0.5,
      ...cov.cells.filter(Boolean).map((c) => Math.abs(c.net)),
    );
    let s = "";
    cov.cells.forEach((c, i) => {
      const x = r1(i * bw + 1.5),
        w = r1(bw - 3);
      const hh = String(i).padStart(2, "0");
      if (!c) {
        s += `<rect x="${x}" y="0" width="${w}" height="${bh}" rx="3" fill="${
          o.empty || "#2c2c2e"
        }"/>`;
        return;
      }
      let y = bh;
      const tot = c.s2h + c.b2h + c.g2h || 1;
      [
        [c.s2h, C.solar],
        [c.b2h, C.battery],
        [c.g2h, C.grid],
      ].forEach(([v, col]) => {
        const h = (v / tot) * bh;
        if (h < 0.5) return;
        y -= h;
        s += `<rect x="${x}" y="${r1(y)}" width="${w}" height="${r1(
          Math.max(h - 1, 0.5),
        )}" rx="2" fill="${col}"/>`;
      });
      const a = 0.15 + 0.85 * Math.min(1, Math.abs(c.net) / big);
      s += `<rect x="${x}" y="${
        bh + gap
      }" width="${w}" height="${sh}" rx="2" fill="${rgba(
        c.net >= 0 ? C.solar : C.house,
        a,
      )}"><title>${hh}:00 · ${fmtNum(c.house, 2)} kWh used: ${Math.round(
        (c.s2h / tot) * 100,
      )} % solar, ${Math.round((c.b2h / tot) * 100)} % battery, ${Math.round(
        (c.g2h / tot) * 100,
      )} % grid · ${c.net >= 0 ? "spare" : "short"} ${fmtNum(
        Math.abs(c.net),
        2,
      )} kWh</title></rect>`;
    });
    const H = bh + gap + sh;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" preserveAspectRatio="none" style="display:block;height:${
      o.px || 110
    }px" role="img" aria-label="What the home ran on, hour by hour">${s}</svg>`;
  };

  /* Days as a calendar, weeks in rows from Monday: cells [{ d: "YYYY-MM-DD", v:
     0…1 or null, tip }], coloured by v; the day of the month inside. */
  const calendarSvg = (cells, opts) => {
    const o = opts || {};
    const cs = 40,
      g = 4;
    if (!cells.length) return "";
    const first = new Date(cells[0].d + "T12:00");
    const off = (first.getDay() + 6) % 7;
    const rows = Math.ceil((cells.length + off) / 7);
    const col = o.color || FLOW_COLOURS.battery;
    let s = "";
    cells.forEach((c, k) => {
      const j = k + off,
        x = (j % 7) * cs,
        y = Math.floor(j / 7) * cs;
      const known = c.v !== null && c.v !== undefined;
      const fill = known
        ? rgba(col, 0.1 + 0.9 * Math.max(0, Math.min(1, c.v)))
        : o.empty || "#232325";
      const dark = known && c.v > 0.55;
      s += `<g${
        o.tap ? ` data-d="${esc(c.d)}" style="cursor:pointer"` : ""
      }><rect x="${x}" y="${y}" width="${cs - g}" height="${
        cs - g
      }" rx="7" fill="${fill}"${
        c.today ? ` stroke="${o.text || "#fff"}" stroke-width="1.5"` : ""
      }/><text x="${x + (cs - g) / 2}" y="${
        y + (cs - g) / 2 + 4.5
      }" text-anchor="middle" font-size="13" fill="${
        dark ? o.dark || "#0c1a07" : o.sub || "#8e8e93"
      }">${+c.d.slice(8)}</text>${
        c.tip ? `<title>${esc(c.tip)}</title>` : ""
      }</g>`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${
      7 * cs - g
    } ${rows * cs - g}" width="100%" style="display:block;max-width:${
      o.max || 360
    }px;margin:0 auto" role="img" aria-label="${esc(
      o.label || "Calendar",
    )}">${s}</svg>`;
  };

  /* A grid of cells coloured by value 0…1 (null: nothing known), rows by cols,
     e.g. hours down and weeks across a year. */
  const heatSvg = (grid, opts) => {
    const o = opts || {};
    const rows = grid.length,
      cols = Math.max(0, ...grid.map((r) => r.length));
    const cw = 6,
      ch = o.cell || 6;
    const col = o.color || FLOW_COLOURS.battery;
    let s = "";
    grid.forEach((r, i) =>
      r.forEach((v, j) => {
        if (v === null || v === undefined) {
          s += `<rect x="${j * cw}" y="${
            i * ch
          }" width="${cw}" height="${ch}" fill="${o.empty || "#232325"}"/>`;
          return;
        }
        s += `<rect x="${j * cw}" y="${
          i * ch
        }" width="${cw}" height="${ch}" fill="${rgba(
          col,
          0.08 + 0.92 * Math.max(0, Math.min(1, v)),
        )}"/>`;
      }),
    );
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cols * cw} ${
      rows * ch
    }" width="100%" preserveAspectRatio="none" shape-rendering="crispEdges" style="display:block;height:${
      o.px || rows * ch
    }px" role="img" aria-label="${esc(o.label || "Heatmap")}">${s}</svg>`;
  };
  Object.assign(core, { coverage, coverageSvg, calendarSvg, heatSvg });

  data.history = history.get;
  data.keep = keep;
  data.store = store;
  root.SolarGraph = {
    v: VER,
    core,
    data,
    statPoints,
    normalise,
    presetConfig,
    Card: SolarChartCard,
    FlowCard: SolarFlowCard,
  };
  try {
    if (
      root.customElements &&
      !root.customElements.get("solar-energy-insights-chart")
    ) {
      root.customElements.define("solar-energy-insights-chart", SolarChartCard);
      root.customCards = root.customCards || [];
      root.customCards.push({
        type: "solar-energy-insights-chart",
        name: "Solar chart",
        description:
          "Lines, areas and bars over time, from the recorder's statistics or a function.",
        preview: false,
      });
    }
    if (
      root.customElements &&
      !root.customElements.get("solar-energy-insights-flow")
    ) {
      root.customElements.define("solar-energy-insights-flow", SolarFlowCard);
      root.customCards = root.customCards || [];
      root.customCards.push({
        type: "solar-energy-insights-flow",
        name: "Energy flow",
        description:
          "Where the energy came from and went to, as a Sankey, for the History page's day, week, month or year.",
        preview: false,
      });
    }
  } catch (x) {}
})(typeof window !== "undefined" ? window : globalThis);
