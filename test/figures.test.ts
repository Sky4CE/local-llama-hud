import { afterEach, describe, expect, it, vi } from "vitest";
import { Seg, type Frame, type SpanFacts } from "../src/shared/protocol.ts";
import { begin, Chat, stripOf, watchSlots, words, wrongIn } from "./story.ts";

/* Every figure is held against what the made-up server really did, or against another place on the page that tells the same. Each of these was wrong once. */

afterEach(() => { vi.unstubAllGlobals(); });

describe("how fast each of several requests is", () => {
  /* the first figure of the page said "600 tok/s" and below it "600 each, 3 at once" */
  const alike = { avg: 600, many: 3, per: 200 }, close = ({ avg, many, per }: typeof alike) => [avg / alike.avg, many / alike.many, per / alike.per].map((v) => v.toFixed(1));
  it("is told while they run", async () => {
    const { world, server, page } = await begin();
    for (const [i, name] of ["one", "two", "three"].entries()) void new Chat(server, name, words(3000 + i)).say(20_000);
    await world.pass(80);
    expect(close(page.look({ period: 60 }).gen.facts!)).toEqual(["1.0", "1.0", "1.0"]);
  });
  it("is told of a minute in the middle of them, long after", async () => {
    const { world, server, page } = await begin();
    await world.play(() => Promise.all(["one", "two", "three"].map((name, i) => new Chat(server, name, words(3000 + i)).say(20_000))).then(() => world.sleep(3)));
    const from = server.began + 20_000;
    expect(close(page.look({ range: { from, to: from + 60_000 } }).gen.facts!)).toEqual(["1.0", "1.0", "1.0"]);
  });
});

describe("the average of an answer that still runs", () => {
  /** One that is being written since so many seconds, at 200 tokens a second. */
  async function writing(seconds: number) {
    const w = await begin();
    await w.world.pass(10.25);
    void new Chat(w.server, "main", words(7000), 300).say(20_000).catch(() => {});
    const job = w.server.jobs[0]!;
    await w.world.pass(job.readMs / 1000 + seconds);
    return { ...w, turn: w.server.began + job.from + job.readMs };
  }
  it.each([1, 4])("is the same when another period is chosen %s s after the page was paused", async (wait) => {
    const { world, page } = await writing(4);
    page.tell({ type: "set", paused: true });
    await world.pass(wait);
    const { avg, lo } = page.look({ period: 60 }).gen.facts!;
    /* nothing is drawn again as long as it is paused: what it says now it says until somebody goes on */
    for (const v of [avg, lo]) expect(v).toBeCloseTo(200, -1);
  });
  it("is the same for its first seconds, while it runs and when it has ended", async () => {
    const { world, page, turn } = await writing(30), first = () => page.look({ range: { from: Math.round(turn), to: Math.round(turn + 3000) } }).gen.facts!, now = first();
    await world.pass(100);
    const then = first();
    expect(then.avg).toBeCloseTo(200, -1);
    expect(now.avg / then.avg).toBeLessThan(1.15);
    expect(now.hi / then.hi).toBeLessThan(1.15);
  });
  it("is told over more than six hours too: else nothing was generated on a morning with one long answer", async () => {
    const { world, server, page } = await begin();
    void new Chat(server, "main", words(9000)).say(60_000).catch(() => {});
    await world.pass(240);
    for (const period of [21_600, 43_200, 7 * 86_400]) { const f = page.look({ period }); expect(f.busy).toBeGreaterThan(200); expect(f.gen.facts?.avg).toBeCloseTo(200, -1); }
  });
});

describe("the last run", () => {
  it.each([false, true])("begins with its first request, also when that has ended and one that came later goes on (without a log: %s)", async (silent) => {
    const { world, server, page } = await begin({ silent });
    await world.pass(200);
    const start = world.now, began: number[] = [], look = () => { began.push(Math.round((page.look({ period: "run" }).from - start) / 1000)); };
    await world.play(async () => {
      const one = new Chat(server, "one", words(3000)).say(60_000);       /* 300 s */
      await world.sleep(180);
      const two = new Chat(server, "two", words(4000)).say(48_000);       /* 240 s */
      await world.sleep(60); look();
      await one; await world.sleep(20); look();
      await two; await world.sleep(5); look();
    });
    for (const s of began) expect(Math.abs(s)).toBeLessThan(6);
  });
  it("counts its agents on while the first of them is still at work", async () => {
    const { world, server, page } = await begin(), main = new Chat(server, "main", words(12_000)), rules = words(8000), a = new Chat(server, "A", rules, 600, main), b = new Chat(server, "B", rules, 700, main);
    let slots: (string | undefined)[] = [];
    await world.play(async () => {
      await main.say(300);
      await main.say(400, 1500);
      const first = a.say(56_000);                                        /* 280 s */
      await world.sleep(200);
      await main.say(400, 1500);
      const second = b.say(24_000);
      await world.sleep(20);
      slots = page.live.slots.map((s) => s.who?.name);
      await Promise.all([first, second]);
    });
    await world.pass(5);
    expect(new Set(slots)).toEqual(new Set(["Agent 1", "Agent 2"]));
    expect(page.look({ period: 900 }).lanes.map((l) => l.who.name)).toEqual(["Main", "Agent 1", "Agent 2"]);
  });
});

describe("what is pointed at", () => {
  it("tells of a chat how fast it was while it was at work, not what others did in its break", async () => {
    const { world, server, page } = await begin(), one = new Chat(server, "one", words(3000)), others = ["two", "three", "four"].map((name, i) => new Chat(server, name, words(5000 + i)));
    await world.play(async () => {
      await one.work(3, 2000, 1500);
      await world.sleep(130);
      await Promise.all(others.map((c) => c.work(8, 4000, 1500)));
      await world.sleep(130);
      await one.work(3, 2000, 1500);
    });
    await world.pass(3);
    const id = page.engine.rows[0]!.conv!, s = page.ask<SpanFacts>({ about: "span", ids: [id] });
    expect(page.engine.rows.filter((x) => x.conv === id).length).toBe(6);
    /* it was alone all the time that it was at work. The three others wrote 600 together */
    expect(s.gen).toBeCloseTo(200, -1);
  });
});

describe("the context", () => {
  /* llama-server -c 131072 -np 4 without --kv-unified: every slot has 32,768 tokens for itself. The made-up server says of itself that all share one, so that is taken
   * out of its log and of its start file, and the places in the file stay what they were */
  it.each([false, true])("is that of all slots together where each has one of its own (without a log: %s)", async (silent) => {
    const { world, server } = await begin({ slots: 4, context: 32_768, keeps: true, silent }), change = (s: string) => s.replaceAll("kv_unified = 'true'", "kv_unified = 'none'").replaceAll("--kv-unified", "            ");
    world.server = { answer: (path, method, range) => { const r = server.answer(path, method, range); return { ...r, body: change(r.body) }; } };
    const page = await world.open({ host: "same-server" }), chats = [1, 2, 3, 4].map((n) => new Chat(server, "chat " + n, words(4000 + n * 100)));
    await world.play(async () => { for (let i = 0; i < 4; i++) for (const c of chats) await c.say(400, 5000, 1); });
    await world.pass(8);
    /* each of the four is 80% full. It said 105k of 32.8k, 322% */
    const { kpis: { context: k }, context: c } = page.look({ period: 300 }), sum = Math.max(k.used, k.now.reduce((n, p) => n + p.size, 0));
    expect(sum).toBeGreaterThan(100_000);
    expect(sum / k.nCtx).toBeCloseTo(0.8, 1);
    expect(c!.most / c!.limit).toBeCloseTo(0.8, 1);
  });
  it("was full before a request had to wait and was not while it waited, whenever one looks at it", async () => {
    const { world, server, page } = await begin({ context: 100_000 }), truth = watchSlots(world), wrong: Record<string, string[]> = {};
    const look = (when: string) => { const f = page.look({ period: 120 }), own = wrong[when] = wrongIn(stripOf(f), truth, 3); if (f.context!.most > server.context * 1.01 || f.context!.most < 90_000) own.push("largest " + Math.round(f.context!.most)); };
    await world.play(async () => {
      void new Chat(server, "one", words(45_000)).say(4600);
      void new Chat(server, "two", words(50_000)).say(16_000);
      await world.sleep(17);
      const waits = server.jobs[1]!;
      server.pause(waits);
      await world.sleep(10); look("while it waits");
      await world.sleep(10); server.resume(waits);
      while (waits.pause) await world.sleep(0.1);
      await world.sleep(12); look("when it goes on");
      while (waits.to === Infinity) await world.sleep(0.5);
      await world.sleep(5); look("when it has ended");
    });
    expect(wrong).toEqual({ "while it waits": [], "when it goes on": [], "when it has ended": [] });
  });
  it("is without the text of a chat as soon as its agent has begun, also before the log is read again", async () => {
    for (const later of [0.3, 1.5, 2.6, 3.7]) {
      const { world, server, page } = await begin({ context: 200_000 });
      await world.play(async () => { const main = new Chat(server, "main", words(12_000)); await main.say(300); await main.say(500, 135_000); await world.sleep(6 + later); void new Chat(server, "agent", words(20_000)).say(8000); });
      const began = world.now, most = 12_500 + 300 + 135_000 + 500;
      for (let i = 1; i <= 6; i++) {
        await world.pass(1);
        const f = page.frame, since = stripOf(f).filter(([t]) => t > began + 1300 && t <= f.to).map(([, n]) => n);
        expect([later, i, Math.round(f.kpis.context.peak)]).toEqual([later, i, expect.closeTo(most, -2)]);
        expect(Math.max(0, ...since)).toBeLessThan(30_000);
      }
    }
  });
  it.each([false, true])("was never less full in a longer period (without a log: %s)", async (silent) => {
    const { world, server, page } = await begin({ silent, keeps: true, slots: 2 });
    await world.play(async () => { const one = new Chat(server, "one", words(40_000)), two = new Chat(server, "two", words(60_000)); await one.say(500); await two.say(500); await one.say(500, 1500); });
    await world.pass(5);
    const most = (period: number) => page.look({ period }).context!.most;
    expect(most(300)).toBeGreaterThan(100_000);
    expect(most(43_200)).toBeGreaterThanOrEqual(most(300) * 0.99);
  });
});

describe("the timeline", () => {
  const line = (f: Frame) => f.lanes.flatMap((l) => [...l.kinds].map((k, i) => [k, Math.round((l.spans[i * 2 + 1]! - l.spans[i * 2]!) / 1000)]));
  it.each([false, true])("shows a pause of the client that goes on over the end of a stretch (without a log: %s)", async (silent) => {
    const { world, server, page } = await begin({ silent });
    await world.play(async () => { const main = new Chat(server, "main", words(3000)); await main.say(600, 1500, 20); await main.say(600, 1500); });
    await world.pass(5);
    const first = server.began + server.jobs[0]!.to, f = page.look({ range: { from: first + 4000, to: first + 12_000 } });
    expect(Math.round(f.kpis.time.tools)).toBe(8);
    expect(line(f)).toEqual([[Seg.tools, 8]]);
  });
});
