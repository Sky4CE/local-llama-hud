import { afterEach, describe, expect, it, vi } from "vitest";
import { flatten, understand } from "../src/engine/hardware.ts";
import type { FromEngine } from "../src/shared/protocol.ts";
import { Computer } from "../tools/computer.ts";
import { Chat, size, type Text, words } from "../tools/llama.ts";
import { days, SCENES, Stage } from "../tools/scenes.ts";
import { inWrongHands, mistakes, openNow } from "./story.ts";
import { type Tab, World } from "./world.ts";

/* The scenes of the demo, played to the whole engine: what goes wrong in them is told by the page, and whatever happens every figure is that of the log. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/** Everything that a page was told while it was open. */
class Seen {
  readonly health = new Set<string>();
  readonly slow = new Set<string>();
  readonly notes = new Set<string>();
  readonly sounds = new Set<string>();
  crowd = 0; waiting = 0; lanes = 0; wrongKey = false; noMetrics = false; silent = 0; noSensors = false;
  hear(m: FromEngine): void {
    if (m.type === "live") {
      const { health: h } = m;
      if (h.kind !== "ok") this.health.add(h.label || h.soft.replace(/[\d.]+/, "n"));
      if (m.slow) this.slow.add(m.slow.replace(/^.*?tok\/s/, "").replace(/[\d.,]+/g, "n"));
      if (m.crowd) this.crowd++;
      this.waiting = Math.max(this.waiting, m.waiting);
      this.wrongKey ||= m.wrongKey;
      this.noMetrics ||= m.noMetrics;
    } else if (m.type === "note") this.notes.add(m.note.kind); else if (m.type === "sound") this.sounds.add(m.tune);
    else if (m.type === "hardware") { this.silent = Math.max(this.silent, m.all?.filter((s) => s.silent).length ?? 0); this.noSensors ||= m.failed; }
    else if (m.type === "frame") this.lanes = Math.max(this.lanes, m.lanes.length);
  }
}
interface Played { stage: Stage; world: World; page: Tab; seen: Seen; events: string[] }
/** Somebody has the page open, with the sensors, while a scene is played. */
async function play(name: string, times = 1, seed?: number): Promise<Played> {
  const scene = SCENES[name]!, world = new World(), stage = new Stage(world, scene.server, seed), seen = new Seen();
  world.server = stage;
  if (scene.before) await world.play(() => scene.before!(stage), 5e7);
  const page = await world.open({ monitor: true, view: { sensors: true } });
  page.onHear = (m) => seen.hear(m);
  await world.pass(3);
  for (let k = 0; k < times; k++) await world.play(() => scene.play(stage));
  await world.pass(20);
  return { stage, world, page, seen, events: page.engine.events().map((e) => e.label) };
}
/** Tokens written and read, as the lines of the log add up to. */
function inLog({ server }: Stage): [gen: number, read: number] {
  const log = server.answer("/server.log", "GET", undefined, "demo").body, sum = (find: RegExp) => [...log.matchAll(find)].reduce((n, [, tokens]) => n + Number(tokens), 0);
  return [sum(/\|\s+eval time =.*? (\d+) tokens/g), sum(/\| prompt eval time =.*? (\d+) tokens/g)];
}
/** The same as the page has it; of what was stopped the log has no figures. */
const onPage = ({ stage, page }: Played): [gen: number, read: number] => page.engine.rows.filter((x) => x.t > stage.server.began && !x.stopped).reduce(([gen, read], x) => [gen + x.gen, read + x.read], [0, 0]);
const reasons = (p: Played): string[] => [...new Set(p.page.engine.rows.flatMap((x) => (x.lost ? [x.lost.why ?? ""] : [])))];

describe("the scenes of the demo", () => {
  it("a good day: whose every request was, and nothing to complain about", async () => {
    const p = await play("work", 3);
    expect(onPage(p)).toEqual(inLog(p.stage));
    expect(mistakes(p.stage.server, p.page)).toEqual([]);
    expect([p.events, [...p.seen.health], p.seen.crowd]).toEqual([["Page was closed"], [], 0]);
    expect([...p.seen.notes].sort()).toEqual(["away", "run"]);
  });
  it.each([1, 2, 3, 4])("a good day with other numbers (%i): hardly anybody is taken for somebody else", async (seed) => {
    const p = await play("work", 2, seed), { jobs } = p.stage.server;
    expect(onPage(p)).toEqual(inLog(p.stage));
    expect(inWrongHands(mistakes(p.stage.server, p.page)) / jobs.length).toBeLessThan(0.1);
  });
  it("crowd: where the context is so full that texts are thrown out, nothing but their size tells whose a request is", async () => {
    let wrong = 0, all = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const p = await play("crowd", 1, seed);
      expect(onPage(p)).toEqual(inLog(p.stage));
      wrong += inWrongHands(mistakes(p.stage.server, p.page).filter((m) => !/started by/.test(m)));
      all += p.stage.server.jobs.length;
      vi.unstubAllGlobals();
    }
    expect(wrong / all).toBeLessThan(0.2);
  });
  it.each(["full", "again", "slow", "stuck", "circles", "errors", "blind", "sleep", "many", "one", "apart"])("%s: every figure is that of the log, and every request belongs to somebody", async (name) => {
    const p = await play(name);
    expect(onPage(p)).toEqual(inLog(p.stage));
    expect(mistakes(p.stage.server, p.page)).toEqual([]);
  });

  it("crowd: some wait for a slot, some are paused, and there is advice", async () => {
    const p = await play("crowd");
    expect(p.seen.crowd).toBeGreaterThan(20);
    expect(p.seen.waiting).toBeGreaterThan(0);
    expect(p.events).toContain("Request paused");
    expect(reasons(p)).toContain("full");
    expect(p.page.engine.rows.some((x) => x.paused && x.hold)).toBe(true);
    expect(p.page.tables.advice!.list.map((a) => a.id)).toContain("context_shared");
    /* it was never more than there is */
    expect(p.page.look({ period: 900 }).context!.most).toBeLessThanOrEqual(p.stage.server.context);
  });
  it("full: an answer is cut off, a request is refused, and somebody is called", async () => {
    const p = await play("full");
    expect(p.events).toEqual(["Answer cut off", "Context full"]);
    expect([...p.seen.health]).toEqual(expect.arrayContaining(["ctx n%", "Context full"]));
    expect([...p.seen.sounds].sort()).toEqual(["alarm", "notice"]);
    expect(p.page.tables.tasks!.tasks.map((t) => t.state)).toContain("full");
  });
  it("again: says why texts were read again", async () => { expect(reasons(await play("again")).sort()).toEqual(expect.arrayContaining(["gone", "point"])); });
  it("slow: names each of the three causes", async () => {
    const { seen, events } = await play("slow"), all = [...seen.slow].join("\n");
    for (const why of ["another program uses the GPU", "GPU slowed down by heat", "GB of GPU memory spilled into RAM"]) expect(all).toContain(why);
    expect(events).toContain("GPU temperature");
  });
  it("stuck: says so, and an answer that was stopped has the tokens that it had", async () => {
    const p = await play("stuck"), stopped = p.page.engine.rows.filter((x) => x.stopped);
    expect([...p.seen.health]).toContain("Looks stuck");
    expect(p.events).toContain("Looks stuck");
    expect(stopped.map((x) => [x.stopped, x.gen, x.read])).toEqual(p.stage.server.jobs.filter((j) => j.hangs < Infinity).map((j) => ["client", j.gen, j.read]));
  });
  it("circles: eight equal answers, and one that is much longer than usual", async () => {
    const p = await play("circles");
    expect(p.events).toEqual(["Going in circles?"]);
    expect([...p.seen.health]).toEqual(["Long answer"]);
  });
  it("errors: tells of a wrong key and of the server's mistake", async () => {
    const p = await play("errors");
    expect(p.events).toEqual(["Wrong API key", "Server error"]);
    expect(p.page.engine.rows.flatMap((x) => x.stopped ?? [])).toEqual(["client", "error"]);
  });
  it("restart: knows what is different now, and counts what was before and after", async () => {
    const p = await play("restart", 2), { settings } = p.page.tables;
    expect(p.events).toEqual(["Server restarted", "Server restarted"]);
    expect(settings!.rows.map((r) => r.text)).toEqual(["draft max 3 → 2, + K cache q8_0, + V cache q8_0", "draft max 2 → 3", expect.stringContaining("made-up")]);
    expect(p.page.engine.stats().all.gen).toBe(p.page.engine.rows.reduce((n, x) => n + x.gen, 0));
    expect(mistakes(p.stage.server, p.page)).toEqual([]);
  });
  it("crash: finds the reason in the log of the start before", async () => {
    const p = await play("crash");
    expect(p.page.engine.events().map((e) => [e.label, e.text])).toEqual([["Server stopped with an error", "allocating 1240.00 MiB on device 0: cudaMalloc failed: out of memory"], ["Server restarted", ""]]);
    expect([...p.seen.health]).toContain("Server is off");
    expect(onPage(p)).toEqual(inLog(p.stage));
  });
  it("silence: does not take a server that says nothing for one that is off", async () => {
    const p = await play("silence");
    expect([...p.seen.health]).toContain("Not answering");
    expect(p.events).toEqual(["Not answering"]);
    expect(onPage(p)).toEqual(inLog(p.stage));
  });
  it("blind: goes on without the sensors, and knows which of them say nothing", async () => { const { seen } = await play("blind"); expect(seen.noSensors).toBe(true); expect(seen.silent).toBe(3); });
  it("sleep: knows that the model is unloaded", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    stage.server.asleep = true;
    await world.pass(30);
    expect(page.tables.server!.info.asleep).toBe(true);
    await world.play(() => new Chat(stage.server, "one", words(2000)).say(300));
    await world.pass(30);
    expect(page.tables.server!.info.asleep).toBe(false);
  });
  it("apart: the texts of slots that share nothing are held against all of their contexts", async () => {
    const { page, stage } = await play("apart"), { kpis: { context: k }, context: c } = page.look({ period: 900 });
    expect(k.nCtx).toBe(4 * stage.server.context);
    expect(k.now.reduce((n, q) => n + q.size, 0)).toBe(stage.server.held());
    expect(c!.limit).toBe(k.nCtx);
    expect(c!.most).toBeLessThan(k.nCtx);
  });
  it("older: an old LibreHardwareMonitor tells only texts, and they say the same as the numbers of a new one", () => {
    const read = (old: boolean) => { const pc = new Computer(); pc.old = old; pc.spill = 2; pc.look(0, { reads: 0, writes: 1 }); return understand(flatten(pc.look(5000, { reads: 0, writes: 1 }))); }, now = read(false), then = read(true);
    expect(Object.values(now).filter((v) => v === null)).toEqual([]);
    for (const [k, v] of Object.entries(now)) if (typeof v === "number") expect([k, then[k as keyof typeof then]]).toEqual([k, expect.closeTo(v, 0)]); else expect(then[k as keyof typeof then]).toBe(v);
  });
  it("many: a line for each of ten agents", async () => { const p = await play("many"); expect(p.seen.lanes).toBeGreaterThanOrEqual(10); });

  it.each(["plain", "older"])("%s: without a log nothing is lost and nothing counted twice", async (name) => {
    const p = await play(name, 2), { rows } = p.page.engine, { jobs } = p.stage.server, sum = (list: { gen: number; read: number }[]) => [list.reduce((n, x) => n + x.gen, 0), list.reduce((n, x) => n + x.read, 0)];
    expect(rows.every((x) => !x.log)).toBe(true);
    expect(sum(rows)).toEqual(sum(jobs));
  });
  it("bare: says what is missing, and goes on with the log", async () => { const p = await play("bare"); expect(p.seen.noMetrics).toBe(true); expect(onPage(p)).toEqual(inLog(p.stage)); });
  it("key: asks for the key, and works with it", async () => {
    const world = new World(), stage = new Stage(world, SCENES["key"]!.server);
    world.server = stage;
    const [without, page] = [await world.open(), await world.open({ key: "demo", host: "same-server" })];
    await world.play(() => new Chat(stage.server, "one", words(2000)).say(300));
    await world.pass(10);
    expect([without.live.wrongKey, without.engine.rows.length]).toEqual([true, 0]);
    expect([page.live.wrongKey, page.engine.rows.length]).toEqual([false, 1]);
  });

  it.each([7, 2, 3])("a history of some days is taken in at once, with its nights and with two people who both begin anew now and then (seed %i)", async (seed) => {
    const world = new World(), stage = new Stage(world, {}, seed), began = world.now;
    world.server = stage;
    await world.play(() => days(stage, began + 4 * 86_400_000), 5 * 86_400_000);
    const page = await openNow(world), { rows } = page.engine, { activity } = page.tables.activity!, hours = Array.from({ length: 24 }, (_, h) => activity.days.reduce((n, _d, d) => n + activity.sec[d * 24 + h]!, 0));
    expect(rows.length).toBeGreaterThan(200);
    /* a new chat that is by chance a little longer than another one was once taken for that, and all that came after it too: up to a quarter of the requests */
    expect(inWrongHands(mistakes(stage.server, page)) / rows.length).toBeLessThan(0.03);
    expect(rows.reduce((n, x) => n + x.gen, 0)).toBe(stage.server.jobs.reduce((n, j) => n + j.gen, 0));
    expect(hours.slice(2, 8).reduce((a, b) => a + b, 0)).toBe(0);
    expect(hours.slice(8, 23).filter((sec) => sec > 0).length).toBeGreaterThan(5);
  });
});

describe("agents that find each other's texts in the slots", () => {
  /** Some agents with the same long instructions and little of their own: whoever comes back takes the slot in which another one's text is, for it is alike enough. */
  async function crew(s: Stage, many: number, main: Text, agent: Text): Promise<void> {
    const c = s.chance, chat = new Chat(s.server, "main", main, c.whole(300, 5000));
    await chat.say(c.whole(300, 1500), 0, c.between(0.3, 3));
    for (let k = c.whole(1, 4); k; k--) await chat.say(c.whole(300, 1500), c.whole(80, 6000), c.between(0.2, 5));
    await chat.say(600, 700, 0.3);
    await Promise.all(Array.from({ length: many }, async (_, i) => {
      const a = new Chat(s.server, "agent " + (i + 1), agent, c.whole(200, 2500), chat);
      await a.say(c.whole(200, 1500), 0, c.between(0.2, 3));
      for (let k = c.whole(4, 12); k; k--) await a.say(c.whole(80, 1500), Math.round(80 + 8000 * c.next() ** 2.5), c.next() < 0.15 ? c.between(3, 14) : c.between(0.2, 1.5));
    }));
    await chat.say(1500, 5000, 0.5);
  }
  /* each of these was told wrongly once: up to a dozen requests went to another agent, or to one that never was */
  it.each([[8, 3], [17, 5], [19, 2], [20, 2], [24, 3], [2, 5]])("story %s with %s agents", async (seed, many) => {
    const world = new World(), stage = new Stage(world, { slots: many + 1 }, seed);
    world.server = stage;
    const watched = await world.open();
    await world.pass(2);
    await world.play(() => crew(stage, many, words(12_000 + 700 * (seed % 9)), words(4000 + 900 * (seed % 11))));
    await world.pass(30);
    for (const page of [watched, await openNow(world)]) expect(mistakes(stage.server, page)).toEqual([]);
  });
});

describe("agents that are summed up again and again", () => {
  /** They read much, and at a limit the client has each of them summed up by a request of its own: mostly right after an answer, now and then some seconds later. Then it goes on with
   * the summary in place of the text. Their numbers are those of a real evening. */
  async function crew(s: Stage, many: number, main: Text, agent: Text, limit: number): Promise<void> {
    const c = s.chance, chat = new Chat(s.server, "main", main, c.whole(300, 5000));
    await chat.say(c.whole(300, 1500), 0, c.between(0.3, 3));
    await chat.say(600, 700, 0.3);
    await Promise.all(Array.from({ length: many }, async (_, i) => {
      const a = new Chat(s.server, "agent " + (i + 1), agent, c.whole(200, 2500), chat);
      await a.say(c.whole(200, 1500), 0, c.between(0.2, 3));
      for (let k = c.whole(14, 24); k; k--) {
        await a.say(c.whole(80, 1500), Math.round(200 + 11_000 * c.next() ** 1.6), 0);
        const long = size(a.text) > limit;
        await s.sleep(long ? (c.next() < 0.88 ? c.between(0.02, 0.4) : c.between(8, 11.5)) : c.next() < 0.1 ? c.between(3, 14) : c.between(0.2, 1.5));
        if (long) await a.compact(c.whole(3000, 28_000), c.whole(1900, 9000), c.whole(9000, 24_000));
      }
    }));
    await chat.say(1500, 5000, 0.5);
  }
  /* each of these was told wrongly once: an agent was given to the chat, or two agents changed places */
  it.each([[7, 2], [16, 2], [18, 2], [33, 2], [1, 3], [3, 3], [18, 3], [22, 3]])("story %s with %s agents", async (seed, many) => {
    const world = new World(), stage = new Stage(world, {}, seed);
    world.server = stage;
    const watched = await world.open();
    await world.pass(2);
    await world.play(() => crew(stage, many, words(12_000 + 700 * (seed % 9)), words(8000 + 500 * (seed % 11)), 70_000 + 5000 * (seed % 5)));
    await world.pass(30);
    for (const page of [watched, await openNow(world)]) expect(mistakes(stage.server, page)).toEqual([]);
  });
});
