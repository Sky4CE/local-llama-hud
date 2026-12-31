import { afterEach, describe, expect, it, vi } from "vitest";
import { crowd, crowdLimits } from "../src/engine/crowd.ts";
import { env } from "../src/engine/env.ts";
import { hwTable, keepReading } from "../src/engine/hardware.ts";
import { readOptions } from "../src/engine/options.ts";
import { setRows } from "../src/engine/rows.ts";
import { countSettings } from "../src/engine/settings.ts";
import { type Candidate, slowText, whySlow } from "../src/engine/slow.ts";
import { stats } from "../src/engine/stats.ts";
import { settingTable } from "../src/engine/tables.ts";
import type { Bucket, LogEvent, Row, Sensors, Settings, SettingsRow, Stats, Task } from "../src/engine/types.ts";
import { DAY, HOUR, MINUTE } from "../src/shared/base.ts";
import { clock, dayKey, duration, hourKey, whole } from "../src/shared/format.ts";
import type { AdviceRow, Frame, FromEngine, LogLine, Order, RequestDetail, SlotDetail, SpanFacts, TaskDetail } from "../src/shared/protocol.ts";
import { SENSORS } from "../src/shared/sensors.ts";
import { Chance } from "../tools/clock.ts";
import { Chat, type Job, type Reply, reply, Server, size, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { begin, mistakes } from "./story.ts";
import { type Answering, type Tab, World } from "./world.ts";

/* What the engine does beside counting: several tabs, what the browser keeps for weeks, advice, and the answers to all questions of the page.
 * It is looked at from outside: what is stored, what a server says, and what the page is told. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/* ── the truth, and what a page says ── */
interface Sums { n: number; gen: number; read: number; cached: number }
const sums = (list: readonly { n?: number; gen: number; read: number; cached: number | null }[]): Sums => list.reduce<Sums>((a, x) => ({ n: a.n + (x.n ?? 1), gen: a.gen + x.gen, read: a.read + x.read, cached: a.cached + (x.cached ?? 0) }), { n: 0, gen: 0, read: 0, cached: 0 });
/** All days together, as the table lists them. */
const counted = (page: Tab): Sums => sums(page.tables.days!.days);
const order = (page: Tab, o: Order): void => page.tell({ type: "order", order: o });
const events = (page: Tab): string[] => page.tables.events!.events.map((e) => e.label);

/* ── what the browser has stored ── */
const SERVER = "http://server", STATS = "local-llama-hud-stats|" + SERVER, OWNER = SERVER + "||";
function store(world: World, name: "requests" | "buckets", list: readonly { t: number }[]): void {
  const items = world.stores.get(name) ?? new Map();
  world.stores.set(name, items);
  for (const x of list) items.set(`${OWNER}/${x.t}`, { key: [OWNER, x.t], value: x });
}
/** The computer is off for some days. What the browser has stored is still there, all else is gone. */
function daysLater(world: World, days: number): World {
  const next = new World();
  next.now = world.now + days * DAY;
  for (const [k, v] of world.local) next.local.set(k, v);
  for (const [k, v] of world.stores) next.stores.set(k, new Map(v));
  return next;
}
/** A tab that is gone from one moment to the next: nobody has told it to write down the rest. */
const crash = (page: Tab): void => page.tell({ type: "set", paused: true, writer: false });

/* ── a past that is made up ── */
/** A finished request as it is stored: one of a large conversation, nothing special. */
const request = (t: number, more: Partial<Row> = {}): Row => ({ t, n: 1, gen: 300, tps: 100, read: 1000, readSec: 1, cached: 19_000, draft: null, ctx: 20_299, nCtx: 100_000, task: Math.round(t / 100) % 1e6, slot: 0, run: 1, conv: 1, ...more });
/** So many of them, one every five minutes, the last one so many minutes ago. */
const requests = (now: number, n: number, ago: number, more: (i: number) => Partial<Row>): Row[] => Array.from({ length: n }, (_, i) => request(now - (ago + (n - 1 - i) * 5) * MINUTE, more(i)));
/** What the browser has stored and the server says when the page is opened. */
interface Past { rows?: Row[]; tasks?: Task[]; events?: Partial<LogEvent>[]; minutes?: Bucket[]; /** What /metrics says, without "llamacpp:". */ counters?: Record<string, number>; spec?: string; asleep?: boolean; monitor?: boolean }
/** An answer of the sensors: how busy the graphics card is and how much memory it has, and what is read from the disk. */
const sensors = (load: number, disk = 0): Reply => reply(JSON.stringify({ Children: [
  { HardwareId: "/gpu-nvidia/0", Text: "RTX 5090", Children: [{ SensorId: "/gpu-nvidia/0/load/0", Type: "Load", Text: "GPU Core", RawValue: load }, { SensorId: "/gpu-nvidia/0/smalldata/1", Type: "Data", Text: "GPU Memory Total", RawValue: 32 * 1024 ** 3 }] },
  { HardwareId: "/nvme/0", Text: "SSD", Children: [{ SensorId: "/nvme/0/throughput/0", Type: "Throughput", Text: "Read Rate", RawValue: disk * 1024 ** 2 }] },
] }));
/** A server that has nothing to do. */
const idle = ({ counters = {}, asleep = false }: Past): Answering => ({ answer: (path): Reply => {
  switch (path) {
    case "/metrics": return reply(Object.entries({ tokens_predicted_total: 0, ...counters }).map(([k, v]) => `llamacpp:${k} ${v}\n`).join(""));
    case "/slots": return reply(JSON.stringify([0, 1, 2, 3].map((id) => ({ id, n_ctx: 100_000, is_processing: false, id_task: -1 }))));
    case "/props": return reply(JSON.stringify({ total_slots: 4, is_sleeping: asleep }));
    case "/data.json": return sensors(3);
    default: return reply("", 404);
  }
} });
/** One start of the server, of which nothing is counted yet. */
const start = (id: number, cfg: Partial<Settings> = {}): SettingsRow => ({ id, cfg: { model: "made-up", ctx: 100_000, slots: 4, spec: null, build: null, ...cfg }, note: "", total: 0, n: 0, gen: 0, genSec: 0, read: 0, readSec: 0, draft: 0, draftGen: 0, wh: 0, whGen: 0, last: id, b: {} });
/** A page that is opened after such a past. */
async function openAfter(make: (now: number) => Past): Promise<{ world: World; page: Tab }> {
  const world = new World(), past = make(world.now);
  world.server = idle(past);
  store(world, "requests", past.rows ?? []);
  store(world, "buckets", past.minutes ?? []);
  world.local.set(STATS, JSON.stringify({ days: {}, runs: [start(1, past.spec ? { spec: past.spec } : {})], tasks: past.tasks ?? [] } satisfies Partial<Stats>));
  world.local.set("local-llama-hud-events|" + SERVER, JSON.stringify(past.events ?? []));
  const page = await world.open({ poll: 5000, monitor: past.monitor ?? false });
  await world.pass(70);
  return { world, page };
}

describe("two tabs of one browser", () => {
  it("know the names, the notes and what was seen from each other, though only one of them counts", async () => {
    const { world, server, page: first } = await begin(), second = await world.open(), chat = new Chat(server, "one", words(9000));
    await world.play(() => chat.work(3, 300, 500));
    server.say("W srv  middleware_va: unauthorized: Invalid API Key");
    await world.pass(8);
    expect(second.tables.events).toMatchObject({ fresh: 1, worst: "warn" });
    /* the second one does not count */
    order(second, { do: "rename", id: second.tables.tasks!.tasks[0]!.id, name: "Invoices" });
    order(second, { do: "note", id: second.tables.settings!.rows[0]!.id, note: "new driver" });
    order(second, { do: "seenEvents" });
    /* the first one goes on, and writes everything down anew */
    await world.play(() => chat.work(2, 300, 500));
    await world.pass(8);
    expect(events(second)).toEqual(["Wrong API key"]);
    await world.close(second);
    await world.close(first);
    const later = await world.open();
    await world.pass(5);
    for (const page of [first, second, later]) {
      expect(page.tables.tasks!.tasks.map((t) => [t.name, t.who.name, t.n])).toEqual([["Invoices", "Invoices", 5]]);
      expect(page.tables.settings!.rows.map((r) => [r.note, r.n])).toEqual([["new driver", 5]]);
      expect(page.tables.events).toMatchObject({ fresh: 0, worst: "", events: [{ label: "Wrong API key", fresh: false }] });
    }
    const beside = await world.open();
    await world.pass(5);
    order(later, { do: "clearEvents" });
    await world.pass(5);
    expect([events(later), events(beside), world.local.get("local-llama-hud-events|" + SERVER)]).toEqual([[], [], "[]"]);
  });

  it("lose nothing and count nothing twice when the one that counts is gone and the other one takes over", async () => {
    const { world, server, page: first } = await begin(), second = await world.open(), one = new Chat(server, "one", words(9000)), two = new Chat(server, "two", words(7000)), both = async (times: number) => { await one.work(times, 300, 500); await world.sleep(20); await two.work(times, 200, 700); };
    await world.play(() => both(3));
    crash(first);
    /* for a while nobody counts */
    await world.play(() => both(2));
    server.say("W srv  middleware_va: unauthorized: Invalid API Key");
    await world.pass(8);
    expect(counted(second).n).toBeLessThan(server.jobs.length);
    second.tell({ type: "set", writer: true });
    await world.play(() => both(2));
    await world.pass(8);
    expect(counted(second)).toEqual(sums(server.jobs));
    expect(mistakes(server, second)).toEqual([]);
    expect(events(second)).toEqual(["Wrong API key"]);
    /* and it has written it down, for whoever comes next */
    await world.close(first);
    await world.close(second);
    const later = await world.open();
    await world.pass(5);
    expect(counted(later)).toEqual(sums(server.jobs));
    expect(mistakes(server, later)).toEqual([]);
  });

  it.each([true, false])("count nothing twice and lose nothing when one is closed right after it has counted, before the other one has looked (its totals are written down: %s)", async (written) => {
    const { world, server, page: first } = await begin(), second = await world.open({ poll: 5000 }), chat = new Chat(server, "one", words(9000)), { env } = first.engine, { send } = env;
    await world.play(() => chat.work(3, 300, 500, 1));
    await world.pass(11);
    const before = counted(second).n;
    /* the page goes before it has written down what the engine tells it last: up to where it has counted it still did */
    if (!written) env.send = (m, arrays) => { if (m.type !== "save" || !m.key.startsWith("local-llama-hud-stats") || m.key.endsWith("|mark")) send(m, arrays); };
    void chat.say(300);
    while (counted(first).n < server.jobs.length) await world.pass(0.1);
    await world.pass(0.3);
    first.tell({ type: "flush" });
    crash(first);
    expect([before, counted(second).n]).toEqual([3, 3]);
    second.tell({ type: "set", writer: true });
    await world.pass(12);
    expect([counted(second), second.engine.rows.length, mistakes(server, second)]).toEqual([sums(server.jobs), 4, []]);
    await world.play(() => chat.say(300, 200));
    await world.pass(12);
    expect(counted(second)).toEqual(sums(server.jobs));
  });

  /** As the page does it: 1.5 s after the beginning of a pause it leaves the counting to others, and takes it up again as soon as it goes on. */
  const pause = async (world: World, page: Tab): Promise<void> => { page.tell({ type: "set", paused: true }); await world.pass(1.5); page.tell({ type: "set", writer: false }); };
  const goOn = async (world: World, page: Tab): Promise<void> => { page.tell({ type: "set", paused: false }); await world.pass(0.005); page.tell({ type: "set", writer: true }); };
  it.each([["with a log", false], ["without", true]])("count nothing twice when a paused one goes on after another one has counted, %s", async (_how, silent) => {
    const { world, server, page: first } = await begin({ silent }, { monitor: false }), chat = new Chat(server, "one", words(9000));
    await world.play(() => chat.work(3, 400, 900, 2));
    await world.pass(6);
    await pause(world, first);
    await world.pass(3);
    const second = await world.open();
    second.tell({ type: "set", writer: true });
    await world.pass(3);
    await world.play(() => chat.work(5, 300, 700, 2));
    await world.pass(6);
    await world.close(second);
    await goOn(world, first);
    await world.pass(8);
    await world.play(() => chat.work(2, 350, 700, 2));
    await world.pass(8);
    expect(counted(first)).toMatchObject({ n: 10, gen: 3 * 400 + 5 * 300 + 2 * 350 });
    expect(first.engine.rows.length).toBe(10);
  });
  it.each([["with a log", {}, false], ["without", { silent: true }, false], ["and it could not be read while the other one counted", {}, true]])("have every request once, in memory and stored, after one has taken over from the other: %s", async (_how, o, away) => {
    const { world, server, page: first } = await begin(o), chat = new Chat(server, "one", words(9000)), { local } = world;
    let hidden = false;
    world.server = { answer: (path, ...more) => (hidden && path === "/server.log" ? null : server.answer(path, ...more)) };
    await world.play(() => chat.work(3, 400, 900, 2));
    await world.pass(6);
    await pause(world, first);
    hidden = away;
    const second = await world.open({ poll: 700 });
    second.tell({ type: "set", writer: true });
    await world.pass(3);
    await world.play(() => chat.work(5, 300, 700, 2));
    await world.pass(6);
    await world.close(second);
    hidden = false;
    await goOn(world, first);
    await world.pass(8);
    /* and now with both of them looking on */
    const third = await world.open({ poll: 1300 });
    await world.play(() => chat.work(4, 350, 700, 2));
    await world.pass(8);
    crash(first);
    third.tell({ type: "set", writer: true });
    await world.play(() => chat.work(2, 250, 700, 2));
    await world.pass(8);
    expect(counted(third)).toMatchObject({ n: 14, gen: sums(server.jobs).gen });
    expect(third.engine.rows.length).toBe(14);
    await world.close(third);
    const later = await world.open();
    await world.pass(8);
    expect([later.engine.rows.length, later.engine.stats().all.n, local.size > 0]).toEqual([14, 14, true]);
  });
  it.each([[25, "with a log", false], [25, "without", true], [100, "with a log", false]])("count what has ended in a pause of %i s, if nobody else has, %s", async (seconds, _how, silent) => {
    const { world, server, page } = await begin({ silent }), chat = new Chat(server, "one", words(9000)), told: string[] = [];
    await world.play(() => chat.work(2, 400, 900, 2));
    await world.pass(6);
    page.onHear = (m) => { if (m.type === "note") told.push(m.note.why); };
    await pause(world, page);
    void chat.work(4, 500, 900, 1);
    await world.pass(seconds);
    await goOn(world, page);
    await world.pass(8);
    expect(counted(page).gen).toBe(sums(server.jobs).gen);
    /* of more than a minute it says how much that was */
    expect(told).toEqual(seconds > 60 ? ["paused"] : []);
  });
  it("leave the sensors as they are that another one has stored during a pause", async () => {
    const world = new World(), stage = new Stage(world), chat = new Chat(stage.server, "one", words(9000)), watts = (): boolean[] => [...world.stores.get("buckets")?.values() ?? []].map((x) => "hw_gpu_power" in (x.value as { s: object }).s);
    world.server = stage;
    const first = await world.open({ monitor: true, poll: 2000 });
    await world.pass(3);
    await pause(world, first);
    const second = await world.open({ monitor: true, poll: 2000 });
    second.tell({ type: "set", writer: true });
    await world.play(() => chat.work(30, 900, 700, 4));
    await world.pass(70);
    const before = watts();
    expect(before.length).toBeGreaterThan(3);
    await world.close(second);
    await goOn(world, first);
    await world.pass(20);
    expect(watts().slice(0, before.length)).toEqual(before);
    expect(watts().every(Boolean)).toBe(true);
  });
  it("write down the totals no later than up to where in the log they are counted: whoever goes on would not count the rest", async () => {
    const { world, server, page } = await begin(), chat = new Chat(server, "one", words(9000)), local = (key: string): string => world.local.get(`local-llama-hud-${key}|${SERVER}`) ?? "";
    void chat.work(12, 400, 900, 0.8);
    let ahead = 0;
    for (let k = 0; k < 1500; k++) {
      await world.pass(0.02);
      const at = (JSON.parse(local("log-mark") || "{\"pos\":0}") as { pos: number }).pos, { n } = (JSON.parse(local("stats") || "{\"all\":{\"n\":0}}") as { all: { n: number } }).all;
      if (at && n < page.engine.rows.length) ahead++;
    }
    expect([ahead, page.engine.rows.length > 5]).toEqual([0, true]);
  });
  it("lose and double nothing, whatever becomes of them: opened, closed, paused, dead", async () => {
    for (let seed = 1; seed <= 8; seed++) {
      const world = new World(), stage = new Stage(world, {}, seed), c = new Chance(seed * 104_729), tabs: { page: Tab; paused: boolean }[] = [], story: string[] = [];
      world.server = stage;
      let writer: Tab | null = null, on = true;
      /* the lock of the browser: the next one in the line gets it, and counts a second later */
      const free = (): void => { const next = tabs.find((x) => !x.paused); writer = next?.page ?? null; if (next) world.later(1000, () => { if (writer === next.page && !next.paused) next.page.tell({ type: "set", writer: true }); }); };
      const open = async (): Promise<void> => { const own = !writer, page = await world.open({ poll: c.one([500, 1000, 2000]) }); page.tell({ type: "set", writer: own }); tabs.push({ page, paused: false }); if (own) writer = page; };
      const leave = async (x: (typeof tabs)[number], dead: boolean): Promise<void> => { if (!dead) x.page.tell({ type: "flush" }); x.page.engine.env.send = () => { /* nobody hears it any more */ }; tabs.splice(tabs.indexOf(x), 1); if (writer === x.page) free(); await world.close(x.page); };
      await open();
      await world.pass(4);
      void (async () => {
        while (on) {
          await world.sleep(c.between(2, 14));
          const what = c.one(["open", "open", "close", "dead", "pause", "pause", "on"]), x = c.one(tabs);
          if (!on) return;
          story.push(what);
          if (what === "open") { if (tabs.length < 3) await open(); }
          else if (what === "pause") { if (!x.paused) { x.paused = true; x.page.tell({ type: "set", paused: true }); await world.sleep(1.5); if (tabs.includes(x)) { x.page.tell({ type: "set", writer: false }); if (writer === x.page) free(); } } }
          else if (what === "on") { if (x.paused) { x.paused = false; x.page.tell({ type: "set", paused: false }); if (!writer) { writer = x.page; await world.sleep(0.005); x.page.tell({ type: "set", writer: true }); } } }
          else if (tabs.length > 1) await leave(x, what === "dead");
        }
      })();
      await world.play(async () => { for (let k = 0; k < 4; k++) await Promise.all([0, 1].map((i) => new Chat(stage.server, `${k}${i}`, words(7000 + i * 1500)).work(c.whole(3, 9), c.whole(200, 600), 700, c.between(0.2, 2)))); });
      on = false;
      for (const x of tabs) if (x.paused) { x.paused = false; x.page.tell({ type: "set", paused: false }); }
      if (!writer) free();
      await world.pass(40);
      const { n, gen } = (JSON.parse(world.local.get("local-llama-hud-stats|" + SERVER)!) as { all: { n: number; gen: number } }).all;
      expect([n, gen], `seed ${seed}: ${story.join(", ")}`).toEqual([sums(stage.server.jobs).n, sums(stage.server.jobs).gen]);
      vi.unstubAllGlobals();
    }
  });

  it("forget the history together, and it does not come back; tasks and days stay", async () => {
    const { world, server, page: first } = await begin({}, { poll: 2000 }), second = await world.open({ poll: 2000 }), chat = new Chat(server, "one", words(9000));
    await world.play(() => chat.work(4, 1500, 500, 15));
    await world.pass(65);
    expect(first.engine.liveTable.size).toBeGreaterThan(5);
    expect(["requests", "buckets"].map((name) => world.stores.get(name)!.size > 0)).toEqual([true, true]);
    order(second, { do: "erase" });
    await world.pass(5);
    const before = sums(server.jobs), known = (page: Tab) => { const drawn = page.look({ period: 900 }).gen.curve.t.length, f = page.look({ period: 86_400 }); return [page.tables.requests!.all, f.map.all, f.lanes.length, f.gen.facts, drawn]; };
    for (const page of [first, second]) {
      expect(known(page)).toEqual([0, 0, 0, null, 0]);
      expect(page.tables.tasks!.tasks.map((t) => t.n)).toEqual([4]);
      expect(counted(page)).toEqual(before);
    }
    expect(["requests", "buckets"].map((name) => world.stores.get(name)!.size)).toEqual([0, 0]);
    await world.play(() => new Chat(server, "two", words(5000)).work(2, 300, 500));
    await world.pass(5);
    await world.close(second);
    await world.close(first);
    /* the log of the server still knows all six */
    const later = await world.open();
    await world.pass(5);
    for (const page of [first, second, later]) {
      expect(known(page).slice(0, 2)).toEqual([2, 2]);
      expect(counted(page)).toEqual(sums(server.jobs));
    }
  });
});

describe("what the browser keeps", () => {
  it("finds the totals again when the browser has lost them, and takes the newer ones if there are two", async () => {
    const { world, server, page } = await begin(), chat = new Chat(server, "one", words(9000));
    await world.play(() => chat.work(3, 300, 500));
    await world.close(page);
    const recent = world.stores.get("recent")!, old = new Map(recent);
    const next = await world.open();
    await world.pass(3);
    await world.play(() => chat.work(2, 300, 500));
    await world.pass(5);
    await world.close(next);
    const all = sums(server.jobs), kept = world.local.get(STATS)!, opened = async () => { const p = await world.open(); await world.pass(5); await world.close(p); return [counted(p), p.tables.tasks!.tasks.map((t) => t.n)]; };
    /* localStorage is gone, the database is not */
    world.local.delete(STATS);
    expect(await opened()).toEqual([all, [5]]);
    /* the copy is of a time when there were only three */
    world.local.set(STATS, kept);
    world.stores.set("recent", old);
    expect(await opened()).toEqual([all, [5]]);
  });

  it("goes on from the totals of the first version, and does not let them grow without end", async () => {
    const world = new World(), server = new Server(world), day = { n: 10, gen: 1000, genSec: 10, read: 500, readSec: 1, cached: 200, lostSec: 0, wh: 0 };
    world.server = server;
    /* it had no sum of all, and told apart what had run while nobody was watching */
    const old: Partial<Stats> = { days: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [dayKey(world.now - (i + 1) * DAY), day])), runs: Array.from({ length: 40 }, (_, i) => start(i + 1)), tasks: [], hours: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [hourKey(world.now - (i + 1) * HOUR), [100, 50, 20, 1, 0]])), away: [{ from: world.now - 3 * MINUTE, to: world.now - 2 * MINUTE, gen: 5000, genSec: 50, read: 100, readSec: 1, cached: 50 }] };
    world.local.set(STATS, JSON.stringify(old));
    const page = await world.open();
    await world.pass(3);
    await world.play(() => new Chat(server, "one", words(2500)).say(400));
    await world.pass(5);
    const { tokens } = page.look().kpis, stored = JSON.parse(world.local.get(STATS)!) as Stats;
    /* 100 days of 1700 tokens, and one request of 3000 and 400 */
    expect([tokens.all, tokens.allGen, tokens.allRead, tokens.allCached, page.live.total]).toEqual([173_400, 100_400, 53_000, 20_000, 173_400]);
    expect([tokens.since, tokens.today, tokens.days.slice(-3)]).toEqual([dayKey(world.now - 100 * DAY), 3400, [1700, 1700, 3400]]);
    expect([tokens.gen, tokens.read, tokens.cached]).toEqual([5400, 3100, 50]);
    expect(Object.keys(stored.days).sort()).toEqual(Array.from({ length: 90 }, (_, i) => dayKey(world.now - (89 - i) * DAY)));
    expect(stored.all.n).toBe(1001);
    /* the hours of eight days, and thirty starts of the server: the last of them is the one of now */
    expect(Object.keys(stored.hours).sort()).toEqual(Array.from({ length: 192 }, (_, i) => hourKey(world.now - (191 - i) * HOUR)));
    expect([stored.runs.length, stored.runs.at(-1)!.n]).toEqual([30, 1]);
  });

  it.each(["is refused", "throws an error"])("goes on without a database, if that %s", async (how) => {
    const world = new World(), server = new Server(world), chat = new Chat(server, "one", words(9000));
    world.server = server;
    vi.stubGlobal("indexedDB", { open: () => {
      if (how === "throws an error") throw new Error("not in this window");
      const request: { onerror?: () => void } = {};
      world.later(1, () => request.onerror?.());
      return request;
    } });
    const page = await world.open({ poll: 2000 });
    await world.pass(3);
    await world.play(() => chat.work(5, 300, 500, 20));
    await world.pass(65);
    const f = page.look({ period: 86_400 });
    expect([page.tables.requests!.all, f.gen.facts!.n, Math.round(f.gen.facts!.avg)]).toEqual([5, 5, 200]);
    await world.close(page);
    /* the totals are in localStorage: what the log tells once more is not counted again */
    const again = await world.open();
    await world.pass(5);
    await world.play(() => chat.say(300, 500));
    await world.pass(5);
    expect(counted(again)).toEqual(sums(server.jobs));
  });

  it("says the same about every part of a long period as about that part alone, also where the page had no connection", async () => {
    const world = new World(), stage = new Stage(world), chat = new Chat(stage.server, "one", words(9000)), work = async (times: number, perStep = 2.3) => { for (let k = 0; k < times; k++) await chat.say(600 + 100 * (k % 7), 300, 16, { perStep: perStep + (k % 5) * 0.4 }); };
    /* what cannot be reached: nothing, everything, or only the server and not its sensors */
    let away: "" | "all" | "server" = "";
    world.server = { answer: (path, ...more) => (away === "all" || (away === "server" && path !== "/data.json") ? null : stage.answer(path, ...more)) };
    const page = await world.open({ poll: 5000, monitor: true });
    await world.pass(3);
    await world.play(() => work(15));
    /* the fastest and the slowest of all: they come to be known when the minutes after them have been written down already */
    away = "all";
    await world.play(async () => { await work(30, 3); await work(1, 1); await work(5); });
    away = "server";
    await world.play(() => work(10));
    away = "";
    /* and the very last one is the fastest: its minute is not over yet */
    await world.play(async () => { await work(10); await chat.say(900, 300, 0, { perStep: 6 }); });
    await world.pass(6);
    const f = page.look({ period: 43_200, stage: 2400, big: { id: "hw_gpu_load", width: 2400 } }), { t, v, hi, lo } = f.gen.curve, parts: number[][] = [], alone: number[][] = [], load = (q: Frame) => q.sensors![0]!.facts!;
    /* every part is a step: two points of the same height */
    for (let i = 0; i < t.length; i += Number.isNaN(v[i]!) ? 1 : 2) if (!Number.isNaN(v[i]!)) {
      const { facts } = page.look({ range: { from: f.from + t[i]!, to: Math.min(world.now, f.from + t[i + 1]!) - 1 } }).gen;
      parts.push([v[i]!, hi![i]!, lo![i]!]);
      alone.push([facts!.avg, facts!.hi, facts!.lo]);
    }
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts).toEqual(alone.map((p) => p.map((n) => expect.closeTo(n, 1))));
    expect([f.gen.facts!.hi, f.gen.facts!.lo]).toEqual([Math.max(...parts.map((p) => p[1]!)), Math.min(...parts.map((p) => p[2]!))].map((n) => expect.closeTo(n, 1)));
    expect(counted(page)).toEqual(sums(stage.server.jobs));
    /* the sensors of those minutes are still there, in their order and with one hole */
    const { curve } = f.big!, times = [...curve.t], all = load(page.look({ range: null, period: 10_800 }));
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    expect([...curve.v].filter(Number.isNaN).length).toBe(1);
    expect([load(f).hi, load(f).lo]).toEqual([expect.closeTo(all.hi, 1), expect.closeTo(all.lo, 1)]);
    expect(load(f).avg / all.avg).toBeCloseTo(1, 1);
  });

  it("keeps the names that somebody has given when newer rules sort old requests anew, and finds the small ones among them", async () => {
    const { world, server, page } = await begin(), main = new Chat(server, "main", words(12_000)), crew = new Chat(server, "agent", words(8000), 600, main);
    await world.play(async () => { await main.work(2, 500, 1500); await crew.work(5, 250, 2500); await main.say(600, 1500); await server.ask(null, words(600), 20); });
    await world.pass(5);
    order(page, { do: "rename", id: page.tables.tasks!.tasks[0]!.id, name: "Invoices" });
    await world.close(page);
    /* it was sorted by the rules of long ago, and those knew nothing of small ones */
    const old = JSON.parse(world.local.get(STATS)!) as Stats;
    world.local.set(STATS, JSON.stringify({ ...old, chained: 2 }));
    for (const { value } of world.stores.get("requests")!.values()) delete (value as Row).side;
    const next = await world.open();
    await world.pass(5);
    expect(mistakes(server, next)).toEqual([]);
    expect(next.tables.tasks!.tasks.map((t) => [t.name, t.team.map((q) => `${q.who.name} ${q.n}`)])).toEqual([["Invoices", ["Invoices 3", "Agent 1 5"]]]);
  });

  it("lets go of what is older than sixty days, in the picture and in the database", async () => {
    const world = new World(), stored = Array.from({ length: 300 }, (_, i) => request(world.now - 60 * DAY + (i - 40) * 2000 + (i < 40 ? -MINUTE : MINUTE)));
    store(world, "requests", stored);
    const page = await world.open({ poll: 5000 }), left = () => page.look({ period: 60 * 86_400 }).map.all;
    await world.pass(1);
    expect(left()).toBe(260);
    expect(world.stores.get("requests")!.size).toBe(260);
    await world.pass(11 * 60);
    expect(left()).toBe(0);
    /* in memory they go many at once */
    expect(page.engine.rows.length).toBeLessThan(200);
  });
});

/** Why a request was slow, as it stands in the history. */
const SLOW = { other: "another program uses the GPU (55%)", heat: "GPU slowed down by heat (83 °C, 2,070 instead of 2,610 MHz)", spill: "2.1 GB of GPU memory spilled into RAM" };
describe("advice", () => {
  const lost = (why: string | undefined, sec: number, at?: number) => ({ lost: { tok: 30_000, sec, ...(why === undefined ? {} : { why }), ...(at ? { at } : {}) } }) as Partial<Row>;
  const slow = (now: number, n: number, why: string): Row[] => requests(now, n, 60, () => ({ slow: { usual: 200, why } }));
  /** Guessed tokens: in how many of 100 steps the first, the second… of them was kept. */
  const guesses = (now: number, steps: number, ...kept: number[]): Row[] => requests(now, 10, 5, () => ({ steps: steps / 10, pos: kept.map((v) => v * steps / 1000) }));
  /** Some from the days before and some from the last one, each step as long as the size of the context wants it. The last day is slower by `drag`. */
  const paces = (now: number, late: number, drag: number): Row[] => [...requests(now, 45, 30 * 60, () => ({})), ...requests(now, late, 10, () => ({}))].map((x, i) => { const ctx = 10_000 + (i * 7919) % 60_000; return { ...x, ctx, tps: 1000 / (5 + ctx / 10_000) / (x.t > now - DAY ? drag : 1) }; });
  const minutes = (now: number, n: number, most: number): Bucket[] => Array.from({ length: n }, (_, i) => ({ t: (Math.floor(now / MINUTE) - 40 * 60 + i) * MINUTE, w: MINUTE, s: { hw_vram: [22, i === 300 ? most : 24, 20, 1] } }));
  const full = (now: number, ...days: number[]): Partial<LogEvent>[] => days.map((d) => ({ t: now - d * DAY, end: now - d * DAY, kind: d % 2 ? "cut" : "full", level: "bad", label: "Context full", text: "" }));

  /* what calls for it, what it says then, and what is just not enough */
  type Case = [id: string, when: string, says: RegExp, enough: (now: number) => Past, less: (now: number) => Past];
  it.each<Case>([
    ["context_shared", "requests were paused three times, not twice", /^3 times since the server start.*4 slots share 100k tokens, the largest conversation alone holds 61k.*40k tokens were read again/,
      (now) => ({ counters: { kv_preemptions_total: 3, kv_preempted_tokens_total: 40_000 }, rows: requests(now, 3, 5, () => ({ ctx: 61_000 })) }), () => ({ counters: { kv_preemptions_total: 2, kv_preempted_tokens_total: 49_000 } })],
    ["context_shared", "50,000 tokens were read again after a single pause, not 49,000", /^once since the server start/, () => ({ counters: { kv_preemptions_total: 1, kv_preempted_tokens_total: 50_000 } }), () => ({ counters: { kv_preemptions_total: 1, kv_preempted_tokens_total: 49_000 } })],
    ["cache_others", "two minutes went into texts that others had pushed out, not less", /^2m 03s in 7 days.*3 requests had to read 90k tokens again.*--cache-ram/, (now) => ({ rows: requests(now, 3, 60, () => lost("gone", 41)) }), (now) => ({ rows: requests(now, 3, 60, () => lost("gone", 39)) })],
    ["cache_changed", "the client changes its texts, and has done it more than twice", /mostly after about 12k tokens/, (now) => ({ rows: requests(now, 5, 60, (i) => lost(i ? "changed" : "gone", 41, i ? 12_000 : 0)) }), (now) => ({ rows: requests(now, 2, 60, () => lost("changed", 90, 12_000)) })],
    ["cache_point", "there was no saved point close enough, in the last seven days", /--ctx-checkpoints 64/, (now) => ({ rows: requests(now, 5, 60, (i) => lost(i ? "point" : "gone", 41)) }), (now) => ({ rows: requests(now, 5, 8 * 24 * 60, () => lost("point", 41)) })],
    ["cache_prefix", "there are several causes, with the settings of now and not with older ones", /read again from the start/, (now) => ({ rows: requests(now, 6, 60, (i) => lost(["gone", "point", "changed"][i % 3], 41)) }), (now) => ({ rows: requests(now, 6, 60, () => ({ ...lost("gone", 41), run: 0 })) })],
    ["cache_others", "another chat had run in between, where no cause was stored yet", /another conversation had run in between/, (now) => ({ rows: requests(now, 9, 60, (i) => (i % 2 ? { conv: 2 } : lost(undefined, 41))) }), (now) => ({ rows: requests(now, 9, 60, () => ({ ...lost(undefined, 41), paused: 30_000 })) })],
    ["cache_others", "most texts were pushed out; where the client changes its own answers no option of the server helps", /--cache-ram/, (now) => ({ rows: requests(now, 9, 60, (i) => lost(i % 3 ? "gone" : "answer", 41)) }), (now) => ({ rows: requests(now, 9, 60, (i) => lost(i % 3 ? "answer" : "gone", 41)) })],
    ["draft_longer", "the only guess nearly always fits, in 3,000 steps", /^token 1 kept in 90%.*--spec-draft-n-max 2 /, (now) => ({ rows: guesses(now, 3000, 90) }), (now) => ({ rows: guesses(now, 2990, 90) })],
    ["draft_longer", "the last of two guesses fits often enough for a third", /^token 2 kept in 88%.*--spec-draft-n-max 3 /, (now) => ({ rows: guesses(now, 5000, 92, 88) }), (now) => ({ rows: guesses(now, 5000, 80, 60) })],
    ["draft_shorter", "the last guess hardly ever fits", /^token 3 kept in 12%.*--spec-draft-n-max 2 /, (now) => ({ rows: guesses(now, 5000, 70, 40, 12) }), (now) => ({ rows: guesses(now, 5000, 70, 40, 27) })],
    ["draft_shorter", "a model guesses too far ahead; guesses from the text itself cost nothing", /^token 3 kept/, (now) => ({ rows: guesses(now, 5000, 70, 40, 12), spec: "draft-mtp" }), (now) => ({ rows: guesses(now, 5000, 70, 40, 12), spec: "ngram-mod" })],
    ["ctx_full", "a chat came to the end of the context within seven days", /^2× in 7 days.*2 times in 7 days.*100,000 tokens/, (now) => ({ events: full(now, 1, 6) }), (now) => ({ events: full(now, 8, 9) })],
    ["slower", "the last day was a tenth slower than those before, at the same sizes", /^−9%.*9% fewer steps per second/, (now) => ({ rows: paces(now, 60, 1.1) }), (now) => ({ rows: paces(now, 60, 1.04) })],
    ["slower", "there were fifteen requests that tell it, not fourteen", /^−9%/, (now) => ({ rows: paces(now, 15, 1.1) }), (now) => ({ rows: paces(now, 14, 1.1) })],
    ["sleeping", "the model is unloaded", /^asleep/, () => ({ asleep: true }), () => ({})],
    ["slow_other", "another program has slowed down five requests, not four", /^5 requests.*Close what draws/, (now) => ({ monitor: true, rows: slow(now, 5, SLOW.other) }), (now) => ({ monitor: true, rows: slow(now, 4, SLOW.other) })],
    ["slow_heat", "heat has slowed down three requests, not two", /^3 requests.*above 80 °C/, (now) => ({ monitor: true, rows: slow(now, 3, SLOW.heat) }), (now) => ({ monitor: true, rows: slow(now, 2, SLOW.heat) })],
    ["vram_spill", "the model had no room on the card, and the address names a monitor", /^3 requests.*Lower --ctx-size/, (now) => ({ monitor: true, rows: slow(now, 3, SLOW.spill) }), (now) => ({ rows: slow(now, 9, SLOW.spill) })],
    ["vram_free", "2.5 GB of the card were never used in more than ten hours", /^3\.0 GB.*At least 3\.0 GB/, (now) => ({ monitor: true, minutes: minutes(now, 700, 29) }), (now) => ({ monitor: true, minutes: minutes(now, 700, 29.6) })],
  ])("%s: %s", async (id, _when, says, enough, less) => {
    const given = async (past: (now: number) => Past): Promise<AdviceRow[]> => (await openAfter(past)).page.tables.advice!.list, [first, ...more] = await given(enough);
    expect([first?.id, more]).toEqual([id, []]);
    expect([first!.value, first!.title, first!.text, first!.todo].join(" ")).toMatch(says);
    expect((await given(less)).map((a) => a.id)).toEqual([]);
  });

  it("more slots: when requests have waited for two minutes, and as long as they wait", async () => {
    for (const [tokens, ids] of [[17_000, []], [50_000, ["deferred"]]] as const) {
      const { world, server, page } = await begin({ slots: 2 }, { poll: 2000 }), given = () => page.tables.advice!.list;
      for (const name of ["a", "b", "c", "d"]) void new Chat(server, name, words(3000)).say(tokens);
      /* the first two are nearly done */
      await world.pass(tokens / 200 - 5);
      expect(page.live.waiting).toBe(2);
      expect(given().map((a) => a.id)).toEqual(ids);
      if (ids.length) expect(given()[0]).toMatchObject({ value: "2 waiting", level: "warn", todo: expect.stringContaining("Raise --parallel to 3 (now 2)") });
      await world.pass(75);
      expect(given()).toEqual([]);
    }
  });

  it("that is hidden stays away for thirty days", async () => {
    const { world, page } = await openAfter(() => ({ asleep: true })), given = (p: Tab) => p.tables.advice!.list.map((a) => a.id);
    expect(given(page)).toEqual(["sleeping"]);
    order(page, { do: "hideAdvice", id: "sleeping" });
    await world.pass(1);
    expect(given(page)).toEqual([]);
    for (const [days, ids] of [[29, []], [31, ["sleeping"]]] as const) {
      const next = daysLater(world, days);
      next.server = idle({ asleep: true });
      const later = await next.open({ poll: 5000 });
      await next.pass(70);
      expect(given(later), `after ${days} days`).toEqual(ids);
    }
  });
});

describe("more than the shared context can hold", () => {
  it("is answered with limits that fit together, with room for every answer, and that use most of it", () => {
    for (const ctx of [131_072, 200_000, 262_144, 409_600, 1_048_576]) for (const agents of [0, 1, 2, 3, 4, 6, 8]) for (const chats of agents ? [agents + 1] : [2, 3, 4]) {
      Object.assign(crowd, { ctx, agents, list: Array.from({ length: chats }, (_, no) => ({ id: no, name: "", no, size: 0 })) });
      const { each, main } = crowdLimits(), taken = ((main === null ? chats * each : agents * each + main) + chats * Math.min(8000, ctx * 0.02)) / ctx, what = `${chats} chats, ${agents} of them agents, in ${ctx}`;
      expect(taken, what).toBeLessThanOrEqual(1);
      expect(taken, what).toBeGreaterThan(0.65);
      /* the main chat does not take it all */
      if (agents) expect(each, what).toBeGreaterThanOrEqual(Math.min(80_000, ctx * 0.3 / agents));
    }
  });
  it("names who is in it with their sizes, while it happens and for three minutes after", async () => {
    const world = new World(), stage = new Stage(world, { context: 131_072, slots: 6 }), { server } = stage, seen: { need: number; truth: number; names: string[]; now: boolean }[] = [];
    world.server = stage;
    const page = await world.open();
    page.onHear = (m) => {
      if (m.type !== "live" || !m.crowd) return;
      const { list, sizes, need, now } = m.crowd;
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(need);
      seen.push({ need, truth: server.slots.reduce((n, s) => n + (s.job ? size(s.job.text) + server.shareOf(s.job.who!) * s.job.gen : 0), 0), names: list.map((p) => p.name), now });
    };
    await world.pass(3);
    await world.play(async () => {
      const main = new Chat(server, "main", words(38_000));
      await main.say(600, 0, 0.5);
      await Promise.all([main.say(2500, 1000), ...[1, 2, 3, 4, 5].map(async (i) => { await world.sleep(i * 0.2); await new Chat(server, "agent " + i, words(33_000), 300, main).say(600 + 300 * i); })]);
    });
    const ended = world.now;
    expect(server.jobs.filter((j) => j.waited > 0).length).toBeGreaterThan(1);
    expect(seen.length).toBeGreaterThan(5);
    /* more than there is, and as much as they have asked for */
    const most = seen.reduce((a, b) => (b.need > a.need ? b : a));
    expect(most.need).toBeGreaterThan(server.context);
    expect(most.need / Math.max(...seen.map((q) => q.truth))).toBeCloseTo(1, 1);
    expect(most.names).toEqual(["Main", "Agent 1", "Agent 2", "Agent 3", "Agent 4", "Agent 5"]);
    expect(seen.at(-1)!.truth).toBeLessThan(most.need * 0.8);
    page.tell({ type: "set", poll: 5000 });
    await world.pass(60);
    expect(page.live.crowd).toMatchObject({ now: false, ctx: server.context, agents: 5, need: most.need });
    await world.pass(180);
    expect([page.live.crowd, world.now - ended > 200_000]).toEqual([null, true]);
  });
});

describe("what is wrong, in words", () => {
  const said = (page: Tab): object => { const { level, label, sub, soft } = page.live.health; return { level, label, sub, soft }; }, NOTHING = { level: "", label: "", sub: "", soft: "" };
  it.each<[what: string, line: "silent" | "refused", load: number | null, disk: number, running: boolean, label: string, level: string]>([
    ["reads its model from the disk", "silent", 2, 2500, false, "Loading model", "warn"], ["is busy", "silent", 95, 0, true, "Busy", "warn"], ["hangs with a request", "silent", 2, 0, true, "Looks stuck", "bad"],
    ["hangs with nothing to do", "silent", 2, 0, false, "Not answering", "bad"], ["is closed", "refused", 2, 0, false, "Server is off", "bad"], ["is out of reach together with its sensors", "refused", null, 0, false, "No connection", "bad"],
  ])("tells that a server %s", async (_what, line, load, disk, running, label, level) => {
    const world = new World(), stage = new Stage(world);
    world.server = { answer: (path, ...more) => (path === "/data.json" ? load === null ? null : sensors(load, disk) : stage.answer(path, ...more)) };
    const page = await world.open({ monitor: true });
    if (running) void new Chat(stage.server, "one", words(3000)).say(20_000);
    await world.pass(12);
    expect(said(page)).toEqual(NOTHING);
    const since = clock(world.now);
    stage.line = line;
    /* who refuses the call is off; of one that takes it and says nothing nobody knows for some seconds */
    await world.pass(line === "refused" ? 7 : 20);
    expect(page.live.health).toMatchObject({ label, level });
    expect(page.live.health.sub).toMatch(level === "bad" && !running ? since.slice(0, -1) : /^no answer for 1\ds, GPU (idle|95%)$/);
    stage.line = "open";
    await world.pass(5);
    expect(said(page)).toEqual(NOTHING);
  });

  it.each<[what: string, load: number | null, warns: number, stuck: number]>([["nobody sees the graphics card", null, 30, 60], ["it has nothing to do", 2, 20, 20], ["it is busy with something", 60, 30, 180]])("waits for an answer that does not go on, longer or shorter: %s", async (_what, load, warns, stuck) => {
    const world = new World(), stage = new Stage(world), changes: [after: number, label: string][] = [];
    world.server = { answer: (path, ...more) => (path === "/data.json" ? sensors(load ?? 0) : stage.answer(path, ...more)) };
    const page = await world.open({ monitor: load !== null, poll: 2000 });
    await world.pass(5);
    void new Chat(stage.server, "one", words(3000)).say(3000, 0, 0, { hangs: true });
    const [job] = stage.server.jobs, hangs = () => (world.now - stage.server.began - job!.from - job!.hangs) / 1000;
    page.onHear = (m) => { if (m.type === "live" && m.health.label !== (changes.at(-1)?.[1] ?? "")) changes.push([Math.round(hangs()), m.health.label]); };
    await world.pass(200);
    /* the time of an answer that is slower than usual here and there counts too */
    const [first, last] = [changes[0]!, changes.at(-1)!];
    expect([first[1], last[1]]).toEqual([warns < stuck ? "No new tokens" : "Looks stuck", "Looks stuck"]);
    expect(first[0]).toBeGreaterThanOrEqual(warns);
    expect(first[0]).toBeLessThan(warns + 6);
    expect(last[0]).toBeGreaterThanOrEqual(stuck);
    expect(last[0]).toBeLessThan(stuck + 6);
    expect(page.live.health.more).toContain("Cancel the request in the client");
  });

  it("says what is going on, since when, and when the client usually comes back", async () => {
    const world = new World(), stage = new Stage(world), { server } = stage, main = new Chat(server, "main", words(9000)), kinds = new Set<string>(), wrong: string[] = [];
    world.server = stage;
    const page = await world.open({ monitor: true });
    /** Whether a line about what the server does is true at this moment. */
    const right = (line: string): boolean => {
      const on = server.slots.flatMap((q) => q.job ?? []), [job] = on, seconds = (from: number) => (world.now - server.began - from) / 1000;
      let m: RegExpExecArray | null;
      if ((m = /^(?:~\d+%, .* left · )?([\d,]+) tokens( read)? in (\d+)s$/.exec(line))) {
        kinds.add(m[2] ? "reads" : "writes");
        /* the slots as the server tells them now: some milliseconds after the page has asked */
        const slot = (JSON.parse(server.answer("/slots", "GET").body) as { n_prompt_tokens_processed: number; next_token: { n_decoded: number }[] }[])[job?.slot.id ?? 0]!, tokens = m[2] ? slot.n_prompt_tokens_processed : slot.next_token[0]!.n_decoded;
        return on.length === 1 && Math.abs(Number(m[1]!.replace(",", "")) - tokens) < 60 && Math.abs(Number(m[3]) - seconds(job!.from)) < 1.6;
      }
      if ((m = /^last request (?:(\d+)m )?(\d+)s ago(, client usually returns in 2\.0s)?$/.exec(line))) {
        kinds.add(m[3] ? "comes back" : "rests");
        const ago = Number(m[1] ?? 0) * 60 + Number(m[2]);
        return !on.length && Math.abs(ago - seconds(Math.max(...server.jobs.map((j) => j.to)))) < 1.6 && !!m[3] === ago > 20;
      }
      if ((m = /^GPU (\d+)% busy with something else$/.exec(line))) {
        kinds.add("somebody else");
        /* the average of a minute: it rises for a while */
        return !on.length && stage.computer.other === 60 && Number(m[1]) >= 25 && Number(m[1]) < 66;
      }
      kinds.add("together");
      return line === "2 of 4 slots" && on.length === 2;
    };
    /* with the first lines of its log the page gets to know when the server was started */
    await world.play(() => main.say(400, 0, 6));
    page.onHear = (m) => { if (m.type === "live" && m.activity && !right(m.activity)) wrong.push(`${((world.now - server.began) / 1000).toFixed(1)} s: ${m.activity}`); };
    await world.play(async () => { await main.say(400, 40_000, 2); await main.work(4, 400, 1500, 2); await Promise.all([main.say(1400, 1500), new Chat(server, "b", words(5000)).say(1800)]); });
    await world.pass(40);
    stage.computer.other = 60;
    await world.pass(75);
    expect(wrong).toEqual([]);
    expect([...kinds].sort()).toEqual(["comes back", "reads", "rests", "somebody else", "together", "writes"]);
  });

  it("tells a request that was refused from a chat that does not fit any more, and says so while others go on", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), small = new Chat(server, "small", words(10_000)), large = new Chat(server, "large", words(20_000), 50_000);
    /* somebody puts a whole book into a chat that has only begun, and takes it out again */
    await world.play(async () => { await small.say(300, 0, 5); await small.say(300, 95_000, 0); });
    await world.pass(20);
    expect(said(page)).toEqual({ level: "warn", label: "Request refused", sub: expect.stringMatching(/^(19|20)s ago$/), soft: "" });
    small.text = small.text.slice(0, -1);
    await world.play(() => small.say(300, 500, 60));
    expect(said(page)).toEqual(NOTHING);
    /* it is no news either once somebody else has got an answer */
    await world.play(async () => { await small.say(300, 95_000, 5); await new Chat(server, "other", words(9000)).say(300, 0, 5); });
    expect([page.tables.tasks!.tasks.map((v) => v.state), said(page)]).toEqual([["", "refused"], NOTHING]);
    await world.pass(60);
    await world.play(async () => { await large.work(3, 300, 700, 5); await large.say(300, 40_000, 0); });
    await world.pass(30);
    expect(said(page)).toEqual({ level: "bad", label: "Context full", sub: expect.stringMatching(/^request refused (29|30)s ago$/), soft: "" });
    expect(page.live.health.more).toContain(`it had ${whole(70_000 + 3 * (300 + 700) - 1)} of 100,000 tokens before`);
    expect(page.tables.tasks!.tasks.map((t) => t.state)).toEqual(["full", "", "refused"]);
    void new Chat(server, "third", words(3000)).say(4000);
    await world.pass(10);
    expect(said(page)).toEqual({ ...NOTHING, soft: "context full" });
  });

  it("says how full the context is and for how many more requests it lasts, and later why nothing goes on", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), chat = new Chat(server, "one", words(74_500)), told: [says: number, is: number, more: string][] = [];
    page.onHear = (m) => { if (m.type === "live" && m.health.soft) told.push([Number(/\d+/.exec(m.health.soft)![0]), server.held() / 1000, m.health.more]); };
    /* three thousand tokens more with every request */
    await world.play(() => chat.work(7, 1000, 2000, 2));
    expect(told.length).toBeGreaterThan(8);
    expect(told.filter(([says, is]) => says < 90 || Math.abs(says - is) > 1)).toEqual([]);
    expect([...new Set(told.map(([says, , more]) => (says < 94 ? "at first" : "at last") + /, (.*?)\./.exec(more)![0]))]).toEqual(["at first, ~2 requests left.", "at last, ~1 request left."]);
    await world.pass(70);
    expect(said(page)).toEqual({ level: "warn", label: "Idle, context 96% full", sub: expect.stringMatching(/^no requests for 1m 1[12]s$/), soft: "" });
    /* after an hour it is no news any more */
    page.tell({ type: "set", poll: 20_000 });
    await world.pass(HOUR / 1000);
    expect(page.live.health.label).toBe("");
  });
});

describe("why a request was slow", () => {
  const NOW = 1_900_000_000_000, hw = (more: Partial<Sensors> = {}): Sensors => ({ load: 97, power: 410, temp: 65, vram: 29, shared: 0.4, clock: 2610, wh: 0.2, ...more });
  /** 200 tokens per second, two and a half with every step. */
  const usual = (n: number, more: Partial<Row> = {}): Row[] => Array.from({ length: n }, (_, i) => request(NOW - (n - i) * MINUTE, { tps: 200, acc: 180, draft: 60, hw: hw(), ...more }));
  const slow: Candidate = { gen: 300, draft: 60, acc: 180, ctx: 20_299, run: 1, tps: 110, t: NOW, from: NOW - 4000, hw: hw(), many: 1 };
  afterEach(() => { hwTable.clear(); env.params.monitor = null; });

  it.each<[what: string, is: Partial<Candidate>, why: string]>([
    ["nothing is known", {}, ""], ["it was not alone", { many: 3 }, "3 requests at the same time"], ["memory", { hw: hw({ shared: 2.5 }) }, SLOW.spill], ["heat", { hw: hw({ clock: 2070, temp: 83 }) }, SLOW.heat],
    ["a lower clock without heat", { hw: hw({ clock: 2070, temp: 61 }) }, "GPU clock is lower (2,070 instead of 2,610 MHz)"],
    /* as many steps in a second as ever, and fewer tokens with each of them */
    ["the text", { acc: 30, tps: 90 }, "the text is harder to guess (1.1 instead of 2.5 tokens per step)"], ["the guesses, and slower steps", { acc: 100, draft: 33, tps: 100 }, "fewer guessed tokens fit (33% instead of 60%)"],
    ["more than one thing: the first two", { many: 2, hw: hw({ shared: 2.5, clock: 2070, temp: 83 }) }, SLOW.spill + "; 2 requests at the same time"],
  ])("is said: %s", (_what, is, why) => { setRows(usual(12)); expect(whySlow({ ...slow, ...is })).toEqual({ usual: 200, why }); });
  it("is said: another program, if the card was busy before the request as well", () => {
    setRows(usual(12));
    for (let t = NOW - 30_000; t <= NOW; t += 1000) keepReading(t, SENSORS.map((s) => (s.id === "hw_gpu_load" ? (t < slow.from ? 55 : 99) : null)));
    expect(whySlow(slow)).toEqual({ usual: 200, why: SLOW.other });
  });
  it("is not said of one that is only a little slower, or of which nobody knows how fast it should be", () => {
    setRows(usual(12));
    expect(whySlow({ ...slow, tps: 141 })).toBeNull();
    for (const others of [usual(4), usual(12, { ctx: 40_000 }), usual(12, { run: 2 }), usual(12, { par: 2 }), usual(12, { gen: 40 })]) { setRows(others); expect(whySlow(slow)).toBeNull(); }
  });
  it("names the graphics card only where the address names a monitor", () => {
    const told = (why: string) => slowText(110, { usual: 200, why });
    expect([told(SLOW.heat), told("2 requests at the same time; " + SLOW.other)]).toEqual(["110 instead of ~200 tok/s, cause not visible here", "110 instead of ~200 tok/s: 2 requests at the same time"]);
    env.params.monitor = "http://monitor";
    expect(told(SLOW.heat)).toBe("110 instead of ~200 tok/s: " + SLOW.heat);
  });
});

describe("one start of the server against another", () => {
  /** So many requests that had the card for themselves, at 100 tokens per second in a small context and half as fast in a large one. */
  const ran = (run: number, faster: number, small: number, large: number, more: Partial<Row> = {}): Row[] => [...Array.from({ length: small }, () => ({ ctx: 10_000, tps: 100 * faster })), ...Array.from({ length: large }, () => ({ ctx: 100_000, tps: 50 * faster }))].map((x, i) => request(run * 1e6 + i, { run, ...x, ...more }));
  const compare = (...rows: Row[][]) => { stats.runs = rows.map((_r, i) => start(i + 1)); rows.flat().forEach(countSettings); return settingTable()[0]!; };

  it("compares their speed only where their contexts were of a similar size", () => {
    /* a tenth faster, but mostly with large contexts: on average it is slower */
    const now = compare(ran(1, 1, 9, 3), ran(2, 1.1, 3, 9)), before = settingTable()[1]!;
    expect(now.tps).toBeLessThan(before.tps);
    expect([now.change, now.stepChange]).toEqual([expect.closeTo(10, 5), expect.closeTo(10, 1)]);
    expect([before.change, before.first, now.first, now.n]).toEqual([null, true, false, 12]);
    /* two are too few to say anything, and so are those of another size */
    expect([compare(ran(1, 1, 9, 0), ran(2, 1.1, 2, 0)).change, compare(ran(1, 1, 9, 0), ran(2, 1.1, 0, 9)).change]).toEqual([null, null]);
  });
  it("takes the speed from those that ran alone, and from all if there were none", () => {
    const beside = ran(1, 0.6, 5, 0, { par: 3 });
    expect(compare([...ran(1, 1, 4, 0), ...beside])).toMatchObject({ aloneN: 4, tps: expect.closeTo(100, 3), n: 9 });
    expect(settingTable()[0]!.mean).toBeCloseTo(9 * 300 / (4 * 3 + 5 * 5), 3);
    expect(compare(beside)).toMatchObject({ aloneN: 0, tps: expect.closeTo(60, 3), change: null });
  });
  it("says in words what was different", () => {
    const texts = (...cfgs: Partial<Settings>[]) => { stats.runs = cfgs.map((c, i) => start(i + 1, c)); return settingTable().map((r) => r.text).reverse().slice(1); };
    const args = { "ctx-size": "131072", parallel: "4", "flash-attn": "on", model: "C:\\llm\\models\\big.gguf", "cache-type-k": "q8_0" };
    /* with both start files every option counts */
    expect(texts({ args }, { args: { "ctx-size": "262144", parallel: "4", model: "D:\\small.gguf", mlock: "on", "ubatch-size": "1024" } }, { args: { ...args, "flash-attn": "off" } })).toEqual(["context 131k → 262k, − flash attn, model big → small, − K cache q8_0, + mlock, + ubatch 1024", expect.stringContaining("+ flash attn off")]);
    /* else what the server tells about itself */
    expect(texts({ build: "b1" }, { build: "b2", ctx: 200_000 }, { build: "b2", ctx: 200_000, slots: 8, model: "other" }, { build: "b2", ctx: 200_000, slots: 8, model: "other" })).toEqual(["context 100k → 200k, build b1 → b2", "model made-up → other, slots 4 → 8", "restarted, no visible change"]);
    expect(texts({ args }, { args })).toEqual(["restarted with the same settings"]);
  });
});

describe("a start file", () => {
  it("is read with its variables, and without what is nobody's business", () => {
    const old = "llama-server.exe " + "-np 77 --threads 99 --no-mmap ".repeat(20), file = ["@echo off", "rem " + old, ":: " + old, "@REM " + old, 'set "BIN=C:\\llm\\bin"', "SET CTX=65536", "set Model=%BIN%\\my model.gguf", "%BIN%\\llama-server.exe --version",
      '"%BIN%\\llama-server.exe" -m "%MODEL%" -c %ctx% ^', "  -np 2 --lora a.gguf --lora b.gguf -s -1 --mlock %NOTHING% ^  ", '  -ot "blk\\.[0-9]+=CPU" --draft-max 3 --api-key very-secret --host 0.0.0.0 --port 8080 --log-file C:\\log.txt --metrics', "pause"].join("\r\n");
    expect(readOptions(file)).toEqual({ model: "C:\\llm\\bin\\my model.gguf", "ctx-size": "65536", parallel: "2", lora: "a.gguf, b.gguf", seed: "-1", mlock: "on", "override-tensor": "blk\\.[0-9]+=CPU", "spec-draft-n-max": "3" });
    expect([readOptions("@echo off\r\nnotepad.exe -x"), readOptions("llama-server --port 8080"), readOptions("")]).toEqual([null, null, null]);
  });
});

/** A chat with two agents; then a long text, an answer that is stopped if that is wanted, and a summary with which it goes on. */
async function busyDay(stops = true) {
  const world = new World(), stage = new Stage(world), { server } = stage, main = new Chat(server, "main", words(12_000)), crew = [1, 2].map((i) => new Chat(server, "agent " + i, words(5000), 600, main));
  world.server = stage;
  const page = await world.open({ monitor: true });
  await world.pass(5);
  await world.play(async () => {
    await main.say(600, 0, 2);
    await main.say(500, 1500, 2);
    await Promise.all(crew.map((a, i) => a.work(4 + i, 700, 1500, 1)));
    await main.say(400, 30_000, 3);
    if (stops) {
      const half = main.say(3000, 700);
      await world.sleep(6);
      server.stop(server.jobs.at(-1)!);
      await half;
      await world.sleep(6);
    }
    await main.say(900, 500, 1);
    /* somebody reads it, and then it is too long */
    await world.sleep(60);
    await main.compact(9000, 2500, 10_000);
    await main.say(400, 0, 1);
  });
  await world.pass(5);
  const rowOf = (job: Job): Row => page.engine.rows.find((x) => x.task === job.task)!, of = (who: string): Job[] => server.jobs.filter((j) => j.who?.name === who);
  return { world, server, page, main, rowOf, of };
}
describe("what is asked about a single thing", () => {
  it("one request: when it ran, what it read, wrote and left, and beside whom", async () => {
    const { server, page, rowOf, of } = await busyDay(), about = (j: Job) => { const d = page.ask<RequestDetail>({ about: "request", t: rowOf(j).t }); return { ...d, items: Object.fromEntries(d.items) }; };
    expect(mistakes(server, page)).toEqual([]);
    const [first] = of("agent 1"), one = about(first!), all = size(first!.text), sec = (ms: number) => duration(ms / 1000);
    expect(one.items).toMatchObject({
      Started: clock(server.began + first!.from), Read: expect.stringContaining(`${whole(first!.read)} in ${sec(first!.turn - first!.from)}`), "From cache": "0 (0%)", Generated: `700 in ${sec(first!.to - first!.turn)}`, "Tokens per step": expect.stringContaining((700 / first!.steps).toFixed(1) + " · "),
      "Context left": whole(server.context - all - 699), "At the same time": "up to 2 requests", Sampling: "temp 0.6 · top_p 0.95 · top_k 20 · min_p 0", "Sent by": "Agent 1", Task: `#${first!.task} · slot ${first!.slot.id}`,
    });
    expect(Math.abs(one.from - server.began - first!.from)).toBeLessThan(1000);
    expect(one.to - one.from).toBeCloseTo(first!.to - first!.from, -1.5);
    /* the card while it ran: load and power on average, heat and memory at most */
    const { hwTable: table } = page.engine, readings = (id: string) => { const c = table.cols[SENSORS.findIndex((q) => q.id === id)]!; return Array.from({ length: table.end }, (_, i) => [table.t[i]!, c[i]!] as const).filter(([at]) => at >= one.from && at <= one.to).map(([, v]) => v); }, mean = (list: number[]) => Math.round(list.reduce((n, v) => n + v, 0) / list.length);
    expect(readings("hw_gpu_temp").length).toBeGreaterThan(4);
    expect(one.items["GPU"]).toBe(`${mean(readings("hw_gpu_load"))}% · ${mean(readings("hw_gpu_power"))} W · ${Math.round(Math.max(...readings("hw_gpu_temp")))} °C · ${Math.max(...readings("hw_vram")).toFixed(1)} GB`);
    /* what lies under its curve is what it has written */
    const { t, v } = one.curve!, last = t.length - 1;
    expect((t.reduce((sum, at, i) => sum + (i ? v[i]! * (at - t[i - 1]!) : 0), 0) + v[last]! * (one.to - one.from - t[last]!)) / 1000 / 700).toBeCloseTo(1, 1);
    /* the main chat is not named, nobody was beside it, and of an answer that was stopped it is said why it ended */
    const second = of("main")[1]!, stopped = of("main").find((j) => j.gen < 3000 && j.gen > 1000)!;
    expect(about(second).items).toMatchObject({ "From cache": `${whole(second.cached)} (${Math.round(second.cached / size(second.text) * 100)}%)` });
    expect(Object.keys(about(second).items).filter((label) => /^(At the same time|Sent by|Ended)$/.test(label))).toEqual([]);
    expect(about(stopped).items).toMatchObject({ Generated: expect.stringContaining(whole(stopped.gen) + " in "), Ended: "stopped by the client before the answer was complete" });
    expect(page.ask({ about: "request", t: rowOf(second).t + 1 })).toBeNull();
  });

  it("one task: what fills its context, how its time went by, and where a lot was added at once", async () => {
    const { page, of } = await busyDay(), { id, ids } = page.tables.tasks!.tasks[0]!, jobs = of("main"), detail = (width: number) => page.ask<TaskDetail>({ about: "task", id, width }), d = detail(1000), items = Object.fromEntries(d.items);
    expect(ids.length).toBe(4);
    /* since it was summed up: instructions, summary and what the client has added to them; and the answer */
    expect(items).toMatchObject({ Context: "24.5k start · +0 client · +400 answers", Compacted: "1×", Energy: expect.stringMatching(/^[\d.]+ Wh$/) });
    /* of all jumps the one that is much more than the others */
    expect(d.jumps.map((j) => j.d)).toEqual([30_001]);
    /* reading, writing, waiting for its agents and for its summary, the client's tools: each as long as it was */
    const sum = (f: (j: Job) => number) => jobs.reduce((n, j) => n + f(j), 0), [ask, agents, look, rest, summary] = jobs.slice(1).map((j, i) => j.from - jobs[i]!.to);
    expect([0, 1, 3, 4, 5].map((k) => d.sums[k])).toEqual([sum((j) => j.turn - j.from), sum((j) => j.to - j.turn), agents!, summary!, ask! + look! + rest!].map((ms) => expect.closeTo(ms / 1000, 0)));
    expect((d.to - d.from) / 1000).toBeCloseTo(Object.values(d.sums).reduce((n, v) => n + v, 0), 1);
    /* with room for a few pieces only it is the same time in fewer of them, one after the other */
    const few = detail(5);
    expect(few.parts.length).toBeLessThan(d.parts.length / 2);
    expect([few.parts[0]!.from, few.parts.at(-1)!.to]).toEqual([d.parts[0]!.from, d.parts.at(-1)!.to]);
    few.parts.forEach((p, i) => { if (i) expect(p.from).toBe(few.parts[i - 1]!.to); });
    expect(page.ask({ about: "task", id: 5, width: 100 })).toBeNull();
  });

  it("one task of some days ago: its breaks, what was taken out of it, what was read again and what was slow", async () => {
    /* three requests of 11, 6 and 6 seconds: ten seconds after the first one the client goes on, then somebody comes back after ten minutes */
    const { page } = await openAfter((now) => {
      const t = now - 3 * DAY, one = { gen: 1000, read: 10_000, readSec: 1, cached: 0, ctx: 10_999 }, two = { gen: 500, read: 3001, cached: 10_999, ctx: 14_499 }, three = { gen: 500, read: 3000, cached: 8000, ctx: 11_499, lost: { tok: 3000, sec: 1, why: "changed", at: 8000 }, slow: { usual: 200, why: "2 requests at the same time" } } as const;
      const rows = [request(t, one), request(t + 16_000, two), request(t + 16_000 + 606_000, three)], sum = (f: (x: Row) => number) => rows.reduce((n, x) => n + f(x), 0);
      return { rows, tasks: [{ id: 1, name: "", start: t - 11_000, last: rows[2]!.t, n: 3, first: 10_000, prompt: 11_000, ctx: 11_499, nCtx: 100_000, gen: 2000, read: sum((x) => x.read), cached: sum((x) => x.cached!), genSec: 20, readSec: 3, wh: 0, grow: [3500], gens: [1000, 500, 500], waits: [10], packed: 0, refused: null }] };
    });
    page.look({ period: 7 * 86_400 });
    const d = page.ask<TaskDetail>({ about: "task", id: 1, width: 500 }), last = page.ask<RequestDetail>({ about: "request", t: page.engine.rows[2]!.t });
    expect([d.breaks, d.breakSec, d.sums[5]]).toEqual([1, 600, 10]);
    /* 3,001 tokens came and 3,499 went */
    expect(Object.fromEntries(d.items)).toMatchObject({ Context: "10k start · −498 client · +2k answers", "Read again": "3k tokens, 1.0s", "Slow requests": "1 of 3" });
    expect(last.slow).toBe("Slower than usual: 100 instead of ~200 tok/s: 2 requests at the same time");
    expect(Object.fromEntries(last.items)["Read again"]).toBe("3,000 in 1.0s · the client sent other text after the first 8k tokens");
  });

  it("everything that ran at some time: how fast, how busy, and how it was for the sensors", async () => {
    const { server, page, rowOf, of } = await busyDay(), about = (q: { t?: number; ids?: number[]; from?: number; to?: number }) => page.ask<SpanFacts>({ about: "span", ...q }), seconds = (j: Job) => (j.to - j.from) / 1000;
    const [job] = of("main"), one = about({ t: rowOf(job!).t });
    expect(one).toMatchObject({ one: true, busy: 1, gen: expect.closeTo(job!.gen / (job!.to - job!.turn) * 1000, 0), read: expect.closeTo(job!.read / (job!.turn - job!.from) * 1000, -2), rows: [rowOf(job!).t] });
    expect([one.tiles["tokens"], one.tiles["context"], one.tiles["time"]]).toEqual([size(job!.text) + job!.gen, size(job!.text) + job!.gen - 1, expect.closeTo(seconds(job!), 1)]);
    /* the task with its agents: what ran side by side counts once in the time, and all of it in the tokens */
    const { ids } = page.tables.tasks!.tasks[0]!, all = about({ ids }), jobs = server.jobs.toSorted((a, b) => a.from - b.from);
    let busy = 0, end = 0;
    for (const j of jobs) { busy += Math.max(0, j.to - Math.max(end, j.from)); end = Math.max(end, j.to); }
    expect(all.rows.length).toBe(jobs.length);
    expect(all.talks.length).toBe(ids.length);
    expect(all.tiles["time"]).toBeCloseTo(busy / 1000, 0);
    expect(all.tiles["tokens"]).toBe(jobs.reduce((n, j) => n + size(j.text) + j.gen, 0));
    expect(all.tiles["context"]).toBe(Math.max(...jobs.map((j) => size(j.text) + j.gen - 1)));
    expect(all.busy * (all.to - all.from) / busy).toBeCloseTo(1, 1);
    /* the same stretch as a stretch of time says the same */
    const time = about({ from: all.from, to: all.to });
    expect([time.gen, time.read, time.tiles["tokens"]]).toEqual([expect.closeTo(all.gen!, 3), expect.closeTo(all.read!, 3), all.tiles["tokens"]]);
    /* of heat and memory the highest value, of all else the average, both only while it ran */
    const sensor = (id: string) => all.sensors[SENSORS.findIndex((q) => q.id === id)]!, { hwTable: table } = page.engine, column = (id: string) => Array.from(table.cols[SENSORS.findIndex((q) => q.id === id)]!.slice(table.head, table.end));
    expect(sensor("hw_gpu_temp")).toBe(Math.max(...column("hw_gpu_temp")));
    expect(sensor("hw_gpu_load")).toBeGreaterThan(80);
    expect(about({ from: all.to + 2500, to: all.to + 4000 }).sensors[0]).toBeLessThan(30);
    expect([about({ t: 5 }), about({ from: 2000, to: 1000 })]).toEqual([null, null]);
  });

  it("a slot: the settings of its last request; and the server: what it runs, with its additions", async () => {
    const world = new World(), stage = new Stage(world), stop = ["</s>", "user:"];
    world.server = { answer: (path, ...more) => {
      const a = stage.answer(path, ...more);
      if (path === "/lora-adapters") return reply(JSON.stringify([{ id: 0, path: "C:\\loras\\poems.gguf", scale: 1 }, { id: 1, path: "/home/me/code.gguf", scale: 0.5 }]));
      if (path !== "/slots" || typeof a !== "object" || !a) return a;
      return reply(JSON.stringify((JSON.parse(a.body) as { params?: object }[]).map((s) => ({ ...s, ...(s.params ? { params: { ...s.params, stop, logit_bias: {}, grammar: "", temperature: 0.123456 } } : {}) }))));
    } };
    const page = await world.open();
    await world.play(() => new Chat(stage.server, "one", words(3000)).say(600));
    await world.pass(5);
    const { params } = page.ask<SlotDetail>({ about: "slot", id: 0 }), told = Object.fromEntries(params);
    expect(told).toMatchObject({ temperature: "0.123", "top p": "0.95", "max tokens": "-1", stop: "</s>, user:", "logit bias": "{}" });
    expect(Object.keys(told)).not.toContain("grammar");
    expect(page.ask({ about: "slot", id: 9 })).toBeNull();
    const { info } = page.tables.server!;
    expect(info).toMatchObject({ model: "made-up", ctx: stage.server.context, slots: 4, lora: "poems, code × 0.5", asleep: false });
    expect(Math.abs(info.started! - stage.server.began)).toBeLessThan(1500);
    expect(Object.fromEntries(info.facts)).toEqual({ Parameters: "35.0 B", Size: "19.6 GB", "Trained for": "1.05M context" });
    expect(Object.fromEntries(info.args)).toMatchObject({ context: "409600", slots: "4", "draft max": "2" });
  });
});

describe("the figures", () => {
  it("of the period are those of its requests: guesses and steps, the context, what runs now", async () => {
    const { world, server, page, main } = await busyDay(false), { jobs } = server, sum = (f: (j: Job) => number) => jobs.reduce((n, j) => n + f(j), 0), steps = sum((j) => j.steps), kept = sum((j) => j.gen) - steps, { kpis } = page.look();
    /* two guesses with every step, and one token more */
    expect([kpis.draft.accepted, kpis.draft.perStep, kpis.draft.steps]).toEqual([expect.closeTo(kept / (steps * 2) * 100, 0), expect.closeTo((steps + kept) / steps, 3), expect.closeTo(steps / sum((j) => j.to - j.turn) * 1000, 0)]);
    /* the first guess is kept more often than the second, and both together are what was kept */
    const [first, second, ...more] = kpis.draft.kept;
    expect([first! > second!, more, kpis.draft.ever]).toEqual([true, [], false]);
    expect((first! + second!) / 100).toBeCloseTo(kept / steps, 1);
    expect(kpis.context).toMatchObject({ used: size(main.text) - 1, nCtx: server.context, now: [{ who: { name: "Main" }, size: size(main.text) - 1 }] });
    expect(kpis.cache).toMatchObject({ cached: sum((j) => j.cached), prompt: sum((j) => size(j.text)) });
    /* what runs counts from its first token on */
    const before = page.live.total;
    void main.say(2000, 1000);
    await world.pass(6);
    const job = jobs.at(-1)!, now = before + size(job.text) + server.shareOf(main) * job.gen;
    expect(now - before).toBeGreaterThan(20_000);
    expect(Math.abs(page.live.total - now)).toBeLessThan(400);
  });
  it("of a task are those of its team, and its small picture is as full as they were at work", async () => {
    const { server, page } = await busyDay(false), { jobs } = server, [task, ...others] = page.tables.tasks!.tasks, all = sums(jobs), sec = (list: Job[]) => list.reduce((n, j) => n + j.to - j.from, 0) / 1000;
    expect(others).toEqual([]);
    expect(task).toMatchObject({ ...all, agents: 2, packed: 1, state: "" });
    expect(task!.team.map((q) => `${q.who.name} ${q.n}`)).toEqual(["Main 5", "Agent 1 4", "Agent 2 5", "Summary 1"]);
    /* two agents beside each other fill it twice */
    expect(task!.work.length).toBe(40);
    expect(task!.work.reduce((n, v) => n + v, 0) * (task!.last - task!.start) / 40 / 1000).toBeCloseTo(sec(jobs), 0);
    expect(Math.max(...task!.work)).toBeCloseTo(2, 2);
    expect(task!.sec).toBeLessThan(sec(jobs) - 10);
  });
  it("of the slots are what they hold and have done, and what the server has counted", async () => {
    const { world, server, page, main } = await busyDay(false), table = () => page.tables.slots!, { read, gen, cached } = sums(server.jobs), last = server.jobs.at(-1)!, slot = table().slots[last.slot.id]!;
    expect(table().counters).toMatchObject({ read, gen, cached, waiting: 0, paused: 0, most: Math.max(...server.jobs.map((j) => size(j.text) + j.gen)) });
    expect(slot).toMatchObject({ state: "free", who: { name: "Main" }, task: last.task, holds: size(main.text) - 1, read: last.read, cached: last.cached, gen: last.gen });
    expect(Math.abs(slot.last! - server.began - last.to)).toBeLessThan(1000);
    expect(table().slots.filter((q) => q !== slot).map((q) => q.holds)).toEqual([0, 0, 0]);
    void main.say(3000, 9000);
    await world.pass(5);
    const now = server.jobs.at(-1)!;
    expect(table().slots[now.slot.id]).toMatchObject({ state: "gen", task: now.task, last: null, read: now.read, cached: now.cached });
  });
});

describe("the table of the requests", () => {
  it("is sorted by every column, both ways, and shows only one conversation if that is wanted", async () => {
    const { server, page, of } = await busyDay(), list = () => page.tables.requests!, sorted = (key: string, down: boolean) => { page.look({ sort: { key, down } }); return list().rows; }, nobody = 1e9;
    type Shown = ReturnType<typeof sorted>[number];
    const columns: Record<string, (r: Shown) => number> = { t: (r) => r.t, tps: (r) => r.tps, gen: (r) => r.gen, prompt: (r) => r.prompt, cached: (r) => r.cached! / r.prompt, ctx: (r) => r.ctx, draft: (r) => r.draft ?? -1, wait: (r) => r.wait, time: (r) => r.sec, who: (r) => (!r.who ? nobody : r.who.no < 0 ? 99 : r.who.no) };
    for (const [key, value] of Object.entries(columns)) for (const down of [true, false]) {
      const values = sorted(key, down).map(value);
      expect(values.length).toBe(server.jobs.length);
      expect(values, `${key}, ${down ? "down" : "up"}`).toEqual(values.toSorted((a, b) => (down ? b - a : a - b)));
      expect(new Set(values).size).toBeGreaterThan(2);
    }
    const agent = sorted("who", true).find((r) => r.who!.name === "Agent 2")!.who!, f = page.look({ only: agent.id });
    expect(list()).toMatchObject({ count: of("agent 2").length, all: server.jobs.length, only: { name: "Agent 2" } });
    expect(new Set(list().rows.map((r) => r.who!.name))).toEqual(new Set(["Agent 2"]));
    expect([f.map.all, f.map.talks.map((p) => p.name), f.kpis.requests]).toEqual([of("agent 2").length, ["Agent 2"], server.jobs.length]);
  });
  it("says of every request what was not right with it", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), one = new Chat(server, "one", words(20_000)), two = new Chat(server, "two", words(24_000));
    await world.play(async () => {
      await one.work(3, 300, 8000, 2);
      await world.sleep(20);
      await two.say(300, 0, 20);
      /* RAM was needed for something else */
      server.forget();
      await one.say(300, 500, 2);
      /* the context is full: one of two has to wait */
      const long = one.say(3000, 500), waits = two.say(2000);
      await world.sleep(6);
      const job = server.jobs.at(-1)!;
      server.pause(job);
      await long;
      server.resume(job);
      await waits;
    });
    await world.pass(5);
    const { rows } = page.tables.requests!, [gone] = rows.filter((r) => r.lost && !r.paused), [paused] = rows.filter((r) => r.paused), detail = (t: number) => Object.fromEntries(page.ask<RequestDetail>({ about: "request", t }).items);
    expect(mistakes(server, page)).toEqual([]);
    /* all of its last prompt was in the cache before: instructions, first message, three more texts and two answers */
    expect(gone!.lost).toMatch(/^45,100 tokens were read again, .*: other conversations had pushed it out of the cache$/);
    expect(detail(gone!.t)["Read again"]).toMatch(/^45,100 in .* · other conversations had pushed it out of the cache$/);
    const job = server.jobs.find((j) => j.waited > 0)!;
    expect(paused!.hold).toBeCloseTo(job.waited / 1000, 1);
    expect(paused!.lost).toContain("the shared context was full, so the request had to pause");
    expect(detail(paused!.t)["Paused"]).toBe(duration(job.waited / 1000) + " · the shared context was full");
  });
});

describe("the stretch of time that is shown", () => {
  it("is the last run: up to now while it goes on, and up to its end when it is over", async () => {
    const { world, server, page } = await begin(), chat = new Chat(server, "one", words(5000)), run = () => { const { from, to, live, run: is } = page.look({ period: "run" }); expect(is).toBe(true); return { from, to, live }; }, near = (t: number) => expect.toSatisfy((x: number) => Math.abs(x - t) < 1500);
    /* nothing has run yet */
    expect(run()).toEqual({ from: near(world.now - 5 * MINUTE), to: near(world.now), live: true });
    await world.play(() => chat.work(3, 600, 500, 5));
    await world.pass(150);
    await world.play(() => chat.work(4, 600, 500, 5));
    const from = server.began + server.jobs[3]!.from, to = server.began + server.jobs[6]!.to;
    /* between two requests the client is at work */
    expect(run()).toEqual({ from: near(from - 1000), to: near(world.now), live: true });
    await world.pass(60);
    expect(run()).toEqual({ from: near(from - 1000), to: near(to + 1000), live: false });
    expect(page.frame.kpis.requests).toBe(4);
  });
  it("goes on with the present if it ended there when it was chosen, and else stays", async () => {
    const { world, page } = await begin(), range = { from: world.now - 40_000, to: world.now };
    page.look({ range: { ...range, live: true } });
    await world.pass(30);
    expect([page.frame.to - page.frame.from, world.now - page.frame.to < 2000, page.frame.live]).toEqual([40_000, true, true]);
    expect(page.look({ range })).toMatchObject({ ...range, live: false });
  });
});

describe("large charts", () => {
  it("count a share by its tokens: in every column, and for the whole period", async () => {
    /* pairs of a small request and a large one, one right after the other: what they come to together is the same everywhere */
    const pair = (t: number): Row[] => [request(t, { gen: 100, tps: 50, acc: 60, draft: 60, cached: 9000, read: 1000, hw: { load: 90, power: 300, temp: 60, vram: 20, shared: 0, clock: 2600, wh: 0.1 } }), request(t + 12_000, { gen: 900, tps: 100, acc: 300, draft: 30, cached: 0, read: 1000, readSec: 2, hw: { load: 90, power: 300, temp: 60, vram: 20, shared: 0, clock: 2600, wh: 0.5 } })];
    const { page } = await openAfter((now) => ({ monitor: true, rows: Array.from({ length: 80 }, (_, i) => pair(Math.floor(now / 120_000 - 85 + i) * 120_000 + 20_000)).flat() }));
    const chart = (id: string) => page.look({ period: 10_800, big: { id, width: 300 } }).big!, columns = (id: string) => [...chart(id).curve.v];
    /* 360 of 1,100 guesses; 640 steps in 11 s; 9,000 of 11,000 tokens; 0.6 Wh for 1,000 tokens: not the middle of the two */
    for (const [id, both, small, large] of [["draft", 360 / 11, 60, 30], ["steps", 640 / 11, 20, 600 / 9], ["cache", 900 / 11, 90, 0], ["energy", 0.6, 1, 0.5 / 0.9]] as const) {
      const { kind, facts } = chart(id);
      expect([id, kind, facts!.n]).toEqual([id, "columns", 160]);
      expect([facts!.avg, facts!.hi, facts!.lo]).toEqual([both, Math.max(small, large), Math.min(small, large)].map((v) => expect.closeTo(v, 1)));
      expect(columns(id).length).toBe(80);
      expect(columns(id).filter((v) => Math.abs(v - both) > 0.05)).toEqual([]);
    }
    /* tokens add up, and how long they took is an average */
    const { curve, facts, count } = chart("tokens");
    expect(curve.v.reduce((a, b) => a + b, 0)).toBe(80 * (10_100 + 1900));
    expect([facts!.avg, count!.reduce((a, b) => a + b, 0)]).toEqual([(10_100 + 1900) / 2, 160]);
    expect(chart("time").facts).toMatchObject({ avg: (3 + 11) / 2, hi: 11, lo: 3 });
    /* a few of them are shown one by one */
    expect(page.look({ period: 1800, big: { id: "time", width: 2000 } }).big).toMatchObject({ kind: "stems", facts: { lo: 3, hi: 11 } });
    expect(page.look({ big: { id: "nothing of that name", width: 300 } }).big).toBeNull();
  });

  it("compare the speed with that of the period before, if there was enough in both", async () => {
    /* one every five minutes: the last hour a fifth faster than the hour before */
    const hours = (n: number, more: Partial<Row> = {}) => openAfter((now) => ({ rows: requests(now, n, 2, (i) => ({ tps: n - i <= 12 ? 120 : 100, ...more })) })), change = async (n: number, more?: Partial<Row>) => { const { gen, read } = (await hours(n, more)).page.look({ period: 3600 }); return [gen.change, gen.before, read.change]; };
    expect(await change(24)).toEqual([expect.closeTo(20, 3), expect.closeTo(100, 3), expect.closeTo(0, 3)]);
    expect(await change(20)).toEqual([null, null, null]);
    /* a few tokens tell nothing about the speed */
    expect((await change(24, { gen: 20 })).slice(0, 2)).toEqual([null, null]);
    const { page } = await hours(24), { from, to } = page.look({ period: 3600 });
    expect(page.look({ range: { from, to } }).gen.change).toBeNull();
    expect(page.look({ range: null, period: 1800 }).gen.change).toBeNull();
  });
});

describe("how the server is asked", () => {
  /** Notes every question: which, when, where to, and what came along; answers take `ms`. */
  function listen(world: World, ms = 0) {
    const asked: { path: string; host: string; key: string | undefined; from: number; to: number }[] = [], ask = fetch;
    vi.stubGlobal("fetch", (url: string, o: { headers?: Record<string, string> } = {}) => {
      const { host, pathname } = new URL(url), q = { path: pathname, host, key: o.headers?.["X-Api-Key"], from: world.now, to: Infinity };
      asked.push(q);
      return new Promise((ok, fail) => world.later(ms, () => { ask(url, o as RequestInit).then(ok, fail).finally(() => { q.to = world.now; }); }));
    });
    return { asked, times: (path: string, seconds: number) => asked.filter((q) => q.path === path && q.from > world.now - seconds * 1000).length };
  }
  it("as often as is chosen, but in a tab that nobody looks at once a second at most", async () => {
    const world = new World(), { times } = listen(world), server = new Server(world);
    world.server = server;
    /* while something runs: at rest a hidden tab does not ask for the slots at all */
    void new Chat(server, "one", words(3000)).say(40_000);
    const page = await world.open({ poll: 250 }), looks = async () => { await world.pass(12); return [times("/slots", 12), times("/metrics", 12)]; }, about = (n: number) => [n, n].map((v) => expect.toSatisfy((x: number) => Math.abs(x - v) <= 1 + v * 0.06));
    expect(await looks()).toEqual(about(48));
    page.tell({ type: "set", hidden: true });
    expect(await looks()).toEqual(about(12));
    page.tell({ type: "set", hidden: false });
    expect(await looks()).toEqual(about(48));
    page.tell({ type: "set", poll: 2000 });
    expect(await looks()).toEqual(about(6));
    page.tell({ type: "set", paused: true });
    await world.pass(1);
    expect(await looks()).toEqual([0, 0]);
  });
  it("never twice at the same time, however long an answer takes", async () => {
    const world = new World(), { asked } = listen(world, 1700);
    world.server = new Server(world);
    await world.open({ poll: 250 });
    await world.pass(60);
    for (const path of ["/slots", "/metrics"]) {
      const own = asked.filter((q) => q.path === path && q.to < Infinity);
      expect(own.length).toBeGreaterThan(20);
      expect(own.filter((q, i) => i > 0 && q.from < own[i - 1]!.to)).toEqual([]);
    }
  });
  it("less and less often while it is away, and it is found again within seconds", async () => {
    const world = new World(), { times } = listen(world), server = new Server(world), page = await world.open();
    await world.pass(120);
    expect(times("/metrics", 60)).toBeLessThanOrEqual(7);
    world.server = server;
    await world.pass(12);
    expect(page.live.connected).toBe("on");
    expect(times("/metrics", 1.5)).toBeGreaterThanOrEqual(1);
  });
  it("and a model that sleeps is not woken by a tab that nobody looks at", async () => {
    const world = new World(), { times } = listen(world), server = new Server(world);
    world.server = server;
    const page = await world.open({ hidden: true, poll: 5000 });
    await world.play(() => new Chat(server, "one", words(3000)).say(600));
    await world.pass(11 * 60);
    /* its counters do not wake it, the slots would */
    expect([times("/slots", 60), times("/metrics", 60) > 10]).toEqual([0, true]);
    void new Chat(server, "two", words(3000)).say(4000);
    await world.pass(15);
    expect(times("/slots", 12)).toBeGreaterThan(1);
    page.tell({ type: "set", hidden: false });
    await world.pass(60);
    expect(times("/slots", 60)).toBeGreaterThan(10);
  });
  it("and nobody else, and only the server gets its key", async () => {
    /* the page itself may lie on a third computer, and the log beside it; or somebody has written the address of a stranger behind log= */
    for (const [log, hosts] of [[null, ["monitor undefined", "nas undefined", "server secret"]], ["http://stranger/server.log", ["monitor undefined", "server secret"]]] as const) {
      const world = new World(), { asked } = listen(world), page = await world.open({ monitor: true, key: "secret" }), { params } = page.engine.env;
      world.server = { answer: (path, ...more) => (path.startsWith("/dashboard/") ? reply("", 404) : server.answer(path, ...more)) };
      const server = new Server(world, { key: "secret" });
      Object.assign(params, { log, bases: ["http://nas/dashboard/index.html", ...params.bases] });
      await world.pass(30);
      expect([...new Set(asked.map((q) => `${q.host} ${q.key}`))].sort()).toEqual(hosts);
    }
  });
});

describe("the log of the server", () => {
  it("is shown line by line as it is, but of what goes on only the last line, and the same warning once with how often", async () => {
    const world = new World(), server = new Server(world), shown = new Map<number, LogLine>(), kinds: boolean[] = [];
    world.server = server;
    const page = await world.open();
    page.onHear = (m: FromEngine) => {
      if (m.type !== "log") return;
      if (m.reset) { shown.clear(); kinds.push(true); } else if (m.lines.length) kinds.push(false);
      for (const id of m.dropped) shown.delete(id);
      for (const l of m.lines) shown.set(l.id, l);
    };
    await world.pass(5);
    await world.play(() => new Chat(server, "one", words(3000)).say(1000));
    await world.pass(5);
    /* nobody looks at it yet */
    expect(shown.size).toBe(0);
    page.look({ log: true });
    void new Chat(server, "two", words(4000)).say(6000);
    await world.pass(8);
    for (let k = 0; k < 3; k++) { server.say(`W srv  middleware_va: unauthorized: Invalid API Key ${k}`); await world.pass(1); }
    await world.pass(5);
    const lines = [...shown.values()].sort((a, b) => a.id - b.id), upTo = lines.at(-1)!.at!, progress = (text: string) => /n_gen =|prompt processing/.test(text), of = (level: string, own: boolean) => lines.filter((l) => l.level === level && progress(l.text) === own).map((l) => `${l.level} ${l.text}`);
    const real = server.answer("/server.log", "GET").body.split("\r\n").filter(Boolean).map((l) => { const [, min, sec, ms, text] = /^(\d+)\.(\d\d)\.(\d{3})\.\d{3} (.*)$/.exec(l)!; return { at: Number(min) * MINUTE + Number(sec) * 1000 + Number(ms), text: text!.replace(/\s+/g, " ") }; }).filter((l) => l.at <= upTo);
    expect(world.now - server.began - upTo).toBeLessThan(8000);
    expect(kinds.slice(0, 2)).toEqual([true, false]);
    expect(of("I", false)).toEqual(real.filter((l) => !progress(l.text) && !l.text.startsWith("W")).map((l) => l.text));
    /* of the request that runs only how far it is now, of the one before nothing any more */
    expect(of("I", true)).toEqual([real.findLast((l) => progress(l.text))!.text]);
    expect(lines.filter((l) => l.level === "W").map((l) => [l.text, l.times])).toEqual([["srv middleware_va: unauthorized: Invalid API Key 2", 3]]);
    /* and every line knows when that was */
    expect(lines.filter((l) => Math.abs(l.t! - server.began - l.at!) > 1500)).toEqual([]);
  });

  it("tells of the same trouble once for as long as it goes on, and of the next one anew", async () => {
    const { world, server, page } = await begin({}, { poll: 2000 }), from = world.now, wrong = () => server.say("E srv    send_error: task id = 7, error: failed to process image");
    await world.play(async () => {
      await new Chat(server, "one", words(3000)).say(300);
      for (let k = 0; k < 4; k++) { wrong(); await world.sleep(40); }
      await world.sleep(120);
      wrong();
    });
    await world.pass(8);
    const [next, first] = page.tables.events!.events;
    expect(events(page)).toEqual(["Server error", "Server error"]);
    expect([first!.end - first!.t, first!.text]).toEqual([expect.closeTo(120_000, -3), "failed to process image"]);
    expect(first!.t - from).toBeLessThan(5000);
    expect(next!.t - first!.end).toBeCloseTo(160_000, -3);
  });

  it("is given up when it has nothing more to say, and the counters go on", async () => {
    const world = new World(), server = new Server(world), chat = new Chat(server, "one", words(9000));
    /* it is written to another place from now on: the file that is handed out stays as it was */
    let old: Record<string, Reply> | null = null;
    world.server = { answer: (path, method, range) => (path === "/server.log" && old ? old[method + (range ? "" : " all")] ?? reply("", 404) : server.answer(path, method, range)) };
    const page = await world.open();
    await world.play(() => chat.work(3, 300, 500, 2));
    await world.pass(6);
    expect(page.live.log).toBe(true);
    old = { "HEAD all": server.answer("/server.log", "HEAD"), "GET all": server.answer("/server.log", "GET") };
    await world.play(() => chat.work(12, 300, 500, 2));
    await world.pass(6);
    expect(page.live.log).toBe(false);
    /* it takes three requests to be sure */
    expect(counted(page).n).toBeGreaterThanOrEqual(server.jobs.length - 3);
    expect(page.engine.rows.at(-1)).toMatchObject({ gen: 300, read: server.jobs.at(-1)!.read });
  });

  it("tells what has happened while the page was closed: the requests, and that the server was started again", async () => {
    const { world, server: before, page: first } = await begin();
    await world.play(() => new Chat(before, "one", words(9000)).work(3, 300, 500, 2));
    await world.close(first);
    await world.play(() => new Chat(before, "two", words(7000)).work(4, 400, 500, 2));
    await world.pass(100);
    before.close();
    await world.pass(20);
    const server = world.server = new Server(world, { before, context: 100_000 });
    await world.play(() => new Chat(server, "three", words(5000)).work(2, 500, 500, 2));
    await world.pass(200);
    const page = await world.open(), notes: FromEngine[] = [];
    page.onHear = (m) => { if (m.type === "note") notes.push(m); };
    await world.pass(10);
    expect(counted(page)).toEqual(sums([...before.jobs, ...server.jobs]));
    expect(events(page).sort()).toEqual(["Page was closed", "Server restarted"]);
    expect(Math.abs(page.tables.events!.events.find((e) => e.label === "Server restarted")!.t - server.began)).toBeLessThan(2000);
    const missed = sums([...before.jobs.slice(3), ...server.jobs]);
    expect(notes).toMatchObject([{ note: { kind: "away", why: "closed", ...missed } }]);
    /* the two starts are compared from now on */
    expect(page.tables.settings!.rows.map((r) => [r.text.includes("200k → 100k"), r.n])).toEqual([[true, 2], [false, 7]]);
  });
  it("tells that the computer was asleep, if nothing was asked for minutes and nobody had refused to answer", async () => {
    const world = new World(), server = new Server(world), ask = fetch, chat = new Chat(server, "one", words(9000)), work = async (times: number) => { for (let k = 0; k < times; k++) await chat.say(200 + 90 * (k % 5), 500, 6); };
    /* what was asked for right before comes in when it wakes up */
    let asleep = 0;
    vi.stubGlobal("fetch", (url: string, o: RequestInit) => new Promise((ok, fail) => world.later(Math.max(0, asleep - world.now), () => { ask(url, o).then(ok, fail); })));
    world.server = server;
    const page = await world.open();
    await world.play(() => work(3));
    asleep = world.now + 5 * MINUTE;
    await world.play(() => work(20));
    await world.until(asleep + 10_000);
    expect(page.tables.events!.events).toMatchObject([{ label: "Page was asleep", text: expect.stringMatching(/· in 20 requests$/) }]);
    expect(counted(page)).toEqual(sums(server.jobs));
  });
  it("knows when all of it was, though there is no start file and it comes only when everything is over", async () => {
    const world = new World(), server = new Server(world), began = world.now;
    world.server = { answer: (path, ...more) => (path === "/start.txt" || (path === "/server.log" && world.now < began + 70_000) ? reply("", 404) : server.answer(path, ...more)) };
    const page = await world.open();
    /* counted by the counters: the same requests in the log tell the time */
    await world.play(() => new Chat(server, "one", words(9000)).work(6, 300, 500, 3));
    expect(page.live.log).toBe(false);
    await world.pass(100);
    expect(page.live.log).toBe(true);
    expect(Math.abs(page.tables.server!.info.started! - began)).toBeLessThan(1500);
    expect(counted(page)).toEqual(sums(server.jobs));
  });
});

describe("who listens instead of looking", () => {
  it("hears once that the context is nearly full, and once more when it is so again after a summary", async () => {
    const { world, server, page } = await begin({ context: 60_000 }), main = new Chat(server, "main", words(9000)), heard: number[] = [];
    page.onHear = (m) => { if (m.type === "sound" && m.tune === "notice") heard.push(size(main.text) / server.context); };
    await world.play(async () => {
      for (let round = 0; round < 2; round++) {
        while (size(main.text) < 54_500) await main.say(100, 2900, 1);
        await main.compact(9000, 2500, 16_000);
      }
      await main.work(2, 800, 500, 1);
    });
    expect(mistakes(server, page)).toEqual([]);
    expect(heard).toEqual([1, 2].map(() => expect.toSatisfy((share: number) => share > 0.88 && share < 0.97)));
  });
  it("hears when a run of more than a minute is over, but not in every pause, and gets a note of what it came to", async () => {
    const { world, server, page } = await begin({}, { poll: 2000 }), main = new Chat(server, "main", words(9000)), heard: { at: number; what: string }[] = [], notes: FromEngine[] = [];
    page.onHear = (m) => { if (m.type === "sound") heard.push({ at: world.now, what: m.tune }); else if (m.type === "note") notes.push(m); };
    /* a short one does not count */
    await world.play(() => main.say(3000, 0, 40));
    await world.pass(150);
    expect(heard).toEqual([]);
    const first = server.jobs.length;
    await world.play(async () => { await main.work(6, 2000, 500, 12); const crew = ["a", "b"].map((name) => new Chat(server, name, words(5000), 600, main)); await main.say(1000, 500, 0.5); await Promise.all(crew.map((a) => a.work(3, 1000, 800, 1))); await main.say(1000, 500, 0); });
    const over = world.now;
    await world.pass(100);
    expect(heard.map((h) => h.what)).toEqual(["done"]);
    expect(heard[0]!.at - over).toBeGreaterThan(14_000);
    expect(heard[0]!.at - over).toBeLessThan(92_000);
    /* what runs side by side counts once in its time, and together they are faster */
    const jobs = server.jobs.slice(first), { n, gen, read, cached } = sums(jobs), [note] = notes as [Extract<FromEngine, { type: "note" }>];
    let busy = 0, wrote = 0, end = 0, wroteTo = 0;
    for (const j of jobs.toSorted((a, b) => a.from - b.from)) { busy += Math.max(0, j.to - Math.max(end, j.from)); end = Math.max(end, j.to); wrote += Math.max(0, j.to - Math.max(wroteTo, j.from + j.readMs)); wroteTo = Math.max(wroteTo, j.to); }
    expect(notes).toMatchObject([{ note: { kind: "run", n, gen, read, cached, agents: 2, why: "" } }]);
    expect([note.note.sec, note.note.tps]).toEqual([expect.closeTo(busy / 1000, 0), expect.closeTo(gen / wrote * 1000, -1)]);
  });
});
