import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env } from "../src/engine/env.ts";
import { blankRun, log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { requestDetail, spanFacts } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";
import { arraysOf, buildFrame, tilesOf } from "../src/engine/view.ts";
import { Seg, type View } from "../src/shared/protocol.ts";
import { engine, JOBS } from "./morning.ts";

const NOW = Date.now(), request = (more: Partial<Row>): Row => ({ t: NOW - 60_000, n: 1, gen: 100, read: 100, readSec: 1, cached: 900, tps: 100, ctx: 1100, nCtx: 10_000, slot: 0, conv: 1, ...more }) as unknown as Row;
const view = (big: string | null): View => ({ period: 300, range: null, stage: 1000, spark: 300, big: big ? { id: big, width: 1000 } : null, only: null, sort: { key: "t", down: true }, log: false, sensors: false });

describe("what several requests come to", () => {
  /* a large one almost all from the cache, and a small one that was read in full */
  const large = request({ t: NOW - 60_000, cached: 99_000, read: 1000, readSec: 1, gen: 200, tps: 100, ctx: 100_200 }), little = request({ t: NOW - 57_000, cached: 0, read: 1000, readSec: 0.5, gen: 50, tps: 100, ctx: 1050 });
  beforeEach(() => { log.runs.length = 0; log.run = null; setRows([large, little]); });

  it("weighs a share by its tokens", () => { const t = tilesOf([large, little]); expect(t["cache"]).toBeCloseTo(98.02, 1); expect(t["tokens"]).toBe(200 + 100_000 + 50 + 1000); expect(t["context"]).toBe(100_200); });
  it("says the same in the tile and in the large chart", () => {
    const f = buildFrame(view("cache"), NOW), k = f.kpis.cache;
    expect(f.big!.facts!.avg).toBeCloseTo(k.cached / k.prompt * 100, 3);
    expect(f.big!.kind).toBe("stems");
  });
  it("counts how many ran at once", () => {
    setRows([request({ t: NOW - 100_000, readSec: 0, read: 0, gen: 5000, tps: 100 }), request({ t: NOW - 100_000, readSec: 0, read: 0, gen: 2500, tps: 100, slot: 1 })]);        /* 50 s, and 25 s beside it */
    const b = buildFrame(view("atonce"), NOW).big!;
    expect(b.facts!.hi).toBe(2);
    expect(b.facts!.avg).toBeCloseTo(75 / 300, 2);
  });
  it("tells the pauses of the client, but no breaks", () => {
    setRows([request({ t: NOW - 200_000, gen: 100, tps: 100, readSec: 0 }), request({ t: NOW - 190_000, gen: 400, tps: 100, readSec: 0 }), request({ t: NOW - 10_000, gen: 100, tps: 100, readSec: 0 })]);
    const b = buildFrame(view("pauses"), NOW).big!;
    expect(b.facts!.n).toBe(1);
    expect(b.facts!.avg).toBeCloseTo(6, 3);
  });
  it("does not wait for the end of a day that is not over", () => {
    const s = spanFacts({ from: NOW - 300_000, to: NOW + 3_600_000 })!;
    expect(s.to).toBeLessThanOrEqual(Date.now());
    expect(s.rows.length).toBe(2);
    expect(s.tiles["time"]).toBeCloseTo(3 + 1, 1);
  });
  it("ends a pause with a small request too", () => {
    /* 60 s, a title of 0.5 s, 70 s: two pauses, not one of more than two minutes */
    setRows([request({ t: NOW - 200_000, gen: 100, tps: 100, readSec: 0 }), request({ t: NOW - 139_500, gen: 50, tps: 100, readSec: 0, side: true, conv: null }), request({ t: NOW - 68_500, gen: 100, tps: 100, readSec: 0 })]);
    const { time } = buildFrame(view(null), NOW).kpis;
    expect(time.gen).toBeCloseTo(2.5, 3);
    expect(time.tools).toBeCloseTo(60 + 70, 3);
  });
  it("shows in the columns what the tile says", () => {
    const f = buildFrame(view("split"), NOW), b = f.big!, t = f.kpis.time, mini = f.minis!.find((m) => m.id === "split")!;
    for (const m of [b, mini]) {
      const ms = (i: number) => Math.min(300_000, m.curve.t[i]! + m.step / 2) - Math.max(0, m.curve.t[i]! - m.step / 2), sum = m.parts!.map((p) => p.reduce((a, q, i) => a + q / 100 * ms(i) / 1000, 0));
      [t.gen, t.read, t.hold, t.tools].forEach((v, k) => expect(sum[k]).toBeCloseTo(v, 1));
    }
    expect(t.tools).toBeGreaterThan(0);
  });
  it("ends the last column at the present, though a long chart is a little ahead of it", () => {
    const f = buildFrame({ ...view("split"), period: 43_200 }, NOW), mini = f.minis?.find((m) => m.id === "split");
    expect(f.to).toBeGreaterThan(NOW - 1);
    for (const m of [f.big!, ...(mini ? [mini] : [])]) expect(f.from + m.end!).toBe(NOW);
  });
  it("lets a column that has only just begun grow, instead of pressing all others flat", () => {
    /* a quarter of an hour every morning, and half a minute since ten o'clock: columns of two hours */
    const at = (day: number, h: number, s = 0) => new Date(2026, 11, day, h, 0, s).getTime(), worked = (t: number, sec: number) => request({ t: t + sec * 1000, gen: sec * 100, tps: 100, readSec: 0, read: 0 });
    setRows([...[23, 24, 25, 26, 27, 28].map((d) => worked(at(d, 8), 900)), worked(at(29, 10), 30)]);
    const f = buildFrame({ ...view("split"), period: 7 * 86_400 }, at(29, 10, 60)), b = f.big!, v = [...b.curve.v];
    expect(b.step).toBe(2 * 3_600_000);
    expect(v.at(-1)).toBeCloseTo(30 / 7200 * 100, 2);
    expect(Math.max(...v)).toBeCloseTo(12.5, 2);
    /* and by its height one still finds how long it was */
    expect(v.reduce((sum, q) => sum + q / 100 * b.step / 1000, 0)).toBeCloseTo(f.kpis.time.gen, 1);
    /* over minutes the columns of a run are full, the last one too */
    expect(buildFrame(view("split"), at(29, 10, 25)).big!.curve.v.at(-1)).toBeCloseTo(100, 1);
  });
  it("says so where there was nothing, for the page would keep the picture before", () => {
    for (const id of ["atonce", "split", "tokens", "gen", "hw_gpu_load"]) {
      const b = buildFrame(view(id), NOW - 86_400_000).big;
      expect(b, id).toMatchObject({ id, facts: null });
      expect(b!.curve.t.length, id).toBe(0);
    }
  });
  it("draws a run that is narrower than a pixel as writing, although it begins with reading", () => {
    /* 4,200 requests in runs of 60 over 30 days, each run 5 minutes long: a pixel is 43 minutes */
    setRows(Array.from({ length: 4200 }, (_, i) => request({ t: NOW - (70 - Math.floor(i / 60)) * 10 * 3_600_000 + (i % 60) * 5000 + 5000, gen: 300, tps: 100, readSec: 1 })));
    const lane = buildFrame({ ...view(null), period: 30 * 86_400 }, NOW).lanes[0]!;
    expect(lane.kinds.length).toBeGreaterThan(50);
    expect([...lane.kinds].every((k) => k === Seg.gen)).toBe(true);
  });
  it.each<[what: string, chats: number, runs: number, each: number, days: number]>([["over days", 2, 40, 30, 7], ["where there are more requests than can be sent", 2, 400, 30, 30], ["also within some hours", 4, 1, 1200, 0.2]])("%s it sums up what everybody wrote in every step of the curve", (_what, chats, runs, each, days) => {
    /* runs of requests of which no two are alike. Always five minutes after midnight, so that a run goes on over the edge of a step every time, and not only at some minutes of the day */
    const NOW = new Date(2026, 11, 29, 0, 5).getTime(), many = Array.from({ length: chats * runs * each }, (_, i) => { const run = Math.floor(i / each / chats), k = i % (each * chats), slot = k % chats, gen = 100 + (i * 37) % 900; return request({ t: NOW - 60_000 - (runs - run - 1) * 6 * 3_600_000 - Math.floor(k / chats) * 14_000, gen, tps: 100 + (i * 13) % 150, readSec: 0.5, ctx: 2000 + (i * 7919) % 90_000, slot, conv: slot + 1 }); }).sort((a, b) => a.t - b.t);
    setRows(many);
    const f = buildFrame({ ...view(null), period: days * 86_400 }, NOW), found = new Set<Row>();
    expect([f.long, f.lanes.length, f.refs.length > 0]).toEqual([days > 0.25, chats, many.length <= 4000]);
    const { t, v } = f.gen.curve, steps = [...t].flatMap((a, i): [number, number][] => (v[i] === v[i + 1] && t[i + 1]! > a ? [[a, t[i + 1]!]] : []));
    f.lanes.forEach(({ blocks }, slot) => {
      const own = many.filter((x) => x.slot === slot), told = Array.from({ length: blocks!.length / 4 }, (_, i) => [...blocks!.subarray(i * 4, i * 4 + 4)] as [number, number, number, number]);
      expect(told.length).toBeGreaterThan(20);
      let end = 0;
      for (const [a, b, tps, size] of told) {
        const parts = own.map((x) => ({ x, ms: Math.min(f.from + b, x.t) - Math.max(f.from + a, x.t - x.gen / x.tps * 1000) })).filter((q) => q.ms > 0), ms = parts.reduce((n, q) => n + q.ms, 0), thin = 5 * (f.to - f.from) / 1000;
        for (const { x } of parts) found.add(x);
        /* all of their tokens in all of the time in which they were written, and not every request alike */
        if (ms > 1000) expect(tps / (parts.reduce((n, q) => n + q.x.tps * q.ms, 0) / ms)).toBeCloseTo(1, 1);
        expect(parts.map((q) => q.x.ctx)).toContain(size);
        expect(size).toBeGreaterThanOrEqual(Math.max(0, ...parts.filter((q) => q.ms > 1000).map((q) => q.x.ctx!)));
        /* from his first moment to his last, but so that it can be seen. After thirty days a Float32 is off by a quarter of a second */
        if (a > 0 && b < f.to - f.from - 600) expect(b - a).toBeGreaterThan(thin * 0.99);
        if (b - a > thin * 1.01) expect([Math.min(...parts.map((q) => q.x.t - q.x.gen / q.x.tps * 1000)) - f.from - a < 600, b - (Math.max(...parts.map((q) => q.x.t)) - f.from) < 600]).toEqual([true, true]);
        /* one after the other, and over days right below the steps of the curve */
        expect(a).toBeGreaterThanOrEqual(end);
        end = b;
        /* the last one may reach into the step before, for its own has only just begun */
        if (f.long) expect(steps.some(([p, q]) => p <= a + 1 + (q > f.to - f.from - 600 ? thin : 0) && q >= b - 1), `${a} to ${b}`).toBe(true);
      }
    });
    /* nobody is left out, also not who wrote for less than a pixel between two pauses */
    expect(found.size).toBe(many.filter((x) => x.t > f.from).length);
    /* it goes to the page as it is, without a copy */
    for (const l of f.lanes) expect(arraysOf(f)).toContain(l.blocks!.buffer);
  });
  it("whoever is at work now can be seen over days, also when a step of the curve has only just begun", () => {
    /* it is a minute past midnight, and the picture shows thirty days: a pixel is 43 minutes */
    const now = new Date(2026, 11, 29, 0, 1).getTime(), px = 30 * 86_400_000 / 1000;
    setRows([request({ t: now - 20_000, gen: 300, tps: 100, ctx: 5000 })]);
    const [a, b] = buildFrame({ ...view(null), period: 30 * 86_400 }, now).lanes[0]!.blocks!;
    expect((b! - a!) / px).toBeGreaterThan(4.9);
    /* as far as nobody stands there already */
    setRows([request({ t: now - 7_200_000, gen: 300, tps: 100 }), request({ t: now - 20_000, gen: 300, tps: 100, ctx: 5000 })]);
    const two = [...buildFrame({ ...view(null), period: 30 * 86_400 }, now).lanes[0]!.blocks!];
    expect(two.length).toBe(8);
    expect(two[4]!).toBeGreaterThanOrEqual(two[1]!);
  });
  it("sums nothing up as long as every request can be told apart", () => {
    setRows(Array.from({ length: 300 }, (_, i) => request({ t: NOW - i * 10_000, gen: 500, tps: 100 })).reverse());
    const f = buildFrame({ ...view(null), period: 3600 }, NOW);
    expect([f.refs.length, f.lanes.some((l) => l.blocks)]).toEqual([300, false]);
  });
  it("counts a pause that began before the period from its first moment", () => {
    setRows([request({ t: NOW - 330_000, gen: 100, tps: 100, readSec: 0 }), request({ t: NOW - 279_000, gen: 100, tps: 100, readSec: 0 })]);
    expect(buildFrame(view(null), NOW).kpis.time.tools).toBeCloseTo(20, 3);
  });
  it("shows a request of 25 minutes in every part of it, also in one that was over long before it ended", () => {
    const MIN = 60_000, end = NOW - 5 * MIN, run = Object.assign(blankRun("a"), { unified: true, nCtx: 131_072, start: NOW - 200 * MIN, lastAt: 200 * MIN });
    log.runs.push(run); log.run = run;
    /* a computer without a large graphics card: a prompt of 90,000 tokens takes 20 minutes, the answer five */
    setRows([request({ t: end, gen: 2400, tps: 8, read: 90_000, readSec: 1200, cached: 0, ctx: 92_399, nCtx: 131_072, task: 5, log: "a", conv: end })]);
    for (const [a, b] of [[8, 12], [1, 6], [0, 3]] as const) {
      const from = end - 25 * MIN + a * MIN, f = buildFrame({ ...view(null), range: { from, to: from + (b - a) * MIN } }, NOW);
      expect(f.busy).toBeCloseTo((b - a) * 60, 0);
      expect(f.lanes.map((l) => [l.who.name, ...l.kinds])).toEqual([["Main", Seg.read]]);
    }
  });
  it("does not call it slower that one writes alone where three had written side by side before", () => {
    /* the machine is as fast as ever: 150 alone, 90 each where three share it */
    const MIN = 60_000, one = (end: number, slot: number, tps: number, par?: number) => request({ t: end, gen: tps * 60, tps, read: 1000, readSec: 0.2, slot, conv: slot + 1, ...(par ? { par } : {}) }), five = Array.from({ length: 15 }, (_, i) => i * 3.5 * MIN);
    const now = five.map((t) => one(NOW - 58 * MIN + t, 0, 150)), before = five.flatMap((t) => [0, 1, 2].map((s) => one(NOW - 118 * MIN + t + s, s, 90, 3))), hour = (at = NOW) => buildFrame({ ...view(null), period: 3600 }, at).gen;
    setRows([...before, ...now]);
    expect(hour().facts!.many).toBeCloseTo(1, 2);
    expect(hour().change).toBe(null);
    /* but if it was alone before as well, and faster. It is worked out anew every 20 seconds */
    setRows([...five.map((t) => one(NOW - 118 * MIN + t, 0, 200)), ...now]);
    expect(hour(NOW + 21_000).change).toBeCloseTo(-25, 1);
  });
  it("makes a picture out of 130,000 requests in sixty days: 215 in half an hour is what three agents did on one evening", () => {
    const n = 130_000;
    setRows(Array.from({ length: n }, (_, i) => request({ t: NOW - (n - i) * (59 * 86_400_000 / n), gen: 300, readSec: 0.1, draft: 60, acc: 180, steps: 120, pos: [90, 60, 30], task: i })));
    const { requests, draft } = buildFrame({ ...view(null), period: 60 * 86_400 }, NOW).kpis;
    expect([requests, ...draft.kept.map(Math.round)]).toEqual([n, 75, 50, 25]);
  });
});

describe("one figure in three places", () => {
  const watts = (wh: number) => ({ load: 99, power: 350, temp: 70, vram: 20, shared: 0, clock: 2000, wh });
  /* a prompt of 100,000 tokens is read for a minute, then the client gives up: no answer. Then a chat answers with 3,000 tokens, and a small request gives it a name */
  const stopped = request({ t: NOW - 120_000, gen: 0, tps: 1, read: 100_000, readSec: 60, cached: 0, ctx: 100_000, task: 1, stopped: "client", hw: watts(5.8333) });
  const chat = request({ t: NOW - 60_000, gen: 3000, tps: 105, read: 2000, readSec: 1.4, ctx: 40_000, cached: 35_000, task: 2, hw: watts(2.9167) }), title = request({ t: NOW - 55_000, gen: 12, read: 3000, readSec: 0.4, cached: 0, ctx: 3012, task: 3, side: true, conv: null, hw: null });
  beforeEach(() => { env.params.monitor = "http://x"; log.runs.length = 0; log.run = null; });
  afterEach(() => { env.params.monitor = null; });

  it.each(["energy", "cache"] as const)("%s: in the tile, in its large chart and where the stretch is pointed at", (id) => {
    setRows([stopped, chat, title].map((x) => ({ ...x })));
    const { kpis: k, big } = buildFrame(view(id), NOW), tile = id === "energy" ? k.energy.per1k! : k.cache.cached / k.cache.prompt * 100;
    expect(big!.facts!.avg).toBeCloseTo(tile, 1);
    expect(spanFacts({ from: NOW - 300_000, to: NOW })!.tiles[id]).toBeCloseTo(tile, 1);
  });
  it("tells no energy per 1,000 tokens where not one token was written", () => {
    setRows([{ ...stopped }]);
    expect(buildFrame(view(null), NOW).kpis.energy).toMatchObject({ per1k: null, wh: 5.8333 });
    expect(requestDetail(stopped.t)!.items.find(([label]) => label === "Energy")![1]).toBe("5.83 Wh");
  });
});

describe("a real morning", () => {
  it("was used as the log says", async () => {
    const e = await engine(false), now = Date.now(), { time } = e.buildFrame({ ...view(null), period: 43_200 }, now).kpis;
    /* straight from the numbers: the model at work, and pauses of two minutes at most */
    let end = -Infinity, model = 0, tools = 0;
    for (const j of [...JOBS].sort((a, b) => a.at - b.at)) { if (j.at > end && j.at - end <= 120_000) tools += j.at - end; model += Math.max(0, j.done - Math.max(end, j.at)); end = Math.max(end, j.done); }
    expect(tools / 1000).toBeGreaterThan(250);
    expect(Math.abs(time.tools - tools / 1000)).toBeLessThan(tools / 1000 * 0.03);
    expect(Math.abs(time.gen + time.read + time.hold - model / 1000)).toBeLessThan(model / 1000 * 0.03);
  });
  it("looks the same in a narrow stretch as in a wide one around it, however far one zooms in", async () => {
    const { start } = await engine(false), { lanesIn } = await import("../src/engine/lanes.ts"), now = Date.now(), last = JOBS[JOBS.length - 1]!.done;
    let seed = 7, looked = 0;
    const some = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
    /** Whose line it is, what is on it, and from when to when; what is over within two seconds may be told apart only by what comes after it. */
    const cut = (a: number, b: number, from: number, to: number) => lanesIn(a, b, now).flatMap((l) => l.list.map((s) => ({ s, a: Math.max(from, s.from), b: Math.min(to, s.to) }))).filter((q) => q.b - q.a > 2000).map(({ s, a: x, b: y }) => `${s.id} ${s.gap ?? "at work"} ${Math.round((x - start) / 100)}-${Math.round((y - start) / 100)}`).sort();
    for (let i = 0; i < 400; i++) {
      const j = JOBS[Math.floor(some() * JOBS.length)]!, middle = start + j.at + (some() - 0.3) * 60_000, half = 1000 * 300 ** some(), around = 60_000 * (2 + some() * 6), from = middle - half, to = middle + half;
      if (to > start + last) continue;
      expect(cut(from, to, from, to)).toEqual(cut(from - around, to + around, from, to));
      looked++;
    }
    expect(looked).toBeGreaterThan(300);
  });
});
