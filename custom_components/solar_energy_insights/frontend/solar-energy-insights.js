/* Solar Energy Insights – shared helpers for dashboards (button-card and apexcharts).
   Shipped with the integration and loaded on every page: nothing to install, no resource to add.
   This home's counters, history start and strings come from the integration's own settings
   (WebSocket solar_energy_insights/config). Exposed as window.SolarDash; caches live in
   window.__solarDash, shared with the cards. */
(function () {
  const G = () => {
    const g = (window.__solarDash = window.__solarDash || {
      stats: {},
      fc: null,
      waiters: new Set(),
    });
    g.hourlyP = g.hourlyP || {};
    // Read by dashboards' own cards, as are stats, fc and waiters.
    g.hourly = g.hourly || {};
    g.hourlyFail = g.hourlyFail || {};
    g.strH = g.strH || {};
    return g;
  };
  const RETRY_CONFIG_MS = 30000;
  // Appliances' learned runs and changed options reach a page left open.
  const CONFIG_TTL_MS = 10 * 60e3;
  /* Every card drawn with ui() is drawn again when shared data arrives. One
     taken off the page is dropped here, and added again when next drawn. */
  const wake = function () {
    const cards = (window.__sei || {}).cards;
    if (!cards) return;
    cards.forEach(function (el) {
      if (el.isConnected === false) {
        cards.delete(el);
        return;
      }
      try {
        el.requestUpdate("_config");
      } catch (x) {}
    });
  };
  const notify = wake;
  /* What this device kept from an earlier visit (the chart module's store, when
     it is on the page), so a card opened again draws at once and then tops up. */
  const devStore = function () {
    const S = window.SolarGraph;
    return (S && S.data && S.data.store) || null;
  };
  const devGet = function (key, scope) {
    const st = devStore();
    const e = st ? st.get(key, scope) : null;
    return e ? e.v : undefined;
  };
  const devSet = function (key, v, scope) {
    const st = devStore();
    if (st && v !== undefined && v !== null) st.set(key, v, scope);
  };
  const config = function () {
    const g = G();
    // The settings from the last visit, while they are read again
    if (!g.cfg) {
      const kept = devGet("sei:config");
      if (kept) {
        g.cfg = kept;
        g.cfgT = 0;
      }
    }
    return g.cfg || null;
  };
  const loadConfig = function (hass) {
    const g = G();
    config();
    const fresh = g.cfg && Date.now() - (g.cfgT || 0) < CONFIG_TTL_MS;
    if (fresh || (g.cfg && g.cfgP)) return Promise.resolve(g.cfg);
    if (g.cfgP) return g.cfgP;
    if (
      !hass ||
      !hass.callWS ||
      (g.cfgFail && Date.now() - g.cfgFail < RETRY_CONFIG_MS)
    )
      return Promise.resolve(g.cfg || null);
    g.cfgP = within(
      hass.callWS({ type: "solar_energy_insights/config" }),
      20e3,
      "The settings",
    )
      .then(function (c) {
        g.cfg = c;
        g.cfgT = Date.now();
        devSet("sei:config", c);
        notify();
        return c;
      })
      .catch(function () {
        g.cfgFail = Date.now();
        return g.cfg || null;
      })
      .finally(function () {
        delete g.cfgP;
      });
    // Settings already read stand while they are read again.
    return g.cfg ? Promise.resolve(g.cfg) : g.cfgP;
  };
  /* One of the integration's own entities, as it is named now (renamed or
     not); `fallback` is its id as created, while the settings aren't read. */
  const own = function (key, fallback) {
    return (
      ((config() || {}).own || {})[key] ||
      fallback ||
      "sensor.solar_energy_insights_" + key
    );
  };
  const hid = function () {
    const e = (config() || {}).entities || {};
    const one = function (x) {
      return x ? [x] : [];
    };
    return {
      solar: one(e.solar),
      house: one(e.house),
      imp: one(e.import),
      exp: one(e.export),
      soc: one(e.soc),
      bchg: one(e.battery_charged),
      bdis: one(e.battery_discharged),
    };
  };
  /* What the configured counters' entity ids share, up to an underscore, for cards that build on it. */
  const prefix = function () {
    return (config() || {}).prefix || "";
  };
  const start = function () {
    const d = (config() || {}).history_start;
    return d ? new Date(d + "T00:00").getTime() : 0;
  };
  /* Each string's size in kWp, by number, for those that have one: { 1: 5.06, … }. */
  const stringKwp = function () {
    const out = {};
    ((config() || {}).strings || []).forEach(function (s) {
      if (s.kwp) out[s.n] = s.kwp;
    });
    return out;
  };
  const dayRange = function (d) {
    const s = new Date(d + "T00:00");
    const e = new Date(s);
    e.setDate(e.getDate() + 1);
    return [s, e];
  };

  /* A request that never answers (the app sent to the background mid-request,
     a dropped connection) would leave its card waiting for good: after `ms` it
     fails instead, and the card asks again. */
  const within = (p, ms, what) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error((what || "The request") + " took too long")),
        ms,
      );
      Promise.resolve(p).then(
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

  /* Hourly energy + battery level for one local day. Failed requests are retried after 30 s (no tight loop). */
  const RETRY_MS = 30000;
  const loadHourly = function (hass, d) {
    const g = G();
    if (g.hourlyP[d]) return g.hourlyP[d];
    const failed = g.hourlyFail[d];
    if (failed && Date.now() - failed < RETRY_MS) {
      const wait = new Promise(function (r) {
        setTimeout(r, RETRY_MS - (Date.now() - failed));
      }).then(function () {
        delete g.hourlyP[d];
        return null;
      });
      g.hourlyP[d] = wait;
      return wait;
    }
    if (!hass || !hass.callWS) return Promise.resolve(null);
    const r0 = dayRange(d);
    let HID;
    const p = loadConfig(hass)
      .then(function () {
        HID = hid();
        const ids = [].concat.apply([], Object.values(HID));
        if (!ids.length) return null;
        return within(
          hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: r0[0].toISOString(),
            end_time: r0[1].toISOString(),
            statistic_ids: ids,
            period: "hour",
            types: ["change", "mean"],
          }),
          45e3,
          "The day's statistics",
        );
      })
      .then(function (r) {
        if (!r) {
          delete g.hourlyP[d];
          return null;
        }
        const out = {};
        Object.keys(HID).forEach(function (k) {
          const type = k === "soc" ? "mean" : "change";
          out[k] = null;
          for (const id of HID[k]) {
            const rows = r && r[id];
            if (rows && rows.length) {
              const arr = new Array(24).fill(null);
              const cnt = new Array(24).fill(0);
              // Energy hours without counter jumps (see plausible below)
              (type === "mean" ? rows : plausible(rows, 1)).forEach(
                function (row) {
                  const v = row[type];
                  if (v === null || v === undefined) return;
                  const hr = new Date(row.start).getHours();
                  /* DST: an hour can occur twice – add energy, average the battery level */
                  if (arr[hr] === null) arr[hr] = v;
                  else
                    arr[hr] =
                      type === "mean"
                        ? (arr[hr] * cnt[hr] + v) / (cnt[hr] + 1)
                        : arr[hr] + v;
                  cnt[hr]++;
                },
              );
              out[k] = arr;
              break;
            }
          }
        });
        delete g.hourlyFail[d];
        g.hourly[d] = out;
        // A day not over (or only just) keeps coming: the next ask reads it again.
        if (Date.now() < r0[1].getTime() + 3600e3) delete g.hourlyP[d];
        return out;
      })
      .catch(function () {
        g.hourlyFail[d] = Date.now();
        delete g.hourlyP[d];
        return null;
      });
    g.hourlyP[d] = p;
    return p;
  };

  /* Today's hours, as loadHourly gives them, for every card that shows them:
     read again every five minutes (15 s while there is nothing), and only
     today's, so a card never shows yesterday's after midnight. A failed read
     keeps the last good hours and tries again soon. */
  const todayHours = function (hass) {
    const W = (window.__sei = window.__sei || {});
    const day = isoDay(new Date());
    if (!W.todayH || W.todayH.day !== day) {
      const kept = devGet("sei:todayHours", day);
      if (kept) W.todayH = { day, t: 0, r: kept, retry: true };
    }
    const c = W.todayH && W.todayH.day === day ? W.todayH : null;
    const due = !c || Date.now() - c.t > (c.r && !c.retry ? 300e3 : 15e3);
    if (due && !W.todayHP && hass && hass.callWS) {
      W.todayHP = loadHourly(hass, day)
        .then(function (r) {
          W.todayH = { day, t: Date.now(), r: r || (c && c.r), retry: !r };
          if (r) devSet("sei:todayHours", r, day);
        })
        .catch(function () {})
        .finally(function () {
          W.todayHP = null;
          wake();
        });
    }
    return W.todayH && W.todayH.day === day ? W.todayH.r || null : null;
  };

  /* Today's totals in kWh from the configured daily counters, as they read now,
     by the keys hid uses. A key without a daily counter, or one that has no
     number, is null. */
  const todayLive = function (states) {
    const t = (config() || {}).today || {};
    const ids = {
      solar: t.solar,
      house: t.house,
      imp: t.import,
      exp: t.export,
      bchg: t.battery_charged,
      bdis: t.battery_discharged,
    };
    const scale = { Wh: 1e-3, kWh: 1, MWh: 1e3 };
    const out = {};
    Object.keys(ids).forEach(function (k) {
      const s = ids[k] && states ? states[ids[k]] : null;
      const v = s ? parseFloat(s.state) : NaN;
      const f = s ? scale[(s.attributes || {}).unit_of_measurement] || 1 : 1;
      out[k] = isFinite(v) ? v * f : null;
    });
    return out;
  };

  /* Today's total of one counter, for every card that shows it: the daily
     counter as it reads now, or without one the hours added up, which lag up to
     an hour. Null while there is neither. */
  const todayTotals = function (hass) {
    const live = todayLive(hass && hass.states);
    const ids = hid();
    const lacking = Object.keys(live).some(function (k) {
      return live[k] === null && ids[k] && ids[k].length;
    });
    const hours = lacking ? todayHours(hass) : null;
    const total = function (k) {
      if (live[k] !== null && live[k] !== undefined) return live[k];
      const a = hours && hours[k];
      return a
        ? a.reduce(function (s, v) {
            return s + (v || 0);
          }, 0)
        : null;
    };
    return { total: total, waiting: lacking && !hours };
  };

  /* The integration's own forecast: its attributes, and the half hours of today
     and tomorrow in kW as {t, v, lo, hi}, Solcast's where it has none. The high
     end stays Solcast's: fog can lift after all. */
  const ownForecast = function (states) {
    const s = (states || {})[
      own("forecast_today", "sensor.solar_energy_insights_solar_forecast_today")
    ];
    return (s && s.attributes) || {};
  };
  const forecastSlots = function (states) {
    const E = (config() || {}).entities || {};
    const A = ownForecast(states);
    const mine = {};
    (A.half_hours || []).forEach(function (p) {
      mine[new Date(p[0]).getTime()] = +p[1] || 0;
    });
    const next =
      A.solcast_tomorrow_kwh > 0 && A.tomorrow_kwh >= 0
        ? A.tomorrow_kwh / A.solcast_tomorrow_kwh
        : 1;
    const read = function (id, valueOf) {
      const s = id && (states || {})[id];
      return ((s && s.attributes && s.attributes.detailedForecast) || []).map(
        function (p) {
          const t = new Date(p.period_start).getTime();
          const p50 = p.pv_estimate || 0;
          const v = valueOf(t, p50);
          return {
            t: t,
            v: v,
            lo: (p.pv_estimate10 ?? p50) * (p50 > 0 ? v / p50 : 1),
            hi: Math.max(p.pv_estimate90 ?? p50, v),
          };
        },
      );
    };
    return read(E.solcast_today, function (t, p50) {
      return t in mine ? mine[t] : p50;
    })
      .concat(
        read(E.solcast_tomorrow, function (t, p50) {
          return p50 * next;
        }),
      )
      .sort(function (a, b) {
        return a.t - b.t;
      });
  };

  /* Energy-dashboard solar forecast (all configured forecasts summed), cached 30 min */
  const loadFc = function (hass) {
    const g = G();
    // Today by the integration's own forecast: fcHourly puts it in
    g.ownFc = ownForecast(hass && hass.states).half_hours || g.ownFc;
    const fday = isoDay(new Date());
    if (!g.fc) {
      const kept = devGet("sei:forecast", fday);
      if (kept) g.fc = { state: "done", t: 0, hours: kept, p: null };
    }
    const f = g.fc;
    if (f && f.p && Date.now() - f.t < 30 * 60e3) return f.p;
    const p = hass
      .callWS({ type: "energy/solar_forecast" })
      .then(function (r) {
        const hours = {};
        Object.values(r || {}).forEach(function (e) {
          Object.entries((e && e.wh_hours) || {}).forEach(function (kv) {
            const ms = new Date(kv[0]).getTime();
            hours[ms] = (hours[ms] || 0) + kv[1];
          });
        });
        g.fc = {
          state: Object.keys(hours).length ? "done" : "none",
          t: Date.now(),
          hours: hours,
          p: p,
        };
        if (Object.keys(hours).length) devSet("sei:forecast", hours, fday);
        return hours;
      })
      .catch(function () {
        g.fc = { state: "none", t: Date.now(), hours: {}, p: null };
        return {};
      });
    g.fc = {
      state: "pending",
      t: Date.now(),
      hours: (f && f.hours) || {},
      p: p,
    };
    return p;
  };
  const fcHourly = function (hours, d) {
    const r0 = dayRange(d);
    const arr = new Array(24).fill(null);
    const mine = (G().ownFc || []).filter(function (p) {
      const t = new Date(p[0]).getTime();
      return t >= r0[0].getTime() && t < r0[1].getTime();
    });
    if (mine.length) {
      mine.forEach(function (p) {
        const hr = new Date(p[0]).getHours();
        arr[hr] = (arr[hr] || 0) + (+p[1] || 0) / 2;
      });
      return arr;
    }
    let any = false;
    Object.entries(hours || {}).forEach(function (kv) {
      const ms = +kv[0];
      if (ms >= r0[0].getTime() && ms < r0[1].getTime()) {
        const hr = new Date(ms).getHours();
        arr[hr] = (arr[hr] || 0) + kv[1] / 1000;
        any = true;
      }
    });
    return any ? arr : null;
  };

  /* Per-string kWh per hour for one day: { 1: [24], 2: [24], 3: [24] }, from PowerOcean's
     per-string power. The recorder's hourly mean in kW is the hour's energy in kWh; the hour
     in progress comes from the five-minute statistics. A read that fails rejects
     rather than give empty strings, so a caller keeps what it showed and asks again. */
  const stringHours = async function (hass, day, isToday, now) {
    const g = G();
    const zero = function () {
      return new Array(24).fill(0);
    };
    const cfg = await loadConfig(hass);
    const strings = (cfg && cfg.strings) || [];
    const out = {};
    strings.forEach(function (s) {
      out[s.n] = zero();
    });
    if (!strings.length) return out;
    const dayStart = new Date(day + "T00:00");
    const key =
      day +
      (isToday
        ? "@" + now.getHours() + ":" + Math.floor(now.getMinutes() / 5)
        : "");
    let c = g.strH[day];
    if (!c || c.key !== key) {
      const e = new Date(dayStart);
      e.setDate(e.getDate() + 1);
      const ids = strings.map(function (s) {
        return s.power;
      });
      const ask = function (from, to, period) {
        return within(
          hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: from.toISOString(),
            end_time: to.toISOString(),
            statistic_ids: ids,
            period: period,
            types: ["mean"],
            units: { power: "kW" },
          }),
          45e3,
          "The strings' statistics",
        );
      };
      const hourNow = new Date(now);
      hourNow.setMinutes(0, 0, 0);
      c = g.strH[day] = {
        key: key,
        p: Promise.all([
          ask(dayStart, e, "hour"),
          isToday ? ask(hourNow, now, "5minute") : Promise.resolve({}),
        ])
          .then(function (both) {
            const hours = both[0] || {},
              fine = both[1] || {},
              res = {};
            strings.forEach(function (s) {
              const a = zero();
              (hours[s.power] || []).forEach(function (x) {
                if (x.mean > 0) a[new Date(x.start).getHours()] += x.mean;
              });
              if (isToday) {
                const h = now.getHours();
                a[h] = (fine[s.power] || []).reduce(function (sum, x) {
                  return sum + (Math.max(x.mean || 0, 0) * 5) / 60;
                }, 0);
                for (let i = h + 1; i < 24; i++) a[i] = 0;
              }
              res[s.n] = a.map(function (x) {
                return Math.round(x * 100) / 100;
              });
            });
            return res;
          })
          .catch(function () {
            delete g.strH[day];
            return null;
          }),
      };
    }
    const v = await c.p;
    if (!v) throw new Error("The strings' hours could not be read");
    return v;
  };

  /* A counter that comes back after reporting 0 (or appears for the first time)
     makes the recorder count its whole total as one period. As in
     core/nights.py plausible(): changes above both 25 kWh an hour and ten times
     the counter's typical change are dropped. rows: [{ start, change }]; hours:
     the length of one row in hours. */
  const JUMP_FLOOR_KWH = 25,
    JUMP_FACTOR = 10;
  const plausible = function (rows, hours) {
    const ok = (rows || []).filter(function (r) {
      return r.change !== null && r.change !== undefined && r.change >= 0;
    });
    const pos = ok
      .map(function (r) {
        return r.change;
      })
      .filter(function (v) {
        return v > 0;
      })
      .sort(function (a, b) {
        return a - b;
      });
    const typical = pos.length ? pos[Math.floor(pos.length / 2)] : 0;
    const limit = Math.max(
      JUMP_FLOOR_KWH * (hours || 1),
      JUMP_FACTOR * typical,
    );
    return ok.filter(function (r) {
      return r.change <= limit;
    });
  };

  /* ── Day totals for a whole month: { 'YYYY-MM-DD': { y, h, i, e } } ─────────────
     y solar · h house · i bought · e exported (kWh), for the days with
     statistics: the same day rows as the period cards (SolarPeriod), read once
     for both, with counter jumps dropped. */
  const isoDay = function (d) {
    const p = function (n) {
      return String(n).padStart(2, "0");
    };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  };
  /* A date without a time ("2026-11-02", or a month "2026-11") is midnight
     here: parsed as it is, it is midnight in UTC, the day before west of it. */
  const localDate = function (s) {
    const t = String(s || "");
    if (/^\d{4}-\d{2}$/.test(t)) return new Date(t + "-01T00:00");
    return new Date(/^\d{4}-\d{2}-\d{2}$/.test(t) ? t + "T00:00" : t);
  };
  const DAY_KEYS = ["y", "h", "i", "e"];
  const monthRange = function (y, m) {
    return [isoDay(new Date(y, m, 1)), isoDay(new Date(y, m + 1, 1))];
  };
  const dayTotals = function (rows) {
    const out = {};
    Object.keys(rows || {}).forEach(function (d) {
      const o = {};
      DAY_KEYS.forEach(function (k) {
        if (typeof rows[d][k] === "number") o[k] = rows[d][k];
      });
      if (Object.keys(o).length) out[d] = o;
    });
    return out;
  };
  const monthDays = function (hass, y, m) {
    const P = window.SolarPeriod;
    if (!P) return Promise.resolve({});
    const r = monthRange(y, m);
    return P.daysAsync(hass, r[0], r[1])
      .then(dayTotals)
      .catch(function () {
        return {};
      });
  };
  /* Synchronous view for button-card: the month's days, or null while they
     load; onLoad is called once they have arrived, so the card can redraw. */
  const monthDaysSync = function (hass, y, m, onLoad) {
    const P = window.SolarPeriod;
    if (!P) return null;
    const r = monthRange(y, m);
    const waiter = {
      requestUpdate: function () {
        if (onLoad) {
          try {
            onLoad();
          } catch (x) {}
        }
      },
    };
    const rows = P.daysSync(hass, r[0], r[1], waiter);
    return rows ? dayTotals(rows) : null;
  };

  /* Tap handlers used from inline onclick="" in button-card HTML */
  const pickDay = function (d) {
    const ha = document.querySelector("home-assistant"),
      h = ha && ha.hass;
    const SP = window.SolarPeriod;
    if (h)
      h.callService("date", "set_value", {
        entity_id: SP
          ? SP.DAY_ENTITY
          : "date.solar_energy_insights_history_day",
        date: d,
      });
  };
  const setCalMode = function (el, mode) {
    const g = G();
    g.calMode = mode;
    try {
      window.localStorage.setItem("solarDash.calMode", mode);
    } catch (x) {}
    const host = el && el.getRootNode && el.getRootNode().host;
    if (host && host.requestUpdate) {
      try {
        host.requestUpdate("_config");
      } catch (x) {}
    }
  };
  const calMode = function () {
    const g = G();
    if (!g.calMode) {
      try {
        g.calMode = window.localStorage.getItem("solarDash.calMode") || "y";
      } catch (x) {
        g.calMode = "y";
      }
    }
    return g.calMode;
  };

  /* ── Jump to a card on the current page ─────────────────────────────────────────────
     Target cards carry an invisible marker: <a data-solar-jump="battery"></a>. Cards live in
     nested shadow roots, so the search walks them. Fallback: a heading card with that text. */
  const deepFind = function (pred) {
    const stack = [document];
    while (stack.length) {
      const root = stack.pop();
      const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        if (pred(e)) return e;
        if (e.shadowRoot) stack.push(e.shadowRoot);
      }
    }
    return null;
  };
  const JUMP_HEADINGS = {
    forecast: "Forecast",
    today: "Solar today",
    battery: "Battery",
  };
  const jump = function (key) {
    // Tell the page first: a card with views opens the one the row is about.
    try {
      if (window.dispatchEvent && typeof CustomEvent === "function")
        window.dispatchEvent(new CustomEvent("sei-jump", { detail: { key } }));
    } catch (x) {}
    let el = deepFind(function (e) {
      return e.getAttribute && e.getAttribute("data-solar-jump") === key;
    });
    if (!el && JUMP_HEADINGS[key])
      el = deepFind(function (e) {
        return (
          e.tagName === "HUI-HEADING-CARD" &&
          e.shadowRoot &&
          (e.shadowRoot.textContent || "")
            .trim()
            .indexOf(JUMP_HEADINGS[key]) === 0
        );
      });
    if (!el) return;
    el.style.scrollMarginTop = "96px"; // clear the app header
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    const card =
      (el.closest && el.closest("ha-card")) ||
      (el.shadowRoot && el.shadowRoot.querySelector("ha-card"));
    if (card) {
      // brief outline so you see where you landed
      const prev = card.style.boxShadow,
        prevT = card.style.transition;
      card.style.transition = "box-shadow .25s ease";
      setTimeout(function () {
        card.style.boxShadow = "0 0 0 2px #f5b83d";
      }, 350);
      setTimeout(function () {
        card.style.boxShadow = prev;
        setTimeout(function () {
          card.style.transition = prevT;
        }, 300);
      }, 1700);
    }
  };
  const jumpMark = function (key) {
    return (
      '<a data-solar-jump="' +
      key +
      '" style="display:block;height:0;overflow:hidden"></a>'
    );
  };

  /* A small scene for the bottom edge of a card: a hill, a house, the sun or the
     moon, drawn in shades of the card's own tint. Kinds: day, dusk, night, morning,
     home, money, trophy, battery and climate. */
  const TINTS = {
    day: "#2a2614",
    dusk: "#2a2130",
    night: "#161c2e",
    morning: "#1d2733",
    home: "#232036",
    money: "#1d2a21",
    trophy: "#2a2412",
    battery: "#18272a",
    climate: "#10232e",
  };
  const tint = function (kind) {
    return TINTS[kind] || TINTS.night;
  };
  // A hex colour mixed with black (f < 1) or white (f > 1).
  const shade = function (hex, f) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const mix = function (c) {
      const v = f <= 1 ? c * f : c + (255 - c) * (f - 1);
      return Math.max(0, Math.min(255, Math.round(v)));
    };
    return (
      "#" +
      [n >> 16, (n >> 8) & 255, n & 255]
        .map(function (c) {
          return mix(c).toString(16).padStart(2, "0");
        })
        .join("")
    );
  };
  const SUN = "#f5b83d";
  const scene = function (kind, opts) {
    const o = opts || {};
    const t = o.tint || tint(kind);
    const ground = shade(t, 0.7),
      far = shade(t, 0.85),
      dark = shade(t, 0.55),
      light = shade(t, 1.35),
      h = o.height || 64;
    const hill =
      `<path d="M0 50 Q100 34 210 48 T400 44 V70 H0Z" fill="${far}"/>` +
      `<path d="M0 58 Q130 46 260 58 T400 54 V70 H0Z" fill="${ground}"/>`;
    const house = function (x, lit) {
      return (
        `<path d="M${x} 58 V42 L${x + 24} 28 L${
          x + 48
        } 42 V58Z" fill="${dark}"/>` +
        `<path d="M${x + 8} 42 L${x + 24} 33 L${x + 40} 42Z" fill="#3b5b9a"/>` +
        `<rect x="${
          x + 18
        }" y="46" width="10" height="8" fill="${SUN}" opacity="${
          lit ? 1 : 0.35
        }"/>`
      );
    };
    const stars = [
      [60, 16],
      [150, 30],
      [230, 12],
      [280, 34],
    ]
      .map(function (p) {
        return `<circle cx="${p[0]}" cy="${p[1]}" r="1.3" fill="${light}"/>`;
      })
      .join("");
    const cloud = function (x, y, w) {
      return `<rect x="${x}" y="${y}" width="${w}" height="${Math.round(
        w / 4,
      )}" rx="${Math.round(w / 8)}" fill="${light}" opacity=".45"/>`;
    };
    const ART = {
      day: `<circle cx="330" cy="22" r="14" fill="${SUN}" opacity=".6"/>${hill}${house(
        60,
        false,
      )}`,
      dusk: `<circle cx="330" cy="66" r="20" fill="${SUN}" opacity=".45"/>${hill}${house(
        60,
        true,
      )}`,
      night: `${stars}<circle cx="320" cy="24" r="12" fill="#e5e7eb" opacity=".8"/><circle cx="326" cy="20" r="11" fill="${t}"/>${hill}`,
      morning: `<circle cx="90" cy="52" r="18" fill="${SUN}" opacity=".5"/>${cloud(
        60,
        26,
        90,
      )}${cloud(250, 16, 70)}${hill}`,
      home: `${cloud(250, 10, 90)}${cloud(40, 16, 50)}${hill}${house(
        200,
        true,
      )}<path d="M300 58 L310 38 L320 58Z" fill="${dark}"/>`,
      money: `${hill}${[0, 1, 2, 3]
        .map(function (k) {
          return `<ellipse cx="${k < 3 ? 300 : 326}" cy="${
            54 - (k < 3 ? k : 0) * 5
          }" rx="16" ry="4" fill="${SUN}" opacity=".85"/>`;
        })
        .join("")}`,
      trophy: `${hill}<path d="M292 18 h24 v8 a12 12 0 0 1 -24 0Z" fill="${SUN}" opacity=".85"/><path d="M304 38 v8 M296 50 h16" stroke="${SUN}" stroke-width="3" fill="none"/>`,
      battery: `${hill}<rect x="296" y="26" width="40" height="22" rx="4" fill="none" stroke="${light}" stroke-width="2"/><rect x="336" y="32" width="4" height="10" rx="1" fill="${light}"/><rect x="300" y="30" width="18" height="14" rx="2" fill="#8be36a" opacity=".8"/>`,
      climate: `${stars}${hill}${house(
        140,
        true,
      )}<rect x="176" y="46" width="8" height="8" fill="${SUN}" opacity=".5"/>`,
    };
    return `<svg viewBox="0 0 400 70" preserveAspectRatio="xMidYMax slice" aria-hidden="true" style="display:block;width:100%;height:${h}px">${
      ART[kind] || ART.night
    }</svg>`;
  };

  /* Shared helpers for the cards: colours, reading states, small pieces of HTML,
     and a WebSocket cache shared by every card (re-rendered when data arrives). */
  /* Errors in words: the frontend's connection errors arrive as bare codes. */
  const RETRY_FIRST_S = 5;
  const CONNECTION = {
    1: "Home Assistant cannot be reached",
    2: "the login has expired",
    3: "the connection to Home Assistant was lost",
  };
  const readable = (e) => {
    const code = typeof e === "number" ? e : e?.code;
    if (CONNECTION[code]) return CONNECTION[code] + "; retrying";
    return String(e?.message || e);
  };
  const watchConnection = (hass) => {
    const conn = hass && hass.connection;
    if (!conn || conn.__seiWatched || !conn.addEventListener) return;
    conn.__seiWatched = true;
    conn.addEventListener("ready", () => {
      // Back online: ask again at once for what failed or never answered,
      // and for the settings.
      const W = window.__sei || {};
      Object.keys(W).forEach((k) => {
        if (W[k] && (W[k].error || W[k].pending))
          W[k] = { ...W[k], t: 0, pending: false };
      });
      G().cfgT = 0;
      wake();
    });
  };
  const ui = (el, hass, states) => {
    const W = (window.__sei = window.__sei || {});
    const C = {
      text: "var(--primary-text-color, #fff)",
      muted: "var(--secondary-text-color, #8e8e93)",
      faint: "var(--disabled-text-color, #636366)",
      track: "var(--sei-track, var(--divider-color, #2c2c2e))",
      typical: "var(--sei-info, var(--sei-info-auto, #5ac8fa))",
      heavy: "var(--sei-warn, var(--sei-warn-auto, #ffb74d))",
      ok: "var(--sei-good, var(--sei-good-auto, #8be36a))",
      bad: "var(--sei-bad, var(--sei-bad-auto, #ff8a80))",
    };
    const st = (id) => states[id];
    const val = (id) => {
      const s = st(id);
      return !s || ["unknown", "unavailable", ""].includes(s.state)
        ? null
        : s.state;
    };
    const attr = (id, a) => st(id)?.attributes?.[a];
    const num = (v) =>
      v === null || v === undefined || v === "" || isNaN(+v) ? null : +v;
    const hm = (d) => (d ? new Date(d).toTimeString().slice(0, 5) : "–");
    const kwh = (v) => (num(v) === null ? "–" : num(v).toFixed(1) + " kWh");
    const sub = (t) =>
      `<div style="font-size:11px;color:${C.muted};margin-top:8px;white-space:normal;line-height:1.4">${t}</div>`;
    const head = (
      icon,
      title,
      right,
    ) => `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <div style="display:flex;align-items:center;gap:8px;font-size:15px;color:${
        C.text
      }"><ha-icon icon="${icon}" style="--mdc-icon-size:18px;color:${
        C.muted
      }"></ha-icon>${title}</div>
      <div style="font-size:12px;color:${C.muted}">${right || ""}</div></div>`;
    const pill = (text, color) =>
      `<span style="font-size:12px;padding:2px 10px;border-radius:10px;background:${color}22;color:${color}">${text}</span>`;
    if (el && el.requestUpdate) (W.cards = W.cards || new Set()).add(el);
    // A failed request keeps the last good answer, so tiles show slightly older
    // data instead of an error while it retries.
    const ws = (key, type, maxAgeS, params) => {
      const keptAs =
        "sei:ws:" + type + (params ? ":" + JSON.stringify(params) : "");
      if (!W[key]) {
        const kept = devGet(keptAs);
        if (kept !== undefined) W[key] = { t: 0, data: kept };
      }
      const c = W[key];
      const due =
        !c ||
        (!c.pending &&
          Date.now() - c.t > (c.error ? c.retryS : maxAgeS) * 1000);
      if (due && hass?.callWS) {
        W[key] = { ...(c || {}), t: Date.now(), pending: true };
        watchConnection(hass);
        within(hass.callWS({ type, ...(params || {}) }), 30e3)
          .then((d) => {
            W[key] = { t: Date.now(), data: d };
            devSet(keptAs, d);
          })
          .catch((e) => {
            const before = W[key] || {};
            const retryS = Math.min(
              before.error ? before.retryS * 2 : RETRY_FIRST_S,
              maxAgeS,
            );
            W[key] = {
              ...before,
              pending: false,
              t: Date.now(),
              error: readable(e),
              retryS,
            };
            setTimeout(() => wake(), retryS * 1000 + 50);
          })
          .finally(() => wake());
      }
      return W[key]?.data;
    };
    if (hass) loadConfig(hass);
    const waiting = (key, what) =>
      `<div style="font-size:12px;color:${C.muted}">${
        W[key]?.error
          ? "Could not read " + what + ": " + W[key].error
          : "Reading " + what + "…"
      }</div>`;
    return { W, C, st, val, attr, num, hm, kwh, sub, head, pill, ws, waiting };
  };

  window.SolarDash = {
    version: 14,
    ui,
    config,
    loadConfig,
    own,
    stringKwp,
    dayRange,
    loadHourly,
    todayHours,
    todayLive,
    todayTotals,
    ownForecast,
    forecastSlots,
    devGet,
    devSet,
    within,
    loadFc,
    fcHourly,
    stringHours,
    isoDay,
    monthDays,
    monthDaysSync,
    plausible,
    pickDay,
    setCalMode,
    calMode,
    jump,
    jumpMark,
    scene,
    tint,
    shade,
    get PFX() {
      return prefix();
    },
    get HID() {
      return hid();
    },
    get START() {
      return start();
    },
  };
  /* Ask for the settings straight away with the frontend's own connection, when there is one. */
  try {
    const ha = document.querySelector("home-assistant");
    if (ha && ha.hass) loadConfig(ha.hass);
  } catch (x) {}

  /* Real cards rather than button-card templates: taps and redraws work the ordinary way. */
  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );
  // To another page of the dashboard, as a tap on a tile does.
  const goTo = (path) => {
    if (!path || !window.history) return;
    window.history.pushState(null, "", path);
    window.dispatchEvent(
      new CustomEvent("location-changed", { detail: { replace: false } }),
    );
  };
  const CARD_STYLE =
    "display:block;background:var(--ha-card-background, var(--card-background-color, #1c1c1e));border-radius:18px;border:none;box-shadow:none;" +
    "padding:18px 20px 20px;color:var(--primary-text-color, #e5e5e7);text-align:left;white-space:nowrap;" +
    "font-family:var(--ha-font-family-body, Roboto, sans-serif);font-size:14px;line-height:1.4";
  // Status colours chosen for the theme: pastels read well on dark, deeper tones on
  // light. A --sei-good (and so on) set in a theme overrides both.
  const TONES = {
    dark: { good: "#8be36a", warn: "#ffb74d", bad: "#ff8a80", info: "#9ad7e6" },
    light: {
      good: "#2e7d32",
      warn: "#e65100",
      bad: "#c62828",
      info: "#0277bd",
    },
  };
  const toneDefaults = (hass) => {
    const set = hass?.themes?.darkMode === false ? TONES.light : TONES.dark;
    return Object.entries(set)
      .map(([tone, colour]) => `--sei-${tone}-auto:${colour}`)
      .join(";");
  };
  // SVG presentation attributes don't take var(): theme colours go into a style.
  // A self-closing tag keeps its slash: without it the browser nests every later
  // shape inside this one, and SVG draws nothing nested in a rect or a line.
  const svgColours = (html) =>
    html.replace(
      /<(rect|line|path|circle|text|polyline|polygon)\b([^>]*?)(\/?)>/g,
      (tag, name, attrs, close) => {
        const moved = [];
        const rest = attrs.replace(
          /\s(fill|stroke)="((?:var|color-mix)\([^"]*)"/g,
          (_, prop, value) => {
            moved.push(`${prop}:${value}`);
            return "";
          },
        );
        return moved.length
          ? `<${name}${rest} style="${moved.join(";")}"${close}>`
          : tag;
      },
    );
  // The card's own appliances, else those added under the integration.
  const cardAppliances = (el) => {
    const own = (el._config || {}).appliances;
    return own && own.length ? own : (config() || {}).appliances || [];
  };
  const APPLIANCES = {
    name: "appliances",
    selector: {
      object: {
        multiple: true,
        label_field: "name",
        fields: {
          name: { label: "Name", required: true, selector: { text: {} } },
          icon: { label: "Icon", selector: { icon: {} } },
          // Sliders, not boxes: some phone keypads can't type a decimal point.
          kwh: {
            label: "Typical energy per run",
            selector: {
              number: {
                min: 0.1,
                max: 10,
                step: 0.1,
                mode: "slider",
                unit_of_measurement: "kWh",
              },
            },
          },
          hours: {
            label: "Typical duration",
            selector: {
              number: {
                min: 0.5,
                max: 8,
                step: 0.5,
                mode: "slider",
                unit_of_measurement: "h",
              },
            },
          },
          energy_per_run: {
            label: "Sensor that learns energy per run",
            selector: { entity: { domain: "sensor" } },
          },
        },
      },
    },
  };
  const RUNNING = {
    name: "running",
    selector: {
      object: {
        fields: {
          entity: { label: "Entity", selector: { entity: {} } },
          state: { label: "State while running", selector: { text: {} } },
          name: { label: "Name", selector: { text: {} } },
        },
      },
    },
  };
  const choose = (options) => ({
    select: {
      multiple: true,
      options: options.map(([value, label]) => ({ value, label })),
    },
  });
  const NOW_ROWS = [
    ["battery", "Battery"],
    ["tonight", "Tonight"],
    ["next_day", "Today or tomorrow"],
    ["loads", "Heavy loads"],
    ["surplus", "Surplus"],
    ["last_night", "Last night"],
  ];
  const CHECKPOINTS = [
    ["18:00", "18:00 for tomorrow"],
    ["21:00", "21:00 for tomorrow"],
    ["06:00", "06:00 for today"],
    ["12:00", "12:00 for the afternoon"],
  ];
  const SECTIONS = [
    ["this_season", "This season"],
    ["within_reach", "Within reach"],
    ["any_time", "Any time"],
    ["later", "Later"],
    ["complete", "Complete"],
  ];
  // Where a recap's slides lead for the details, as set in its editor.
  const RECAP_PAGES = [
    ["page_solar", "“Details” on battery and tips opens"],
    ["page_history", "“Details” on energy and money opens"],
    ["page_forecast", "“Details” on the forecast opens"],
    ["page_health", "“Details” on the roof opens"],
    ["page_achievements", "“Details” on badges and streaks opens"],
  ];
  const FORMS = {
    now: {
      schema: [
        { name: "rows", selector: choose(NOW_ROWS) },
        { name: "header", selector: { boolean: {} } },
        {
          name: "tap",
          selector: {
            select: {
              mode: "dropdown",
              options: [
                { value: "jump", label: "Jump to the card that explains it" },
                { value: "none", label: "Nothing" },
              ],
            },
          },
        },
      ],
      labels: {
        rows: "Rows",
        header: "Show the time and today's own power",
        tap: "Tapping a row",
      },
      stub: { rows: NOW_ROWS.map(([k]) => k), header: true, tap: "jump" },
    },
    untilSunrise: {
      schema: [
        {
          name: "columns",
          selector: choose([
            ["typical", "Typical night"],
            ["heavy", "Heavy night"],
          ]),
        },
        { name: "chart", selector: { boolean: {} } },
        { name: "footnotes", selector: { boolean: {} } },
        APPLIANCES,
        RUNNING,
      ],
      labels: {
        columns: "Columns",
        chart: "Show the recent nights as a chart",
        footnotes: "Show the notes underneath",
        appliances: "Appliances you might start",
        running: "An appliance that may already be running",
      },
      stub: {
        columns: ["typical", "heavy"],
        chart: true,
        footnotes: true,
        appliances: [],
      },
    },
    bestTime: {
      schema: [{ name: "chart", selector: { boolean: {} } }, APPLIANCES],
      labels: {
        chart: "Show the chart of spare sun",
        appliances: "Appliances",
      },
      stub: { chart: true, appliances: [] },
    },
    appliances: {
      schema: [
        {
          name: "view",
          selector: {
            select: {
              mode: "dropdown",
              options: [
                {
                  value: "auto",
                  label: "Today while the sun is up, then tonight",
                },
                { value: "today", label: "Today" },
                { value: "tonight", label: "Tonight" },
              ],
            },
          },
        },
        { name: "chart", selector: { boolean: {} } },
        {
          name: "columns",
          selector: choose([
            ["typical", "Typical night"],
            ["heavy", "Heavy night"],
          ]),
        },
        { name: "footnotes", selector: { boolean: {} } },
        APPLIANCES,
        RUNNING,
      ],
      labels: {
        view: "Opens on",
        chart: "Today: show the chart of spare sun",
        columns: "Tonight: columns",
        footnotes: "Tonight: show the notes underneath",
        appliances: "Appliances",
        running: "An appliance that may already be running",
      },
      stub: {
        view: "auto",
        chart: true,
        columns: ["typical", "heavy"],
        footnotes: true,
        appliances: [],
      },
    },
    forecastTrust: {
      schema: [
        { name: "checkpoints", selector: choose(CHECKPOINTS) },
        { name: "correction", selector: { boolean: {} } },
        { name: "footnotes", selector: { boolean: {} } },
      ],
      labels: {
        checkpoints: "Checkpoints",
        correction: "Show what was learned about Solcast on your roof",
        footnotes: "Show the notes underneath",
      },
      stub: {
        checkpoints: CHECKPOINTS.map(([k]) => k),
        correction: true,
        footnotes: true,
      },
    },
    level: {
      schema: [
        { name: "quest", selector: { boolean: {} } },
        { name: "recap", selector: { boolean: {} } },
      ],
      labels: {
        quest: "Show the quest",
        recap: "Show yesterday and last week",
      },
      stub: { quest: true, recap: true },
    },
    moments: {
      schema: [
        {
          name: "hours",
          selector: {
            number: { min: 1, max: 48, step: 1, unit_of_measurement: "h" },
          },
        },
        { name: "max", selector: { number: { min: 1, max: 10, step: 1 } } },
        { name: "navigation_path", selector: { text: {} } },
      ],
      labels: {
        hours: "Show each for",
        max: "At most, before “+ more”",
        navigation_path: "Tap opens",
      },
      stub: { hours: 24, max: 3 },
    },
    recap: {
      schema: [
        {
          name: "show",
          selector: {
            select: {
              mode: "dropdown",
              options: [
                { value: "newest", label: "The newest month or year" },
                { value: "year", label: "This year so far" },
                { value: "month", label: "This month so far" },
              ],
            },
          },
        },
        { name: "archive", selector: { boolean: {} } },
        ...RECAP_PAGES.map(([name]) => ({
          name,
          selector: { text: {} },
        })),
      ],
      labels: {
        show: "Opens with",
        archive: "Show earlier recaps under it",
        ...Object.fromEntries(RECAP_PAGES),
      },
      stub: { show: "newest", archive: true },
    },
    newRecap: {
      schema: [
        { name: "navigation_path", selector: { text: {} } },
        {
          name: "days",
          selector: {
            number: { min: 1, max: 14, step: 1, unit_of_measurement: "days" },
          },
        },
        { name: "weeks", selector: { boolean: {} } },
      ],
      labels: {
        navigation_path:
          "The page with the Solar recap card, such as /my-dashboard/recap",
        days: "Show each for",
        weeks: "Show last week's too",
      },
      stub: { days: 4, weeks: true },
    },
    roof: {
      schema: [
        { name: "strings", selector: { boolean: {} } },
        { name: "only_trouble", selector: { boolean: {} } },
      ],
      labels: {
        strings: "Show each string",
        only_trouble: "Hide it while all is well",
      },
      stub: { strings: true, only_trouble: false },
    },
    records: {
      schema: [{ name: "year_ago", selector: { boolean: {} } }],
      labels: { year_ago: "The last week against a year ago" },
      stub: { year_ago: true },
    },
    badges: {
      schema: [{ name: "sections", selector: choose(SECTIONS) }],
      labels: { sections: "Sections" },
      stub: { sections: SECTIONS.map(([k]) => k) },
    },
    scenarioLab: {
      schema: [
        {
          name: "extra_battery_kwh",
          selector: {
            number: { min: 0, max: 30, step: 0.5, unit_of_measurement: "kWh" },
          },
        },
        {
          name: "heat_loss_w_per_k",
          selector: {
            number: { min: 0, max: 600, step: 5, unit_of_measurement: "W/K" },
          },
        },
        {
          name: "heating_limit_c",
          selector: {
            number: { min: 8, max: 18, step: 0.5, unit_of_measurement: "°C" },
          },
        },
        {
          name: "hot_water_kwh_per_day",
          selector: {
            number: { min: 0, max: 20, step: 0.5, unit_of_measurement: "kWh" },
          },
        },
        {
          name: "design_flow_c",
          selector: {
            number: { min: 30, max: 70, step: 1, unit_of_measurement: "°C" },
          },
        },
        {
          name: "design_outdoor_c",
          selector: {
            number: { min: -25, max: 0, step: 1, unit_of_measurement: "°C" },
          },
        },
        {
          name: "heat_pump_kw",
          selector: {
            number: { min: 0, max: 16, step: 0.5, unit_of_measurement: "kW" },
          },
        },
        {
          name: "rated_cop",
          selector: { number: { min: 0, max: 6, step: 0.1, mode: "box" } },
        },
        { name: "hot_water_at_noon", selector: { boolean: {} } },
        {
          name: "gas_price",
          selector: { number: { min: 0, max: 1, step: 0.001, mode: "box" } },
        },
        {
          name: "gas_standing_charge",
          selector: { number: { min: 0, max: 1000, step: 1, mode: "box" } },
        },
        {
          name: "battery_price_per_kwh",
          selector: { number: { min: 0, max: 2000, step: 10, mode: "box" } },
        },
        { name: "battery_curve", selector: { boolean: {} } },
      ],
      labels: {
        extra_battery_kwh: "Extra battery to start from",
        heat_loss_w_per_k: "Heat loss to start from (0: no heat pump)",
        heating_limit_c: "Heating limit",
        hot_water_kwh_per_day: "Hot water heat per day",
        design_flow_c: "Flow temperature on the coldest day",
        design_outdoor_c: "The coldest day the heating is designed for",
        heat_pump_kw: "Heat pump size (0: always enough)",
        rated_cop: "Heat pump COP at A2/W35 (0: an average one)",
        hot_water_at_noon: "Heat the hot water in the sunniest hours",
        gas_price: "Gas price per kWh, to compare with",
        gas_standing_charge: "Gas standing charge a year, saved without gas",
        battery_price_per_kwh: "Battery price per kWh, for the payback",
        battery_curve: "Show the saving for each battery size",
      },
      stub: { extra_battery_kwh: 5, heat_loss_w_per_k: 0 },
    },
  };

  const defineCard = (tag, name, description, render, form, style) => {
    if (!window.customElements || customElements.get(tag)) return;
    class Card extends HTMLElement {
      setConfig(config) {
        this._config = config || {};
      }
      set hass(hass) {
        this._hass = hass;
        this.requestUpdate();
      }
      get hass() {
        return this._hass;
      }
      // Back on the page: drawn again, which also signs it up for data again.
      connectedCallback() {
        if (this._hass) this.requestUpdate();
      }
      // Off the page: nothing keeps it awake.
      disconnectedCallback() {
        clearTimeout(this.__momT);
      }
      // Also how the shared helpers ask for a redraw when data arrives.
      requestUpdate() {
        if (this._queued) return;
        this._queued = true;
        Promise.resolve().then(() => {
          this._queued = false;
          this._render();
        });
      }
      getCardSize() {
        return 4;
      }
      getGridOptions() {
        return { columns: 12, min_columns: 6 };
      }
      _render() {
        if (!this._hass) return;
        if (!this.shadowRoot) this.attachShadow({ mode: "open" });
        let body;
        try {
          body = render.call(this, this._hass.states, this._hass);
        } catch (e) {
          body = `<div style="font-size:12px;color:var(--sei-bad, var(--sei-bad-auto, #ff8a80));white-space:normal">${String(
            (e && e.message) || e,
          )}</div>`;
        }
        // A card with nothing to show (null) hides, and the dashboard closes its gap.
        const hide = body === null;
        if (hide !== !!this.hidden) {
          this.hidden = hide;
          if (this.dispatchEvent && typeof Event === "function")
            this.dispatchEvent(
              new Event("card-visibility-changed", {
                bubbles: true,
                composed: true,
              }),
            );
        }
        if (hide) {
          if (this._drawn !== null) this.shadowRoot.innerHTML = "";
          this._drawn = null;
          return;
        }
        body = svgColours(body);
        if (body === this._drawn) return;
        this._drawn = body;
        // Any card can sit on a tinted tile with a scene along its bottom edge.
        const c = this._config || {};
        const look = c.scene
          ? `background:${
              c.tint || tint(c.scene)
            };padding-bottom:0;overflow:hidden`
          : c.tint
            ? `background:${c.tint}`
            : "";
        const art = c.scene
          ? `<div style="margin:12px -20px 0;line-height:0">${scene(c.scene, {
              tint: c.tint,
            })}</div>`
          : "";
        this.shadowRoot.innerHTML = `<ha-card style="${CARD_STYLE};${
          style || ""
        };${look};${toneDefaults(this._hass)}">${body}${art}</ha-card>`;
      }
    }
    if (form) {
      Card.getConfigForm = () => ({
        schema: form.schema,
        computeLabel: (field) => form.labels[field.name],
      });
      Card.getStubConfig = () => structuredClone(form.stub);
    }
    customElements.define(tag, Card);
    (window.customCards = window.customCards || []).push({
      type: tag,
      name,
      description,
      // The card picker draws each card with your own data.
      preview: true,
    });
  };

  // What every achievement card shares: the trophy room, its colours and bars.
  const achUi = (el, hass, states) => {
    const base = window.SolarDash.ui(el, hass, states);
    const { W, sub, ws, waiting } = base;
    const a = ws("ach", "solar_energy_insights/achievements", 300);
    const off = W.ach?.error && /disabled|off/i.test(W.ach.error);
    const bar = (pct, color, h = 6) =>
      `<div style="height:${h}px;background:var(--sei-track, var(--divider-color, #2c2c2e));border-radius:${
        h / 2
      }px;overflow:hidden"><div style="width:${Math.max(
        0,
        Math.min(pct, 100),
      )}%;height:100%;background:${color};border-radius:${
        h / 2
      }px"></div></div>`;
    const dmy = (d) =>
      d
        ? localDate(d).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "2-digit",
          })
        : "";
    const notReady = () =>
      off
        ? sub(
            "Achievements are off: switch them on in the Solar Energy Insights options.",
          )
        : waiting("ach", "the trophy room");
    return {
      ...base,
      a,
      off,
      TIER: ACH_TIER,
      RANK: ACH_RANK,
      bar,
      dmy,
      notReady,
    };
  };
  const ACH_TIER = [
    ["#cd7f32", "Bronze"],
    ["#c0c0c8", "Silver"],
    ["#f5b83d", "Gold"],
  ];
  const ACH_RANK = {
    Bronze: ["#cd7f32", "mdi:shield-outline"],
    Silver: ["#c0c0c8", "mdi:shield-half-full"],
    Gold: ["#f5b83d", "mdi:shield-star"],
    Platinum: [
      "var(--sei-info, var(--sei-info-auto, #9ad7e6))",
      "mdi:shield-crown",
    ],
    Diamond: ["#b9f2ff", "mdi:diamond-stone"],
  };

  defineCard(
    "solar-energy-insights-level",
    "Solar level",
    "Your level, rank, today's score and quest.",
    function (states, hass) {
      const el = this;
      const { W, C, num, sub, head, a, TIER, RANK, bar, dmy, notReady } = achUi(
        this,
        hass,
        states,
      );

      // The open quest leads: it is what's closest to happening.
      if (!a) return notReady();
      const L = a.level,
        R = a.rank,
        [rc, ricon] = RANK[R.name] || RANK.Bronze;
      const PARTS = [
        [
          "self_sufficiency",
          "Self-sufficiency",
          40,
          "var(--sei-good, var(--sei-good-auto, #8be36a))",
        ],
        ["kept_at_home", "Solar kept at home", 30, "#f5b83d"],
        ["battery_used", "Battery put to work", 15, "#4c7cf3"],
        ["performance", "Against the forecast", 15, "#b07cf0"],
      ];
      const parts = a.today.parts || {};
      const shown = PARTS.filter(([k]) => parts[k] !== undefined);
      const total = shown.reduce((s, [, , w]) => s + w, 0) || 1;
      const rows = shown
        .map(([k, label, w, c]) => {
          const pts = Math.round((parts[k] * w * 100) / total);
          return `<div style="margin-top:9px"><div style="display:flex;justify-content:space-between;font-size:12px">
    <span style="color:var(--secondary-text-color, #c7c7cc)">${label}</span><span style="color:var(--primary-text-color, #fff)">${pts}<span style="color:var(--disabled-text-color, #636366)"> / ${Math.round(
      (w * 100) / total,
    )}</span></span></div>
    <div style="margin-top:4px">${bar(parts[k] * 100, c)}</div></div>`;
        })
        .join("");
      const open = [...(a.quests || [])]
        .reverse()
        .find((q) => q.result === null || q.result === undefined);
      const last = [...(a.quests || [])]
        .reverse()
        .find((q) => q.result === true || q.result === false);
      // Quests follow how you do: each met one aims a step higher, each missed one a step lower.
      const QL = a.quest_level;
      const questPips =
        QL && QL.max
          ? `<span title="Quest level ${QL.level} of ${
              QL.max
            }: met quests make the next ones harder, missed ones easier" style="margin-right:8px;letter-spacing:1px;opacity:0.9">${Array.from(
              { length: QL.max },
              (_, k) => (k < QL.level ? "●" : "○"),
            ).join("")} <span style="letter-spacing:0">level ${QL.level} of ${
              QL.max
            }</span></span>`
          : "";
      const quest = open
        ? `<div style="background:color-mix(in srgb, var(--sei-good, var(--sei-good-auto, #8be36a)) 12%, transparent);border-radius:12px;padding:10px 12px;margin:12px 0 4px">
    <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--sei-good, var(--sei-good-auto, #8be36a))">
      <span><ha-icon icon="mdi:flag-variant-outline" style="--mdc-icon-size:14px"></ha-icon> ${
        open.kind === "grid_free_nights"
          ? "This week"
          : open.kind === "grid_free_night"
            ? "Tonight"
            : "Quest for " +
              localDate(open.day).toLocaleDateString("en-GB", {
                weekday: "long",
              })
      }</span>
      <span style="white-space:nowrap">${questPips}<span style="font-weight:500">+${
        open.reward
      } XP</span></span></div>
    <div style="font-size:15px;color:var(--primary-text-color, #fff);font-weight:500;margin-top:4px;white-space:normal">${
      open.title
    }</div>${
      open.hint
        ? `<div style="font-size:12px;color:var(--sei-good, var(--sei-good-auto, #8be36a));margin-top:3px;white-space:normal">${open.hint}</div>`
        : ""
    }</div>`
        : "";
      const lastLine = last
        ? `<div style="font-size:11px;color:${
            last.result ? C.ok : C.muted
          };margin-top:4px">${last.result ? "✓" : "✗"} ${last.title}${
            last.result ? ` · +${last.reward} XP` : ""
          }</div>`
        : "";
      const month = (a.months || []).slice(-2, -1)[0];
      const dayMonth = (d) =>
        new Date(d + "T00:00").toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        });
      const NEWS = {
        best_day: ["best day", "best day on record"],
        self_sufficient: [
          "most self-sufficient",
          "most self-sufficient on record",
        ],
        thriftiest: ["thriftiest", "thriftiest on record"],
      };
      const news = (a.yesterday || [])
        .filter((x) => NEWS[x.key])
        .map((x) =>
          x.since
            ? `${NEWS[x.key][0]} since ${dayMonth(x.since)}`
            : NEWS[x.key][1],
        );
      const yesterdayLine = news.length
        ? `<div style="font-size:11px;color:var(--sei-good, var(--sei-good-auto, #8be36a));margin-top:12px;white-space:normal">Yesterday: ${news.join(
            " · ",
          )}</div>`
        : "";
      const lw = a.last_week;
      const money = (v) =>
        new Intl.NumberFormat("en-GB", {
          style: "currency",
          currency: hass?.config?.currency || "EUR",
        }).format(v);
      const weekLine = lw
        ? `<div style="font-size:11px;color:var(--secondary-text-color, #8e8e93);margin-top:${
            news.length ? 4 : 12
          }px;white-space:normal">Last week: ${[
            lw.nights
              ? `${lw.nights_lasted} of ${lw.nights} nights without the grid`
              : "",
            lw.best_day
              ? `best day ${new Date(lw.best_day + "T00:00").toLocaleDateString(
                  "en-GB",
                  { weekday: "long" },
                )} (${lw.best_kwh} kWh)`
              : "",
            lw.saved !== null && lw.saved !== undefined
              ? `${money(lw.saved)} kept at home`
              : "",
            lw.badges && lw.badges.length
              ? `${lw.badges.join(", ")} earned`
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}</div>`
        : "";
      return `<div style="display:flex;align-items:center;gap:14px">
    <div style="width:56px;height:56px;border-radius:50%;background:var(--sei-track, var(--divider-color, #2c2c2e));display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 2px ${rc}55;flex-shrink:0">
      <ha-icon icon="${ricon}" style="--mdc-icon-size:30px;color:${rc}"></ha-icon></div>
    <div style="flex:1;min-width:0">
      <div style="font-size:18px;color:var(--primary-text-color, #fff);font-weight:500;white-space:normal;line-height:1.25">Level ${
        L.level
      } · ${L.name}</div>
      <div style="font-size:12px;color:var(--secondary-text-color, #8e8e93);white-space:normal;line-height:1.35">${
        R.name
      } rank · 30-day average ${R.average}${
        R.next_name ? ` · ${R.next_name} at ${R.next_at}` : ""
      }</div>
      <div style="margin-top:6px">${bar(L.progress * 100, rc, 5)}</div>
      <div style="font-size:11px;color:var(--disabled-text-color, #636366);margin-top:3px">${(
        L.next_xp - L.xp
      ).toLocaleString("en-GB")} XP to level ${L.level + 1}</div>
    </div>
    <div style="text-align:center;flex-shrink:0"><div style="font-size:30px;color:var(--primary-text-color, #fff);font-weight:500;line-height:1">${
      a.today.score ?? "–"
    }</div>
      <div style="font-size:10px;color:var(--secondary-text-color, #8e8e93)">today</div></div>
  </div>${(this._config || {}).quest === false ? "" : quest + lastLine}${rows}${
    (this._config || {}).recap === false ? "" : yesterdayLine + weekLine
  }
  ${
    month
      ? `<div style="font-size:11px;color:var(--disabled-text-color, #636366);margin-top:12px;white-space:normal">${localDate(
          month.month,
        ).toLocaleDateString("en-GB", { month: "long" })}: average ${
          month.score
        }, ${month.nights_lasted} of ${month.nights} nights without the grid${
          month.saved !== null && month.saved !== undefined
            ? `, sun kept at home worth ${new Intl.NumberFormat("en-GB", {
                style: "currency",
                currency: hass?.config?.currency || "EUR",
              }).format(month.saved)}`
            : ""
        }${
          month.badges.length
            ? `, ${month.badges.length} new tier${
                month.badges.length > 1 ? "s" : ""
              }`
            : ""
        }</div>`
      : ""
  }`;
    },
    FORMS.level,
  );

  defineCard(
    "solar-energy-insights-streaks",
    "Solar streaks",
    "Your streaks, with their shields.",
    function (states, hass) {
      const el = this;
      const { W, C, num, sub, head, a, TIER, RANK, bar, dmy, notReady } = achUi(
        this,
        hass,
        states,
      );

      if (!a) return notReady();
      const rows = a.streaks
        .map((s) => {
          const hot = s.current > 0;
          const shields = s.shields
            ? ` <span style="color:var(--sei-info, var(--sei-info-auto, #9ad7e6));font-size:11px">${'<ha-icon icon="mdi:shield-half-full" style="--mdc-icon-size:13px"></ha-icon>'.repeat(
                s.shields,
              )}</span>`
            : "";
          return `<div style="display:grid;grid-template-columns:36px 1fr auto;gap:12px;align-items:center;margin-top:12px">
    <div style="width:36px;height:36px;border-radius:50%;background:${
      hot
        ? "color-mix(in srgb, var(--sei-warn, var(--sei-warn-auto, #ffb74d)) 18%, transparent)"
        : "var(--sei-track, var(--divider-color, #2c2c2e))"
    };display:flex;align-items:center;justify-content:center">
      <ha-icon icon="${s.icon}" style="--mdc-icon-size:19px;color:${
        hot
          ? "var(--sei-warn, var(--sei-warn-auto, #ffb74d))"
          : "var(--disabled-text-color, #636366)"
      }"></ha-icon></div>
    <div style="min-width:0"><div style="font-size:14px;color:var(--primary-text-color, #fff);white-space:normal">${
      s.name
    }${shields}</div><div style="font-size:11px;color:var(--secondary-text-color, #8e8e93);white-space:normal;line-height:1.35">${
      s.description
    }</div></div>
    <div style="text-align:right"><div style="font-size:22px;color:${
      hot
        ? "var(--primary-text-color, #fff)"
        : "var(--disabled-text-color, #636366)"
    }">${s.current}${
      hot
        ? ' <ha-icon icon="mdi:fire" style="--mdc-icon-size:16px;color:var(--sei-warn, var(--sei-warn-auto, #ffb74d))"></ha-icon>'
        : ""
    }</div>
      <div style="font-size:11px;color:${
        s.personal_best ? "#f5b83d" : "var(--secondary-text-color, #8e8e93)"
      }">${
        s.personal_best ? "personal best!" : `best ${s.best}`
      }</div></div></div>`;
        })
        .join("");
      return `<div style="font-size:12px;color:var(--secondary-text-color, #8e8e93);white-space:normal;line-height:1.4">Shields come with each week-long run and absorb one break the weather caused.</div>${rows}`;
    },
  );

  defineCard(
    "solar-energy-insights-records",
    "Solar records",
    "Your best days, all time and this season, and the last week against a year ago.",
    function (states, hass) {
      const el = this;
      const { W, C, num, sub, head, a, TIER, RANK, bar, dmy, notReady } = achUi(
        this,
        hass,
        states,
      );

      if (!a) return notReady();
      const clock = (m) =>
        `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(
          Math.round(m % 60),
        ).padStart(2, "0")}`;
      const fmt = (r) => (v) =>
        r.unit === "min"
          ? clock(v)
          : r.unit === "kW"
            ? v.toFixed(2) + " kW"
            : r.unit === "h"
              ? v.toFixed(0) + " h"
              : v.toFixed(1) + " kWh";
      const yieldToday = num(a.today.solar_kwh);
      // The last seven days against the same seven a year ago.
      const GHOST = {
        score: ["Average score", (v) => v.toFixed(0)],
        self_sufficiency: [
          "Self-sufficiency",
          (v) => Math.round(v * 100) + " %",
        ],
        solar_kwh: ["Solar", (v) => v.toFixed(0) + " kWh"],
        nights_lasted: ["Grid-free nights", (v) => v.toFixed(0)],
        house_kwh: ["House use", (v) => v.toFixed(0) + " kWh"],
      };
      const yearAgo = () => {
        const y = a.year_ago;
        if (
          (this._config || {}).year_ago === false ||
          !y ||
          !y.measures?.length
        )
          return "";
        const rows = y.measures
          .filter((m) => GHOST[m.key])
          .map((m) => {
            const [label, f] = GHOST[m.key];
            // As shown: a difference the rounding hides is no difference.
            const same = f(m.now) === f(m.then);
            const c = same
              ? C.faint
              : m.better === true
                ? C.ok
                : m.better === false
                  ? C.bad
                  : C.muted;
            const arrow = same ? "=" : m.now > m.then ? "▲" : "▼";
            return `<span style="color:${
              C.muted
            }">${label}</span><span style="text-align:right;color:${
              C.text
            }">${f(m.now)}</span><span style="text-align:right;color:${
              C.faint
            }">${f(
              m.then,
            )}</span><span style="text-align:center;color:${c};font-size:10px">${arrow}</span>`;
          })
          .join("");
        return `<div style="margin-top:14px;padding-top:12px;border-top:1px solid ${
          C.track
        }">
  <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:13px;color:${
    C.text
  }">A year ago<span style="font-size:11px;color:${
    C.muted
  }">last 7 days · same week ${new Date(
    y.then_until + "T00:00",
  ).getFullYear()}</span></div>
  <div style="display:grid;grid-template-columns:1fr auto auto 14px;gap:5px 14px;align-items:baseline;margin-top:8px;font-size:12px">
    <span></span><span style="text-align:right;font-size:10px;color:${
      C.faint
    }">now</span><span style="text-align:right;font-size:10px;color:${
      C.faint
    }">then</span><span></span>
    ${rows}</div></div>`;
      };
      const rows = a.records
        .map((r) => {
          const f = fmt(r);
          let chase = "";
          if (r.id === "best_day" && yieldToday !== null && r.value > 0) {
            const p = Math.min((yieldToday / r.value) * 100, 100);
            // The same day last year, as a tick to chase as well.
            const then = num((a.year_ago || {}).today_solar_kwh);
            const g =
              then !== null ? Math.min((then / r.value) * 100, 100) : null;
            chase = `<div style="position:relative;margin-top:5px">${bar(
              p,
              p >= 100
                ? "var(--sei-good, var(--sei-good-auto, #8be36a))"
                : "#f5b83d",
              4,
            )}${
              g !== null
                ? `<i title="Same day last year" style="position:absolute;left:${g.toFixed(
                    1,
                  )}%;top:-3px;width:2px;height:10px;border-radius:1px;background:${
                    C.text
                  };opacity:.7"></i>`
                : ""
            }</div><div style="font-size:10px;color:var(--disabled-text-color, #636366);margin-top:2px">today ${Math.round(
              p,
            )}% of the record${
              then !== null
                ? ` · <i style="display:inline-block;width:2px;height:9px;border-radius:1px;background:${
                    C.text
                  };opacity:.7;vertical-align:-1px;margin-right:3px"></i>same day last year ${then.toFixed(
                    1,
                  )} kWh`
                : ""
            }</div>`;
          }
          const season =
            r.season_value !== null &&
            r.season_value !== undefined &&
            r.season_value !== r.value
              ? `this season ${f(r.season_value)}`
              : "";
          const top =
            r.last_top_pct !== null &&
            r.last_top_pct !== undefined &&
            r.last_top_pct <= 20
              ? `yesterday: top ${Math.max(1, Math.round(r.last_top_pct))}%`
              : "";
          return `<div style="display:grid;grid-template-columns:22px 1fr auto;gap:10px;align-items:start;margin-top:12px">
    <ha-icon icon="${
      r.icon
    }" style="--mdc-icon-size:18px;color:#f5b83d;margin-top:1px"></ha-icon>
    <div style="min-width:0"><div style="font-size:14px;color:var(--primary-text-color, #fff);white-space:normal">${
      r.name
    }</div>
      <div style="font-size:11px;color:var(--secondary-text-color, #8e8e93);white-space:normal;line-height:1.35">${dmy(
        r.day,
      )}${season ? " · " + season : ""}${
        top
          ? ` · <span style="color:var(--sei-good, var(--sei-good-auto, #8be36a))">${top}</span>`
          : ""
      }</div>${chase}</div>
    <div style="font-size:16px;color:var(--primary-text-color, #fff);text-align:right">${f(
      r.value,
    )}</div></div>`;
        })
        .join("");
      return (rows || sub("No records yet.")) + yearAgo();
    },
    FORMS.records,
  );

  defineCard(
    "solar-energy-insights-moments",
    "Solar moments",
    "What was just achieved, with why: shown from when it happens until a day later, hidden otherwise.",
    function (states, hass) {
      const el = this;
      const { C, ws } = window.SolarDash.ui(this, hass, states);
      const cfg = this._config || {};
      const hours = Number(cfg.hours) > 0 ? Number(cfg.hours) : 24;
      const most = Number(cfg.max) > 0 ? Math.floor(Number(cfg.max)) : 3;
      const a = ws("ach", "solar_energy_insights/achievements", 300);
      const now = Date.now();
      // In the card picker and the editor's preview, an example: hidden, the
      // card would show nothing there.
      const example = [
        {
          kind: "level",
          title: "Level 12: Corona",
          explain:
            "Enough XP from your days, quests and badges for the next level.",
          icon: "mdi:star-four-points",
          at: new Date(now - 40 * 60e3).toISOString(),
        },
        {
          kind: "badge",
          tier: "silver",
          title: "Night owl, silver",
          explain: "A grid-free night after one of your dullest days.",
          icon: "mdi:owl",
          at: new Date(now - 5 * 3600e3).toISOString(),
        },
      ];
      const preview = this.preview === true;
      // Nothing yet, achievements off, or an older integration: no banner at all.
      if (!preview && (!a || !Array.isArray(a.moments))) return null;
      const recent = (list) =>
        list
          .map((m) => ({ m, t: new Date(m.at).getTime() }))
          .filter(
            ({ t }) =>
              !isNaN(t) && t <= now + 300e3 && now - t < hours * 3600e3,
          );
      const own = a && Array.isArray(a.moments) ? recent(a.moments) : [];
      const shown = (preview && !own.length ? recent(example) : own).sort(
        (x, y) => y.t - x.t,
      );
      // Redraw when the oldest shown runs out, even if nothing else changes.
      clearTimeout(el.__momT);
      if (shown.length) {
        const ends = Math.min(...shown.map(({ t }) => t + hours * 3600e3));
        el.__momT = setTimeout(
          () => el.requestUpdate(),
          Math.min(Math.max(ends - now + 1000, 1000), 3600e3),
        );
        // Outside a browser (the tests), the timer mustn't keep the process alive.
        if (el.__momT && el.__momT.unref) el.__momT.unref();
      }
      if (!shown.length) return null;

      if (cfg.navigation_path && !el.__momTap) {
        el.__momTap = true;
        el.addEventListener("click", () => {
          goTo((el._config || {}).navigation_path);
        });
      }
      const TIER = { bronze: "#cd7f32", silver: "#c0c0c8", gold: "#f5b83d" };
      const colour = (m) =>
        m.kind === "badge"
          ? TIER[m.tier] || "#f5b83d"
          : m.kind === "quest"
            ? C.ok
            : m.kind === "recap"
              ? C.typical
              : "#f5b83d";
      const ago = (t) => {
        const min = Math.max(0, Math.round((now - t) / 60e3));
        if (min < 2) return "just now";
        if (min < 60) return `${min} min ago`;
        return `${Math.round(min / 60)} h ago`;
      };
      const rows = shown
        .slice(0, most)
        .map(
          (
            { m, t },
            i,
          ) => `<div style="display:grid;grid-template-columns:30px 1fr auto;gap:10px;align-items:start;${
            i
              ? `margin-top:12px;padding-top:12px;border-top:1px solid ${C.track}`
              : ""
          }">
    <div style="width:30px;height:30px;border-radius:15px;background:${colour(
      m,
    )}26;display:flex;align-items:center;justify-content:center"><ha-icon icon="${esc(
      m.icon || "mdi:trophy-outline",
    )}" style="--mdc-icon-size:18px;color:${colour(m)}"></ha-icon></div>
    <div style="min-width:0"><div style="font-size:14px;color:${
      C.text
    };font-weight:500;white-space:normal">${esc(m.title)}</div>
      <div style="font-size:12px;color:${
        C.muted
      };white-space:normal;line-height:1.4;margin-top:2px">${esc(
        m.explain || m.message,
      )}</div></div>
    <div style="font-size:11px;color:${
      C.faint
    };white-space:nowrap;margin-top:2px">${ago(t)}</div></div>`,
        )
        .join("");
      const more = shown.length - Math.min(shown.length, most);
      const title =
        shown.length === 1
          ? "New achievement"
          : `${shown.length} new achievements`;
      return `<div style="display:flex;align-items:center;gap:8px;font-size:13px;color:#f5b83d;margin-bottom:12px">
    <ha-icon icon="mdi:trophy" style="--mdc-icon-size:18px"></ha-icon>${title}</div>${rows}${
      more
        ? `<div style="font-size:12px;color:${
            C.muted
          };margin-top:12px">+ ${more} more${
            cfg.navigation_path ? " · tap for all achievements" : ""
          }</div>`
        : ""
    }`;
    },
    FORMS.moments,
  );

  // A recap's slides are solid colour: [background, ink].
  const RECAP_TONES = {
    sun: ["#f4b92f", "#2a1c00"],
    sky: ["#2b66c9", "#ffffff"],
    night: ["#2a2966", "#ffffff"],
    home: ["#1b7a50", "#ffffff"],
    money: ["#0a6b67", "#ffffff"],
    roof: ["#b4492a", "#ffffff"],
    plum: ["#6f2a66", "#ffffff"],
  };
  const recapTone = (t) => RECAP_TONES[t] || RECAP_TONES.sky;

  // Bars in the slide's own ink, the one that matters at full strength.
  const recapBars = (chart, ink, height) => {
    const { values, labels, unit, mark } = chart;
    const top = Math.max(...values.map((v) => v ?? 0), 0.001);
    const few = values.length <= 12;
    const f = (v) =>
      v >= 1000
        ? `${(v / 1000).toFixed(1)}k`
        : v >= 10 || Number.isInteger(v)
          ? v.toFixed(0)
          : v.toFixed(1);
    return `<div role="img" aria-label="${esc(
      values.map((v, k) => `${labels[k]} ${v ?? "?"} ${unit}`).join(", "),
    )}" style="display:flex;align-items:flex-end;gap:${few ? 6 : 2}px">${values
      .map(
        (v, k) => `<div style="flex:1;min-width:0;text-align:center">
        <div style="font-size:11px;line-height:16px;height:16px;opacity:${
          k === mark ? 1 : 0.75
        }">${v === null ? "" : few ? f(v) : k === mark ? f(v) : ""}</div>
        <div style="height:${height}px;display:flex;align-items:flex-end"><div style="width:100%;height:${
          v === null ? 0 : Math.max((v / top) * 100, 1.5).toFixed(1)
        }%;background:${ink};opacity:${
          k === mark ? 1 : 0.38
        };border-radius:4px 4px 0 0"></div></div>
        <div style="font-size:11px;line-height:18px;height:18px;opacity:.75;overflow:visible">${
          few || k === 0 || (k + 1) % 5 === 0 ? esc(labels[k]) : ""
        }</div></div>`,
      )
      .join("")}</div>`;
  };
  // Rows of hours by month, darker where more is lost.
  const recapHeat = (grid, ink) => {
    const top = Math.max(...grid.rows.flatMap((r) => r.values), 0.001);
    return `<div role="img" aria-label="${esc(
      grid.rows.map((r) => r.label).join(", "),
    )}" style="display:grid;grid-template-columns:34px repeat(${
      grid.labels.length
    },1fr);gap:2px;font-size:11px;align-items:center">${grid.rows
      .map(
        (r) =>
          `<div style="opacity:.8">${esc(r.label)}</div>${r.values
            .map(
              (v) =>
                `<div style="height:14px;border-radius:3px;background:${ink};opacity:${(
                  0.1 +
                  0.9 * Math.max(v / top, 0)
                ).toFixed(2)}"></div>`,
            )
            .join("")}`,
      )
      .join("")}<div></div>${grid.labels
      .map((l) => `<div style="opacity:.8;text-align:center">${esc(l)}</div>`)
      .join("")}</div>`;
  };
  const recapSlide = (s, extra = "") => {
    const [, ink] = recapTone(s.tone);
    const n = String(s.big).length;
    const size = n <= 8 ? 54 : n <= 13 ? 42 : n <= 20 ? 34 : 28;
    return `<div style="font-size:15px;font-weight:600;opacity:.85;white-space:normal">${esc(
      s.eyebrow,
    )}</div>
    <div style="font-size:${size}px;font-weight:800;line-height:1.05;letter-spacing:-0.02em;margin-top:10px;white-space:normal;text-wrap:balance">${esc(
      s.big,
    )}</div>
    <div style="font-size:17px;line-height:1.4;margin-top:12px;white-space:normal;text-wrap:pretty">${esc(
      s.text,
    )}</div>${
      s.note
        ? `<div style="font-size:13px;line-height:1.4;margin-top:8px;opacity:.78;white-space:normal">${esc(
            s.note,
          )}</div>`
        : ""
    }${extra}
    <div style="margin-top:auto;padding-top:18px">${
      s.chart ? recapBars(s.chart, ink, 96) : ""
    }${s.grid ? recapHeat(s.grid, ink) : ""}</div>`;
  };
  // The new recaps this device put away; with a key, that one too.
  const recapsPutAway = (key) => {
    const W = (window.__sei = window.__sei || {});
    try {
      W.recapsAway =
        JSON.parse(window.localStorage.getItem("solarDash.recapsAway")) ||
        W.recapsAway;
    } catch {}
    W.recapsAway = W.recapsAway || [];
    if (key) {
      W.recapsAway = [...W.recapsAway.slice(-20), key];
      try {
        window.localStorage.setItem(
          "solarDash.recapsAway",
          JSON.stringify(W.recapsAway),
        );
      } catch {}
    }
    return W.recapsAway;
  };
  // December rather than December 2026: a new recap is always the last one.
  const shortName = (x) =>
    x.period === "month" ? x.name.replace(/ \d{4}$/, "") : x.name;
  const RECAP_EXAMPLE = {
    key: "example",
    name: "June",
    period: "month",
    closed: true,
    slides: [
      {
        key: "sun",
        tone: "sun",
        eyebrow: "June",
        big: "1,240 kWh",
        text: "of sun, and 97 % of what the house used was your own.",
        chart: {
          values: [38, 52, 47, 12, 41, 55, 49],
          labels: ["1", "2", "3", "4", "5", "6", "7"],
          unit: "kWh",
          mark: 5,
        },
      },
    ],
  };

  defineCard(
    "solar-energy-insights-recap",
    "Solar recap",
    "Your weeks, months and years told in a few slides, with the earlier ones to look back on.",
    function (states, hass) {
      const el = this;
      const { W, C, ws, waiting } = window.SolarDash.ui(this, hass, states);
      const cfg = this._config || {};
      const preview = this.preview === true;
      const all = ws("recaps", "solar_energy_insights/recaps", 900);
      const list = (all && all.recaps) || [];
      const S = (el.__recap = el.__recap || { at: 0 });

      // A notification or the banner names the recap in the address. A new
      // address counts once: after it, the picker decides.
      const asked = window.location
        ? new URLSearchParams(window.location.search || "").get("recap")
        : null;
      if (asked !== S.asked) {
        S.asked = asked;
        if (asked) {
          S.key = asked;
          S.at = 0;
        }
      }
      const now = new Date();
      const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
        2,
        "0",
      )}`;
      const first =
        cfg.show === "year"
          ? String(now.getFullYear())
          : cfg.show === "month"
            ? month
            : (list.find((x) => x.period !== "week") || list[0] || {}).key;
      const key = S.key || first;

      if (!el.__recapTaps) {
        el.__recapTaps = true;
        const step = (by) => {
          const st = el.__recap;
          st.at = Math.max(0, Math.min((st.n || 1) - 1, st.at + by));
          el.requestUpdate();
        };
        let down = null;
        el.addEventListener("pointerdown", (ev) => {
          down = { x: ev.clientX, y: ev.clientY };
        });
        el.addEventListener("pointerup", (ev) => {
          const d = down;
          down = null;
          if (!d) return;
          const dx = ev.clientX - d.x;
          const dy = ev.clientY - d.y;
          const on = (name) =>
            ev
              .composedPath()
              .find((n) => n.dataset && n.dataset[name] !== undefined);
          // A swipe over the slide, or a tap on a button.
          if (Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
            if (on("recapSlide")) step(dx < 0 ? 1 : -1);
            return;
          }
          if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
          const st = el.__recap;
          const by = on("recapStep");
          if (by) return step(Number(by.dataset.recapStep));
          const to = on("recapGo");
          if (to) return goTo(to.dataset.recapGo);
          const pick = on("recapKey");
          if (pick) {
            st.key = pick.dataset.recapKey;
            st.at = 0;
            el.requestUpdate();
          }
        });
      }

      if (!all && !preview)
        return `<div style="padding:18px 20px">${waiting(
          "recaps",
          "your recaps",
        )}</div>`;
      const slot = "recap:" + key;
      const told = key
        ? ws(slot, "solar_energy_insights/recap", 3600, { key })
        : null;
      const shown = told || (preview ? RECAP_EXAMPLE : null);

      let story;
      if (shown) {
        const slides = shown.slides;
        S.n = slides.length;
        S.at = Math.min(S.at, slides.length - 1);
        const s = slides[S.at];
        const [bg, ink] = recapTone(s.tone);
        const page = cfg["page_" + s.about];
        const button = (label, by, off) =>
          `<button ${
            off ? "disabled" : `data-recap-step="${by}"`
          } style="font:inherit;font-size:15px;font-weight:600;color:${ink};background:${ink}${
            by > 0 ? "2e" : "00"
          };border:none;border-radius:22px;min-height:44px;padding:0 20px;opacity:${
            off ? 0.35 : 1
          };cursor:pointer">${label}</button>`;
        story = `<div data-recap-slide style="background:${bg};color:${ink};padding:16px 20px 12px;min-height:484px;box-sizing:border-box;display:flex;flex-direction:column;touch-action:pan-y;user-select:none;-webkit-user-select:none">
      <div style="display:flex;gap:4px;margin-bottom:22px" aria-hidden="true">${slides
        .map(
          (_, k) =>
            `<div style="flex:1;height:3px;border-radius:2px;background:${ink};opacity:${
              k <= S.at ? 1 : 0.28
            }"></div>`,
        )
        .join("")}</div>
      ${recapSlide(
        s,
        page
          ? `<div style="margin-top:12px"><button data-recap-go="${esc(
              page,
            )}" style="font:inherit;font-size:14px;font-weight:600;color:${ink};background:none;border:none;border-bottom:1px solid ${ink};padding:0;min-height:28px;cursor:pointer">See the details</button></div>`
          : "",
      )}
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:16px">${button(
        "Back",
        -1,
        S.at === 0,
      )}<span style="font-size:13px;opacity:.8">${S.at + 1} of ${
        slides.length
      }</span>${button("Next", 1, S.at === slides.length - 1)}</div></div>`;
      } else {
        story = `<div style="padding:18px 20px;white-space:normal">${
          key
            ? waiting(slot, "this recap")
            : `<div style="font-size:14px;color:${C.muted}">Your first recap comes when a week closes.</div>`
        }</div>`;
      }

      let archive = "";
      if (cfg.archive !== false && list.length) {
        const running = [
          { key: String(now.getFullYear()), period: "year", name: "This year" },
          { key: month, period: "month", name: "This month" },
        ];
        const chip = (x, label) =>
          `<button data-recap-key="${esc(x.key)}" ${
            x.key === key ? 'aria-current="true"' : ""
          } style="font:inherit;font-size:14px;min-height:36px;padding:0 14px;border-radius:18px;border:none;cursor:pointer;background:${
            x.key === key ? C.text : C.track
          };color:${
            x.key === key
              ? "var(--ha-card-background, var(--card-background-color, #1c1c1e))"
              : C.text
          }">${esc(label)}</button>`;
        const group = (title, items) =>
          items.length
            ? `<div style="font-size:13px;color:${
                C.muted
              };margin:16px 0 8px">${title}</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px">${items.join(
          "",
        )}</div>`
            : "";
        const of = (p) => list.filter((x) => x.period === p);
        const thisYear = String(now.getFullYear());
        archive = `<div style="padding:4px 20px 20px">
        ${group(
          "So far",
          running.map((x) => chip(x, x.name)),
        )}
        ${group(
          "Years",
          of("year").map((x) => chip(x, x.name)),
        )}
        ${group(
          "Months",
          of("month").map((x) => chip(x, x.name.replace(" " + thisYear, ""))),
        )}
        ${group(
          "Weeks",
          of("week").map((x) => chip(x, x.name)),
        )}</div>`;
      }
      return story + archive;
    },
    FORMS.recap,
    "padding:0;overflow:hidden",
  );

  defineCard(
    "solar-energy-insights-new-recap",
    "New solar recap",
    "Shows a recap for a few days after it got ready, hidden otherwise: last week in one look, a new month or year to open.",
    function (states, hass) {
      const el = this;
      const { ws } = window.SolarDash.ui(this, hass, states);
      const cfg = this._config || {};
      const days = Number(cfg.days) > 0 ? Number(cfg.days) : 4;
      const all = ws("recaps", "solar_energy_insights/recaps", 900);
      const now = Date.now();
      const put = recapsPutAway();
      const RANK = { year: 2, month: 1, week: 0 };
      const fresh = ((all && all.recaps) || [])
        .filter((x) => {
          const t = new Date(x.ready_at || NaN).getTime();
          return (
            now - t < days * 86400e3 &&
            !put.includes(x.key) &&
            (x.period !== "week" || cfg.weeks !== false)
          );
        })
        .sort((a, b) => RANK[b.period] - RANK[a.period]);
      const x = fresh[0];
      const told = x
        ? ws("recap:" + x.key, "solar_energy_insights/recap", 3600, {
            key: x.key,
          })
        : this.preview === true
          ? RECAP_EXAMPLE
          : null;
      if (!told) return null;

      if (!el.__recapTap) {
        el.__recapTap = true;
        el.addEventListener("click", (ev) => {
          const at = ev
            .composedPath()
            .find((n) => n.dataset && n.dataset.recapDo);
          if (!at) return;
          const { recapDo, recapKey } = at.dataset;
          if (recapDo === "away") {
            recapsPutAway(recapKey);
            el.requestUpdate();
            return;
          }
          const path = (el._config || {}).navigation_path;
          if (path)
            goTo(
              path +
                (path.includes("?") ? "&" : "?") +
                "recap=" +
                encodeURIComponent(recapKey),
            );
        });
      }
      const s = told.slides[0];
      const [bg, ink] = recapTone(s.tone);
      const week = told.period === "week";
      const away = `<button data-recap-do="away" data-recap-key="${esc(
        told.key,
      )}" aria-label="Hide" style="flex:none;font:inherit;color:${ink};background:none;border:none;width:44px;height:44px;margin:-10px -12px 0 0;cursor:pointer"><ha-icon icon="mdi:close" style="--mdc-icon-size:20px"></ha-icon></button>`;
      const open = cfg.navigation_path
        ? `data-recap-do="open" data-recap-key="${esc(
            told.key,
          )}" role="button" tabindex="0"`
        : "";
      const top = (title) =>
        `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><div style="font-size:15px;font-weight:600;opacity:.85;white-space:normal">${esc(
          title,
        )}</div>${away}</div>`;
      const wrap = (inner) =>
        `<div style="background:${bg};color:${ink};padding:16px 20px 16px">${inner}</div>`;
      if (week)
        return wrap(`${top(s.eyebrow)}
      <div ${open} style="${open ? "cursor:pointer" : ""}">
      <div style="font-size:42px;font-weight:800;line-height:1.05;letter-spacing:-0.02em">${esc(
        s.big,
      )}</div>
      <div style="font-size:15px;line-height:1.4;margin:8px 0 14px;white-space:normal;text-wrap:pretty">${esc(
        s.text,
      )}</div>${s.chart ? recapBars(s.chart, ink, 56) : ""}</div>`);
      const rest = fresh.slice(1).filter((y) => y.period !== "week");
      return wrap(`${top("New recap")}
      <div ${open} style="${open ? "cursor:pointer" : ""}">
      <div style="font-size:36px;font-weight:800;line-height:1.1;letter-spacing:-0.02em;white-space:normal">Your ${esc(
        shortName(told),
      )} on the roof</div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:12px">
        <div style="font-size:15px;white-space:normal">${
          told.slides.length
        } slides${
          rest.length ? `, and ${esc(rest.map(shortName).join(", "))} too` : ""
        }</div>${
          open
            ? `<div style="flex:none;font-size:15px;font-weight:600;background:${ink}24;border-radius:22px;line-height:44px;padding:0 20px">Open</div>`
            : ""
        }</div></div>`);
    },
    FORMS.newRecap,
    "padding:0;overflow:hidden",
  );

  const ROOF_EXAMPLE = {
    alerts: [],
    strings: [
      {
        n: 1,
        name: "PV1",
        life: "working",
        drift: { off_pct: 0.1, volts: 352 },
      },
      {
        n: 2,
        name: "PV2",
        life: "working",
        drift: { off_pct: -0.1, volts: 256 },
      },
    ],
  };
  defineCard(
    "solar-energy-insights-roof",
    "Roof check",
    "Whether every string is alive and keeps its voltage, and what to do about it if not.",
    function (states, hass) {
      const { C, sub, head, ws, waiting } = window.SolarDash.ui(
        this,
        hass,
        states,
      );
      const cfg = this._config || {};
      const read = ws("roof", "solar_energy_insights/roof", 300);
      const r = read || (this.preview === true ? ROOF_EXAMPLE : null);
      if (!r)
        return cfg.only_trouble
          ? null
          : head("mdi:solar-panel", "Roof check") +
              waiting("roof", "the roof's readings");
      const { alerts, strings } = r;
      if (cfg.only_trouble && !alerts.length && this.preview !== true)
        return null;
      if (!strings.length)
        return (
          head("mdi:solar-panel", "Roof check") +
          sub("Set each string's power in the integration's settings.")
        );
      const day = (iso) =>
        new Date(iso).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        });
      const trouble = alerts
        .map(
          (a) =>
            `<div style="white-space:normal;line-height:1.45;margin-bottom:16px">
      <div style="display:flex;gap:8px;align-items:flex-start;font-size:16px;font-weight:600;color:${
        C.text
      }"><ha-icon icon="mdi:alert" style="--mdc-icon-size:20px;flex:none;color:${
        C.heavy
      }"></ha-icon>${esc(a.title)}</div>
      <div style="font-size:14px;color:${C.muted};margin-top:4px">${esc(
        a.message,
      )}</div>
      <div style="font-size:14px;color:${C.text};margin-top:6px">${esc(
        a.action,
      )}</div>${
        a.since
          ? `<div style="font-size:12px;color:${
              C.faint
            };margin-top:4px">Since ${day(a.since)}</div>`
          : ""
      }</div>`,
        )
        .join("");
      const LIFE = {
        working: ["Working", C.ok],
        resting: ["Too dark to tell", C.muted],
        covered: ["Covered", C.heavy],
        dead: ["No voltage", C.bad],
      };
      // How far off its usual each string is, on a scale that ends at twice
      // what counts as lost.
      const LOST = 2;
      const scale = (off) => {
        const at =
          50 + (Math.max(-2 * LOST, Math.min(2 * LOST, off)) / LOST) * 25;
        return `<div style="position:relative;height:6px;border-radius:3px;background:${
          C.track
        }"><div style="position:absolute;left:25%;right:25%;top:0;bottom:0;border-radius:3px;background:${
          C.ok
        };opacity:.25"></div><div style="position:absolute;left:${at.toFixed(
          1,
        )}%;top:-3px;width:4px;height:12px;margin-left:-2px;border-radius:2px;background:${
          Math.abs(off) < LOST ? C.ok : C.heavy
        }"></div></div>`;
      };
      const rows =
        cfg.strings === false
          ? ""
          : strings
              .map((s) => {
                const d = s.drift;
                const off = d ? d.off_pct : null;
                const [life, tone] = LIFE[s.life] || LIFE.resting;
                // Over its usual by that much, it is its twin that lost some.
                const twin = off !== null && off >= LOST;
                const dot = twin ? 0 : off;
                const volts =
                  off === null
                    ? "No string like it to compare"
                    : twin
                      ? `${Math.round(
                          d.volts,
                        )} V. The string like it dropped, not this one`
                      : Math.abs(off) < 0.05
                        ? `${Math.round(d.volts)} V, as usual`
                        : `${Math.round(d.volts)} V, ${Math.abs(off).toFixed(
                            1,
                          )} % ${off < 0 ? "under" : "over"} its usual`;
                return `<div style="padding:10px 0;border-top:1px solid ${
                  C.track
                }"><div style="display:flex;justify-content:space-between;gap:12px;font-size:14px"><span style="color:${
                  C.text
                }">${esc(
                  s.name,
                )}</span><span style="color:${tone}">${life}</span></div>
        <div style="font-size:13px;color:${C.muted};margin:2px 0 ${
          off === null ? 0 : 8
        }px;white-space:normal">${volts}</div>${
          off === null ? "" : scale(dot)
        }</div>`;
              })
              .join("");
      const state = alerts.length
        ? `<span style="color:${C.heavy}">${
            alerts.length === 1
              ? "1 thing to do"
              : `${alerts.length} things to do`
          }</span>`
        : `<span style="color:${C.ok}">All well</span>`;
      return head("mdi:solar-panel", "Roof check", state) + trouble + rows;
    },
    FORMS.roof,
  );

  defineCard(
    "solar-energy-insights-badges",
    "Solar badges",
    "This season against the last, badges within reach, later in the year and complete; tap one to see what it takes.",
    function (states, hass) {
      const el = this;
      const { W, C, num, sub, head, a, TIER, RANK, bar, dmy, notReady } = achUi(
        this,
        hass,
        states,
      );

      // Every badge appears in exactly one place.
      if (!a) return notReady();
      // In shared state, so a redraw from new data keeps the selection.
      const UI = (W.badgeUi = W.badgeUi || { spot: null });
      if (!el.__seiBadgeTaps) {
        el.__seiBadgeTaps = true;
        // A tap is a pointer down and up in about the same place, so a scroll isn't one.
        const hitOf = (ev) =>
          ev.composedPath().find((n) => n.dataset && n.dataset.badge);
        let down = null;
        el.addEventListener(
          "pointerdown",
          (ev) => {
            down = { x: ev.clientX, y: ev.clientY, hit: hitOf(ev) };
          },
          true,
        );
        el.addEventListener(
          "pointerup",
          (ev) => {
            const d = down;
            down = null;
            if (
              !d ||
              !d.hit ||
              Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 10
            )
              return;
            ev.stopPropagation();
            UI.spot = d.hit.dataset.badge;
            wake();
          },
          true,
        );
        el.addEventListener(
          "click",
          (ev) => {
            if (hitOf(ev)) ev.stopPropagation();
          },
          true,
        );
      }
      const PIP = TIER.map(([c]) => c);
      const GOLD = "#f5b83d";
      const dm = (d) =>
        new Date(d + "T00:00").toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        });
      const fmt = (n) => (n % 1 ? n.toFixed(1) : n);
      // A count in its badge's unit: 5 days, 3 weeks, 2.5 MWh.
      const days = (n, unit = "day") =>
        unit === "MWh"
          ? `${fmt(n)} MWh`
          : `${fmt(n)} ${unit}${n === 1 ? "" : "s"}`;
      const named = (b) => b.name || "Hidden";
      const what = (b) => (b.name ? b.description : `“${b.riddle}”`);
      const close = (b) => (b.next_tier_at ? b.count / b.next_tier_at : 0);
      // Earned tiers as three dots in their colours, the rest as rings.
      const pips = (b, size = 6) =>
        `<span style="display:inline-flex;gap:3px;vertical-align:middle">${PIP.map(
          (c, k) =>
            `<i style="width:${size}px;height:${size}px;border-radius:50%;display:block;${
              k < b.tier
                ? `background:${c}`
                : `box-shadow:inset 0 0 0 1px ${c}88`
            }"></i>`,
        ).join("")}</span>`;
      // What the next tier asks: "Silver · 5 days at 65 %".
      const nextStep = (b) => {
        if (b.complete || !b.next_tier_at) return "";
        const step = b.steps ? b.steps[b.tier] : null;
        return `${TIER[b.tier][1]} · ${days(b.next_tier_at, b.unit)}${
          step ? " at " + step.label : ""
        }`;
      };
      const seasonWord = (b) =>
        ({
          "late autumn": "late autumn",
          midwinter: "midwinter",
          midsummer: "midsummer",
        })[b.season] || b.season;

      const SECTIONS = (this._config || {}).sections || [
        "this_season",
        "within_reach",
        "any_time",
        "later",
        "complete",
      ];
      const visible = a.badges.filter((b) => !b.locked);
      // Without the section (a card set up before it), they stay where they were.
      const seasonNow = SECTIONS.includes("this_season")
        ? visible.filter(
            (b) => b.season && b.in_season && b.edition && b.edition.active,
          )
        : [];
      const inSeason = new Set(seasonNow.map((b) => b.id));
      const now = visible
        .filter(
          (b) =>
            !b.complete && !inSeason.has(b.id) && (!b.season || b.in_season),
        )
        .sort((x, y) => close(y) - close(x));
      const later = visible
        .filter((b) => !b.complete && b.season && !b.in_season)
        .sort((x, y) =>
          (x.season_from || "").localeCompare(y.season_from || ""),
        );
      const done = visible
        .filter((b) => b.complete && !inSeason.has(b.id))
        .sort((x, y) =>
          (y.last_earned || "").localeCompare(x.last_earned || ""),
        );
      const SHOW = 3,
        rows = now.slice(0, SHOW),
        anyTime = now.slice(SHOW);
      const lit =
        visible.find((b) => b.id === UI.spot) ||
        visible
          .filter((b) => b.complete)
          .sort((x, y) =>
            (y.last_earned || "").localeCompare(x.last_earned || ""),
          )[0] ||
        null;
      const INFO = "var(--sei-info, var(--sei-info-auto, #9ad7e6))";
      const WARM = "var(--sei-warn, var(--sei-warn-auto, #ffb74d))";
      const tint = (c) => `color-mix(in srgb, ${c} 18%, transparent)`;
      const icon = (b, bg, fg, size = 32) =>
        `<span style="width:${size}px;height:${size}px;border-radius:50%;background:${bg};display:flex;align-items:center;justify-content:center;flex-shrink:0;${
          b === lit ? "box-shadow:0 0 0 2px " + fg : ""
        }"><ha-icon icon="${b.icon}" style="--mdc-icon-size:${Math.round(
          size * 0.56,
        )}px;color:${fg}"></ha-icon></span>`;
      const tapRow = (b, inner) =>
        `<div data-badge="${b.id}" style="display:flex;gap:10px;align-items:flex-start;padding:7px 0;cursor:pointer">${inner}</div>`;
      const title = (b) =>
        `<div style="display:flex;align-items:center;gap:8px;font-size:14px;color:${
          C.text
        }">${named(b)}${b.name ? pips(b) : ""}</div>`;
      const caption = (t) =>
        `<div style="font-size:11px;color:${C.muted};line-height:1.35;white-space:normal;margin-top:1px">${t}</div>`;

      // This season: each badge against its last season, with a tick where that one ended.
      const race = (b) => {
        const e = b.edition;
        // Last season, played in full: the mark to see, whether or not a crown is at stake.
        const prev = e.previous && !e.previous.partial ? e.previous : null;
        const last = prev ? prev.days : null;
        const scale = Math.max(e.days, last || 0, e.beat || 0, 1) * 1.1;
        const need = Math.max((e.beat || 0) - e.days, 0);
        const tick =
          last !== null
            ? `<i style="position:absolute;left:${(
                (last / scale) *
                100
              ).toFixed(
                1,
              )}%;top:-3px;width:2px;height:10px;border-radius:1px;background:${
                C.text
              };opacity:.7"></i>`
            : "";
        const won = !!e.crowned_on;
        const fill = won ? GOLD : WARM;
        const track =
          last === null
            ? ""
            : `<div style="position:relative;margin-top:6px"><div style="height:4px;background:${
                C.track
              };border-radius:2px;overflow:hidden"><div style="width:${(
                (e.days / scale) *
                100
              ).toFixed(
                1,
              )}%;height:100%;background:${fill};border-radius:2px"></div></div>${tick}</div>`;
        const versus = won
          ? `<span style="color:${GOLD}"><ha-icon icon="mdi:crown" style="--mdc-icon-size:12px"></ha-icon> better than last ${seasonWord(
              b,
            )} since ${dm(e.crowned_on)}</span>`
          : e.beat
            ? `${need} more for a crown over ${prev.label}`
            : "";
        const step = nextStep(b);
        return tapRow(
          b,
          `${icon(b, tint(WARM), WARM)}
    <div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:8px">${title(
      b,
    )}<span style="font-size:12px;color:${C.text};white-space:nowrap">${fmt(
      e.days,
    )}${
      last !== null
        ? `<span style="color:${C.faint}"> / ${fmt(last)} last ${seasonWord(
            b,
          )}</span>`
        : `<span style="color:${C.faint}"> this ${seasonWord(b)}</span>`
    }</span></div>${track}${caption(
      [versus, step, `until ${dm(e.until)}`].filter(Boolean).join(" · "),
    )}</div>`,
        );
      };

      // Within reach: the next tier's step and how far along it is.
      const reach = (b) => {
        const step = nextStep(b);
        const pct = Math.round(close(b) * 100);
        const progress = b.count
          ? `<div style="display:flex;gap:8px;align-items:center;margin-top:5px"><div style="flex:1;min-width:0">${bar(
              pct,
              INFO,
              4,
            )}</div><span style="font-size:11px;color:${
              C.muted
            };white-space:nowrap">${fmt(b.count)} of ${
              b.next_tier_at
            }</span></div>`
          : "";
        return tapRow(
          b,
          `${icon(b, tint(INFO), INFO)}<div style="flex:1;min-width:0">${title(
            b,
          )}${caption(
            b.name && step ? `${step}${b.count ? "" : " · none yet"}` : what(b),
          )}${progress}</div>`,
        );
      };

      const strip = (label, badges, bg, fg, note, marks) =>
        !badges.length
          ? ""
          : `<div style="display:flex;gap:10px;align-items:flex-start;margin-top:12px">
  <div style="width:62px;font-size:11px;color:${C.muted};padding-top:8px;flex-shrink:0">${label}</div>
  <div style="display:flex;flex-wrap:wrap;gap:10px">` +
            badges
              .map(
                (b) =>
                  `<div data-badge="${
                    b.id
                  }" style="display:flex;flex-direction:column;align-items:center;gap:3px;cursor:pointer;min-width:32px">${icon(
                    b,
                    bg,
                    fg,
                  )}` +
                  (marks ? pips(b, 5) : "") +
                  (note
                    ? `<span style="font-size:9px;color:${
                        C.muted
                      };white-space:nowrap">${note(b)}</span>`
                    : "") +
                  `</div>`,
              )
              .join("") +
            `</div></div>`;
      const crownNote = (b) =>
        b.crowns
          ? `<span style="color:${GOLD}"><ha-icon icon="mdi:crown" style="--mdc-icon-size:10px"></ha-icon>${
              b.crowns > 1 ? b.crowns : ""
            }</span>`
          : "";

      // Tapped: the ladder, the seasons played, and what comes after.
      const spot = (b) => {
        if (!b) return "";
        const strong = (t) =>
          `<b style="color:${C.text};font-weight:500">${t}</b>`;
        let out = `${strong(named(b))} · ${what(b)}.`;
        if (b.steps && b.name)
          out += `<div style="display:grid;grid-template-columns:auto 1fr auto;gap:4px 10px;margin-top:8px;font-size:12px">${b.steps
            .map((s, k) => {
              const got = b.tier > k;
              return `<span style="display:flex;align-items:center;gap:6px;color:${
                got ? C.text : C.muted
              }"><i style="width:7px;height:7px;border-radius:50%;display:block;background:${
                PIP[k]
              }${got ? "" : "55"}"></i>${TIER[k][1]}</span><span style="color:${
                got ? C.text : C.muted
              }">${days(s.need)} at ${
                s.label
              }</span><span style="text-align:right;color:${
                got ? C.ok : C.muted
              }">${got ? "✓" : `${fmt(s.days)} of ${s.need}`}</span>`;
            })
            .join("")}</div>`;
        else if (b.complete)
          out += ` You've done it ${strong(
            `${fmt(b.count)} time${b.count === 1 ? "" : "s"}`,
          )}${b.last_earned ? ", most recently " + dm(b.last_earned) : ""}.`;
        else if (b.count)
          out += ` ${fmt(b.count)} of ${b.next_tier_at} so far.`;
        else out += " Not earned yet.";
        const seasons = (b.edition && b.edition.previous) || b.crowns;
        if (b.edition && seasons) {
          const e = b.edition;
          const past = [e.previous, e]
            .filter(Boolean)
            .map(
              (x) =>
                `${x.label} ${strong(fmt(x.days))}${
                  x === e && e.crowned_on
                    ? ` <span style="color:${GOLD}">♛</span>`
                    : ""
                }${x === e && e.active ? " so far" : ""}`,
            );
          out += `<div style="margin-top:6px">Seasons: ${past.join(" · ")}${
            e.best && e.best.label !== (e.previous || {}).label
              ? ` · best ${e.best.label} (${fmt(e.best.days)})`
              : ""
          }${
            b.crowns ? ` · ${b.crowns} crown${b.crowns > 1 ? "s" : ""}` : ""
          }</div>`;
        }
        if (b.season && !b.in_season)
          out += `<div style="margin-top:6px">Can be earned ${dm(
            b.season_from,
          )} – ${dm(b.season_until)}.</div>`;
        const after = a.badges.find((x) => x.follows === b.id);
        if (after && b.complete)
          out += `<div style="margin-top:6px;color:${C.ok}">Next up: ${strong(
            after.name,
          )}, ${after.description.toLowerCase()}.</div>`;
        if (b.follows) {
          const first = a.badges.find((x) => x.id === b.follows);
          if (first)
            out += `<div style="margin-top:6px">Unlocked by completing ${first.name}.</div>`;
        }
        return out;
      };

      const crowns = visible.reduce((s, b) => s + (b.crowns || 0), 0);
      let out = head(
        "mdi:medal-outline",
        "Badges",
        `${visible.filter((b) => b.complete).length} of ${
          visible.length
        } complete${
          crowns
            ? ` · <span style="color:${GOLD}">${crowns} crown${
                crowns > 1 ? "s" : ""
              }</span>`
            : ""
        }`,
      );
      const label = (t) =>
        `<div style="font-size:11px;color:${C.faint};text-transform:uppercase;letter-spacing:.06em;margin:10px 0 2px">${t}</div>`;
      if (SECTIONS.includes("this_season") && seasonNow.length)
        out += label("This season") + seasonNow.map(race).join("");
      if (SECTIONS.includes("within_reach") && rows.length)
        out +=
          (seasonNow.length && SECTIONS.includes("this_season")
            ? label("Within reach")
            : "") + rows.map(reach).join("");
      if (SECTIONS.includes("any_time"))
        out += strip("Any time", anyTime, tint(INFO), INFO);
      if (SECTIONS.includes("later"))
        out += strip("Later", later, C.track, C.muted, (b) =>
          dm(b.season_from),
        );
      if (SECTIONS.includes("complete"))
        out += strip("Complete", done, tint(C.ok), C.ok, crownNote, true);
      out += `<div style="font-size:12px;color:${
        C.muted
      };line-height:1.45;margin-top:12px;padding-top:10px;border-top:1px solid ${
        C.track
      };white-space:normal">${
        lit && !UI.spot
          ? '<span style="font-size:11px;color:var(--disabled-text-color, #636366)">Latest · </span>'
          : ""
      }${spot(lit)}</div>`;
      return out;
    },
    FORMS.badges,
  );

  defineCard(
    "solar-energy-insights-now",
    "Solar now",
    "The day at a glance: battery, tonight, heavy loads and surplus, worded for the time of day.",
    function (states, hass) {
      // Solar status: four answers that change with the time of day, from Solar Energy Insights.
      // Tap a row → the card that explains it.
      const el = this;
      if (window.SolarPeriod) window.SolarPeriod.tapHook(this);

      // The words come from the integration's Summary sensor: rows of a headline and
      // at most two clauses, chosen by the time of day. Here they are only drawn.
      const SDX = window.SolarDash;
      const { st, val, num } = SDX.ui(el, hass, states);
      const SUMMARY = SDX.own("summary");
      const summary = st(SUMMARY)?.attributes || null;
      const lines = (summary?.rows || []).map((r) => ({
        ...r,
        detail: (r.detail || []).join(" · "),
      }));
      // The rows' keys, for the card's `rows` setting: which, in what order.
      const ROW_KEY = {
        Battery: "battery",
        Tonight: "tonight",
        Today: "next_day",
        Tomorrow: "next_day",
        "Heavy loads": "loads",
        Surplus: "surplus",
        "Last night": "last_night",
      };
      const wanted = (this._config || {}).rows;
      if (Array.isArray(wanted) && wanted.length)
        lines.splice(
          0,
          lines.length,
          ...wanted.flatMap((k) => lines.filter((l) => ROW_KEY[l.label] === k)),
        );
      const targets = lines.map((r) => r.target);
      const ENT = ((SDX.config && SDX.config()) || {}).entities || {};
      const soc = summary?.soc ?? num(val(ENT.soc || ""));
      const g = summary
        ? {
            phase: summary.phase || st(SUMMARY)?.state,
            lines,
            targets,
            ring: summary.ring,
            home: summary.home,
            soc,
            label: summary.label,
            time: summary.time,
          }
        : null;

      if (!g)
        return `<div style="font-size:13px;color:var(--secondary-text-color, #8e8e93);white-space:normal">Waiting for Solar Energy Insights’ summary.</div>`;
      const C = {
        good: [
          "var(--sei-good, var(--sei-good-auto, #8be36a))",
          "color-mix(in srgb, var(--sei-good, var(--sei-good-auto, #8be36a)) 18%, transparent)",
        ],
        warn: [
          "var(--sei-warn, var(--sei-warn-auto, #ffb74d))",
          "color-mix(in srgb, var(--sei-warn, var(--sei-warn-auto, #ffb74d)) 18%, transparent)",
        ],
        bad: [
          "var(--sei-bad, var(--sei-bad-auto, #ff8a80))",
          "color-mix(in srgb, var(--sei-bad, var(--sei-bad-auto, #ff8a80)) 18%, transparent)",
        ],
        neutral: [
          "var(--secondary-text-color, #c7c7cc)",
          "var(--sei-track, var(--divider-color, #2c2c2e))",
        ],
      };
      // Explicit stretch + left alignment: button-card otherwise centres flex rows inside custom fields
      const ROW =
        "display:flex;align-items:center;justify-content:flex-start;justify-self:stretch;width:100%;box-sizing:border-box;text-align:left;gap:12px";
      const pill = (txt, c) =>
        `<span style="font-size:12px;color:${c[0]};background:${c[1]};border-radius:8px;padding:3px 9px;white-space:nowrap">${txt}</span>`;
      // Today's energy from the configured counters, as Today's energy has it.
      const dayTotal = SDX.todayTotals(hass).total;
      const house = dayTotal("house");
      const imported = dayTotal("imp");
      const own =
        house && imported !== null
          ? Math.max(0, Math.min(100, ((house - imported) / house) * 100))
          : null;
      const ownC =
        own === null
          ? C.neutral
          : own >= 90
            ? C.good
            : own >= 60
              ? C.warn
              : C.bad;
      const gridKw = /^kW$/i.test(
        st(ENT.grid_power || "")?.attributes?.unit_of_measurement || "",
      );
      const gridW = (num(val(ENT.grid_power || "")) || 0) * (gridKw ? 1000 : 1);
      const yieldT = dayTotal("solar");
      const right =
        gridW > 100
          ? pill(`importing ${(gridW / 1000).toFixed(1)} kW`, C.bad)
          : g.phase === "late" && yieldT !== null
            ? pill(
                `today ${yieldT.toFixed(1)} kWh${
                  own !== null ? " · " + Math.round(own) + "% own" : ""
                }`,
                C.neutral,
              )
            : own !== null
              ? pill(`${Math.round(own)}% own power today`, ownC)
              : "";
      const rows = g.lines
        .map((l, i) => {
          const c = C[l.tone] || C.neutral;
          return `<div ${
            (this._config || {}).tap === "none" ? "" : 'data-tap="jump"'
          } data-arg="${
            g.targets[i]
          }" style="${ROW};cursor:pointer;padding:10px 0;${
            i
              ? "border-top:1px solid var(--sei-track, var(--divider-color, #2c2c2e))"
              : ""
          }">
    <div style="width:36px;height:36px;border-radius:50%;background:${
      c[1]
    };display:flex;align-items:center;justify-content:center;flex-shrink:0">
      <ha-icon icon="${l.icon}" style="--mdc-icon-size:19px;color:${
        c[0]
      }"></ha-icon></div>
    <div style="flex:1;min-width:0;text-align:left">
      <div style="font-size:11px;color:var(--secondary-text-color, #8e8e93);line-height:1.3">${
        l.label
      }</div>
      <div style="font-size:15px;color:var(--primary-text-color, #fff);font-weight:500;line-height:1.3;white-space:normal">${
        l.was
          ? `<span style="text-decoration:line-through;color:var(--disabled-text-color, #636366);font-weight:400;font-size:13px;margin-right:6px">${l.was}</span>`
          : ""
      }${l.main}</div>
      ${
        l.detail
          ? `<div style="font-size:12px;color:var(--secondary-text-color, #8e8e93);line-height:1.35;white-space:normal">${l.detail}</div>`
          : ""
      }
      ${
        l.change
          ? `<div style="display:inline-flex;align-items:center;gap:4px;margin-top:5px;font-size:11px;color:var(--sei-warn, var(--sei-warn-auto, #ffb74d));background:color-mix(in srgb, var(--sei-warn, var(--sei-warn-auto, #ffb74d)) 18%, transparent);border-radius:6px;padding:2px 7px;white-space:normal"><ha-icon icon="mdi:history" style="--mdc-icon-size:13px"></ha-icon>${l.change}</div>`
          : ""
      }
    </div>
    <ha-icon icon="mdi:chevron-right" style="--mdc-icon-size:18px;color:var(--disabled-text-color, #48484a);flex-shrink:0"></ha-icon></div>`;
        })
        .join("");
      return `${
        (this._config || {}).header === false
          ? ""
          : `<div style="${ROW};justify-content:space-between;margin-bottom:2px">
    <span style="font-size:13px;color:var(--secondary-text-color, #8e8e93)">${g.label} · ${g.time}</span>${right}</div>`
      }
  <div style="display:grid;justify-items:stretch;width:100%">${rows}</div>`;
    },
    FORMS.now,
  );

  // Until sunrise and best time to run, each a card of its own and the two views of
  // the appliances card. Embedded, the host card draws the title and passes the
  // status line up through `el.__status`.
  // The card's appliances, each with its run: a sensor that learns energy per
  // run beats the typical figures.
  const applianceList = (el, st) =>
    cardAppliances(el).map((a, i) => {
      const e = a.energy_per_run ? st(a.energy_per_run) : null;
      const typical = +a.kwh || 1;
      let k = parseFloat(e?.state);
      const est = !(k > 0.05 && k <= 4 * typical);
      if (est) k = typical;
      const hrs = (e?.attributes?.hours || [])
        .filter((h) => h > 0.2 && h < 8)
        .slice(-5);
      // The integration's appliances come with their run learned from their
      // energy counter; "learned" false is still the typical figures.
      const fromIntegration = a.learned !== undefined;
      return {
        id: "a" + i,
        energy: a.energy || null,
        name: a.name || "Appliance",
        icon: a.icon || "mdi:power-plug-outline",
        kwh: fromIntegration ? +a.kwh || typical : k,
        est: fromIntegration
          ? !a.learned && !!a.energy
          : est && !!a.energy_per_run,
        h: fromIntegration
          ? +a.hours || 2
          : hrs.length
            ? hrs.reduce((s, h) => s + h, 0) / hrs.length
            : +a.hours || 2,
      };
    });

  const moneySign = (hass) =>
    ({ EUR: "€", GBP: "£", USD: "$" })[hass?.config?.currency] || "€";

  const untilSunrise = function (states, hass) {
    const el = this;
    const embedded = !!el.__embedded;
    const SDX = window.SolarDash;
    const { W, C, st, val, attr, num, hm, sub, head, ws, waiting } = SDX.ui(
      this,
      hass,
      states,
    );

    const APPS = applianceList(el, st);
    // Each appliance's night, and all of them together. Kept by what was
    // asked, so cards with other appliances each keep their own answers.
    const ask = APPS.map((a) => [+a.kwh.toFixed(2), +a.h.toFixed(2), a.energy]);
    const level = num(attr(SDX.own("summary"), "soc"));
    const key = JSON.stringify([
      Math.round(level ?? -1),
      val(SDX.own("night_outlook")),
      ask,
    ]);
    const runs = (W.applianceRuns = W.applianceRuns || {});
    const sims = () => {
      if (!APPS.length) return null;
      const c = runs[key];
      if ((!c || (!c.pending && Date.now() - c.t > 300e3)) && hass?.callWS) {
        // Only the latest few: the battery's level moves the key all day.
        Object.keys(runs)
          .filter((k) => k !== key && Date.now() - runs[k].t > 600e3)
          .forEach((k) => delete runs[k]);
        runs[key] = { ...(c || {}), t: Date.now(), pending: true };
        within(
          hass.callWS({
            type: "solar_energy_insights/tonight",
            appliances: APPS.map((a) => ({
              kwh: +a.kwh.toFixed(2),
              hours: +Math.max(a.h, 0.1).toFixed(2),
              ...(a.energy ? { energy: a.energy } : {}),
            })),
          }),
          60e3,
          "The simulation",
        )
          .then((res) => {
            runs[key] = { t: Date.now(), data: res };
          })
          .catch((e) => {
            runs[key] = { t: Date.now(), error: String(e?.message || e) };
          })
          .finally(() => wake());
      }
      // While this battery level is asked, the card's last answer for the
      // same appliances.
      const data = runs[key]?.data;
      if (data) el.__runs = { ask: JSON.stringify(ask), data };
      return (
        data ||
        (el.__runs?.ask === JSON.stringify(ask) ? el.__runs.data : undefined)
      );
    };

    // Until sunrise, from Solar Energy Insights: your recent nights replayed from the battery as it
    // is now. Columns: a typical night and a heavy one; rows: with an appliance started now.
    const mark =
      window.SolarDash?.jumpMark && !embedded
        ? window.SolarDash.jumpMark("sunrise")
        : "";
    const title = embedded ? "" : head("mdi:weather-night", "Until sunrise");
    const plan = ws("plan", "solar_energy_insights/plan", 60);
    if (!plan) return mark + title + waiting("plan", "the plan");
    if (!plan.night) return mark + title + sub("Waiting for a day of history.");
    // Nothing left to use before the sun, whatever runs: one answer, no chart.
    const spent = (o) =>
      o &&
      !o.lasts &&
      o.reserve_at &&
      new Date(o.reserve_at) - new Date(plan.at) < 300e3;
    const away = attr(SDX.own("summary"), "battery_state");
    const cut = away === "disconnected" || away === "switched off";
    if (
      new Date(plan.sunset) > new Date(plan.sunrise) &&
      (cut || (spent(plan.night.typical) && spent(plan.night.heavy)))
    ) {
      const kwh = plan.night.typical?.grid_kwh,
        cost = plan.costs?.night_grid;
      const facts = [
        !cut && kwh ? `~${kwh.toFixed(1)} kWh` : "",
        !cut && cost ? `${moneySign(hass)}${(+cost).toFixed(2)}` : "",
        cut
          ? `battery ${away}`
          : away === "asleep"
            ? "battery asleep at its reserve"
            : "battery at its reserve",
        `sunrise ${hm(plan.sunrise)}`,
      ].filter(Boolean);
      el.__status = "On the grid";
      return `${mark}${
        embedded
          ? ""
          : `<div style="font-size:17px;color:${C.text};font-weight:500">Until sunrise</div>`
      }<div style="font-size:15px;color:${
        C.text
      };margin-top:6px"><ha-icon icon="mdi:transmission-tower-import" style="--mdc-icon-size:18px;color:${
        ENERGY_COLOURS.grid
      };margin-right:6px"></ha-icon>On the grid until the sun</div>${sub(
        facts.join(" · "),
      )}`;
    }
    const S = sims();
    const ROWS = [
      // As usual, and each appliance started now instead of when it usually
      // runs: all from the same moment, so the rows compare.
      {
        label: "As usual",
        icon: "mdi:home-outline",
        night: (APPS.length && S?.as_usual) || plan.night,
      },
      ...APPS.map((a, i) => ({
        label: a.name + " now",
        icon: a.icon,
        night: S?.each?.[i],
      })),
      ...(APPS.length > 1
        ? [
            {
              label: APPS.length === 2 ? "Both now" : "All now",
              icon: "mdi:plus-circle-multiple-outline",
              night: S?.all,
            },
          ]
        : []),
    ];
    const heavyPct =
      num(
        attr(
          SDX.own(
            "night_error",
            "sensor.solar_energy_insights_night_prediction_error",
          ),
          "heavy_share_pct",
        ),
      ) ?? 80;
    const cell = (o) => {
      const base =
        "border-radius:8px;padding:6px 4px;text-align:center;font-size:13px;";
      if (!o)
        return `<div style="${base}background:${C.track};color:${C.faint}">…</div>`;
      return o.lasts
        ? `<div style="${base}background:color-mix(in srgb, var(--sei-good, var(--sei-good-auto, #8be36a)) 18%, transparent);color:${
            C.ok
          }">✓ ${o.spare_kwh.toFixed(1)}</div>`
        : `<div style="${base}background:color-mix(in srgb, var(--sei-bad, var(--sei-bad-auto, #ff8a80)) 18%, transparent);color:${
            C.bad
          }">grid ${hm(o.reserve_at)}</div>`;
    };
    const n = plan.night,
      outlook = n.outlook;
    const tag = (c, i, t) =>
      `<span style="color:${c}"><ha-icon icon="${i}" style="--mdc-icon-size:15px"></ha-icon> ${t}</span>`;
    const headline =
      outlook === "lasts"
        ? tag(C.ok, "mdi:check-circle", "Covered, even a heavy night")
        : outlook === "borderline"
          ? tag(
              C.heavy,
              "mdi:help-circle",
              "Covered unless it is a heavy night",
            )
          : tag(C.bad, "mdi:close-circle", "Grid needed before sunrise");
    const rise = new Date(plan.sunrise),
      nowD = new Date(plan.at),
      hours = Math.max((rise - nowD) / 3600e3, 0);
    const socNow = plan.curve?.[0]?.[1];
    const setPct = plan.charge?.sunset_pct,
      beforeSunset = new Date(plan.sunset) < rise;
    const colHead = (
      label,
      note,
    ) => `<div style="text-align:center;font-size:12px;color:var(--secondary-text-color, #c7c7cc)">${label}
  <div style="font-size:10px;color:${C.faint}">${note}</div></div>`;
    const COLS = ((this._config || {}).columns || ["typical", "heavy"]).filter(
      (c) => c === "typical" || c === "heavy",
    );
    const rowHtml = (
      r,
    ) => `<div style="display:flex;align-items:center;justify-content:flex-start;justify-self:stretch;gap:8px;font-size:13px;color:var(--primary-text-color, #fff);min-width:0;text-align:left">
    <ha-icon icon="${r.icon}" style="--mdc-icon-size:18px;width:18px;color:${
      C.muted
    };flex-shrink:0"></ha-icon>
    <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${
      r.label
    }</span></div>
  ${COLS.map((k) => cell(r.night?.[k])).join("")}`;
    const RUN = (el._config || {}).running;
    const washerOn = !!RUN && val(RUN.entity) === String(RUN.state ?? "on");
    const est = APPS.filter((a) => a.est).map((a) => a.name.toLowerCase());
    const foot = [
      "✓ = kWh left above the reserve at the lowest point · grid = when the reserve is reached",
      APPS.map(
        (a) => `${a.name} ${a.kwh.toFixed(1)} kWh over ${a.h.toFixed(1)} h`,
      ).join(" · ") +
        (est.length
          ? ` (${est.join(" and ")} estimated until its counter records a run)`
          : ""),
      APPS.length
        ? "A row starts it now instead of when it usually runs; the others run as usual"
        : "",
      washerOn
        ? `${
            RUN.name || "An appliance"
          } is running – already in the battery level`
        : "",
      (() => {
        const sh = attr(SDX.own("night_outlook"), "short_nights") || [];
        return sh.length
          ? "Ran short: " +
              sh
                .slice(0, 4)
                .map(
                  (x) =>
                    `${localDate(x.date).toLocaleDateString("en-GB", {
                      weekday: "short",
                      day: "numeric",
                      month: "short",
                    })} (${x.evening_kwh} kWh by midnight)`,
                )
                .join(" · ")
          : "";
      })(),
      S &&
      beforeSunset &&
      ROWS[0].night &&
      ROWS.slice(1).every(
        (r) =>
          r.night &&
          r.night.typical.spare_kwh === ROWS[0].night.typical.spare_kwh &&
          r.night.heavy.lasts === ROWS[0].night.heavy.lasts,
      )
        ? "Started now, in daylight, the sun covers them and the battery still fills: tonight is the same."
        : "",
      `Replays your last ${n.nights} nights from the battery as it is now; ${n.lasting} of them last`,
      S === undefined && runs[key]?.error
        ? "Could not simulate the appliances: " + runs[key].error
        : "",
    ]
      .filter(Boolean)
      .map((t) => `<div>${t}</div>`)
      .join("");
    el.__status = headline;
    // Each recent night replayed from tonight's battery, the typical and the
    // heavy one drawn over the rest; red where one reached the reserve.
    const nightChart = () => {
      const cv = n.curves;
      // Inside the Appliances card, its own chart setting is about today.
      if (embedded || (this._config || {}).chart === false || !cv || !n.each)
        return "";
      const times = cv.times.map((t) => new Date(t).getTime());
      const t0 = times[0],
        t1 = times[times.length - 1];
      if (!(t1 > t0)) return "";
      const rows = cv.levels,
        each = n.each;
      const Wd = widthOf(el),
        H = 150,
        L = 2,
        R = 2,
        T = 8,
        B = 22;
      const x = (t) => L + ((t - t0) / (t1 - t0)) * (Wd - L - R);
      const y = (p) => T + ((100 - p) / 100) * (H - T - B);
      const f1 = (v) => v.toFixed(1);
      const path = (row) =>
        row
          .map((p, k) => `${k ? "L" : "M"}${f1(x(times[k]))} ${f1(y(p))}`)
          .join(" ");
      // The typical and heavy night stand out as far as the card shows them.
      const typicalK = COLS.includes("typical")
        ? each.findIndex((o) => o.days_ago === n.typical?.days_ago)
        : -1;
      const heavyK = COLS.includes("heavy")
        ? each.findIndex((o) => o.days_ago === n.heavy?.days_ago)
        : -1;
      // The reserve: where the nights that ran short stopped
      const failed = rows.filter((_, k) => each[k] && !each[k].lasts);
      const floor = failed.length
        ? Math.min(...failed.map((r) => Math.min(...r)))
        : null;
      const sunset = new Date(plan.sunset).getTime();
      const g = [0, 50, 100].map(
        (p) =>
          `<line x1="${L}" y1="${f1(y(p))}" x2="${Wd - R}" y2="${f1(
            y(p),
          )}" stroke="${C.track}"/>`,
      );
      if (sunset > t0 && sunset < t1)
        g.push(
          `<line x1="${f1(x(sunset))}" y1="${T}" x2="${f1(x(sunset))}" y2="${
            H - B
          }" stroke="${C.faint}" stroke-dasharray="2 3"/>`,
          `<text x="${f1(x(sunset) + 4)}" y="${T + 11}" fill="${
            C.muted
          }" font-size="11">sunset</text>`,
        );
      if (floor !== null)
        g.push(
          `<line x1="${L}" y1="${f1(y(floor))}" x2="${Wd - R}" y2="${f1(
            y(floor),
          )}" stroke="${C.bad}" stroke-opacity=".7" stroke-dasharray="4 3"/>`,
          `<text x="${L + 2}" y="${f1(y(floor) - 4)}" fill="${
            C.bad
          }" font-size="11">reserve</text>`,
        );
      rows.forEach((r, k) => {
        if (k !== typicalK && k !== heavyK)
          g.push(
            `<path d="${path(r)}" fill="none" stroke="${
              each[k]?.lasts ? C.muted : C.bad
            }" stroke-width="1" opacity=".45"/>`,
          );
      });
      if (heavyK >= 0)
        g.push(
          `<path d="${path(rows[heavyK])}" fill="none" stroke="${
            C.heavy
          }" stroke-width="2.5"/>`,
        );
      if (typicalK >= 0)
        g.push(
          `<path d="${path(rows[typicalK])}" fill="none" stroke="${
            C.typical
          }" stroke-width="2.5"/>`,
        );
      g.push(
        `<text x="${L}" y="${H - 5}" fill="${C.muted}" font-size="11">now ${hm(
          t0,
        )}</text>`,
        `<text x="${Wd - R}" y="${H - 5}" fill="${
          C.muted
        }" font-size="11" text-anchor="end">sunrise ${hm(t1)}</text>`,
      );
      const kwhTxt = (v) => (num(v) === null ? "–" : (+v).toFixed(1) + " kWh");
      const heavyTxt = n.heavy?.lasts
        ? `keeps ${kwhTxt(n.heavy.spare_kwh)}`
        : `reserve ${hm(n.heavy?.reserve_at)}`;
      // What the battery needs for the night, at sunset or now
      const NEED = SDX.own(
        "charge_needed",
        "sensor.solar_energy_insights_charge_needed_for_the_night",
      );
      const needed = num(val(NEED)),
        typNeed = num(attr(NEED, "typical_night"));
      const fullLasts = attr(NEED, "full_battery_lasts");
      const short = num(attr(NEED, "grid_even_when_full_kwh"));
      const needs = [
        typNeed !== null
          ? `a typical night needs ${Math.round(typNeed)} %`
          : "",
        needed !== null
          ? fullLasts === false
            ? "a heavy one needs more than a full battery"
            : `a heavy one ${Math.round(needed)} %`
          : "",
        fullLasts === false && short
          ? `${kwhTxt(short)} from the grid even when full`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const key = (col, txt) =>
        `<span style="display:inline-flex;align-items:center;gap:5px"><span style="display:inline-block;width:14px;border-top:3px solid ${col};border-radius:2px"></span>${txt}</span>`;
      return `<svg viewBox="0 0 ${Wd} ${H}" style="display:block;width:100%;height:auto;margin-top:10px" role="img" aria-label="Recent nights replayed from the battery as it is now">${g.join(
        "",
      )}</svg><div style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:${
        C.muted
      };margin-top:6px">${
        typicalK >= 0
          ? key(
              C.typical,
              `Typical night · keeps ${kwhTxt(n.typical.spare_kwh)}`,
            )
          : ""
      }${heavyK >= 0 ? key(C.heavy, `Heavy night · ${heavyTxt}`) : ""}${
        floor !== null ? key(C.bad, "Reached the reserve") : ""
      }</div>${
        needs
          ? `<div style="font-size:12px;color:${
              C.muted
            };margin-top:4px;white-space:normal">${
              needs.charAt(0).toUpperCase() + needs.slice(1)
            }</div>`
          : ""
      }`;
    };
    return `${mark}${
      embedded
        ? ""
        : `
  <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap">
    <div style="font-size:17px;color:var(--primary-text-color, #fff);font-weight:500">Until sunrise</div>
    <div style="font-size:13px">${headline}</div></div>`
    }
  <div style="font-size:12px;color:${C.muted};margin-top:2px">
    ${hm(rise)} · ${Math.floor(Math.round(hours * 60) / 60)} h ${String(
      Math.round(hours * 60) % 60,
    ).padStart(2, "0")} min · ${
      socNow !== undefined ? Math.round(socNow) + "% now" : ""
    }${
      beforeSunset && setPct !== null && setPct !== undefined
        ? ` · ${setPct}% at sunset`
        : ""
    }</div>${nightChart()}
  <div style="display:grid;grid-template-columns:minmax(0,1.4fr)${" minmax(0,1fr)".repeat(
    COLS.length,
  )};gap:6px 8px;align-items:center;justify-items:stretch;margin-top:14px">
    <div style="font-size:11px;color:${
      C.muted
    };text-align:left">If you run…</div>
    ${
      COLS.includes("typical") ? colHead("Typical night", "the middle one") : ""
    }${
      COLS.includes("heavy")
        ? colHead("Heavy night", `heavier than ${heavyPct}%`)
        : ""
    }
    ${ROWS.map(rowHtml).join("")}
  </div>${
    (this._config || {}).footnotes === false
      ? ""
      : `<div style="font-size:10px;color:${C.faint};margin-top:12px;line-height:1.5;white-space:normal;text-align:left">${foot}</div>`
  }`;
  };
  defineCard(
    "solar-energy-insights-until-sunrise",
    "Until sunrise",
    "Your recent nights replayed from the battery as it is now, with your appliances.",
    untilSunrise,
    FORMS.untilSunrise,
  );

  const bestTime = function (states, hass) {
    const el = this;
    const embedded = !!el.__embedded;
    const { C, st, hm, sub, head, ws, waiting } = window.SolarDash.ui(
      this,
      hass,
      states,
    );

    const APPS = applianceList(el, st);
    // Best time to run: spare sun per half hour until sunset, and for each appliance the start that
    // takes the most from sun that would otherwise be exported, against starting now.
    const title = (right) =>
      embedded
        ? ((el.__status = right || ""), "")
        : head("mdi:clock-check-outline", "Best time to run", right);
    const plan = ws("plan", "solar_energy_insights/plan", 60);
    if (!plan) return title() + waiting("plan", "the plan");
    const slots = (plan.day?.slots || []).map(([t, pv, load]) => ({
      t: new Date(t).getTime(),
      spare: pv - load,
    }));
    if (!slots.length) return title() + sub("No sun left before sunset.");
    const limit = plan.charge_limit_pct ?? 100;
    const curve = (plan.curve || []).map(([t, v]) => [
      new Date(t).getTime(),
      v,
    ]);
    const levelAt = (t) => {
      let v = curve.length ? curve[0][1] : 0;
      for (const [ct, cv] of curve) {
        if (ct <= t) v = cv;
        else break;
      }
      return v;
    };
    // Sun to spare once the battery is full would be exported: that is the free part.
    slots.forEach((s) => {
      s.full = levelAt(s.t + 1) >= limit - 0.5;
      s.free = s.full ? Math.max(s.spare, 0) : 0;
    });
    const nowMs = new Date(plan.at).getTime();
    const tomorrow =
      new Date(slots[0].t).toDateString() !== new Date(plan.at).toDateString();
    // Before sunrise there is no "now" to compare with: the day has not started.
    const beforeSun = nowMs < slots[0].t;
    const share = (a, k) => {
      const n = Math.max(1, Math.round(a.h * 2)),
        kw = a.kwh / (n / 2);
      let got = 0;
      for (let j = k; j < Math.min(k + n, slots.length); j++)
        got += Math.min(slots[j].free, kw) / 2;
      return Math.min(got / a.kwh, 1);
    };
    const firstNow = Math.max(
      0,
      slots.findIndex((s) => s.t + 1800e3 > nowMs),
    );
    const plans = APPS.map((a) => {
      let best = firstNow,
        bestShare = -1;
      for (let k = firstNow; k < slots.length; k++) {
        const v = share(a, k);
        if (v > bestShare + 1e-9) {
          best = k;
          bestShare = v;
        }
      }
      return {
        a,
        best: slots[best].t,
        bestShare,
        nowShare: tomorrow || beforeSun ? null : share(a, firstNow),
      };
    });
    const maxAbs = Math.max(...slots.map((s) => Math.abs(s.spare)), 0.5);
    const Wd = 340,
      H = 90,
      mid = 58,
      bw = Wd / slots.length;
    const win = plan.best_window
      ? [
          new Date(plan.best_window.start).getTime(),
          new Date(plan.best_window.end).getTime(),
        ]
      : null;
    const X = (t) => ((t - slots[0].t) / 1800e3) * bw;
    const bars = slots
      .map((s, k) => {
        const h =
          (Math.abs(s.spare) / maxAbs) *
          (s.spare >= 0 ? mid - 6 : H - mid - 14);
        const color = s.spare < 0 ? C.faint : s.full ? C.ok : C.heavy;
        return `<rect x="${(k * bw + 1).toFixed(1)}" y="${(s.spare >= 0
          ? mid - h
          : mid
        ).toFixed(1)}" width="${Math.max(bw - 2, 1).toFixed(
          1,
        )}" height="${Math.max(h, 1).toFixed(1)}" rx="1.5" fill="${color}"/>`;
      })
      .join("");
    const shade = win
      ? `<rect x="${X(win[0]).toFixed(1)}" y="0" width="${(
          X(win[1]) - X(win[0])
        ).toFixed(1)}" height="${mid}" fill="${C.typical}" opacity=".12"/>`
      : "";
    const nowX =
      !tomorrow && nowMs > slots[0].t
        ? `<line x1="${X(nowMs)}" y1="0" x2="${X(nowMs)}" y2="${
            H - 12
          }" stroke="var(--primary-text-color, #fff)" stroke-opacity=".5" stroke-dasharray="2 2"/>`
        : "";
    const svg = `<svg viewBox="0 0 ${Wd} ${H}" style="width:100%;display:block;margin-top:4px">${shade}
  <line x1="0" y1="${mid}" x2="${Wd}" y2="${mid}" stroke="${
    C.track
  }"/>${bars}${nowX}
  <text x="0" y="${H - 1}" fill="${C.muted}" font-size="10">${hm(
    slots[0].t,
  )}</text>
  <text x="${Wd}" y="${H - 1}" fill="${
    C.muted
  }" font-size="10" text-anchor="end">sunset ${hm(plan.sunset)}</text></svg>`;
    const pct = (v) => Math.round(v * 100) + "%";
    const anyFree = slots.some((s) => s.free > 0.2);
    const rows = plans
      .map(
        (
          p,
        ) => `<div style="display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:8px;align-items:center;margin:8px 0;font-size:13px;color:${
          C.text
        }">
  <ha-icon icon="${p.a.icon}" style="--mdc-icon-size:18px;color:${
    C.muted
  }"></ha-icon>
  <div style="min-width:0"><div>${p.a.name} <span style="color:${
    C.muted
  };font-size:11px">${p.a.kwh.toFixed(1)} kWh · ${p.a.h.toFixed(
    1,
  )} h</span></div>
    ${
      p.nowShare !== null
        ? `<div style="font-size:11px;color:${C.muted}">now: ${pct(
            p.nowShare,
          )} from free sun</div>`
        : ""
    }</div>
  <div style="text-align:right">${
    p.bestShare > 0.05
      ? `<div>start ${hm(p.best)}${
          tomorrow ? " tmrw" : ""
        }</div><div style="font-size:11px;color:${C.ok}">${pct(
          p.bestShare,
        )} free</div>`
      : `<div style="color:${C.muted}">any time</div>`
  }</div></div>`,
      )
      .join("");
    return (
      title(
        tomorrow ? "tomorrow" : beforeSun ? "from sunrise" : "until sunset",
      ) +
      ((this._config || {}).chart === false
        ? ""
        : svg +
          sub(
            `<span style="color:${C.ok}">Green</span>: sun to spare with the battery full, which would be exported · <span style="color:${C.heavy}">amber</span>: it would charge the battery · shaded: the best window.`,
          )) +
      rows +
      (!APPS.length
        ? ""
        : anyFree
          ? APPS.length > 1
            ? sub(
                "Each on its own; running them together shares the same spare sun.",
              )
            : ""
          : sub(
              "No free sun expected: whenever they run, they use energy the battery would otherwise keep for tonight.",
            ))
    );
  };
  defineCard(
    "solar-energy-insights-best-time",
    "Best time to run",
    "When spare sun is coming, and when to start your appliances.",
    bestTime,
    FORMS.bestTime,
  );

  // Appliances: best time to run and until sunrise in one card, sharing one list of
  // appliances, with a Today / Tonight switch. It opens on today while the sun is up
  // and on tonight after sunset; a tap holds until the day or night is over.
  const APPLIANCE_VIEWS = [
    ["today", "Today"],
    ["tonight", "Tonight"],
  ];
  // Night once the next sunrise comes before the next sunset.
  const dayPhase = (plan) =>
    plan
      ? new Date(plan.sunrise) < new Date(plan.sunset)
        ? "tonight"
        : "today"
      : new Date().getHours() >= 6 && new Date().getHours() < 17
        ? "today"
        : "tonight";
  // A view picked by hand holds until the day or night it was picked in is over.
  const pickApplianceView = (view) => {
    const W = (window.__sei = window.__sei || {});
    W.applianceView = { view, phase: dayPhase(W.plan?.data) };
    try {
      window.localStorage.setItem(
        "solarDash.applianceView",
        JSON.stringify(W.applianceView),
      );
    } catch (x) {}
    wake();
  };
  // The Now card's tonight row lands on tonight.
  if (window.addEventListener)
    window.addEventListener("sei-jump", (ev) => {
      if (ev?.detail?.key === "sunrise") pickApplianceView("tonight");
    });
  defineCard(
    "solar-energy-insights-appliances",
    "Appliances",
    "When to start your appliances on today's sun, and what they leave of the battery tonight.",
    function (states, hass) {
      const el = this;
      const cfg = el._config || {};
      const { W, C, ws } = window.SolarDash.ui(this, hass, states);
      const phase = dayPhase(ws("plan", "solar_energy_insights/plan", 60));
      if (W.applianceView === undefined) {
        try {
          W.applianceView = JSON.parse(
            window.localStorage.getItem("solarDash.applianceView") || "null",
          );
        } catch (x) {
          W.applianceView = null;
        }
      }
      if (!el.__views) {
        el.__views = true;
        el.addEventListener("click", (ev) => {
          const b = ev
            .composedPath()
            .find(
              (n) => n && n.getAttribute && n.getAttribute("data-sei-view"),
            );
          if (b) pickApplianceView(b.getAttribute("data-sei-view"));
        });
      }
      const views = APPLIANCE_VIEWS.map(([k]) => k);
      const held = W.applianceView;
      const view =
        held && held.phase === phase && views.includes(held.view)
          ? held.view
          : views.includes(cfg.view)
            ? cfg.view
            : phase;
      el.__embedded = true;
      el.__status = "";
      const body =
        view === "tonight"
          ? untilSunrise.call(el, states, hass)
          : bestTime.call(el, states, hass);
      const mark = window.SolarDash.jumpMark
        ? window.SolarDash.jumpMark("sunrise")
        : "";
      const seg = APPLIANCE_VIEWS.map(
        ([k, label]) =>
          `<button type="button" data-sei-view="${k}" aria-pressed="${
            k === view
          }" style="border:0;font:inherit;font-size:13px;padding:5px 12px;border-radius:8px;cursor:pointer;background:${
            k === view
              ? "var(--sei-track, var(--divider-color, #48484a))"
              : "transparent"
          };color:${k === view ? C.text : C.muted}">${label}</button>`,
      ).join("");
      return `${mark}<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
    <div role="group" aria-label="Appliances today or tonight" style="display:inline-flex;gap:2px;padding:2px;border-radius:10px;border:1px solid ${C.track}">${seg}</div>
    <div style="font-size:13px;color:${C.muted};white-space:normal;text-align:right">${el.__status}</div></div>${body}`;
    },
    FORMS.appliances,
  );

  defineCard(
    "solar-energy-insights-forecast-trust",
    "Can I trust the forecast?",
    "How far the forecast held at 18:00, 21:00, 06:00 and 12:00.",
    function (states, hass) {
      const el = this;
      const { C, attr, head, sub } = window.SolarDash.ui(this, hass, states);
      const ID = own("forecast_checkpoints");
      const v = states[ID]?.attributes;
      if (!v)
        return (
          head("mdi:target-account", "Can I trust the forecast?") +
          sub("Waiting for Solar Energy Insights.")
        );
      if (v.needs_solar_counter)
        return (
          head("mdi:target-account", "Can I trust the forecast?") +
          sub(
            "Needs the solar energy counter: Settings › Devices & services › Solar Energy Insights › Configure › Solar energy.",
          )
        );
      const k = (x) =>
        x === null || x === undefined
          ? "–"
          : x >= 10
            ? x.toFixed(0)
            : x.toFixed(1);
      const pct = (x) => Math.round(x * 100) + "%";
      const S = v.scores || {};
      const ROWS = [
        ["18:00", "for tomorrow"],
        ["21:00", "for tomorrow"],
        ["06:00", "for today"],
        ["12:00", "for the afternoon"],
      ];
      const only = (this._config || {}).checkpoints;
      const SHOWN =
        Array.isArray(only) && only.length
          ? ROWS.filter(([n]) => only.includes(n))
          : ROWS;
      const lean = (b) =>
        Math.abs(b) < 0.3
          ? "no clear lean"
          : b > 0
            ? `${k(b)} kWh optimistic`
            : `${k(-b)} kWh pessimistic`;
      const row = ([name, what]) => {
        const s = S[name] || { days: 0 };
        if (s.typical_kwh === null || s.typical_kwh === undefined)
          return `<div style="display:flex;justify-content:space-between;padding:7px 0;border-top:1px solid ${
            C.track
          }">
      <span style="color:${C.text}">${name} <span style="color:${
        C.muted
      };font-size:12px">${what}</span></span>
      <span style="color:${C.muted};font-size:12px">collecting: ${
        s.days || 0
      } of 10 days</span></div>`;
        const groups = ["sunny", "mixed", "dull"]
          .map((g) =>
            s.groups?.[g]?.typical_kwh != null
              ? `${g} ±${k(s.groups[g].typical_kwh)}`
              : "",
          )
          .filter(Boolean)
          .join(" · ");
        const ly =
          s.last_year?.typical_kwh != null
            ? `this time last year ±${k(s.last_year.typical_kwh)}`
            : "";
        return `<div style="padding:7px 0;border-top:1px solid ${C.track}">
    <div style="display:flex;justify-content:space-between;align-items:baseline">
      <span style="color:${C.text}">${name} <span style="color:${
        C.muted
      };font-size:12px">${what}</span></span>
      <span style="color:${C.text};font-size:15px">±${k(s.typical_kwh)} kWh${
        s.typical_share != null
          ? ` <span style="color:${C.muted};font-size:11px">(${pct(
              s.typical_share,
            )} of a day)</span>`
          : ""
      }</span></div>
    <div style="font-size:11px;color:${
      C.muted
    };line-height:1.45;margin-top:2px;white-space:normal">
      ${[lean(s.bias_kwh), `${pct(s.in_range)} inside its range`, groups, ly]
        .filter(Boolean)
        .join(" · ")}</div></div>`;
      };
      const wait = (label, w, early, late) =>
        !w || w.pays === null
          ? ""
          : w.pays
            ? `Waiting from ${early} to ${late} cuts the typical miss from ±${k(
                w.early_kwh,
              )} to ±${k(w.late_kwh)} kWh.`
            : `Waiting from ${early} to ${late} barely helps (±${k(
                w.early_kwh,
              )} → ±${k(w.late_kwh)} kWh).`;
      const waits = [
        wait("", S.waiting?.["21:00 vs 18:00"], "18:00", "21:00"),
        wait("", S.waiting?.["12:00 vs 06:00"], "06:00", "12:00"),
      ].filter(Boolean);
      const frozen = (when, label) =>
        Object.entries(v[when] || {})
          .sort()
          .map(
            ([n, f]) =>
              `${n} ${k(f.forecast_kwh)} kWh${
                n === "12:00" ? " from noon" : ""
              }`,
          )
          .join(" · ");
      const today = frozen("today"),
        tomorrow = frozen("tomorrow");
      const days = (S["06:00"] || {}).days || 0;
      // The signals on trial: used once they beat luck, until then only watched
      const trials = (t) => {
        const all = [...(t?.sun || []), ...(t?.house || [])];
        if (!all.length) return "";
        const NEEDS = 30;
        const used = [
          ...new Set(all.filter((x) => x.used).map((x) => x.signal)),
        ];
        const rest = [...new Set(all.map((x) => x.signal))].filter(
          (x) => !used.includes(x),
        );
        const collecting = rest.filter((id) =>
          all.every((x) => x.signal !== id || typeof x.gain_pct !== "number"),
        );
        const days = Math.max(
          0,
          ...all
            .filter((x) => collecting.includes(x.signal))
            .map((x) => x.days || 0),
        );
        const names = used.map((id) =>
          esc(states[id]?.attributes?.friendly_name || id),
        );
        const count = (n) => `${n} signal${n === 1 ? "" : "s"}`;
        const tried = rest.length - collecting.length;
        return sub(
          [
            used.length ? `It also uses ${names.join(", ")}.` : "",
            collecting.length
              ? `${count(
                  collecting.length,
                )} on trial, ${days} of ${NEEDS} days recorded.`
              : "",
            tried ? `${count(tried)} tried, no better than luck so far.` : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
      };
      // How following the last days' miss does against Solcast as it is
      const correction = () => {
        if ((this._config || {}).correction === false) return "";
        const id = own("forecast_correction");
        const a = states[id]?.attributes;
        if (!a) return "";
        const learned = a.days ?? 0,
          active = !!a.active;
        const gain = parseFloat(states[id].state);
        const title = `<div style="display:flex;justify-content:space-between;align-items:baseline;padding-top:9px;border-top:1px solid ${
          C.track
        }"><span style="color:${
          C.text
        }">Solcast on your roof</span><span style="color:${
          C.muted
        };font-size:12px">${
          active
            ? "in use"
            : learned < 14
              ? `${learned} of 14 mornings`
              : "not in use"
        }</span></div>`;
        if (!active && learned < 14)
          return (
            title +
            `<div style="height:10px;border-radius:5px;background:${
              C.track
            };margin:8px 0 4px"><div style="height:10px;border-radius:5px;width:${Math.round(
              (learned / 14) * 100,
            )}%;background:${C.typical}"></div></div>` +
            sub(
              "Learning: each morning’s forecast is held against what the panels made. After 14 mornings, grey days lower the next forecast if that helps.",
            )
          );
        const k1 = (v) => (parseFloat(v) || 0).toFixed(1);
        const misses = `${k1(
          a.corrected_error_kwh,
        )} kWh a day against Solcast’s ${k1(a.raw_error_kwh)}`;
        return (
          title +
          sub(
            active
              ? `In the morning, the last two days’ miss lowers the forecast after grey days. That cuts the miss by ${
                  isNaN(gain) ? "–" : Math.round(gain)
                } %: ${misses}.`
              : `Following the last two days doesn’t beat Solcast on your days: ${misses}.`,
          ) +
          (a.follows
            ? sub(
                `Through the day, it follows what the panels made in the last hours, by weights learned from ${a.estimate_days} days.`,
              )
            : "") +
          trials(a.trials)
        );
      };
      return (
        head(
          "mdi:target-account",
          "Can I trust the forecast?",
          days ? `${days} days scored` : "",
        ) +
        SHOWN.map(row).join("") +
        correction() +
        ((this._config || {}).footnotes === false
          ? ""
          : (waits.length ? sub(waits.join("<br>")) : "") +
            sub(
              [
                today ? `Frozen for today: ${today}` : "",
                tomorrow ? `for tomorrow: ${tomorrow}` : "",
              ]
                .filter(Boolean)
                .join(" · ") +
                "<br>± is the typical miss over the last 30 days; the range is Solcast’s low-to-high.",
            ))
      );
    },
    FORMS.forecastTrust,
  );

  // The scenario lab's settings: [key, config key, default]. What the sliders and
  // fields are set to is kept per dashboard and card, so a reload keeps them.
  const LAB_MAX_FLOW = 70;
  const LAB_KEYS = [
    ["battery", "extra_battery_kwh", 0],
    ["loss", "heat_loss_w_per_k", 0],
    ["limit", "heating_limit_c", 15],
    ["water", "hot_water_kwh_per_day", 8],
    ["flow", "design_flow_c", 45],
    ["kw", "heat_pump_kw", 0],
    ["cop", "rated_cop", 0],
    ["noon", "hot_water_at_noon", false],
    ["gas", "gas_price", 0],
    ["bill", "gas_kwh_per_year", 0],
  ];
  // The flow temperature that House Fingerprint measured for the house, if that
  // integration is installed too, and the coldest day it is for.
  const measuredFlow = (hass) => {
    const id = Object.keys(hass?.entities || {}).find((e) => {
      const { platform, translation_key } = hass.entities[e];
      return (
        platform === "house_fingerprint" && translation_key === "needed_flow"
      );
    });
    const state = hass?.states?.[id];
    const flow = Math.round(parseFloat(state?.state));
    return Number.isFinite(flow)
      ? {
          flow: Math.min(flow, LAB_MAX_FLOW),
          outdoor: state.attributes.design_temperature,
        }
      : null;
  };
  const labStart = (cfg, hass) => {
    const out = {};
    LAB_KEYS.forEach(([k, c, d]) => {
      const v = cfg[c];
      out[k] =
        typeof d === "boolean"
          ? v === undefined
            ? d
            : !!v
          : v === undefined || v === null || v === ""
            ? d
            : +v;
    });
    if (cfg.design_flow_c === undefined)
      out.flow = measuredFlow(hass)?.flow ?? out.flow;
    return out;
  };
  const labStoreKey = (cfg) => {
    let h = 0;
    const s = JSON.stringify(cfg, Object.keys(cfg).sort());
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    const page = (typeof location !== "undefined" && location.pathname) || "";
    return `solarDash.scenarioLab:${page}:${(h >>> 0).toString(36)}`;
  };
  const labLoad = (cfg, hass) => {
    const lab = labStart(cfg, hass);
    try {
      const saved = JSON.parse(
        window.localStorage.getItem(labStoreKey(cfg)) || "null",
      );
      if (saved && typeof saved === "object")
        LAB_KEYS.forEach(([k, , d]) => {
          if (k in saved && typeof saved[k] === typeof d) lab[k] = saved[k];
        });
    } catch (x) {}
    return lab;
  };
  const labSave = (cfg, lab) => {
    try {
      window.localStorage.setItem(labStoreKey(cfg), JSON.stringify(lab));
    } catch (x) {}
  };
  const labForget = (cfg) => {
    try {
      window.localStorage.removeItem(labStoreKey(cfg));
    } catch (x) {}
  };
  // What a slider shows while it moves, before anything is asked again.
  const LAB_SHOW = {
    battery: (v) => (v ? `+${v} kWh` : "none"),
    loss: (v) => (v ? `${v} W/K` : "no heat pump"),
    limit: (v) => `${v} °C`,
    water: (v) => (v ? `${v} kWh a day` : "none"),
    flow: (v) => `${v} °C`,
    kw: (v) => (v ? `${v} kW` : "always enough"),
    cop: (v) => (v ? `${v}` : "an average one"),
  };
  // The yearly heat for a heat loss and heating limit, from the degree-hours of
  // the last answer: heat = heat loss × degree-hours (VDI 4710).
  const labHeat = (r, loss, limit) => {
    const dh = r && r.degree_hours;
    if (!dh || !loss) return null;
    const lo = Math.floor(limit),
      hi = Math.ceil(limit);
    const a = dh[String(lo)],
      b = dh[String(hi)];
    if (a === undefined || b === undefined) return null;
    const kh = a + (b - a) * (limit - lo);
    return (loss * kh) / 1000;
  };
  // An effective heat loss from a year's gas: the useful heat less the hot
  // water's, over the year's G20/15 degree-hours.
  const labFromBill = (r, gasKwh, water, efficiency) => {
    const dh = r && r.degree_hours_g20_15;
    if (!dh || !gasKwh) return null;
    const heat = gasKwh * efficiency - water * 365;
    return heat > 0 ? (heat * 1000) / dh : null;
  };
  const MONTHS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

  defineCard(
    "solar-energy-insights-scenario-lab",
    "Scenario lab",
    "A year in your house again, with a bigger battery or a heat pump.",
    function (states, hass) {
      const el = this;
      const { W, C, sub, head } = window.SolarDash.ui(this, hass, states);
      const cfg = el._config || {};
      if (el._labFor !== cfg) {
        el._labFor = cfg;
        el._lab = labLoad(cfg, hass);
      }
      const lab = el._lab;
      const ui = (el._labUi = el._labUi || { open: {} });
      const n = (v, d = 0) =>
        (+v).toLocaleString(undefined, {
          maximumFractionDigits: d,
          minimumFractionDigits: d,
        });
      const money = (v) =>
        (+v).toLocaleString(undefined, {
          style: "currency",
          currency: hass?.config?.currency || "EUR",
          maximumFractionDigits: 0,
        });
      const efficiency = +cfg.boiler_efficiency || 0.9;
      // The measured flow temperature belongs to its own coldest day. One that
      // is set by hand does not.
      const measured = measuredFlow(hass);
      const designOutdoor =
        cfg.design_outdoor_c ??
        (measured?.flow === lab.flow ? measured.outdoor : undefined);
      const pump = lab.loss > 0;
      const params = {
        extra_battery_kwh: lab.battery,
        heat_loss_w_per_k: lab.loss,
        ...(pump
          ? {
              heating_limit_c: lab.limit,
              hot_water_kwh_per_day: lab.water,
              design_flow_c: lab.flow,
              hot_water_at_noon: lab.noon,
              ...(designOutdoor !== undefined
                ? { design_outdoor_c: +designOutdoor }
                : {}),
              ...(lab.kw ? { heat_pump_kw: lab.kw } : {}),
              ...(lab.cop ? { rated_cop: lab.cop } : {}),
              ...(lab.gas
                ? {
                    gas_price: lab.gas,
                    boiler_efficiency: efficiency,
                    gas_standing_charge: +cfg.gas_standing_charge || 0,
                  }
                : {}),
            }
          : {}),
        ...(cfg.battery_price_per_kwh && lab.battery
          ? { battery_price: cfg.battery_price_per_kwh * lab.battery }
          : {}),
        ...(lab.battery && cfg.battery_curve !== false
          ? { battery_curve: true }
          : {}),
      };
      const key = JSON.stringify(params);
      const cache = (W.scenarios = W.scenarios || {});
      const c = cache[key];
      // A failed replay is tried again after 5 s, then twice as long each time.
      const age = c?.error ? c.retryS * 1000 : 3600e3;
      if ((!c || (!c.pending && Date.now() - c.t > age)) && hass?.callWS) {
        // Answers for other settings are dropped once old: each card keeps its
        // last answer itself (el._labLast).
        Object.keys(cache)
          .filter((k) => !cache[k].pending && Date.now() - cache[k].t > 600e3)
          .forEach((k) => delete cache[k]);
        cache[key] = { ...(c || {}), t: Date.now(), pending: true };
        within(
          hass.callWS({
            type: "call_service",
            domain: "solar_energy_insights",
            service: "scenario",
            service_data: params,
            return_response: true,
          }),
          120e3,
          "The replay",
        )
          .then((x) => (cache[key] = { t: Date.now(), data: x.response }))
          .catch((e) => {
            const retryS = Math.min(c?.error ? c.retryS * 2 : 5, 600);
            cache[key] = {
              t: Date.now(),
              error: String(e?.message || e),
              retryS,
            };
            setTimeout(() => wake(), retryS * 1000 + 50);
          })
          .finally(() => wake());
      }
      // While a new answer comes, the last one stays, so the card doesn't jump.
      if (c?.data) el._labLast = c.data;
      const shown = c?.data || el._labLast || null;

      const estimate = (k, v) => {
        const loss = k === "loss" ? v : lab.loss,
          limit = k === "limit" ? v : lab.limit,
          water = k === "water" ? v : lab.water;
        const parts = [];
        const heat = labHeat(shown, loss, limit);
        if (heat !== null) parts.push(`≈ ${n(heat)} kWh of heating`);
        if (loss && water)
          parts.push(`${n(water * 365)} kWh of hot water a year`);
        return parts.join(" + ");
      };
      const billText = (gasKwh) => {
        const h = labFromBill(shown, gasKwh, lab.water, efficiency);
        return h === null
          ? "Enter a year’s gas to work out today’s heat loss."
          : `Today’s house: about <b>${n(h)} W/K</b>, at ${Math.round(
              efficiency * 100,
            )}% boiler efficiency, less the hot water, over this year’s weather.`;
      };
      // The listeners outlive this drawing: they read the card's state as it is.
      el._labFns = { estimate, billText, efficiency };
      if (!el._labListen && el.shadowRoot) {
        el._labListen = true;
        const root = el.shadowRoot;
        const fns = () => el._labFns;
        const out = (k, text) => {
          const o = root.querySelector(`[data-out="${k}"]`);
          if (o) o.textContent = text;
        };
        // While dragging, only the readouts change: redrawing would drop the thumb.
        root.addEventListener("input", (ev) => {
          const t = ev.target,
            k = t?.dataset?.lab;
          if (!k) return;
          const v = +t.value;
          if (LAB_SHOW[k]) out(k, LAB_SHOW[k](v));
          if (["loss", "limit", "water"].includes(k))
            out("estimate", fns().estimate(k, v));
          if (k === "bill") {
            const o = root.querySelector('[data-out="bill"]');
            if (o) o.innerHTML = fns().billText(v);
          }
        });
        root.addEventListener("change", (ev) => {
          const t = ev.target,
            k = t?.dataset?.lab;
          if (!k) return;
          el._lab[k] = t.type === "checkbox" ? !!t.checked : +t.value || 0;
          labSave(el._config || {}, el._lab);
          el.requestUpdate();
        });
        root.addEventListener("click", (ev) => {
          const act = ev.target?.closest?.("[data-act]")?.dataset?.act;
          const now = el._config || {},
            l = el._lab;
          if (act === "reset") {
            labForget(now);
            el._lab = labStart(now, el.hass);
            el.requestUpdate();
          } else if (act === "use-bill") {
            const h = labFromBill(
              el._labLast,
              l.bill,
              l.water,
              fns().efficiency,
            );
            if (h) {
              l.loss = Math.round(h / 5) * 5;
              labSave(now, l);
              el.requestUpdate();
            }
          }
        });
        // A section opened stays open when the answer redraws the card.
        root.addEventListener(
          "toggle",
          (ev) => {
            const k = ev.target?.dataset?.section;
            if (k) ui.open[k] = ev.target.open;
          },
          true,
        );
      }

      const slider = (k, label, min, max, step, hint = "") =>
        `<label style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;font-size:13px;color:${
          C.text
        };margin:8px 0 4px">${label}<output data-out="${k}" style="color:${
          C.text
        };font-variant-numeric:tabular-nums;font-weight:500">${LAB_SHOW[k](
          lab[k],
        )}</output><input type="range" data-lab="${k}" min="${min}" max="${max}" step="${step}" value="${
          lab[k]
        }" aria-label="${label}" style="grid-column:1 / -1;width:100%;margin:2px 0;accent-color:var(--primary-color, ${
          C.typical
        })">${
          hint
            ? `<span style="grid-column:1 / -1;font-size:11px;color:${C.muted};white-space:normal">${hint}</span>`
            : ""
        }</label>`;
      const box = (k, label, step, unit) =>
        `<label style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;color:${
          C.text
        };margin:6px 0">${label}<span style="display:flex;align-items:center;gap:4px;color:${
          C.muted
        }"><input type="number" data-lab="${k}" min="0" step="${step}" value="${
          lab[k] || ""
        }" aria-label="${label}" style="width:84px;font:inherit;padding:3px 6px;border-radius:6px;border:1px solid ${
          C.track
        };background:transparent;color:${
          C.text
        };text-align:right">${unit}</span></label>`;
      const section = (k, title, body) =>
        `<details data-section="${k}"${
          ui.open[k] ? " open" : ""
        } style="margin:6px 0;border-top:1px solid ${
          C.track
        };padding-top:6px"><summary style="cursor:pointer;font-size:12px;color:${
          C.muted
        }">${title}</summary>${body}</details>`;

      const heatControls = pump
        ? slider(
            "limit",
            "Heating limit",
            8,
            18,
            0.5,
            "About 15 °C for the house as it is, 12–13 °C once well insulated.",
          ) +
          slider(
            "water",
            "Hot water heat",
            0,
            20,
            0.5,
            "About 2 kWh a day per person.",
          ) +
          `<div data-out="estimate" style="font-size:12px;color:${
            C.muted
          };white-space:normal;margin:2px 0 4px">${estimate()}</div>` +
          section(
            "pump",
            "The heat pump itself",
            slider(
              "flow",
              "Flow temperature on the coldest day",
              30,
              LAB_MAX_FLOW,
              1,
            ) +
              slider(
                "kw",
                "Heat pump size",
                0,
                16,
                0.5,
                "Above it, a heating rod adds the rest.",
              ) +
              slider(
                "cop",
                "COP at A2/W35, from its datasheet",
                0,
                6,
                0.1,
                "0 for an average heat pump.",
              ) +
              `<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:${
                C.text
              };margin:8px 0"><input type="checkbox" data-lab="noon"${
                lab.noon ? " checked" : ""
              }>Heat the hot water in the sunniest hours</label>`,
          ) +
          section(
            "gas",
            "Against gas, and from your gas bill",
            box("gas", "Gas price", 0.001, "€/kWh") +
              box("bill", "Gas a year, today", 100, "kWh") +
              `<div style="display:flex;gap:8px;align-items:flex-start;justify-content:space-between"><div data-out="bill" style="font-size:12px;color:${
                C.muted
              };white-space:normal">${billText(lab.bill)}</div>${
                labFromBill(shown, lab.bill, lab.water, efficiency)
                  ? `<button type="button" data-act="use-bill" style="border:0;font:inherit;font-size:12px;padding:4px 10px;border-radius:8px;cursor:pointer;background:${C.track};color:${C.text}">Use</button>`
                  : ""
              }</div>`,
          )
        : "";
      const controls =
        slider("battery", "Extra battery", 0, +cfg.max_battery_kwh || 20, 0.5) +
        slider(
          "loss",
          "Heat pump: the house’s heat loss",
          0,
          +cfg.max_heat_loss || 400,
          5,
          pump
            ? ""
            : "The effective heat loss, as from a heating bill: lower than a heat-load calculation’s.",
        ) +
        heatControls;
      const year = shown?.year;
      const top = head(
        "mdi:flask-outline",
        "Scenario lab",
        year
          ? year.filled && year.filled_days
            ? `${n(year.measured_days)} days recorded, ${n(
                year.filled_days,
              )} filled`
            : `${n(year.measured_days)} days`
          : "a year in your house",
      );
      if (!shown)
        return (
          top +
          controls +
          sub(
            c?.error
              ? "Could not replay the year: " + c.error
              : "Replaying your year…",
          )
        );

      const row = (label, now, changed, better) =>
        `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:12px;font-size:13px;padding:4px 0;border-top:1px solid ${
          C.track
        }"><span style="color:${
          C.muted
        };white-space:normal">${label}</span><span style="color:${
          C.muted
        };text-align:right">${now}</span><span style="text-align:right;color:${
          better === null ? C.text : better ? C.ok : C.heavy
        }">${changed}</span></div>`;
      const a = shown.now,
        b = shown.changed;
      const withPump = b.heat_pump_kwh > 0;
      const rows =
        `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:12px;font-size:11px;color:${C.muted};margin-top:10px"><span>a year</span><span style="text-align:right">as it is</span><span style="text-align:right">with it</span></div>` +
        row(
          "Bought from the grid",
          n(a.import_kwh) + " kWh",
          n(b.import_kwh) + " kWh",
          b.import_kwh <= a.import_kwh,
        ) +
        row(
          "Exported",
          n(a.export_kwh) + " kWh",
          n(b.export_kwh) + " kWh",
          null,
        ) +
        row(
          "Self-sufficiency",
          n(a.self_sufficiency_pct) + "%",
          n(b.self_sufficiency_pct) + "%",
          b.self_sufficiency_pct >= a.self_sufficiency_pct,
        ) +
        row(
          "Nights without the grid",
          `${a.nights_off_grid} of ${a.nights}`,
          `${b.nights_off_grid} of ${b.nights}`,
          b.nights_off_grid >= a.nights_off_grid,
        ) +
        (lab.battery
          ? row(
              "Battery cycles",
              n(a.battery_cycles),
              n(b.battery_cycles),
              null,
            )
          : "") +
        (withPump
          ? row(
              "Heat: rooms + hot water",
              "",
              `${n(b.space_heat_kwh)} + ${n(b.hot_water_heat_kwh)} kWh`,
              null,
            ) +
            row(
              "Heat pump electricity",
              "",
              `${n(b.heat_pump_kwh)} kWh${
                b.seasonal_cop ? `, SPF ${n(b.seasonal_cop, 1)}` : ""
              }`,
              null,
            ) +
            row(
              "Of it from the roof",
              "",
              `${n(shown.heat_pump_solar_pct)}%`,
              null,
            ) +
            (b.heating_rod_kwh
              ? row(
                  "Of it the heating rod",
                  "",
                  `${n(b.heating_rod_kwh)} kWh`,
                  false,
                )
              : "")
          : "");

      // The year by month: the heat pump's electricity, from the roof and from
      // the grid; without one, what is bought, as it is and with the change.
      const months = shown.months || [];
      const chart = (() => {
        if (months.length < 2) return "";
        const W_ = 240,
          H_ = 64,
          gap = 3,
          bw = (W_ - gap * 11) / 12;
        const byMonth = {};
        months.forEach((m) => (byMonth[m.month] = m));
        const top_ = Math.max(
          1,
          ...months.map((m) =>
            withPump
              ? m.heat_pump_kwh
              : Math.max(m.import_now_kwh, m.import_kwh),
          ),
        );
        const y = (v) => (H_ * v) / top_;
        let bars = "";
        for (let i = 0; i < 12; i++) {
          const m = byMonth[i + 1];
          const x = i * (bw + gap);
          if (m) {
            const op = m.measured_pct < 50 ? 0.45 : 1;
            if (withPump) {
              const roof = y(m.heat_pump_solar_kwh),
                all = y(m.heat_pump_kwh);
              bars += `<rect x="${x}" y="${H_ - all}" width="${bw}" height="${
                all - roof
              }" rx="1.5" fill="${
                C.heavy
              }" opacity="${op}"/><rect x="${x}" y="${
                H_ - roof
              }" width="${bw}" height="${roof}" rx="1.5" fill="${
                C.ok
              }" opacity="${op}"/>`;
            } else {
              const hn = y(m.import_now_kwh),
                hc = y(m.import_kwh);
              bars += `<rect x="${x}" y="${H_ - hn}" width="${
                bw / 2
              }" height="${hn}" rx="1.5" fill="${
                C.muted
              }" opacity="${op}"/><rect x="${x + bw / 2}" y="${
                H_ - hc
              }" width="${bw / 2}" height="${hc}" rx="1.5" fill="${
                C.typical
              }" opacity="${op}"/>`;
            }
          }
          bars += `<text x="${x + bw / 2}" y="${
            H_ + 11
          }" font-size="8" text-anchor="middle" fill="${C.muted}">${
            MONTHS[i]
          }</text>`;
        }
        const key = withPump
          ? `<span style="color:${C.ok}">■</span> from the roof <span style="color:${C.heavy}">■</span> from the grid`
          : `<span style="color:${C.muted}">■</span> bought as it is <span style="color:${C.typical}">■</span> with it`;
        const lighter = months.some((m) => m.measured_pct < 50)
          ? " · lighter: filled months"
          : "";
        return `<div style="margin-top:12px"><div style="font-size:11px;color:${
          C.muted
        };margin-bottom:4px;white-space:normal">${
          withPump ? "Heat pump electricity" : "Bought"
        } by month: ${key}${lighter}</div><svg viewBox="0 0 ${W_} ${
          H_ + 14
        }" width="100%" role="img" aria-label="By month">${bars}</svg></div>`;
      })();

      const lines = [];
      if (!lab.battery && !lab.loss)
        lines.push("Move a slider to see what would change.");
      if (lab.battery) {
        const s = shown.battery_saving_per_year;
        lines.push(
          s > 0
            ? `${n(lab.battery, 1)} kWh more battery saves about <b>${money(
                s,
              )}</b> a year${
                shown.payback_years
                  ? `, paid back in ${n(shown.payback_years, 1)} years`
                  : ""
              }.`
            : `${n(
                lab.battery,
                1,
              )} kWh more battery would save next to nothing.`,
        );
      }
      if (withPump) {
        const cost = shown.heat_pump_cost_per_year;
        const gas = shown.gas;
        lines.push(
          gas
            ? gas.saving_per_year >= 0
              ? `The heat pump adds about ${money(
                  cost,
                )} a year to the electricity bill; gas for the same heat costs ${money(
                  gas.cost_per_year,
                )}: it saves about <b>${money(gas.saving_per_year)}</b> a year.`
              : `The heat pump adds about ${money(
                  cost,
                )} a year to the electricity bill, ${money(
                  -gas.saving_per_year,
                )} more than gas for the same heat (${money(
                  gas.cost_per_year,
                )}).`
            : `The heat pump adds about <b>${money(
                cost,
              )}</b> a year to the electricity bill, in place of the heating you use now.`,
        );
      }
      const verdict = `<div style="font-size:14px;color:${
        C.text
      };margin-top:10px;white-space:normal;line-height:1.45">${lines.join(
        "<br>",
      )}</div>`;
      const filled = year?.filled && year.filled_days;
      const notes = [
        filled
          ? `Your last ${n(
              year.measured_days,
            )} recorded days, with the other ${n(
              year.filled_days,
            )} borrowed from recorded days with a similar sun${
              year.measured_temperature_pct >= 50
                ? " and weather, at your thermometer’s own temperatures"
                : ", moved to their season"
            }.`
          : `Your last ${n(shown.days)} recorded days, scaled to a year${
              shown.days < 330
                ? ": with no winter in them, a heat pump comes out too small and too sunny"
                : ""
            }.`,
        `At ${n(shown.price * 100, 1)} ct bought and ${n(
          shown.feed_in * 100,
          1,
        )} ct exported.`,
        withPump
          ? "Heat: the heat loss times the degree-hours below the heating limit. COP: the published curve of real air-source heat pumps, at the flow temperature the heating curve asks for."
          : "",
        `<button type="button" data-act="reset" style="border:0;padding:0;font:inherit;background:none;color:${C.muted};text-decoration:underline;cursor:pointer">Back to the card’s settings</button>`,
      ];
      // Each size of extra battery on its own: what it saves a year, and with a
      // price, what it must save to pay for itself in 15 years.
      const sizes = (() => {
        const pts = shown.battery_curve;
        if (!lab.battery || !Array.isArray(pts) || pts.length < 2) return "";
        const per = +cfg.battery_price_per_kwh || 0;
        const W_ = 320,
          H_ = 110,
          xmax = Math.max(...pts.map((p) => p.kwh)),
          vmax =
            Math.max(
              ...pts.map((p) => p.saving_per_year),
              per ? (per * xmax) / 15 : 0,
              1,
            ) * 1.1;
        const X = (k) => (k / xmax) * W_,
          Y = (v) => H_ - (Math.max(v, 0) / vmax) * H_;
        const line = [[0, 0], ...pts.map((p) => [p.kwh, p.saving_per_year])]
          .map(([k, v]) => `${X(k).toFixed(1)},${Y(v).toFixed(1)}`)
          .join(" ");
        const here = pts.find((p) => p.kwh === lab.battery);
        const next = pts.find((p) => p.kwh > lab.battery);
        const need = per
          ? `<line x1="0" y1="${H_}" x2="${W_}" y2="${Y(
              (per * xmax) / 15,
            ).toFixed(1)}" stroke="${C.faint}" stroke-dasharray="4 3"/>`
          : "";
        const dot = here
          ? `<circle cx="${X(here.kwh).toFixed(1)}" cy="${Y(
              here.saving_per_year,
            ).toFixed(1)}" r="4.5" fill="${C.ok}"/>`
          : "";
        const ticks = [0, xmax / 4, xmax / 2, (3 * xmax) / 4, xmax]
          .map(
            (k) =>
              `<text x="${X(k).toFixed(1)}" y="${H_ + 13}" fill="${
                C.muted
              }" font-size="10" text-anchor="${
                k === 0 ? "start" : k === xmax ? "end" : "middle"
              }">+${n(k)}</text>`,
          )
          .join("");
        const step =
          here && next
            ? `Going from +${n(here.kwh, here.kwh % 1 ? 1 : 0)} to +${n(
                next.kwh,
                next.kwh % 1 ? 1 : 0,
              )} kWh adds about ${money(
                next.saving_per_year - here.saving_per_year,
              )} a year.`
            : "";
        return `<div style="margin-top:14px"><div style="font-size:12px;color:${
          C.muted
        }">Saving per year by extra battery, on its own</div><svg viewBox="-2 -6 ${
          W_ + 4
        } ${
          H_ + 20
        }" width="100%" role="img" aria-label="Saving per year by extra battery">
  <line x1="0" y1="${H_}" x2="${W_}" y2="${H_}" stroke="${C.track}"/>${need}
  <polyline points="${line}" fill="none" stroke="${
    C.heavy
  }" stroke-width="2.5" stroke-linejoin="round"/>${dot}${ticks}</svg>${sub(
    [
      step,
      per
        ? "Dashed: what each size must save to pay for itself in 15 years."
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  )}</div>`;
      })();
      return (
        top +
        controls +
        rows +
        chart +
        verdict +
        sizes +
        sub(notes.filter(Boolean).join(" "))
      );
    },
    FORMS.scenarioLab,
  );

  // ── Cards that began as dashboard tiles: what they share ──────────────────
  const TILE = {
    sol: "#f5b83d",
    load: "#4c7cf3",
    bat: "#8be36a",
    fc: "#5ac8fa",
  };
  const STRING_COLOURS = [
    "#f5b83d",
    "#f0742e",
    "#8b5cf6",
    "#5ac8fa",
    "#ff6b6b",
    "#ffd60a",
  ];
  const stringColour = (i) => STRING_COLOURS[i % STRING_COLOURS.length];
  // Drawn at the card's real width, so the text stays the same size on a phone
  // and on a desktop.
  const widthOf = (el) => {
    if (!el.__ro && typeof ResizeObserver === "function") {
      el.__ro = new ResizeObserver(() => {
        const w = el.offsetWidth;
        if (w && Math.abs(w - (el.__w || 0)) > 16) {
          el.__w = w;
          el.requestUpdate();
        }
      });
      el.__ro.observe(el);
    }
    return Math.max(
      280,
      Math.min(1200, (el.__w || el.offsetWidth || 420) - 32),
    );
  };
  // Taps on the card's marked parts. Pointer events, as in the app a click
  // may never follow a touch.
  const onTap = (el, pick) => {
    if (el.__tap || !el.addEventListener) return;
    el.__tap = true;
    let down = null,
      last = 0;
    el.addEventListener(
      "pointerdown",
      (ev) => {
        down = { x: ev.clientX, y: ev.clientY };
      },
      true,
    );
    el.addEventListener(
      "pointerup",
      (ev) => {
        const d = down;
        down = null;
        if (
          d &&
          Math.hypot(ev.clientX - d.x, ev.clientY - d.y) <= 10 &&
          pick(ev)
        )
          last = Date.now();
      },
      true,
    );
    el.addEventListener(
      "click",
      (ev) => {
        if (Date.now() - last > 600) pick(ev);
      },
      true,
    );
  };
  const tappedOn = (ev, attr) =>
    (ev.composedPath ? ev.composedPath() : []).find(
      (x) => x && x.getAttribute && x.getAttribute(attr),
    );
  // An answer kept on the device (SolarGraph.data.keep), or a redraw soon
  // while the chart module loads.
  const keepFor = (el, key, o, fetch) => {
    const K = window.SolarGraph?.data?.keep;
    if (K) return K(key, { ...o, el }, fetch);
    setTimeout(() => el.requestUpdate(), 400);
    return {};
  };
  // A power or energy reading in kW or kWh, whatever unit the sensor uses.
  const scaled = (states, id) => {
    const s = states[id];
    const v = parseFloat(s?.state);
    if (!Number.isFinite(v)) return null;
    const u = s.attributes?.unit_of_measurement || "";
    return /^W(h)?$/.test(u) ? v / 1000 : /^MW(h)?$/.test(u) ? v * 1000 : v;
  };
  const segmented = (items, current, attr, C) =>
    `<div style="display:flex;gap:2px;background:var(--secondary-background-color, #111);border:1px solid ${
      C.track
    };border-radius:9px;padding:2px;flex-shrink:0;-webkit-tap-highlight-color:transparent">${items
      .map(
        ([v, l]) =>
          `<span data-${attr}="${v}" style="font-size:12px;padding:4px 10px;border-radius:7px;cursor:pointer;background:${
            String(current) === String(v)
              ? "var(--sei-seg, rgba(127,127,127,.35))"
              : "transparent"
          };color:${
            String(current) === String(v) ? C.text : C.muted
          }">${l}</span>`,
      )
      .join("")}</div>`;
  const legendKey = (col, txt, kind) =>
    `<span style="display:inline-flex;align-items:center;gap:5px"><span style="display:inline-block;${
      kind === "line"
        ? `width:14px;border-top:3px solid ${col};border-radius:2px`
        : kind === "dash"
          ? `width:14px;border-top:2px dashed ${col}`
          : kind === "dot"
            ? `width:14px;border-top:3px dotted ${col}`
            : `width:9px;height:9px;border-radius:2px;background:${col}`
    }"></span>${txt}</span>`;
  const remembered = (key, fallback, allowed) => {
    let v = fallback;
    try {
      v = localStorage.getItem(key) ?? fallback;
    } catch (x) {
      /* no storage here */
    }
    return allowed.map(String).includes(String(v)) ? v : fallback;
  };
  const remember = (key, v) => {
    try {
      localStorage.setItem(key, String(v));
    } catch (x) {
      /* no storage here */
    }
  };

  /* A full-size chart over the page: pinch or wheel to zoom, drag to pan, tap
     to place the marker, double-tap to reset.
       o.id, o.ranges [[key, label]], o.range, o.legend (html), o.right (a 0–100 %
       axis on the right), o.label (for screen readers),
       o.load(range) → { view: [t0, t1], ext: [a, b], now, yTop, layers, marks, empty }
       o.info(t, answer, range) → the marker's line.
     A layer: { pts: [[t, v]] or for a band [[t, lo, hi]], kind: area|line|band,
     col, w, dash, op, right }. A mark: { t, v, right, col, label }. */
  const zoomPop = (o) => {
    if (typeof document === "undefined" || document.getElementById(o.id))
      return;
    const p2 = (x) => String(x).padStart(2, "0"),
      f1 = (v) => v.toFixed(1);
    const PL = 40,
      PR = o.right ? 36 : 8;
    const muted = "var(--secondary-text-color, #8e8e93)",
      text = "var(--primary-text-color, #fff)",
      track = "var(--divider-color, #2c2c2e)";
    let range = o.range,
      D = null,
      v0 = 0,
      v1 = 1,
      ext = [0, 1],
      hx = null,
      loading = true,
      seq = 0;
    const ov = document.createElement("div");
    ov.id = o.id;
    ov.style.cssText =
      "position:fixed;top:0;left:0;right:0;bottom:0;z-index:9999;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;box-sizing:border-box;-webkit-tap-highlight-color:transparent;" +
      "padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left))";
    ov.innerHTML = `<style>@keyframes zp-spin{to{transform:rotate(360deg)}}
      #${o.id} .zp-spin{position:absolute;top:6px;right:6px;width:18px;height:18px;box-sizing:border-box;border-radius:50%;
        border:2px solid ${track};border-top-color:${text};animation:zp-spin .8s linear infinite;pointer-events:none}
      @media (prefers-reduced-motion:reduce){#${o.id} .zp-spin{animation-duration:2.4s}}</style>
      <div style="background:var(--card-background-color, #1c1c1e);border-radius:16px;width:min(1000px,100%);padding:14px 16px;box-sizing:border-box;color:${text};display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <div class="zp-ranges" style="display:flex;gap:2px;background:var(--secondary-background-color, #111);border:1px solid ${track};border-radius:9px;padding:2px"></div>
          <div style="display:flex;align-items:center;gap:12px">
            <span class="zp-reset" style="font-size:12px;color:${muted};cursor:pointer">Reset zoom</span>
            <span class="zp-close" style="font-size:24px;line-height:1;color:${muted};cursor:pointer;padding:0 4px">×</span></div></div>
        <div class="zp-info" style="font-size:12px;color:${muted};min-height:16px"></div>
        <div style="position:relative"><div class="zp-chart" style="touch-action:none;user-select:none;-webkit-user-select:none;cursor:crosshair"></div>
          <div class="zp-spin" role="status" aria-label="Loading"></div></div>
        <div style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:${muted}">${o.legend}</div>
        <div style="font-size:11px;color:${muted}">Pinch to zoom · drag to pan · tap to place the marker · double-tap to reset</div></div>`;
    document.body.appendChild(ov);
    const $ = (c) => ov.querySelector("." + c),
      c = $("zp-chart"),
      info = $("zp-info");
    const lab = (t) => {
      const d = new Date(t),
        hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
      return v1 - v0 > 30 * 3600e3
        ? `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${hm}`
        : hm;
    };
    const lab2 = (t) => {
      const d = new Date(t);
      return `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${p2(
        d.getHours(),
      )}:${p2(d.getMinutes())}`;
    };
    const draw = () => {
      $("zp-ranges").innerHTML = o.ranges
        .map(
          ([k, l]) =>
            `<span data-r="${k}" style="font-size:12px;padding:4px 10px;border-radius:7px;cursor:pointer;background:${
              range === k
                ? "var(--sei-seg, rgba(127,127,127,.35))"
                : "transparent"
            };color:${range === k ? text : muted}">${l}</span>`,
        )
        .join("");
      const W = Math.max(280, c.clientWidth || 600),
        H = Math.round(Math.min(420, Math.max(220, innerHeight * 0.5)));
      const B = H - 22,
        T = 8,
        pw = W - PL - PR,
        span = v1 - v0;
      const X = (t) => PL + ((t - v0) / span) * pw;
      const yTop = (D && D.yTop) || 0.5;
      const step =
        [0.25, 0.5, 1, 2, 5, 10, 20].find((s) => yTop / s <= 5) || 20;
      const kMax = Math.ceil(yTop / step - 1e-9) * step;
      const Y = (v) => B - (Math.max(0, Math.min(kMax, v)) / kMax) * (B - T);
      const Yp = (v) => B - (Math.max(0, Math.min(100, v)) / 100) * (B - T);
      const g = [
        `<defs><clipPath id="${
          o.id
        }-clip"><rect x="${PL}" y="0" width="${pw}" height="${
          B + 1
        }"/></clipPath></defs>`,
      ];
      for (let v = 0; v <= kMax + 1e-9; v += step)
        g.push(
          `<line x1="${PL}" y1="${f1(Y(v))}" x2="${W - PR}" y2="${f1(
            Y(v),
          )}" stroke="${track}"${v ? ' stroke-dasharray="2 4"' : ""}/>`,
          `<text x="${PL - 5}" y="${f1(
            Y(v) + 4,
          )}" text-anchor="end" font-size="11" fill="${muted}">${+v.toFixed(
            2,
          )}${v === kMax ? " kW" : ""}</text>`,
        );
      if (o.right)
        [0, 50, 100].forEach((p) =>
          g.push(
            `<text x="${W - PR + 5}" y="${f1(
              Yp(p) + 4,
            )}" font-size="11" fill="${
              o.right
            }" fill-opacity=".8">${p} %</text>`,
          ),
        );
      const tz = -new Date(v0).getTimezoneOffset() * 60000;
      const ts =
        [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440]
          .map((m) => m * 60e3)
          .find((s) => span / s <= 7) || 864e5;
      for (let t = Math.ceil((v0 + tz) / ts) * ts - tz; t <= v1; t += ts)
        g.push(
          `<line x1="${f1(X(t))}" y1="${T}" x2="${f1(
            X(t),
          )}" y2="${B}" stroke="${track}" stroke-opacity=".6"/>`,
          `<text x="${f1(X(t))}" y="${
            H - 5
          }" text-anchor="middle" font-size="11" fill="${muted}">${lab(
            t,
          )}</text>`,
        );
      const gl = [];
      const nowT = D ? D.now : Date.now();
      if (nowT > v0)
        gl.push(
          `<rect x="${PL}" y="${T}" width="${f1(
            Math.min(X(nowT), W - PR) - PL,
          )}" height="${B - T}" fill="${text}" fill-opacity=".03"/>`,
        );
      const thin = (a) => {
        const f = a.filter((q) => q[0] >= v0 - 3600e3 && q[0] <= v1 + 3600e3);
        return window.SolarGraph
          ? window.SolarGraph.core.thin(
              f,
              v0,
              v1,
              Math.max(c.clientWidth || 600, 300),
            )
          : f;
      };
      const path = (a, yf, i = 1) =>
        a
          .map((q, k) => `${k ? "L" : "M"}${f1(X(q[0]))} ${f1(yf(q[i]))}`)
          .join(" ");
      ((D && D.layers) || []).forEach((L) => {
        const yf = L.right ? Yp : Y;
        if (L.kind === "band") {
          const a = L.pts.filter(
            (q) => q[0] >= v0 - 3600e3 && q[0] <= v1 + 3600e3,
          );
          if (a.length > 1)
            gl.push(
              `<path d="${path(a, yf, 2)} ${path(
                [...a].reverse(),
                yf,
                1,
              ).replace(/^M/, "L")} Z" fill="${L.col}" fill-opacity="${
                L.op ?? 0.16
              }"/>`,
            );
          return;
        }
        const a = thin(L.pts);
        if (a.length < 2) return;
        if (L.kind === "area")
          gl.push(
            `<path d="${path(a, yf)} L${f1(X(a[a.length - 1][0]))} ${B} L${f1(
              X(a[0][0]),
            )} ${B} Z" fill="${L.col}" fill-opacity="${L.op ?? 0.9}"/>`,
          );
        else
          gl.push(
            `<path d="${path(a, yf)}" fill="none" stroke="${
              L.col
            }" stroke-width="${
              L.w || 2
            }" stroke-linejoin="round" stroke-linecap="round"${
              L.dash ? ` stroke-dasharray="${L.dash}"` : ""
            }${L.op ? ` stroke-opacity="${L.op}"` : ""}/>`,
          );
      });
      ((D && D.marks) || []).forEach((m) => {
        if (!(m.t >= v0 && m.t <= v1)) return;
        const y = (m.right ? Yp : Y)(m.v);
        gl.push(
          `<circle cx="${f1(X(m.t))}" cy="${f1(y)}" r="4" fill="${m.col}"/>`,
          `<text x="${f1(X(m.t))}" y="${f1(
            y - 8,
          )}" text-anchor="middle" font-size="12" font-weight="600" fill="${
            m.col
          }">${m.label}</text>`,
        );
      });
      g.push(`<g clip-path="url(#${o.id}-clip)">${gl.join("")}</g>`);
      if (nowT > v0 && nowT < v1)
        g.push(
          `<line x1="${f1(X(nowT))}" y1="${T}" x2="${f1(
            X(nowT),
          )}" y2="${B}" stroke="${text}" stroke-opacity=".7"/>`,
          `<text x="${f1(X(nowT) + 4)}" y="${
            T + 9
          }" font-size="10" fill="${text}">now</text>`,
        );
      const hov = hx != null && hx >= v0 && hx <= v1;
      if (hov)
        g.push(
          `<line x1="${f1(X(hx))}" y1="${T}" x2="${f1(
            X(hx),
          )}" y2="${B}" stroke="${text}" stroke-opacity=".6" stroke-dasharray="3 3"/>`,
        );
      c.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="display:block;width:100%;height:auto" role="img" aria-label="${
        o.label
      }">${g.join("")}</svg>`;
      $("zp-spin").style.display = loading ? "block" : "none";
      if (loading) info.textContent = "Loading…";
      else if (!D || D.empty) info.textContent = "No data for this range.";
      else if (hov)
        info.innerHTML = [lab2(hx), ...o.info(hx, D, range)].join(" · ");
      else info.textContent = `${lab2(v0)} – ${lab2(v1)}`;
    };
    const load = async () => {
      const my = ++seq;
      loading = true;
      hx = null;
      const first = await Promise.resolve(o.load(range, true)).catch(
        () => null,
      );
      if (my !== seq) return;
      if (first) {
        D = first;
        [v0, v1] = first.view;
        ext = first.ext;
      }
      draw();
      const full = await Promise.resolve(o.load(range, false)).catch(
        () => null,
      );
      if (my !== seq) return;
      if (full) {
        D = full;
        if (!first) {
          [v0, v1] = full.view;
          ext = full.ext;
        }
      }
      loading = false;
      draw();
    };
    const clampV = () => {
      const all = ext[1] - ext[0],
        sp = Math.min(Math.max(v1 - v0, 10 * 60e3), all);
      v0 = Math.min(Math.max(v0, ext[0]), ext[1] - sp);
      v1 = v0 + sp;
    };
    const tAt = (cx) =>
      v0 +
      ((cx - c.getBoundingClientRect().left - PL) /
        Math.max(c.clientWidth - PL - PR, 1)) *
        (v1 - v0);
    const zoomAt = (cx, k) => {
      const a = tAt(cx);
      v0 = a - (a - v0) * k;
      v1 = a + (v1 - a) * k;
      clampV();
      draw();
    };
    const pan = (dx) => {
      const d = (dx / Math.max(c.clientWidth - PL - PR, 1)) * (v1 - v0);
      v0 -= d;
      v1 -= d;
      clampV();
      draw();
    };
    const reset = () => {
      v0 = ext[0];
      v1 = ext[1];
      draw();
    };
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))
          pan(-(e.deltaX || e.deltaY));
        else zoomAt(e.clientX, Math.exp(e.deltaY * 0.0015));
      },
      { passive: false },
    );
    const ptr = new Map();
    let pd = 0,
      moved = 0,
      lastTap = 0;
    const dist = () => {
      if (ptr.size !== 2) return 0;
      const [a, b] = [...ptr.values()];
      return Math.abs(a.x - b.x);
    };
    c.addEventListener("pointerdown", (e) => {
      try {
        c.setPointerCapture(e.pointerId);
      } catch (x) {
        /* not capturable */
      }
      ptr.set(e.pointerId, { x: e.clientX });
      pd = dist();
      if (ptr.size === 1) moved = 0;
    });
    c.addEventListener("pointermove", (e) => {
      const p = ptr.get(e.pointerId);
      if (!p) {
        if (e.pointerType === "mouse") {
          hx = tAt(e.clientX);
          draw();
        }
        return;
      }
      if (ptr.size === 1) {
        const dx = e.clientX - p.x;
        p.x = e.clientX;
        moved += Math.abs(dx);
        pan(dx);
      } else {
        p.x = e.clientX;
        const d = dist(),
          mid = [...ptr.values()].reduce((a, q) => a + q.x, 0) / 2;
        moved += 9;
        if (pd > 0 && d > 0) zoomAt(mid, pd / d);
        pd = d;
      }
    });
    const up = (e) => {
      if (!ptr.delete(e.pointerId)) return;
      pd = 0;
      // A tap places the marker; a second quick one resets the zoom
      if (!ptr.size && moved < 6) {
        if (Date.now() - lastTap < 320) {
          lastTap = 0;
          reset();
        } else {
          lastTap = Date.now();
          hx = tAt(e.clientX);
          draw();
        }
      }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse") {
        hx = null;
        draw();
      }
    });
    c.addEventListener("dblclick", reset);
    const opened = Date.now();
    const onKey = (e) => {
      if (e.key === "Escape") close();
    };
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => draw())
        : null;
    const close = () => {
      document.removeEventListener("keydown", onKey);
      if (ro) ro.disconnect();
      seq++;
      ov.remove();
    };
    document.addEventListener("keydown", onKey);
    ov.addEventListener("click", (e) => {
      if (e.target === ov && Date.now() - opened > 400) close();
    });
    $("zp-close").addEventListener("click", close);
    $("zp-reset").addEventListener("click", reset);
    $("zp-ranges").addEventListener("click", (e) => {
      const k = e.target.getAttribute && e.target.getAttribute("data-r");
      if (k && k !== range) {
        range = k;
        load();
      }
    });
    if (ro) ro.observe(c);
    load();
    return {
      close,
      get answer() {
        return D;
      },
    };
  };

  // Power means from the recorder in kW, with every state since midnight from
  // the history: the popups' data, one series per key.
  const powerSeries = async (hass, ids, first, now, period, rawFrom) => {
    const list = Object.values(ids).filter(Boolean);
    const half = period === "hour" ? 1800e3 : 150e3;
    const SG = window.SolarGraph;
    const [r, raw] = await Promise.all([
      hass.callWS({
        type: "recorder/statistics_during_period",
        start_time: new Date(first).toISOString(),
        end_time: new Date(Math.min(now, rawFrom)).toISOString(),
        statistic_ids: list,
        period,
        types: ["mean"],
        units: { power: "kW" },
      }),
      rawFrom < now && SG?.data?.history
        ? SG.data.history(hass, list, rawFrom, now, { power: "kW" })
        : {},
    ]);
    const out = {};
    // Both come in kW already: the recorder's means by `units`, the history
    // converted by SolarGraph.
    Object.entries(ids).forEach(([k, id]) => {
      if (!id) return;
      out[k] = [
        ...(r?.[id] || [])
          .filter((x) => x.mean !== null && x.mean !== undefined)
          .map((x) => [new Date(x.start).getTime() + half, x.mean])
          .filter((p) => p[0] < rawFrom),
        ...(raw?.[id] || [])
          .filter((p) => p[1] !== null && Number.isFinite(+p[1]))
          .map(([t, v]) => [t, +v]),
      ];
    });
    return out;
  };
  // Adds step series up, each holding its last value: house = solar + grid −
  // battery charging, when no house power sensor is given.
  const addSteps = (lists) => {
    const SG = window.SolarGraph;
    const a = lists.filter((l) => l && l.length);
    if (!a.length) return [];
    if (SG) return SG.core.sumSteps(a);
    const m = new Map();
    a.forEach((l) => l.forEach(([t, v]) => m.set(t, (m.get(t) || 0) + v)));
    return [...m.entries()].sort((x, y) => x[0] - y[0]);
  };
  const negate = (a) => (a || []).map(([t, v]) => [t, -v]);

  // ── Power: the last and next hours of battery, solar, forecast and house ──
  FORMS.power = {
    schema: [
      { name: "house_power", selector: { entity: { domain: "sensor" } } },
      { name: "battery_power", selector: { entity: { domain: "sensor" } } },
      { name: "invert_battery", selector: { boolean: {} } },
      {
        name: "battery_temperature",
        selector: { entity: { domain: "sensor" } },
      },
      {
        name: "battery_modules",
        selector: { entity: { domain: "sensor", multiple: true } },
      },
    ],
    labels: {
      house_power:
        "The house's power (empty: worked out from solar, grid and battery)",
      battery_power: "The battery's power, positive while charging",
      invert_battery: "The battery's power is positive while discharging",
      battery_temperature: "The battery's temperature, for the footer",
      battery_modules: "Each battery module's level, for the footer",
    },
    stub: {},
  };
  // The power sensors the card reads, by role.
  const powerRoles = (cfg, E) => {
    const bat = cfg.battery_power || null;
    const house =
      cfg.house_power ||
      (E.solar_power && E.grid_power && bat ? "derived" : null);
    return {
      soc: E.soc || null,
      sol: E.solar_power || null,
      load: house === "derived" ? null : house,
      bat,
      grid: house === "derived" ? E.grid_power : null,
      derived: house === "derived",
    };
  };
  // Positive while charging, whichever way the sensor counts.
  const charging = (cfg, v) => (cfg.invert_battery ? -v : v);
  const houseOf = (cfg, d) =>
    addSteps([
      d.sol,
      d.grid,
      negate((d.bat || []).map(([t, v]) => [t, charging(cfg, v)])),
    ]).map(([t, v]) => [t, Math.max(v, 0)]);

  defineCard(
    "solar-energy-insights-power",
    "Power",
    "Battery, solar, forecast and house power, the last and next 4 or 24 hours. Tap the chart for a zoomable one.",
    function (states, hass) {
      const el = this,
        SD = window.SolarDash;
      const { C, hm, ws, sub } = SD.ui(el, hass, states);
      const S = SD.config();
      if (!S) return sub("Reading the settings…");
      const cfg = this._config || {};
      const E = S.entities || {};
      const IDS = powerRoles(cfg, E);
      if (!IDS.soc && !IDS.sol)
        return sub(
          "Needs the battery level or the solar power in the integration's settings.",
        );
      const K = { ...TILE, axis: C.muted, sub: C.muted, track: C.track };
      const Wd = widthOf(el);
      const W = (window.__sei = window.__sei || {});

      // 8 h / 48 h: 4 or 24 hours either side of now, remembered on this device
      if (W.powerSpan === undefined)
        W.powerSpan = +remembered("sei_power_span", "24", ["4", "24"]);
      const fcIds = [E.solcast_today, E.solcast_tomorrow].filter(Boolean);
      const forecastAll = () =>
        SD.forecastSlots(states).map((p) => ({ ...p, t: p.t + 900e3 }));
      const plan = ws("plan", "solar_energy_insights/plan", 60);
      const socNow = IDS.soc ? parseFloat(states[IDS.soc]?.state) : NaN;

      const openPop = () => {
        const ctx = { hass: el._hass, plan, cfg, IDS };
        zoomPop({
          id: "sei-power-pop",
          label: "Battery, solar, forecast and house power",
          ranges: [
            ["8h", "8 h"],
            ["today", "Today"],
            ["48h", "48 h"],
            ["7d", "7 days"],
          ],
          range: W.powerSpan === 4 ? "8h" : "48h",
          right: K.bat,
          legend:
            legendKey(K.bat, "Battery %", "line") +
            legendKey(K.bat, "Plan", "dot") +
            legendKey(K.sol, "Solar") +
            (fcIds.length ? legendKey(K.sol, "Forecast", "dash") : "") +
            (IDS.load || IDS.derived ? legendKey(K.load, "House", "line") : ""),
          load: async (range, quick) => {
            const now = Date.now(),
              d0 = new Date();
            d0.setHours(0, 0, 0, 0);
            const d1 = new Date(d0);
            d1.setDate(d1.getDate() + 1);
            const [start, end] =
              range === "8h"
                ? [now - 4 * 3600e3, now + 4 * 3600e3]
                : range === "today"
                  ? [d0.getTime(), d1.getTime()]
                  : range === "48h"
                    ? [now - 864e5, now + 864e5]
                    : [now - 7 * 864e5, now + 864e5];
            const fa = forecastAll();
            const fn = fa.filter((p) => p.t <= now).pop();
            const fc = [
              ...(fn ? [{ ...fn, t: now }] : []),
              ...fa.filter((p) => p.t > now),
            ];
            const curve = (ctx.plan?.curve || [])
              .map(([t, v]) => [new Date(t).getTime(), v])
              .filter((p) => p[0] >= now - 120e3);
            // The range sets the first view only: history reaches further back
            // and the forecast to its end, to pan to.
            const first = Math.min(
              start,
              now - (range === "7d" ? 30 : 7) * 864e5,
            );
            const last = Math.max(
              end,
              fc.length ? fc[fc.length - 1].t : 0,
              curve.length ? curve[curve.length - 1][0] : 0,
            );
            let data = {};
            if (!quick) {
              const rawFrom =
                window.SolarGraph?.data?.history && range !== "7d"
                  ? d0.getTime()
                  : Infinity;
              data = await powerSeries(
                ctx.hass,
                {
                  soc: IDS.soc,
                  sol: IDS.sol,
                  load: IDS.load,
                  bat: IDS.bat,
                  grid: IDS.grid,
                },
                first,
                now,
                range === "7d" ? "hour" : "5minute",
                rawFrom,
              );
              ["sol", "load", "grid"].forEach((k) => {
                if (k !== "grid" && data[k])
                  data[k] = data[k].map(([t, v]) => [t, Math.max(v, 0)]);
              });
              if (IDS.derived) data.load = houseOf(cfg, data);
              // A level that hasn't changed since midnight has no state today
              if (Number.isFinite(socNow))
                data.soc = [
                  ...(data.soc || []).filter((q) => q[0] < now),
                  [now, socNow],
                ];
            }
            const lastSoc = (data.soc || []).length
              ? data.soc[data.soc.length - 1]
              : null;
            const cl =
              lastSoc && curve.length && now - lastSoc[0] <= 15 * 60e3
                ? [lastSoc, ...curve.filter((q) => q[0] > lastSoc[0])]
                : curve;
            const fullAt = ctx.plan?.charge?.full_at
              ? new Date(ctx.plan.charge.full_at).getTime()
              : null;
            const limit = ctx.plan?.charge_limit_pct ?? 100;
            const yTop = Math.max(
              0.5,
              ...fc.map((p) => p.hi),
              ...(data.sol || []).map((q) => q[1]),
              ...(data.load || []).map((q) => q[1]),
            );
            return {
              view: [start, end],
              ext: [first, last],
              now,
              yTop,
              data,
              fc,
              cl,
              empty:
                !quick &&
                !(data.sol || []).length &&
                !(data.soc || []).length &&
                !fc.length,
              layers: [
                { pts: data.sol || [], kind: "area", col: K.sol },
                {
                  pts: fc.map((p) => [p.t, p.lo, p.hi]),
                  kind: "band",
                  col: K.sol,
                },
                {
                  pts: fc.map((p) => [p.t, p.v]),
                  kind: "line",
                  col: K.sol,
                  dash: "5 4",
                },
                { pts: data.load || [], kind: "line", col: K.load },
                {
                  pts: data.soc || [],
                  kind: "line",
                  col: K.bat,
                  w: 3,
                  right: true,
                },
                {
                  pts: cl,
                  kind: "line",
                  col: K.bat,
                  w: 3,
                  dash: "1 6",
                  right: true,
                },
              ],
              marks:
                fullAt && fullAt > now
                  ? [
                      {
                        t: fullAt,
                        v: limit,
                        right: true,
                        col: K.bat,
                        label: `full ${hm(fullAt)}`,
                      },
                    ]
                  : [],
            };
          },
          info: (hx, D, range) => {
            const bucket = range === "7d" ? 3600e3 : 300e3;
            const nr = (a, tol) => {
              let b = null,
                bd = Infinity;
              (a || []).forEach((q) => {
                const d = Math.abs(q[0] - hx);
                if (d < bd) {
                  bd = d;
                  b = q;
                }
              });
              return bd <= tol ? b : null;
            };
            const col = (cc, txt) => `<span style="color:${cc}">${txt}</span>`;
            const parts = [];
            if (hx <= D.now) {
              const s = nr(D.data.sol, bucket),
                l = nr(D.data.load, bucket),
                b = nr(D.data.soc, bucket),
                p = nr(D.data.bat, bucket);
              if (s) parts.push(col(K.sol, `Solar ${s[1].toFixed(2)} kW`));
              if (l) parts.push(col(K.load, `House ${l[1].toFixed(2)} kW`));
              if (b) {
                let t = `Battery ${Math.round(b[1])} %`;
                if (p) {
                  const v = charging(cfg, p[1]);
                  if (Math.abs(v) >= 0.02)
                    t += ` ${v > 0 ? "charging" : "discharging"} ${Math.abs(
                      v,
                    ).toFixed(2)} kW`;
                }
                parts.push(col(K.bat, t));
              }
            } else {
              const q = (() => {
                const f = nr(
                  D.fc.map((x) => [x.t, x.v, x.lo, x.hi]),
                  1800e3,
                );
                return f;
              })();
              const b = nr(D.cl, 1800e3);
              if (q)
                parts.push(
                  col(
                    K.sol,
                    `Forecast ${q[1].toFixed(2)} kW <span style="color:${
                      K.axis
                    }">(${q[2].toFixed(1)}–${q[3].toFixed(1)})</span>`,
                  ),
                );
              if (b)
                parts.push(col(K.bat, `Battery plan ${Math.round(b[1])} %`));
            }
            return parts;
          },
        });
      };
      onTap(el, (ev) => {
        if (tappedOn(ev, "data-zoom")) {
          openPop();
          return true;
        }
        const n = tappedOn(ev, "data-span");
        if (!n) return false;
        const v = +n.getAttribute("data-span");
        if (v !== W.powerSpan) {
          W.powerSpan = v;
          remember("sei_power_span", v);
          (W.cards || new Set()).forEach(
            (c) => c.requestUpdate && c.requestUpdate(),
          );
        }
        return true;
      });
      const SPAN = W.powerSpan;

      // History, the last 24 hours as 5-minute means, kept on the device and read
      // again every minute; the bucket under way ends at each sensor's state now.
      const nowMs = Date.now(),
        t0 = nowMs - SPAN * 3600e3,
        t1 = nowMs + SPAN * 3600e3;
      const keys = ["soc", "sol", "load", "bat", "grid"].filter((k) => IDS[k]);
      const P48 = keepFor(
        el,
        "card:power-24h:" + keys.map((k) => IDS[k]).join(","),
        { every: 60e3 },
        () => {
          const a = Date.now() - 24 * 3600e3;
          const call = hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: new Date(a).toISOString(),
            end_time: new Date().toISOString(),
            statistic_ids: keys.map((k) => IDS[k]),
            period: "5minute",
            types: ["mean"],
            units: { power: "kW" },
          });
          return (SD.within ? SD.within(call, 75e3, "The history") : call).then(
            (r) => {
              const d = {};
              keys.forEach((k) => {
                d[k] = (r?.[IDS[k]] || [])
                  .filter((x) => x.mean !== null && x.mean !== undefined)
                  .map((x) => [
                    new Date(x.start).getTime() + 150e3,
                    Math.round(x.mean * 1000) / 1000,
                  ]);
              });
              if (!Object.values(d).some((x) => x.length))
                throw new Error("no history yet");
              return d;
            },
          );
        },
      );
      // Redrawn every minute even when nothing changes, so "now" moves
      if (!el.__tick)
        el.__tick = setInterval(() => {
          if (!el.isConnected) {
            clearInterval(el.__tick);
            el.__tick = null;
            return;
          }
          el._drawn = undefined;
          el.requestUpdate();
        }, 60e3);
      const live = (k) => {
        const id = IDS[k];
        if (!id) return null;
        const v =
          k === "soc" ? parseFloat(states[id]?.state) : scaled(states, id);
        return Number.isFinite(v) ? [nowMs, v] : null;
      };
      const past = {};
      keys.forEach((k) => {
        const a = ((P48.v && P48.v[k]) || []).filter((p) => p[0] < nowMs);
        const q = live(k);
        past[k] = q && P48.v ? [...a, q] : a;
      });
      if (IDS.derived) past.load = houseOf(cfg, past);
      const thinP = (a) =>
        window.SolarGraph ? window.SolarGraph.core.thin(a, t0, nowMs, Wd) : a;
      ["soc", "sol", "load"].forEach((k) => {
        past[k] = thinP(
          (past[k] || []).filter((p) => p[0] >= t0 - 300e3 && p[0] <= nowMs),
        );
      });
      // The house: a rolling median over 25 minutes, so short spikes don't lead
      const load = past.load.map((p, i, a) => {
        const w = a
          .slice(Math.max(0, i - 2), i + 3)
          .map((q) => q[1])
          .sort((x, y) => x - y);
        return [p[0], Math.max(w[w.length >> 1], 0)];
      });

      // Next hours: the plan and Solcast
      const curve = (plan?.curve || [])
        .map(([t, v]) => [new Date(t).getTime(), v])
        .filter((p) => p[0] >= nowMs - 120e3 && p[0] <= t1);
      const ch = plan?.charge || {},
        limit = plan?.charge_limit_pct ?? 100;
      const fcAll = forecastAll();
      const fcNow = fcAll.filter((p) => p.t <= nowMs).pop();
      const fc = [
        ...(fcNow ? [{ ...fcNow, t: nowMs }] : []),
        ...fcAll.filter((p) => p.t > nowMs && p.t <= t1),
      ];

      // The footer: the battery's facts
      const capKwh =
        cfg.battery_kwh ||
        (E.battery_capacity ? scaled(states, E.battery_capacity) : null);
      const mods = (cfg.battery_modules || [])
        .map((id) => parseFloat(states[id]?.state))
        .filter(Number.isFinite);
      const temp = cfg.battery_temperature
        ? parseFloat(states[cfg.battery_temperature]?.state)
        : NaN;
      const dTot = E.battery_discharged
        ? scaled(states, E.battery_discharged)
        : null;
      const cTot = E.battery_charged ? scaled(states, E.battery_charged) : null;
      // Asleep or disconnected, it reports zeros for what it can't measure.
      const away = states[own("summary")]?.attributes?.battery_state;
      const batFacts = [
        capKwh ? `${capKwh.toFixed(1)} kWh` : "",
        away || "",
        !away && mods.length > 1
          ? `${mods.length} modules within ${Math.round(
              Math.max(...mods) - Math.min(...mods),
            )} %`
          : "",
        !away && Number.isFinite(temp) ? `${Math.round(temp)} °C` : "",
        capKwh && dTot ? `${Math.round(dTot / capKwh)} cycles` : "",
        cTot > 0 && dTot
          ? `${Math.round((dTot / cTot) * 100)} % round trip`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");

      // The chart
      const kMax = Math.max(
        2,
        Math.ceil(
          Math.max(
            0,
            ...past.sol.map((p) => p[1]),
            ...load.map((p) => p[1]),
            ...fc.map((p) => p.hi),
          ) / 2,
        ) * 2,
      );
      const L = 2,
        R = 2,
        T = 22,
        Hc = 132,
        B = T + Hc,
        Hs = B + 20;
      const X = (t) => L + ((t - t0) / (t1 - t0)) * (Wd - L - R);
      const Yp = (v) => T + ((100 - Math.max(0, Math.min(100, v))) / 100) * Hc;
      const Yk = (v) => T + Hc - (Math.max(0, Math.min(kMax, v)) / kMax) * Hc;
      const f1 = (v) => v.toFixed(1);
      const line = (pts, yf) =>
        pts
          .map(([t, v], k) => `${k ? "L" : "M"}${f1(X(t))} ${f1(yf(v))}`)
          .join(" ");
      const area = (pts, yf) =>
        pts.length < 2
          ? ""
          : `${line(pts, yf)} L${f1(X(pts[pts.length - 1][0]))} ${B} L${f1(
              X(pts[0][0]),
            )} ${B} Z`;
      const kHalf = kMax / 2;
      const g = [
        `<rect x="${L}" y="${T}" width="${f1(
          X(nowMs) - L,
        )}" height="${Hc}" fill="${C.text}" fill-opacity=".03"/>`,
        `<line x1="${L}" y1="${B}" x2="${Wd - R}" y2="${B}" stroke="${
          K.track
        }"/>`,
        `<line x1="${L}" y1="${f1(Yk(kHalf))}" x2="${Wd - R}" y2="${f1(
          Yk(kHalf),
        )}" stroke="${K.track}" stroke-dasharray="2 4"/>`,
        `<text x="${L}" y="${f1(Yk(kHalf) - 4)}" font-size="11" fill="${
          K.axis
        }">${kHalf} kW</text>`,
      ];
      if (IDS.soc)
        g.push(
          `<line x1="${L}" y1="${f1(Yp(100))}" x2="${Wd - R}" y2="${f1(
            Yp(100),
          )}" stroke="${K.track}" stroke-dasharray="2 4"/>`,
          `<text x="${Wd - R}" y="${f1(
            Yp(100) - 4,
          )}" text-anchor="end" font-size="11" fill="${K.axis}">100 %</text>`,
        );
      // Solar measured, then Solcast: P10–P90 as a band, P50 dashed
      g.push(
        `<path d="${area(past.sol, Yk)}" fill="${K.sol}" fill-opacity=".9"/>`,
      );
      if (fc.length > 1) {
        const hi = fc.map((p) => [p.t, p.hi]),
          lo = fc.map((p) => [p.t, p.lo]).reverse(),
          mid = fc.map((p) => [p.t, p.v]);
        g.push(
          `<path d="${line(hi, Yk)} ${line(lo, Yk).replace(
            /^M/,
            "L",
          )} Z" fill="${K.sol}" fill-opacity=".16"/>`,
          `<path d="${line(mid, Yk)}" fill="none" stroke="${
            K.sol
          }" stroke-width="2" stroke-dasharray="5 4"/>`,
        );
      }
      if (load.length > 1)
        g.push(
          `<path d="${line(load, Yk)}" fill="none" stroke="${
            K.load
          }" stroke-width="2" stroke-linejoin="round"/>`,
        );
      // The battery measured, then the plan, carrying on from the level now
      if (Number.isFinite(socNow))
        past.soc = [...past.soc.filter((p) => p[0] < nowMs), [nowMs, socNow]];
      const lastSoc = past.soc.length ? past.soc[past.soc.length - 1] : null;
      const curveL =
        lastSoc && curve.length && nowMs - lastSoc[0] <= 15 * 60e3
          ? [lastSoc, ...curve.filter((p) => p[0] > lastSoc[0])]
          : curve;
      if (past.soc.length > 1)
        g.push(
          `<path d="${line(past.soc, Yp)}" fill="none" stroke="${
            K.bat
          }" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`,
        );
      if (curveL.length > 1)
        g.push(
          `<path d="${line(curveL, Yp)}" fill="none" stroke="${
            K.bat
          }" stroke-width="3" stroke-dasharray="1 6" stroke-linecap="round"/>`,
        );
      const fullT = ch.full_at ? new Date(ch.full_at).getTime() : null;
      if (fullT && fullT > nowMs && fullT <= t1) {
        // Near the right edge the label goes under the line, clear of "100 %"
        const fx = X(fullT),
          right = fx > Wd - R - 90;
        g.push(
          `<circle cx="${f1(fx)}" cy="${f1(Yp(limit))}" r="4" fill="${
            K.bat
          }"/>`,
          `<text x="${f1(right ? fx - 8 : Math.max(fx, L + 34))}" y="${f1(
            right ? Yp(limit) + 17 : Yp(limit) - 8,
          )}" text-anchor="${
            right ? "end" : "middle"
          }" font-size="12" font-weight="600" fill="${K.bat}">full ${hm(
            ch.full_at,
          )}</text>`,
        );
      }
      if (SPAN === 4) {
        const h = new Date(t0);
        h.setMinutes(0, 0, 0);
        for (let t = h.getTime() + 3600e3; t < t1; t += 3600e3)
          if (Math.abs(t - nowMs) > 20 * 60e3)
            g.push(
              `<line x1="${f1(X(t))}" y1="${T}" x2="${f1(
                X(t),
              )}" y2="${B}" stroke="${K.track}" stroke-opacity=".6"/>`,
            );
      }
      // When the sun next reaches the level in the settings: the plan's time,
      // else read off Solcast at that level.
      const sunKw = plan?.solar_from?.kw ?? S.solar_from_kw ?? null;
      let sunAt = plan?.solar_from?.at
        ? new Date(plan.solar_from.at).getTime()
        : null;
      if (sunKw && !plan?.solar_from && fc.length > 1) {
        let below = fc[0].v < sunKw;
        for (let k = 1; k < fc.length && !sunAt; k++) {
          const a = fc[k - 1],
            b = fc[k];
          if (below && b.v >= sunKw)
            sunAt =
              a.t + (b.t - a.t) * (b.v > a.v ? (sunKw - a.v) / (b.v - a.v) : 1);
          below = b.v < sunKw;
        }
      }
      if (sunKw && sunAt && sunAt > nowMs && sunAt <= t1) {
        const r5 = new Date(Math.round(sunAt / 300e3) * 300e3);
        const sx = X(sunAt),
          sy = Yk(sunKw),
          edge = sx < L + 90 ? "start" : "end";
        g.push(
          `<line x1="${f1(sx)}" y1="${B}" x2="${f1(sx)}" y2="${f1(
            sy,
          )}" stroke="${K.sol}" stroke-width="1.5" stroke-dasharray="2 3"/>`,
          `<circle cx="${f1(sx)}" cy="${f1(sy)}" r="4" fill="${K.sol}"/>`,
          `<text x="${f1(edge === "end" ? sx - 7 : sx + 7)}" y="${f1(
            sy + 4,
          )}" text-anchor="${edge}" font-size="12" font-weight="600" fill="${
            K.sol
          }">${sunKw} kW ~${hm(r5.toISOString())}</text>`,
        );
      }
      const xn = f1(X(nowMs));
      g.push(
        `<line x1="${xn}" y1="${T - 4}" x2="${xn}" y2="${B}" stroke="${
          C.text
        }" stroke-opacity=".7"/>`,
      );
      if (Number.isFinite(socNow))
        g.push(
          `<circle cx="${xn}" cy="${f1(Yp(socNow))}" r="4.5" fill="${
            C.text
          }"/>`,
        );
      const wd = (t) =>
        SPAN === 4
          ? hm(new Date(t).toISOString())
          : new Date(t).toLocaleDateString("en-GB", { weekday: "short" }) +
            " " +
            String(new Date(t).getHours()).padStart(2, "0") +
            "h";
      g.push(
        `<text x="${L}" y="${Hs - 4}" font-size="11" fill="${K.axis}">${wd(
          t0,
        )}</text>`,
        `<text x="${xn}" y="${
          Hs - 4
        }" text-anchor="middle" font-size="11" fill="${C.text}">now</text>`,
        `<text x="${Wd - R}" y="${
          Hs - 4
        }" text-anchor="end" font-size="11" fill="${K.axis}">${wd(t1)}</text>`,
      );
      const legend =
        `<div style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:${K.sub};margin-top:8px">` +
        (IDS.soc ? legendKey(K.bat, "Battery", "line") : "") +
        (IDS.sol ? legendKey(K.sol, "Solar") : "") +
        (fc.length ? legendKey(K.sol, "Forecast", "dash") : "") +
        (load.length ? legendKey(K.load, "House", "line") : "") +
        `</div>`;
      const footer = batFacts
        ? `<div style="font-size:11px;color:${K.axis};border-top:1px solid ${K.track};padding-top:8px;margin-top:10px;white-space:normal">Battery · ${batFacts}</div>`
        : "";
      const mark = SD.jumpMark ? SD.jumpMark("battery") : "";
      return (
        mark +
        `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
      <span style="font-size:13px;color:${K.axis}">${
        SPAN === 4 ? "4 h back · 4 h ahead" : "Last 24 h · next 24 h"
      }${
        !P48.v && P48.error
          ? ` · <span style="color:${C.bad}">history: ${P48.error}</span>`
          : ""
      }</span>${segmented(
        [
          [4, "8 h"],
          [24, "48 h"],
        ],
        SPAN,
        "span",
        C,
      )}</div>` +
        `<svg data-zoom="1" viewBox="0 0 ${Wd} ${Hs}" style="display:block;width:100%;height:auto;margin-top:10px;cursor:zoom-in" role="img"` +
        ` aria-label="Battery, solar, forecast and house power for the last and next ${SPAN} hours. Tap to open the zoomable graph">${g.join(
          "",
        )}</svg>` +
        legend +
        footer
      );
    },
    FORMS.power,
  );

  // ── Solar today: so far against yesterday and the forecast, per string ─────
  FORMS.solarToday = {
    schema: [
      {
        name: "view",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "strings", label: "Strings" },
              { value: "hourly", label: "Hourly" },
              { value: "week", label: "Week" },
            ],
          },
        },
      },
      { name: "hours", selector: { text: {} } },
      { name: "window_entity", selector: { entity: { domain: "sensor" } } },
      {
        name: "forecast_field",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "auto", label: "This integration's forecast" },
              { value: "estimate", label: "Estimate (P50)" },
              { value: "estimate10", label: "Low (P10)" },
              { value: "estimate90", label: "High (P90)" },
            ],
          },
        },
      },
    ],
    labels: {
      view: "First view, until one is picked on the card",
      hours: "Hours shown, as from-to, e.g. 7-17 (empty: from the sun)",
      window_entity: "Or a sensor with start and end hours as attributes",
      forecast_field: "Forecast shown",
    },
    stub: { view: "strings", forecast_field: "auto" },
  };
  // The day's hours on the chart: set, from a sensor, or around the sun.
  const solarWindow = (cfg, states, now) => {
    const pick = (a, b) =>
      Number.isFinite(a) && Number.isFinite(b) && b > a ? [a, b] : null;
    const set = String(cfg.hours || "").match(
      /^\s*(\d{1,2})\s*[-–]\s*(\d{1,2})\s*$/,
    );
    if (set) {
      const w = pick(+set[1], +set[2]);
      if (w) return w;
    }
    const a = cfg.window_entity && states[cfg.window_entity]?.attributes;
    if (a) {
      const w = pick(parseInt(a.start), parseInt(a.end));
      if (w) return w;
    }
    const sun = states["sun.sun"]?.attributes || {};
    const hour = (iso) => {
      const d = iso ? new Date(iso) : null;
      return d && d.toDateString() === now.toDateString()
        ? d.getHours() + d.getMinutes() / 60
        : null;
    };
    // Today's sunrise and sunset: before sunrise, the next ones; after them,
    // the last ones are as good, a day apart
    let rise = hour(sun.next_rising),
      set_ = hour(sun.next_setting);
    if (rise === null && sun.next_rising) {
      const d = new Date(sun.next_rising);
      rise = d.getHours() + d.getMinutes() / 60;
    }
    if (set_ === null && sun.next_setting) {
      const d = new Date(sun.next_setting);
      set_ = d.getHours() + d.getMinutes() / 60;
    }
    return (
      pick(
        Math.max(0, Math.floor(rise ?? 6) - 1),
        Math.min(24, Math.ceil(set_ ?? 20)),
      ) || [5, 21]
    );
  };
  const forecastField = (cfg, states) => {
    if (cfg.forecast_field && cfg.forecast_field !== "auto")
      return "pv_" + cfg.forecast_field;
    const sel = Object.keys(states).find(
      (id) => id.startsWith("select.") && id.endsWith("_use_forecast_field"),
    );
    const v = sel && states[sel].state;
    return "pv_" + (/^estimate(10|90)?$/.test(v || "") ? v : "estimate");
  };

  defineCard(
    "solar-energy-insights-solar-today",
    "Solar today",
    "Today's solar so far, against yesterday and the forecast, with each string, the hours and the week ahead. Tap the chart for a zoomable one.",
    function (states, hass) {
      const el = this,
        SD = window.SolarDash;
      const { C, num, val, attr, sub } = SD.ui(el, hass, states);
      const S = SD.config();
      if (!S) return sub("Reading the settings…");
      const cfg = this._config || {};
      const E = S.entities || {},
        TODAY = S.today || {};
      const K = {
        fc: TILE.fc,
        axis: C.muted,
        sub: C.muted,
        track: C.track,
        ok: C.ok,
        warn: C.heavy,
        bad: C.bad,
      };
      const n = (id) => (id ? num(val(id)) : null);
      const f1 = (v) => v.toFixed(1);
      const W = (window.__sei = window.__sei || {});
      const Wd = widthOf(el);
      const STR = (S.strings || [])
        .filter((s) => s.power)
        .map((s, i) => ({
          ...s,
          label: s.name || `PV${s.n}`,
          col: stringColour(i),
        }));

      // Strings, Hourly or Week, remembered on this device and shared by
      // every copy of the card
      const VIEWS = [
        ...(STR.length
          ? [
              ["strings", "Strings"],
              ["hourly", "Hourly"],
            ]
          : []),
        ...(E.solcast_today ? [["week", "Week"]] : []),
      ];
      const setView = (v) => {
        W.solarView = v;
        remember("sei_solar_view", v);
        (W.cards || new Set()).forEach(
          (c) => c.requestUpdate && c.requestUpdate(),
        );
      };
      if (W.solarView === undefined)
        W.solarView = remembered("sei_solar_view", cfg.view || "strings", [
          "strings",
          "hourly",
          "week",
        ]);
      // The Now card's rows: "today" opens the strings, "tomorrow" the week
      if (!W.solarJump && typeof window.addEventListener === "function") {
        W.solarJump = true;
        window.addEventListener("sei-jump", (ev) => {
          const k = ev?.detail?.key;
          if (k === "forecast") setView("week");
          else if (k === "today") setView("strings");
        });
      }
      const VIEW = VIEWS.some(([k]) => k === W.solarView)
        ? W.solarView
        : (VIEWS[0] || [""])[0];

      const openPop = () => {
        if (!STR.length) return;
        const h = el._hass;
        zoomPop({
          id: "sei-solar-pop",
          label: "Solar power per string",
          ranges: [
            ["3h", "3 h"],
            ["today", "Today"],
            ["24h", "24 h"],
            ["7d", "7 days"],
          ],
          range: "3h",
          legend:
            legendKey(C.text, "Total", "line") +
            STR.map((s) => legendKey(s.col, s.label, "line")).join(""),
          load: async (range, quick) => {
            const now = Date.now(),
              d0 = new Date();
            d0.setHours(0, 0, 0, 0);
            const start =
              range === "today"
                ? d0.getTime()
                : range === "3h"
                  ? now - 3 * 3600e3
                  : range === "24h"
                    ? now - 864e5
                    : now - 7 * 864e5;
            // "now" sits at 85 % of the first view, with that room to pan to
            const end = now + ((now - start) * 3) / 17;
            const first = Math.min(
              start,
              now - (range === "7d" ? 30 : 7) * 864e5,
            );
            let data = {};
            if (!quick) {
              const rawFrom =
                window.SolarGraph?.data?.history && range !== "7d"
                  ? d0.getTime()
                  : Infinity;
              const ids = {};
              STR.forEach((s) => (ids[s.n] = s.power));
              data = await powerSeries(
                h,
                ids,
                first,
                now,
                range === "7d" ? "hour" : "5minute",
                rawFrom,
              );
              Object.keys(data).forEach(
                (k) => (data[k] = data[k].map(([t, v]) => [t, Math.max(v, 0)])),
              );
            }
            const tot = addSteps(STR.map((s) => data[s.n] || []));
            return {
              view: [start, end],
              ext: [first, end],
              now,
              yTop: Math.max(0.5, ...tot.map((q) => q[1])),
              data,
              tot,
              empty: !quick && !tot.length,
              layers: [
                { pts: tot, kind: "area", col: C.text, op: 0.06 },
                { pts: tot, kind: "line", col: C.text, w: 1.6, op: 0.85 },
                ...STR.map((s) => ({
                  pts: data[s.n] || [],
                  kind: "line",
                  col: s.col,
                  w: 2.2,
                })),
              ],
            };
          },
          info: (hx, D, range) => {
            const bucket = range === "7d" ? 3600e3 : 300e3;
            const nr = (a) => {
              let b = null,
                bd = Infinity;
              (a || []).forEach((q) => {
                const d = Math.abs(q[0] - hx);
                if (d < bd) {
                  bd = d;
                  b = q;
                }
              });
              return bd <= bucket ? b : null;
            };
            const q = nr(D.tot);
            if (!q) return [];
            return [
              `<b style="color:${C.text};font-weight:500">${q[1].toFixed(
                2,
              )} kW</b>`,
              ...STR.map((s) => {
                const z = nr(D.data[s.n]);
                return z
                  ? `<span style="color:${s.col}">${s.label} ${z[1].toFixed(
                      2,
                    )}</span>`
                  : "";
              }).filter(Boolean),
            ];
          },
        });
      };
      onTap(el, (ev) => {
        const b = tappedOn(ev, "data-view");
        if (b) {
          setView(b.getAttribute("data-view"));
          return true;
        }
        if (tappedOn(ev, "data-zoom")) {
          openPop();
          return true;
        }
        return false;
      });

      // ── The headline: today so far, against yesterday at this time and the forecast
      const now = new Date(),
        nowMs = now.getTime();
      const pad = (x) => String(x).padStart(2, "0");
      const iso = (d) =>
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const today = iso(now);
      const solarToday = TODAY.solar || null;
      // Without a daily counter, the solar counter's change since midnight
      const SO =
        !solarToday && E.solar
          ? keepFor(
              el,
              "card:solar-so-far:" + E.solar,
              { every: 60e3, scope: today },
              () => {
                const d0 = new Date(now);
                d0.setHours(0, 0, 0, 0);
                return hass
                  .callWS({
                    type: "recorder/statistics_during_period",
                    start_time: d0.toISOString(),
                    end_time: new Date().toISOString(),
                    statistic_ids: [E.solar],
                    period: "5minute",
                    types: ["change"],
                    units: { energy: "kWh" },
                  })
                  .then((r) =>
                    (r?.[E.solar] || []).reduce(
                      (a, x) => a + Math.max(x.change || 0, 0),
                      0,
                    ),
                  );
              },
            )
          : {};
      const yieldT = (solarToday ? scaled(states, solarToday) : SO.v) ?? 0;
      // Yesterday's hours, kept on the device for the day
      const y0 = new Date(now);
      y0.setHours(0, 0, 0, 0);
      y0.setDate(y0.getDate() - 1);
      const yk = iso(y0);
      const yIds = [solarToday, E.solar].filter(Boolean);
      const YK = yIds.length
        ? keepFor(
            el,
            "card:yesterday-hours:" + yIds.join(","),
            { every: 24 * 3600e3, scope: yk },
            () => {
              const e = new Date(y0);
              e.setDate(e.getDate() + 1);
              return hass
                .callWS({
                  type: "recorder/statistics_during_period",
                  start_time: y0.toISOString(),
                  end_time: e.toISOString(),
                  statistic_ids: yIds,
                  period: "hour",
                  types: ["change"],
                  units: { energy: "kWh" },
                })
                .then((r) => {
                  const rows =
                    (r?.[yIds[0]]?.length ? r[yIds[0]] : r?.[yIds[1]]) || [];
                  if (!rows.length) throw new Error("no hours yet");
                  const a = new Array(24).fill(0);
                  rows.forEach((x) => {
                    if (x.change > 0 && x.change < 30)
                      a[new Date(x.start).getHours()] += x.change;
                  });
                  return a;
                });
            },
          )
        : {};
      const YH = YK.v || null;
      let vsYday = "";
      if (YH) {
        const hr = now.getHours(),
          y =
            YH.slice(0, hr).reduce((a, b) => a + b, 0) +
            (YH[hr] * now.getMinutes()) / 60;
        if (y >= 0.2) {
          const d = ((yieldT - y) / y) * 100;
          vsYday = `<span style="font-size:12px;color:${K.sub};background:${
            K.track
          };border-radius:6px;padding:2px 7px;white-space:nowrap">${
            d >= 0 ? "↑" : "↓"
          } ${Math.abs(d).toFixed(0)} % vs yesterday</span>`;
        }
      }
      const fcE = E.solcast_today ? states[E.solcast_today] : null;
      const fcTotal = parseFloat(fcE?.state);
      // The integration's own forecast, Solcast lowered for the weather it
      // misses, unless one of Solcast's fields was picked on the card
      const SEI =
        states[
          own(
            "forecast_today",
            "sensor.solar_energy_insights_solar_forecast_today",
          )
        ];
      const seiKwh = parseFloat(SEI?.state),
        useSei =
          seiKwh >= 0 && (!cfg.forecast_field || cfg.forecast_field === "auto");
      const FK = forecastField(cfg, states);
      const own30 = useSei ? SEI.attributes?.half_hours || [] : [];
      const det = own30.length
        ? own30.map(([t, kw]) => ({ s: new Date(t).getTime(), v: kw || 0 }))
        : (fcE?.attributes?.detailedForecast || []).map((p) => ({
            s: new Date(p.period_start).getTime(),
            v: (p[FK] ?? p.pv_estimate) || 0,
          }));
      const snapA = attr(own("morning_forecast"), "today") || {};
      const snap = snapA.d === today ? snapA : {};
      let soFar = 0,
        toCome = 0;
      det.forEach((p) => {
        const e = p.s + 1800e3;
        if (e <= nowMs) soFar += p.v * 0.5;
        else if (p.s < nowMs) {
          soFar += (p.v * 0.5 * (nowMs - p.s)) / 1800e3;
          toCome += (p.v * 0.5 * (e - nowMs)) / 1800e3;
        } else toCome += p.v * 0.5;
      });
      // Held against the 06:00 forecast where it is kept: what the forecast
      // says of the hours gone by moves with the day.
      const by6 = Array.isArray(snap.moh) && snap.mo > 0;
      if (by6)
        soFar = snap.moh.reduce(
          (a, v, h) =>
            a +
            (v || 0) *
              Math.max(
                0,
                Math.min(1, now.getHours() + now.getMinutes() / 60 - h),
              ),
          0,
        );
      const pct = soFar > 0.3 ? (yieldT / soFar) * 100 : NaN;
      const pc = isNaN(pct)
        ? K.axis
        : pct >= 95
          ? K.ok
          : pct >= 80
            ? K.warn
            : K.bad;
      const onTrack = isNaN(pct)
        ? ""
        : ` · <span style="color:${pc}">${pct >= 100 ? "+" : ""}${Math.round(
            pct - 100,
          )} % so far</span>`;
      const range = (name, solcast) =>
        parseFloat(
          (useSei ? SEI.attributes?.[name] : null) ??
            fcE?.attributes?.[solcast],
        );
      const p10 = range("low_kwh", "estimate10"),
        p90 = range("high_kwh", "estimate90");
      const fcShow = useSei ? seiKwh : fcTotal,
        comeShow = useSei
          ? parseFloat(SEI.attributes?.remaining_kwh) || 0
          : toCome;
      const seiWhy =
        useSei && SEI.attributes?.reason && SEI.attributes.reason !== "none"
          ? `Solcast ${(parseFloat(SEI.attributes.solcast_kwh) || 0).toFixed(
              1,
            )}${comeShow >= 0.1 ? ` · ${SEI.attributes.reason}` : ""}`
          : "";
      const fcSub = [
        snap.mo > 0 && Math.abs(fcShow - snap.mo) / snap.mo >= 0.05
          ? `06:00 said ${snap.mo.toFixed(1)}`
          : "",
        seiWhy,
        fcShow > 0 && comeShow >= 0.1
          ? `${comeShow.toFixed(1)} kWh still to come`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const mark = SD.jumpMark
        ? SD.jumpMark("today") + SD.jumpMark("forecast")
        : "";
      const headline = `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px">
      <div style="font-size:34px;color:${
        C.text
      };font-weight:600;letter-spacing:-.5px;line-height:1.1">${yieldT.toFixed(
        1,
      )}<span style="font-size:15px;color:${
        K.axis
      };font-weight:400;margin-left:5px;letter-spacing:0">kWh today</span></div>
      <div style="flex-shrink:0;margin-top:6px">${vsYday}</div></div>
    ${
      useSei && comeShow < 0.1 && !isNaN(pct)
        ? `<div style="font-size:14px;color:${
            K.sub
          };margin-top:4px"><span style="color:${pc}">${
            pct >= 100 ? "+" : ""
          }${Math.round(pct - 100)} %</span> ${
            by6 ? "on the 06:00 forecast" : "against the forecast"
          }</div>`
        : fcShow > 0
          ? `<div style="font-size:14px;color:${
              K.sub
            };margin-top:4px">Forecast <b style="color:${
              C.text
            };font-weight:500">${fcShow.toFixed(1)} kWh</b>${
              p90 > 0 && comeShow >= 0.1
                ? `, likely ${Math.round(p10 || 0)}–${Math.round(p90)}`
                : ""
            }${onTrack}</div>`
          : ""
    }
    ${
      fcSub
        ? `<div style="font-size:12px;color:${K.axis};margin-top:2px;white-space:normal">${fcSub}</div>`
        : ""
    }`;

      // ── The views
      const [wh0, wh1] = solarWindow(cfg, states, now);
      const ws0 = new Date(now);
      ws0.setHours(wh0, 0, 0, 0);
      const ws1 = new Date(now);
      ws1.setHours(wh1, 0, 0, 0);
      const t0 = ws0.getTime(),
        t1 = ws1.getTime();
      const H = 150,
        L = 2,
        R = 2,
        T = 10,
        B = H - 22;
      const X = (t) =>
        L + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * (Wd - L - R);
      const hourLabels = () => {
        const o = [];
        for (let h = wh0; h <= wh1; h += 4) {
          const d = new Date(ws0);
          d.setHours(h);
          o.push(
            `<text x="${f1(X(d.getTime()))}" y="${H - 4}" text-anchor="${
              h === wh0 ? "start" : h + 4 > wh1 ? "end" : "middle"
            }" font-size="11" fill="${K.axis}">${pad(h)}h</text>`,
          );
        }
        return o.join("");
      };
      const nowLine =
        nowMs > t0 && nowMs < t1
          ? `<line x1="${f1(X(nowMs))}" y1="${T}" x2="${f1(
              X(nowMs),
            )}" y2="${B}" stroke="${C.text}" stroke-opacity=".7"/>`
          : "";
      const fcLine = (Y, vals) => {
        const pts = vals.filter((p) => p[0] >= t0 && p[0] <= t1);
        return pts.length > 1
          ? `<path d="${pts
              .map(([t, v], k) => `${k ? "L" : "M"}${f1(X(t))} ${f1(Y(v))}`)
              .join(" ")}" fill="none" stroke="${
              K.fc
            }" stroke-width="2" stroke-dasharray="5 4"/>`
          : "";
      };
      const legendRow = (items) =>
        `<div style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:${
          K.sub
        };margin-top:8px">${items.join("")}</div>`;
      const pvKeys = STR.map((s) => legendKey(s.col, s.label));
      let body = "";

      if (VIEW === "strings") {
        // 5-minute means per string since the window opened, with the total and
        // the forecast; kept for the day and read again every minute
        const SK = keepFor(
          el,
          "card:solar-strings:" + STR.map((s) => s.power).join(","),
          { every: 60e3, scope: today + "@" + wh0 },
          () =>
            hass
              .callWS({
                type: "recorder/statistics_during_period",
                start_time: new Date(t0).toISOString(),
                end_time: new Date().toISOString(),
                statistic_ids: STR.map((s) => s.power),
                period: "5minute",
                types: ["mean"],
                units: { power: "kW" },
              })
              .then((r) => {
                const d = {};
                STR.forEach((s) => {
                  d[s.n] = (r?.[s.power] || [])
                    .map((x) => [
                      new Date(x.start).getTime() + 150e3,
                      Math.round(Math.max(x.mean || 0, 0) * 1000) / 1000,
                    ])
                    .filter((p) => p[0] >= t0);
                });
                if (!Object.values(d).some((a) => a.length))
                  throw new Error("no means yet");
                return d;
              }),
        );
        const D = SK.v || null;
        // The lines end at each string's power now: the means lag up to 5 minutes
        const DL = D
          ? Object.fromEntries(
              STR.map((s) => {
                const a = D[s.n] || [],
                  kw = scaled(states, s.power);
                return [
                  s.n,
                  a.length && kw != null ? [...a, [nowMs, Math.max(kw, 0)]] : a,
                ];
              }),
            )
          : null;
        const fcPts = det.map((p) => [p.s + 900e3, p.v]);
        let maxKw = Math.max(
          1,
          ...fcPts.filter((p) => p[0] >= t0 && p[0] <= t1).map((p) => p[1]),
        );
        const total = DL ? addSteps(STR.map((s) => DL[s.n] || [])) : [];
        maxKw = Math.max(maxKw, ...total.map((p) => p[1]));
        const kMax = Math.ceil(maxKw);
        const Y = (v) => B - (Math.min(v, kMax) / kMax) * (B - T);
        const line = (pts) =>
          pts
            .map(([t, v], k) => `${k ? "L" : "M"}${f1(X(t))} ${f1(Y(v))}`)
            .join(" ");
        const g = [
          `<line x1="${L}" y1="${B}" x2="${Wd - R}" y2="${B}" stroke="${
            K.track
          }"/>`,
          `<line x1="${L}" y1="${f1(Y(kMax / 2))}" x2="${Wd - R}" y2="${f1(
            Y(kMax / 2),
          )}" stroke="${K.track}" stroke-dasharray="2 4"/>`,
          `<text x="${L}" y="${f1(Y(kMax / 2) - 4)}" font-size="11" fill="${
            K.axis
          }">${kMax / 2} kW</text>`,
        ];
        if (total.length > 1)
          g.push(
            `<path d="${line(total)} L${f1(
              X(total[total.length - 1][0]),
            )} ${B} L${f1(X(total[0][0]))} ${B} Z" fill="${
              C.text
            }" fill-opacity=".06"/>`,
            `<path d="${line(total)}" fill="none" stroke="${
              C.text
            }" stroke-opacity=".85" stroke-width="1.6" stroke-linejoin="round"/>`,
          );
        if (DL)
          STR.forEach((s) => {
            const pts = DL[s.n] || [];
            if (pts.length > 1)
              g.push(
                `<path d="${line(pts)}" fill="none" stroke="${
                  s.col
                }" stroke-width="2.2" stroke-linejoin="round"/>`,
              );
          });
        g.push(fcLine(Y, fcPts), nowLine, hourLabels());
        body =
          `<svg data-zoom="1" viewBox="0 0 ${Wd} ${H}" style="display:block;width:100%;height:auto;margin-top:8px;cursor:zoom-in" role="img" aria-label="Solar power per string today, with the total and the forecast. Tap to open the zoomable graph">${g.join(
            "",
          )}</svg>` +
          legendRow([
            legendKey(C.text, "Total", "line"),
            ...pvKeys,
            det.length ? legendKey(K.fc, "Forecast", "dash") : "",
          ]);
        // Per string: power now, energy today, share and yield per kWp. If the
        // strings' counters claim clearly more than today's yield (still holding
        // yesterday, say), their energy comes from the means above.
        const counter = (s) => (s.energy ? n(s.energy) ?? 0 : 0);
        const fromMeans = (s) =>
          (D?.[s.n] || []).reduce((a, p) => a + (p[1] * 5) / 60, 0);
        const counted = STR.reduce((a, s) => a + counter(s), 0);
        const kwhOf =
          counted > yieldT * 1.25 + 0.3 || !STR.some((s) => s.energy)
            ? fromMeans
            : counter;
        const tot = STR.reduce((a, s) => a + kwhOf(s), 0);
        body += `<div style="display:grid;grid-template-columns:repeat(${
          STR.length
        },minmax(0,1fr));gap:6px;margin-top:10px">${STR.map((s) => {
          const e = kwhOf(s),
            kw = scaled(states, s.power) ?? 0;
          return `<div style="background:${
            K.track
          };border-radius:10px;padding:6px 8px;min-width:0">
        <div style="font-size:11px;color:${
          K.axis
        }"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${
          s.col
        };margin-right:4px"></span>${s.label} · ${kw.toFixed(2)} kW</div>
        <div style="font-size:15px;color:${C.text};font-weight:500">${e.toFixed(
          1,
        )} <span style="font-size:11px;color:${
          K.axis
        };font-weight:400">kWh</span></div>
        <div style="font-size:11px;color:${
          K.axis
        };white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${
          tot > 0 ? Math.round((e / tot) * 100) + " %" : ""
        }${s.kwp ? ` · ${(e / s.kwp).toFixed(1)}/kWp` : ""}</div></div>`;
        }).join("")}</div>`;
      } else if (VIEW === "hourly") {
        // Energy per hour per string, against the forecast's hours
        const hk =
          today + "@" + now.getHours() + ":" + Math.floor(now.getMinutes() / 5);
        if ((!W.solH || W.solH.k !== hk) && !W.solHP && SD.stringHours) {
          W.solHW = W.solHW || new Set();
          W.solHP = SD.stringHours(hass, today, true, now)
            .then((d) => {
              W.solH = { k: hk, d };
            })
            .catch(() => {})
            .finally(() => {
              W.solHP = null;
              const w = [...W.solHW];
              W.solHW.clear();
              w.forEach((e) => e.requestUpdate());
            });
        }
        if (!W.solH || W.solHP) (W.solHW = W.solHW || new Set()).add(el);
        const D = W.solH?.d || {};
        const f = new Array(24).fill(0);
        det.forEach((p) => {
          const d = new Date(p.s);
          if (d.toDateString() === now.toDateString())
            f[d.getHours()] += p.v * 0.5;
        });
        const hrs = [];
        for (let h = wh0; h < wh1; h++) hrs.push(h);
        const tots = hrs.map((h) =>
          STR.reduce((a, s) => a + ((D[s.n] || [])[h] || 0), 0),
        );
        const kMax = Math.max(
          1,
          Math.ceil(Math.max(...tots, ...hrs.map((h) => f[h])) * 1.1),
        );
        const Y = (v) => B - (Math.min(v, kMax) / kMax) * (B - T);
        const bw = (Wd - L - R) / hrs.length;
        const g = [
          `<line x1="${L}" y1="${B}" x2="${Wd - R}" y2="${B}" stroke="${
            K.track
          }"/>`,
        ];
        hrs.forEach((h, i) => {
          const x = L + i * bw + 2,
            w = Math.max(bw - 4, 1);
          let y = B;
          STR.forEach((s) => {
            const v = (D[s.n] || [])[h] || 0,
              hh = (v / kMax) * (B - T);
            if (hh > 0.3) {
              g.push(
                `<rect x="${f1(x)}" y="${f1(y - hh)}" width="${f1(
                  w,
                )}" height="${f1(Math.max(hh - 1, 0.6))}" rx="1.5" fill="${
                  s.col
                }"/>`,
              );
              y -= hh;
            }
          });
          if (f[h] > 0.02)
            g.push(
              `<rect x="${f1(x)}" y="${f1(Y(f[h]))}" width="${f1(
                w,
              )}" height="${f1(B - Y(f[h]))}" rx="2" fill="none" stroke="${
                K.fc
              }" stroke-opacity=".8" stroke-dasharray="3 3"/>`,
            );
          if ((h - wh0) % 4 === 0)
            g.push(
              `<text x="${f1(x + w / 2)}" y="${
                H - 4
              }" text-anchor="middle" font-size="11" fill="${K.axis}">${pad(
                h,
              )}h</text>`,
            );
        });
        g.push(
          `<text x="${Wd - R}" y="${
            T + 2
          }" text-anchor="end" font-size="11" fill="${
            K.axis
          }">kWh per hour</text>`,
        );
        body =
          `<svg data-zoom="1" viewBox="0 0 ${Wd} ${H}" style="display:block;width:100%;height:auto;margin-top:8px;cursor:zoom-in" role="img" aria-label="Energy per hour per string against the forecast. Tap to open the zoomable power graph">${g.join(
            "",
          )}</svg>` +
          legendRow([
            ...pvKeys,
            det.length ? legendKey(K.fc, "Forecast", "dash") : "",
          ]);
      } else if (VIEW === "week") {
        // The next seven days from Solcast, with the likely range as a line
        const ids = [
          E.solcast_today,
          E.solcast_tomorrow,
          ...(E.solcast_days || []),
        ].slice(0, 7);
        const days = ids
          .map((id, i) => {
            const e = id && states[id];
            // Today and tomorrow as the integration has them
            const mine = useSei
              ? [seiKwh, parseFloat(SEI.attributes?.tomorrow_kwh)][i]
              : NaN;
            const v = mine >= 0 ? mine : parseFloat(e?.state);
            const d = new Date(now);
            d.setDate(d.getDate() + i);
            return isNaN(v)
              ? null
              : {
                  v,
                  mid: parseFloat(e?.attributes?.estimate),
                  lo: i === 0 ? p10 : parseFloat(e?.attributes?.estimate10),
                  hi: i === 0 ? p90 : parseFloat(e?.attributes?.estimate90),
                  lab:
                    i === 0
                      ? "Today"
                      : d.toLocaleDateString("en-GB", { weekday: "short" }),
                  act: i === 0 ? yieldT : null,
                };
          })
          .filter(Boolean);
        const HW = 158,
          TW = 18,
          BW = HW - 34;
        const kMax = Math.max(
          5,
          ...days.map((d) =>
            Math.min(d.hi > 0 ? d.hi : d.v, (d.mid > 0 ? d.mid : d.v) * 1.3),
          ),
        );
        const Y = (v) => BW - (Math.min(v, kMax) / kMax) * (BW - TW);
        const bw = (Wd - L - R) / Math.max(days.length, 1);
        const g = [
          `<line x1="${L}" y1="${BW}" x2="${Wd - R}" y2="${BW}" stroke="${
            K.track
          }"/>`,
        ];
        days.forEach((d, i) => {
          const cx = L + i * bw + bw / 2,
            w = Math.min(bw * 0.6, 34);
          if (d.lo > 0 && d.hi > 0)
            g.push(
              `<line x1="${f1(cx)}" y1="${f1(Y(d.hi))}" x2="${f1(cx)}" y2="${f1(
                Y(d.lo),
              )}" stroke="${TILE.sol}" stroke-opacity=".5" stroke-width="2"/>`,
            );
          g.push(
            `<rect x="${f1(cx - w / 2)}" y="${f1(Y(d.v))}" width="${f1(
              w,
            )}" height="${f1(BW - Y(d.v))}" rx="3" fill="${
              TILE.sol
            }" fill-opacity=".35"/>`,
          );
          if (d.act)
            g.push(
              `<rect x="${f1(cx - w / 2)}" y="${f1(Y(d.act))}" width="${f1(
                w,
              )}" height="${f1(BW - Y(d.act))}" rx="3" fill="${TILE.sol}"/>`,
            );
          g.push(
            `<text x="${f1(cx)}" y="${f1(
              Y(d.hi > 0 ? d.hi : d.v) - 5,
            )}" text-anchor="middle" font-size="11" fill="${C.text}">${
              d.v < 10 ? d.v.toFixed(1) : d.v.toFixed(0)
            }</text>`,
            `<text x="${f1(cx)}" y="${
              BW + 16
            }" text-anchor="middle" font-size="11" fill="${
              i ? K.axis : C.text
            }">${d.lab}</text>`,
          );
        });
        body = days.length
          ? `<svg viewBox="0 0 ${Wd} ${HW}" style="display:block;width:100%;height:auto;margin-top:8px" role="img" aria-label="Solar forecast for the next seven days">${g.join(
              "",
            )}</svg>` +
            legendRow([
              legendKey("rgba(245,184,61,.45)", "Forecast kWh"),
              legendKey(TILE.sol, "Today so far"),
              `<span style="color:${K.axis}">line: likely range</span>`,
            ])
          : `<div style="font-size:12px;color:${K.axis};margin-top:8px">No Solcast forecast available.</div>`;
      }
      const title =
        VIEW === "strings"
          ? "Today per string"
          : VIEW === "hourly"
            ? "Today per hour"
            : VIEW === "week"
              ? "Next 7 days"
              : "";
      const switchRow = VIEWS.length
        ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:14px">
      <span style="font-size:13px;color:${K.axis}">${title}</span>${
        VIEWS.length > 1 ? segmented(VIEWS, VIEW, "view", C) : ""
      }</div>`
        : "";
      return mark + headline + switchRow + body;
    },
    FORMS.solarToday,
  );

  // ── Small charts the battery cards share: bars or lines over n positions ──
  // Series { pts: [value or null per x], col, dash, w, op, bars, dots }.
  const miniChart = (n, S, o, C) => {
    const W = 320,
      H = o.h || 110,
      top = 8,
      lo = o.lo,
      hi = o.hi,
      pad = o.pad ?? 4;
    const X = (i) => (n <= 1 ? W / 2 : pad + (i * (W - 2 * pad)) / (n - 1));
    const Y = (v) =>
      top + (H - top) * (1 - (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo));
    let s = `<line x1="0" y1="${H}" x2="${W}" y2="${H}" stroke="${C.track}"/>`;
    (o.refs || []).forEach(([v, l]) => {
      s +=
        `<line x1="0" x2="${W}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(
          1,
        )}" stroke="${C.faint}" stroke-dasharray="3 3"/>` +
        (l
          ? `<text x="${W}" y="${(Y(v) - 3).toFixed(1)}" fill="${
              C.muted
            }" font-size="10" text-anchor="end">${l}</text>`
          : "");
    });
    S.forEach((se) => {
      if (se.bars) {
        const bw = Math.max(Math.min(((W - 2 * pad) / n) * 0.62, 16), 2),
          base = Y(lo);
        se.pts.forEach((v, i) => {
          if (v === null || v === undefined) return;
          const yv = Y(v);
          s += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${yv.toFixed(
            1,
          )}" width="${bw.toFixed(1)}" height="${Math.max(base - yv, 0).toFixed(
            1,
          )}" rx="1.5" fill="${se.col}" fill-opacity="${se.op ?? 1}"/>`;
        });
        return;
      }
      let d = "",
        pen = false;
      se.pts.forEach((v, i) => {
        if (v === null || v === undefined) {
          pen = false;
          return;
        }
        d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
        pen = true;
      });
      if (d)
        s += `<path d="${d}" fill="none" stroke="${se.col}" stroke-width="${
          se.w || 2.5
        }" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (se.dots)
        se.pts.forEach((v, i) => {
          if (v !== null && v !== undefined)
            s += `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(
              1,
            )}" r="2.4" fill="${se.col}"/>`;
        });
    });
    (o.labels || []).forEach((l, i) => {
      if (l)
        s += `<text x="${X(i).toFixed(1)}" y="${H + 14}" fill="${
          C.muted
        }" font-size="10" text-anchor="middle">${l}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${
      H + 18
    }" style="width:100%;height:auto;margin-top:10px;overflow:visible">${s}</svg>`;
  };
  const monthName = (k, o) =>
    new Date(+k.slice(0, 4), +k.slice(5, 7) - 1, 1, 12).toLocaleDateString(
      "en-GB",
      o || { month: "short" },
    );
  // Year marks under a run of months, the last one named
  const yearMarks = (ks) =>
    ks.map((k, i) =>
      k.endsWith("-01")
        ? k.slice(0, 4)
        : i === ks.length - 1 && !(ks[i - 1] || "").endsWith("-01")
          ? monthName(k)
          : "",
    );
  // The last 36 months of day rows, summed per month.
  const monthsBack = (hass, el, count) => {
    const SP = window.SolarPeriod;
    if (!SP || !SP.ready()) {
      setTimeout(() => el.requestUpdate(), 300);
      return null;
    }
    const now = new Date(),
      today = SP.todayIso(),
      cur = today.slice(0, 7);
    const keys = [];
    for (let k = count - 1; k >= 0; k--)
      keys.push(
        SP.iso(new Date(now.getFullYear(), now.getMonth() - k, 1, 12)).slice(
          0,
          7,
        ),
      );
    const rows = SP.daysSync(hass, keys[0] + "-01", SP.addD(today, 1), el);
    if (!rows) return null;
    const M = SP.byMonth(rows);
    const dim = (k) => new Date(+k.slice(0, 4), +k.slice(5, 7), 0).getDate();
    // A month counts as whole when it is over and has (nearly) every day
    const whole = (k) => k < cur && !!M[k] && M[k].n >= dim(k) - 1;
    return { M, keys, whole, cur };
  };

  // ── Battery over time: cycles and round trip per month ────────────────────
  defineCard(
    "solar-energy-insights-battery-over-time",
    "Battery over time",
    "Full cycles and round trip per month, and the round trip against the same months a year earlier.",
    function (states, hass) {
      const SD = window.SolarDash;
      const { C, sub } = SD.ui(this, hass, states);
      const S = SD.config();
      if (!S) return sub("Reading the settings…");
      const E = S.entities || {};
      const TITLE = "Battery over time";
      const head = (t, r) =>
        `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px"><div style="font-size:17px;color:${
          C.text
        };font-weight:500">${t}</div><div style="font-size:12px;color:${
          C.muted
        };white-space:nowrap">${r || ""}</div></div>`;
      const msg = (t) =>
        `<div style="font-size:12px;color:${C.muted};margin-top:8px;white-space:normal;line-height:1.4">${t}</div>`;
      if (!E.battery_charged || !E.battery_discharged)
        return (
          head(TITLE) +
          msg(
            "Needs the battery's charged and discharged counters in the integration's settings.",
          )
        );
      const T = monthsBack(hass, this, 36);
      if (!T) return head(TITLE) + msg("Loading…");
      const { M, keys, whole, cur } = T;
      const note = (t) =>
        `<div style="font-size:12px;color:${C.muted};margin-top:10px;border-top:1px solid ${C.track};padding-top:8px;white-space:normal;line-height:1.5">${t}</div>`;
      const big = (v, unit, s) =>
        `<div style="display:flex;align-items:baseline;gap:8px;margin-top:6px;flex-wrap:wrap"><span style="font-size:34px;font-weight:500;color:${
          C.text
        };line-height:1.1">${v}</span><span style="font-size:14px;color:${
          C.muted
        }">${unit}</span>${
          s
            ? `<span style="font-size:12px;color:${C.muted};white-space:normal">${s}</span>`
            : ""
        }</div>`;
      const sgn = (v) =>
        Math.abs(v) < 0.5
          ? "±0"
          : (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(0);
      const pts = (v) =>
        `${sgn(v)} point${Math.round(Math.abs(v)) === 1 ? "" : "s"}`;
      const kwh = (v) =>
        v >= 1000
          ? Math.round(v).toLocaleString("en-GB")
          : v >= 100
            ? String(Math.round(v))
            : v.toFixed(1);
      const cap =
        S.battery_kwh ||
        (E.battery_capacity ? scaled(states, E.battery_capacity) || 0 : 0);
      const has = (k) =>
        M[k] && M[k].n && (M[k].bc || 0) + (M[k].bd || 0) > 0.5;
      const first = keys.find(has);
      if (!first) return head(TITLE) + msg("No battery data recorded yet.");
      const ks = keys.slice(keys.indexOf(first));
      const eff = (k) =>
        M[k] && M[k].bc > 10 && M[k].n >= 7
          ? Math.min((M[k].bd / M[k].bc) * 100, 110)
          : null;
      const cyc = (k) => (cap > 0 && has(k) ? M[k].bd / cap : null);
      const last12 = ks.filter((k) => k < cur).slice(-12),
        days = last12.reduce((s, k) => s + ((M[k] && M[k].n) || 0), 0);
      const c12 = last12.reduce((s, k) => s + (cyc(k) || 0), 0);
      const lines = [];
      const out = ks.reduce((s, k) => s + ((M[k] && M[k].bd) || 0), 0);
      lines.push(
        `Since ${monthName(first, {
          month: "short",
          year: "numeric",
        })}: <span style="color:${C.text}">${kwh(out)} kWh</span> delivered` +
          (cap > 0 ? ` · ${Math.round(out / cap)} full cycles` : ""),
      );
      // Round trip: the last three whole months against the same months a year earlier
      const r3 = ks
        .filter((k) => k < cur && whole(k) && eff(k) !== null)
        .slice(-3);
      if (r3.length) {
        const ly = (k) => `${+k.slice(0, 4) - 1}${k.slice(4)}`;
        const now =
          (r3.reduce((s, k) => s + M[k].bd, 0) /
            r3.reduce((s, k) => s + M[k].bc, 0)) *
          100;
        const prev = r3.every((k) => eff(ly(k)) !== null)
          ? (r3.reduce((s, k) => s + M[ly(k)].bd, 0) /
              r3.reduce((s, k) => s + M[ly(k)].bc, 0)) *
            100
          : null;
        lines.push(
          `Round trip (discharged ÷ charged): <span style="color:${
            C.text
          }">${Math.round(now)}%</span> over the last ${r3.length} months` +
            (prev !== null
              ? `; the same months a year earlier ${Math.round(
                  prev,
                )}% (<span style="color:${
                  now - prev >= -2 ? C.ok : C.heavy
                }">${pts(now - prev)}</span>)`
              : ""),
        );
      }
      const Ef = ks.map(eff),
        Cy = ks.map(cyc),
        cTop = Math.max(...Cy.filter((v) => v !== null), 1) * 1.15;
      return (
        head(TITLE, cap > 0 ? `${cap.toFixed(1)} kWh` : "") +
        (cap > 0
          ? big(
              Math.round(c12),
              "full cycles",
              `${
                last12.length === 1
                  ? "last whole month"
                  : `last ${last12.length} whole months`
              } · ${(c12 / Math.max(days, 1)).toFixed(2)} a day`,
            )
          : msg(
              "Cycles need the battery's capacity in the integration's settings.",
            )) +
        (cap > 0
          ? `<div style="font-size:12px;color:${C.muted};margin-top:10px">Full cycles per month</div>` +
            miniChart(
              ks.length,
              [{ pts: Cy, col: TILE.bat, bars: true, op: 0.8 }],
              {
                lo: 0,
                hi: cTop,
                h: 70,
                labels: yearMarks(ks),
                pad: 8,
              },
              C,
            )
          : "") +
        (Ef.some((v) => v !== null)
          ? `<div style="font-size:12px;color:${C.muted};margin-top:10px">Round trip per month · %</div>` +
            miniChart(
              ks.length,
              [{ pts: Ef, col: TILE.fc, dots: true, w: 2 }],
              {
                lo: 70,
                hi: 100,
                h: 56,
                refs: [[90, "90%"]],
                labels: yearMarks(ks),
                pad: 8,
              },
              C,
            )
          : "") +
        note(
          lines.join("<br>") +
            `<div style="color:${C.muted};margin-top:6px">Winter reads a few points lower (cold cells, longer standby), so compare the same months across years. A drop that stays from one year to the next points to ageing.</div>`,
        )
      );
    },
  );

  // ── Would a bigger battery pay? A virtual battery on top of the real one ──
  FORMS.batteryUpgrade = {
    schema: [
      { name: "offers", selector: { object: {} } },
      { name: "highlight", selector: { text: {} } },
      {
        name: "min_soc",
        selector: {
          number: {
            min: 0,
            max: 50,
            step: 1,
            mode: "box",
            unit_of_measurement: "%",
          },
        },
      },
      {
        name: "max_kw",
        selector: {
          number: {
            min: 0.5,
            max: 30,
            step: 0.5,
            mode: "box",
            unit_of_measurement: "kW",
          },
        },
      },
      { name: "typical_kwh", selector: { object: {} } },
      { name: "since", selector: { date: {} } },
    ],
    labels: {
      offers:
        "Offers: a list of kwh and price (each a number or an entity), modules: 2 for two of it (empty: the integration's battery offer)",
      highlight: "The size to judge, kWh or an entity (empty: the first offer)",
      min_soc: "The extra battery's lowest level",
      max_kw: "Its most power in or out",
      typical_kwh:
        "A typical year's solar, 12 monthly kWh (PVGIS, say), for the months not lived yet",
      since: "Use the hours from (empty: all recorded)",
    },
    stub: { min_soc: 5, max_kw: 5 },
  };
  // A number in the card's settings, or an entity holding it.
  const numberOf = (states, v) => {
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.includes(".") && states[v])
      return parseFloat(states[v].state);
    const x = parseFloat(v);
    return Number.isFinite(x) ? x : NaN;
  };
  defineCard(
    "solar-energy-insights-battery-upgrade",
    "Would a bigger battery pay?",
    "A virtual extra battery replayed over your real hourly import and export: what each size would save, per month and per day, against what it costs.",
    function (states, hass) {
      const el = this,
        SD = window.SolarDash;
      const { C, sub } = SD.ui(el, hass, states);
      const S = SD.config();
      if (!S) return sub("Reading the settings…");
      const cfg = this._config || {};
      const E = S.entities || {},
        TD = S.today || {};
      const head = (r) =>
        `<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">
  <div style="font-size:17px;color:${
    C.text
  };font-weight:500">Would a bigger battery pay?</div><div style="font-size:12px;color:${
    C.muted
  };white-space:nowrap">${r || ""}</div></div>`;
      const say = (t) =>
        `<div style="font-size:12px;color:${C.muted};margin-top:8px;white-space:normal">${t}</div>`;
      const IDS = {
        i: [TD.import, E.import].filter(Boolean),
        e: [TD.export, E.export].filter(Boolean),
      };
      if (!IDS.i.length || !IDS.e.length)
        return (
          head() +
          say(
            "Needs the grid import and export counters in the integration's settings.",
          )
        );

      // ── Settings
      const MIN_SOC = Number.isFinite(+cfg.min_soc) ? +cfg.min_soc : 5;
      const P_MAX = +cfg.max_kw > 0 ? +cfg.max_kw : 5;
      const P = S.prices || {};
      const ct = (id, d) => {
        const v = id ? parseFloat(states[id]?.state) : NaN;
        return (Number.isFinite(v) ? v : d) / 100;
      };
      const price = ct(P.buy, P.buy_ct ?? 30),
        feedIn = ct(P.sell, P.sell_ct ?? 8);
      // Without offers in the card, the integration's battery offer, once and twice
      const own = S.offer || {};
      const offersIn = Array.isArray(cfg.offers)
        ? cfg.offers
        : own.kwh
          ? [
              { kwh: own.kwh, price: own.price },
              { kwh: own.kwh, price: own.price, modules: 2 },
            ]
          : [];
      const offers = offersIn
        .map((o) => {
          const m = Math.max(1, Math.round(+o.modules || 1));
          const kwh = numberOf(states, o.kwh),
            eur = numberOf(states, o.price);
          return Number.isFinite(kwh) && kwh > 0
            ? {
                x: Math.round(kwh * m * 10) / 10,
                cost: Number.isFinite(eur) && eur > 0 ? eur * m : null,
                one: m === 1,
                unit: [kwh, eur],
                tap:
                  typeof o.price === "string" && o.price.includes(".")
                    ? o.price
                    : typeof o.kwh === "string" && o.kwh.includes(".")
                      ? o.kwh
                      : null,
              }
            : null;
        })
        .filter(Boolean)
        .filter((o, i, a) => a.findIndex((p) => p.x === o.x) === i)
        .sort((a, b) => a.x - b.x);
      const hlIn = numberOf(states, cfg.highlight);
      const upKwh =
        Number.isFinite(hlIn) && hlIn > 0
          ? hlIn
          : offersIn.length
            ? numberOf(states, offersIn[0].kwh)
            : 5;
      const shown = offers.length
        ? offers
        : [
            { x: 5, cost: null },
            { x: 10, cost: null },
          ];
      // Every combination of up to two single offers, for the curve
      const singles = offers.filter((o) => o.one && o.unit[1] > 0);
      const COMBOS = [];
      singles.forEach((a, i) =>
        singles
          .slice(i)
          .forEach((b) =>
            COMBOS.push([
              Math.round((a.unit[0] + b.unit[0]) * 10) / 10,
              a.unit[1] + b.unit[1],
            ]),
          ),
      );
      singles.forEach((a) => COMBOS.push([a.unit[0], a.unit[1]]));
      offers.forEach((o) => o.cost !== null && COMBOS.push([o.x, o.cost]));
      const COMBO = [...new Map(COMBOS.map((c) => [c[0], c])).values()];
      const cT = E.battery_charged ? scaled(states, E.battery_charged) : null,
        dT = E.battery_discharged ? scaled(states, E.battery_discharged) : null;
      // The round trip measured on the real battery
      const rt =
        dT > 0 && cT > 0 ? Math.min(Math.max(dT / cT, 0.8), 0.99) : 0.92;
      const eta = Math.sqrt(rt);
      const eur = (v) => (isFinite(v) ? "€" + Math.round(v) : "–");

      // ── Hourly import and export since the start, kept for an hour
      const since = cfg.since || S.history_start || null;
      const from = since
        ? new Date(since + (String(since).length <= 10 ? "T00:00" : ""))
        : new Date(Date.now() - 365 * 864e5);
      const ids = [...IDS.i, ...IDS.e];
      const UPG = keepFor(
        el,
        "card:battery-upgrade:" +
          ids.join(",") +
          "@" +
          from.toISOString().slice(0, 10),
        { every: 3600e3 },
        async () => {
          const r = await hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: from.toISOString(),
            end_time: new Date(new Date().setMinutes(0, 0, 0)).toISOString(),
            statistic_ids: ids,
            period: "hour",
            types: ["change"],
            units: { energy: "kWh" },
          });
          const rows = {},
            src = {};
          Object.entries(IDS).forEach(([k, list]) => {
            const id = list.find((x) => r[x] && r[x].length);
            if (!id) return;
            src[k] = { id, first: r[id][0].start };
            r[id].forEach((x) => {
              const t = new Date(x.start).getTime();
              rows[t] = rows[t] || { t };
              const v = x.change;
              rows[t][k] = (rows[t][k] || 0) + (v > 0 && v < 30 ? v : 0);
            });
          });
          return {
            src,
            H: Object.values(rows)
              .map((x) => [
                x.t,
                Math.round((+x.i || 0) * 1000) / 1000,
                Math.round((+x.e || 0) * 1000) / 1000,
              ])
              .sort((a, b) => a[0] - b[0]),
          };
        },
      );
      if (!UPG.v)
        return (
          head() +
          say(
            UPG.error
              ? `Could not read the hours: ${UPG.error}`
              : "Replaying your hourly data…",
          )
        );
      const H = UPG.v.H.map(([t, i, e]) => ({ t, i, e }));
      if (H.length < 24 * 7)
        return head() + say("Needs at least a week of hourly statistics.");

      // ── The virtual battery: it charges only from what was really exported
      // and gives only into what was really bought, so the real battery stays
      // exactly as it was and there is nothing to calibrate.
      const sim = (extra) => {
        const use = extra * (1 - MIN_SOC / 100);
        let lvl = 0;
        const out = new Array(H.length);
        for (let k = 0; k < H.length; k++) {
          const imp = H[k].i,
            exp = H[k].e;
          const dis = Math.min(imp, P_MAX, lvl * eta);
          lvl -= dis / eta;
          const ch = Math.min(exp, P_MAX, (use - lvl) / eta);
          lvl += ch * eta;
          out[k] = [imp - dis, exp - ch];
        }
        return out;
      };
      const SIZES = [
        ...new Set([
          0,
          1,
          2,
          3,
          4,
          5,
          6,
          8,
          10,
          12,
          13,
          14,
          16,
          upKwh,
          ...shown.map((o) => o.x),
          ...COMBO.map((c) => c[0]),
        ]),
      ].sort((a, b) => a - b);
      const W = (window.__sei = window.__sei || {});
      const simKey = [
        UPG.v.H.length,
        H[H.length - 1].t,
        MIN_SOC,
        P_MAX,
        rt.toFixed(3),
        SIZES.join("/"),
      ].join();
      if (!W.upgSim || W.upgSim.k !== simKey) {
        const R = {};
        SIZES.forEach((x) => {
          R[x] = sim(x);
        });
        W.upgSim = { k: simKey, R };
      }
      const R = W.upgSim.R;
      const base = R[0];
      const value = (x, a, b) => {
        let v = 0,
          kwh = 0;
        const s = R[x];
        for (let k = a; k < b; k++) {
          const dI = base[k][0] - s[k][0],
            dE = base[k][1] - s[k][1];
          v += dI * price - dE * feedIn;
          kwh += dI;
        }
        return [v, kwh];
      };
      const idxFrom = (ms) => {
        let k = 0;
        while (k < H.length && H[k].t < ms) k++;
        return k;
      };
      // ── How complete the hours are
      const span = Math.round((H[H.length - 1].t - H[0].t) / 3600e3) + 1;
      const cover = (H.length / span) * 100;
      let totI = 0,
        totE = 0;
      H.forEach((h) => {
        totI += h.i;
        totE += h.e;
      });
      const trust =
        cover >= 95
          ? [C.ok, "mdi:check-circle"]
          : cover >= 80
            ? [C.heavy, "mdi:alert-circle"]
            : [C.bad, "mdi:close-circle"];

      // ── Per month: replayed, and from a typical year for the months not lived yet
      const TYP =
        Array.isArray(cfg.typical_kwh) && cfg.typical_kwh.length === 12
          ? cfg.typical_kwh.map(Number)
          : window.SolarPeriod?.typical || null;
      const mKey = (t) => {
        const d = new Date(t);
        return d.getFullYear() * 12 + d.getMonth();
      };
      const months = {};
      H.forEach((h, k) => {
        const mk = mKey(h.t);
        (months[mk] = months[mk] || { from: k, to: k + 1 }).to = k + 1;
      });
      const mk0 = Object.keys(months).map(Number);
      // "ceil": the most any battery could earn that month: every kWh bought, as
      // far as there was export to fill it, less the feed-in given up for it.
      const valMonth = (x, mk) => {
        if (x !== "ceil") return value(x, months[mk].from, months[mk].to)[0];
        let im = 0,
          ex = 0;
        for (let k = months[mk].from; k < months[mk].to; k++) {
          im += H[k].i;
          ex += H[k].e;
        }
        return Math.min(im, ex * rt) * (price - feedIn / rt);
      };
      const cov = (mk) => {
        const m = months[mk];
        return (
          (m.to - m.from) /
          24 /
          new Date(Math.floor(mk / 12), (mk % 12) + 1, 0).getDate()
        );
      };
      // Value per typical kWh, from months with at least 10 days of data
      const fit = (x) => {
        if (!TYP) return 0;
        let num = 0,
          den = 0;
        mk0.forEach((mk) => {
          const c = cov(mk);
          if (c * 30 >= 10) {
            num += valMonth(x, mk) / c;
            den += TYP[mk % 12];
          }
        });
        return den ? num / den : 0;
      };
      const yearly = (x) => {
        const f = fit(x);
        let tot = 0,
          meas = 0,
          seen = 0;
        for (let m = 0; m < 12; m++) {
          const have = mk0.filter((mk) => mk % 12 === m && cov(mk) >= 0.33);
          if (have.length) {
            tot +=
              have.reduce((s, mk) => s + valMonth(x, mk) / cov(mk), 0) /
              have.length;
            meas++;
          } else if (TYP) tot += f * TYP[m];
          seen++;
        }
        // Without a typical year, the months lived stand for the year
        if (!TYP && meas) tot = (tot / meas) * 12;
        return { tot, meas, seen };
      };

      // ── The offers: last 30 days, since the start, a year
      const now = Date.now(),
        i30 = idxFrom(now - 30 * 864e5);
      const card = (o) => {
        const x = o.x,
          cost = o.cost;
        const [v30, k30] = value(x, i30, H.length),
          [vAll] = value(x, 0, H.length),
          y = yearly(x);
        const pb = cost !== null && y.tot > 0 ? cost / y.tot : Infinity;
        const pc = pb <= 8 ? C.ok : pb <= 15 ? C.heavy : C.bad;
        const hl = x === upKwh;
        return `<div ${o.tap ? `data-more="${o.tap}" ` : ""}style="background:${
          hl ? "rgba(139,227,106,.12)" : C.track
        };border-radius:12px;padding:10px;${
          hl ? `outline:1px solid ${C.ok}55;` : ""
        }${o.tap ? "cursor:pointer" : ""}">
    <div style="font-size:12px;color:${hl ? C.ok : C.muted}">+${x} kWh${
      cost !== null ? ` · €${Math.round(cost).toLocaleString("en")}` : ""
    }</div>
    ${
      cost !== null
        ? `<div style="font-size:10px;color:${C.faint}">€${Math.round(
            cost / x,
          )}/kWh</div>`
        : ""
    }
    <div style="font-size:20px;color:${C.text};margin-top:2px">${eur(
      y.tot,
    )}<span style="font-size:11px;color:${C.muted}">/yr</span></div>
    ${
      cost !== null
        ? `<div style="font-size:11px;color:${
            C.muted
          }">payback <span style="color:${pc}">${
            isFinite(pb) ? pb.toFixed(1) + " yrs" : "–"
          }</span></div>`
        : ""
    }
    <div style="font-size:10px;color:${
      C.faint
    };margin-top:4px">30 days €${v30.toFixed(0)} · ${k30.toFixed(
      0,
    )} kWh<br>since start €${vAll.toFixed(0)}</div></div>`;
      };
      onTap(el, (ev) => {
        // A month's bar or a day's square: its figures under it, until tapped again
        const pk = tappedOn(ev, "data-uppick");
        if (pk) {
          const v = pk.getAttribute("data-uppick");
          el.__upPick = el.__upPick === v ? null : v;
          el.requestUpdate();
          return true;
        }
        const m = tappedOn(ev, "data-more");
        if (!m) return false;
        el.dispatchEvent(
          new CustomEvent("hass-more-info", {
            bubbles: true,
            composed: true,
            detail: { entityId: m.getAttribute("data-more") },
          }),
        );
        return true;
      });
      const yUp = yearly(upKwh);

      // ── Diminishing returns: a year's value per size, and what each offer needs
      const vals = SIZES.map((x) => yearly(x).tot);
      const need = COMBO.map(([x, c]) => [x, c / 15, c]);
      const Wc = 300,
        Hc = 120,
        xmax = Math.max(...SIZES),
        vmax = Math.max(...vals, ...need.map((o) => o[1]), 1) * 1.12;
      const X = (x) => (x / xmax) * Wc,
        Y = (v) => Hc - (v / vmax) * Hc;
      const curve = SIZES.map(
        (x, i) => `${X(x).toFixed(1)},${Y(vals[i]).toFixed(1)}`,
      ).join(" ");
      const valAt = (x) => vals[SIZES.indexOf(x)];
      const offerMarks = need
        .map(([x, v, c]) => {
          const ok = valAt(x) >= v,
            col = ok ? C.ok : C.bad;
          return `<line x1="${X(x)}" x2="${X(x)}" y1="${Y(valAt(x))}" y2="${Y(
            v,
          )}" stroke="${col}" stroke-width="1" stroke-dasharray="2 2" opacity=".7"/>
    <rect x="${X(x) - 4}" y="${
      Y(v) - 4
    }" width="8" height="8" rx="1.5" fill="none" stroke="${col}" stroke-width="1.6"/>
    <text x="${X(x)}" y="${Y(v) - 8}" fill="${
      C.muted
    }" font-size="9" text-anchor="middle">€${(c / 1000).toFixed(1)}k</text>`;
        })
        .join("");
      const dots = SIZES.map(
        (x, i) =>
          `<circle cx="${X(x)}" cy="${Y(vals[i])}" r="${
            x === upKwh ? 5 : 2.5
          }" fill="${x === upKwh ? C.ok : TILE.sol}"/>`,
      ).join("");

      // ── The highlighted size per month, the last 12
      const months12 = Array.from({ length: 12 }, (_, i) => {
        const d = new Date();
        d.setDate(1);
        d.setMonth(d.getMonth() - 11 + i);
        return d.getFullYear() * 12 + d.getMonth();
      });
      const f = fit(upKwh);
      const mv = months12.map((mk) =>
        months[mk] && cov(mk) >= 0.05
          ? { v: valMonth(upKwh, mk), est: false, part: cov(mk) < 0.9 }
          : TYP
            ? { v: f * TYP[mk % 12], est: true }
            : { v: 0, est: true, none: true },
      );
      const mmax = Math.max(...mv.map((m) => m.v), 1);
      const picked = el.__upPick || "";
      const pickedAt = (kind) =>
        picked.startsWith(kind + ":") ? +picked.slice(kind.length + 1) : null;
      const mSel = pickedAt("m"),
        dSel = pickedAt("d");
      // What was tapped, in a strip under its chart
      const pickStrip = (title, line) =>
        `<div style="background:${C.track};border-radius:10px;padding:8px 10px;margin-top:8px;font-size:12px;color:${C.muted};white-space:normal"><div style="color:${C.text};font-weight:500">${title}</div>${line}</div>`;
      const bars = mv
        .map((m, i) => {
          const h = Math.max((m.v / mmax) * 100, m.v > 0 ? 2 : 0);
          const lbl = new Date(
            Math.floor(months12[i] / 12),
            months12[i] % 12,
            1,
          ).toLocaleDateString("en-GB", {
            month: "short",
          });
          return `<div data-uppick="m:${i}" style="display:flex;flex-direction:column;justify-content:flex-end;height:100%;cursor:pointer${
            mSel !== null && mSel !== i ? ";opacity:.4" : ""
          }">
    <div style="font-size:9px;color:${
      m.est ? C.faint : C.muted
    };text-align:center">${m.v >= 1 ? Math.round(m.v) : ""}</div>
    <div style="height:${h}%;border-radius:2px 2px 0 0;background:${
      m.est ? "transparent" : TILE.bat
    };${
      m.est ? `border:1px dashed ${TILE.bat}88;border-bottom:none` : ""
    }"></div></div>`;
        })
        .join("");
      const mlabels = months12
        .map(
          (mk, i) =>
            `<div style="font-size:9px;color:${C.faint};text-align:center">${
              i % 2
                ? ""
                : new Date(Math.floor(mk / 12), mk % 12, 1).toLocaleDateString(
                    "en-GB",
                    { month: "short" },
                  )
            }</div>`,
        )
        .join("");

      // ── The last 30 days: the extra kWh of solar the size would have kept
      const dayCells = [];
      for (let dd = 29; dd >= 0; dd--) {
        const d0 = new Date();
        d0.setHours(0, 0, 0, 0);
        d0.setDate(d0.getDate() - dd);
        const a = idxFrom(d0.getTime()),
          b = idxFrom(d0.getTime() + 864e5);
        dayCells.push([d0, a < b ? value(upKwh, a, b)[1] : null]);
      }
      const dmax = Math.max(...dayCells.map((d) => d[1] || 0), 0.5);
      const cells = dayCells
        .map(
          ([d, k], i) =>
            `<div data-uppick="d:${i}" style="cursor:pointer;aspect-ratio:1;border-radius:3px;${
              dSel === i ? `box-shadow:0 0 0 2px ${C.text};` : ""
            }background:${
              k === null
                ? C.track
                : k < 0.1
                  ? C.track
                  : `rgba(139,227,106,${(0.2 + (0.8 * k) / dmax).toFixed(2)})`
            };${k === null ? "opacity:.5" : ""}"></div>`,
        )
        .join("");
      const helped = dayCells.filter((d) => d[1] >= 0.5).length;
      const mPick =
        mSel === null || !mv[mSel]
          ? ""
          : pickStrip(
              new Date(
                Math.floor(months12[mSel] / 12),
                months12[mSel] % 12,
                1,
              ).toLocaleDateString("en-GB", { month: "long", year: "numeric" }),
              mv[mSel].none
                ? "No data for this month"
                : `<span style="color:${C.text}">€${mv[mSel].v.toFixed(
                    0,
                  )}</span> with +${upKwh} kWh${
                    mv[mSel].est
                      ? " · estimated from your typical year"
                      : mv[mSel].part
                        ? " · part of the month recorded"
                        : " · replayed from your data"
                  }`,
            );
      const dPick =
        dSel === null || !dayCells[dSel]
          ? ""
          : pickStrip(
              dayCells[dSel][0].toLocaleDateString("en-GB", {
                weekday: "long",
                day: "numeric",
                month: "long",
              }),
              dayCells[dSel][1] === null
                ? "No data for this day"
                : `+${upKwh} kWh would have kept <span style="color:${
                    C.text
                  }">${dayCells[dSel][1].toFixed(
                    1,
                  )} kWh</span> more of the solar · about €${(
                    dayCells[dSel][1] *
                    (price - feedIn)
                  ).toFixed(2)}`,
            );

      // ── Data check: each month's hours against the History page's days
      const SP = window.SolarPeriod;
      const firstDay = new Date(H[0].t);
      const dayRows =
        SP && SP.ready()
          ? SP.daysSync(hass, SP.iso(firstDay), SP.addD(SP.todayIso(), 1), el)
          : null;
      const snapM = {};
      Object.entries(dayRows || {}).forEach(([d, r]) => {
        const dt = new Date(d + "T12:00"),
          k = dt.getFullYear() * 12 + dt.getMonth();
        const o = (snapM[k] = snapM[k] || { i: 0, e: 0, n: 0 });
        o.i += +r.i || 0;
        o.e += +r.e || 0;
        o.n++;
      });
      const mrows = Object.keys(months)
        .map(Number)
        .sort((a, b) => a - b)
        .map((mk) => {
          const m = months[mk];
          let i = 0,
            e = 0;
          for (let k = m.from; k < m.to; k++) {
            i += H[k].i;
            e += H[k].e;
          }
          const sn = snapM[mk];
          const lbl = new Date(
            Math.floor(mk / 12),
            mk % 12,
            1,
          ).toLocaleDateString("en-GB", {
            month: "short",
            year: "2-digit",
          });
          const hrs = m.to - m.from,
            full =
              new Date(Math.floor(mk / 12), (mk % 12) + 1, 0).getDate() * 24;
          return `<span>${lbl}</span><span style="text-align:right;color:${
            hrs < full * 0.9 ? C.heavy : C.muted
          }">${Math.round(hrs / 24)} d</span>
    <span style="text-align:right;color:${C.text}">${i.toFixed(
      1,
    )}</span><span style="text-align:right">${e.toFixed(0)}</span>
    <span style="text-align:right;color:${C.muted}">${
      sn
        ? `${sn.i.toFixed(1)} / ${sn.e.toFixed(0)} <span style="color:${
            C.faint
          }">(${sn.n} d)</span>`
        : "–"
    }</span>`;
        })
        .join("");
      const SRC = UPG.v.src || {};
      const srcTxt = ["i", "e"]
        .map((k) =>
          SRC[k]
            ? `${k === "i" ? "bought" : "exported"}: ${
                SRC[k].id
              } from ${new Date(SRC[k].first).toLocaleDateString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
              })}`
            : `${k === "i" ? "bought" : "exported"}: no statistics`,
        )
        .join(" · ");
      const check = `<div style="border-top:1px solid ${C.track};margin-top:16px;padding-top:12px">
  <div style="font-size:12px;color:${C.muted};margin-bottom:8px">Data check · kWh per month</div>
  <div style="display:grid;grid-template-columns:52px 34px 1fr 1fr 1.6fr;gap:4px 8px;font-size:11px;color:${C.muted}">
    <span style="color:${C.faint}">Month</span><span style="text-align:right;color:${C.faint}">data</span><span style="text-align:right;color:${C.faint}">bought</span><span style="text-align:right;color:${C.faint}">exported</span><span style="text-align:right;color:${C.faint}">day rows</span>
    ${mrows}</div>
  <div style="font-size:10px;color:${C.faint};margin-top:6px;white-space:normal">Hourly statistics used – ${srcTxt}. The day rows are the History page's own, read separately; both should roughly agree.</div></div>`;

      const pbCost = (shown.find((o) => o.x === upKwh) || {}).cost ?? null;
      const pb = pbCost !== null && yUp.tot > 0 ? pbCost / yUp.tot : Infinity;
      const ceil = yearly("ceil").tot;
      const verdict = !(yUp.tot > 0)
        ? [C.muted, "Not enough data yet"]
        : pbCost === null
          ? [C.text, `+${upKwh} kWh would save about ${eur(yUp.tot)} a year`]
          : pb <= 8
            ? [C.ok, `+${upKwh} kWh pays for itself in ~${pb.toFixed(0)} years`]
            : pb <= 15
              ? [
                  C.heavy,
                  `+${upKwh} kWh pays back in ~${pb.toFixed(
                    0,
                  )} years – borderline`,
                ]
              : [C.bad, `+${upKwh} kWh wouldn’t pay back within 15 years`];
      const firstTxt = new Date(H[0].t).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
      const lived =
        yUp.meas >= 12
          ? "Per year = the months lived, replayed"
          : TYP
            ? `Per year = measured months + an estimate from your typical year for the ${
                12 - yUp.meas
              } month${12 - yUp.meas === 1 ? "" : "s"} not lived yet`
            : yUp.meas < 12
              ? `Per year = the ${yUp.meas} month${
                  yUp.meas === 1 ? "" : "s"
                } lived so far, scaled to 12; a typical year in the card's settings fills the rest by season`
              : "Per year = the months lived";
      return (
        head(`since ${firstTxt}`) +
        `
  <div style="font-size:15px;color:${verdict[0]};margin-top:6px">${
    verdict[1]
  }</div>
  <div style="font-size:11px;color:${
    trust[0]
  };margin-top:4px;white-space:normal"><ha-icon icon="${
    trust[1]
  }" style="--mdc-icon-size:13px"></ha-icon>
    Built on your real import & export · ${Math.round(
      cover,
    )}% of hours recorded · ${Math.round(totE)} kWh exported, ${Math.round(
      totI,
    )} kWh bought so far</div>
  <div style="display:grid;grid-template-columns:repeat(${
    shown.length
  },minmax(0,1fr));gap:8px;margin-top:12px">${shown.map(card).join("")}</div>
  <div style="font-size:12px;color:${
    C.muted
  };margin-top:10px;white-space:normal"><ha-icon icon="mdi:infinity" style="--mdc-icon-size:14px;color:${
    C.muted
  }"></ha-icon> Even an <span style="color:${
    C.text
  }">unlimited</span> battery would be worth at most <span style="color:${
    C.text
  }">${eur(ceil)}/yr</span> – that’s the ceiling for any upgrade.</div>
  <div style="font-size:10px;color:${
    C.faint
  };margin-top:6px;white-space:normal">${lived} · ${Math.round(
    price * 100,
  )} ct in · ${(feedIn * 100).toFixed(1)} ct out</div>

  <div style="font-size:12px;color:${
    C.muted
  };margin:16px 0 4px">Value per year by added capacity</div>
  <svg viewBox="-4 -8 ${Wc + 8} ${
    Hc + 26
  }" style="width:100%;height:auto;overflow:visible">
    <line x1="0" y1="${Hc}" x2="${Wc}" y2="${Hc}" stroke="${C.track}"/>
    <polygon points="0,${Hc} ${curve} ${Wc},${Hc}" fill="${
      TILE.sol
    }" fill-opacity="0.12"/>
    <polyline points="${curve}" fill="none" stroke="${
      TILE.sol
    }" stroke-width="2.5" stroke-linejoin="round"/>${offerMarks}${dots}
    ${[0, 4, 8, 12, 16]
      .filter((x) => x <= xmax)
      .map(
        (x) =>
          `<text x="${X(x)}" y="${Hc + 14}" fill="${
            C.muted
          }" font-size="10" text-anchor="middle">+${x}</text>`,
      )
      .join("")}
    <text x="${Wc}" y="${Y(vals[vals.length - 1]) - 6}" fill="${
      TILE.sol
    }" font-size="10" text-anchor="end">€${Math.round(
      vals[vals.length - 1],
    )}/yr</text>
  </svg>
  <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:${
    C.muted
  }">
    <span><span style="display:inline-block;width:12px;border-top:3px solid ${
      TILE.sol
    };vertical-align:middle;margin-right:4px"></span>value per year</span>${
      need.length
        ? `<span><span style="display:inline-block;width:8px;height:8px;border:1.6px solid ${C.bad};border-radius:2px;vertical-align:middle;margin-right:4px"></span>offer · value needed to pay back in 15 years (green = reached)</span>`
        : ""
    }</div>

  <div style="font-size:12px;color:${
    C.muted
  };margin:16px 0 4px">+${upKwh} kWh value per month · last 12 months</div>
  <div style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:3px;height:90px;align-items:end">${bars}</div>
  <div style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:3px;margin-top:3px">${mlabels}</div>${mPick}
  <div style="font-size:10px;color:${
    C.faint
  };margin-top:4px">Solid = replayed from your data${
    TYP ? " · dashed = estimated from your typical year" : ""
  }</div>

  <div style="display:flex;justify-content:space-between;font-size:12px;color:${
    C.muted
  };margin:16px 0 6px">
    <span>Days +${upKwh} kWh would have helped · last 30 days</span><span style="color:${
      C.text
    }">${helped} of 30</span></div>
  <div style="display:grid;grid-template-columns:repeat(15,minmax(0,1fr));gap:3px">${cells}</div>${dPick}
  ${check}
  <div style="font-size:10px;color:${
    C.faint
  };margin-top:6px;white-space:normal">Brighter = more extra solar kept · tap a month or a day for its figures · extra battery: round-trip ${Math.round(
    rt * 100,
  )}% · min ${MIN_SOC}% · ${P_MAX} kW max</div>`
      );
    },
    FORMS.batteryUpgrade,
  );

  FORMS.glance = {
    schema: [
      { name: "battery_power", selector: { entity: { domain: "sensor" } } },
      { name: "invert_battery", selector: { boolean: {} } },
      { name: "live", selector: { boolean: {} } },
      {
        name: "tap",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "jump", label: "Jump to the card that explains it" },
              { value: "none", label: "Nothing" },
            ],
          },
        },
      },
    ],
    labels: {
      battery_power: "The battery's power, positive while charging",
      invert_battery: "The battery's power is positive while discharging",
      live: "Show the live power under the tiles",
      tap: "Tapping a tile",
    },
    stub: { live: true, tap: "jump" },
  };

  // The Solar page at a glance: now, tonight and the next day as three tinted
  // tiles in one row, with the live power under them. Narrow enough for a phone.
  const glanceWatts = (w) =>
    w === null
      ? "–"
      : Math.abs(w) >= 1000
        ? (w / 1000).toFixed(1) + '<span class="u"> kW</span>'
        : Math.round(w) + '<span class="u"> W</span>';
  const glanceTap = (el) => {
    if (el.__glanceTap || !el.shadowRoot) return;
    el.__glanceTap = true;
    el.shadowRoot.addEventListener("click", (ev) => {
      const hit = (ev.composedPath ? ev.composedPath() : [ev.target]).find(
        (n) => n && n.dataset && n.dataset.jump,
      );
      if (hit && window.SolarDash) window.SolarDash.jump(hit.dataset.jump);
    });
  };
  defineCard(
    "solar-energy-insights-glance",
    "Solar at a glance",
    "The battery, tonight and the solar as three tiles in one row, with the live power under them.",
    function (states, hass) {
      const el = this;
      const cfg = el._config || {};
      const { C, val, attr, num, hm, ws, waiting } = window.SolarDash.ui(
        el,
        hass,
        states,
      );
      const ENT = (config() || {}).entities || {};
      const summary = states[own("summary")];
      const rows = summary?.attributes?.rows || [];
      const phase = summary?.state || "day";
      const plan = ws("plan", "solar_energy_insights/plan", 60);
      if (!plan) return waiting("plan", "the plan");
      const TONE = {
        good: C.ok,
        warn: C.heavy,
        bad: C.bad,
        neutral: "var(--secondary-text-color, #c7c7cc)",
      };
      const row = (...labels) => rows.find((r) => labels.includes(r.label));
      const watts = (id) => {
        const v = num(val(id || ""));
        if (v === null) return null;
        const kw = /^kW$/i.test(
          states[id]?.attributes?.unit_of_measurement || "",
        );
        return v * (kw ? 1000 : 1);
      };
      const kwhText = (v) =>
        v === null || v === undefined
          ? "–"
          : (v >= 10 ? Math.round(v) : (+v).toFixed(1)) +
            '<span class="u"> kWh</span>';
      const soc = num(summary?.attributes?.soc ?? val(ENT.soc || ""));
      const solarW = watts(ENT.solar_power);
      const gridW = watts(ENT.grid_power);
      const batW0 = watts(cfg.battery_power);
      // Charging is positive unless the sensor says otherwise.
      const batW = batW0 === null ? null : cfg.invert_battery ? -batW0 : batW0;
      const LIVE = 50;

      // Three tiles that follow the battery through the day: what it holds,
      // how far it carries the house tonight, and the sun that fills it.
      // A thin bar along each tile's bottom draws its number.
      const night = plan.night;
      const charge = plan.charge || {};
      const now = Date.now();
      const at = (iso) => (iso ? new Date(iso).getTime() : null);
      const pctBar = (v) => Math.max(0, Math.min(100, Math.round(v || 0)));
      const sym = moneySign(hass);
      const hour = new Date().getHours();
      const tomorrow = phase !== "day" && hour >= 12;
      const daytime = phase === "day";

      // Battery: its charge, and where today's sun takes it.
      const battery = row("Battery");
      const peak =
        daytime && charge.peak_pct !== null && charge.peak_pct !== undefined
          ? pctBar(charge.peak_pct)
          : null;
      const bValue =
        soc === null ? "–" : Math.round(soc) + '<span class="u"> %</span>';
      // Every tile's words about the battery come from the integration, which
      // knows how certain they are.
      const says = (r) => r?.note || r?.main || "";
      const bNote = says(battery);
      const bBar = { fill: [[pctBar(soc), C.ok]], ghost: peak };

      // Tonight: when the battery runs out, and the grid after it.
      const tonightRow = row("Tonight");
      let tValue = "–",
        tNote = "learning your nights",
        tBar = { fill: [] };
      if (night) {
        const typ = night.typical || {};
        const start = Math.max(now, at(plan.sunset) || now);
        const end = at(plan.sunrise) || start;
        const span = Math.max(end - start, 1);
        const cost = plan.costs?.night_grid;
        const grid = `${(+(typ.grid_kwh || 0)).toFixed(1)} kWh grid${
          cost ? ` · ${sym}${(+cost).toFixed(2)}` : ""
        }`;
        if (night.outlook === "grid") {
          const out = at(typ.reserve_at);
          if (out !== null && out <= now) {
            tValue = "Grid";
            tNote = plan.grid_since
              ? `since ${hm(
                  plan.grid_since,
                )}<br><span style="white-space:nowrap">${grid.replace(
                  " grid",
                  "",
                )} to go</span>`
              : `${grid} until sunrise`;
            tBar = { fill: [[100, ENERGY_COLOURS.grid]] };
          } else {
            const covered = pctBar(((out - start) / span) * 100);
            tValue = hm(typ.reserve_at);
            tNote = `then ${grid}`;
            tBar = {
              fill: [
                [covered, C.ok],
                [100 - covered, ENERGY_COLOURS.grid],
              ],
            };
          }
        } else if (night.outlook === "borderline") {
          tValue = `${night.lasting}<span class="u">/${night.nights}</span>`;
          tNote = "recent nights last";
          tBar = {
            fill: [[pctBar((night.lasting / (night.nights || 1)) * 100), C.ok]],
          };
        } else {
          tValue = hm(plan.sunrise);
          tNote = `till sunrise · ${(+(typ.spare_kwh || 0)).toFixed(
            1,
          )} kWh spare`;
          tBar = { fill: [[100, C.ok]] };
        }
      }

      // Solar: today's so far of what it comes to, or tomorrow's forecast.
      // By the integration's own forecast, else Solcast's
      const mine = own(
        "forecast_today",
        "sensor.solar_energy_insights_solar_forecast_today",
      );
      const fc =
        num(tomorrow ? attr(mine, "tomorrow_kwh") : val(mine)) ??
        num(val((tomorrow ? ENT.solcast_tomorrow : ENT.solcast_today) || ""));
      const forecast = fc ?? (tomorrow ? null : plan.day?.pv_kwh ?? null);
      const madeToday = tomorrow ? null : todayTotals(hass).total("solar");
      const n1 = (v) => (v >= 10 ? Math.round(v) : (+v).toFixed(1));
      let sLabel, sValue, sNote, sBar;
      if (!tomorrow && madeToday !== null) {
        sLabel = "Solar today";
        sValue = `${n1(madeToday)}<span class="u">${
          forecast ? ` / ${n1(forecast)}` : ""
        } kWh</span>`;
        sNote = forecast
          ? `${pctBar((madeToday / forecast) * 100)} % of the forecast`
          : "made so far";
        sBar = {
          fill: [
            [
              forecast ? pctBar((madeToday / forecast) * 100) : 0,
              ENERGY_COLOURS.solar,
            ],
          ],
          ghost: forecast ? 100 : null,
        };
      } else {
        sLabel = tomorrow ? "Tomorrow" : "Today";
        sValue = kwhText(forecast);
        sNote = says(row("Today", "Tomorrow")) || "forecast";
        sBar = { fill: [[pctBar(charge.peak_pct), ENERGY_COLOURS.solar]] };
      }
      // What the inverter reports as wrong comes before a tile's usual words.
      const faults = summary?.attributes?.faults || {};
      const nightFault = faults.night;
      const solarFault = faults.solar;
      const tap = cfg.tap !== "none";
      const bar = (b) =>
        `<div class="b">${
          b.ghost ? `<i class="gh" style="width:${b.ghost}%"></i>` : ""
        }${b.fill
          .filter((f) => f[0] > 0)
          .map((f) => `<i style="width:${f[0]}%;background:${f[1]}"></i>`)
          .join("")}</div>`;
      const ICONS = {
        battery:
          '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M10 1h4"/>',
        night: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
        solar:
          '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>',
      };
      const tile = (kind, colour, label, value, note, tone, b, jump) =>
        `<div class="t" ${
          tap ? `data-jump="${jump}"` : ""
        } style="background:${tint(kind === "solar" ? "day" : kind)};${
          tap ? "cursor:pointer" : ""
        }">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">${
            ICONS[kind]
          }</svg>
          <div class="l" style="color:${colour}">${label}</div>
          <div class="v">${value}</div>
          <div class="n" style="color:${
            TONE[tone] || TONE.neutral
          }">${note}</div>
          ${bar(b)}</div>`;
      const tiles =
        tile(
          "battery",
          C.ok,
          "Battery",
          bValue,
          bNote,
          battery?.tone,
          bBar,
          "battery",
        ) +
        tile(
          "night",
          "#a9b8ef",
          "Tonight",
          tValue,
          nightFault?.text || tNote,
          nightFault?.tone || tonightRow?.tone,
          tBar,
          "sunrise",
        ) +
        tile(
          "solar",
          ENERGY_COLOURS.solar,
          sLabel,
          sValue,
          solarFault?.text || sNote,
          solarFault?.tone || (row("Today", "Tomorrow") || {}).tone,
          sBar,
          "forecast",
        );

      const cell = (label, value) =>
        `<div class="c"><div>${label}</div><b>${value}</b></div>`;
      const cells = [];
      if (solarW !== null) cells.push(cell("Solar", glanceWatts(solarW)));
      if (soc !== null)
        cells.push(
          cell(
            "Battery",
            `${Math.round(soc)}<span class="u"> %</span>${
              batW !== null && Math.abs(batW) > LIVE
                ? ` <span class="u" style="color:${C.ok}">${
                    batW > 0 ? "↓" : "↑"
                  }${Math.round(Math.abs(batW))}</span>`
                : ""
            }`,
          ),
        );
      if (gridW !== null) cells.push(cell("Grid", glanceWatts(gridW)));
      const live =
        cfg.live === false || !cells.length
          ? ""
          : `<div class="live" style="grid-template-columns:repeat(${
              cells.length
            },minmax(0,1fr))">${cells.join("")}</div>`;
      glanceTap(el);
      return `<style>
        .w{container-type:inline-size;display:grid;gap:8px}
        .g{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
        .t{position:relative;border-radius:18px;padding:12px 12px 12px;overflow:hidden;display:flex;flex-direction:column;min-width:0;min-height:112px;box-sizing:border-box;white-space:normal}
        .i{display:none;position:absolute;top:14px;right:14px;width:22px;height:22px;opacity:.9}
        @container (min-width:560px){.t{padding:16px 18px;min-height:150px;border-radius:20px}.i{display:block}}
        .l{font-size:10px;letter-spacing:.1em;text-transform:uppercase;font-weight:600}
        .v{font-size:clamp(20px,5.5cqw,40px);font-weight:600;line-height:1.1;margin-top:6px;color:var(--primary-text-color,#fff)}
        .u{font-size:.5em;font-weight:500;color:var(--secondary-text-color,#c7c7cc)}
        .n{font-size:clamp(11px,2.4cqw,14px);line-height:1.3;margin-top:3px}
        .b{position:relative;display:flex;height:6px;border-radius:3px;background:#ffffff14;overflow:hidden;margin-top:auto;flex:none}
        .b i{display:block;height:100%}
        .b .gh{position:absolute;left:0;top:0;background:var(--secondary-text-color,#c7c7cc);opacity:.2}
        .n{margin-bottom:10px}
        .live{display:grid;gap:8px}
        .c{background:var(--ha-card-background,var(--card-background-color,#1c1c1e));border-radius:12px;padding:7px 10px;font-size:11px;color:var(--secondary-text-color,#8e8e93)}
        .c b{display:block;font-size:14px;font-weight:600;color:var(--primary-text-color,#fff)}
      </style><div class="w"><div class="g">${tiles}</div>${live}</div>`;
    },
    FORMS.glance,
    "background:none;padding:0;border-radius:0",
  );

  // A row of buttons between a dashboard's pages, the one open marked. It wraps
  // onto a second line rather than scrolling sideways.
  FORMS.pages = {
    schema: [
      {
        name: "pages",
        selector: {
          object: {
            multiple: true,
            label_field: "name",
            fields: {
              name: { label: "Name", required: true, selector: { text: {} } },
              path: { label: "Path", required: true, selector: { text: {} } },
              icon: { label: "Icon", selector: { icon: {} } },
            },
          },
        },
      },
    ],
    labels: { pages: "Pages" },
    stub: { pages: [] },
  };
  // A path of the same dashboard ("solar-history") or a whole one ("/energy").
  const pageUrl = (path) => {
    const p = String(path || "");
    if (p.startsWith("/")) return p;
    const here = (window.location && window.location.pathname) || "/";
    const dash = here.split("/").filter(Boolean)[0] || "lovelace";
    return `/${dash}/${p}`;
  };
  const pageOpen = (path) => {
    const here = ((window.location && window.location.pathname) || "").replace(
      /\/$/,
      "",
    );
    return here === pageUrl(path).split(/[?#]/)[0].replace(/\/$/, "");
  };
  defineCard(
    "solar-energy-insights-pages",
    "Solar pages",
    "Buttons between a dashboard's pages, the one open marked.",
    function () {
      const el = this;
      const pages = (el._config || {}).pages || [];
      if (!pages.length)
        return `<div style="font-size:13px;color:var(--secondary-text-color,#8e8e93);white-space:normal">Add the pages in the card's settings.</div>`;
      if (el.shadowRoot && !el.__pagesTap) {
        el.__pagesTap = true;
        el.shadowRoot.addEventListener("click", (ev) => {
          const hit = (ev.composedPath ? ev.composedPath() : [ev.target]).find(
            (n) => n && n.dataset && n.dataset.page !== undefined,
          );
          if (!hit) return;
          if (ev.preventDefault) ev.preventDefault();
          goTo(pageUrl(hit.dataset.page));
        });
      }
      const pill = (p) => {
        const open = pageOpen(p.path);
        return `<a href="${pageUrl(p.path)}" data-page="${p.path}" ${
          open ? 'aria-current="page"' : ""
        } style="display:inline-flex;align-items:center;gap:6px;min-height:36px;box-sizing:border-box;padding:7px 14px;border-radius:999px;text-decoration:none;font-size:14px;font-weight:${
          open ? 600 : 400
        };background:${
          open
            ? "var(--sei-pill-on, #3a3a3c)"
            : "var(--ha-card-background, var(--card-background-color, #1c1c1e))"
        };color:${
          open
            ? "var(--primary-text-color, #fff)"
            : "var(--secondary-text-color, #c7c7cc)"
        }">${
          p.icon
            ? `<ha-icon icon="${p.icon}" style="--mdc-icon-size:16px"></ha-icon>`
            : ""
        }${p.name}</a>`;
      };
      return `<nav style="display:flex;flex-wrap:wrap;gap:6px">${pages
        .map(pill)
        .join("")}</nav>`;
    },
    FORMS.pages,
    "background:none;padding:0;border-radius:0",
  );

  // Today's energy: where the house's power came from and where the solar power
  // went, as two bars one above the other, from the configured counters.
  FORMS.energy = {
    schema: [
      { name: "title", selector: { text: {} } },
      { name: "shares", selector: { boolean: {} } },
      {
        name: "night_until",
        selector: {
          number: {
            min: 0,
            max: 12,
            step: 1,
            mode: "box",
            unit_of_measurement: "h",
          },
        },
      },
    ],
    labels: {
      title: "Title",
      shares: "Show autarky and self-use beside the title",
      night_until:
        "Show the night since sunset until this hour (0 never, default 9)",
    },
    stub: { shares: true },
  };
  /* Yesterday's hours, for the night since sunset: read once, and again every
     five minutes in the first two hours, while the last ones still come in. */
  const yesterdayHours = function (hass) {
    const W = (window.__sei = window.__sei || {});
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const day = isoDay(d);
    const c = W.nightH && W.nightH.day === day ? W.nightH : null;
    const due =
      !c ||
      (!c.r && Date.now() - c.t > 15e3) ||
      (new Date().getHours() < 2 && Date.now() - c.t > 300e3);
    if (due && !W.nightHP && hass && hass.callWS) {
      W.nightHP = loadHourly(hass, day)
        .then(function (r) {
          W.nightH = { day, t: Date.now(), r: r || (c && c.r) };
        })
        .catch(function () {})
        .finally(function () {
          W.nightHP = null;
          wake();
        });
    }
    return c ? c.r : null;
  };
  /* Last evening's sunset, as an hour of yesterday (16.4 is 16:24): today's,
     a day back, which in a day is at most a few minutes off. */
  const lastSunset = function (states) {
    const a = (states["sun.sun"] || {}).attributes || {};
    const d = a.next_setting ? new Date(a.next_setting) : null;
    return d && isFinite(d) ? d.getHours() + d.getMinutes() / 60 : 18;
  };
  const ENERGY_COLOURS = {
    solar: "var(--sei-solar, #f5b83d)",
    battery: "var(--sei-battery, #8be36a)",
    grid: "var(--sei-grid, #b07cf0)",
    house: "var(--sei-house, #4c7cf3)",
  };
  defineCard(
    "solar-energy-insights-energy",
    "Today's energy",
    "Where the house's power came from and where the solar power went, today.",
    function (states, hass) {
      const el = this;
      const cfg = el._config || {};
      const SD = window.SolarDash;
      const { W, C } = SD.ui(el, hass, states);
      const { total, waiting } = todayTotals(hass);
      const title = `<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap"><span style="font-size:17px;font-weight:600;color:${
        C.text
      }">${cfg.title || "Today's energy"}</span>`;
      if (waiting)
        return `${title}</div><div style="font-size:12px;color:${C.muted};margin-top:10px">Reading today's counters…</div>`;
      const house = total("house"),
        imp = total("imp") || 0,
        exp = total("exp") || 0,
        solar = total("solar"),
        bdis = total("bdis"),
        bchg = total("bchg");
      const pct = (v, of) =>
        of > 0 ? Math.max(0, Math.min(100, Math.round((v / of) * 100))) : 0;
      const n1 = (v) => (v >= 10 ? Math.round(v) : v.toFixed(1));
      const bar = (label, sum, parts) => {
        const shown = parts.filter((p) => p[1] > 0.005);
        return `<div style="margin-top:16px">
          <div style="display:flex;font-size:14px;color:${
            C.muted
          }"><span>${label}</span><b style="margin-left:auto;color:${
            C.text
          };font-weight:600">${n1(sum)} kWh</b></div>
          <div style="display:flex;gap:2px;height:12px;margin-top:8px;border-radius:6px;overflow:hidden;background:${
            C.track
          }">${shown
            .map(
              (p) =>
                `<div style="flex:${p[1].toFixed(3)};background:${
                  p[2]
                }"></div>`,
            )
            .join("")}</div>
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;margin-top:7px;font-size:12px;color:${
            C.muted
          }">${parts
            .map(
              (p) =>
                `<span style="white-space:nowrap"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${
                  p[2]
                };margin-right:5px"></span>${p[0]} <b style="color:${
                  C.text
                };font-weight:600">${n1(p[1])}</b> ${pct(p[1], sum)} %</span>`,
            )
            .join("")}</div></div>`;
      };
      let came = "",
        went = "";
      if (house !== null && house > 0.05) {
        const fromBat = bdis === null ? null : Math.min(bdis, house);
        const fromGrid = Math.min(imp, house - (fromBat || 0));
        came = bar(
          "House used",
          house,
          fromBat === null
            ? [
                [
                  "Own power",
                  Math.max(house - fromGrid, 0),
                  ENERGY_COLOURS.solar,
                ],
                ["Grid", fromGrid, ENERGY_COLOURS.grid],
              ]
            : [
                [
                  "Solar",
                  Math.max(house - fromBat - fromGrid, 0),
                  ENERGY_COLOURS.solar,
                ],
                ["Battery", fromBat, ENERGY_COLOURS.battery],
                ["Grid", fromGrid, ENERGY_COLOURS.grid],
              ],
        );
        if (solar !== null && solar > 0.05) {
          const direct =
            fromBat === null ? null : Math.max(house - fromBat - fromGrid, 0);
          const sent = Math.min(exp, solar);
          went = bar(
            "Solar made",
            solar,
            direct === null
              ? [
                  ["House and battery", solar - sent, ENERGY_COLOURS.house],
                  ["Grid", sent, ENERGY_COLOURS.grid],
                ]
              : [
                  [
                    "House",
                    Math.min(direct, solar - sent),
                    ENERGY_COLOURS.house,
                  ],
                  [
                    "Battery",
                    Math.max(solar - sent - Math.min(direct, solar - sent), 0),
                    ENERGY_COLOURS.battery,
                  ],
                  ["Grid", sent, ENERGY_COLOURS.grid],
                ],
          );
        }
      }
      // Until the cutoff hour in the morning: the night since last sunset in its
      // place, the evening before midnight faded, the rest after a line at midnight
      const until =
        cfg.night_until === undefined ||
        cfg.night_until === null ||
        cfg.night_until === ""
          ? 9
          : +cfg.night_until;
      const now = new Date();
      const yh =
        until > 0 && now.getHours() < until ? yesterdayHours(hass) : null;
      if (yh && yh.house && house !== null) {
        const sunset = lastSunset(states);
        const eve = (k) => {
          const a = yh[k];
          if (!a) return null;
          let t = 0;
          for (let h = Math.floor(sunset); h < 24; h++)
            t +=
              (a[h] || 0) * (h === Math.floor(sunset) ? 1 - (sunset % 1) : 1);
          return t;
        };
        const split = (h, b, g) => {
          const fromBat = b === null ? null : Math.min(b, h);
          const fromGrid = Math.min(g || 0, h - (fromBat || 0));
          return fromBat === null
            ? [
                ["Own power", Math.max(h - fromGrid, 0), ENERGY_COLOURS.solar],
                ["Grid", fromGrid, ENERGY_COLOURS.grid],
              ]
            : [
                [
                  "Solar",
                  Math.max(h - fromBat - fromGrid, 0),
                  ENERGY_COLOURS.solar,
                ],
                ["Battery", fromBat, ENERGY_COLOURS.battery],
                ["Grid", fromGrid, ENERGY_COLOURS.grid],
              ];
        };
        const eH = eve("house") || 0;
        const E = split(eH, eve("bdis"), eve("imp")),
          N = split(house, bdis, imp);
        const all = E.map((p, i) => [p[0], p[1] + N[i][1], p[2]]);
        const segs = (parts) =>
          parts
            .filter((p) => p[1] > 0.005)
            .map(
              (p) =>
                `<div style="flex:${p[1].toFixed(3)};background:${
                  p[2]
                }"></div>`,
            )
            .join("");
        const hm = (h) =>
          String(Math.floor(h)).padStart(2, "0") +
          ":" +
          String(Math.round((h % 1) * 60)).padStart(2, "0");
        const clock = hm(now.getHours() + now.getMinutes() / 60);
        const tot = eH + house;
        came = `<div style="margin-top:16px">
          <div style="display:flex;font-size:14px;color:${
            C.muted
          }"><span>Used since sunset</span><b style="margin-left:auto;color:${
            C.text
          };font-weight:600">${n1(tot)} kWh</b></div>
          <div style="display:flex;height:12px;margin-top:8px;border-radius:6px;overflow:hidden;background:${
            C.track
          }">
            <div style="flex:${Math.max(eH, 0.001).toFixed(
              3,
            )};display:flex;gap:2px;opacity:.5">${segs(E)}</div>
            <div style="width:2px;margin:0 2px;background:${C.text}"></div>
            <div style="flex:${Math.max(house, 0.001).toFixed(
              3,
            )};display:flex;gap:2px">${segs(N)}</div></div>
          <div style="display:flex;gap:8px;margin-top:6px;font-size:12px;color:${
            C.muted
          }"><span>Evening <b style="color:${C.text};font-weight:600">${n1(
            eH,
          )}</b> · ${hm(
            sunset,
          )}–24:00</span><span style="margin-left:auto;text-align:right">Night <b style="color:${
            C.text
          };font-weight:600">${n1(house)}</b> · 00:00–${clock}</span></div>
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;margin-top:7px;font-size:12px;color:${
            C.muted
          }">${all
            .map(
              (p) =>
                `<span style="white-space:nowrap"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${
                  p[2]
                };margin-right:5px"></span>${p[0]} <b style="color:${
                  C.text
                };font-weight:600">${n1(p[1])}</b> ${pct(p[1], tot)} %</span>`,
            )
            .join("")}</div></div>`;
      }
      if (!came)
        return `${title}</div><div style="font-size:12px;color:${C.muted};margin-top:10px">Nothing used yet today.</div>`;
      const shares =
        cfg.shares === false
          ? ""
          : `<span style="margin-left:auto;font-size:12px;color:${
              C.muted
            }"><b style="color:${C.text}">${pct(
              house - imp,
              house,
            )} %</b> autarky${
              solar
                ? ` · <b style="color:${C.text}">${pct(
                    solar - exp,
                    solar,
                  )} %</b> self-use`
                : ""
            }</span>`;
      return `${title}${shares}</div>${came}${went}`;
    },
    FORMS.energy,
  );
})();

/* ── Solar history by week, month and year (window.SolarPeriod) ─────────────────────
   For a history page that switches between Day, Week, Month and Year. The page keeps
   its state in two entities the integration makes: a select for the period
   (Day, Week, Month, Year) and a date for any day in it.
   Day totals come from the recorder's daily statistics, a month at a time, so a week,
   a month and a year share one cache; today's row comes from the five-minute
   statistics, since the daily ones lag by up to an hour. Nothing is fetched before the integration's
   settings arrive: without them SolarDash.HID is empty and empty months would stick. */
(function () {
  "use strict";
  // A copy kept in /config/www from before this shipped is older: the shipped one wins.
  const VER = 2;
  if (window.SolarPeriod && window.SolarPeriod.v >= VER) return;

  // The integration's own select and date entities, from its dashboard config
  // (so a renamed one is followed), else the ids they are created with.
  const historyIds = () => {
    const S = window.SolarDash;
    const h = (S && S.config && S.config() && S.config().history) || {};
    return {
      period: h.period || "select.solar_energy_insights_history_period",
      day: h.day || "date.solar_energy_insights_history_day",
    };
  };
  const periodEntity = () => historyIds().period;
  const dayEntity = () => historyIds().day;
  const PERIODS = ["Day", "Week", "Month", "Year"];
  const TTL = 5 * 60e3; // refresh data of the running month every 5 min
  // v € saved = va not bought + ve fed in; vb € spent on the grid (with setPrices)
  const KEYS = [
    "y",
    "h",
    "i",
    "e",
    "p1",
    "p2",
    "p3",
    "bc",
    "bd",
    "v",
    "va",
    "ve",
    "vb",
  ];
  // A typical year, kWh per month (PVGIS, say), is the home's own: a dashboard
  // passes it with setTypical(). Without it a year compares with the forecasts.
  let TYPICAL = null;
  const setTypical = (a) => {
    TYPICAL = Array.isArray(a) && a.length === 12 ? a.map(Number) : null;
  };

  // ── dates ────────────────────────────────────────────────────────────────
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) =>
    d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const at12 = (s) => new Date(s + "T12:00");
  const addD = (s, k) => {
    const d = at12(s);
    d.setDate(d.getDate() + k);
    return iso(d);
  };
  const diffD = (a, b) => Math.round((at12(b) - at12(a)) / 864e5);
  const todayIso = () => iso(new Date());
  const mKey = (s) => s.slice(0, 7);
  const minS = (a, b) => (a < b ? a : b);

  function isoWeek(s) {
    const d = at12(s);
    d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const w1 = new Date(d.getFullYear(), 0, 4, 12);
    return 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  }

  function periodOf(states) {
    // The entity's options are lowercase keys; the cards use Day, Week, …
    const id = periodEntity();
    const raw = states && states[id] && states[id].state;
    const s = raw
      ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase()
      : "";
    return PERIODS.includes(s) ? s : "Day";
  }
  function dateOf(states) {
    const t = todayIso(),
      s = (states && states[dayEntity()] && states[dayEntity()].state) || "";
    return /^\d{4}-\d\d-\d\d$/.test(s) && s <= t ? s : t;
  }

  function range(P, date) {
    const d = at12(date);
    let s, e;
    if (P === "Week") {
      s = new Date(d);
      s.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      e = new Date(s);
      e.setDate(s.getDate() + 7);
    } else if (P === "Month") {
      s = new Date(d.getFullYear(), d.getMonth(), 1, 12);
      e = new Date(d.getFullYear(), d.getMonth() + 1, 1, 12);
    } else if (P === "Year") {
      s = new Date(d.getFullYear(), 0, 1, 12);
      e = new Date(d.getFullYear() + 1, 0, 1, 12);
    } else {
      s = new Date(d);
      e = new Date(d);
      e.setDate(e.getDate() + 1);
    }
    const start = iso(s),
      end = iso(e);
    return { P, start, end, days: diffD(start, end) };
  }

  /** Move the anchor date k periods; never past today. */
  function step(P, date, k) {
    const d = at12(date);
    if (P === "Week") d.setDate(d.getDate() + 7 * k);
    else if (P === "Month" || P === "Year") {
      const day = d.getDate();
      d.setDate(1);
      if (P === "Month") d.setMonth(d.getMonth() + k);
      else d.setFullYear(d.getFullYear() + k);
      d.setDate(
        Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()),
      );
    } else d.setDate(d.getDate() + k);
    return minS(iso(d), todayIso());
  }

  /** Current selection: period, anchor date, range, elapsed part. */
  function sel(states) {
    const P = periodOf(states),
      date = dateOf(states),
      today = todayIso();
    const R = range(P, date);
    const inProg = R.end > today;
    const upto = inProg ? addD(today, 1) : R.end; // exclusive end of the elapsed part
    return {
      ...R,
      date,
      today,
      inProg,
      upto,
      elapsed: diffD(R.start, upto),
      canNext: R.end <= today,
    };
  }

  function labels(S) {
    const t = S.today,
      f = (s, o) => at12(s).toLocaleDateString("en-GB", o);
    const nowR = range(S.P, t),
      isNow = nowR.start === S.start;
    const lastR = range(S.P, addD(nowR.start, -1)),
      isLast = lastR.start === S.start;
    const last = addD(S.end, -1);
    if (S.P === "Week") {
      const sameM = mKey(S.start) === mKey(last);
      const span = sameM
        ? f(S.start, { day: "numeric" }) +
          "–" +
          f(last, { day: "numeric", month: "short", year: "numeric" })
        : f(S.start, { day: "numeric", month: "short" }) +
          " – " +
          f(last, { day: "numeric", month: "short", year: "numeric" });
      return {
        label: isNow
          ? "This week"
          : isLast
            ? "Last week"
            : span.replace(/ \d{4}$/, ""),
        full: span,
        isNow,
        word: "week",
        back: "tap for this week",
      };
    }
    if (S.P === "Month") {
      const full = f(S.start, { month: "long", year: "numeric" });
      return {
        label: isNow
          ? "This month"
          : isLast
            ? "Last month"
            : f(S.start, { month: "long" }),
        full,
        isNow,
        word: "month",
        back: "tap for this month",
      };
    }
    if (S.P === "Year") {
      const y = S.start.slice(0, 4);
      return {
        label: isNow ? "This year" : isLast ? "Last year" : y,
        full: y,
        isNow,
        word: "year",
        back: "tap for this year",
      };
    }
    const back = diffD(S.start, t);
    return {
      label:
        back === 0
          ? "Today"
          : back === 1
            ? "Yesterday"
            : f(S.start, { weekday: "short", day: "numeric", month: "short" }),
      full: f(S.start, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }),
      isNow: back === 0,
      word: "day",
      back: "tap for today",
    };
  }

  // ── cache / wake-up ──────────────────────────────────────────────────────
  const C = (window.__solarPeriod = window.__solarPeriod || {
    m: {},
    yrs: null,
    waiters: new Set(),
    hass: null,
    fcT: 0,
  });
  function wake() {
    const w = [...C.waiters];
    C.waiters.clear();
    w.forEach((e) => {
      try {
        e.requestUpdate("_config");
      } catch (x) {
        /* gone */
      }
    });
  }
  // A request that never answers fails after ms (SolarDash.within).
  const timeout = (p, ms) => window.SolarDash.within(p, ms);
  const startMs = (x) =>
    typeof x.start === "number" ? x.start : Date.parse(x.start);

  // The integration's settings (entities, prefix, strings, history start) arrive over a
  // WebSocket call; until then SolarDash.HID is empty, so nothing may be fetched or cached.
  function cfg() {
    const SD = window.SolarDash;
    const c = SD && SD.config ? SD.config() : null;
    if (c) return c;
    const hass =
      C.hass || (document.querySelector("home-assistant") || {}).hass;
    if (SD && SD.loadConfig && hass && !C.cfgAsk) {
      C.cfgAsk = true;
      Promise.resolve(SD.loadConfig(hass)).then(
        () => {
          C.cfgAsk = false;
          wake();
        },
        () => {
          C.cfgAsk = false;
        },
      );
    }
    return null;
  }
  function ids() {
    const SD = window.SolarDash,
      c = cfg();
    if (!SD || !c) return null;
    const HID = SD.HID,
      E = c.entities || {};
    if (!HID.solar.length || !HID.house.length) return null;
    // A string's energy from its power: the hourly mean is the hour's kWh, and the
    // power history is complete. Its energy counter is the fallback without one.
    const str = (n) => {
      const s = (c.strings || []).find((x) => x.n === n);
      return [
        ...(s && s.power ? [s.power] : []),
        (s && s.energy) ||
          "sensor.solar_energy_insights_pv" + n + "_energy_today",
      ];
    };
    return {
      y: HID.solar,
      h: HID.house,
      i: HID.imp,
      e: HID.exp,
      p1: str(1),
      p2: str(2),
      p3: str(3),
      bc: E.battery_charged ? [E.battery_charged] : [],
      bd: E.battery_discharged ? [E.battery_discharged] : [],
      pk: E.solar_power ? [E.solar_power] : [],
    };
  }
  const ready = () => !!ids();
  // The string power sensors, whose statistics are means (W) rather than changes
  function powerIds() {
    const c = cfg();
    return new Set(
      ((c && c.strings) || []).map((s) => s.power).filter(Boolean),
    );
  }
  // kWh in each statistic row: a power mean over the period, or a counter's change
  const meanKwh = (rows, hours) =>
    rows
      .filter((x) => x.mean !== null && x.mean !== undefined && x.mean >= 0)
      .map((x) => ({ start: x.start, change: (x.mean / 1000) * hours }));
  const historyStart = () => {
    const t = window.SolarDash && window.SolarDash.START;
    // Unknown (no house counter set): two full years back keeps the year view bounded
    return t ? iso(new Date(t)) : new Date().getFullYear() - 2 + "-01-01";
  };

  function monthsIn(start, end) {
    // month keys touching [start, end)
    const out = [],
      d = at12(start.slice(0, 7) + "-01");
    while (iso(d) < end) {
      out.push(iso(d).slice(0, 7));
      d.setMonth(d.getMonth() + 1);
    }
    return out;
  }
  function monthBounds(mk) {
    const [y, m] = mk.split("-").map(Number);
    return [new Date(y, m - 1, 1), new Date(y, m, 1)];
  }

  /** Hourly statistics into day rows { 'YYYY-MM-DD': {k: kWh, pk: kW} } and hour
      arrays { 'YYYY-MM-DD': {k: [24]} }, first id with data per key, counter jumps
      dropped (SolarDash.plausible). */
  const HOURLY = ["y", "h", "i", "e", "bc", "bd", "p1", "p2", "p3"];
  function parseHours(r, I) {
    const rows = {},
      hours = {};
    const clean = window.SolarDash && window.SolarDash.plausible;
    const power = powerIds();
    for (const k of Object.keys(I)) {
      const id = I[k].find((x) => r && r[x] && r[x].length);
      if (!id) continue;
      if (k === "pk") {
        r[id].forEach((x) => {
          if (x.max === null || x.max === undefined) return;
          const o = (rows[iso(new Date(startMs(x)))] =
            rows[iso(new Date(startMs(x)))] || {});
          o.pk = Math.max(o.pk || 0, x.max / 1000);
        });
        continue;
      }
      r[id].forEach((x) => {
        const d = iso(new Date(startMs(x))),
          o = (rows[d] = rows[d] || {});
        if (o[k] === undefined) o[k] = 0;
      });
      const kept = power.has(id)
        ? meanKwh(r[id], 1)
        : clean
          ? clean(r[id], 1)
          : r[id].filter((x) => x.change >= 0);
      kept.forEach((x) => {
        const t = new Date(startMs(x)),
          d = iso(t);
        rows[d][k] += x.change;
        if (!HOURLY.includes(k)) return;
        const hd = (hours[d] = hours[d] || {}),
          a = (hd[k] = hd[k] || new Array(24).fill(null));
        a[t.getHours()] = (a[t.getHours()] || 0) + x.change; // the 25-hour DST day adds up
      });
    }
    // Each string's energy is its share of the solar counter: in an hour with the
    // counter's reading and every string's, the counted kWh shared by power.
    // Power is measured before the inverter, so on its own it never meets the
    // counter; the strings then add up to it, as the integration's sensors do.
    const strs = ["p1", "p2", "p3"].filter(
      (k) => I[k] && I[k].some((x) => r && r[x] && r[x].length),
    );
    Object.keys(hours).forEach((d) => {
      const hd = hours[d],
        have = strs.filter((k) => hd[k]);
      if (!hd.y || !have.length || have.length < strs.length) return;
      for (let i = 0; i < hd.y.length; i++) {
        const own = have.map((k) => hd[k][i]);
        if (hd.y[i] === null || own.some((v) => v === null)) continue;
        const sum = own.reduce((a, v) => a + Math.max(v, 0), 0);
        if (sum <= 0) continue;
        have.forEach((k) => {
          hd[k][i] = (Math.max(hd[k][i], 0) / sum) * Math.max(hd.y[i], 0);
        });
      }
      have.forEach((k) => {
        rows[d][k] = hd[k].reduce((a, v) => a + (v || 0), 0);
      });
    });
    return { rows, hours };
  }

  /* The recorder answers a few requests at a time. Sent all at once, a long
     history's months waited in line, and their timeouts ran out while they
     waited, so they were asked again and again. So: two at a time, the newest
     month first, and the timeout counted from when a request is sent. */
  const AT_ONCE = 2;
  const line = { busy: 0, waiting: [] };
  function inLine(mk, run) {
    return new Promise((resolve, reject) => {
      line.waiting.push({ mk, run, resolve, reject });
      next();
    });
  }
  function next() {
    while (line.busy < AT_ONCE && line.waiting.length) {
      let k = 0;
      line.waiting.forEach((w, i) => {
        if (w.mk > line.waiting[k].mk) k = i;
      });
      const w = line.waiting.splice(k, 1)[0];
      line.busy++;
      w.run()
        .then(w.resolve, w.reject)
        .finally(() => {
          line.busy--;
          next();
        });
    }
  }

  /* Months that are over don't change: they are kept in the browser (IndexedDB),
     so opening the dashboard again doesn't read them from the recorder again. A
     month is kept per set of sensors; STORE_VER changes when parseHours does. */
  const STORE_VER = 2;
  const kept = (() => {
    let db = null;
    const open = () =>
      db ||
      (db = new Promise((done) => {
        try {
          const r = indexedDB.open("solar-energy-insights", 1);
          r.onupgradeneeded = () => r.result.createObjectStore("months");
          r.onsuccess = () => done(r.result);
          r.onerror = r.onblocked = () => done(null);
        } catch (e) {
          done(null);
        }
      }));
    const ask = (mode, f) =>
      typeof indexedDB === "undefined"
        ? Promise.resolve(null)
        : open().then(
            (d) =>
              d &&
              new Promise((done) => {
                try {
                  const q = f(
                    d.transaction("months", mode).objectStore("months"),
                  );
                  q.onsuccess = () => done(q.result || null);
                  q.onerror = () => done(null);
                } catch (e) {
                  done(null);
                }
              }),
          );
    return {
      get: (mk) => ask("readonly", (st) => st.get(mk)),
      put: (mk, v) => ask("readwrite", (st) => st.put(v, mk)),
    };
  })();

  /** Month-chunk loader: hourly statistics for one month, kept as day rows and
      hour arrays. The current month is refreshed every TTL. */
  function ensure(hass, mk) {
    const box = C.m,
      c = box[mk],
      now = Date.now(),
      cur = mk === mKey(todayIso());
    const [s, e] = monthBounds(mk);
    if (c && c.p) return c.p;
    // A month read once it was over (plus the recorder's lag) is final; one
    // read while it ran is read again after TTL, also once it has ended.
    const final = c && c.t >= e.getTime() + 2 * 3600e3;
    if (c && c.rows && !c.err && (final || now - c.t < TTL))
      return Promise.resolve(c);
    if (c && c.err && now - c.t < 15e3)
      return Promise.resolve(c.rows ? c : null);
    const I = ids();
    if (!I || !hass || !hass.callWS) return Promise.resolve(null);
    if (mk < historyStart().slice(0, 7)) {
      box[mk] = { rows: {}, hours: {}, t: now };
      return Promise.resolve(box[mk]);
    }
    const sensors = JSON.stringify([I, [...powerIds()].sort()]);
    const read = () =>
      inLine(mk, () =>
        timeout(
          hass.callWS({
            type: "recorder/statistics_during_period",
            start_time: s.toISOString(),
            end_time: e.toISOString(),
            statistic_ids: [...new Set(Object.values(I).flat())],
            period: "hour",
            types: ["change", "max", "mean"],
            units: { power: "W" },
          }),
          30000,
        ),
      )
        .then((r) => {
          box[mk] = { ...parseHours(r, I), t: Date.now() };
          if (!cur)
            kept.put(mk, {
              v: STORE_VER,
              sensors,
              at: box[mk].t,
              rows: box[mk].rows,
              hours: box[mk].hours,
            });
          wake();
          return box[mk];
        })
        .catch(() => {
          const was = box[mk] || c;
          box[mk] = {
            rows: was && was.rows,
            hours: was && was.hours,
            t: Date.now(),
            err: true,
          };
          wake();
          return was && was.rows ? box[mk] : null;
        });
    // A month kept from an earlier visit shows at once. Read before the month
    // was over (plus the recorder's lag), it is read again behind it.
    const p = (
      cur || (c && c.rows) ? Promise.resolve(null) : kept.get(mk)
    ).then((k) => {
      if (!(k && k.v === STORE_VER && k.sensors === sensors)) return read();
      box[mk] = { rows: k.rows, hours: k.hours, t: k.at };
      if (k.at < e.getTime() + 2 * 3600e3) box[mk].p = read();
      wake();
      return box[mk];
    });
    box[mk] = { rows: c && c.rows, hours: c && c.hours, t: c ? c.t : 0, p };
    return p;
  }

  // Today, from the recorder's five-minute statistics: the daily ones lag by up to
  // an hour, and a counter's state can't be read as today's energy, since the
  // configured counters are usually lifetime totals.
  const TODAY_TTL = 2 * 60e3;
  function ensureToday(hass) {
    const t = todayIso();
    const SDk = window.SolarDash;
    if ((!C.today || C.today.d !== t) && SDk && SDk.devGet) {
      const kept = SDk.devGet("sei:todayRow", t);
      if (kept) C.today = { d: t, row: kept, t: 0 };
    }
    const c = C.today;
    if (c && c.d === t && (c.p || Date.now() - c.t < TODAY_TTL))
      return c.p || Promise.resolve(c.row);
    const I = ids();
    if (!I || !hass || !hass.callWS) return Promise.resolve(null);
    const p = timeout(
      hass.callWS({
        type: "recorder/statistics_during_period",
        start_time: new Date(t + "T00:00").toISOString(),
        end_time: new Date().toISOString(),
        statistic_ids: [...new Set(Object.values(I).flat())],
        period: "5minute",
        types: ["change", "max", "mean"],
        units: { power: "W" },
      }),
      30000,
    )
      .then((r) => {
        const row = {},
          clean = window.SolarDash && window.SolarDash.plausible,
          power = powerIds();
        Object.keys(I).forEach((k) => {
          const id = I[k].find((x) => r && r[x] && r[x].length);
          if (!id) return;
          if (k === "pk") {
            r[id].forEach((x) => {
              if (x.max !== null && x.max !== undefined)
                row.pk = Math.max(row.pk || 0, x.max / 1000);
            });
            return;
          }
          row[k] = 0;
          (power.has(id)
            ? meanKwh(r[id], 1 / 12)
            : clean
              ? clean(r[id], 1 / 12)
              : r[id].filter((x) => x.change >= 0)
          ).forEach((x) => {
            row[k] += x.change;
          });
        });
        C.today = { d: t, row, t: Date.now() };
        if (SDk && SDk.devSet) SDk.devSet("sei:todayRow", row, t);
        wake();
        return row;
      })
      .catch(() => {
        C.today = { d: t, row: c && c.d === t ? c.row : null, t: Date.now() };
        return C.today.row;
      });
    C.today = { d: t, row: c && c.d === t ? c.row : null, t: 0, p };
    return p;
  }
  function powerNow(states) {
    const c =
      (window.SolarDash &&
        window.SolarDash.config &&
        window.SolarDash.config()) ||
      {};
    const id = (c.entities || {}).solar_power;
    const v = parseFloat(id && states && states[id] && states[id].state);
    return isNaN(v) ? null : v;
  }
  function patchToday(r, states) {
    // Until the five-minute statistics are in, the daily row (an hour behind) stands
    const T = C.today && C.today.d === todayIso() ? C.today.row : null,
      o = { ...(r || {}), ...(T || {}) };
    const w = powerNow(states);
    if (w !== null) o.pk = Math.max(o.pk || 0, w / 1000);
    o.live = !!T;
    return o;
  }

  // ── Prices on the day ────────────────────────────────────────────────────
  /* setPrices({ buy, sell, buyDefault, sellDefault }): entities holding the price
     paid and the feed-in tariff in ct/kWh. A day's € figures use the price that
     applied that day: the entity's daily mean from long-term statistics when it has
     them, else its state at noon from the recorded history. Before the oldest record
     the oldest known value counts; with no record at all, the current state, else
     the default. The recorder keeps a helper's history only for its purge window, so
     prices from earlier need statistics (a sensor with a state_class). */
  let SET_PRICES = null;
  const setPrices = (p) => {
    SET_PRICES = p && (p.buy || p.sell) ? { ...p } : null;
    C.pr = {};
  };
  // Without setPrices, the prices in the integration's settings: its own price
  // entities unless others are chosen there.
  const prices = () => {
    if (SET_PRICES) return SET_PRICES;
    const SDk = typeof window !== "undefined" && window.SolarDash;
    const p = SDk && SDk.config && (SDk.config() || {}).prices;
    return p && (p.buy || p.sell)
      ? {
          buy: p.buy,
          sell: p.sell,
          buyDefault: p.buy_ct,
          sellDefault: p.sell_ct,
        }
      : null;
  };
  function priceTrack(hass, id) {
    C.pr = C.pr || {};
    const c = C.pr[id],
      now = Date.now();
    if (c && (c.p || now - c.t < 30 * 60e3)) return c;
    if (!hass || !hass.callWS) return c || null;
    const start = new Date(historyStart() + "T00:00").toISOString(),
      end = new Date().toISOString();
    const p = Promise.all([
      timeout(
        hass.callWS({
          type: "history/history_during_period",
          start_time: start,
          end_time: end,
          entity_ids: [id],
          minimal_response: true,
          no_attributes: true,
          significant_changes_only: false,
        }),
        60e3,
      ).catch(() => null),
      timeout(
        hass.callWS({
          type: "recorder/statistics_during_period",
          start_time: start,
          end_time: end,
          statistic_ids: [id],
          period: "day",
          types: ["mean"],
        }),
        60e3,
      ).catch(() => null),
    ]).then(([h, st]) => {
      if (!h && !st) {
        // Both failed: the prices known so far stand, asked for again in 5 min.
        C.pr[id] = { ...(c || {}), t: Date.now() - 25 * 60e3 };
        wake();
        return;
      }
      const steps = [],
        days = {};
      ((h && h[id]) || []).forEach((x) => {
        const v = parseFloat(x.s !== undefined ? x.s : x.state);
        const t =
          x.lu !== undefined
            ? x.lu * 1000
            : Date.parse(x.last_updated || x.last_changed);
        if (!isNaN(v) && t) steps.push([t, v]);
      });
      steps.sort((a, b) => a[0] - b[0]);
      ((st && st[id]) || []).forEach((x) => {
        if (x.mean !== null && x.mean !== undefined)
          days[iso(new Date(startMs(x)))] = x.mean;
      });
      C.pr[id] = { steps, days, t: Date.now() };
      wake();
    });
    C.pr[id] = { ...(c || {}), t: c ? c.t : 0, p };
    return C.pr[id];
  }
  /** The price (ct/kWh) an entity held on a day; fallback when nothing is known. */
  function priceOn(hass, id, d, fallback) {
    if (!id) return fallback;
    const c = priceTrack(hass, id);
    if (c && c.days && c.days[d] !== undefined) return c.days[d];
    const st = c && c.steps,
      noon = at12(d).getTime();
    if (st && st.length) {
      let v = st[0][1];
      for (const [t, x] of st) {
        if (t > noon) break;
        v = x;
      }
      return v;
    }
    const cur = parseFloat(
      hass && hass.states && hass.states[id] && hass.states[id].state,
    );
    return isNaN(cur) ? fallback : cur;
  }
  /** A day row with its € figures at that day's prices (unchanged without setPrices). */
  function valueOf(hass, d, r) {
    const PRICES = prices();
    if (!PRICES || !r) return r;
    // Entities in ct/kWh, or in a currency per kWh
    const per = (id) => {
      const u = String(
        (id && hass && hass.states[id]?.attributes?.unit_of_measurement) ||
          "ct",
      ).toLowerCase();
      return /^(ct|c\/|cent)/.test(u) ? 100 : 1;
    };
    const at = (id, ct) => {
      const v = priceOn(hass, id, d, null);
      return v === null || v === undefined ? (ct || 0) / 100 : v / per(id);
    };
    const buy = at(PRICES.buy, PRICES.buyDefault),
      sell = at(PRICES.sell, PRICES.sellDefault);
    const own = Math.max((r.h || 0) - (r.i || 0), 0);
    const va = own * buy,
      ve = (r.e || 0) * sell;
    return { ...r, va, ve, v: va + ve, vb: (r.i || 0) * buy };
  }

  // kind "rows": day rows (today from the five-minute statistics); "hours": hour arrays
  function assemble(kind, start, end, hass) {
    const states = hass && hass.states;
    const out = {},
      t = todayIso();
    monthsIn(start, end).forEach((mk) => {
      const got = C.m[mk] && C.m[mk][kind];
      Object.entries(got || {}).forEach(([d, r]) => {
        if (d >= start && d < end) out[d] = r;
      });
    });
    if (kind === "rows" && t >= start && t < end)
      out[t] = patchToday(out[t], states);
    if (kind === "rows" && prices())
      Object.keys(out).forEach((d) => {
        out[d] = valueOf(hass, d, out[d]);
      });
    return out;
  }

  /** Day rows for [start, end) – sync (null while loading; el is re-rendered when ready). */
  function daysSync(hass, start, end, el, kind) {
    kind = kind || "rows";
    C.hass = hass || C.hass;
    const t = mKey(todayIso());
    let missing = false;
    monthsIn(start, end).forEach((mk) => {
      if (mk > t) return;
      ensure(hass, mk);
      if (!C.m[mk] || !C.m[mk].rows) missing = true;
    });
    const t0 = todayIso();
    if (kind === "rows" && t0 >= start && t0 < end) {
      ensureToday(hass);
      if (el && !(C.today && C.today.row)) C.waiters.add(el);
    }
    if (missing) {
      if (el) C.waiters.add(el);
      return null;
    }
    const out = assemble(kind, start, end, hass);
    // Prices still loading: the € figures use the current price until they arrive
    const PRICES = prices();
    if (
      el &&
      kind === "rows" &&
      PRICES &&
      [PRICES.buy, PRICES.sell].some((id) => id && C.pr[id] && C.pr[id].p)
    )
      C.waiters.add(el);
    return out;
  }
  async function daysAsync(hass, start, end, kind) {
    kind = kind || "rows";
    const t = mKey(todayIso());
    await Promise.all(
      monthsIn(start, end)
        .filter((mk) => mk <= t)
        .map((mk) => ensure(hass, mk)),
    );
    const t0 = todayIso();
    if (kind === "rows" && t0 >= start && t0 < end) await ensureToday(hass);
    return assemble(kind, start, end, hass);
  }
  const hoursSync = (hass, start, end, el) =>
    daysSync(hass, start, end, el, "hours");
  const hoursAsync = (hass, start, end) => daysAsync(hass, start, end, "hours");

  /** Totals per year since the first statistics, from the same day rows, so a
      year adds up to its months and days: { 'YYYY': { y, h, i, e, v…, m: [12] } }. */
  function yearsSync(hass, el) {
    const rows = daysSync(hass, historyStart(), addD(todayIso(), 1), el);
    if (!rows) return null;
    const out = {};
    Object.entries(rows).forEach(([d, r]) => {
      const o = (out[d.slice(0, 4)] = out[d.slice(0, 4)] || {
        y: 0,
        h: 0,
        i: 0,
        e: 0,
        v: 0,
        va: 0,
        ve: 0,
        vb: 0,
        m: new Array(12).fill(null),
      });
      ["y", "h", "i", "e", "v", "va", "ve", "vb"].forEach((k) => {
        o[k] += r[k] || 0;
      });
      const mi = +d.slice(5, 7) - 1;
      o.m[mi] = (o.m[mi] || 0) + (r.y || 0);
    });
    return out;
  }

  // ── aggregation ──────────────────────────────────────────────────────────
  function sum(rows) {
    const t = { n: 0, pk: 0, pkD: null };
    KEYS.forEach((k) => {
      t[k] = 0;
    });
    Object.entries(rows || {}).forEach(([d, r]) => {
      if (!r || !KEYS.some((k) => r[k] !== undefined && r[k] !== null)) return;
      t.n++;
      KEYS.forEach((k) => {
        t[k] += r[k] || 0;
      });
      if ((r.pk || 0) > t.pk) {
        t.pk = r.pk;
        t.pkD = d;
      }
    });
    return t;
  }
  function byMonth(rows) {
    const g = {};
    Object.entries(rows || {}).forEach(([d, r]) => {
      (g[mKey(d)] = g[mKey(d)] || {})[d] = r;
    });
    const out = {};
    Object.keys(g).forEach((mk) => {
      out[mk] = sum(g[mk]);
    });
    return out;
  }
  const autarky = (t) =>
    t && t.h > 0
      ? Math.max(0, Math.min(100, (1 - (t.i || 0) / t.h) * 100))
      : null;
  const selfUse = (t) =>
    t && t.y > 0
      ? Math.max(0, Math.min(100, (1 - (t.e || 0) / t.y) * 100))
      : null;

  // ── forecast per day (kWh) ───────────────────────────────────────────────
  function loadFcOnce(hass) {
    const SD = window.SolarDash,
      G = window.__solarDash;
    if (!SD || !SD.loadFc || !hass || !hass.callWS) return;
    if (G && G.fc && G.fc.state === "pending") return;
    if (G && G.fc && G.fc.t && Date.now() - G.fc.t < 30 * 60e3) return;
    if (Date.now() - C.fcT < 60e3) return;
    C.fcT = Date.now();
    try {
      Promise.resolve(SD.loadFc(hass)).then(wake, () => {});
    } catch (x) {
      /* ignore */
    }
  }
  function fcDay(hass, d) {
    const st = (hass && hass.states) || {},
      t = todayIso();
    const A =
      (st["sensor.solar_energy_insights_morning_forecast"] || {}).attributes ||
      {};
    const sumA = (a) =>
      Array.isArray(a) ? a.reduce((s, v) => s + (+v || 0), 0) : null;
    const num = (id) => {
      const v = parseFloat(st[id] && st[id].state);
      return isNaN(v) ? null : v;
    };
    if (d > t) {
      const k = diffD(t, d);
      if (k > 6) return null;
      const E = (cfg() || {}).entities || {};
      const own = window.SolarDash?.ownForecast?.(st).tomorrow_kwh;
      const v =
        k === 1 && own >= 0
          ? own
          : num(k === 1 ? E.solcast_tomorrow : (E.solcast_days || [])[k - 2]);
      return v === null ? null : { v, src: "solcast" };
    }
    if (d === t) {
      if (A.today && A.today.d === d) {
        if (A.today.mo != null) return { v: A.today.mo, src: "06" };
        const s = sumA(A.today.moh);
        if (s) return { v: s, src: "06" };
      }
      const v = num(((cfg() || {}).entities || {}).solcast_today);
      return v === null ? null : { v, src: "solcast" };
    }
    const e = (A.history || []).find((x) => x.d === d);
    if (e && e.mo != null) return { v: e.mo, src: "06" };
    if (e && e.mh) {
      const s = sumA(e.mh);
      if (s) return { v: s, src: "06" };
    }
    const G = window.__solarDash,
      SD = window.SolarDash;
    if (G && G.fc && G.fc.hours && SD && SD.fcHourly) {
      const a = SD.fcHourly(G.fc.hours, d),
        s = sumA(a);
      if (s > 0) return { v: s, src: "energy" };
    }
    return null;
  }

  // ── the object the period tiles render from ──────────────────────────────
  function view(hass, states, el) {
    C.hass = hass || C.hass;
    const S = sel(states || (hass && hass.states)),
      L = labels(S);
    const base = { ...S, ...L, loading: false };
    if (S.P === "Day") return base;
    loadFcOnce(hass);
    const rows = daysSync(hass, S.start, S.upto, el);
    // previous period and same period last year, both cut to the same number of elapsed days
    const pS = range(S.P, addD(S.start, -1)).start;
    const pE = minS(addD(pS, S.elapsed), S.start);
    // week: the week 52 weeks earlier (same weekdays); month/year: same month/year one year earlier
    const lyStart =
      S.P === "Week"
        ? addD(S.start, -364)
        : Number(S.start.slice(0, 4)) - 1 + S.start.slice(4);
    const lyEndFull = range(S.P, lyStart).end;
    const lyE = minS(addD(lyStart, S.elapsed), lyEndFull);
    // The day matching today only up to this time of day: today so far isn't
    // compared with a whole day.
    const soFar = (rows, s, e) => {
      if (!rows || !S.inProg || addD(s, S.elapsed) !== e) return rows;
      const d = addD(e, -1),
        c = C.m[mKey(d)],
        raw = c && c.rows && c.rows[d],
        hrs = c && c.hours && c.hours[d];
      if (!raw || !hrs) return rows;
      const now = new Date(),
        h = now.getHours(),
        part = now.getMinutes() / 60;
      const cut = { ...raw };
      HOURLY.forEach((k) => {
        if (!hrs[k]) return;
        cut[k] =
          hrs[k].slice(0, h).reduce((a, v) => a + (v || 0), 0) +
          (hrs[k][h] || 0) * part;
      });
      return { ...rows, [d]: valueOf(hass, d, cut) };
    };
    const prevRows = soFar(daysSync(hass, pS, pE, el), pS, pE);
    const lyRows =
      S.P === "Year"
        ? null
        : soFar(daysSync(hass, lyStart, lyE, el), lyStart, lyE);
    const lyFullRows =
      S.P === "Year" ? daysSync(hass, pS, range("Year", pS).end, el) : null;
    if (!rows) return { ...base, loading: true };
    const tot = sum(rows);
    // forecast over the elapsed days that have one
    // (today is left out: a full-day forecast against a half-finished day would always look bad)
    let f = 0,
      a = 0,
      n = 0;
    const fcSrc = {},
      fcEnd = S.inProg ? S.today : S.upto;
    for (let d = S.start; d < fcEnd; d = addD(d, 1)) {
      const F = fcDay(hass, d);
      if (!F || !(F.v > 0)) continue;
      const r = rows[d];
      if (!r || r.y === undefined) continue;
      f += F.v;
      a += r.y || 0;
      n++;
      fcSrc[F.src] = (fcSrc[F.src] || 0) + 1;
    }
    const prevWord = {
      Week: "last week",
      Month: "last month",
      Year: "last year",
    }[S.P];
    return {
      ...base,
      rows,
      tot,
      months: S.P === "Year" ? byMonth(rows) : null,
      prev: prevRows ? sum(prevRows) : null,
      prevStart: pS,
      prevEnd: pE,
      prevWord,
      ly: lyRows ? sum(lyRows) : null,
      lyStart,
      lyEnd: lyE,
      lyPartial: lyE < lyEndFull,
      lyFull: lyFullRows ? sum(lyFullRows) : null,
      fc: n
        ? {
            f,
            a,
            n,
            N: diffD(S.start, fcEnd),
            src: Object.keys(fcSrc).sort((x, y) => fcSrc[y] - fcSrc[x])[0],
          }
        : null,
      aut: autarky(tot),
      self: selfUse(tot),
    };
  }

  // ── chart series (used by apexcharts data_generators) ────────────────────
  const xDay = (d) => at12(d).getTime();
  const xMonth = (mk) =>
    new Date(+mk.slice(0, 4), +mk.slice(5, 7) - 1, 15, 0).getTime();
  const r2 = (v) => Math.round(v * 100) / 100;
  const VAL = {
    y: (r) => r.y,
    p1: (r) => r.p1,
    p2: (r) => r.p2,
    p3: (r) => r.p3,
    own: (r) => -Math.max((r.h || 0) - (r.i || 0), 0),
    grid: (r) => -Math.min(r.i || 0, r.h || 0),
    bc: (r) => r.bc,
    bd: (r) => -(r.bd || 0),
    pk: (r) => r.pk,
  };

  async function series(hass, key) {
    const S = sel(hass.states);
    if (S.P === "Day") return [];
    if (key === "fc") {
      const out = [];
      if (S.P === "Year" && TYPICAL) {
        for (let m = 0; m < 12; m++)
          out.push([
            new Date(+S.start.slice(0, 4), m, 15).getTime(),
            TYPICAL[m],
          ]);
        return out;
      }
      loadFcOnce(hass);
      if (S.P === "Year") {
        // Months whose every past day had a forecast; partial months would mislead
        const g = {};
        for (let d = S.start; d < S.end; d = addD(d, 1)) {
          const F = fcDay(hass, d),
            o = (g[mKey(d)] = g[mKey(d)] || { v: 0, n: 0, all: 0 });
          o.all++;
          if (F && F.v > 0) {
            o.v += F.v;
            o.n++;
          }
        }
        return Object.keys(g)
          .filter((mk) => g[mk].n && g[mk].n === g[mk].all)
          .map((mk) => [xMonth(mk), r2(g[mk].v)]);
      }
      for (let d = S.start; d < S.end; d = addD(d, 1)) {
        const F = fcDay(hass, d);
        if (F && F.v > 0) out.push([xDay(d), r2(F.v)]);
      }
      return out;
    }
    const rows = await daysAsync(hass, S.start, S.upto);
    const f = VAL[key];
    if (!f) return [];
    if (S.P === "Year") {
      if (key === "pk")
        return Object.entries(byMonth(rows)).map(([mk, t]) => [
          xMonth(mk),
          r2(t.pk),
        ]);
      const g = {};
      Object.entries(rows).forEach(([d, r]) => {
        const v = f(r);
        if (v === undefined || v === null) return;
        g[mKey(d)] = (g[mKey(d)] || 0) + v;
      });
      return Object.keys(g)
        .sort()
        .map((mk) => [xMonth(mk), r2(g[mk])]);
    }
    return Object.keys(rows)
      .sort()
      .map((d) => {
        const v = f(rows[d]);
        return [xDay(d), v === undefined || v === null ? null : r2(v)];
      });
  }

  /** Typical day: average kW per hour over the elapsed days (completed days only if there are any). */
  /* The period's typical day, per hour: [[t, v]] with t at today's hour:30.
     key: a row key with hours (y, h, i, e, bc, bd, p1…), or "direct", the solar
     the home used the hour it was made (the smaller of y and h, hour by hour).
     opts.stat: "mean" (default), "lo" or "hi" (the 10th and 90th percentile of
     the days, the usual range); opts.back: years back (1: the same period last
     year). Today is left out while it's running. */
  async function profile(hass, key, opts) {
    const o = opts || {};
    const S = sel(hass.states);
    if (S.P === "Day") return [];
    const back = +o.back || 0;
    const shift = (d) =>
      back
        ? `${+d.slice(0, 4) - back}${d.slice(4)}`.replace(/-02-29$/, "-02-28")
        : d;
    const H = await hoursAsync(hass, shift(S.start), shift(S.upto));
    let days = Object.keys(H).sort();
    if (days.length > 1) days = days.filter((d) => d !== S.today);
    const pick = (R, h) => {
      if (key === "direct") {
        const y = R.y ? R.y[h] : null,
          u = R.h ? R.h[h] : null;
        return y === null || y === undefined || u === null || u === undefined
          ? null
          : Math.min(Math.max(y, 0), Math.max(u, 0));
      }
      return R[key] ? R[key][h] : null;
    };
    const stat = o.stat || "mean";
    const out = [],
      base = new Date();
    base.setHours(0, 0, 0, 0);
    for (let h = 0; h < 24; h++) {
      const vals = [];
      days.forEach((d) => {
        const v = pick(H[d] || {}, h);
        if (v !== null && v !== undefined) vals.push(v);
      });
      let v = null;
      if (vals.length) {
        if (stat === "mean") v = vals.reduce((a, x) => a + x, 0) / vals.length;
        else {
          vals.sort((a, b) => a - b);
          const q = stat === "lo" ? 0.1 : 0.9;
          v =
            vals[
              Math.min(
                vals.length - 1,
                Math.max(0, Math.round(q * (vals.length - 1))),
              )
            ];
        }
      }
      // On today's axis; the hour the clocks skip in spring isn't there.
      const t = new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        h,
        30,
      );
      if (t.getHours() !== h) continue;
      out.push([t.getTime(), v === null ? null : r2(v)]);
    }
    return out;
  }

  /** Hour-of-day averages for insights: {solar:[24], house:[24], imp:[24], n} */
  function hourAvg(H, today) {
    let days = Object.keys(H || {}).sort();
    if (days.length > 1) days = days.filter((d) => d !== today);
    const o = { solar: [], house: [], imp: [], n: days.length };
    for (let h = 0; h < 24; h++) {
      [
        ["solar", "y"],
        ["house", "h"],
        ["imp", "i"],
      ].forEach(([k, s]) => {
        let t = 0,
          n = 0;
        days.forEach((d) => {
          const v = H[d] && H[d][s] ? H[d][s][h] : null;
          if (v !== null && v !== undefined) {
            t += v;
            n++;
          }
        });
        o[k].push(n ? t / n : null);
      });
    }
    return o;
  }

  // ── navigation (from taps) ───────────────────────────────────────────────
  /** Tap handling for HTML inside cards (data-tap="go|jump|calmode|pick", data-more-info). */
  function tapHook(el) {
    if (!el || el.__tapP) return;
    el.__tapP = true;
    try {
      const st = document.createElement("style");
      st.textContent =
        "[data-more-info],[data-tap]{pointer-events:auto!important;cursor:pointer}";
      (el.shadowRoot || el).appendChild(st);
    } catch (x) {
      /* ignore */
    }
    let sx = 0,
      sy = 0,
      hit = null;
    const find = (ev) =>
      ev
        .composedPath()
        .find((n) => n && n.dataset && (n.dataset.moreInfo || n.dataset.tap));
    const run = (h) => {
      const d = h.dataset,
        SD = window.SolarDash;
      if (d.moreInfo)
        el.dispatchEvent(
          new CustomEvent("hass-more-info", {
            bubbles: true,
            composed: true,
            detail: { entityId: d.moreInfo },
          }),
        );
      else if (d.tap === "go") go(d.arg);
      else if (d.tap === "jump" && SD && SD.jump) SD.jump(d.arg);
      else if (d.tap === "calmode" && SD && SD.setCalMode)
        SD.setCalMode(h, d.arg);
      else if (d.tap === "pick" && SD && SD.pickDay) SD.pickDay(d.arg);
    };
    el.addEventListener(
      "touchstart",
      (ev) => {
        hit = find(ev);
        if (!hit) return;
        const t = ev.touches[0];
        sx = t.clientX;
        sy = t.clientY;
        ev.stopPropagation();
      },
      { capture: true, passive: true },
    );
    el.addEventListener(
      "touchend",
      (ev) => {
        const h = hit;
        hit = null;
        if (!h) return;
        ev.stopPropagation();
        const t = ev.changedTouches[0];
        if (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10)
          return;
        if (ev.cancelable) ev.preventDefault();
        run(h);
      },
      { capture: true },
    );
    el.addEventListener(
      "click",
      (ev) => {
        const h = find(ev);
        if (!h) return;
        ev.stopPropagation();
        ev.preventDefault();
        run(h);
      },
      { capture: true },
    );
  }

  function go(arg) {
    const hass =
      C.hass || (document.querySelector("home-assistant") || {}).hass;
    if (!hass) return;
    const [P, d] = String(arg).split("|");
    if (P && PERIODS.includes(P) && periodOf(hass.states) !== P)
      hass.callService("select", "select_option", {
        entity_id: periodEntity(),
        option: P.toLowerCase(),
      });
    if (d)
      hass.callService("date", "set_value", {
        entity_id: dayEntity(),
        date: minS(d, todayIso()),
      });
  }

  window.SolarPeriod = {
    v: VER,
    PERIODS,
    get PERIOD_ENTITY() {
      return periodEntity();
    },
    get DAY_ENTITY() {
      return dayEntity();
    },
    get typical() {
      return TYPICAL;
    },
    setTypical,
    setPrices,
    priceOn,
    valueOf,
    KEYS,
    pad,
    iso,
    at12,
    addD,
    diffD,
    todayIso,
    isoWeek,
    mKey,
    ready,
    periodOf,
    dateOf,
    range,
    step,
    sel,
    labels,
    view,
    fcDay,
    daysSync,
    daysAsync,
    hoursSync,
    hoursAsync,
    yearsSync,
    sum,
    byMonth,
    autarky,
    selfUse,
    hourAvg,
    series,
    profile,
    go,
    wake,
    tapHook,
  };
})();

/* ── Zoomable charts and tap readouts (window.SolarChart) ──────────────────────────
   For any card on any dashboard; nothing in here knows this home's entities, the
   dashboard passes them in.
   - SolarChart.open(spec) opens a chart over the whole screen: range buttons, then
     pinch or wheel to zoom, drag to pan (past the range picked, through the history
     loaded around it), tap to place a marker that reads every series, double-tap to
     reset. The y axis fits everything loaded, so it never moves while panning.
     Series come from the recorder's statistics (mean, or change for bars), from sums
     and differences of other series, or from a function.
   - SolarChart.tips(card) shows an element's data-tip when it is tapped (hovered with
     a mouse): the readout for strips, heatmaps and charts that only had a title.
   - SolarChart.tapped(ev) tells a tap from the end of a scroll, for chart libraries
     that report taps on touchend. */
(function () {
  "use strict";
  const VER = 1;
  if (window.SolarChart && window.SolarChart.v >= VER) return;

  const MIN = 60e3,
    HOUR = 3600e3,
    DAY = 864e5;
  // The recorder keeps five-minute statistics for 10 days by default
  const SHORT_TERM = 9.5 * DAY;
  const STEP = { "5minute": 5 * MIN, hour: HOUR, day: DAY, month: 30 * DAY };

  const getHass = (spec) => {
    if (spec && spec.hass) return spec.hass;
    try {
      return document.querySelector("home-assistant").hass;
    } catch (x) {
      return null;
    }
  };
  const dur = (v) => {
    if (typeof v === "number") return v;
    const m = /^(-?[\d.]+)\s*(m|min|h|d|w)$/.exec(String(v || "").trim());
    if (!m) return 0;
    return +m[1] * { m: MIN, min: MIN, h: HOUR, d: DAY, w: 7 * DAY }[m[2]];
  };
  const p2 = (x) => String(x).padStart(2, "0");
  const f1 = (v) => (Math.round(v * 10) / 10).toString();
  const num = (v) => {
    const a = Math.abs(v);
    return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
  };
  const esc = (s) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");
  const midnight = (t) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const addDays = (t, n) => {
    const d = new Date(t);
    d.setDate(d.getDate() + n);
    return d.getTime();
  };
  const addMonths = (t, n) => {
    const d = new Date(t);
    d.setMonth(d.getMonth() + n);
    return d.getTime();
  };
  // A bucket's end: months and days by the calendar, so DST and month lengths hold
  const bucketEnd = (t, period) =>
    period === "month"
      ? addMonths(t, 1)
      : period === "day"
        ? addDays(t, 1)
        : t + STEP[period];
  const theme = () => {
    let cs = null;
    try {
      cs = getComputedStyle(document.documentElement);
    } catch (x) {}
    const v = (n, f) => (cs && cs.getPropertyValue(n).trim()) || f;
    const h = getHass();
    const dark = !h || !h.themes || h.themes.darkMode !== false;
    return {
      dark,
      bg: v(
        "--ha-card-background",
        v("--card-background-color", dark ? "#1c1c1e" : "#ffffff"),
      ),
      text: v("--primary-text-color", dark ? "#ffffff" : "#1c1c1e"),
      sub: v("--secondary-text-color", dark ? "#c7c7cc" : "#636366"),
      axis: "#8e8e93",
      track: v("--divider-color", dark ? "#2c2c2e" : "#e5e5ea"),
      seg: dark ? "#48484a" : "#d1d1d6",
      tip: dark ? "#2c2c2e" : "#ffffff",
      now: dark ? "#5ac8fa" : "#0277bd",
    };
  };
  // Nice axis steps: 1, 2, 2.5, 5 × a power of ten, at most `n` steps for the span
  const niceStep = (span, n) => {
    const raw = Math.max(span, 1e-9) / n,
      p = Math.pow(10, Math.floor(Math.log10(raw)));
    return [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw) || 10 * p;
  };

  /* ── Tap or end of a scroll ── */
  let touch = null,
    lastTap = 0;
  try {
    document.addEventListener(
      "touchstart",
      (e) => {
        const t = e.touches[0];
        touch = { x: t.clientX, y: t.clientY, at: Date.now(), moved: false };
      },
      { capture: true, passive: true },
    );
    document.addEventListener(
      "touchmove",
      (e) => {
        const t = e.touches[0];
        if (touch && Math.hypot(t.clientX - touch.x, t.clientY - touch.y) > 10)
          touch.moved = true;
      },
      { capture: true, passive: true },
    );
  } catch (x) {}
  // True once per tap: not after a scroll or a long press, and not again for the
  // mouse events a touch screen sends after the touch
  const tapped = (ev) => {
    const now = Date.now();
    if (now - lastTap < 700) return false;
    const isTouch =
      ev && (/^touch/.test(ev.type) || ev.pointerType === "touch");
    if (isTouch && touch && (touch.moved || now - touch.at > 800)) return false;
    lastTap = now;
    return true;
  };

  /* ── Statistics ── */
  // A request that never answers fails, so the chart says so instead of loading
  // for good.
  const stats = (hass, ids, a, b, period, types, units) =>
    window.SolarDash.within(
      hass.callWS({
        type: "recorder/statistics_during_period",
        start_time: new Date(a).toISOString(),
        end_time: new Date(b).toISOString(),
        statistic_ids: ids,
        period,
        types,
        units: units || { power: "kW", energy: "kWh" },
      }),
      45e3,
      "The history",
    );
  const tOf = (x) => (typeof x === "number" ? x : new Date(x).getTime());

  /* ── The chart ── */
  let uid = 0;
  const open = (spec) => {
    const id = "sei-chart-" + (spec.id || "pop");
    if (document.getElementById(id)) return null;
    const hass = getHass(spec);
    if (!hass || !hass.callWS) return null;
    const K = Object.assign(theme(), spec.colors || {});
    const SER = (spec.series || []).map((s, i) =>
      Object.assign({ key: s.key || "s" + i, type: "line", axis: "left" }, s),
    );
    const byKey = {};
    SER.forEach((s) => (byKey[s.key] = s));
    const isBar = (s) => s.type === "bar";
    const RANGES = (
      spec.ranges || [{ key: "24h", label: "24 h", last: "24h" }]
    ).map((r, i) => Object.assign({ key: r.key || "r" + i }, r));
    const AX = Object.assign({ left: {}, right: {} }, spec.axes || {});
    const hasRight = SER.some((s) => s.axis === "right" && !s.hidden);
    const PL = 44,
      PR = hasRight ? 38 : 10;
    const clip = "sei-clip-" + ++uid;
    let range = RANGES.find((r) => r.key === spec.initial) || RANGES[0],
      data = {},
      // Each line point's bucket length, by series: five-minute means and,
      // further back, hourly ones in the same line.
      lens = {},
      view = [0, 1],
      ext = [0, 1],
      v0 = 0,
      v1 = 1,
      hx = null,
      pin = null,
      loading = true,
      failed = false,
      seq = 0,
      now = Date.now(),
      period = "hour",
      bucket = "hour",
      scaleL = [0, 1],
      scaleR = [0, 100];

    // The day the ranges count from: the anchor helper's date, today if unset or ahead
    const anchorDay = () => {
      const today = midnight(Date.now());
      const s = spec.anchor && hass.states[spec.anchor];
      const v = s && /^\d{4}-\d\d-\d\d/.exec(s.state || "");
      if (!v) return today;
      const t = new Date(v[0] + "T00:00").getTime();
      return isFinite(t) && t < today ? t : today;
    };
    const viewOf = (r) => {
      const d0 = anchorDay(),
        d1 = addDays(d0, 1),
        isToday = d0 === midnight(now);
      if (r.view) return r.view(now, d0);
      if (r.day) return [d0, d1];
      if (r.days) return [addDays(d1, -r.days), d1];
      if (r.months) {
        const e = addMonths(new Date(d0).setDate(1), 1);
        return [addMonths(e, -r.months), e];
      }
      const ref = isToday ? now : d1;
      return [ref - dur(r.last || "24h"), ref + dur(r.ahead || 0)];
    };

    const ov = document.createElement("div");
    ov.id = id;
    ov.style.cssText =
      "position:fixed;top:0;left:0;right:0;bottom:0;z-index:9999;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;box-sizing:border-box;-webkit-tap-highlight-color:transparent;overscroll-behavior:contain;" +
      "padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));" +
      "font-family:var(--ha-font-family-body, Roboto, -apple-system, sans-serif)";
    const legend = SER.filter((s) => !s.hidden && s.legend !== false)
      .map((s) => {
        const mark =
          s.type === "bar" || s.type === "area" || s.type === "band"
            ? `width:10px;height:10px;border-radius:2px;background:${s.color}`
            : `width:14px;border-top:3px ${
                s.dash === "dot" ? "dotted" : s.dash ? "dashed" : "solid"
              } ${s.color}`;
        return `<span style="white-space:nowrap"><span style="display:inline-block;vertical-align:middle;margin-right:5px;${mark}"></span>${esc(
          s.name || s.key,
        )}</span>`;
      })
      .join("");
    ov.innerHTML = `<div role="dialog" aria-label="${esc(
      spec.title || "Chart",
    )}" style="background:${
      K.bg
    };border-radius:16px;width:min(1000px,100%);max-height:100%;overflow:auto;overscroll-behavior:contain;touch-action:manipulation;padding:14px 16px;box-sizing:border-box;color:${
      K.text
    };display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <div data-c="ranges" style="display:flex;gap:2px;background:${
            K.dark ? "rgba(0,0,0,.35)" : "rgba(0,0,0,.05)"
          };border:1px solid ${
            K.track
          };border-radius:9px;padding:2px;flex-wrap:wrap"></div>
          <div style="display:flex;align-items:center;gap:12px">
            <span data-c="reset" role="button" style="font-size:12px;color:${
              K.axis
            };cursor:pointer;padding:6px 2px">Reset zoom</span>
            <span data-c="close" role="button" aria-label="Close" style="font-size:26px;line-height:1;color:${
              K.sub
            };cursor:pointer;padding:0 6px">×</span></div></div>
        ${
          spec.title
            ? `<div style="font-size:15px;font-weight:500">${esc(
                spec.title,
              )}</div>`
            : ""
        }
        <div data-c="info" style="font-size:12px;color:${
          K.sub
        };min-height:32px;line-height:16px"></div>
        <div data-c="chart" style="touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;cursor:crosshair"></div>
        <div style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:${
          K.sub
        }">${legend}</div>
        <div style="font-size:11px;color:${K.axis}">${esc(
          spec.hint ||
            "Pinch or scroll to zoom · drag to pan · tap for values · double-tap to reset",
        )}</div></div>`;
    document.body.appendChild(ov);
    const $ = (k) => ov.querySelector(`[data-c="${k}"]`),
      c = $("chart"),
      info = $("info");

    const lab = (t) => {
      const d = new Date(t),
        span = v1 - v0;
      if (span > 300 * DAY)
        return d.toLocaleDateString("en-GB", {
          month: "short",
          year: "2-digit",
        });
      if (span > 10 * DAY)
        return d.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
        });
      const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
      if (span > 30 * HOUR)
        return d.getHours() === 0 && d.getMinutes() === 0
          ? d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric" })
          : `${d.toLocaleDateString("en-GB", { weekday: "short" })} ${hm}`;
      return hm;
    };
    const longLab = (t) => {
      const d = new Date(t);
      return `${d.toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
      })} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
    };
    const bucketLab = (t0, t1) => {
      const d = new Date(t0);
      if (bucket === "month")
        return d.toLocaleDateString("en-GB", {
          month: "long",
          year: "numeric",
        });
      if (bucket === "day")
        return `${d.toLocaleDateString("en-GB", {
          weekday: "short",
        })} ${d.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
        })}`;
      const e = new Date(t1);
      return `${d.toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
      })} ${p2(d.getHours())}:${p2(d.getMinutes())}–${p2(e.getHours())}:${p2(
        e.getMinutes(),
      )}`;
    };
    // Time ticks: minutes to months, at most ~7 across
    const ticks = () => {
      const span = v1 - v0,
        out = [];
      if (span > 80 * DAY) {
        const months = span > 900 * DAY ? 6 : span > 400 * DAY ? 3 : 1;
        let t = new Date(v0);
        t.setDate(1);
        t.setHours(0, 0, 0, 0);
        t = t.getTime();
        while (t <= v1) {
          if (t >= v0 && new Date(t).getMonth() % months === 0) out.push(t);
          t = addMonths(t, 1);
        }
        return out;
      }
      const s =
        [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160]
          .map((m) => m * MIN)
          .find((x) => span / x <= 7) || 30 * DAY;
      if (s >= DAY) {
        for (let t = midnight(v0); t <= v1; t = addDays(t, s / DAY))
          if (t >= v0) out.push(t);
        return out;
      }
      const tz = -new Date(v0).getTimezoneOffset() * MIN;
      for (let t = Math.ceil((v0 + tz) / s) * s - tz; t <= v1; t += s)
        out.push(t);
      return out;
    };

    // Bars of one stack group at one bucket, positive and negative stacked apart
    const groups = [
      ...new Set(
        SER.filter((s) => isBar(s) && !s.hidden).map((s) => s.stack || s.key),
      ),
    ];
    const stacks = () => {
      const out = new Map();
      SER.filter((s) => isBar(s) && !s.hidden).forEach((s) => {
        (data[s.key] || []).forEach(([t0, t1, v]) => {
          if (v === null || v === undefined) return;
          const k = t0 + "|" + (s.stack || s.key);
          const o = out.get(k) || {
            t0,
            t1,
            g: s.stack || s.key,
            pos: 0,
            neg: 0,
            parts: [],
          };
          const base = v >= 0 ? o.pos : o.neg;
          o.parts.push({ s, v, base });
          if (v >= 0) o.pos += v;
          else o.neg += v;
          out.set(k, o);
        });
      });
      return [...out.values()];
    };
    // Fixed scales: everything loaded, not just what is in view
    const fitScales = () => {
      const vals = { left: [0], right: [] };
      SER.forEach((s) => {
        if (s.hidden || isBar(s)) return;
        (data[s.key] || []).forEach((p) => {
          for (let i = 1; i < p.length; i++)
            if (p[i] !== null && isFinite(p[i])) vals[s.axis].push(p[i]);
        });
      });
      stacks().forEach((o) => vals.left.push(o.pos, o.neg));
      const fit = (a, fixed, minSpan) => {
        let lo = fixed.min ?? Math.min(...a),
          hi = fixed.max ?? Math.max(...a);
        if (!isFinite(lo)) lo = 0;
        if (!isFinite(hi)) hi = lo + minSpan;
        if (hi - lo < minSpan) hi = lo + minSpan;
        if (fixed.min !== undefined && fixed.max !== undefined)
          return [lo, hi, niceStep(hi - lo, 4)];
        const st = niceStep(hi - lo, 4);
        return [
          fixed.min ?? Math.floor(lo / st + 1e-9) * st,
          fixed.max ?? Math.ceil(hi / st - 1e-9) * st,
          st,
        ];
      };
      scaleL = fit(vals.left, AX.left, AX.left.minSpan ?? 0.5);
      scaleR = fit(
        vals.right.length ? vals.right : [0, 100],
        AX.right,
        AX.right.minSpan ?? 1,
      );
    };

    const draw = () => {
      $("ranges").innerHTML = RANGES.map(
        (r) =>
          `<span data-r="${esc(
            r.key,
          )}" role="button" style="font-size:12px;padding:5px 10px;border-radius:7px;cursor:pointer;` +
          `background:${range === r ? K.seg : "transparent"};color:${
            range === r ? K.text : K.axis
          }">${esc(r.label || r.key)}</span>`,
      ).join("");
      const W = Math.max(280, c.clientWidth || 600),
        H = Math.round(Math.min(420, Math.max(220, innerHeight * 0.5)));
      const B = H - 22,
        T = 20,
        pw = W - PL - PR,
        span = v1 - v0;
      const X = (t) => PL + ((t - v0) / span) * pw;
      const [lL, hL, sL] = scaleL,
        [lR, hR, sR] = scaleR;
      const clampY = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const YL = (v) => B - ((clampY(v, lL, hL) - lL) / (hL - lL)) * (B - T);
      const YR = (v) => B - ((clampY(v, lR, hR) - lR) / (hR - lR)) * (B - T);
      const Yof = (s) => (s.axis === "right" ? YR : YL);
      const g = [
        `<defs><clipPath id="${clip}"><rect x="${PL}" y="0" width="${pw}" height="${
          B + 1
        }"/></clipPath></defs>`,
      ];
      for (let v = lL; v <= hL + sL * 1e-6; v += sL) {
        const y = f1(YL(v)),
          lbl = +v.toFixed(6);
        g.push(
          `<line x1="${PL}" y1="${y}" x2="${W - PR}" y2="${y}" stroke="${
            K.track
          }"${Math.abs(v) > 1e-9 ? ' stroke-dasharray="2 4"' : ""}/>`,
          `<text x="${PL - 5}" y="${f1(
            YL(v) + 4,
          )}" text-anchor="end" font-size="11" fill="${K.axis}">${lbl}</text>`,
        );
      }
      if (AX.left.unit)
        g.push(
          `<text x="${PL - 5}" y="9" text-anchor="end" font-size="11" fill="${
            K.axis
          }">${esc(AX.left.unit)}</text>`,
        );
      if (hasRight) {
        const rc = (SER.find((s) => s.axis === "right") || {}).color || K.axis;
        const st = niceStep(hR - lR, 2);
        for (let v = lR; v <= hR + 1e-9; v += st)
          g.push(
            `<text x="${W - PR + 5}" y="${f1(
              YR(v) + 4,
            )}" font-size="11" fill="${rc}" fill-opacity=".85">${+v.toFixed(
              6,
            )}</text>`,
          );
        if (AX.right.unit)
          g.push(
            `<text x="${
              W - PR + 5
            }" y="9" font-size="11" fill="${rc}" fill-opacity=".85">${esc(
              AX.right.unit,
            )}</text>`,
          );
      }
      // day and month bars carry their label under the bar, other charts on the line
      const under =
        (bucket === "day" || bucket === "month") &&
        SER.every((s) => isBar(s) || s.hidden);
      ticks().forEach((t) => {
        const tx = under ? X(t + (bucketEnd(t, bucket) - t) / 2) : X(t),
          anchor = tx > W - PR - 24 ? "end" : tx < PL + 24 ? "start" : "middle";
        g.push(
          `<line x1="${f1(X(t))}" y1="${T}" x2="${f1(
            X(t),
          )}" y2="${B}" stroke="${K.track}" stroke-opacity=".6"/>`,
        );
        if (tx >= PL - 2 && tx <= W - PR + 2)
          g.push(
            `<text x="${f1(Math.min(Math.max(tx, PL), W - PR))}" y="${
              H - 5
            }" text-anchor="${anchor}" font-size="11" fill="${K.axis}">${lab(
              t,
            )}</text>`,
          );
      });
      const gl = [];
      if (spec.shadePast !== false && now > v0)
        gl.push(
          `<rect x="${PL}" y="${T}" width="${f1(
            Math.max(0, Math.min(X(now), W - PR) - PL),
          )}" height="${B - T}" fill="#fff" fill-opacity=".03"/>`,
        );
      const inView = (a) => {
        const m = 2 * (STEP[period] || HOUR);
        return a.filter((p) => p[0] >= v0 - m && p[0] <= v1 + m);
      };
      // a gap of more than a few of the points' own buckets breaks the line
      const path = (a, Y, i = 1, step = 0, len = null) => {
        let d = "",
          pen = false,
          prev = null;
        const own = (t) => (len && len.get(t)) || 0;
        const base = Math.max(STEP[period] || HOUR, step);
        a.forEach((p) => {
          if (p[i] === null || p[i] === undefined || !isFinite(p[i])) {
            pen = false;
            return;
          }
          const gap =
            prev === null
              ? 0
              : (len ? Math.max(own(prev), own(p[0])) || base : base) * 3.5;
          if (prev !== null && p[0] - prev > gap) pen = false;
          d += `${pen ? "L" : "M"}${f1(X(p[0]))} ${f1(Y(p[i]))}`;
          pen = true;
          prev = p[0];
        });
        return d;
      };
      // bars first, lines over them
      const nG = Math.max(groups.length, 1);
      stacks().forEach((o) => {
        if (o.t1 < v0 || o.t0 > v1) return;
        const x0 = X(o.t0),
          x1 = X(o.t1),
          slot = (x1 - x0) / nG,
          w = Math.max(slot * (nG > 1 ? 0.86 : 0.72), 1),
          x = x0 + slot * groups.indexOf(o.g) + (slot - w) / 2;
        o.parts.forEach(({ s, v, base }) => {
          const ya = YL(base),
            yb = YL(base + v),
            top = Math.min(ya, yb),
            h = Math.abs(ya - yb);
          if (h > 0.3)
            gl.push(
              `<rect x="${f1(x)}" y="${f1(top)}" width="${f1(w)}" height="${f1(
                Math.max(h - (o.parts.length > 1 ? 0.8 : 0), 0.6),
              )}" rx="${w > 6 ? 1.5 : 0}" fill="${s.color}" fill-opacity="${
                s.opacity ?? 1
              }"/>`,
            );
        });
      });
      SER.forEach((s) => {
        if (s.hidden || isBar(s)) return;
        const a = inView(data[s.key] || []),
          Y = Yof(s);
        if (a.length < 1) return;
        if (s.type === "band") {
          const fw = path(a, Y, 2, s._step, lens[s.key]),
            bw = path([...a].reverse(), Y, 1, s._step, lens[s.key]).replace(
              /^M/,
              "L",
            );
          if (fw)
            gl.push(
              `<path d="${fw} ${bw} Z" fill="${s.color}" fill-opacity="${
                s.opacity ?? 0.16
              }"/>`,
            );
          return;
        }
        const d = path(a, Y, 1, s._step, lens[s.key]);
        if (!d) return;
        if (s.type === "area") {
          // fill each unbroken run down to the zero line
          const y0 = f1(Y(Math.max(s.axis === "right" ? lR : lL, 0)));
          d.split(/(?=M)/).forEach((run) => {
            const xs = run.match(/[ML]([\d.-]+) /g) || [];
            if (xs.length < 2) return;
            const xa = xs[0].slice(1).trim(),
              xb = xs[xs.length - 1].slice(1).trim();
            gl.push(
              `<path d="${run} L${xb} ${y0} L${xa} ${y0} Z" fill="${
                s.color
              }" fill-opacity="${s.opacity ?? 0.85}"/>`,
            );
          });
          if (s.stroke !== false)
            gl.push(
              `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.4" stroke-linejoin="round"/>`,
            );
          return;
        }
        const dash =
          s.dash === "dot"
            ? ' stroke-dasharray="1 6" stroke-linecap="round"'
            : s.dash
              ? ' stroke-dasharray="5 4"'
              : "";
        gl.push(
          `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${
            s.width || 2
          }" stroke-opacity="${
            s.opacity ?? 1
          }" stroke-linejoin="round"${dash}/>`,
        );
      });
      const marks = spec.marks ? spec.marks({ data, now, hass }) || [] : [];
      marks.forEach((m) => {
        if (!(m.t >= v0 && m.t <= v1)) return;
        const Y = m.axis === "right" ? YR : YL,
          mx = X(m.t),
          my = m.v !== undefined ? Y(m.v) : T + 10;
        gl.push(
          `<circle cx="${f1(mx)}" cy="${f1(my)}" r="4" fill="${
            m.color || K.text
          }"/>`,
        );
        if (m.label) {
          const right = mx > W - PR - 80,
            ly = my - 7 < T + 10 ? my + 17 : my - 7;
          gl.push(
            `<text x="${f1(right ? mx - 8 : mx + 8)}" y="${f1(
              ly,
            )}" text-anchor="${
              right ? "end" : "start"
            }" font-size="12" font-weight="600" fill="${
              m.color || K.text
            }">${esc(m.label)}</text>`,
          );
        }
      });
      g.push(`<g clip-path="url(#${clip})">${gl.join("")}</g>`);
      if (spec.nowLine !== false && now > v0 && now < v1)
        g.push(
          `<line x1="${f1(X(now))}" y1="${T}" x2="${f1(
            X(now),
          )}" y2="${B}" stroke="${K.text}" stroke-opacity=".7"/>`,
          `<text x="${f1(X(now) > W - PR - 30 ? X(now) - 4 : X(now) + 4)}" y="${
            T + 9
          }" text-anchor="${
            X(now) > W - PR - 30 ? "end" : "start"
          }" font-size="10" fill="${K.text}">now</text>`,
        );
      const hov = hx !== null && hx >= v0 && hx <= v1;
      if (hov)
        g.push(
          `<line x1="${f1(X(hx))}" y1="${T}" x2="${f1(
            X(hx),
          )}" y2="${B}" stroke="${
            K.text
          }" stroke-opacity=".6" stroke-dasharray="3 3"/>`,
        );
      c.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="display:block;width:100%;height:auto" role="img" aria-label="${esc(
        spec.title || "Chart",
      )}">${g.join("")}</svg>`;
      readout(hov);
    };

    // The point of a series under the marker: the bar it falls in, or the nearest point
    const pointAt = (s, t) => {
      if (!s) return null;
      const a = data[s.key] || [];
      if (isBar(s)) return a.find((q) => q[0] <= t && t < q[1]) || null;
      const len = lens[s.key];
      // Within three quarters of the point's own bucket, where it is known
      const tol = (q) =>
        ((len && len.get(q[0])) || s._step || STEP[period]) * 0.75;
      let p = null,
        bd = Infinity;
      a.forEach((q) => {
        const dd = Math.abs(q[0] - t);
        if (dd < bd) {
          bd = dd;
          p = q;
        }
      });
      return p && bd <= tol(p) ? p : null;
    };
    // What every series says at the marker
    const readout = (hov) => {
      if (loading) return (info.textContent = "Loading…");
      if (failed) return (info.textContent = "Could not read the history.");
      if (!SER.some((s) => (data[s.key] || []).length))
        return (info.textContent = "No data for this range.");
      if (!hov) {
        info.textContent = `${longLab(v0)} – ${longLab(v1)}`;
        return;
      }
      const parts = [];
      let head = longLab(hx),
        at = null;
      const valueOf = (k) => {
        const p = pointAt(byKey[k], hx);
        return p ? (isBar(byKey[k]) ? p[2] : p[1]) : null;
      };
      SER.forEach((s) => {
        if (s.hidden && !s.fmt) return;
        if (s.readout === false) return;
        const p = pointAt(s, hx);
        if (!p) return;
        if (isBar(s)) {
          head = bucketLab(p[0], p[1]);
          at = p;
        }
        const v = isBar(s) ? p[2] : p[1];
        if (v === null || v === undefined || !isFinite(v)) return;
        const unit =
          s.unit ?? (s.axis === "right" ? AX.right.unit : AX.left.unit) ?? "";
        const txt = s.fmt
          ? s.fmt(v, valueOf, p)
          : s.type === "band"
            ? `${esc(s.name || s.key)} ${num(p[1])}–${num(p[2])}${
                unit ? " " + esc(unit) : ""
              }`
            : `${esc(s.name || s.key)} ${num(v)}${unit ? " " + esc(unit) : ""}`;
        if (txt)
          parts.push(
            `<span style="color:${s.color};white-space:nowrap">${txt}</span>`,
          );
      });
      const link =
        spec.link && hov
          ? spec.link.label
            ? spec.link.label(hx, at)
            : "Open"
          : "";
      info.innerHTML =
        `<span style="color:${K.text}">${esc(head)}</span>` +
        (parts.length ? " · " + parts.join(" · ") : "") +
        (link
          ? ` <span data-c="link" role="button" style="color:${
              K.now
            };cursor:pointer;white-space:nowrap;padding:2px 0">${esc(
              link,
            )} ›</span>`
          : "");
    };

    const load = async () => {
      const my = ++seq;
      now = Date.now();
      view = viewOf(range);
      const span = view[1] - view[0];
      bucket =
        range.bucket ||
        (span <= 3 * DAY ? "hour" : span <= 93 * DAY ? "day" : "month");
      const barsOnly = SER.every((s) => isBar(s) || s.hidden || s.data);
      period =
        range.period ||
        (span <= 3 * DAY && view[0] > now - SHORT_TERM
          ? "5minute"
          : span <= 45 * DAY
            ? "hour"
            : span <= 400 * DAY
              ? "day"
              : "month");
      const back =
        range.back !== undefined
          ? dur(range.back)
          : barsOnly
            ? { hour: 30 * DAY, day: 365 * DAY, month: 3650 * DAY }[bucket]
            : {
                "5minute": 7 * DAY,
                hour: 60 * DAY,
                day: 730 * DAY,
                month: 3650 * DAY,
              }[period];
      // the range sets the starting view; pan back through what is loaded before it,
      // and forward to now (or as far as a forecast reaches)
      ext = [view[0] - back, Math.max(view[1], now)];
      v0 = view[0];
      v1 = view[1];
      hx = pin = null;
      loading = true;
      failed = false;
      data = {};
      lens = {};
      draw();
      const end = Math.min(ext[1], now);
      const jobs = [];
      const fetch = (list, kind, per, a, b) => {
        if (!list.length || !(b > a)) return;
        const ids = [...new Set(list.map((s) => s.stat))];
        jobs.push(
          stats(
            hass,
            ids,
            a,
            b,
            per,
            [...new Set(list.map((s) => s.kind || kind))],
            spec.units,
          ).then((r) => {
            list.forEach((s) => {
              const rows = (r && r[s.stat]) || [];
              const out = rows
                .map((x) => {
                  const t0 = tOf(x.start),
                    t1 = x.end ? tOf(x.end) : bucketEnd(t0, per);
                  let v = x[s.kind || kind];
                  if (v === null || v === undefined) return null;
                  if (s.integrate) v = (v * (t1 - t0)) / HOUR;
                  v *= s.scale ?? 1;
                  if (s.min !== undefined) v = Math.max(v, s.min);
                  if (isBar(s)) return [t0, t1, v];
                  const t = t0 + (t1 - t0) / 2;
                  (lens[s.key] = lens[s.key] || new Map()).set(t, t1 - t0);
                  return [t, v];
                })
                .filter(Boolean);
              data[s.key] = (data[s.key] || []).concat(out);
            });
          }),
        );
      };
      const fromStats = SER.filter((s) => s.stat);
      const bars = fromStats.filter(isBar),
        lines = fromStats.filter((s) => !isBar(s));
      fetch(bars, "change", bucket, ext[0], end);
      if (period === "5minute") {
        // five-minute means where the recorder still has them, hourly before
        const cut = Math.max(ext[0], now - SHORT_TERM);
        fetch(lines, "mean", "5minute", cut, end);
        fetch(lines, "mean", "hour", ext[0], cut);
      } else fetch(lines, "mean", period, ext[0], end);
      const ctx = { hass, ext, view, now, period, bucket, range: range.key };
      SER.filter((s) => s.data).forEach((s) =>
        jobs.push(
          Promise.resolve(s.data(ctx)).then((a) => {
            data[s.key] = a || [];
          }),
        ),
      );
      try {
        await Promise.all(jobs);
      } catch (x) {
        if (my !== seq) return;
        failed = true;
      }
      if (my !== seq) return;
      Object.keys(data).forEach((k) => data[k].sort((a, b) => a[0] - b[0]));
      // sums and differences of other series, matched by time
      SER.filter((s) => s.calc).forEach((s) => {
        const m = new Map();
        const put = (keys, sign) =>
          (keys || []).forEach((k) =>
            (data[k] || []).forEach((p) => {
              const v = isBar(byKey[k]) ? p[2] : p[1];
              if (v === null || v === undefined) return;
              const o = m.get(p[0]) || { p, v: 0 };
              o.v += sign * v;
              m.set(p[0], o);
            }),
          );
        put(s.calc.add, 1);
        put(s.calc.sub, -1);
        data[s.key] = [...m.values()]
          .map(({ p, v }) => {
            const w = s.min !== undefined ? Math.max(v, s.min) : v;
            return isBar(s)
              ? [p[0], p.length === 3 ? p[1] : bucketEnd(p[0], bucket), w]
              : [p[0], w];
          })
          .sort((a, b) => a[0] - b[0]);
      });
      // the spacing of each series' points, for how close the marker must be
      SER.forEach((s) => {
        const a = data[s.key] || [];
        if (a.length < 2) return (s._step = STEP[period]);
        const d = [];
        for (let i = 1; i < a.length; i++) d.push(a[i][0] - a[i - 1][0]);
        d.sort((x, y) => x - y);
        s._step = d[d.length >> 1];
      });
      // the data may reach further ahead than the view (a forecast)
      SER.forEach((s) => {
        const a = data[s.key] || [];
        if (a.length)
          ext[1] = Math.max(
            ext[1],
            isBar(s) ? a[a.length - 1][1] : a[a.length - 1][0],
          );
      });
      fitScales();
      loading = false;
      draw();
    };

    // ── zoom / pan ──
    const clampV = () => {
      const full = ext[1] - ext[0],
        sp = Math.min(
          Math.max(v1 - v0, range.minSpan ? dur(range.minSpan) : 10 * MIN),
          full,
        );
      v0 = Math.min(Math.max(v0, ext[0]), ext[1] - sp);
      v1 = v0 + sp;
    };
    const tAt = (cx) =>
      v0 +
      ((cx - c.getBoundingClientRect().left - PL) /
        Math.max(c.clientWidth - PL - PR, 1)) *
        (v1 - v0);
    const zoomAt = (cx, k) => {
      const a = tAt(cx);
      v0 = a - (a - v0) * k;
      v1 = a + (v1 - a) * k;
      clampV();
      draw();
    };
    const pan = (dx) => {
      const d = (dx / Math.max(c.clientWidth - PL - PR, 1)) * (v1 - v0);
      v0 -= d;
      v1 -= d;
      clampV();
      draw();
    };
    const reset = () => {
      v0 = view[0];
      v1 = view[1];
      draw();
    };
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))
          pan(-(e.deltaX || e.deltaY));
        else zoomAt(e.clientX, Math.exp(e.deltaY * 0.0015));
      },
      { passive: false },
    );
    const ptr = new Map();
    let pd = 0,
      moved = 0,
      lastUp = 0;
    const dist = () => {
      if (ptr.size !== 2) return 0;
      const [a, b] = [...ptr.values()];
      return Math.abs(a.x - b.x);
    };
    c.addEventListener("pointerdown", (e) => {
      try {
        c.setPointerCapture(e.pointerId);
      } catch (x) {}
      ptr.set(e.pointerId, { x: e.clientX });
      pd = dist();
      if (ptr.size === 1) moved = 0;
    });
    c.addEventListener("pointermove", (e) => {
      const p = ptr.get(e.pointerId);
      if (!p) {
        if (e.pointerType === "mouse") {
          hx = tAt(e.clientX);
          draw();
        }
        return;
      }
      if (ptr.size === 1) {
        const dx = e.clientX - p.x;
        p.x = e.clientX;
        moved += Math.abs(dx);
        if (moved >= 6) pan(dx);
      } else {
        p.x = e.clientX;
        const d = dist(),
          mid = [...ptr.values()].reduce((a, q) => a + q.x, 0) / 2;
        moved += 9;
        if (pd > 0 && d > 0) zoomAt(mid, pd / d);
        pd = d;
      }
    });
    const up = (e) => {
      if (!ptr.delete(e.pointerId)) return;
      pd = 0;
      // a tap places the marker, a second quick one resets the zoom
      if (!ptr.size && moved < 6 && e.type === "pointerup") {
        if (Date.now() - lastUp < 320) {
          lastUp = 0;
          reset();
        } else {
          lastUp = Date.now();
          hx = pin = tAt(e.clientX);
          draw();
        }
      }
    };
    c.addEventListener("pointerup", up);
    c.addEventListener("pointercancel", up);
    c.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "mouse" && !ptr.size) {
        hx = pin;
        draw();
      }
    });
    c.addEventListener("dblclick", reset);

    const opened = Date.now();
    const onKey = (e) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowLeft") pan(c.clientWidth * 0.15);
      else if (e.key === "ArrowRight") pan(-c.clientWidth * 0.15);
      else if (e.key === "+" || e.key === "=")
        zoomAt(c.getBoundingClientRect().left + c.clientWidth / 2, 0.7);
      else if (e.key === "-")
        zoomAt(c.getBoundingClientRect().left + c.clientWidth / 2, 1 / 0.7);
      else return;
      e.preventDefault();
    };
    const ro = window.ResizeObserver ? new ResizeObserver(() => draw()) : null;
    const close = () => {
      seq++;
      document.removeEventListener("keydown", onKey);
      if (ro) ro.disconnect();
      ov.remove();
      if (spec.onClose) spec.onClose();
    };
    document.addEventListener("keydown", onKey);
    ov.addEventListener("click", (e) => {
      if (e.target === ov && Date.now() - opened > 400) close();
    });
    // the page behind doesn't scroll while the chart is open
    ov.addEventListener(
      "touchmove",
      (e) => {
        const box = ov.firstElementChild;
        const scrolls = box && box.scrollHeight > box.clientHeight + 1;
        if (e.cancelable && (e.target === ov || !scrolls)) e.preventDefault();
      },
      { passive: false },
    );
    $("close").addEventListener("click", close);
    $("reset").addEventListener("click", reset);
    $("ranges").addEventListener("click", (e) => {
      const k = e.target.getAttribute && e.target.getAttribute("data-r");
      const r = RANGES.find((x) => x.key === k);
      if (r && r !== range) {
        range = r;
        load();
      }
    });
    info.addEventListener("click", (e) => {
      if (
        e.target.getAttribute &&
        e.target.getAttribute("data-c") === "link" &&
        spec.link &&
        hx !== null
      ) {
        const p = SER.filter(isBar)
          .map((s) => (data[s.key] || []).find((q) => q[0] <= hx && hx < q[1]))
          .find(Boolean);
        close();
        spec.link.run(hx, p || null);
      }
    });
    if (ro) ro.observe(c);
    load();
    return { close, reload: load };
  };

  /* ── Tap readouts ── */
  let bubble = null,
    shown = null,
    watch = null;
  const deepAt = (x, y) => {
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  const tipOf = (n) => {
    for (let e = n; e; e = e.parentNode || e.host) {
      if (e.getAttribute && e.getAttribute("data-tip")) return e;
      if (
        e.getAttribute &&
        (e.getAttribute("data-tap") || e.getAttribute("data-more-info"))
      )
        return null;
      if (e.nodeType === 11) return null;
    }
    return null;
  };
  const fromPath = (ev) => {
    for (const n of ev.composedPath()) {
      if (!n.getAttribute) continue;
      if (n.getAttribute("data-tip")) return n;
      if (
        n.getAttribute("data-tap") ||
        n.getAttribute("data-more-info") ||
        n.getAttribute("data-zoom")
      )
        return null;
    }
    return null;
  };
  const hide = () => {
    if (shown) {
      shown.style.outline = shown.__o || "";
      if (shown instanceof SVGElement) shown.style.fill = shown.__f || "";
    }
    shown = null;
    if (bubble) bubble.style.display = "none";
    if (watch) clearInterval(watch);
    watch = null;
  };
  const show = (el) => {
    if (shown === el) return;
    hide();
    const K = theme();
    if (!bubble) {
      bubble = document.createElement("div");
      bubble.setAttribute("role", "status");
      bubble.style.cssText =
        "position:fixed;z-index:10000;pointer-events:none;max-width:min(320px,90vw);padding:7px 10px;border-radius:10px;font-size:12px;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.45);white-space:normal;" +
        "font-family:var(--ha-font-family-body, Roboto, -apple-system, sans-serif)";
      document.body.appendChild(bubble);
    }
    bubble.style.background = K.tip;
    bubble.style.color = K.text;
    bubble.innerHTML = el.getAttribute("data-tip");
    bubble.style.display = "block";
    shown = el;
    el.__o = el.style.outline;
    if (el instanceof SVGElement) {
      el.__f = el.style.fill;
      el.style.fill = "rgba(255,255,255,.10)";
    } else el.style.outline = "2px solid rgba(255,255,255,.85)";
    const r = el.getBoundingClientRect(),
      bw = bubble.offsetWidth,
      bh = bubble.offsetHeight;
    let x = r.left + r.width / 2 - bw / 2,
      y = r.top - bh - 8;
    if (y < 8) y = r.bottom + 8;
    x = Math.max(8, Math.min(innerWidth - bw - 8, x));
    bubble.style.left = x + "px";
    bubble.style.top = y + "px";
    watch = setInterval(() => {
      if (!el.isConnected) hide();
    }, 400);
  };
  let globalHide = false;
  const tips = (host) => {
    if (!host || host.__seiTips) return;
    host.__seiTips = true;
    if (!globalHide) {
      globalHide = true;
      document.addEventListener(
        "pointerdown",
        (e) => {
          if (shown && !e.composedPath().includes(shown)) hide();
        },
        true,
      );
      window.addEventListener("scroll", hide, { capture: true, passive: true });
      document.addEventListener("keydown", (e) => e.key === "Escape" && hide());
    }
    let down = null;
    host.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerType === "mouse") {
          const t = fromPath(e);
          if (t) show(t);
          else if (shown && host.contains && !e.composedPath().includes(shown))
            hide();
          return;
        }
        // a finger sliding across a row of cells reads each one
        if (!down) return;
        const dx = Math.abs(e.clientX - down.x),
          dy = Math.abs(e.clientY - down.y);
        if (dx > 10 || dy > 10) down.moved = true;
        // only a sideways slide reads along; an upward or downward one is a scroll
        if (dy > dx) down.t = null;
        if (down.moved && down.t) {
          const t = tipOf(deepAt(e.clientX, e.clientY));
          if (t && t.parentNode === down.t.parentNode) show(t);
        }
      },
      true,
    );
    host.addEventListener(
      "pointerdown",
      (e) => {
        if (e.pointerType === "mouse") return;
        down = { x: e.clientX, y: e.clientY, t: fromPath(e), moved: false };
      },
      true,
    );
    host.addEventListener(
      "pointerup",
      (e) => {
        const d = down;
        down = null;
        if (!d || !d.t || d.moved) return;
        if (shown === d.t) hide();
        else show(d.t);
      },
      true,
    );
    host.addEventListener("pointercancel", () => (down = null), true);
    host.addEventListener(
      "pointerleave",
      (e) => {
        if (e.pointerType === "mouse") hide();
      },
      true,
    );
  };

  window.SolarChart = { v: VER, open, tips, tapped, dur };
})();
