import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromEngine, ToEngine } from "../src/shared/protocol.ts";
import { Stage } from "../tools/scenes.ts";
import { reply, type Reply } from "../tools/llama.ts";
import { begin, Chat, mistakes, Server, tasksOf, words } from "./story.ts";
import { type Answering, type Tab, World } from "./world.ts";

/* What comes from outside, each in a bad mood: the network, the log, the browser's storage and the clock. Nothing may be lost then and nothing counted twice, for the totals
 * are kept for ever. Each of these went wrong once. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});
const MAIN = words(12_000), DAY = 86_400_000, chat = (s: Server, name: string): Chat => new Chat(s, name, MAIN);
/** What the servers have done, and what the page has counted. */
const truth = (...servers: Server[]) => { const l = servers.flatMap((s) => s.jobs.filter((j) => j.to < Infinity && j.gen)); return { n: l.length, gen: l.reduce((n, j) => n + j.gen, 0) }; };
const counted = ({ engine }: Tab) => { const { n, gen } = engine.stats().all; return { n, gen }; };
/** Requests that stand at a wrong moment, more than a second off. */
const moved = (page: Tab, ...servers: Server[]): number => servers.flatMap((s) => s.jobs.filter((j) => j.to < Infinity && j.gen && !page.engine.rows.some((x) => x.task === j.task && x.gen === j.gen && Math.abs(x.t - s.began - j.to) < 1000))).length;
type Way = (path: string, method: string, range?: string) => ReturnType<Answering["answer"]> | undefined;
/** The network has its own mind about some of what is asked; undefined = the server answers as always. */
function between(world: World, server: () => Answering | null, way: Way): void { world.server = { answer: (path, method, range, key) => { const own = way(path, method, range); return own === undefined ? server()?.answer(path, method, range, key) ?? null : own; } }; }
const without = (r: ReturnType<Answering["answer"]>, header: string): ReturnType<Answering["answer"]> => { if (r === null || r === "silent") return r; const { [header]: _gone, ...headers } = r.headers; return { ...r, headers }; };
const LOADING: Reply = reply(JSON.stringify({ error: { message: "Loading model", type: "unavailable_error", code: 503 } }), 503, { "Content-Type": "application/json" });

describe("a start of the server that nobody has seen", () => {
  it.each(["asleep", "paused"])("is noticed after the page was %s, though the new log is longer already than the old one was", async (how) => {
    const world = new World(), one = new Server(world), page = await world.open();
    world.server = one;
    await world.pass(3);
    await world.play(() => chat(one, "before").work(6, 500, 1500));
    await world.pass(10);
    let two = one;
    const night = async () => { await world.sleep(100); world.server = null; await world.sleep(60); two = new Server(world, { before: one }); world.server = two; await world.sleep(20); await chat(two, "after").work(12, 410, 1510); await world.sleep(100); };
    if (how === "asleep") await world.asleep(night); else { page.tell({ type: "set", paused: true }); await world.play(night); page.tell({ type: "set", paused: false }); }
    await world.pass(20);
    await world.play(() => chat(two, "later").work(3, 310, 1010));
    await world.pass(20);
    expect([counted(page), tasksOf(page), moved(page, one, two)]).toEqual([truth(one, two), "Main 6; Main 12; Main 3", 0]);
    /* and nothing of it is counted once more when its log becomes the old one */
    world.server = null;
    await world.pass(20);
    const three = world.server = new Server(world, { before: two });
    await world.play(() => chat(three, "evening").work(2, 210, 700));
    await world.pass(20);
    expect(counted(page)).toEqual(truth(one, two, three));
  });
});

describe("a log that cannot be read at once", () => {
  /** The page was closed while a chat went on, and is opened again: what it has counted in the end, how many requests it has, and what it has counted the next time. `when` = how it goes on
   * from there. */
  async function closed(when: (w: { world: World; server: Server; bad: (way: Way | null) => void }) => Promise<Tab>) {
    const world = new World(), server = new Server(world);
    let way: Way | null = null;
    between(world, () => server, (...x) => way?.(...x));
    const first = await world.open();
    await world.pass(3);
    await world.play(() => chat(server, "before").work(3, 500, 1500));
    await world.pass(10);
    await world.close(first);
    await world.play(() => chat(server, "at night").work(40, 500, 1500));
    await world.pass(60);
    const page = await when({ world, server, bad: (w) => { way = w; } });
    await world.pass(60);
    const told = [counted(page), page.engine.rows.length], all = truth(server);
    await world.close(page);
    return { told: [...told, counted(await world.open())], real: [all, all.n, all] };
  }
  it("because the network comes a second after the page: what was done while it was closed is counted all the same", async () => {
    const { told, real } = await closed(async ({ world, server, bad }) => {
      void chat(server, "morning").work(20, 200, 800, 0.4);
      await world.pass(2);
      bad(() => null);
      const page = await world.open();
      await world.pass(1);
      bad(null);
      return page;
    });
    expect(told).toEqual(real);
  });
  it("because the model is still being loaded", async () => {
    const { told, real } = await closed(async ({ world, server, bad }) => {
      bad(() => LOADING);
      const page = await world.open();
      await world.pass(8);
      bad(null);
      await world.pass(0.3);
      await world.play(() => server.ask(null, words(600), 100));
      await world.pass(10);
      await world.play(() => chat(server, "morning").work(4, 200, 800, 0.4));
      return page;
    });
    expect(told).toEqual(real);
  });
  it("because the first part of it is cut off", async () => {
    const { told, real } = await closed(async ({ world, server, bad }) => {
      void chat(server, "morning").work(12, 200, 800, 0.4);
      let cut = false;
      bad((_path, _method, range) => { if (!range || range.startsWith("bytes=0-4095") || cut) return undefined; cut = true; return null; });
      const page = await world.open();
      await world.pass(1);
      return page;
    });
    expect(told).toEqual(real);
  });
  it("is not given up because some looks at it have failed", async () => {
    const { world, server, page } = await begin();
    let bad = false;
    between(world, () => server, (path) => (bad && path === "/server.log" ? null : undefined));
    void chat(server, "main").work(30, 300, 800, 0.7);
    await world.pass(12); bad = true; await world.pass(12); bad = false; await world.pass(80);
    expect(page.engine.log.exact).toBe(true);
    expect(counted(page)).toEqual(truth(server));
  });
  it("does not hold up the page when a look at it gets no answer", async () => {
    const { world, server, page } = await begin();
    let silent = false, last = 0, longest = 0;
    between(world, () => server, () => (silent ? "silent" : undefined));
    void chat(server, "main").work(60, 300, 800, 0.7);
    await world.pass(12); silent = true; await world.pass(6); silent = false;
    last = world.now;
    page.onHear = (m) => { if (m.type === "live") { longest = Math.max(longest, world.now - last); last = world.now; } };
    await world.pass(60);
    expect(longest / 1000).toBeLessThan(6);
    expect(counted(page)).toEqual(truth(server));
  });
  it("because one single question got lost while the network came up: not even what was in the log before is missing then", async () => {
    for (const lost of ["/server-old.log", "/server.log", "/start.txt"]) {
      const world = new World(), stage = new Stage(world), first = stage.server;
      let left = 0;
      between(world, () => stage, (path) => (path === lost && left-- > 0 ? null : undefined));
      const page = await world.open();
      await world.pass(3);
      await world.play(() => new Chat(first, "one", words(9000)).work(2, 400, 900, 2));
      await world.pass(6);
      await world.close(page);
      await world.play(async () => { await new Chat(first, "evening", words(8000)).work(12, 300, 900, 2); await world.sleep(20); await stage.restart(10, { loads: 3000 }); await new Chat(stage.server, "morning", words(8000)).work(2, 300, 900, 2); });
      left = 1;
      const next = await world.open();
      await world.pass(40);
      expect(counted(next), lost).toEqual(truth(first, stage.server));
      vi.unstubAllGlobals();
    }
  });
  it("at once puts no request on a wrong moment: the counters have gone on meanwhile", async () => {
    const world = new World(), server = new Server(world);
    between(world, () => server, (path, method, range) => { const a = path === "/server.log" ? server.answer(path, method, range) : undefined; return a ? { ...a, after: 2000 } : undefined; });
    const page = await world.open();
    await world.pass(20);
    await world.play(() => chat(server, "one").work(20, 500, 700, 9));
    await world.pass(20);
    const off = server.jobs.map((j) => Math.abs(page.engine.rows.find((x) => x.task === j.task)!.t - server.began - j.to) / 1000);
    expect(Math.max(...off)).toBeLessThan(2.1);
  });
  it("for two visits: what was done between them is counted as soon as it can be read, and what was counted without it is not counted again", async () => {
    const world = new World(), server = new Server(world);
    let hidden = true;
    between(world, () => server, (path) => (hidden && /server|start/.test(path) ? null : undefined));
    const one = await world.open();
    await world.pass(3);
    await world.play(() => chat(server, "first visit").work(5, 300, 900, 1.5));
    await world.pass(5);
    await world.close(one);
    await world.play(() => chat(server, "closed").work(7, 310, 910, 1.5));
    await world.pass(5);
    const two = await world.open();
    await world.pass(3);
    await world.play(() => chat(server, "second visit").work(3, 320, 920, 1.5));
    await world.pass(5);
    expect(counted(two).n).toBe(8);
    hidden = false;
    await world.pass(20);
    await world.play(() => chat(server, "with the log").work(2, 330, 930, 1.5));
    await world.pass(20);
    expect(counted(two)).toEqual(truth(server));
  });
  it.each([["for good", 1e9], ["for ten minutes", 600_000]])("any more, %s: it goes on without the log, and counts nothing twice should that come back", async (_how, long) => {
    const world = new World(), server = new Server(world), page = await world.open({ hidden: true });
    let from = Infinity, stop = false;
    /* the server still says that there is a log, but nobody gets to read it */
    between(world, () => server, (path, method) => (path === "/server.log" && method === "GET" && world.now >= from && world.now < from + long ? null : undefined));
    await world.pass(3);
    for (const [i, name] of ["a", "b", "c"].entries()) void (async () => { const c = chat(server, name); while (!stop) { if (c.text.length > 60) c.text = c.text.slice(0, 3); await c.say(300 + i * 90, 500, 1 + i * 0.37); } })();
    await world.pass(20);
    from = world.now;
    await world.pass(580);
    const { gen } = truth(server);
    /* a minute goes by before it gives the log up: that is told as soon as this can be read */
    expect(counted(page).gen / gen).toBeGreaterThan(0.8);
    expect(counted(page).gen).toBeLessThanOrEqual(gen);
    await world.pass(120);
    stop = true;
    await world.pass(60);
    if (long < 1e9) expect(counted(page).gen).toBe(truth(server).gen); else expect(counted(page).gen / truth(server).gen).toBeGreaterThan(0.8);
  });
  it("in parts comes from the web server of the page only if nobody else has it: that one sends all of it at every look", async () => {
    for (const own of [true, false]) {
      const world = new World(), server = new Server(world), bases = ["http://web/hud/", "http://server/"];
      between(world, () => server, (path, method) => (path === "/hud/server.log" ? server.answer("/server.log", method) : path === "/server.log" && !own ? reply("", 404) : undefined));
      await world.play(() => chat(server, "before").work(5, 500, 1500));
      const page = await world.open({ bases });
      await world.pass(5);
      await world.play(() => chat(server, "now").work(6, 400, 1500, 1));
      await world.pass(20);
      expect([page.engine.log.url, counted(page)]).toEqual([own ? "http://server/server.log" : "http://web/hud/server.log", truth(server)]);
      vi.unstubAllGlobals();
    }
  });
  it("is not put on another day by a start file that was left from an earlier start", async () => {
    const world = new World(), server = new Server(world);
    between(world, () => server, (path, method) => { if (path !== "/start.txt") return undefined; const r = server.answer(path, method); return { ...r, headers: { ...r.headers, "Last-Modified": new Date(server.began - 6 * DAY).toUTCString() } }; });
    await world.play(() => chat(server, "one").work(5, 500, 1500));
    await world.pass(60);
    const page = await world.open();
    await world.pass(20);
    expect([counted(page), moved(page, server)]).toEqual([truth(server), 0]);
    /* whose options are in there nobody knows either */
    expect(page.engine.log.run!.args).toBe(null);
  });
  it("keeps the options of a start file that is some seconds older than the log: the server takes its time to begin", async () => {
    const world = new World(), server = new Server(world);
    between(world, () => server, (path, method) => { if (path !== "/start.txt") return undefined; const r = server.answer(path, method); return { ...r, headers: { ...r.headers, "Last-Modified": new Date(server.began - 9000).toUTCString() } }; });
    await world.play(() => chat(server, "one").work(5, 500, 1500));
    await world.pass(60);
    const page = await world.open();
    await world.pass(20);
    expect([page.engine.log.run!.args?.["parallel"], moved(page, server)]).toEqual(["4", 0]);
  });
  it("counts the requests of now, though nobody knows when those in the log before it were", async () => {
    const world = new World(), old = new Server(world);
    await world.play(() => chat(old, "before").work(5, 500, 1500));
    const server = new Server(world, { before: old });
    between(world, () => server, (path, method, range) => without(server.answer(path, method, range), "Last-Modified"));
    await world.pass(5);
    const page = await world.open();
    await world.pass(5);
    await world.play(() => chat(server, "now").work(8, 400, 1500));
    await world.pass(60);
    expect(page.engine.rows.length).toBe(8);
    expect(page.engine.log.queue).toEqual([]);
  });
  it("comes whole each time where the web server knows no parts", async () => {
    const world = new World(), server = new Server(world);
    between(world, () => server, (path, method) => (path.startsWith("/server") ? server.answer(path, method) : undefined));
    await world.play(() => chat(server, "before").work(5, 500, 1500));
    const page = await world.open();
    await world.pass(5);
    await world.play(() => chat(server, "now").work(12, 400, 1500, 1));
    await world.pass(60);
    expect(counted(page)).toEqual(truth(server));
  });
  it("may have a line that is longer than all that is read at once", async () => {
    const world = new World(), server = new Server(world);
    world.server = server;
    await world.play(async () => { await chat(server, "before").work(3, 500, 1500); server.say("I srv  a request with a picture: " + "x".repeat(9_000_000)); await chat(server, "after").work(4, 500, 1500); });
    const page = await world.open();
    await world.pass(10);
    expect(counted(page)).toEqual(truth(server));
  });
});

describe("what is asked and not answered as usual", () => {
  it("is no sign that the server is off while it reads a prompt slowly: about its slots it answers only between two batches", async () => {
    const world = new World(), began = world.now, BATCH = 20_500, FIRST = 4000, kinds = new Set<string>(), labels = new Set<string>(), phases = new Set<string>();
    /* a computer without a graphics card: 100 tokens a second */
    const now = () => world.now - began, reads = () => now() >= FIRST, after = () => (reads() ? BATCH - (now() - FIRST) % BATCH + 5 : 0), read = () => Math.floor((now() - FIRST) / BATCH) * 2048;
    world.server = { answer: (path) => (path === "/metrics" ? { ...reply("llamacpp:tokens_predicted_total 0\nllamacpp:tokens_predicted_seconds_total 0\nllamacpp:requests_processing 1\n"), after: after() }
      : path === "/slots" ? { ...reply(JSON.stringify([{ id: 0, n_ctx: 65_536, is_processing: reads(), id_task: reads() ? 7 : -1, n_prompt_tokens: read(), n_prompt_tokens_processed: read(), n_prompt_tokens_cache: 0, next_token: [{ n_decoded: 0 }] }])), after: after() }
      : path === "/health" ? reply('{"status":"ok"}') : reply("{}", 404)) };
    const page = await world.open();
    page.onHear = (m) => { if (m.type === "live") { kinds.add(m.health.kind); labels.add(m.health.label); if (now() > 26_000) phases.add(m.phase); } };
    await world.pass(170);
    expect([...kinds].sort()).toEqual(["ok", "silent"]);
    expect([...labels].sort()).toEqual(["", "Busy"]);
    expect([...phases]).toEqual(["reading"]);
  });
  it("but in the end it is one: whoever answers only that he is there for minutes hangs", async () => {
    const { world, server, page } = await begin();
    between(world, () => server, (path) => (path === "/health" ? undefined : "silent"));
    void chat(server, "main").say(300);
    await world.pass(60);
    expect(page.live.health.label).toBe("Busy");
    await world.pass(180);
    expect(page.live.health).toMatchObject({ level: "bad", label: "Not answering" });
  });
  it.each(["", "<!doctype html><title>Please wait</title>"])("is no start of the server when somebody else answers, and nothing is counted twice: '%s'", async (body) => {
    const world = new World(), server = new Server(world, { silent: true });
    let bad = false;
    between(world, () => server, (path) => (path === "/metrics" && bad ? (bad = false, reply(body)) : undefined));
    const page = await world.open();
    await world.pass(3);
    await world.play(() => chat(server, "one").work(10, 500, 1500, 1));
    await world.pass(5); bad = true; await world.pass(5);
    await world.play(() => chat(server, "two").work(3, 400, 1500, 1));
    await world.pass(10);
    expect(counted(page)).toEqual(truth(server));
    expect(page.engine.events().map((e) => e.kind)).not.toContain("restart");
  });
  it("is counted also when it is asked only once a minute", async () => {
    const { world, server, page } = await begin({ silent: true }, { poll: 60_000 });
    await world.pass(70);
    await world.play(() => chat(server, "main").work(40, 500, 1500, 5));
    await world.pass(200);
    expect(counted(page).gen).toBe(truth(server).gen);
  });
});

describe("the browser and its clock", () => {
  it("shows the history also when the disk is full and nothing can be put together any more", async () => {
    const world = new World(), server = new Server(world), first = await world.open();
    world.server = server;
    await world.pass(3);
    await world.play(() => chat(server, "one").work(5, 500, 1500, 1));
    await world.pass(70);
    await world.close(first);
    world.skew = 5 * DAY;
    world.full = true;
    const page = await world.open();
    await world.pass(10);
    expect(page.engine.archive.ready).toBe(true);
    expect(page.look({ period: 7 * 86_400 }).kpis.requests).toBe(5);
  });
  it("goes on drawing when the clock is set back by an hour", async () => {
    const { world, server, page } = await begin();
    await world.play(() => chat(server, "one").work(8, 500, 1500, 1));
    world.skew = -3_600_000;
    await world.play(() => chat(server, "two").work(10, 500, 1500, 1));
    expect(Math.abs(page.frame.to - (world.now + world.skew))).toBeLessThan(2000);
  });
  it("opens the database anew when it was closed, as when the data of the browser are cleared", async () => {
    const { world, server, page } = await begin();
    await world.play(() => chat(server, "one").work(3, 500, 1500, 1));
    await world.pass(5);
    world.forget();
    await world.play(() => chat(server, "two").work(4, 500, 1500, 1));
    await world.pass(5);
    expect(page.engine.rows.length).toBe(7);
    expect(world.stores.get("requests")!.size).toBe(4);
  });
  it("does not bring back events that were cleared, when another tab takes over", async () => {
    const { world, server, page: first } = await begin(), second = await world.open(), labels = (p: Tab) => p.engine.events().map((e) => e.label);
    await world.play(() => chat(server, "one").work(2, 400, 900, 2));
    server.say("W srv  middleware_va: unauthorized: Invalid API Key");
    await world.pass(8);
    expect(labels(second)).toEqual(["Wrong API key"]);
    first.tell({ type: "order", order: { do: "clearEvents" } });
    await world.pass(600);
    await world.close(first);
    second.tell({ type: "set", writer: true });
    await world.play(() => chat(server, "two").say(400));
    await world.pass(8);
    expect(labels(second)).toEqual([]);
  });
  it("clears the events for all tabs, also from one that does not count", async () => {
    const { world, server, page } = await begin(), second = await world.open();
    world.server = null; await world.pass(40); world.server = server; await world.pass(10);
    expect(page.tables.events!.events.length).toBe(1);
    second.tell({ type: "order", order: { do: "clearEvents" } });
    await world.pass(5);
    expect(page.tables.events!.events).toEqual([]);
  });
});

describe("the way into the engine", () => {
  /** What the page says to it first. */
  const START = { type: "start", params: { server: "http://server", key: "", monitor: null, log: null, poll: 1000, bases: ["http://server/"] }, store: [], writer: true, hidden: false,
    view: { period: 300, range: null, stage: 600, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false } } satisfies ToEngine;
  it("is a worker of its own, which gives its arrays away instead of copying them", async () => {
    vi.resetModules();
    const world = new World(), server = new Server(world), said: { m: FromEngine; given: number }[] = [], scope = globalThis as unknown as { onmessage: ((e: { data: ToEngine }) => void) | null; engine?: unknown };
    world.server = server;
    vi.stubGlobal("postMessage", (m: FromEngine, { transfer }: { transfer: Transferable[] }) => { said.push({ m, given: transfer.length }); });
    vi.stubGlobal("onmessage", null);
    vi.stubGlobal("engine", undefined);
    await import("../src/engine/worker.ts");
    scope.onmessage!({ data: START });
    await world.play(() => chat(server, "one").say(300));
    await world.pass(3);
    const frame = said.findLast(({ m }) => m.type === "frame")!;
    expect(said.some(({ m }) => m.type === "live" && m.log)).toBe(true);
    expect([frame.given > 10, typeof scope.engine]).toEqual([true, "object"]);
  });
  it("is a port of the page where no worker is allowed", async () => {
    vi.resetModules();
    const world = new World(), said: FromEngine[] = [], port: { send: (m: FromEngine) => void; receive?: (m: ToEngine) => void } = { send: (m) => { said.push(m); } };
    world.server = new Server(world);
    vi.stubGlobal("enginePort", port);
    vi.stubGlobal("engine", undefined);
    await import("../src/engine/worker.ts");
    port.receive!(START);
    await world.pass(3);
    expect([said.some((m) => m.type === "live"), said.some((m) => m.type === "frame")]).toEqual([true, true]);
  });
  it("says so when it cannot begin", async () => {
    vi.resetModules();
    const world = new World(), said: FromEngine[] = [];
    world.server = new Server(world);
    const { inside, receive } = await import("../src/engine/main.ts");
    inside.env.send = (m) => { said.push(m); };
    receive({ ...START, params: null as never });
    await world.pass(1);
    expect(said).toEqual([{ type: "failed", text: expect.stringMatching(/^The page could not start: TypeError/) as string }]);
    expect(trouble.mock.calls.splice(0).length).toBe(1);
  });
});

describe("what is asked every second", () => {
  it("is never asked for twice at the same time, not even in the first moments", async () => {
    for (const options of [{}, { silent: true }, { sleeps: 60 }]) {
      const world = new World(), stage = new Stage(world, options), open = new Map<string, number>(), twice: string[] = [];
      world.server = stage;
      await world.play(() => chat(stage.server, "before").work(4, 400, 900, 2));
      void chat(stage.server, "now").say(5000);
      const ask = fetch;
      vi.stubGlobal("fetch", (url: string, how?: RequestInit) => {
        const path = new URL(url).pathname, n = (open.get(path) ?? 0) + 1;
        open.set(path, n);
        if (n > 1 && /slots|metrics/.test(path)) twice.push(path);
        /* a slow network: every answer takes a while */
        return world.sleep(0.3).then(() => ask(url, how)).finally(() => { open.set(path, open.get(path)! - 1); });
      });
      await world.open();
      await world.pass(40);
      expect(twice).toEqual([]);
      vi.unstubAllGlobals();
    }
  });
});

describe("a model that is unloaded after a rest", () => {
  /** How often it was loaded again from now on. */
  const wakes = (server: Server): () => number => { const told = vi.spyOn(server, "say"); return () => told.mock.calls.filter(([text]) => text.includes("exiting sleeping state")).length; };
  /* whoever asks for the slots wakes it, and its rest begins anew: a page that asks every second would never let it sleep */
  it.each([["told by its start file", { sleeps: 60 }], ["of which nothing is known", { sleeps: 60, silent: true }]])("may sleep though the page is open, %s", async (_how, options) => {
    const world = new World(), stage = new Stage(world, options), { server } = stage, one = chat(server, "one");
    world.server = stage;
    const page = await world.open();
    await world.play(() => one.work(3, 400, 900, 2));
    await world.pass(5);
    expect([server.asleep, page.live.held > 10_000, page.live.phase]).toEqual([false, true, "idle"]);
    await world.pass(100);
    expect([server.asleep, page.tables.server!.info.asleep]).toEqual([true, true]);
    /* and it is left alone; what it held is gone with it */
    await world.pass(1200);
    expect([server.asleep, page.live.held, page.live.connected, page.live.health.label]).toEqual([true, 0, "on", ""]);
    /* the next request wakes it, and nothing of that one is missing */
    await world.play(() => one.work(2, 400, 900, 2));
    await world.pass(12);
    expect([server.asleep, page.tables.server!.info.asleep, page.live.held > 10_000]).toEqual([false, false, true]);
    expect(counted(page)).toEqual(truth(server));
  });
  it.each([["with a log", false], ["without", true]])("is not woken by a page that is opened, %s", async (_how, silent) => {
    const world = new World(), stage = new Stage(world, { sleeps: 60, silent }), { server } = stage;
    world.server = stage;
    await world.play(async () => { await chat(server, "one").say(400); await world.sleep(90); });
    expect(server.asleep).toBe(true);
    const woken = wakes(server), page = await world.open();
    await world.pass(120);
    expect(woken()).toBe(0);
    /* without a log nobody can tell what was before */
    expect([server.asleep, page.tables.server!.info.asleep, counted(page)]).toEqual([true, true, silent ? { n: 0, gen: 0 } : truth(server)]);
  });
  it("is watched every second as long as it is at work, and where it never sleeps at any time", async () => {
    for (const [options, idle] of [[{ sleeps: 600 }, 0], [{}, 10]] as const) {
      const world = new World(), stage = new Stage(world, options), asked: string[] = [];
      world.server = stage;
      world.onAsk = (url) => { asked.push(new URL(url).pathname); };
      const page = await world.open(), looks = async (): Promise<number> => { asked.length = 0; await world.pass(10); return asked.filter((p) => p === "/slots").length; };
      await world.pass(5);
      expect(Math.abs(await looks() - idle)).toBeLessThanOrEqual(1);
      void chat(stage.server, "one").say(6000);
      await world.pass(2);
      expect(await looks()).toBeGreaterThanOrEqual(9);
      expect(page.live.phase).toBe("generating");
      vi.unstubAllGlobals();
    }
  });
  it.each([["at once", 0.3, 0], ["and loads its model for a while", 0.3, 9000], ["after some time", 20, 5000]])("holds nothing any more when the server is started again %s", async (_how, away, loads) => {
    const world = new World(), stage = new Stage(world, { sleeps: 600 }), page = await world.open();
    world.server = stage;
    await world.play(() => chat(stage.server, "one").work(3, 400, 900, 2));
    await world.pass(8);
    expect(page.live.held).toBeGreaterThan(10_000);
    await world.play(() => stage.restart(away, { sleeps: 600, loads }));
    await world.pass(8);
    expect([stage.server.held(), page.live.held, page.live.connected]).toEqual([0, 0, "on"]);
  });
  it.each([["with a log", false], ["without", true]])("is not woken by a call that got lost, %s", async (_how, silent) => {
    const world = new World(), stage = new Stage(world, { sleeps: 60, silent });
    world.server = stage;
    await world.open();
    await world.pass(3);
    await world.play(() => new Chat(stage.server, "one", words(9000)).work(2, 300, 300));
    const woken = wakes(stage.server);
    /* once it falls asleep while the line is down, and the page does not know it yet */
    await world.pass(30);
    stage.line = "refused";
    await world.pass(60);
    stage.line = "open";
    await world.pass(200);
    for (const [line, seconds] of [["refused", 1], ["refused", 10], ["silent", 20]] as const) {
      stage.line = line;
      await world.pass(seconds);
      stage.line = "open";
      await world.pass(30);
    }
    expect([stage.server.asleep, woken()]).toEqual([true, 0]);
  });
  it("has lost all texts: the chat that goes on reads its own again, and is still the same one", async () => {
    const world = new World(), stage = new Stage(world, { sleeps: 60 }), one = new Chat(stage.server, "one", words(20_000));
    world.server = stage;
    const page = await world.open();
    await world.pass(3);
    await world.play(() => one.work(5, 400, 1500, 2));
    await world.pass(400);
    expect([stage.server.asleep, page.live.held, Math.max(...page.look({ period: 900 }).context!.sizes.slice(-20))]).toEqual([true, 0, 0]);
    await world.play(() => one.work(2, 400, 900, 2));
    await world.pass(5);
    expect([mistakes(stage.server, page), tasksOf(page), page.engine.rows.map((x) => x.lost?.why ?? "")]).toEqual([[], "Main 7", ["", "", "", "", "", "gone", ""]]);
  });
  it("shows a request with the look at the server in which it is there", async () => {
    for (const poll of [1000, 5000]) {
      let all = 0;
      for (let k = 0; k < 6; k++) {
        const world = new World(), stage = new Stage(world, { sleeps: 600 });
        world.server = stage;
        const page = await world.open({ poll });
        await world.pass(12 + k * 0.37 * poll / 1000);
        const began = world.now;
        let seen = 0;
        page.onHear = (m) => { if (m.type === "live" && m.slots.length) seen ||= world.now; };
        void new Chat(stage.server, "one", words(9000)).say(9000);
        await world.pass(20);
        all += seen - began;
        vi.unstubAllGlobals();
      }
      expect(all / 6, `${poll} ms`).toBeLessThan(poll * 0.6);
    }
  });
  it("is asked for its slots again when somebody has come and gone between two looks", async () => {
    const world = new World(), stage = new Stage(world, { sleeps: 3600 }), { server } = stage, one = new Chat(server, "one", words(20_000)), other = new Chat(server, "other", words(9000));
    world.server = stage;
    const page = await world.open({ poll: 5000 });
    await world.play(() => one.work(4, 300, 9000, 2));
    await world.pass(15);
    let looked = false;
    world.onAsk = (url) => { looked ||= url.endsWith("/metrics"); };
    while (!looked) await world.pass(0.05);
    await world.play(async () => { void other.say(500); await world.sleep(2); server.stop(server.jobs.at(-1)!); });
    await world.pass(10);
    expect([...page.engine.watch.holds.values()].reduce((a, b) => a + b, 0)).toBe(server.held());
  });
  it("tells after a restart of the slots that are there now, also at rest", async () => {
    for (const more of [{ silent: true }, { sleeps: 600 }]) {
      const world = new World(), stage = new Stage(world, more), first = stage.server;
      world.server = stage;
      const page = await world.open();
      await world.play(() => new Chat(first, "one", words(12_000)).work(12, 900, 1500, 2));
      await world.pass(5);
      await world.play(() => stage.restart(5, { loads: 7000, slots: 2, context: 100_000 }));
      await world.pass(10);
      expect([page.live.slotCount, page.live.nCtx, page.live.held]).toEqual([2, 100_000, 0]);
      const { server } = stage;
      await world.play(() => new Chat(server, "two", words(12_000)).work(6, 700, 2500, 3));
      await world.pass(6);
      expect(counted(page)).toEqual(truth(first, server));
      expect(page.engine.rows.filter((x) => x.t > server.began && (x.slot === null || !x.ctx))).toEqual([]);
      vi.unstubAllGlobals();
    }
  });
  it("is left alone also where it was started with --no-slots", async () => {
    const world = new World(), stage = new Stage(world, { sleeps: 60, noSlots: true }), page = await world.open();
    world.server = stage;
    await world.play(() => chat(stage.server, "one").work(2, 400, 900, 2));
    await world.pass(200);
    expect([stage.server.asleep, counted(page)]).toEqual([true, truth(stage.server)]);
  });
});
