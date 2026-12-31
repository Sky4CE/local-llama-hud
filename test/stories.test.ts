import { afterEach, describe, expect, it, vi } from "vitest";
import { contextIn } from "../src/engine/context.ts";
import { blankRun, log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { sumOf } from "../src/shared/base.ts";
import type { Row } from "../src/engine/types.ts";
import { type Frame, Seg, type FromEngine, type SpanFacts, type TaskDetail } from "../src/shared/protocol.ts";
import { begin, bothWays, Chat, type Course, mistakes, openNow, Server, size, stripOf, tasksOf, type Text, watchSlots, words, wrongIn } from "./story.ts";
import type { Tab } from "./world.ts";

/* Made-up stories of a client, played to the whole engine: it asks for slots, counters and log as it always does, and what it says
 * is held against what really was. All figures are invented. A counter-test is about something that was right all the time and has to stay so. */

/* what goes wrong inside the engine it only writes to the console */
const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  const said = trouble.mock.calls.splice(0);
  expect(said).toEqual([]);
});

/** The instructions that every chat of this client begins with, and the shorter ones of its agents. */
const MAIN = words(12_000), AGENT = words(8000);
const chat = (s: Server, name: string, hello = 500): Chat => new Chat(s, name, MAIN, hello);
const agent = (of: Chat, name: string, hello = 600): Chat => new Chat(of.server, name, AGENT, hello, of);
/** Both pages list the tasks like this, and know whose every request was. */
function agree({ server, watched, later }: { server: Server; watched: Tab; later: Tab }, tasks: string, when = ""): void {
  for (const [how, page] of [["open all the time", watched], ["opened later", later]] as const) {
    const about = [how, when].filter(Boolean).join(", ");
    expect(mistakes(server, page), about).toEqual([]);
    expect(tasksOf(page), about).toBe(tasks);
  }
}

describe("whose requests they are", () => {
  it("knows that an agent that begins right after another one is no summary", async () => {
    agree(await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A"), b = agent(main, "B");
      await main.say(300);
      await main.say(500, 1500);
      await a.say(250);
      await a.work(5, 250, 2500);
      await b.say(700);
      await main.say(600, 1500);
    }), "Main 10 [Main 3, Agent 1 6, Agent 2 1]");
  });
  it("recognises a chat that comes back right after a long agent, though its text has left the cache", async () => {
    agree(await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A");
      await main.say(300);
      await main.say(500, 8000);
      await a.say(250);
      await a.work(8, 250, 5000);
      s.forget();
      await main.say(600, 1500);
      expect(s.jobs.at(-1)!.cached).toBe(0);
    }, { slots: 2 }), "Main 12 [Main 3, Agent 1 9]");
  });

  it("keeps a chat together that once had an agent and is compacted after the user was away", async () => {
    /* with two slots the summary takes the place in which the agent was */
    for (const [away, slots] of [[70, 4], [200, 2]] as const) agree(await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A");
      await main.say(300);
      await main.say(500, 1500);
      await a.say(250);
      await a.work(6, 250, 3000);
      await main.work(8, 500, 10_000);
      await s.clock.sleep(away);
      await main.compact(30_000, 6000, 20_000);
      await main.work(4, 400, 2000);
    }, { slots }), "Main 22 [Main 14, Agent 1 7, Summary 1]", `away for ${away} s`);
  });
  it("counter-test: an agent goes on with its summary, though that took long and its chat has gone on meanwhile", async () => {
    agree(await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A");
      await main.say(300);
      await main.say(500, 1500);
      const work = async () => {
        await a.say(250);
        await a.work(8, 250, 6000);
        await a.compact(24_000, 14_000, 12_000);
        await a.work(4, 400, 2000);
      };
      await Promise.all([work(), s.clock.sleep(6).then(() => main.work(6, 500, 1500, 9))]);
    }), "Main 22 [Main 8, Agent 1 13, Summary 1]");
  });

  it("takes a second chat for no agent of the first, if that goes on speaking", async () => {
    agree(await bothWays(async (s) => {
      const one = chat(s, "one"), two = chat(s, "two", 900);
      await one.say(300);
      await one.say(400, 20_000);
      /* from another computer: it begins while the first one waits for its tools */
      const second = two.say(1500).then(() => two.work(4, 400, 1200, 1));
      await s.clock.sleep(1);
      await one.work(5, 400, 1500, 1);
      await second;
    }), "Main 7; Main 5");
  });

  it("knows a new chat after one of a single question", async () => {
    for (const [hello, wait] of [[900, 5], [4000, 5], [4000, 700]] as const) agree(await bothWays(async (s) => {
      const one = chat(s, "one", 300), two = chat(s, "two", hello);
      await one.say(400);
      await s.clock.sleep(wait);
      await two.say(450);
      await two.work(4, 350, 1300, 2);
    }), "Main 1; Main 5", `${wait} s later, first message of ${hello}`);
  });
  it("counter-test: a chat whose instructions change on the way stays one", async () => {
    for (const same of [2000, 10_000]) agree(await bothWays(async (s) => {
      const one = chat(s, "one");
      await one.say(300);
      await one.say(300, 1200, 2);
      one.text = [[MAIN[0]![0], same], ...words(12_100 - same), ...one.text.slice(1)];
      await one.work(4, 300, 900, 1);
    }), "Main 6", `other text after ${same}`);
  });

  it("recognises a second summary within a minute as well", async () => {
    /* whether this client keeps the first message of a chat or not */
    for (const kept of [true, false]) agree(await bothWays(async (s) => {
      const main = chat(s, "main"), start = kept ? main.text : MAIN;
      await main.say(200);
      for (let i = 0; i < 2; i++) {
        await main.work(4, 160, 13_000);
        await main.compact(26_000 + 3000 * i, 3000, 4000, start);
        await main.say(160);
      }
      await main.work(3, 200, 2000);
    }), "Main 16 [Main 14, Summary 2]", kept ? "first message kept" : "only the instructions kept");
  });

  it("goes on from the text in its own slot, not from another one of the same length", async () => {
    agree(await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A");
      /* this client leaves out what the model has thought: the chat always goes on from the point that was saved before the answer */
      const turn = async (more: number) => {
        const asked: Text = [...main.text, ...words(more)];
        main.text = asked;
        await main.say(400);
        main.text = [...asked, ...words(100)];
      };
      await turn(100);
      await turn(1500);
      await a.say(300);
      /* by chance the agent ends with as many tokens as the chat will find in the cache four turns later */
      const point = size(main.text) + 4 * 2000 + 3 * 100 - 4;
      await a.say(300, point + 1 - 300 - size(a.text));
      for (let i = 0; i < 8; i++) await turn(2000);
      expect([size(s.jobs[3]!.text) + 299, s.jobs[8]!.cached]).toEqual([point, point]);
    }), "Main 12 [Main 10, Agent 1 2]");
  });

  it("knows an agent again whose turn it is after another small one: the slot of that one was alike enough, so its own text was not looked for in RAM", async () => {
    const { server, watched, later } = await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A"), b = agent(main, "B", 900);
      await main.say(300);
      await main.say(500, 1500);
      await a.say(250);
      await b.say(300);
      for (let i = 0; i < 4; i++) { await a.say(250, 1200); await b.say(300, 1500); }
      await main.say(600, 1500);
    });
    for (const page of [watched, later]) expect([mistakes(server, page), tasksOf(page)]).toEqual([[], "Main 13 [Main 3, Agent 1 5, Agent 2 5]"]);
  });
  it("knows two summaries that are asked for within two seconds, and who goes on with which", async () => {
    const { server, watched, later } = await bothWays(async (s) => {
      const main = chat(s, "main"), work = async (x: Chat, wait: number) => { await s.clock.sleep(wait); await x.say(250); await x.work(7, 250, 5000); await x.say(250, 5000, 0.1); await x.compact(20_000, 3000, 6000); await x.work(4, 400, 2000); };
      await main.say(300);
      await main.say(500, 1500);
      await Promise.all([work(agent(main, "A"), 0), work(agent(main, "B", 900), 1.6)]);
      await main.say(600, 1500);
    });
    for (const page of [watched, later]) expect([mistakes(server, page), tasksOf(page)]).toEqual([[], "Main 31 [Main 3, Agent 1 13, Agent 2 13, Summary 2]"]);
  });
  it("tells a second tab that what looked like a summary was an agent", async () => {
    const { world, server, page: first } = await begin(), second = await world.open(), lanes = (t: Tab) => t.look().lanes.map((l) => `${l.who.name} ${l.n}`);
    await world.play(async () => {
      const main = chat(server, "main"), a = agent(main, "A");
      await main.say(300);
      await main.say(500, 20_000);
      /* so long an answer right after a much longer text: a summary, until it goes on */
      await a.say(2000, 0, 6);
      await a.work(3, 300, 3000);
      await main.say(600, 2000);
    });
    await world.pass(3);
    expect(lanes(first)).toEqual(["Main 3", "Agent 1 4"]);
    expect(lanes(second)).toEqual(lanes(first));
    expect(mistakes(server, second)).toEqual([]);
  });

  it.each([2, 5])("finds a chat of %s requests again whose slot was emptied for another one, and says that its text was pushed out", async (times) => {
    const { world, server, page } = await begin();
    await world.play(async () => {
      /* the other one has nothing in common with it, not even the instructions */
      const one = chat(server, "one"), two = new Chat(server, "two", words(9000), 900);
      await one.work(times, 300, 15_000);
      await world.sleep(30);
      await two.say(300);
      /* its text is in RAM only, and gone from there: the client has changed nothing */
      server.forget();
      await one.say(300, 1000);
    });
    await world.pass(3);
    expect(mistakes(server, page)).toEqual([]);
    expect(page.engine.rows.at(-1)!.lost?.why).toBe("gone");
  });
  it("sorts anew what was stored under older rules, and says the same as before about text that was read again", async () => {
    const { world, server, page } = await begin({ slots: 2 }), readAgain = (t: Tab) => t.engine.rows.map((x) => [x.task, x.lost?.why, x.lost?.tok]);
    await world.play(async () => {
      const main = chat(server, "main"), a = agent(main, "A"), b = agent(main, "B");
      await main.work(2, 500, 1500);
      await a.say(250);
      await a.work(5, 250, 2500);
      await b.say(700);
      await main.say(3000);
      /* the client sends this answer back slightly changed */
      main.text = [...main.text.slice(0, -1), [main.text.at(-1)![0], 2000], ...words(300)];
      await main.work(2, 300, 5000);
      server.forget();
      await a.say(300, 1000);
      await main.say(300, 1000);
    });
    await world.pass(3);
    expect(readAgain(page).map(([, why]) => why)).toEqual(expect.arrayContaining(["answer", "gone"]));
    await world.close(page);
    /* older rules had put everything into one conversation, and took the first request of the agent for a text that was read again */
    const [name, text] = [...world.local].find(([key]) => key.startsWith("local-llama-hud-stats|"))!, stats = JSON.parse(text), [only] = stats.tasks;
    world.local.set(name, JSON.stringify({ ...stats, chained: 2, tasks: [only] }));
    for (const { value } of world.stores.get("requests")!.values()) {
      const x = value as Row;
      if (x.task === server.jobs[2]!.task) x.lost = { tok: 5000, sec: 1, why: "gone" };
      x.conv = only.id;
      delete x.boss;
      delete x.sum;
    }
    const next = await world.open();
    await world.pass(3);
    expect(mistakes(server, next)).toEqual([]);
    expect(tasksOf(next)).toBe("Main 14 [Main 6, Agent 1 7, Agent 2 1]");
    expect(readAgain(next)).toEqual(readAgain(page));
  });
});

describe("what the shared context held", () => {
  it("is empty after a restart of the server", async () => {
    const { world, server: old, page: watched } = await begin(), truth = watchSlots(world);
    await world.play(async () => {
      const main = chat(old, "main");
      await main.say(300);
      /* beside a small request the chat moves on to a slot that nobody will use after the restart */
      void old.ask(null, words(500), 100);
      await main.work(3, 400, 15_000);
    });
    world.server = null;
    await world.pass(5);
    const server = world.server = new Server(world, { before: old });
    await world.pass(5);
    await world.play(() => chat(server, "new").work(3, 400, 2000, 1));
    await world.pass(5);
    expect(old.jobs.at(-1)!.slot.id).not.toBe(server.jobs[0]!.slot.id);
    for (const page of [watched, await openNow(world)]) {
      expect(wrongIn(stripOf(page.look()), truth.filter(([at]) => at > server.began + 2000))).toEqual([]);
      /* and what is said about this stretch of time alone */
      const { context, kpis } = page.look({ range: { from: server.began + 1000, to: world.now } });
      expect(Math.max(context!.most, kpis.context.peak)).toBeLessThan(size(server.slots[0]!.text) + 100);
    }
  });

  it("is without the text of a request that has to wait, and never more than fits into it", async () => {
    const { world, server, page: watched } = await begin({ context: 100_000 }), truth = watchSlots(world), now: Course = [];
    watched.onHear = (m) => { if (m.type === "frame") for (const [, says] of stripOf(m).slice(-1)) now.push([server.held(), says]); };
    await world.play(async () => {
      const first = new Chat(server, "one", words(45_000)).say(8000), second = new Chat(server, "two", words(50_000)).say(4000), [, waits] = server.jobs;
      await world.sleep(17);
      server.pause(waits!);
      await first;
      server.resume(waits!);
      await second;
      await server.ask(null, words(2000), 100);
    });
    await world.pass(5);
    for (const page of [watched, await openNow(world)]) {
      const frame = page.look();
      expect(wrongIn(stripOf(frame), truth)).toEqual([]);
      expect(frame.context!.most).toBeLessThanOrEqual(server.context);
    }
    /* and at every moment: while its text is read again it does not lie there as a whole */
    expect(now.filter(([held, says]) => Math.abs(says - held) > 10_000)).toEqual([]);
  });

  it("gives up a text that the log tells nothing about any more, as soon as another request begins", () => {
    /* only the end of a very long log is read, and its first request is number 200: put in by hand here */
    const run = Object.assign(blankRun("long"), { unified: true, start: 0, first: 200 });
    log.runs.push(run);
    log.run = run;
    const row = (task: number, slot: number, end: number, ctx: number) => ({ t: end, task, slot, ctx, n: 1, read: ctx - 999, readSec: 5, cached: 0, gen: 1000, tps: 200, log: "long" }) as Row;
    setRows([row(100, 1, 20_000, 60_000), row(200, 0, 50_000, 20_000)]);
    const { sizes, slots } = contextIn(0, 60_000, 60, 3_600_000)!, held = (second: number) => slots.reduce((n, _slot, s) => n + sizes[s * 60 + second - 1]!, 0);
    expect([held(30), held(45)]).toEqual([60_000, 19_001]);
  });

  it("does not add up the texts of idle slots, also with a look every five seconds", async () => {
    /* wherever in the story the looks fall */
    for (const shift of [0, 2, 4]) {
      const { world, server, page } = await begin({ slots: 2 }, { poll: 5000 }), truth = watchSlots(world), wrong: string[] = [];
      /* so seldom asked, the page knows the moments less exactly too */
      page.onHear = (m) => { if (m.type === "frame") wrong.push(...wrongIn(stripOf(m), truth, 3)); };
      await world.pass(shift);
      await world.play(async () => {
        const main = chat(server, "main"), a = agent(main, "A"), b = agent(main, "B");
        await main.say(300);
        await main.work(2, 400, 20_000);
        await a.say(400);
        await a.work(8, 600, 2000);
        await main.say(500, 1500, 3.5);
        /* an agent begins, and beside it a small request comes and goes in the slot that the chat has just left */
        const second = b.say(1500, 0, 6);
        await world.sleep(1);
        await server.ask(null, words(500), 60);
        await second;
      });
      expect(wrong, `looks moved by ${shift} s`).toEqual([]);
    }
  });
  it("counter-test: adds them up where the server leaves them in their slots", async () => {
    const { world, server, page } = await begin({ keeps: true }), truth = watchSlots(world);
    await world.play(async () => {
      const main = chat(server, "main"), a = agent(main, "A");
      await main.say(300);
      await main.work(2, 400, 20_000);
      await a.say(400);
      await a.work(3, 600, 2000);
    });
    expect(server.held()).toBeGreaterThan(65_000);
    expect(wrongIn(stripOf(page.look()), truth)).toEqual([]);
  });

  it.each(["is paused", "has lost the connection"])("stays as it was at the last look while the page %s", async (how) => {
    const { world, server, page } = await begin();
    await world.play(async () => {
      const main = chat(server, "main");
      await main.say(300);
      await main.say(500, 20_000);
      void main.say(20_000, 5000);
      await world.sleep(15);
    });
    const { kpis, lanes } = page.frame, [at, held] = stripOf(page.frame).at(-1)!, slots = page.tables.slots!.slots, last = page.engine.watch.slotsAt;
    expect(held).toBeGreaterThan(35_000);
    if (how === "is paused") page.tell({ type: "set", paused: true }); else world.server = null;
    await world.pass(30);
    const after = page.look({ period: 60 });
    expect(after.kpis.context).toEqual(kpis.context);
    expect(after.lanes.map((l) => l.n)).toEqual(lanes.map((l) => l.n));
    expect(stripOf(after).findLast(([t]) => t <= at)![1]).toBeCloseTo(held, -3);
    expect(page.tables.slots!.slots).toEqual(slots);
    /* the last run ends there too, and a paused picture as a whole */
    expect(page.look({ period: "run" }).to).toBe(last);
    if (how === "is paused") expect([after.to, page.live.now]).toEqual([last, last]);
  });
  it.each(["is paused", "has lost the connection"])("keeps how fast it was and how many ran at once while the page %s", async (how) => {
    const { world, server, page } = await begin();
    /* a short one before them: without the two that still run it would be all there is */
    await world.play(async () => { await chat(server, "a").say(600); for (const name of ["b", "c"]) void new Chat(server, name, words(3000)).say(20_000); await world.sleep(20); });
    const say = () => { const { facts } = page.look({ period: 60, big: { id: "atonce", width: 300 } }).gen; return [facts!.avg, facts!.many, page.frame.big!.facts!.hi]; }, [avg, many, most] = say(), { sec, gen } = page.live.hour, known = page.frame.known;
    expect(many).toBeGreaterThan(1.8);
    if (how === "is paused") page.tell({ type: "set", paused: true }); else world.server = null;
    await world.pass(20);
    const after = say();
    expect(after[0]! / avg!).toBeCloseTo(1, 1);
    expect(after[1]! / many!).toBeCloseTo(1, 1);
    expect(after[2]).toBe(most);
    /* the hour, and the time in which the server is known to have been on */
    expect(Math.abs(page.live.hour.sec - sec)).toBeLessThan(2);
    expect(Math.abs(page.live.hour.gen - gen)).toBeLessThan(500);
    expect(page.frame.known - known).toBeLessThan(2);
  });
});

describe("a stretch of time that is over", () => {
  /** What stands in a line of the timeline: kinds of pieces with their seconds. */
  const line = (f: Frame, name: string): [Seg, number][] | undefined => { const l = f.lanes.find((q) => q.who.name === name); return l && [...l.kinds].map((k, i) => [k, Math.round((l.spans[i * 2 + 1]! - l.spans[i * 2]!) / 1000)]); };
  const names = (f: Frame) => f.lanes.map((l) => l.who.name);

  it.each([["Main", false], ["Slot 0", true]])("shows what was at work in it, though that still runs, and says the same when it has ended: %s", async (name, silent) => {
    const { world, server, page } = await begin({ silent });
    await world.play(async () => { const main = chat(server, "main"); await main.say(600); void main.say(20_000, 5000); await world.sleep(30); });
    const to = world.now - 5000, range = { from: to - 20_000, to }, now = page.look({ range });
    /* a picture that stands is made again now and then */
    await world.pass(11);
    const later = page.frame;
    await world.pass(100);
    const then = page.look({ range });
    expect(server.jobs.every((j) => j.to < Infinity)).toBe(true);
    for (const f of [now, later, then]) {
      expect(line(f, name)).toEqual([[Seg.gen, 20]]);
      expect(f.gen.facts!.avg).toBeCloseTo(200, -1);
      expect(f.busy).toBeCloseTo(20, 1);
      expect(stripOf(f).at(-1)![1] / stripOf(then).at(-1)![1]).toBeCloseTo(1, 1);
    }
  });
  it("keeps the chat that waits for its agents, and the pause that goes on over its end", async () => {
    const { world, server, page } = await begin();
    let began = 0, over = 0, pause = 0, while_: Frame | undefined;
    await world.play(async () => {
      const main = chat(server, "main");
      await main.say(600, 1500, 20);
      await main.say(600, 1500);
      began = world.now;
      world.later(28_000, () => { while_ = page.look({ range: { from: began + 10_000, to: began + 25_000 } }); page.look({ range: null }); });
      await Promise.all(["A", "B"].map((name) => agent(main, name).work(6, 1400, 2500, 1)));
      over = world.now;
      await main.say(600, 1500);
      /* one that uses its tools for a while */
      const c = agent(main, "C");
      await c.say(1400, 0, 8);
      pause = world.now - 8000;
      await c.say(1400, 2500);
      await main.say(600, 1500);
    });
    await world.pass(5);
    /* in the middle of it: while the agents are still at work, and when all is over */
    for (const f of [while_!, page.look({ range: { from: began + 10_000, to: began + 25_000 } })]) {
      expect(names(f)).toEqual(["Main", "Agent 1", "Agent 2"]);
      expect(line(f, "Main")).toEqual([[Seg.agents, 15]]);
    }
    expect(line(page.look({ range: { from: began, to: over - 5000 } }), "Main")).toEqual([[Seg.agents, Math.round((over - began) / 1000 - 5)]]);
    /* nothing runs at all, and yet it waits: its agent will go on, for now that one's tools are at work */
    const between = page.look({ range: { from: pause + 2000, to: pause + 6000 } });
    expect(names(between)).toEqual(["Main", "Agent 3"]);
    expect([line(between, "Main"), line(between, "Agent 3")]).toEqual([[[Seg.agents, 4]], [[Seg.tools, 4]]]);
    /* the client was at work for 20 s after its first answer, and the picture ends after 12 of them */
    const first = server.began + server.jobs[0]!.to, f = page.look({ range: { from: first - 2000, to: first + 12_000 } });
    expect(line(f, "Main")).toEqual([[Seg.gen, 2], [Seg.tools, 12]]);
    expect(f.kpis.time.tools).toBeCloseTo(12, 0);
    /* and one that lies wholly in that pause */
    const inside = page.look({ range: { from: first + 4000, to: first + 12_000 } });
    expect([names(inside), line(inside, "Main"), Math.round(inside.kpis.time.tools)]).toEqual([["Main"], [[Seg.tools, 8]], 8]);
  });
  it("lets a chat wait up to the end of its last agent, also if it does not go on", async () => {
    const { world, server, page } = await begin();
    await world.play(async () => {
      const main = chat(server, "main");
      await main.work(3, 600, 1500);
      await Promise.all(["A", "B"].map((name, i) => agent(main, name).work(8 + 4 * i, 1400, 2500, 1)));
    });
    /* the client was closed: the chat does not go on */
    await world.pass(40);
    const last = Math.max(...server.jobs.map((j) => server.began + j.to)), f = page.look({ period: 60 });
    expect(names(f)).toEqual(["Main", "Agent 2"]);
    expect(line(f, "Main")).toEqual([[Seg.agents, Math.round((last - f.from) / 1000)]]);
  });
  it("keeps a chat in the short periods too when its agents are at work for a quarter of an hour", async () => {
    const { world, server, page } = await begin({ context: 900_000 });
    const seen: string[][] = [];
    await world.play(async () => {
      const main = chat(server, "main");
      await main.work(3, 600, 1500);
      for (const minutes of [5, 13]) world.later(minutes * 60_000, () => seen.push(names(page.look({ period: 60 }))));
      await agent(main, "A").work(90, 1800, 2500, 1);
    });
    expect(seen).toEqual([["Main", "Agent 1"], ["Main", "Agent 1"]]);
  });
  it("leaves new agents their numbers in the slots", async () => {
    const { world, server, page } = await begin(), called: (string | undefined)[][] = [], look = () => called.push(page.live.slots.map((s) => s.who?.name));
    await world.play(async () => {
      const main = chat(server, "main");
      await main.work(3, 600, 1500);
      const began = world.now;
      world.later(12_000, () => { look(); page.look({ range: { from: began - 10_000, to: began - 1000 } }); });
      world.later(14_000, look);
      await Promise.all(["A", "B", "C"].map(async (name, i) => { await world.sleep(i); await agent(main, name).say(5000); }));
    });
    expect(called).toEqual([["Agent 1", "Agent 2", "Agent 3"], ["Agent 1", "Agent 2", "Agent 3"]]);
  });
  it("numbers agents that begin in the same moment as the server did, while they run and afterwards", async () => {
    const { world, server, page } = await begin(), called = new Map<number, Set<string>>();
    /* in the first look they have no number yet */
    const note = (task: number | null, name?: string) => { if (task !== null && name && name !== "Agent") called.set(task, (called.get(task) ?? new Set()).add(name)); };
    page.onHear = (m) => { if (m.type === "live") for (const s of m.slots) note(s.task, s.who?.name); };
    await world.play(async () => { const main = chat(server, "main"); await main.work(3, 600, 1500); await Promise.all([3000, 900, 2000].map((gen, i) => agent(main, "ABC"[i]!).say(gen, 100 * (3 - i)))); });
    await world.pass(3);
    for (const l of page.look({ period: 300 }).lanes) for (const k of new Set(l.refs)) if (k >= 0) note(page.frame.refs[k]!.task, l.who.name);
    const agents = server.jobs.filter((j) => j.who?.boss).map((j) => j.task).sort((a, b) => a - b);
    expect(agents.map((task) => [...called.get(task)!])).toEqual([["Agent 1"], ["Agent 2"], ["Agent 3"]]);
  });
  it("says the same when it is pointed at, when it is chosen, and in the column of its hour", async () => {
    const { world, server, page } = await begin(), hour = new Date(world.now).setMinutes(60, 0, 0);
    /* agents at work over the full hour, and again with an answer that is still being written */
    const compare = (from: number, to: number) => {
      const { split, tokens, cache } = page.ask<SpanFacts>({ about: "span", from, to }).tiles, { time, tokens: t, cache: c } = page.look({ range: { from, to: Math.min(to, world.now) } }).kpis, work = time.gen + time.read + time.hold;
      expect(split).toBeCloseTo(work / (work + time.tools) * 100, 1);
      expect([tokens, cache]).toEqual([t.gen + t.read + t.cached, c.cached / c.prompt * 100]);
      return { split: split!, tokens: tokens! };
    };
    await world.pass((hour - world.now) / 1000 - 50);
    await world.play(async () => { const main = chat(server, "main"); await main.work(3, 600, 1500, 8); await Promise.all(["A", "B", "C"].map((name) => agent(main, name).work(8, 2000, 2500, 1))); await main.say(600, 1500, 15); void main.say(9000); await world.sleep(30); });
    await world.pass(6);
    expect(server.jobs.some((j) => server.began + j.from < hour && server.began + j.to > hour)).toBe(true);
    /* it begins in the middle of a pause of eight seconds, and ends in that of one of the agents or while all of them write */
    const first = server.began + server.jobs[0]!.to;
    expect(compare(first + 2000, first + 12_000).split).toBeLessThan(50);
    for (const from of [hour - 3_600_000, hour]) {
      /* the hour that is running comes with the present, and there with what is still being written; so does the time of the one before, for what still runs may have begun in it */
      const { split, tokens } = compare(from, from + 3_600_000), { activity: a } = page.tables.activity!, k = (from < new Date(world.now).setHours(0, 0, 0, 0) ? 28 : 29) * 24 + new Date(from).getHours(), { hour: now, slots } = page.live, column = from === hour ? now : { gen: a.gen[k]!, read: a.read[k]!, cached: a.cached[k]!, ...now.before };
      expect(column.gen + column.read + column.cached - (from === hour ? slots.reduce((sum, s) => sum + s.ctx, 0) : 0)).toBe(tokens);
      /* of the present the last look is up to a second old, and the hour has only just begun */
      expect(Math.abs(split - column.sec / (column.sec + column.tools) * 100)).toBeLessThan(from === hour ? 2 : 1);
    }
  });
});

describe("while a request runs", () => {
  /** What the page calls those that are in the slots, wherever it names them. */
  function namesIn(m: FromEngine): Record<string, (string | undefined)[]> {
    if (m.type === "live") return { boxes: m.slots.map((x) => x.who?.name) };
    if (m.type === "table" && m.table.name === "slots") return { table: m.table.slots.filter((x) => x.state !== "free").map((x) => x.who?.name) };
    if (m.type !== "frame" || !m.context) return {};
    const { columns, owners, people, sizes, slots } = m.context, end = Array.from({ length: slots }, (_, s) => (s + 1) * columns - 1).filter((k) => sizes[k]);
    return { tile: m.kpis.context.now.map((x) => x.who.name), strip: end.map((k) => people[owners[k]!]!.name) };
  }
  it("does not call a small request beside a chat Main as well", async () => {
    const { world, server, page } = await begin({}, { poll: 250 }), twice = new Set<string>();
    page.onHear = (m) => { for (const [where, names] of Object.entries(namesIn(m))) if (names.filter((n) => n === "Main").length > 1) twice.add(where); };
    await world.play(async () => {
      const main = chat(server, "main");
      await main.say(300);
      const long = main.say(1500, 20_000);
      await world.sleep(4);
      await server.ask(null, words(600), 300);
      expect(page.live.slots.length).toBe(2);
      await long;
    });
    expect([...twice]).toEqual([]);
  });

  it("does not guess from another chat how much of a prompt is still to be read", async () => {
    const { world, server, page } = await begin(), told: [says: number, is: number][] = [];
    page.onHear = (m) => {
      if (m.type === "live") for (const x of m.slots) {
        const j = server.jobs.find((q) => q.task === x.task)!;
        if (x.state === "read" && x.share !== null && j.slot.job === j) told.push([x.share, server.held() / size(j.text)]);
      }
    };
    await world.play(async () => {
      const old = chat(server, "old"), main = chat(server, "main");
      await old.say(300);
      await old.work(3, 300, 50_000);
      await world.sleep(30);
      await main.say(300);
      await main.work(4, 300, 25_000);
    });
    /* after three seconds of a long prompt the log knows it */
    expect(told.length).toBeGreaterThan(5);
    expect(told.filter(([says, is]) => Math.abs(says - is) > 0.1)).toEqual([]);
  });

  it("tells no speed while the server does not answer", async () => {
    const { world, server, page } = await begin();
    void chat(server, "main").say(20_000);
    await world.pass(10);
    expect(page.live.gen).toBeCloseTo(200, -1);
    world.server = null;
    await world.pass(15);
    expect([page.live.gen, page.live.read]).toEqual([null, null]);
  });
});

describe("what is told afterwards", () => {
  it("knows that it was paused also if an answer was still on its way at that moment", async () => {
    const { world, server, page } = await begin({}, { poll: 10_000 }), main = chat(server, "main");
    await world.play(() => main.work(3, 500, 1500));
    /* the counters have been asked for, and before they arrive somebody presses pause */
    world.server = { answer: (path, method, range) => { if (path === "/metrics") { page.tell({ type: "set", paused: true }); world.server = server; } return server.answer(path, method, range); } };
    await world.play(() => main.work(40, 500, 1500, 1));
    page.tell({ type: "set", paused: false });
    await world.play(() => main.work(4, 500, 1500));
    expect(page.engine.events().find((e) => e.kind === "away")?.label).toBe("Page was paused");
  });
  it.each(["No connection", "Page was paused"])("says why nothing was seen: %s", async (why) => {
    const reason = (t: Tab) => t.engine.events().find((e) => e.kind === "away")?.label;
    /* afterwards the log may be read before the counters or the other way round */
    for (const more of [0, 5]) {
      const { world, server, page } = await begin({}, { poll: 10_000 }), main = chat(server, "main");
      await world.play(() => main.work(3, 500, 1500));
      if (why === "No connection") world.server = null; else page.tell({ type: "set", paused: true });
      await world.play(() => main.work(40, 500, 1500, 1));
      await world.pass(more);
      if (why === "No connection") world.server = server; else page.tell({ type: "set", paused: false });
      await world.play(() => main.work(4, 500, 1500));
      expect(reason(page)).toBe(why);
      /* of a page that is opened only now it is right to say this */
      expect(reason(await openNow(world))).toBe("Page was closed");
    }
  });

  it("does not count the time in which an agent is summed up as that of its tools", async () => {
    const { later, watched } = await bothWays(async (s) => {
      const main = chat(s, "main"), a = agent(main, "A"), summary = { name: "summary of A", of: a, boss: main }, text = words(20_400);
      await main.say(300);
      await main.say(500, 1500);
      await a.say(300, 0, 2);
      await a.work(4, 300, 9000, 2);
      /* asked for twice: the first time while it is still at work */
      const first = s.ask(summary, text, 1000);
      await a.say(300, 9000, 0);
      await first;
      a.text = [...AGENT, ...(await s.ask(summary, text, 4000))!, ...words(3000)];
      await a.work(3, 300, 2000, 2);
      await main.say(500, 1500);
    });
    for (const page of [watched, later]) {
      const id = page.engine.stats().tasks.find((t) => t.boss && !t.kind)!.id, { sums } = page.ask<TaskDetail>({ about: "task", id, width: 1000 });
      const { kinds, spans } = page.look().lanes.find((l) => l.ids.includes(id))!, waits = [...kinds].reduce((ms, k, i) => ms + (k === Seg.summary ? spans[i * 2 + 1]! - spans[i * 2]! : 0), 0);
      /* two seconds each, five times before it and twice after it */
      expect(sums[Seg.tools]).toBeCloseTo(7 * 2, 0);
      /* 4,000 tokens take 20 s */
      expect(sums[Seg.summary]).toBeGreaterThan(20);
      expect(waits / 1000).toBeCloseTo(sums[Seg.summary]!, 0);
    }
  });

  it("draws a picture that takes long only now and then, however many requests end meanwhile", async () => {
    const { world, server, page } = await begin(), pictures: number[] = [];
    page.look({ period: 60 * 86_400 });
    /* a quarter of a second for each of them, as with 30,000 requests */
    let time = 0;
    vi.stubGlobal("performance", { now: () => (time += 250) });
    page.onHear = (m) => { if (m.type === "frame") pictures.push(world.now); };
    await world.play(() => chat(server, "main").work(40, 100, 300, 0.7));
    expect(server.jobs.length).toBe(40);
    expect(pictures.length).toBeGreaterThan(3);
    for (const [i, t] of pictures.entries()) if (i > 1) expect(t - pictures[i - 1]!).toBeGreaterThanOrEqual(9750);
  });

  it("says how few requests ran at once, not that it was none", async () => {
    const { world, server, page } = await begin();
    await world.play(() => Promise.all([1, 2, 3].map((n) => new Chat(server, "chat " + n, words(3000 * n)).say(3000 + 500 * n))));
    const from = server.began + 6000, { big } = page.look({ range: { from, to: from + 10_000 }, big: { id: "atonce", width: 300 } });
    expect(big!.facts).toMatchObject({ lo: 3, hi: 3, avg: 3 });
    expect(big!.curve.lo![0]).toBe(3);
  });
});

describe("a server without a log", () => {
  it("shows a chat as one task, in its slot and with its size", async () => {
    const { world, server, page } = await begin({ silent: true });
    await world.play(async () => {
      await server.ask(null, words(2000), 100);
      await world.sleep(2);
      /* the page looks into every pause */
      await chat(server, "main").work(10, 500, 1500, 1.5);
    });
    await world.pass(3);
    expect(tasksOf(page)).toBe("Main 10; short 1");
    expect(page.look().lanes.map((l) => `${l.who.name} ${l.n}`)).toEqual(["Slot 0 1", "Slot 1 10"]);
    expect(page.engine.rows.map((x) => [x.slot, x.ctx])).toEqual(server.jobs.map((j) => [j.slot.id, size(j.text) + j.gen - 1]));
  });
  /* today a server counts what was in the cache as soon as a request begins, and a prompt while it is read; an older one counts the prompt when it
   * has been read, and says nothing about the cache */
  it.each([["today", false], ["older", true]])("tells each request exactly, also when the next one has begun before the next look or one was stopped: %s", async (_name, older) => {
    const { world, server, page } = await begin({ silent: true, older });
    await world.play(async () => {
      const main = chat(server, "main");
      await main.work(5, 500, 1500, 0.4);
      void server.ask(main, [...main.text, ...words(30_000)], 500);
      await world.sleep(2);
      server.stop(server.jobs.at(-1)!);
      await world.sleep(3);
      await main.work(5, 500, 1500, 0.4);
    });
    await world.pass(3);
    const answered = server.jobs.filter((j) => j.gen);
    expect(page.engine.rows.map((x) => [x.slot, x.n, x.ctx, x.cached])).toEqual(answered.map((j) => [j.slot.id, 1, size(j.text) + j.gen - 1, j.cached]));
    expect(tasksOf(page)).toBe("Main 10");
  });
  it("loses nothing and counts nothing twice of chats side by side, though prompts are counted while others write", async () => {
    const { world, server, page } = await begin({ silent: true, context: 900_000 });
    await world.play(() => Promise.all([1, 2, 3, 4].map(async (n) => {
      const c = new Chat(server, "chat " + n, words(9000));
      for (let i = 0; i < 12; i++) await c.say(60 + 170 * ((i * n) % 7), 2000 + 9000 * ((i + n) % 4), 0.3 + 0.4 * n);
    })));
    await world.pass(8);
    const { rows } = page.engine, sum = (list: { gen: number; read: number; cached: number | null }[]) => [sumOf(list, (x) => x.gen), sumOf(list, (x) => x.cached ?? 0), sumOf(list, (x) => x.read)], [gen, cached, read] = sum(rows), truth = sum(server.jobs);
    expect([gen, cached]).toEqual(truth.slice(0, 2));
    expect(Math.abs(read! / truth[2]! - 1)).toBeLessThan(0.005);
  });
  it("counts all that was running when it was opened", async () => {
    const { world, server } = await begin({ silent: true });
    /* one ends a second after the other, and the prompts of both have been counted long before */
    for (const [name, gen] of [["a", 2000], ["b", 2200]] as const) void new Chat(server, name, words(9000)).say(gen);
    await world.pass(6);
    const page = await world.open({ host: "same-server" });
    await world.pass(12);
    expect(page.engine.rows.map((x) => [x.gen, x.read])).toEqual([[2000, 9500], [2200, 9500]]);
  });
  it.each([["was away for a while", 40, 160], ["is there only later", 0, 90]])("does not count once more what it has counted, when the log %s", async (_when, from, to) => {
    const { world, server } = await begin(), began = world.now;
    world.server = { answer: (path, method, range) => server.answer(/^\/(server|start)/.test(path) && world.now >= began + from * 1000 && world.now < began + to * 1000 ? "/nothing" : path, method, range) };
    const page = await world.open({ host: "same-server" });
    await world.play(() => chat(server, "main").work(60, 500, 1500, 1.5));
    await world.pass(70);
    const { rows } = page.engine;
    expect(rows.some((x) => x.log) && rows.some((x) => !x.log)).toBe(true);
    /* one that ends in the very moment of the change may be missing */
    expect(Math.abs(sumOf(rows, (x) => x.n) - 60)).toBeLessThanOrEqual(1);
    expect(page.engine.stats().all.gen).toBe(sumOf(rows, (x) => x.gen));
  });
  it("counter-test: does not take two requests between two looks for a large one", async () => {
    const { world, server, page } = await begin({ silent: true }, { poll: 5000 });
    await world.play(() => chat(server, "main").work(12, 300, 1500));
    await world.pass(6);
    expect(Math.max(...page.engine.rows.map((x) => x.ctx ?? 0))).toBeLessThanOrEqual(server.held());
  });
});
