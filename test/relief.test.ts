import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame } from "../src/engine/view.ts";
import { Seg, type ContextData, type Frame, type LaneData, type Person } from "../src/shared/protocol.ts";
import { bodiesOf, bodyAt, drawBodies, drawCarpet, layersOf, topAt, usualWidth, type Body, type Ground, type Lines } from "../src/ui/relief.ts";
import { PANEL } from "../src/ui/theme.ts";
import { begin, Chat, openNow, size, words } from "./story.ts";

/* What stands on the strips of the stage in three sides. It is held against the requests themselves, and the pointer against what was painted. */

const SEC = 1000, MIN = 60_000, HOUR = 60 * MIN, T0 = new Date(2026, 11, 28, 9).getTime(), NOW = T0 + 60 * HOUR, TOP = 250;
const request = (more: Partial<Row>): Row => ({ t: T0, n: 1, gen: 1000, tps: 100, read: 14_000, readSec: 2, cached: 30_000, ctx: 45_000, nCtx: 131_072, slot: 0, conv: 1, ...more }) as unknown as Row;
/** Where everything is that a request did: it reads, then it writes, and `t` is its end. */
const turnOf = (x: Row) => x.t - x.gen / x.tps * SEC, startOf = (x: Row) => turnOf(x) - x.readSec * SEC;
/** What the engine sends of these requests, for a stage of 1,000 pixels. */
function shown(list: Row[], from: number, to: number): Frame {
  setRows(list.map((x) => ({ ...x })));
  return buildFrame({ period: 300, range: { from, to }, stage: 1000, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false }, NOW);
}
const pixel = (f: Frame): number => (f.to - f.from) / 1000, made = (f: Frame) => bodiesOf(f, TOP, pixel(f));
/** A strip on which one ms is one pixel: high and deep are parts of one. */
const plain: Ground = { base: 0, deep: 1, high: 1, low: 0, slant: 0, x: (t) => t };
/** How deep somebody is at a moment, in tokens; null = he is not there. */
function sizeAt({ rows, scale }: { rows: Body[][]; scale: number }, lane: number, at: number): number | null {
  const q = rows[lane]!.find(({ t }) => at >= t[0]! && at <= t.at(-1)!);
  if (!q) return null;
  const i = Math.max(1, q.t.findIndex((t) => t >= at)), a = q.t[i - 1]!, b = q.t[i]!;
  return (q.d[i - 1]! + (q.d[i]! - q.d[i - 1]!) * (at - a) / Math.max(1e-9, b - a)) * scale;
}
let seed = 1;
const some = (from: number, to: number): number => from + (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31 * (to - from);
beforeEach(() => { seed = 11; log.runs.length = 0; log.run = null; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("a body", () => {
  /* 24 s of writing: 200 tokens a second, then 50, then 125 */
  const uneven = request({ t: T0 + 40 * SEC, gen: 3000, tps: 125, ctx: 47_000, pace: { gen: [16_000, 200, 8000, 50, 0, 125] } });
  it("is as high as he wrote fast at every moment, by the scale of the wall", () => {
    const f = shown([uneven], T0, T0 + MIN), [row] = made(f).rows, turn = turnOf(uneven) - T0;
    let looked = 0;
    for (let at = turn + 100; at < turn + 24 * SEC; at += 70) {
      const past = at - turn, v = past < 8000 ? 200 : past < 16_000 ? 50 : 125, seen = topAt(row!, { ...plain, high: 300 }, at)!;
      /* the edge between two speeds is a slope of a few pixels */
      if (Math.min(...[8000, 16_000].map((c) => Math.abs(past - c))) < 4 * pixel(f)) continue;
      expect(seen.tps).toBeCloseTo(v, 3);
      expect(seen.y).toBeCloseTo(v / TOP * 300, 3);
      looked++;
    }
    expect(looked).toBeGreaterThan(300);
    for (const at of [turn - 3000, turn + 25 * SEC]) expect(topAt(row!, plain, at)).toBe(null);
  });
  it("is equally high from end to end where he is narrower than 24 pixels: his steps would be nothing but splinters", () => {
    /* 24 s are 40 pixels of ten minutes and 20 of twenty */
    const paces = [10, 20].map((min) => made(shown([uneven], T0 - (min - 1) * MIN, T0 + MIN)).rows[0]!.find((q) => q.kind === Seg.gen)!.pace);
    expect([paces[0]!.length / 3, paces[1]!.slice(2)]).toEqual([3, [expect.closeTo(125, 3)]]);
  });
  it("is as deep as his text is long at every moment: it grows while it is read, from what was in the cache, and while it is written", () => {
    const x = request({ t: T0 + 50 * SEC, gen: 2000, tps: 100, readSec: 10, ctx: 46_000 }), m = made(shown([x], T0, T0 + MIN));
    /* from 20 s on it is read, from 30 s on written */
    for (const [at, size] of [[20.01, 30_000], [25, 37_000], [29.99, 44_000], [30.01, 44_000], [40, 45_000], [49.99, 46_000]] as const) expect(Math.abs(sizeAt(m, 0, at * SEC)! - size), `at ${at} s`).toBeLessThan(60);
    expect(m.rows[0]!.map((q) => q.kind)).toEqual([Seg.read, Seg.gen]);
    /* by what is largest in the picture */
    expect(m.scale).toBe(46_000);
  });
  it("stands behind the one before it and not in it, also where pauses follow each other that are narrower than can be seen", () => {
    /* 20 s of writing, then two pauses of a tenth of a second with as much between them; at five minutes a pixel is 300 ms */
    const at = (s: number) => T0 + s * SEC, [row] = made(shown([request({ t: at(40), gen: 2000, readSec: 1, hold: 0.2, holds: [[at(20), at(20.1)], [at(20.2), at(20.3)]] })], T0, at(300))).rows;
    expect([row!.map((q) => q.kind), row!.filter((q) => q.kind === Seg.gen && !(q.pace[2]! > 0))]).toEqual([[Seg.read, Seg.gen, Seg.hold, Seg.gen], []]);
    /* and there is no hole between them */
    for (const [i, q] of row!.entries()) if (i) expect(q.t[0]! - row![i - 1]!.t.at(-1)!, `body ${i}`).toBeCloseTo(0, 3);
  });
  it("is as deep where it comes out from behind another answer of the same person: most of it was read by then", () => {
    /* the first one is written up to 40 s, the second one read from 20 to 45 s */
    const x = request({ t: T0 + 50 * SEC, gen: 500, tps: 100, read: 100_000, readSec: 25, cached: 5000, ctx: 105_500, slot: 1, log: "a" }), m = made(shown([request({ t: T0 + 40 * SEC, gen: 2900, readSec: 1, ctx: 12_000, log: "a" }), x], T0, T0 + MIN));
    expect(m.rows.length).toBe(1);
    for (const [at, size] of [[40.01, 85_000], [42.5, 95_000], [44.99, 105_000]] as const) expect(Math.abs(sizeAt(m, 0, at * SEC)! - size), `at ${at} s`).toBeLessThan(100);
  });
  it.each<[where: string, from: number, to: number]>([["begins before the picture, while it was read", 24, 60], ["begins before the picture, while it was written", 35, 60], ["goes on after it", 0, 42], ["goes on over both edges", 33, 41], ["was still being read at its end", 0, 26]])("is as high and as deep where it %s", (_where, from, to) => {
    const x = request({ t: T0 + 50 * SEC, gen: 2000, tps: 100, readSec: 10, ctx: 46_000 }), all = made(shown([x], T0, T0 + MIN)), cut = made(shown([x], T0 + from * SEC, T0 + to * SEC));
    let looked = 0;
    for (let at = Math.max(20, from) + 0.05; at < Math.min(50, to); at += 0.4) {
      const own = sizeAt(cut, 0, (at - from) * SEC)!, real = at < 30 ? 30_000 + (at - 20) * 1400 : 44_000 + (at - 30) * 100;
      expect(Math.abs(own - real), `${at.toFixed(2)} s: ${Math.round(own)} instead of ${real}`).toBeLessThan(150);
      expect(topAt(cut.rows[0]!, plain, (at - from) * SEC)!.tps).toBeCloseTo(topAt(all.rows[0]!, plain, at * SEC)!.tps, 3);
      looked++;
    }
    expect(looked).toBeGreaterThan(10);
  });
  it("has all of its tokens, also where nobody watched how fast it was", () => {
    /* it was seen for the last 10 of its 40 seconds only, and slower than on average */
    const x = request({ t: T0 + 50 * SEC, gen: 6000, tps: 150, readSec: 1, ctx: 50_000 }), f = shown([x], T0, T0 + MIN), [lane] = f.lanes, turn = turnOf(x) - T0;
    lane!.pace = Float32Array.from([turn + 30 * SEC, turn + 40 * SEC, 60]);
    const { pace } = made(f).rows[0]!.find((q) => q.kind === Seg.gen)!;
    let sum = 0;
    for (let p = 0; p < pace.length; p += 3) sum += pace[p + 2]! * (pace[p + 1]! - pace[p]!) / SEC;
    expect(sum).toBeCloseTo(6000, -1);
    expect(topAt(made(f).rows[0]!, plain, turn + 35 * SEC)!.tps).toBeCloseTo(60, 3);
    expect(topAt(made(f).rows[0]!, plain, turn + 10 * SEC)!.tps).toBeCloseTo(180, 0);
  });
  it("is as deep where the picture ends before he was paused: the pause was no writing", () => {
    /* he writes from 20 to 30 s and from 50 to 60 s, 200 tokens a second */
    const x = request({ t: T0 + 60 * SEC, gen: 4000, tps: 200, readSec: 2, ctx: 48_000, hold: 20, holds: [[T0 + 30 * SEC, T0 + 50 * SEC]] }), m = made(shown([x], T0, T0 + 28 * SEC));
    for (const [at, size] of [[20.1, 44_020], [24, 44_800], [27.9, 45_580]] as const) expect(Math.abs(sizeAt(m, 0, at * SEC)! - size), `at ${at} s`).toBeLessThan(150);
  });
  it.each<[does: string, prompt: number, gen: number, after: number]>([["writes", 20_000, 30_000, 130], ["reads", 600_000, 500, 75]])("is as deep as it is while somebody %s who began before the picture", async (_does, prompt, gen, after) => {
    const { world, server, page } = await begin({ context: 700_000 }), truth: [at: number, held: number][] = [];
    void new Chat(server, "main", words(prompt)).say(gen).catch(() => {});
    for (let s = 0; s < after; s++) { await world.pass(1); truth.push([world.now, server.held()]); }
    const f = page.look({ period: 60 }), m = made(f), told = truth.filter(([t]) => t > f.from + SEC && t < f.to - 2 * SEC);
    expect(told.length).toBeGreaterThan(50);
    for (const [t, held] of told) expect(Math.abs(sizeAt(m, 0, t - f.from)! - held) / held, `${held} at ${Math.round((t - f.from) / SEC)} s`).toBeLessThan(0.06);
  });
  it("is what the server does while it runs, and still when it has ended", async () => {
    const { world, server, page } = await begin(), chat = new Chat(server, "main", words(70_000)), truth: [at: number, held: number, writes: boolean][] = [];
    void chat.say(4000);
    /* it reads in batches of 2,048 tokens, and is looked at once a second */
    const right = (f: Frame) => {
      const m = made(f), told = truth.filter(([t]) => t > f.from + SEC && t < Math.min(f.to, page.live.now) - 1500);
      for (const [t, held, writes] of told) {
        expect(Math.abs(sizeAt(m, 0, t - f.from)! - held), `${held} at ${(t - f.from) / SEC}`).toBeLessThan(5000);
        if (writes) expect(topAt(m.rows[0]!, plain, t - f.from)!.tps / 200).toBeCloseTo(1, 1);
      }
      return told.length;
    };
    for (let s = 0; s < 22; s++) { await world.pass(1); const [job] = server.jobs; truth.push([world.now, server.held(), world.now > server.began + job!.from + job!.readMs + 1200]); if (s === 17) expect(right(page.look({ period: 60 }))).toBeGreaterThan(12); }
    await world.pass(20);
    truth.length = 21;
    expect(right(page.look({ period: 60 }))).toBeGreaterThan(18);
  });
  it.each<[which: string, options: { silent?: true }]>([["with a log", {}], ["without one", { silent: true }]])("is what the server does also when the page was opened in the middle of a long answer, %s", async (_which, options) => {
    const { world, server } = await begin({ context: 700_000, ...options }), truth: [at: number, held: number][] = [];
    /* 200 tokens a second for five minutes; somebody opens a page after 70 seconds, and it shows the last minute */
    void new Chat(server, "main", words(9000)).say(60_000).catch(() => {});
    const watch = async (sec: number) => { for (let s = 0; s < sec; s += 0.5) { await world.pass(0.5); truth.push([world.now, server.held()]); } };
    await watch(70);
    const page = await openNow(world);
    for (const more of [0, 7, 10, 15, 25]) {
      await watch(more);
      const f = page.look({ period: 60 }), m = made(f), row = m.rows[0]!, { pace } = row.at(-1)!, told = truth.filter(([t]) => t > f.from + SEC && t < f.to - 2 * SEC && t >= f.from + row[0]!.t[0]!);
      expect(pace.length).toBeGreaterThan(0);
      for (let i = 0; i < pace.length; i += 3) expect(pace[i + 2]! / 200, `${Math.round(pace[i]! / SEC)} to ${Math.round(pace[i + 1]! / SEC)} s, ${more} s later`).toBeCloseTo(1, 0.9);
      for (const [t, held] of told) expect(Math.abs(sizeAt(m, 0, t - f.from)! - held) / held, `${held} at ${Math.round((t - f.from) / SEC)} s, ${more} s later`).toBeLessThan(0.05);
    }
  });
  it("has no peak at its end in a picture that is asked for between two looks", async () => {
    const { world, server, page } = await begin({ context: 700_000 });
    void new Chat(server, "main", words(9000)).say(60_000).catch(() => {});
    await world.pass(80);
    for (let i = 0; i < 40; i++) {
      await world.pass(0.37);
      const { pace } = made(page.look({ period: 60 })).rows[0]!.at(-1)!;
      for (let p = 0; p < pace.length; p += 3) expect(Math.abs(pace[p + 2]! - 200), `look ${i}: ${Math.round(pace[p]! / SEC)} to ${Math.round(pace[p + 1]! / SEC)} s`).toBeLessThan(25);
    }
  });
  it.each<[when: string, looks: number[], high: number]>([
    ["every look came in time", [0, 1000, 180, 1000, 2000, 180, 2000, 3000, 180], 180],
    ["one came late and the next one at once", [0, 1000, 180, 1000, 2700, 150, 2700, 3000, 430], 192],
    ["there was only a short one", [0, 300, 200], 200],
  ])("of somebody who still writes the last moment is no peak when %s", (_when, looks, high) => {
    /* 540 tokens in three seconds, whatever the looks at the server say */
    const to = looks.at(-2)!, f = { ...shown([], T0, T0 + to), live: true, context: null, refs: [{ t: T0, task: 1, gen: looks.length > 3 ? 540 : 60, read: 0, cached: 0, tps: 0, readSec: 0, ctx: 5000, sec: to / SEC, on: true }] },
      lane: LaneData = { who: { id: 1, name: "Main", no: 0 }, full: "", ids: [1], spans: Float32Array.of(0, to), kinds: Uint8Array.of(Seg.gen), refs: Int32Array.of(0), pace: Float32Array.from(looks), gen: 0, ms: 0, n: 1 };
    const [q] = bodiesOf({ ...f, lanes: [lane] }, TOP, 1).rows[0]!;
    expect(Math.max(...q!.pace.filter((_v, i) => i % 3 === 2))).toBeCloseTo(high, 0);
    expect(q!.pace.at(-2)).toBe(to);
  });
  it.each([2000, 5000, 10_000])("also where the server is asked every %i ms, and more of them come and go between two looks than are seen", async (poll) => {
    const { world, server, page } = await begin({ silent: true }, { poll }), main = new Chat(server, "main", words(30_000));
    await world.play(async () => { await main.say(400); await Promise.all([1, 2, 3].map(async (k) => { const a = new Chat(server, "agent " + k, words(9000 + k * 6000), 500, main); await world.sleep(k * 0.7); for (let i = 0; i < 16; i++) await a.say(200 + (i * 91 + k * 53) % 400, 900, 0.4); })); });
    await world.pass(poll / 500 + 3);
    const largest = Math.max(...server.jobs.map((j) => size(j.text) + j.gen));
    for (const period of [300, 604_800]) expect(Math.abs(made(page.look({ period })).scale / largest - 1), `${period} s`).toBeLessThan(0.15);
  });
});

describe("several requests that are one row, where there is no log", () => {
  it.each([300, 604_800])("are as deep as one of them and not as all of their texts together (%i seconds)", async (period) => {
    const { world, server, page } = await begin({ silent: true }), main = new Chat(server, "main", words(9000));
    /* three agents with short answers: often two or three of them end between the same two looks at the server */
    await world.play(async () => { await main.say(400); await Promise.all([1, 2, 3].map(async (k) => { const a = new Chat(server, "agent " + k, words(12_000 + k * 4000), 500, main); await world.sleep(k / 3); for (let i = 0; i < 14; i++) await a.say(180 + (i * 37 + k * 53) % 220, 700); })); });
    await world.pass(3);
    expect(page.engine.rows.filter((x) => x.n > 1).length).toBeGreaterThan(5);
    /* nobody can tell how they share it, so each has an equal part */
    expect(Math.abs(made(page.look({ period })).scale / Math.max(...server.jobs.map((j) => size(j.text) + j.gen)) - 1)).toBeLessThan(0.15);
  });
  it("have the text of one of them from the beginning, not only at their end", () => {
    /* three at once: each found 3,000 tokens in the cache, read as many and wrote as many. From 10 s on they are read, from 20 s on written */
    const m = made(shown([request({ t: T0 + 50 * SEC, n: 3, gen: 9000, tps: 300, read: 9000, readSec: 10, cached: 9000, ctx: null })], T0, T0 + MIN));
    for (const [at, size] of [[10.01, 3000], [15, 4500], [19.99, 6000], [20.01, 6000], [35, 7500], [49.99, 9000]] as const) expect(Math.abs(sizeAt(m, 0, at * SEC)! - size), `at ${at} s`).toBeLessThan(60);
  });
});

describe("somebody who has written nothing yet that is known", () => {
  it("stands as high as the others until the next look", () => {
    const f = shown([request({ t: T0 + 20 * SEC, gen: 1500, tps: 150 })], T0, T0 + MIN), late = { ...f, live: true, refs: [...f.refs, { t: T0 + 55 * SEC, task: 9, gen: 0, read: 900, cached: 0, tps: 0, readSec: 0, ctx: 900, sec: 5, on: true, whole: { read: 4000, gen: 900, readLater: 0, genLater: 0, before: 0 }, looks: [f.lanes[0]!.pace.length, f.lanes[0]!.pace.length] as const }] },
      [lane] = f.lanes, more: LaneData = { ...lane!, spans: Float32Array.of(...lane!.spans, 55_000, 59_000, 59_000, 60_000), kinds: Uint8Array.of(...lane!.kinds, Seg.read, Seg.gen), refs: Int32Array.of(...lane!.refs, f.refs.length, f.refs.length) };
    for (const px of [60, 600]) { const q = bodiesOf({ ...late, lanes: [more] }, TOP, px).rows[0]!.at(-1)!; expect([q.kind, q.on, q.pace[2]! / f.gen.facts!.per]).toEqual([Seg.gen, true, expect.closeTo(1, 3)]); }
  });
});

describe("two of one person at the same time", () => {
  it("are as high as both together, and nobody takes the speeds of the other one", () => {
    /* one writes from 10 to 40 s, 200 tokens a second; the other one from 15 to 38 s and slower and slower. A third one goes on after the first */
    const list = [request({ t: T0 + 40 * SEC, gen: 6000, tps: 200, readSec: 1, pace: { gen: [15_000, 220, 0, 180] } }), request({ t: T0 + 38 * SEC, gen: 1150, tps: 50, readSec: 1, slot: 1, pace: { gen: [12_000, 60, 0, 40] } }), request({ t: T0 + 50 * SEC, gen: 1500, tps: 100, readSec: 1, slot: 2 })].map((x) => ({ ...x, log: "a" })).sort((a, b) => a.t - b.t), [row] = made(shown(list, T0, T0 + MIN)).rows;
    for (const q of row!) for (let i = 1; i < q.t.length; i++) expect(q.t[i]!).toBeGreaterThanOrEqual(q.t[i - 1]!);
    const at = (s: number) => topAt(row!, plain, s * SEC)?.tps;
    expect([12, 20, 30, 37, 39].map((s) => Math.round(at(s)!))).toEqual([220, 220 + 60, 180 + 40, 180 + 40 + 100, 180 + 100]);
    /* once the first one has ended the third one stands there himself */
    expect(at(45)).toBeCloseTo(100, 3);
  });
  it("do not stand in each other: the next one is seen from where the one before him ends", () => {
    /* one writes from 10 to 40 s, one reads from 28 and writes from 30 to 50 s, and a short one falls into the first */
    const list = [request({ t: T0 + 40 * SEC, gen: 3000, tps: 100, readSec: 1 }), request({ t: T0 + 50 * SEC, gen: 2500, tps: 125, readSec: 2, slot: 1 }), request({ t: T0 + 30 * SEC, gen: 5, tps: 100, readSec: 0.05, slot: 2 })].map((x) => ({ ...x, log: "a" })).sort((a, b) => a.t - b.t), f = shown(list, T0, T0 + MIN), [row, other] = made(f).rows;
    expect(other).toBe(undefined);
    for (const [i, q] of row!.entries()) { expect(q.t.at(-1)!).toBeGreaterThan(q.t[0]!); if (i) expect(q.t[0]!).toBeGreaterThan(row![i - 1]!.t.at(-1)! - 1); }
    /* everybody who writes is seen in his own time */
    expect([20, 45].map((s) => topAt(row!, plain, s * SEC)?.tps)).toEqual([100, 125]);
    expect(row!.at(-1)!.t.at(-1)! / SEC).toBeCloseTo(50, 1);
  });
});

describe("requests that are too short to be told apart", () => {
  /** Five minutes: a pixel is 300 ms. Most of them take less than five, every ninth takes many. */
  const crowd = () => { const out: Row[] = []; for (let t = T0 + 3 * SEC, i = 0; t < T0 + 280 * SEC; i++) { const long = i % 9 === 8, sec = long ? some(4, 7) : some(0.2, 1), tps = Math.round(some(40, 240)), gen = Math.round(sec * tps); t += sec * SEC + 100; out.push(request({ t, gen, tps: gen / sec, read: 100, readSec: 0.1, ctx: Math.round(some(2000, 90_000)) })); t += some(0, 1) < 0.25 ? some(1000, 4000) : some(20, 500); } return out; };
  it("share a block, and nobody is lost: as high as they were on average, as deep as the largest", () => {
    const list = crowd(), f = shown(list, T0, T0 + 300 * SEC), { rows: [row], scale } = made(f), blocks = row!.filter((q) => q.ref < 0), px = pixel(f), found = new Set<Row>();
    expect(list.length).toBeGreaterThan(100);
    expect(blocks.length).toBeGreaterThan(20);
    for (const { t, h, d, pace: [, , tps] } of blocks) {
      const own = list.filter((x) => startOf(x) - T0 >= t[0]! - 1 && startOf(x) - T0 < t.at(-1)! - 1);
      for (const x of own) { expect(found.has(x)).toBe(false); expect(x.t - startOf(x)).toBeLessThan(5 * px); found.add(x); }
      expect(tps).toBeCloseTo(own.reduce((n, x) => n + x.gen, 0) / own.reduce((n, x) => n + x.gen / x.tps, 0), 0);
      expect(h[0]! * TOP).toBeCloseTo(tps!, 3);
      expect(d[0]! * scale).toBeCloseTo(Math.max(...own.map((x) => x.ctx!)), 0);
      /* it stands where they were, and not a moment longer than one can see */
      expect(t[0]).toBeCloseTo(startOf(own[0]!) - T0, 0);
      expect(t.at(-1)! - (own.at(-1)!.t - T0)).toBeLessThan(1.5 * px);
    }
    /* everybody else has a body of his own */
    for (const x of list) if (!found.has(x)) { expect(x.t - startOf(x)).toBeGreaterThanOrEqual(5 * px - 1); expect(row!.some((q) => q.ref >= 0 && q.kind === Seg.gen && f.refs[q.ref]!.t === x.t)).toBe(true); }
  });
  it("do not make one block over a pause that is seen", () => {
    const at = (s: number) => request({ t: T0 + s * SEC, gen: 60, tps: 100, readSec: 0.1 }), blocks = made(shown([at(100), at(101), at(105), at(106)], T0, T0 + 300 * SEC)).rows[0]!;
    expect(blocks.map((q) => [q.t[0]!, q.t.at(-1)!].map((t) => Math.round(t / 100) / 10))).toEqual([[99.3, 101], [104.3, 106]]);
  });
});

describe("a run of them", () => {
  it("is not one block but many, so one sees that it gets slower and its text longer", () => {
    /* four minutes without a longer pause; a pixel is 300 ms, and every request takes three of them */
    const list = Array.from({ length: 200 }, (_, i) => request({ t: T0 + 20 * SEC + i * 1200, tps: 200 - i / 2, gen: 160 - i * 0.4, readSec: 0.1, ctx: 10_000 + i * 400 })), f = shown(list, T0, T0 + 300 * SEC), { rows: [row], scale } = made(f);
    expect(row!.length).toBeGreaterThan(30);
    for (const [i, { t, pace: [, , tps], d }] of row!.entries()) {
      expect((t.at(-1)! - t[0]!) / pixel(f)).toBeLessThan(24 + 5);
      if (!i) continue;
      expect(tps!).toBeLessThan(row![i - 1]!.pace[2]!);
      expect(d[0]!).toBeGreaterThan(row![i - 1]!.d[0]!);
    }
    expect([row![0]!.d[0]! * scale < 14_000, row!.at(-1)!.d[0]! * scale > 88_000]).toEqual([true, true]);
  });
  it("is cut at the same moments while the picture goes on", () => {
    const list = Array.from({ length: 200 }, (_, i) => request({ t: T0 + 20 * SEC + i * 1200, gen: 100, readSec: 0.1 })), edges = (by: number) => made(shown(list, T0 + by, T0 + by + 300 * SEC)).rows[0]!.map((q) => Math.round(q.t[0]! + by));
    const then = edges(0), now = edges(1700);
    expect(now).toEqual(then);
  });
});

describe("what lies in the context while nobody works at it", () => {
  it("is a carpet as deep as the text, until the server puts it away for somebody else", async () => {
    const { world, server, page } = await begin(), truth: [at: number, held: number, idle: boolean][] = [], look = async (sec: number) => { for (let s = 0; s < sec; s++) { await world.pass(1); truth.push([world.now, server.held(), server.slots.every((q) => !q.job)]); } };
    void new Chat(server, "one", words(40_000)).say(1000);
    await look(40);
    void new Chat(server, "two", words(9000)).say(2000);
    await look(30);
    const f = page.look({ period: 300 }), { scale, carpets } = made(f), carpet = carpets[0]!, step = (f.to - f.from) / carpet.length;
    expect([carpets.length, carpet[0]]).toEqual([1, 0]);
    /* the second one finds nothing left of the first */
    expect(truth.filter(([, , idle]) => idle).map(([, held]) => Math.round(held / 1000))).toEqual(expect.arrayContaining([41, 11]));
    for (const [i, [t, held]] of truth.entries()) if ([-2, -1, 0, 1, 2].every((by) => truth[i + by]?.[2]) && t < f.to - step) expect(Math.abs(carpet[Math.floor((t - f.from) / step)]! * scale - held), `${Math.round((t - f.from) / SEC)} s`).toBeLessThan(1000);
    /* no carpet is deeper than its strip, though it may be larger than the text of every request in the picture: that of the first one had ended before this one begins */
    const late = page.look({ range: { from: f.from + 245 * SEC, to: f.to } }), all = made({ ...late, lanes: late.lanes.map((l) => ({ ...l, ids: f.lanes[0]!.ids })) });
    expect(late.refs.map((r) => Math.round(r.ctx / 1000))).toEqual([11]);
    expect(all.scale).toBeGreaterThan(40_000);
    for (const q of all.carpets) for (const v of q) expect(v).toBeLessThanOrEqual(1);
    /* and it is painted as one area for every time that it lies there */
    const { ctx, faces } = easel();
    drawCarpet(ctx, Float32Array.of(0, 0.5, 0.5, 0, 0.25, 0), 10, { ...plain, base: 100, deep: 40 });
    expect(faces.map((q) => q.at)).toEqual([[[10, 100], [10, 80], [20, 80], [20, 80], [30, 80], [30, 100]], [[40, 100], [40, 90], [50, 90], [50, 100]]]);
  });
});

describe("over days", () => {
  /** Two at a time for two days, with hours without anybody. */
  const days = (more: Partial<Row>) => [0, 1].flatMap((slot) => { const out: Row[] = []; for (let t = T0 + slot * 3 * HOUR, i = 0; t < T0 + 47 * HOUR; i++) { const tps = Math.round(some(40, 200)), gen = tps * Math.round(some(20, 400)); t += gen / tps * SEC + 2 * SEC; out.push(request({ t, gen, tps, ctx: Math.round(some(5000, 120_000)), slot, conv: slot + 1, ...more })); t += i % 40 === 39 ? some(3, 5) * HOUR : some(5, 60) * SEC; } return out; }).sort((a, b) => a.t - b.t);
  it.each<[whose: string, more: Partial<Row>, names: string[]]>([["chats", { log: "a" }, ["Main 1", "Main 2"]], ["slots", {}, ["Slot 0", "Slot 1"]]])("one block stands below every step of the wall in which he wrote, from when to when he did, for lanes named after %s", (_whose, more, names) => {
    const list = days(more), f = shown(list, T0, T0 + 48 * HOUR), { rows, scale } = made(f), { t, v } = f.gen.curve, steps: [number, number][] = [];
    for (let i = 1; i < t.length; i++) if (v[i] === v[i - 1] && t[i]! > t[i - 1]!) steps.push([t[i - 1]!, t[i]!]);
    expect([f.long, f.lanes.map((l) => l.who.name)]).toEqual([true, names]);
    expect(steps.length).toBeGreaterThan(30);
    rows.forEach((row, slot) => {
      const own = list.filter((x) => x.slot === slot), left = [...row];
      let empty = 0;
      for (const [a, b] of steps) {
        /* how long everybody wrote in there */
        const parts = own.map((x) => ({ x, ms: Math.min(b, x.t - T0) - Math.max(a, turnOf(x) - T0) })).filter((q) => q.ms > 0), ms = parts.reduce((n, q) => n + q.ms, 0);
        if (ms < SEC) { empty++; continue; }
        const q = left.shift()!, mean = parts.reduce((n, p) => n + p.x.tps * p.ms, 0) / ms;
        /* where he was at work and nowhere else, but never less than can be seen */
        const first = Math.max(a, Math.min(...parts.map((p) => turnOf(p.x) - T0))), last = Math.min(b, Math.max(...parts.map((p) => p.x.t - T0))), thin = 5 * pixel(f);
        expect([q.kind, q.t[0]! >= a - 1, q.t.at(-1)! <= b + 1, Math.abs(q.t[0]! - first) < (last - first < thin ? thin : 100), Math.abs(q.t.at(-1)! - last) < (last - first < thin ? thin : 1.2 * pixel(f)), q.t.at(-1)! - q.t[0]! > thin * 0.79]).toEqual([Seg.gen, true, true, true, true, true]);
        expect(q.pace[2]! / mean).toBeCloseTo(1, 1);
        expect(q.h[0]! * TOP).toBeCloseTo(q.pace[2]!, 3);
        expect(parts.map((p) => p.x.ctx!)).toContain(Math.round(q.d[0]! * scale));
        expect(q.d[0]! * scale).toBeGreaterThan(Math.max(...parts.filter((p) => p.ms > 5 * SEC).map((p) => p.x.ctx!), 0) - 1);
      }
      expect([left.length, empty > 0]).toEqual([0, true]);
    });
  });
  it("somebody with two answers at once is as fast as both together, however far one looks from", () => {
    /* every five minutes two of 200 seconds side by side; or one is written while the prompt of the other one is read: then they never write at once */
    const one = (t: number, sec: number, slot: number, readSec = 0) => request({ t: t + (readSec + sec) * SEC, gen: sec * 120, tps: 120, readSec, slot, log: "a" }), both = (t: number) => [one(t, 200, 0), one(t + SEC, 200, 1)], turns = (t: number) => [one(t, 100, 0, 60), one(t + SEC, 50, 1)];
    const mean = ({ pace }: Body) => { let sum = 0, ms = 0; for (let p = 0; p < pace.length; p += 3) { sum += pace[p + 2]! * (pace[p + 1]! - pace[p]!); ms += pace[p + 1]! - pace[p]!; } return sum / ms; };
    for (const [make, tps] of [[both, 240], [turns, 120]] as const) for (const hours of [5, 12]) {
      const f = shown(Array.from({ length: 144 }, (_, i) => make(T0 + i * 5 * MIN)).flat(), T0, T0 + hours * HOUR), [row, ...more] = made(f).rows, /* but for the second in which the later one is alone */ own = row!.filter((q) => q.kind === Seg.gen && q.t.at(-1)! - q.t[0]! > 2 * pixel(f)).slice(1, -1).map(mean);
      expect([more.length, own.length > 10, !!f.lanes[0]!.blocks]).toEqual([0, true, hours > 6]);
      for (const v of own) expect(Math.abs(v / tps - 1), `${v} for ${tps} at ${hours} h`).toBeLessThan(0.02);
    }
  });
  it("whoever wrote alone is as high as the line on the wall, also where there are too many requests to tell each of them", () => {
    /* a day without a longer pause: it gets slower all the time, and the text grows. More than 4,000 pieces, so the engine sums them up */
    const n = 4500, list = Array.from({ length: n }, (_, i) => { const tps = 200 - Math.round(i / n * 150); return request({ t: T0 + 20 * SEC + i * 19 * SEC, gen: tps * 12, tps, read: 100, readSec: 0.2, ctx: 5000 + i * 20 }); }), f = shown(list, T0, T0 + 24 * HOUR), { t, v } = f.gen.curve, { rows: [row], scale } = made(f);
    expect([f.refs.length, row!.length > 40]).toEqual([0, true]);
    for (const { pace: [a, b, tps], d } of row!) {
      const i = t.findLastIndex((q, k) => q <= a! + 1 && t[k + 1]! > q), last = list.findLast((x) => turnOf(x) - T0 < b!)!;
      expect(tps! / v[i]!, `${(a! / HOUR).toFixed(1)} h`).toBeCloseTo(1, 1);
      expect(Math.abs(d[0]! * scale - last.ctx!) / last.ctx!, `${(a! / HOUR).toFixed(1)} h`).toBeLessThan(0.1);
    }
  });
  it("whoever is still at work has a block too, as high and as deep as he is by now", async () => {
    const { world, server, page } = await begin();
    void new Chat(server, "main", words(40_000)).say(9000);
    await world.pass(20);
    const { rows, scale } = made(page.look({ period: 604_800 }));
    expect(rows.map((row) => row.length)).toEqual([1]);
    const { pace, d } = rows[0]![0]!;
    expect([pace[2]! / 200, d[0]! * scale / server.held()]).toEqual([expect.closeTo(1, 1), expect.closeTo(1, 1)]);
  });
  it("whoever wrote alone is as high as the line on the wall", () => {
    const f = shown(days({ log: "a" }).filter((x) => x.slot === 0), T0, T0 + 48 * HOUR), { t, v } = f.gen.curve, { rows: [row] } = made(f);
    expect(row!.length).toBeGreaterThan(20);
    for (const { pace: [a, , tps] } of row!) { const i = t.findLastIndex((q, k) => q <= a! + 1 && t[k + 1]! > q); expect(tps! / v[i]!).toBeCloseTo(1, 2); }
  });
});

describe("a pause", () => {
  it("shows what is really in the context: nothing, and then what has been read again", async () => {
    const { world, server, page } = await begin({ context: 131_072 }), one = new Chat(server, "one", words(40_000)), two = new Chat(server, "two", words(56_000));
    let from = 0, again = 0, over = 0;
    await world.play(async () => {
      const long = one.say(5000), waits = two.say(3000);
      await world.sleep(18);
      const job = server.jobs.at(-1)!;
      server.pause(job); from = world.now;
      await world.sleep(8);
      server.resume(job); again = world.now;
      await Promise.all([long, waits]);
      over = again + (job.waited - 8000);
    });
    expect(over - again).toBeGreaterThan(7000);
    await world.pass(5);
    const f = page.look({ range: { from: from - 5 * SEC, to: over + 3 * SEC } }), m = made(f), lane = m.rows.findIndex((row) => row.some((q) => q.kind === Seg.hold)), step = (f.to - f.from) / f.context!.columns;
    expect(lane).toBeGreaterThanOrEqual(0);
    const depth = (at: number) => sizeAt(m, lane, at - f.from)!, kind = (at: number) => topAt(m.rows[lane]!, plain, at - f.from)!.body.kind;
    for (let at = from + SEC; at < again - 500; at += 500) { expect(kind(at)).toBe(Seg.hold); expect(depth(at)).toBeLessThan(1500); }
    for (let at = again + 1500; at < over - 1500; at += 500) expect(Math.abs(depth(at) - (at - again) * 7), `${(at - again) / SEC} s after it went on`).toBeLessThan(7 * step + 3000);
    /* before and after it he has all of his text */
    for (const at of [from - 2 * SEC, over + 1.5 * SEC]) { expect(kind(at)).toBe(Seg.gen); expect(depth(at)).toBeGreaterThan(56_000); expect(depth(at)).toBeLessThan(59_000); }
  });
  it("has not made his text smaller in the time before it, while that is read again", async () => {
    const { world, server, page } = await begin(), told: number[] = [];
    let was = 0;
    await world.play(async () => {
      void new Chat(server, "one", words(56_000)).say(3000);
      await world.sleep(12);
      const [job] = server.jobs, before = world.now;
      was = server.held();
      await world.sleep(1);
      server.pause(job!);
      await world.sleep(3);
      server.resume(job!);
      /* it takes eight seconds */
      for (let s = 0; s < 7; s++) { await world.sleep(1); const f = page.look({ period: 60 }); told.push(sizeAt(made(f), 0, before - f.from)!); }
    });
    expect(was).toBeGreaterThan(56_000);
    for (const size of told) expect(Math.abs(size - was)).toBeLessThan(1000);
  });
});

describe("how wide a front usually is", () => {
  it("is told by those who write: three in four are wider", () => {
    const wide = (ms: number, kind = Seg.gen): Body => ({ kind, ref: 0, on: false, t: [100, 110, 100 + ms], h: [1, 1, 1], d: [1, 1, 1], pace: [] });
    expect(usualWidth([[wide(50), wide(9000, Seg.read), wide(9000, Seg.hold)], [wide(20), wide(4000), wide(3000)]])).toBe(50);
    expect(usualWidth([[wide(300, Seg.read)], []])).toBe(0);
  });
});

/* ── what is painted ── */
interface Face { look: string; alpha: number; at: [x: number, y: number][]; box?: number[] }
/** Notes down what is painted on it, one face after the other. */
function easel() {
  const faces: Face[] = [], strokes: Face[] = [], state = { fillStyle: "" as string | { stops: string[] }, strokeStyle: "", globalAlpha: 1, lineWidth: 1, lineJoin: "" };
  let paths: Face["at"][] = [];
  const look = (s: string | { stops: string[] }) => (typeof s === "string" ? s : "from " + s.stops.join(" to ")), note = (to: Face[], s: string | { stops: string[] }) => { for (const at of paths) to.push({ look: look(s), alpha: state.globalAlpha, at }); };
  const ctx = Object.assign(state, {
    beginPath() { paths = []; }, closePath() {}, moveTo(x: number, y: number) { paths.push([[x, y]]); }, lineTo(x: number, y: number) { paths.at(-1)!.push([x, y]); },
    fill() { note(faces, state.fillStyle); }, stroke() { note(strokes, state.strokeStyle); }, createLinearGradient() { const stops: string[] = []; return { stops, addColorStop(_at: number, c: string) { stops.push(c); } }; },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, faces, strokes };
}
function inside(face: Face, x: number, y: number): boolean {
  const { at } = face, [left, right, top, bottom] = face.box ??= [0, 1].flatMap((k) => { const all = at.map((p) => p[k]!); return [Math.min(...all), Math.max(...all)]; });
  if (x < left! || x > right! || y < top! || y > bottom!) return false;
  let is = false;
  for (let i = 0, k = at.length - 1; i < at.length; k = i++) { const [ax, ay] = at[i]!, [bx, by] = at[k]!; if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) is = !is; }
  return is;
}
const AROUND = [-1, 0, 1].flatMap((dr) => [-1, 0, 1].map((dc) => [dr, dc] as const));
const NONE: Lines = { speeds: [], sizes: [] }, ground = (slant: number, more: Partial<Ground> = {}): Ground => ({ base: 200, deep: 60, high: 110, low: 4, slant, x: (t) => 40 + t / 100, ...more });
/** Somebody who writes, reads and is paused, in bodies of all sizes. */
function strip(first = 0, n = 12): Body[] {
  const out: Body[] = [];
  for (let t = 0, i = 0; i < n; i++) {
    const kind = i % 4 === 0 ? Seg.read : i % 7 === 6 ? Seg.hold : Seg.gen, long = some(300, 5000), ts = [0, 0.4, 0.45, 1].map((k) => t + long * k), a = some(0.05, 1), b = some(0.05, 1), deep = some(0.1, 0.9);
    out.push({ kind, ref: first + i, on: false, t: ts, h: kind === Seg.gen ? [a, a, b, b] : [0, 0, 0, 0], d: [deep, deep + 0.03, deep + 0.04, deep + 0.1], pace: [ts[0]!, ts[3]!, 100] });
    t += long + (i % 3 ? 0 : some(200, 3000));
  }
  return out;
}

describe("the pointer", () => {
  it.each([0.35, 0.8, 0, -0.35, -0.8])("finds the front, the top and the side of what is painted, and never somebody behind it (they lean by %s)", (slant) => {
    /* two strips, the second one nearer to us. Everybody has a shade of his own, so one knows whose a face is */
    const lanes = [strip(), strip(12)], grounds = [ground(slant), ground(slant, { base: 262 })], dim = (q: Body) => q.ref * 0.031, whose = new Map<string, Body>(), all = easel();
    lanes.forEach((own, no) => {
      for (const q of own) { const alone = easel(); drawBodies(alone.ctx, [q], no + 1, grounds[no]!, NONE, dim); for (const { look } of alone.faces) { expect(whose.get(look) ?? q).toBe(q); whose.set(look, q); } }
      drawBodies(all.ctx, own, no + 1, grounds[no]!, NONE, dim);
    });
    /* what is seen at every point of a grid */
    const STEP = 1.5, seen = Array.from({ length: 175 }, (_, r) => Array.from({ length: 370 }, (_, c) => all.faces.findLast((q) => inside(q, c * STEP, r * STEP)))), at = (r: number, c: number) => { const face = seen[r]![c]; return face && whose.get(face.look); }, found = { front: 0, behind: 0, nobody: 0, other: 0 };
    for (let r = 13; r < 174; r += 2) for (let c = 1; c < 369; c += 2) {
      const face = seen[r]![c], body = at(r, c), x = c * STEP, y = r * STEP;
      /* right at an edge it may be either of the two */
      if (AROUND.some(([dr, dc]) => at(r + dr, c + dc) !== body)) continue;
      const told = [1, 0].map((no) => bodyAt(lanes[no]!, grounds[no]!, x, y, (x - 40) * 100)).find(Boolean);
      expect(told?.ref, `at ${x}, ${y}`).toBe(body?.ref);
      expect(told === body).toBe(true);
      if (!body) found.nobody++; else if (face!.look.startsWith("from")) found.front++; else found.behind++;
      if (body && lanes[0]!.includes(body)) found.other++;
    }
    expect(found.front).toBeGreaterThan(1000);
    expect(found.nobody).toBeGreaterThan(1000);
    expect(found.other).toBeGreaterThan(300);
    expect(found.behind).toBeGreaterThan(300);
  });
});

describe("what is painted", () => {
  const steady: Body = { kind: Seg.gen, ref: 0, on: false, t: [1000, 9000], h: [0.5, 0.5], d: [0.2, 0.8], pace: [1000, 9000, 125] }, stairs: Body = { ...steady, ref: 1, t: [12_000, 16_000, 18_000, 22_000], h: [0.2, 0.2, 0.8, 0.8], d: [0.5, 0.5, 0.5, 0.5] };
  it("has its front where its time is and is as high as the wall says, however much it leans", () => {
    for (const slant of [0.8, 0, -0.8]) {
      const { ctx, faces } = easel(), g = ground(slant), { base, high, x } = g;
      drawBodies(ctx, [steady, stairs], 1, g, NONE, () => 0);
      const fronts = faces.filter((q) => q.look.startsWith("from"));
      expect(fronts.map((q) => q.at)).toEqual([[[x(1000), base], [x(1000), base - high / 2], [x(9000), base - high / 2], [x(9000), base]], [[x(12_000), base], [x(12_000), base - high * 0.2], [x(16_000), base - high * 0.2], [x(18_000), base - high * 0.8], [x(22_000), base - high * 0.8], [x(22_000), base]]]);
      /* and its back as far behind as its text is long */
      expect(Math.min(...faces.flatMap((q) => q.at).filter(([px]) => px < x(11_000) + 60 * slant).map(([, y]) => y))).toBeCloseTo(base - high / 2 - 0.8 * 60, 5);
    }
  });
  it("has a dark edge all around it: two of one colour that stand one before the other would be one", () => {
    const { ctx, strokes } = easel(), g = ground(0.4), { base, high, deep, slant, x } = g;
    drawBodies(ctx, [steady, stairs], 1, g, NONE, () => 0);
    const edges = strokes.filter((q) => q.look === PANEL).map(({ at }) => [0, 1].flatMap((k) => { const all = at.map((p) => p[k]!); return [Math.min(...all), Math.max(...all)]; }));
    /* from its foot to the far end of its top, and to the side as far as it leans */
    expect(edges).toEqual([steady, stairs].map(({ t, h, d }) => [x(t[0]!), x(t.at(-1)!) + d.at(-1)! * deep * slant, base - h.at(-1)! * high - d.at(-1)! * deep, base].map((v) => expect.closeTo(v, 5))));
  });
  it("gets darker when it steps back, not thinner: whatever is behind it stays hidden", () => {
    const { ctx, faces } = easel();
    drawBodies(ctx, strip(), 1, ground(0.4), NONE, () => 0.74);
    expect(faces.length).toBeGreaterThan(20);
    for (const { look, alpha } of faces) { expect(alpha).toBe(1); expect(look).toMatch(/^(from #[\da-f]{6} to )?#[\da-f]{6}$/); }
  });
  it("has a line across its front at every speed that it was faster than, and only as long as it was", () => {
    const { ctx, strokes } = easel(), g = ground(0.4), { x } = g;
    drawBodies(ctx, [steady, stairs], 1, g, { speeds: [0.3, 0.6, 0.9], sizes: [] }, () => 0);
    const level = strokes.filter(({ at }) => at.length === 2 && at[0]![1] === at[1]![1] && at[0]![1] % 1 === 0.5), at = (v: number) => level.filter((q) => Math.abs(q.at[0]![1] - (200 - v * 110)) <= 1).flatMap((q) => q.at.map(([px]) => px));
    /* the slope from 0.2 to 0.8 reaches 0.3 after a sixth of it, and 0.6 after two thirds */
    const near = (told: number[], real: number[]) => { expect(told.length).toBe(real.length); told.forEach((v, i) => expect(v).toBeCloseTo(real[i]!, 5)); };
    near(at(0.3), [x(1000), x(9000), x(16_000 + 2000 / 6), x(18_000), x(18_000), x(22_000)]);
    near(at(0.6), [x(16_000 + 4000 / 3), x(18_000), x(18_000), x(22_000)]);
    expect(at(0.9)).toEqual([]);
  });
  it("has a line along its top at every size that its text has reached, from that moment on", () => {
    const { ctx, strokes } = easel(), g = ground(0.4), { base, high, deep, slant, x } = g;
    drawBodies(ctx, [steady], 1, g, { speeds: [], sizes: [0.1, 0.5, 0.9] }, () => 0);
    const lines = strokes.filter((q) => q.at.length === 2 && q.at.every(([, y]) => y < base - high / 2 - 1)).map((q) => q.at), y = (w: number) => base - high / 2 - w * deep;
    expect(lines.length).toBe(2);
    [[0.1, 1000], [0.5, 5000]].forEach(([w, from], i) => { const [[ax, ay], [bx, by]] = lines[i] as [[number, number], [number, number]]; [ax - x(from!) - w! * deep * slant, bx - x(9000) - w! * deep * slant, ay - y(w!), by - y(w!)].forEach((off) => expect(off).toBeCloseTo(0, 5)); });
  });
});

describe("the layers of the context", () => {
  const person = (id: number | null, name = id === null ? "" : "nr " + id): Person => ({ id, name, no: 0 }), lane = (...ids: number[]) => ({ ids }) as unknown as LaneData;
  /** What lies in every slot, column by column: [whose, tokens]. */
  const context = (people: Person[], slots: [who: number, size: number][][]): ContextData => ({ columns: slots[0]!.length, slots: slots.length, people, limit: 0, most: 0, owners: Uint8Array.from(slots.flat(), ([who]) => who), sizes: Float32Array.from(slots.flat(), ([, size]) => size) });
  /* 7 is a chat in slot 1, 9 its agent that moves from slot 0 to slot 2, 5 has no lane, and of what lies in slot 0 at last nobody knows whose it is */
  const people = [person(null), person(9), person(5), person(7)], c = context(people, [[[1, 100], [1, 110], [0, 40]], [[3, 500], [3, 600], [3, 700]], [[2, 30], [2, 30], [1, 120]]]);
  it("lie in the order of the lanes, whatever slot they are in", () => {
    const names = (...lanes: LaneData[]) => layersOf(c, lanes).layers.map((q) => people[q.who]!.name);
    expect(names(lane(7), lane(9))).toEqual(["nr 7", "nr 9", "nr 5", ""]);
    expect(names(lane(9), lane(4, 7))).toEqual(["nr 9", "nr 7", "nr 5", ""]);
    /* the same texts, but the slots have changed places */
    const turned = context(people, [[[3, 500], [3, 600], [3, 700]], [[2, 30], [1, 110], [1, 120]], [[1, 100], [2, 30], [0, 40]]]), of = (q: ContextData) => layersOf(q, [lane(7), lane(9)]);
    expect(of(turned)).toEqual(of(c));
  });
  it("lie on top of each other without a hole, and come to all that is in it", () => {
    const { layers, sum } = layersOf(c, [lane(7), lane(9)]);
    expect(layers.map((q) => [...q.own])).toEqual([[500, 600, 700], [100, 110, 120], [30, 30, 0], [0, 0, 40]]);
    const below = [0, 0, 0];
    for (const { own, under } of layers) { expect([...under]).toEqual(below); own.forEach((v, k) => { below[k]! += v; }); }
    expect([...sum]).toEqual(below);
    expect(below).toEqual([630, 740, 860]);
  });
});
