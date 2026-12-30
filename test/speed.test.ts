import { beforeEach, describe, expect, it } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows, stepsPerToken } from "../src/engine/rows.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame } from "../src/engine/view.ts";

const NOW = Date.now(), request = (i: number, more: Partial<Row>): Row => ({ t: NOW - 3_000_000 + i * 1000, n: 1, gen: 100, read: 0, readSec: 0, cached: 0, tps: 100, ctx: 1000 + i * 1000, nCtx: 512_000, slot: 0, conv: 1, ...more }) as unknown as Row;
const map = () => buildFrame({ period: 3600, range: null, stage: 1000, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false }, NOW).map;

describe("how fast it usually is", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });

  it("says nothing out of a few, and one height out of some", () => {
    setRows(Array.from({ length: 11 }, (_, i) => request(i, {})));
    expect(map().usual.tps.many).toEqual([[], [], [], []]);
    setRows(Array.from({ length: 29 }, (_, i) => request(i, { tps: 100 + i, par: 3 })));
    const [alone, , three] = map().usual.tps.many;
    expect(alone).toEqual([]);
    expect(three).toEqual([3000, 114, 27_000, 114]);
  });
  it("goes through the middle of groups that no single request can bend", () => {
    /* it falls with the context, and one of them was as slow as nothing */
    setRows(Array.from({ length: 60 }, (_, i) => request(i, { tps: i === 20 ? 3 : 300 - i })));
    const [line] = map().usual.tps.many;
    expect(line!.length).toBe(8);
    const v = line!.filter((_, k) => k % 2);
    expect(v.every((q, k) => !k || q < v[k - 1]!)).toBe(true);
    expect(Math.min(...v)).toBeGreaterThan(240);
  });
  it("keeps those apart that ran at once, and tells every part of the time", () => {
    setRows(Array.from({ length: 400 }, (_, i) => request(i, { tps: i % 4 ? 200 : 60, ...(i % 4 ? {} : { par: 5 }) })));
    const { many, past } = map().usual.tps;
    expect(many[0]!.filter((_, k) => k % 2).every((v) => v === 200)).toBe(true);
    expect(many[3]!.filter((_, k) => k % 2).every((v) => v === 60)).toBe(true);
    expect(past.length).toBe(5);
    expect(past.every((p, k) => p.line.length === 8 && (!k || p.t > past[k - 1]!.t))).toBe(true);
  });
  it("tells how many there were when it shows only the newest", () => {
    setRows(Array.from({ length: 5200 }, (_, i) => request(i / 2, {})));
    expect([map().all, map().t.length]).toEqual([5200, 5000]);
  });
});
describe("the average of a stretch", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });
  it("is that of what was written in there, not that of a whole answer", () => {
    /* 20 s with 300 tokens a second, then 20 s with 100; nothing is known of the second one but its average */
    const end = NOW - 60_000, paced = { ...request(0, { gen: 8000, tps: 200, pace: { gen: [20_000, 300, 0, 100] } }), t: end };
    const average = (from: number, to: number) => buildFrame({ period: 300, range: { from: end - from, to: end - to }, stage: 1000, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false }, NOW).gen.facts!.avg;
    setRows([paced]);
    expect([average(35_000, 25_000), average(15_000, 5000), average(25_000, 15_000), average(45_000, -5000)].map(Math.round)).toEqual([300, 100, 200, 200]);
    setRows([{ ...request(0, { gen: 8000, tps: 200 }), t: end + 1 }]);
    expect(Math.round(average(15_000, 5000))).toBe(200);
  });
});
describe("steps of what still runs", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });
  it("are those of the last request of the conversation that tells them", () => {
    setRows([request(0, { acc: 50 }), request(1, { acc: 60, conv: 2 }), request(2, { gen: 20, acc: 1 })]);
    expect(stepsPerToken(1)).toBeCloseTo(0.5, 6);
    expect(stepsPerToken(2)).toBeCloseTo(0.4, 6);
  });
  it("are the usual ones for a conversation that is new", () => {
    setRows([request(0, { acc: 50 }), request(1, { acc: 60, conv: 2 }), request(2, { acc: 70, conv: 3 })]);
    expect(stepsPerToken("new/7")).toBeCloseTo(0.4, 6);
    expect(stepsPerToken(null)).toBeCloseTo(0.4, 6);
    setRows([]);
    expect(stepsPerToken(1)).toBe(null);
  });
});
