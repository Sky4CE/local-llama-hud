import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromEngine, Live } from "../src/shared/protocol.ts";
import { dayKey } from "../src/shared/format.ts";
import { reply } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { begin, Chat, openNow, type Server, tasksOf, words } from "./story.ts";
import { type Tab, World } from "./world.ts";

/* What goes wrong at the server, and what the page says about it then: no more and no less than there was. Each of these was told wrongly once. */

afterEach(() => { vi.unstubAllGlobals(); });
const MAIN = words(12_000), OTHER = words(9000);

/** Collects something out of every picture of the present that the page gets. */
function listen<T>(page: Tab, what: (l: Live) => T | null): T[] {
  const out: T[] = [], before = page.onHear;
  page.onHear = (m: FromEngine) => { before(m); if (m.type === "live") { const v = what(m); if (v !== null) out.push(v); } };
  return out;
}
const alarms = (page: Tab): string[] => { const out: string[] = [], before = page.onHear; page.onHear = (m) => { before(m); if (m.type === "sound") out.push(m.tune); }; return out; };

describe("a request that does not fit into the context", () => {
  /** A chat of 90,000 of 100,000 tokens whose next request is refused. */
  async function grown(s: Server, small = false): Promise<Chat> {
    const main = new Chat(s, "main", MAIN);
    await main.say(500, 20_000, 2);
    await main.work(4, 500, 14_000, 2);
    /* its text goes to RAM as soon as another request begins, such as one that asks for a title: so the server has to fetch it before it can refuse */
    if (small) { await s.ask(null, words(600), 20); await s.clock.sleep(2); }
    expect(await main.say(500, 20_000)).toBe(false);
    return main;
  }
  it.each([["right after the last one", false], ["after a small one beside it", true]])("counts nothing, and the page says why the client has stopped: %s", async (_when, small) => {
    const { world, server, page } = await begin({ context: 100_000 });
    await world.play(() => grown(server, small));
    await world.pass(10);
    expect(page.live.health).toMatchObject({ kind: "full", level: "bad" });
    expect(page.engine.rows.length).toBe(server.jobs.length);
    expect(page.engine.rows.filter((x) => x.stopped)).toEqual([]);
    expect(page.look().read.facts!.hi).toBeLessThan(20_000);
  });
  it("is told by a page that is opened only afterwards too", async () => {
    const { world, server } = await begin({ context: 100_000 });
    await world.play(() => grown(server));
    await world.pass(20);
    expect((await openNow(world)).live.health).toMatchObject({ kind: "full", level: "bad" });
  });
  it("is no reason for an alarm any more as soon as a new chat has begun", async () => {
    const { world, server, page } = await begin({ context: 100_000 });
    await world.play(() => grown(server));
    await world.pass(10);
    const tunes = alarms(page), labels = listen(page, (l) => l.health.label || null);
    await world.play(() => new Chat(server, "new", MAIN, 900).work(20, 400, 900, 3));
    expect([tunes.filter((t) => t === "alarm"), labels]).toEqual([[], []]);
  });
  it("is told softly while another chat goes on, in its pauses too", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), other = new Chat(server, "other", OTHER);
    await world.play(async () => { await grown(server); await other.say(300); });
    await world.pass(8);
    const tunes = alarms(page), kinds = listen(page, (l) => l.health.kind);
    await world.play(() => other.work(6, 400, 900, 3));
    expect([tunes.filter((t) => t === "alarm"), kinds.filter((k) => k === "full")]).toEqual([[], []]);
  });
  it("comes with a warning before, that stays between two requests: else the whole page would move with every one of them", async () => {
    const { world, server, page } = await begin({ context: 100_000 });
    let banners: boolean[] = [];
    await world.play(async () => {
      const main = new Chat(server, "main", MAIN);
      await main.say(500, 20_000, 2);
      await main.work(4, 500, 14_000, 2);
      banners = listen(page, (l) => !!l.health.more);
      await main.work(12, 300, 100, 3);
    });
    expect(banners.length).toBeGreaterThan(30);
    expect(banners.filter((on, i) => i > 0 && on !== banners[i - 1]).length).toBeLessThanOrEqual(1);
  });
});

describe("an answer that the client has stopped", () => {
  it("was read as long and written as fast as the log says", async () => {
    const { world, server, page } = await begin();
    await world.play(async () => {
      const main = new Chat(server, "main", MAIN);
      await main.say(500, 20_000, 2);
      void main.say(60_000, 3000);
      await world.sleep(100);
      server.stop(server.jobs.at(-1)!);
    });
    await world.pass(5);
    const x = page.engine.rows.at(-1)!, j = server.jobs.at(-1)!;
    expect(x).toMatchObject({ stopped: "client", gen: j.gen });
    expect(x.readSec).toBeCloseTo(j.readMs / 1000, 0);
    expect(x.tps).toBeCloseTo(200, -1);
  });
  it("does not count as one without guesses", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open(), perStep = () => page.look().kpis.draft.perStep!;
    let before = 0;
    await world.play(async () => {
      const main = new Chat(stage.server, "main", MAIN);
      await main.work(8, 700, 1500, 1);
      before = perStep();
      void main.say(40_000, 1500);
      await world.sleep(60);
      stage.server.stop(stage.server.jobs.at(-1)!);
    });
    await world.pass(6);
    /* every answer has its own steps, whether the log or the counters were asked first, and the one that was stopped has none */
    const { rows } = page.engine;
    expect(rows.slice(0, -1).map((x) => x.steps)).toEqual(rows.slice(0, -1).map((x) => x.gen - x.acc!));
    expect(rows.at(-1)!.steps).toBe(undefined);
    expect(page.engine.rows.at(-1)!.stopped).toBe("client");
    expect(before).toBeGreaterThan(1.8);
    expect(perStep()).toBeCloseTo(before, 1);
  });
});

describe("the work of the server is not that of somebody else", () => {
  /** A page with the sensors of the computer, and everything it says about what the graphics card does. */
  async function watch(o: ConstructorParameters<typeof Stage>[1] = {}) {
    const world = new World(), stage = new Stage(world, o);
    world.server = stage;
    const page = await world.open({ monitor: true }), said = listen(page, (l) => (l.activity.includes("something else") ? l.activity : null)), main = new Chat(stage.server, "main", MAIN);
    await world.pass(3);
    await world.play(() => main.say(500, 1500, 20));
    return { world, stage, said, main };
  }
  it("after an answer that was stopped", async () => {
    const { world, stage, said, main } = await watch();
    await world.play(async () => { void main.say(9000, 1500); await world.sleep(30); stage.server.stop(stage.server.jobs.at(-1)!); });
    await world.pass(20);
    expect(said).toEqual([]);
  });
  it("after it went down in the middle of one", async () => {
    const { world, stage, said, main } = await watch();
    await world.play(async () => { void main.say(9000, 1500); await world.sleep(30); await stage.restart(12, {}, "CUDA error: out of memory"); });
    await world.pass(40);
    expect(said).toEqual([]);
  });
  it("where it does not show its slots", async () => {
    const { world, said, main } = await watch({ noSlots: true, silent: true });
    await world.play(async () => { void main.say(9000, 1500); await world.sleep(30); });
    expect(said).toEqual([]);
  });
  it("counter-test: but it is said when something else has the card", async () => {
    const { world, stage, said } = await watch();
    stage.computer.other = 60;
    await world.pass(30);
    expect(said.length).toBeGreaterThan(5);
  });
});

describe("a server that is not there", () => {
  it("has nobody waiting for one of its slots", async () => {
    const world = new World(), stage = new Stage(world, { slots: 2 });
    world.server = stage;
    const page = await world.open();
    await world.play(async () => { for (const name of ["one", "two", "three", "four"]) void new Chat(stage.server, name, OTHER).say(9000); await world.sleep(10); });
    expect(page.live.waiting).toBe(2);
    stage.line = "refused";
    await world.pass(20);
    expect([page.live.connected, page.live.waiting]).toEqual(["off", 0]);
  });
  it("loads its model, which is not idle, and nothing is generated in its slots", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    await world.play(async () => { const main = new Chat(stage.server, "main", MAIN); await main.work(2, 500, 1500); void main.say(9000); await world.sleep(8); });
    /* it goes down in the middle of an answer and is started again: for a minute it says 503 to everything */
    void stage.restart(6, { loads: 60_000 }, "CUDA error: out of memory");
    await world.pass(30);
    expect(page.live.health).toMatchObject({ kind: "loading", label: "Loading model" });
    expect(page.live.health.sub).toMatch(/^for 2\ds$/);
    expect(page.tables.slots!.slots.map((s) => [s.state, s.holds])).toEqual(Array(4).fill(["free", 0]));
    /* somebody opens the page only now */
    const later = await world.open({ host: "same-server" });
    await world.pass(3);
    expect(later.live.health.label).toBe("Loading model");
    await world.pass(40);
    expect([page.live.health.kind, page.live.connected]).toEqual(["ok", "on"]);
  });
  it("leaves no time to the tools of the client: neither in a narrow stretch nor in a wide one, now or after its log has gone", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    let off = 0;
    await world.play(async () => {
      await new Chat(stage.server, "main", MAIN).work(3, 600, 1500, 1);
      off = world.now;
      await stage.restart(50, { loads: 20_000 });
      await new Chat(stage.server, "new", MAIN).work(3, 600, 1500, 1);
    });
    await world.pass(5);
    const tools = (from: number, to: number) => page.look({ range: { from, to } }).kpis.time.tools, whole = page.look({ period: 300 }).kpis.time.tools;
    /* a second in each pause of the two chats, but not the 70 seconds between them */
    expect(whole).toBeGreaterThan(3);
    expect(whole).toBeLessThan(8);
    expect(tools(off + 2000, off + 40_000)).toBe(0);
    expect(tools(off + 65_000, off + 69_000)).toBe(0);
    page.engine.log.runs.length = 0;
    expect(tools(off + 2000, off + 40_000)).toBe(0);
  });
});

describe("a page that is opened for the first time", () => {
  it("shows at once what is in the log, also where nobody writes a start.txt", async () => {
    const { world, server } = await begin();
    world.server = { answer: (path, method, range) => (path.startsWith("/start") ? reply("{}", 404) : server.answer(path, method, range)) };
    await world.play(() => new Chat(server, "main", MAIN).work(6, 500, 1500));
    await world.pass(600);
    const page = await openNow(world), last = server.jobs.at(-1)!;
    expect([page.engine.rows.length, tasksOf(page)]).toEqual([6, "Main 6"]);
    expect(Math.abs(page.engine.rows.at(-1)!.t - server.began - last.to)).toBeLessThan(1500);
  });
  it("counts all time since the first day that is in it", async () => {
    const { world, server, page } = await begin();
    await world.play(() => new Chat(server, "main", MAIN).work(3, 400, 1500));
    await world.close(page);
    /* three days later, on which nobody has looked */
    await world.asleep(() => world.sleep(3 * 86_400));
    const { tokens } = (await openNow(world)).look({ period: 7 * 86_400 }).kpis;
    expect([tokens.allGen, tokens.since]).toEqual([1200, dayKey(server.began)]);
  });
});
