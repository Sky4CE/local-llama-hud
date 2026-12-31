import { afterEach, describe, expect, it, vi } from "vitest";
import { crowd, crowdLimits } from "../src/engine/crowd.ts";
import { flatten, understand } from "../src/engine/hardware.ts";
import type { Row } from "../src/engine/types.ts";
import type { Frame, RequestDetail, Seg, SpanFacts, TaskDetail, View } from "../src/shared/protocol.ts";
import { Chat, type Reply, reply, Server, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { begin, mistakes, openNow, tasksOf } from "./story.ts";
import { type Answering, World } from "./world.ts";

/* Mistakes of the engine that were made once, each with the story that has shown it: all of these were red before their repair. AUDIT.md tells of them. */

afterEach(() => { vi.unstubAllGlobals(); });

describe("whose requests they are", () => {
  const RULES = words(26_000), THEIRS = words(8200);
  it("context full is told, whenever the refused request comes", async () => {
    let told = 0;
    for (let k = 0; k < 20; k++) {
      const { world, server, page } = await begin({ context: 100_000 }), large = new Chat(server, "large", words(70_000));
      await world.pass(k * 0.05);
      await world.play(async () => { await large.say(300); await large.say(300, 500); await large.say(300, 40_000); });
      await world.pass(12);
      if (page.live.health.label === "Context full") told++;
    }
    expect(told).toBe(20);
  });
  it("a chat that was refused goes on with a summary", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), large = new Chat(server, "large", words(20_000), 50_000);
    await world.play(async () => { await large.work(3, 300, 700, 5); await large.say(300, 40_000, 0); });
    await world.pass(30);
    await world.play(async () => { await large.compact(9000, 2500, 20_000); await large.say(300, 0, 5); await large.work(5, 300, 700, 5); });
    await world.pass(60);
    expect([mistakes(server, page), tasksOf(page), page.live.health.label]).toEqual([[], "Main 10 [Main 9, Summary 1]", ""]);
    expect(mistakes(server, await openNow(world))).toEqual([]);
  });
  it("a chat is summed up right after its agents", async () => {
    const MAIN = words(26_000), AGENT = words(8200);
    for (const [grown, more] of [[2500, 12_000], [5000, 12_000], [9000, 12_000], [2500, 30_000], [5000, 30_000], [9000, 30_000]] as const) {
      const { world, server, page } = await begin({ context: 400_000 });
      await world.play(async () => {
        const main = new Chat(server, "main", MAIN), crew = ["A", "B"].map((n) => new Chat(server, n, AGENT, 900, main));
        await main.say(500);
        await main.work(4, 500, 15_000);
        await main.say(600, 1500);
        await Promise.all(crew.map((a) => a.work(6, 400, grown)));
        await main.say(800, 20_000);
        await main.compact(12_000, 3000, more);
        await main.work(2, 400, 1000);
      });
      await world.pass(5);
      expect(mistakes(server, page), `${grown}, ${more}`).toEqual([]);
      expect(mistakes(server, await openNow(world))).toEqual([]);
    }
  });
  it("the second request of an agent right after the chat", async () => {
    const bad: string[] = [];
    for (const gap of [0.2, 0.4, 0.8]) for (const answer of [200, 400, 900]) {
      const { world, server, page } = await begin({ context: 400_000 });
      await world.play(async () => {
        const main = new Chat(server, "main", RULES);
        await main.say(300, 600);
        await main.say(300, 1500);
        await Promise.all([600, 1200, 1800].map(async (first, i) => { const a = new Chat(server, "agent " + (i + 1), THEIRS, first, main); await world.sleep(i * gap); await a.say(answer); for (let k = 0; k < 2; k++) await a.say(answer, 1500, 0.3); }));
        await main.say(500, 4000);
      });
      await world.pass(5);
      const m = [...mistakes(server, page), ...mistakes(server, await openNow(world))];
      if (m.length) bad.push(`${gap}/${answer}: ${m.join("; ")} ${tasksOf(page)}`);
      vi.unstubAllGlobals();
    }
    expect(bad).toEqual([]);
  });
  it("a chat that begins with a large message goes on with its summary", async () => {
    const bad: string[] = [];
    for (const document of [5000, 13_500, 20_000, 40_000]) for (const kept of [5000, 9000, 20_000]) {
      const { world, server, page } = await begin({ context: 400_000 });
      await world.play(async () => {
        const main = new Chat(server, "main", words(12_000), document);
        await main.say(700);
        for (let k = 0; k < 3; k++) await main.say(700, 12_000);
        await main.compact(12_000, 3000, kept);
        await main.work(2, 400, 1000);
      });
      await world.pass(5);
      const m = [...mistakes(server, page), ...mistakes(server, await openNow(world))];
      if (m.length) bad.push(`${document}/${kept}: ${m.join("; ")} ${tasksOf(page)}`);
      vi.unstubAllGlobals();
    }
    expect(bad).toEqual([]);
  });
});

describe("a client that begins every prompt with something new, such as the time of day", () => {
  /* nothing of it is ever found in the cache, so for once only the sizes tell */
  it.each([["short additions", 600, 5], ["long additions", 5000, 5], ["long rests", 2500, 90]])("has one conversation from its second request on: %s", async (_name, more, rest) => {
    const { world, server, page } = await begin({ context: 400_000 }), chat = new Chat(server, "one", words(9000), 700);
    await world.play(async () => {
      for (let k = 0; k < 12; k++) {
        chat.text = [...words(20), ...chat.text];
        await chat.say(300 + 40 * k, k ? more : 0, rest);
        chat.text = chat.text.slice(1);
      }
    });
    await world.pass(5);
    expect(server.jobs.every((j) => j.cached === 0)).toBe(true);
    expect(tasksOf(page)).toBe("Main 1; Main 11");
    expect(tasksOf(await openNow(world))).toBe("Main 1; Main 11");
  });
});

describe("what the people are called", () => {
  it("an agent keeps his own number in the context, also where he shares a line of the timeline with another one", async () => {
    const { world, server, page } = await begin(), main = new Chat(server, "main", words(12_000)), agent = (name: string) => new Chat(server, name, words(6000), 500, main), names = () => page.look({ period: 300 }).kpis.context.now.map((q) => q.who.name).sort((a, b) => a.localeCompare(b));
    await world.play(async () => { await main.say(400, 0, 1); await main.say(300, 700, 0.2); });
    const two = agent("two");
    const work = Promise.all([agent("one").say(300), two.say(6000)]);
    await world.pass(6);
    const three = agent("three").say(6000);
    await world.pass(6);
    expect(page.look({ period: 300 }).lanes.map((l) => l.who.name)).toEqual(["Main", "Agent 1, 3", "Agent 2"]);
    expect(names()).toEqual(["Agent 2", "Agent 3"]);
    await world.play(() => Promise.all([work, three]));
  });
});

describe("what is counted, stored and drawn", () => {
  const MINUTE = 60_000;
  function daysLater(world: World, days: number): World {
    const next = new World();
    next.now = world.now + days * 86_400_000;
    for (const [k, v] of world.local) next.local.set(k, v);
    for (const [k, v] of world.stores) next.stores.set(k, new Map(v));
    return next;
  }
  const power = (w: number): Reply => reply(JSON.stringify({ Children: [{ HardwareId: "/gpu-nvidia/0", Text: "RTX", Children: [{ SensorId: "/gpu-nvidia/0/power/0", Type: "Power", Text: "GPU Package", RawValue: w }, { SensorId: "/gpu-nvidia/0/load/0", Type: "Load", Text: "GPU Core", RawValue: 40 }] }] }));

  it("the card, not the graphics of a processor of the same maker, in whatever order", () => {
    const card = (id: string, name: string, load: number, total: number) => ({ Text: name, HardwareId: id, Children: [{ SensorId: id + "/load/0", Type: "Load", Text: "GPU Core", Value: load + " %" }, { SensorId: id + "/smalldata/1", Type: "SmallData", Text: "GPU Memory Total", Value: total + " MB" }] });
    const of = (...list: object[]) => understand(flatten({ Children: list })).gpuName;
    const small = card("/gpu-amd/0", "Ryzen graphics", 1, 512), radeon = card("/gpu-amd/1", "RX 7900 XTX", 97, 24_560), uhd = card("/gpu-intel-integrated/0", "UHD 770", 1, 128), arc = card("/gpu-intel/1", "Arc B580", 97, 12_000);
    expect([of(small, radeon), of(radeon, small), of(uhd, arc), of(arc, uhd)]).toEqual(["RX 7900 XTX", "RX 7900 XTX", "Arc B580", "Arc B580"]);
  });
  it("limits fit together in every context, and nobody gets nothing", () => {
    const bad: string[] = [];
    for (const ctx of [16_384, 32_768, 65_536, 98_304, 120_000, 128_000, 131_072, 200_000, 262_144]) for (let agents = 0; agents <= 8; agents++) for (const chats of agents ? [agents + 1] : [2, 3, 4]) {
      Object.assign(crowd, { ctx, agents, list: Array.from({ length: chats }, () => ({})) });
      const { each, main } = crowdLimits(), answer = Math.min(8000, ctx * 0.02), all = (main === null ? chats * each : agents * each + main) + chats * answer;
      if (all > ctx || each < 1000 || (main !== null && main < 1000)) bad.push(`${ctx}/${agents}/${chats}: each ${each}, main ${main} = ${Math.round(all / ctx * 100)}%`);
    }
    expect(bad).toEqual([]);
  });
  it("events that were cleared in a tab that does not count stay cleared", async () => {
    const { world, server, page: first } = await begin(), second = await world.open();
    server.say("W srv  middleware_va: unauthorized: Invalid API Key");
    await world.pass(8);
    second.tell({ type: "order", order: { do: "clearEvents" } });
    await world.pass(5);
    expect([first.engine.events().length, second.engine.events().length, world.local.get("local-llama-hud-events|http://server")]).toEqual([0, 0, "[]"]);
  });
  it("the energy does not grow after two days", async () => {
    const world = new World(), from = Math.ceil(world.now / (5 * MINUTE)) * 5 * MINUTE + 3 * MINUTE, answer = { answer: (path: string) => (path === "/data.json" ? power(240) : null) } as Answering;
    world.server = answer;
    await world.until(from);
    const page = await world.open({ monitor: true, poll: 2000 });
    await world.until(from + 8 * MINUTE + 12_000);
    const range = { from: from - MINUTE, to: from + 9 * MINUTE }, before = page.look({ range }).kpis.energy.whPeriod!;
    await world.close(page);
    const next = daysLater(world, 3);
    next.server = answer;
    const later = await next.open({ monitor: true });
    await next.pass(5);
    const after = later.look({ range }).kpis.energy.whPeriod!;
    expect([before, after].map((v) => Math.round(v))).toEqual([33, 32]);
  });
  it("without a database late requests leave the sensors where they are", async () => {
    const world = new World(), stage = new Stage(world);
    let away = false;
    world.server = { answer: (path, ...more) => (away && path !== "/data.json" ? null : stage.answer(path, ...more)) };
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("forbidden"); } });
    const page = await world.open({ monitor: true, poll: 2000 }), chat = new Chat(stage.server, "a", words(9000)), n = () => page.look({ period: 43_200, big: { id: "hw_gpu_load", width: 2400 } }).big!, minutes = (b: ReturnType<typeof n>) => new Set([...b.curve.t].filter((_t, i) => !Number.isNaN(b.curve.v[i]!)).map((t) => Math.floor((page.frame.from + t) / MINUTE))).size;
    await world.play(() => chat.work(5, 600, 900, 4));
    away = true;
    await world.play(() => chat.work(30, 600, 900, 4));
    const before = minutes(n());
    away = false;
    await world.play(() => chat.work(5, 600, 900, 4));
    await world.pass(65);
    expect(minutes(n())).toBeGreaterThanOrEqual(before);
  });
  it("a crash that two tabs have seen is told once after one of them takes over", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const first = await world.open(), second = await world.open();
    await world.pass(5);
    await world.play(async () => { await new Chat(stage.server, "a", words(9000)).work(2, 300, 500); await stage.restart(10, {}, "ggml_backend_cuda_buffer_type_alloc_buffer: cudaMalloc failed: out of memory"); await new Chat(stage.server, "b", words(9000)).say(300); });
    await world.pass(20);
    await world.close(first);
    second.tell({ type: "set", writer: true });
    await world.play(() => new Chat(stage.server, "c", words(9000)).say(300));
    await world.pass(10);
    expect(second.engine.events().map((e) => e.label)).toEqual(["Server stopped with an error", "Server restarted"]);
  });
  it.each([0, 1200, 3000])("a second tab that is opened at the same moment knows whose all requests were, however many have come in since the page was last open, if the one that counts gets the log %i ms later", async (late) => {
    const world = new World(), server = new Server(world), chat = new Chat(server, "one", words(9000));
    /* the one that counts is opened first, so it is the first that asks for the log */
    let asked = 0;
    world.server = { answer: (path, ...more) => { const a = server.answer(path, ...more); return a && path === "/server.log" && more[0] === "GET" && !asked++ ? { ...a, after: late } : a; } };
    await world.play(() => chat.work(600, 100, 20, 2));
    /* and some more end meanwhile */
    void new Chat(server, "two", words(3000)).work(6, 20, 5, 0.05);
    const [first, second] = [await world.open(), await world.open()];
    await world.pass(12);
    expect([first, second].map(({ engine }) => [engine.env.writer, engine.rows.length, engine.rows.filter((x) => !x.conv).length])).toEqual([[true, 606, 0], [false, 606, 0]]);
  });
  it("a long period has a break where the page was closed, also in its first minute, and the average is that of all", async () => {
    const world = new World(); let watt = 360;
    const answer = { answer: (path: string) => (path === "/data.json" ? power(watt) : null) } as Answering;
    world.server = answer;
    const page = await world.open({ monitor: true, poll: 2000 });
    await world.pass(10 * 60 + 15);
    await world.close(page);
    const next = daysLater(world, 3);
    next.server = answer;
    watt = 60;
    const later = await next.open({ monitor: true });
    await next.pass(10);
    const { curve, facts } = later.look({ period: 7 * 86_400, big: { id: "hw_gpu_power", width: 1000 } }).big!;
    expect([curve.v.filter((v) => Number.isNaN(v)).length, facts!.avg > 340]).toEqual([1, true]);
  });
  it("an answer that was stopped does not change how many tokens a step has", async () => {
    const world = new World(), stage = new Stage(world), { server } = stage, main = new Chat(server, "main", words(9000));
    world.server = stage;
    const page = await world.open();
    await world.play(async () => { await main.work(3, 900, 500, 1); const half = main.say(4000, 500); await world.sleep(12); server.stop(server.jobs.at(-1)!); await half; await world.sleep(6); });
    await world.pass(5);
    const whole = server.jobs.slice(0, 3), sum = (f: (j: (typeof whole)[number]) => number) => whole.reduce((n, j) => n + f(j), 0), { perStep, steps } = page.look().kpis.draft;
    expect([perStep!.toFixed(1), Math.round(steps! / 5)]).toEqual([(sum((j) => j.gen) / sum((j) => j.steps)).toFixed(1), Math.round(sum((j) => j.steps) / sum((j) => j.to - j.turn) * 200)]);
  });
  it("the steps of an answer that was stopped are not those of the next one: some builds of the server count them, and nobody knows which", async () => {
    for (const gap of [0.1, 0.4, 0.9, 2, 5]) for (const beside of [false, true]) {
      const world = new World(), stage = new Stage(world), { server } = stage, chat = new Chat(server, "one", words(9000)), other = new Chat(server, "two", words(7000));
      world.server = stage;
      const page = await world.open();
      await world.pass(3);
      await world.play(async () => {
        await chat.say(600, 0, 3);
        await chat.say(700, 900, 3);
        const long = beside ? other.say(2500) : null, half = chat.say(3000, 800, 0), stopped = server.jobs.at(-1)!;
        await world.sleep(6);
        server.stop(stopped);
        await half;
        await world.sleep(gap);
        await chat.say(300, 400, 2);
        await chat.say(450, 400, 3);
        await long;
      });
      await world.pass(5);
      /* of two that have ended within one look only the sum is known */
      const wrong = server.jobs.filter((j) => { const x = page.engine.rows.find((r) => r.task === j.task); return x && !x.stopped && x.steps !== undefined && Math.abs(x.steps - j.steps) > 1 + j.steps * 0.25; });
      expect(wrong.map((j) => j.task), `${gap} s later, ${beside ? "beside another" : "alone"}`).toEqual([]);
      vi.unstubAllGlobals();
    }
  });
  it("the log says why something went wrong, not that the client was told so", async () => {
    const world = new World(), stage = new Stage(world, { context: 60_000 });
    world.server = stage;
    const page = await world.open();
    await world.pass(3);
    await world.play(async () => { await new Chat(stage.server, "one", words(9000)).say(300); await new Chat(stage.server, "large", words(70_000)).say(300); });
    await world.pass(8);
    expect(page.engine.log.last?.text).toMatch(/request \(\d+ tokens\) exceeds the available context size/);
  });
  it("a prompt that is being read has its speed from its beginning on, also on a page that was opened in the middle of it", async () => {
    const world = new World(), server = new Server(world, { context: 400_000 });
    world.server = server;
    await world.pass(3.4);
    void new Chat(server, "main", words(210_000)).say(2000);
    await world.pass(15);
    const page = await world.open();
    for (const more of [6, 6]) {
      await world.pass(more);
      const { curve, facts } = page.look({ period: 60 }).read, pace = [...curve.v].filter((v) => v > 0).slice(0, -20);
      expect([Math.min(...pace) > 5000, facts!.avg > 5000]).toEqual([true, true]);
    }
  });
  it("after a pause over night there is a new day among the hours", async () => {
    const { world, server, page } = await begin({}, { poll: 5000 }), eve = new Date(world.now).setHours(22, 30, 0, 0), days = (): number => page.tables.activity!.activity.days.at(-1)!;
    await world.asleep(() => world.sleep((eve - world.now) / 1000));
    await world.play(() => new Chat(server, "evening", words(3000)).work(3, 400, 500));
    await world.pass(40 * 60);
    page.tell({ type: "set", paused: true });
    await world.pass((new Date(eve).setHours(24, 5, 0, 0) - world.now) / 1000);
    page.tell({ type: "set", paused: false });
    await world.pass(5);
    expect(days()).toBe(new Date(world.now).setHours(0, 0, 0, 0));
  });
  it("while the server was started again nobody was at work with his tools, whoever is asked", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    await world.pass(5);
    const chat = stage.main;
    await world.play(async () => { for (let i = 0; i < 4; i++) await chat.say(600, 1500, 2); });
    await world.play(() => stage.restart(40));
    const same = new Chat(stage.server, "same", chat.rules, 0);
    same.text = chat.text;
    await world.play(async () => { await stage.sleep(3); for (let i = 0; i < 4; i++) await same.say(600, 1500, 2); });
    await world.pass(20);
    const { rows } = page.engine, id = rows[0]!.conv!, f = page.look({ period: 300 }), { tools } = f.kpis.time, [lane] = f.lanes, detail = page.ask<TaskDetail>({ about: "task", id, width: 600 });
    const inLane = [...lane!.kinds].reduce((n, kind, i) => n + (kind === (5 satisfies Seg.tools) ? (lane!.spans[i * 2 + 1]! - lane!.spans[i * 2]!) / 1000 : 0), 0);
    const pointed = page.ask<SpanFacts>({ about: "span", ids: [id] }).tiles["split"]!, chosen = page.ask<SpanFacts>({ about: "span", from: rows[0]!.t - 5000, to: rows.at(-1)!.t }).tiles["split"]!;
    expect(new Set(rows.map((x) => x.conv)).size).toBe(1);
    expect(tools).toBeLessThan(14);
    for (const other of [inLane, detail.sums[5]!]) expect(Math.abs(other - tools)).toBeLessThan(0.5);
    expect(Math.abs(pointed - chosen)).toBeLessThan(2);
  });
  it.each([58, 66])("whoever points at a chat gets the sensors of the time in which it was answered, however often it was: %i times", async (many) => {
    const world = new World(), stage = new Stage(world), chat = new Chat(stage.server, "one", words(9000));
    world.server = stage;
    const page = await world.open({ monitor: true });
    await world.pass(5);
    await world.play(() => chat.work(many, 400, 300, 6));
    await world.pass(10);
    const { sensors } = page.ask<SpanFacts>({ about: "span", ids: [page.engine.rows[0]!.conv!] });
    expect(sensors[0]!).toBeGreaterThan(80);
  });
  it("after a start with another context the tile tells that one: nothing in it, and no requests that are left", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    await world.pass(3);
    await world.play(() => new Chat(stage.server, "chat", words(150_000)).work(3, 500, 900));
    await world.play(() => stage.restart(6, { context: 262_144, loads: 20_000 }));
    /* while the model is loaded, and at rest after that */
    for (const seconds of [10, 30]) { await world.pass(seconds); expect(page.look({ period: 300 }).kpis.context).toMatchObject({ used: 0, left: null, now: [] }); }
    expect([page.look({ period: 300 }).kpis.context.nCtx, page.live.held]).toEqual([262_144, 0]);
  });
  it("what was in a larger context before the last start is held against that one", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open(), before = stage.server.context;
    await world.pass(3);
    await world.play(async () => { const long = new Chat(stage.server, "long", words(290_000)); await long.say(800, 4000, 6); await long.say(800, 4000, 6); });
    await world.play(() => stage.restart(5, { context: 262_144 }));
    await world.play(() => new Chat(stage.server, "short", words(20_000)).work(3, 600, 900));
    await world.pass(5);
    const { t } = page.engine.rows[1]!, over = (f: Frame): number[] => { const c = f.context!; return Array.from({ length: c.columns }, (_, k) => k).filter((k) => Array.from({ length: c.slots }, (_, s) => c.sizes[s * c.columns + k]!).reduce((a, b) => a + b, 0) > (c.limits?.[k] ?? c.limit)); };
    for (const view of [{ period: 300, range: null }, { range: { from: t - 20_000, to: t + 3000 } }, { period: 7 * 86_400, range: null }]) expect(over(page.look(view))).toEqual([]);
    expect(page.look({ range: { from: t - 20_000, to: t + 3000 } }).kpis.context.nCtx).toBe(before);
    await world.pass(60);
    expect(page.look({ period: 60, range: null }).context?.limits).toBe(undefined);
  });
  it("the sensors go on when the clock is set back by an hour", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open({ monitor: true });
    let sensors = 0, small = 0;
    page.onHear = (m) => { if (m.type === "frame") { if (m.sensors) sensors++; if (m.minis) small++; } };
    await world.pass(60);
    const before = [sensors, small];
    sensors = small = 0;
    world.skew = -3_600_000;
    await world.pass(60);
    expect([sensors, small].map((n, i) => n > before[i]! * 0.9)).toEqual([true, true]);
  });
  it("the table of the days says the same as a picture of the day, as soon as all of the history is there", async () => {
    const world = new World(), stage = new Stage(world), team = async () => { const c = new Chat(stage.server, "main", words(9000)); await c.say(600, 0, 1); await Promise.all(["a", "b", "c"].map((n) => new Chat(stage.server, n, words(5000), 500, c).work(9, 900, 1500))); await c.say(900, 1500); };
    world.server = stage;
    const page = await world.open();
    await world.pass(3);
    await world.play(team);
    await world.asleep(() => world.sleep(40 * 3600));
    await world.play(team);
    await world.pass(5);
    await world.close(page);
    const later = await world.open();
    await world.pass(8);
    for (const d of later.tables.days!.days) { const { gen, read, hold } = later.look({ range: { from: d.from, to: Math.min(d.to, world.now) } }).kpis.time; expect(Math.abs(d.sec - gen - read - hold)).toBeLessThan(2); }
  });
  it("an answer that was stopped has the tokens that were seen, also if the next one follows at once", async () => {
    const world = new World(), stage = new Stage(world), { server } = stage, main = new Chat(server, "main", words(9000));
    world.server = stage;
    const page = await world.open(), off: number[] = [];
    await world.play(async () => {
      await main.say(300, 0, 2);
      for (let k = 0; k < 8; k++) { const half = main.say(5000, 700, 0); await world.sleep(4 + k * 1.7); server.stop(server.jobs.at(-1)!); await half; await world.sleep(0.5); await main.say(300, 500, 2); }
    });
    await world.pass(6);
    for (const x of page.engine.rows.filter((q) => q.stopped)) off.push(x.gen - server.jobs.find((j) => j.task === x.task)!.gen);
    expect(off).toEqual(off.map(() => 0));
  });
  it("the curve of a request goes on to its end", async () => {
    const world = new World(), stage = new Stage(world);
    world.server = stage;
    const page = await world.open();
    await world.play(() => new Chat(stage.server, "a", words(9000)).work(4, 1500, 500, 2));
    await world.pass(5);
    const ends = page.engine.rows.map((x) => { const d = page.ask<RequestDetail>({ about: "request", t: x.t }); return Math.round((d.to - d.from - d.curve!.t.at(-1)!) / 100) / 10; });
    expect(ends).toEqual([0, 0, 0, 0]);
  });
  it("a chat that goes on after the history was deleted is still the same task", async () => {
    const { world, server, page } = await begin(), chat = new Chat(server, "one", words(9000));
    await world.play(() => chat.work(4, 300, 500, 2));
    await world.pass(5);
    page.tell({ type: "order", order: { do: "erase" } });
    await world.pass(5);
    await world.play(() => chat.work(2, 300, 500, 2));
    await world.pass(5);
    expect(tasksOf(page)).toBe("Main 6");
  });
  it("sixty days are shown however many requests there were", async () => {
    /* a worker of Chrome allows 63,537 arguments in one call, Node about twice as many */
    vi.resetModules();
    const now = Date.now(), { setRows } = await import("../src/engine/rows.ts"), { buildFrame } = await import("../src/engine/view.ts"), view: View = { period: 60 * 86_400, range: null, stage: 1000, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false };
    setRows(Array.from({ length: 130_000 }, (_, i) => ({ t: now - 59 * 86_400_000 + i * 39_000, n: 1, gen: 100, read: 100, readSec: 0.1, cached: 900, tps: 100, ctx: 1100, nCtx: 10_000, slot: 0, conv: 1, draft: 60, acc: 50, steps: 50, pos: [30, 20] }) as unknown as Row));
    expect(buildFrame(view, now).kpis.draft.kept.map(Math.round)).toEqual([60, 40]);
  });
  it("a pause that is over just before the first token is none in the writing", async () => {
    const { world, server, page } = await begin(), say = server.say.bind(server), one = new Chat(server, "one", words(300));
    /* the server times both by the clock on the wall: a pause is a part of what it lies in */
    server.say = (text) => { const job = server.jobs.at(-1); say(!job ? text : text.replace(/prompt eval time = [\d.]+/, `prompt eval time = ${(job.turn - job.from).toFixed(2)}`).replace(/ {7}eval time = [\d.]+/, `       eval time = ${(world.now - server.began - job.turn).toFixed(2)}`)); };
    await world.play(async () => { const done = one.say(12), job = server.jobs.at(-1)!; job.genMs = 60; await world.sleep(job.readMs / 1000 - 0.012); server.pause(job); await world.sleep(0.01); server.resume(job); await done; });
    await world.pass(3);
    expect(page.engine.rows.at(-1)!.tps).toBeCloseTo(200, 0);
  });
  it.each([0, 4])("a request that is paused with its very first token is as fast as it was, if the line of its end comes %i ms after its last token", async (late) => {
    const { world, server, page } = await begin(), wrong: string[] = [], say = server.say.bind(server);
    server.say = (text) => { const more = text.includes("stop processing") ? late : 0; world.now += more; say(text); world.now -= more; };
    for (let k = 0; k < 12; k++) {
      const one = new Chat(server, "one", words(9000 + k * 731)), gen = 1000 + k * 77, tps = 150 + k * 7.3;
      let read = 0;
      await world.play(async () => {
        const done = one.say(gen), job = server.jobs.at(-1)!;
        job.genMs = gen / tps * 1000;
        read = job.readMs / 1000;
        await world.sleep(read);
        server.pause(job);
        await world.sleep(8);
        server.resume(job);
        await done;
      });
      await world.pass(3);
      const row = page.engine.rows.at(-1)!;
      if (Math.abs(row.tps / tps - 1) > 0.02 || Math.abs(row.readSec / read - 1) > 0.02) wrong.push(`${row.tps} tok/s for ${tps.toFixed(1)}, read in ${row.readSec} s for ${read.toFixed(2)}`);
    }
    expect(wrong).toEqual([]);
  });
  it("on a busy day everybody is on his lane, also who goes on after a pause that can be seen", async () => {
    /* four agents for a whole day: ten seconds of work, then a tool for 100. That is more than 4,000 pieces, and a pixel is 59 seconds */
    vi.resetModules();
    const now = Date.now(), each = 780, { setRows } = await import("../src/engine/rows.ts"), { buildFrame } = await import("../src/engine/view.ts"), view: View = { period: 86_400, range: null, stage: 1460, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false };
    const ends = (slot: number) => Array.from({ length: each }, (_, i) => now - 1000 - slot * 9000 - i * 110_000), writing: Seg = 1;
    setRows([0, 1, 2, 3].flatMap((slot) => ends(slot).map((t) => ({ t, n: 1, gen: 1000, read: 100, readSec: 0.2, cached: 900, tps: 100, ctx: 2000, nCtx: 10_000, slot, conv: slot + 1 }) as unknown as Row)).sort((a, b) => a.t - b.t));
    const f = buildFrame(view, now);
    expect(f.lanes.length).toBe(4);
    for (const { who, spans, kinds } of f.lanes) {
      const drawn = ends(who.no).filter((t) => kinds.some((kind, k) => kind === writing && f.from + spans[k * 2]! < t && f.from + spans[k * 2 + 1]! > t - 10_000));
      expect(drawn.length / each, who.name).toBeGreaterThan(0.95);
      /* and the pauses are still there */
      expect(kinds.some((kind) => kind > 2)).toBe(true);
    }
  });
  it("on a busy day one request that had to wait, or a long prompt, does not swallow all that is written after it", async () => {
    /* a whole day of short requests, one right after the other: a pixel is a minute. One of them waits for 100 seconds in the morning, or its prompt takes as long */
    vi.resetModules();
    const now = Date.now(), { setRows } = await import("../src/engine/rows.ts"), { buildFrame } = await import("../src/engine/view.ts"), view: View = { period: 86_400, range: null, stage: 1440, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false }, writing: Seg = 1;
    for (const what of ["hold", "read"] as const) {
      const rows: Row[] = [];
      for (let from = now - 86_000_000; from < now - 200_000;) {
        const odd = rows.length === 1000, readSec = odd && what === "read" ? 100 : 0.2, wait = odd && what === "hold" ? 100_000 : 0, t = from + readSec * 1000 + wait + 10_000;
        rows.push({ t, n: 1, gen: 1000, read: 100, readSec, cached: 900, tps: 100, ctx: 2000, nCtx: 10_000, slot: 0, conv: 1, ...(wait ? { hold: 100, holds: [[t - 105_000, t - 5000]] } : {}) } as unknown as Row);
        from = t + 5000;
      }
      setRows(rows);
      const f = buildFrame(view, now), { spans, kinds } = f.lanes[0]!, long = (of: Seg) => kinds.reduce((ms, kind, k) => ms + (kind === of ? spans[k * 2 + 1]! - spans[k * 2]! : 0), 0) / 1000, shown = long(what === "hold" ? 2 : 0);
      expect([f.lanes.length, shown > 99, shown < 170], `${what}: ${shown} s`).toEqual([1, true, true]);
      expect(rows.filter(({ t }) => !kinds.some((kind, k) => kind === writing && f.from + spans[k * 2]! < t && f.from + spans[k * 2 + 1]! > t - 10_000)).length, what).toBeLessThan(3);
    }
  });
  it("a task from the day before yesterday has its picture and its time when the page is opened anew", async () => {
    const { world, server, page } = await begin(), first = () => page.tables.tasks!.tasks[0]!;
    await world.pass(65);
    await world.play(async () => { const chat = new Chat(server, "main", words(9000)); await chat.work(2, 900, 1500); await Promise.all(["a", "b", "c"].map((n) => new Chat(server, n, words(5000), 500, chat).work(5, 900, 1500))); await chat.say(900, 1500); });
    await world.pass(70);
    const { id, sec } = first();
    await world.close(page);
    const later = daysLater(world, 1.5);
    later.server = new Stage(later);
    const again = await later.open();
    await later.pass(10);
    const after = again.tables.tasks!.tasks.find((v) => v.id === id)!;
    expect([...after.work].some((v) => v > 0)).toBe(true);
    expect(after.sec).toBeCloseTo(sec, 1);
  });
});
