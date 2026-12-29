// The achievement cards, in Node with a minimal stand-in for the browser:
// defined and listed, drawn from the achievements answer, tappable, and
// drawing only when what they show changes.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const check = (what, ok) => {
  if (!ok) {
    console.error("FAILED: " + what);
    process.exit(1);
  }
};

const registry = new Map();
class Element {
  constructor() {
    this.listeners = {};
    this.writes = 0;
  }
  attachShadow() {
    const host = this;
    let html = "";
    this.shadowRoot = {
      get innerHTML() {
        return html;
      },
      set innerHTML(v) {
        html = v;
        host.writes++;
      },
    };
    return this.shadowRoot;
  }
  addEventListener(type, f) {
    (this.listeners[type] = this.listeners[type] || []).push(f);
  }
  fire(type, ev) {
    (this.listeners[type] || []).forEach((f) => f(ev));
  }
}
globalThis.HTMLElement = Element;
globalThis.window = {
  customElements: {
    get: (t) => registry.get(t),
    define: (t, c) => registry.set(t, c),
  },
};
globalThis.customElements = window.customElements;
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

const data = JSON.parse(
  fs.readFileSync(path.join(HERE, "achievements.json"), "utf8"),
);
const hass = {
  states: {},
  config: { currency: "EUR" },
  callWS: async (q) => {
    if (q.type === "solar_energy_insights/achievements") return data;
    return {};
  },
};
const settle = () => new Promise((r) => setTimeout(r, 0));
const text = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

const TAGS = ["level", "streaks", "records", "badges"].map(
  (k) => "solar-energy-insights-" + k,
);
check(
  "all four cards are defined",
  TAGS.every((t) => registry.has(t)),
);
check(
  "and listed in the card picker",
  TAGS.every((t) => window.customCards.some((c) => c.type === t)),
);

const cards = {};
for (const tag of TAGS) {
  const card = new (registry.get(tag))();
  card.setConfig({});
  card.hass = hass;
  cards[tag] = card;
}
await settle();
await settle();
await settle();
for (const tag of TAGS)
  check(
    tag + " draws inside an ha-card",
    cards[tag].shadowRoot.innerHTML.startsWith("<ha-card"),
  );
check(
  "the level card shows the level",
  text(cards["solar-energy-insights-level"].shadowRoot.innerHTML).includes(
    "Level 17",
  ),
);
check(
  "the records card shows the records",
  text(cards["solar-energy-insights-records"].shadowRoot.innerHTML).includes(
    "Longest off the grid",
  ),
);
const badges = cards["solar-energy-insights-badges"];
check(
  "the badges card starts on the latest badge",
  /Latest · \w/.test(text(badges.shadowRoot.innerHTML)),
);

const tap = (id, dx = 0) => {
  const p = [{ dataset: { badge: id } }, {}];
  badges.fire("pointerdown", {
    clientX: 10,
    clientY: 10,
    composedPath: () => p,
  });
  badges.fire("pointerup", {
    clientX: 10 + dx,
    clientY: 10,
    composedPath: () => p,
    stopPropagation() {},
  });
};
tap("island_mode");
await settle();
check(
  "a tap selects a badge",
  text(badges.shadowRoot.innerHTML).includes(
    "Island mode · Off the grid in summer, without a break",
  ),
);
check(
  "a laddered badge shows what each tier asks",
  text(badges.shadowRoot.innerHTML).includes("Silver 5 days at 48 h"),
);
check(
  "and its seasons",
  text(badges.shadowRoot.innerHTML).includes("Seasons: 2025 65 · 2026 65"),
);
tap("last_light", 40);
await settle();
check(
  "a scroll selects nothing",
  text(badges.shadowRoot.innerHTML).includes("Island mode · Off the grid"),
);
const season = text(badges.shadowRoot.innerHTML);
check(
  "this season races the last",
  season.includes("THIS SEASON") || season.includes("This season"),
);
check(
  "with what it takes to beat it",
  season.includes("32 / 33 last autumn") &&
    season.includes("5 more for a crown over 2025"),
);

const before = badges.writes;
badges.hass = { ...hass };
await settle();
check("an update that changes nothing draws nothing", badges.writes === before);

registry.set("broken", null);
const Broken = registry.get("solar-energy-insights-level");
const card = new Broken();
card.setConfig({});
card.hass = {
  states: {},
  callWS: () => {
    throw new Error("no");
  },
};
await settle();
check(
  "a card that fails shows why instead of breaking the page",
  card.shadowRoot.innerHTML.includes("ha-card"),
);
check(
  "the records card shows how today chases the best day",
  text(cards["solar-energy-insights-records"].shadowRoot.innerHTML).includes(
    "today 22% of the record",
  ),
);
const level = text(cards["solar-energy-insights-level"].shadowRoot.innerHTML);
check(
  "the quest carries the plan's advice",
  level.includes("keep the rest of the evening under ~5.7 kWh"),
);
check(
  "the quest shows its level",
  cards["solar-energy-insights-level"].shadowRoot.innerHTML.includes(
    'title="Quest level 3 of 6',
  ),
);
check("yesterday's news", level.includes("Yesterday: best day since 12 Oct"));
check(
  "last week in one line",
  level.includes(
    "Last week: 4 of 7 nights without the grid · best day Sunday (26 kWh) · €37.80 kept at home · Night owl earned",
  ),
);
const records = text(
  cards["solar-energy-insights-records"].shadowRoot.innerHTML,
);
check(
  "the last week against a year ago",
  records.includes("A year ago") &&
    records.includes("Self-sufficiency 69 % 71 %"),
);
check(
  "today chases the same day last year too",
  records.includes("same day last year"),
);
check(
  "a started badge's progress bar has room to show",
  badges.shadowRoot.innerHTML.includes(
    '<div style="flex:1;min-width:0"><div style="height:4px',
  ),
);
// Long text wraps on a phone instead of running off the card.
const streaks = cards["solar-energy-insights-streaks"].shadowRoot.innerHTML;
check(
  "the streaks' explanation wraps",
  /white-space:normal[^"]*">Shields come with each/.test(streaks),
);
check(
  "and so do their descriptions, in a column that may shrink",
  streaks.includes('<div style="min-width:0">') &&
    /white-space:normal;line-height:1.35">/.test(streaks),
);
// Settings: each does what it says, and the editor's defaults look like none.
const drawn = async (tag, config) => {
  const card = new (registry.get(tag))();
  card.setConfig(config);
  card.hass = hass;
  await settle();
  await settle();
  await settle();
  return card.shadowRoot.innerHTML;
};
for (const tag of [
  "solar-energy-insights-level",
  "solar-energy-insights-records",
  "solar-energy-insights-badges",
]) {
  const Card = registry.get(tag);
  check(
    tag + ": the editor's defaults look like no settings",
    (await drawn(tag, {})) === (await drawn(tag, Card.getStubConfig())),
  );
}
const olderSetup = text(
  await drawn("solar-energy-insights-badges", {
    sections: ["within_reach", "any_time", "later", "complete"],
  }),
);
check(
  "badges: set up before this season, in-season badges stay within reach",
  !olderSetup.includes("This season") &&
    olderSetup.includes("Harvest night") &&
    olderSetup.includes("Last light"),
);
check(
  "records: the year ago can go",
  !text(
    await drawn("solar-energy-insights-records", { year_ago: false }),
  ).includes("A year ago"),
);
const levelPlain = text(
  await drawn("solar-energy-insights-level", { quest: false, recap: false }),
);
check(
  "level: quest and recap can go",
  !levelPlain.includes("keep the rest of the evening") &&
    !levelPlain.includes("Last week"),
);
const onlyDone = text(
  await drawn("solar-energy-insights-badges", { sections: ["complete"] }),
);
check(
  "badges: sections can go",
  onlyDone.includes("Complete") &&
    !onlyDone.includes("Any time") &&
    !onlyDone.includes("MWh club"),
);
// Moments: each shown from when it happened until a day later; hidden otherwise.
const HOUR = 3600e3;
const moment = (title, hoursAgo, extra = {}) => ({
  kind: "badge",
  tier: "bronze",
  title,
  message: title + ".",
  explain: "Why: " + title,
  icon: "mdi:medal",
  at: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
  ...extra,
});
const momentsOf = async (list, config = {}) => {
  delete window.__sei.ach; // a fresh answer, as after five minutes
  const card = new (registry.get("solar-energy-insights-moments"))();
  card.setConfig(config);
  card.hass = {
    ...hass,
    callWS: async (q) =>
      q.type === "solar_energy_insights/achievements"
        ? { ...data, ...(list ? { moments: list } : {}) }
        : {},
  };
  await settle();
  await settle();
  await settle();
  return card;
};
check(
  "the moments card is defined and listed",
  window.customCards.some((c) => c.type === "solar-energy-insights-moments"),
);
let mom = await momentsOf(null);
check("an integration without moments shows no banner", mom.hidden === true);
mom = await momentsOf([moment("Old news", 30)]);
check(
  "a moment older than a day is gone",
  mom.hidden === true && mom.shadowRoot.innerHTML === "",
);
mom = await momentsOf([moment("Perfect day: bronze", 2)]);
const one = text(mom.shadowRoot.innerHTML);
check(
  "a new moment shows with its explanation",
  mom.hidden === false &&
    one.includes("New achievement") &&
    one.includes("Perfect day: bronze") &&
    one.includes("Why: Perfect day: bronze") &&
    one.includes("2 h ago"),
);
mom = await momentsOf([
  moment("Earned yesterday", 23),
  moment("Earned the day before", 25),
  moment("Level 8: Photon", 0.5, { kind: "level" }),
]);
const staggered = text(mom.shadowRoot.innerHTML);
check(
  "staggered moments each keep their own day, newest first",
  staggered.includes("2 new achievements") &&
    !staggered.includes("Earned the day before") &&
    staggered.indexOf("Level 8") < staggered.indexOf("Earned yesterday"),
);
mom = await momentsOf(
  [1, 2, 3, 4, 5].map((k) => moment("Moment " + k, k)),
  { navigation_path: "solar-achievements" },
);
const many = text(mom.shadowRoot.innerHTML);
check(
  "many at once: the newest three and how many more",
  many.includes("5 new achievements") &&
    many.includes("Moment 3") &&
    !many.includes("Moment 4") &&
    many.includes("+ 2 more · tap for all achievements"),
);
check(
  "the editor's defaults look like no settings",
  (await momentsOf([moment("Same", 1)], {})).shadowRoot.innerHTML ===
    (
      await momentsOf(
        [moment("Same", 1)],
        registry.get("solar-energy-insights-moments").getStubConfig(),
      )
    ).shadowRoot.innerHTML,
);
// The card picker and the editor draw a preview: an example there, not nothing.
{
  delete window.__sei.ach;
  const card = new (registry.get("solar-energy-insights-moments"))();
  card.preview = true;
  card.setConfig({});
  card.hass = {
    ...hass,
    callWS: async (q) =>
      q.type === "solar_energy_insights/achievements"
        ? { ...data, moments: [] }
        : {},
  };
  await settle();
  await settle();
  await settle();
  card.hass = card.hass;
  await settle();
  check(
    "the moments card previews an example rather than nothing",
    !card.hidden &&
      text(card.shadowRoot.innerHTML).includes("Night owl, silver"),
  );
}
// Recaps: a banner while one is new, and the story with its archive.
{
  const DAY = 86400e3;
  const slide = (big, extra = {}) => ({
    key: big,
    tone: "sun",
    eyebrow: "Eyebrow " + big,
    big,
    text: "Text " + big + ".",
    about: "history",
    ...extra,
  });
  const chart = {
    values: [1, null, 3.4],
    labels: ["Mon", "Tue", "Wed"],
    unit: "kWh",
    mark: 2,
  };
  const RECAPS = {
    2026: { name: "2026", period: "year", slides: [slide("1,707")] },
    "2026-12": {
      name: "December 2026",
      period: "month",
      slides: [slide("220 kWh", { chart }), slide("<b>28</b>")],
    },
    "2026-W52": {
      name: "21–27 Dec",
      period: "week",
      slides: [slide("37 kWh", { chart })],
    },
  };
  let ready = {};
  const asked = [];
  const recapHass = {
    ...hass,
    callWS: async (q) => {
      asked.push(q);
      if (q.type === "solar_energy_insights/recaps")
        return {
          recaps: Object.entries(RECAPS).map(([key, r]) => ({
            key,
            name: r.name,
            period: r.period,
            ready_at:
              key in ready
                ? new Date(Date.now() - ready[key] * DAY).toISOString()
                : null,
          })),
        };
      if (q.type === "solar_energy_insights/recap" && RECAPS[q.key])
        return { key: q.key, closed: true, ...RECAPS[q.key] };
      throw new Error("Nothing is known of that time");
    },
  };
  const draw = async (tag, config = {}, address = "") => {
    for (const k of Object.keys(window.__sei))
      if (k.startsWith("recap") && k !== "recapsAway") delete window.__sei[k];
    window.location = { search: address };
    const card = new (registry.get(tag))();
    card.setConfig(config);
    card.hass = recapHass;
    for (let k = 0; k < 6; k++) await settle();
    return card;
  };
  const press = async (card, type, dataset, dx = 0) => {
    const at = (x) => ({
      clientX: x,
      clientY: 5,
      composedPath: () => dataset.map((d) => ({ dataset: d })),
    });
    for (const f of card.listeners.pointerdown || []) f(at(100));
    for (const f of card.listeners[type] || []) f(at(100 + dx));
    for (let k = 0; k < 10; k++) await settle();
  };
  const said = (card) => text(card.shadowRoot.innerHTML);
  const BANNER = "solar-energy-insights-new-recap";
  const STORY = "solar-energy-insights-recap";

  let card = await draw(BANNER);
  check("no new recap, no banner", card.hidden === true);
  ready = { "2026-W52": 1 };
  card = await draw(BANNER);
  check(
    "a new week shows itself",
    !card.hidden && said(card).includes("37 kWh"),
    said(card),
  );
  card = await draw(BANNER, { weeks: false });
  check("weeks can be left out", card.hidden === true);
  ready = { "2026-W52": 1, "2026-12": 0.1, 2026: 0.1 };
  card = await draw(BANNER, { navigation_path: "/home/recap" });
  check(
    "a new year speaks for its month",
    said(card).includes("Your 2026 on the roof") &&
      said(card).includes("December too") &&
      said(card).includes("Open"),
    said(card),
  );
  await press(card, "click", [{ recapDo: "away", recapKey: "2026" }]);
  check(
    "put away, the next one shows",
    said(card).includes("Your December on the roof"),
    said(card),
  );
  ready = { "2026-12": 9 };
  card = await draw(BANNER);
  check("after a few days the banner is gone", card.hidden === true);

  card = await draw(STORY, { page_history: "/home/history" });
  check(
    "the story opens with the newest month or year",
    said(card).includes("1,707") &&
      said(card).includes("See the details") &&
      said(card).includes("Weeks") &&
      said(card).includes("21–27 Dec"),
    said(card),
  );
  await press(card, "pointerup", [{ recapKey: "2026-12" }]);
  check(
    "the archive opens another",
    said(card).includes("220 kWh") && said(card).includes("1 of 2"),
    said(card),
  );
  await press(card, "pointerup", [{ recapStep: "1" }]);
  check("Next goes on", said(card).includes("2 of 2"), said(card));
  check(
    "a slide's text is shown, not run",
    card.shadowRoot.innerHTML.includes("&lt;b&gt;28"),
  );
  await press(card, "pointerup", [{ recapSlide: "" }], 80);
  check("a swipe goes back", said(card).includes("1 of 2"), said(card));

  card = await draw(STORY, { archive: false }, "?recap=2026-12");
  check(
    "a notification's address opens its recap",
    said(card).includes("220 kWh") && !said(card).includes("Weeks"),
    said(card),
  );
  card = await draw(STORY, {}, "?recap=1999");
  check(
    "an unknown recap says so, and the archive still works",
    said(card).includes("Nothing is known") && said(card).includes("December"),
    said(card),
  );
  window.location = { search: "" };
}
// The roof check: quiet while all is well.
{
  const strings = [
    {
      n: 1,
      name: "PV1",
      life: "working",
      drift: { off_pct: 0.02, volts: 352.1 },
    },
    {
      n: 2,
      name: "PV2",
      life: "working",
      drift: { off_pct: -4.1, volts: 246.4 },
    },
    { n: 3, name: "PV3", life: "dead", drift: null },
  ];
  const alert = {
    key: "string_volts_2",
    title: "PV2 lost 4 % of its voltage",
    message: "What is <wrong>.",
    action: "What to do.",
    since: "2026-10-03T12:00:00+02:00",
  };
  const roof = async (alerts, config = {}) => {
    delete window.__sei.roof;
    const card = new (registry.get("solar-energy-insights-roof"))();
    card.setConfig(config);
    card.hass = {
      ...hass,
      callWS: async (q) =>
        q.type === "solar_energy_insights/roof" ? { alerts, strings } : {},
    };
    for (let k = 0; k < 6; k++) await settle();
    return card;
  };
  let card = await roof([]);
  const calm = text(card.shadowRoot.innerHTML);
  check(
    "each string says how it is",
    calm.includes("All well") &&
      calm.includes("352 V, as usual") &&
      calm.includes("246 V, 4.1 % under its usual") &&
      calm.includes("No string like it") &&
      calm.includes("No voltage"),
    calm,
  );
  card = await roof([], { only_trouble: true });
  check("hidden while all is well, if asked", card.hidden === true);
  card = await roof([alert], { only_trouble: true, strings: false });
  const said = text(card.shadowRoot.innerHTML);
  check(
    "trouble says what to do",
    said.includes("1 thing to do") &&
      said.includes("What to do.") &&
      said.includes("&lt;wrong&gt;") &&
      said.includes("Since 3 Oct") &&
      !said.includes("PV1"),
    said,
  );
}
check(
  "every card can be previewed in the card picker",
  window.customCards
    .filter((c) => c.type.startsWith("solar-energy-insights-"))
    .every((c) => c.preview === true),
);
console.log("ok");
// The unknown recap would be asked for again and again.
process.exit(0);
