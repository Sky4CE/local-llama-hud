import { beforeEach, describe, expect, it } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { spanFacts } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame, tilesOf } from "../src/engine/view.ts";
import { Seg, type View } from "../src/shared/protocol.ts";
import { engine, JOBS } from "./morning.ts";

const NOW = Date.now(), request = (more: Partial<Row>): Row => ({ t: NOW - 60_000, n: 1, gen: 100, read: 100, readSec: 1, cached: 900, tps: 100, ctx: 1100, nCtx: 10_000, slot: 0, conv: 1, ...more }) as unknown as Row;
const view = (big: string | null): View => ({ period: 300, range: null, stage: 1000, spark: 300, big: big ? { id: big, width: 1000 } : null, only: null, sort: { key: "t", down: true }, log: false, sensors: false });

describe("what several requests come to", () => {
  /* a large one almost all from the cache, and a small one that was read in full */
  const large = request({ t: NOW - 60_000, cached: 99_000, read: 1000, readSec: 1, gen: 200, tps: 100, ctx: 100_200 }), little = request({ t: NOW - 57_000, cached: 0, read: 1000, readSec: 0.5, gen: 50, tps: 100, ctx: 1050 });
  beforeEach(() => { log.runs.length = 0; log.run = null; setRows([large, little]); });

  it("weighs a share by its tokens", () => { const t = tilesOf([large, little]); expect(t.cache).toBeCloseTo(98.02, 1); expect(t.tokens).toBe(200 + 100_000 + 50 + 1000); expect(t.context).toBe(100_200); });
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
    expect(s.tiles.time).toBeCloseTo(3 + 1, 1);
  });
  it("ends a pause with a small request too", () => {
    /* 60 s, a title of 0.5 s, 70 s: two pauses, not one of more than two minutes */
    setRows([request({ t: NOW - 200_000, gen: 100, tps: 100, readSec: 0 }), request({ t: NOW - 139_500, gen: 50, tps: 100, readSec: 0, side: true, conv: undefined }), request({ t: NOW - 68_500, gen: 100, tps: 100, readSec: 0 })]);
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
  it("counts a pause that began before the period from its first moment", () => {
    setRows([request({ t: NOW - 330_000, gen: 100, tps: 100, readSec: 0 }), request({ t: NOW - 279_000, gen: 100, tps: 100, readSec: 0 })]);
    expect(buildFrame(view(null), NOW).kpis.time.tools).toBeCloseTo(20, 3);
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
