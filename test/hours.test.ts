import { beforeEach, describe, expect, it } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows, workBetween } from "../src/engine/rows.ts";
import { dayOf, stats } from "../src/engine/stats.ts";
import { activityTable, dayTable, hourNow } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame } from "../src/engine/view.ts";
import type { Running } from "../src/engine/work.ts";

/* yesterday, in local time */
const DAY = new Date(2026, 11, 29).getTime(), at = (h: number, m = 0, s = 0) => DAY + ((h * 60 + m) * 60 + s) * 1000, NOW = at(12, 0, 0);
/** A request from one moment to another: it writes all the time. */
const ran = (from: number, to: number, slot = 0, more: Partial<Row> = {}): Row => ({ t: to, n: 1, gen: (to - from) / 10, tps: 100, read: 0, readSec: 0, cached: 0, ctx: 5000, nCtx: 10_000, slot, conv: 1, ...more }) as unknown as Row;
const runs = (from: number, now: number): Running[] => [{ from, to: now, gen: 500, read: 7, cached: 0 }] as unknown as Running[];
const hour = (h: number, now = NOW) => { const a = activityTable(now), k = 29 * 24 + h; return { model: Math.round(a.sec[k]!), tools: Math.round(a.tools[k]!), n: a.n[k] }; };
/** What the tile "Time" says of a stretch. */
const tile = (from: number, to: number) => { const { time } = buildFrame({ period: 300, range: { from, to }, stage: 1000, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false }, NOW).kpis; return { model: Math.round(time.gen + time.read + time.hold), tools: Math.round(time.tools) }; };
/** Hours of work with short and long answers, two of them side by side now and then. */
function story(from: number, to: number): Row[] {
  let s = 3, t = from;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647, list: Row[] = [];
  while (t < to) { const a = t + rand() * 170_000, b = a + rand() * 400_000; list.push(ran(a, b), ran(a + 500, b - rand() * 300 + 900, 1)); t = b; }
  return list;
}

describe("the hours", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });

  it("give each hour its part of what goes on over the full hour", () => {
    setRows([ran(at(9, 59, 0), at(9, 59, 30)), ran(at(10, 0, 20), at(10, 0, 50)), ran(at(10, 59, 50), at(11, 0, 15))]);
    expect(hour(9)).toEqual({ model: 30, tools: 30, n: 1 });
    expect(hour(10)).toEqual({ model: 40, tools: 20, n: 1 });
    expect(hour(11)).toEqual({ model: 15, tools: 0, n: 1 });
  });
  it("count side by side once, and a longer pause not at all", () => {
    setRows([ran(at(9, 0), at(9, 10)), ran(at(9, 5), at(9, 12), 1), ran(at(9, 13), at(9, 14)), ran(at(9, 20), at(9, 21))]);
    expect(hour(9)).toEqual({ model: 14 * 60, tools: 60, n: 4 });
  });
  it("never have more than sixty minutes", () => {
    setRows(story(at(1), at(11)));
    const a = activityTable(NOW);
    for (let k = 0; k < a.sec.length; k++) expect(a.sec[k]! + a.tools[k]!).toBeLessThanOrEqual(3600.5);
    expect(a.sec.reduce((x, y) => x + y, 0)).toBeGreaterThan(4 * 3600);
  });
  it("tell the present hour the same way as the table", () => {
    setRows([ran(at(9, 59, 0), at(9, 59, 30)), ran(at(10, 0, 20), at(10, 0, 50)), ran(at(10, 1, 20), at(10, 2, 0))]);
    const now = at(10, 5), h = hourNow(now, []);
    expect({ model: Math.round(h.sec), tools: Math.round(h.tools), n: h.n }).toEqual(hour(10, now));
    expect(h.from).toBe(at(10));
  });
  it("count the pause as soon as the next request has begun", () => {
    setRows([ran(at(10, 0, 20), at(10, 0, 50))]);
    const now = at(10, 2, 0), h = hourNow(now, runs(at(10, 1, 30), now));
    expect([Math.round(h.sec), Math.round(h.tools), h.n, h.read]).toEqual([60, 40, 2, 7]);
    expect(Math.round(hourNow(now, []).tools)).toBe(0);
  });
  it("take nothing from an hour that is over while a request runs on into the next one", () => {
    const first = ran(at(9, 10), at(9, 40)), end = at(10, 5), before = (now: number, work: Running[]) => { const { from, sec, tools } = hourNow(now, work).before; return [from, Math.round(sec / 60), Math.round(tools / 60)]; };
    setRows([first]);
    /* the last look at it before the full hour, and the first ones after it */
    const h = hourNow(at(9, 59, 59), runs(at(9, 41), at(9, 59, 59)));
    expect([Math.round(h.sec / 60), Math.round(h.tools / 60)]).toEqual([49, 1]);
    for (const now of [at(10, 0, 1), at(10, 4, 59)]) expect(before(now, runs(at(9, 41), now))).toEqual([at(9), 49, 1]);
    /* the table alone does not know it yet, and says the same as soon as it has ended */
    expect(hour(9, end)).toMatchObject({ model: 1800, tools: 0 });
    setRows([first, ran(at(9, 41), end)]);
    expect(hour(9, end + 1000)).toMatchObject({ model: 49 * 60, tools: 60 });
    expect(before(end + 1000, [])).toEqual([at(9), 49, 1]);
  });
  it("begin a new day at midnight, and split between both what goes on over it", () => {
    setRows([ran(at(23, 59, 0), at(24, 0, 30)), ran(at(24, 0, 50), at(24, 1, 0))]);
    const a = activityTable(at(24, 2)), old = activityTable(at(23, 58));
    expect([a.days[29], a.days[28], old.days[29]]).toEqual([at(24), at(0), at(0)]);
    expect([a.sec[28 * 24 + 23], a.sec[29 * 24], a.tools[29 * 24]].map((v) => Math.round(v!))).toEqual([60, 40, 20]);
  });
  it("add up to the days in the table, also with a request that goes on over midnight", () => {
    /* 20 minutes, then 40 of which the last ten are of the next day, then five */
    const list = [ran(at(-1), at(-1, 20)), ran(at(-1, 30), at(0, 10)), ran(at(1), at(1, 5))];
    setRows(list);
    for (const k of Object.keys(stats.days)) delete stats.days[k];
    for (const x of list) { const d = dayOf(x.t); d.n++; d.gen += x.gen; d.genSec += x.gen / x.tps; }
    const a = activityTable(NOW), column = (i: number) => Math.round(a.sec.slice(i * 24, i * 24 + 24).reduce((s, v) => s + v, 0) / 60);
    expect([column(29), column(28)]).toEqual([15, 50]);
    expect(dayTable().map((d) => Math.round(d.sec / 60))).toEqual([15, 50]);
  });
});

describe("one rule for the time of the client", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });

  it("says the same in the tile and in the column of an hour", () => {
    setRows(story(at(7, 30), at(11)));
    for (const h of [8, 9, 10]) { const { model, tools } = hour(h); expect(tile(at(h), at(h + 1))).toEqual({ model, tools }); }
  });
  it("counts a pause up to the edge of what is chosen", () => {
    setRows([ran(at(9, 0), at(9, 1)), ran(at(9, 2, 40), at(9, 3)), ran(at(9, 4, 20), at(9, 5))]);
    /* from the middle of the first pause to the middle of the second */
    expect(tile(at(9, 2), at(9, 3, 50))).toEqual({ model: 20, tools: 40 + 50 });
    /* in the middle of one, where nothing ran at all */
    expect(tile(at(9, 1, 30), at(9, 2))).toEqual({ model: 0, tools: 30 });
    expect(tile(at(9, 5, 30), at(9, 6))).toEqual({ model: 0, tools: 0 });
  });
  it("lets a small request beside a conversation divide a pause", () => {
    setRows([ran(at(9, 0), at(9, 1)), ran(at(9, 2, 30), at(9, 2, 31), 1, { side: true, conv: null }), ran(at(9, 3, 30), at(9, 4))]);
    expect(hour(9)).toEqual({ model: 60 + 1 + 30, tools: 90 + 59, n: 3 });
    expect(tile(at(9), at(10))).toEqual({ model: 91, tools: 149 });
  });
  it("comes to the same in one piece and in many", () => {
    setRows(story(at(1), at(11)));
    const whole = workBetween(at(0), at(12)), parts = Array.from({ length: 144 }, (_, k) => workBetween(at(0, k * 5), at(0, k * 5 + 5)));
    expect(parts.reduce((a, w) => a + w.model, 0)).toBeCloseTo(whole.model, 3);
    expect(parts.reduce((a, w) => a + w.client, 0)).toBeCloseTo(whole.client, 3);
    expect(whole.client).toBeGreaterThan(3600);
  });
});
