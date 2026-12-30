/* The two nights of the year in which the clocks are changed, where they are: a day of 25 hours and one of 23. */
process.env.TZ = "Europe/Berlin";
import { beforeEach, describe, expect, it } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { activityTable, hourNow } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";

const HOUR = 3_600_000, ran = (from: number, to: number): Row => ({ t: to, n: 1, gen: 1000, tps: 1000 / ((to - from) / 1000), read: 0, readSec: 0, cached: 0, ctx: 5000, nCtx: 10_000, slot: 0, conv: 1 }) as unknown as Row;
/** Half an hour of work in every hour of a stretch. */
const busy = (from: number, hours: number): Row[] => Array.from({ length: hours }, (_, i) => ran(from + (i + 0.25) * HOUR, from + (i + 0.75) * HOUR));

describe("the nights in which the clocks are changed", () => {
  beforeEach(() => { log.runs.length = 0; log.run = null; });
  it("are where the test says", () => { expect([new Date(2026, 9, 25, 12).getTime() - new Date(2026, 9, 25).getTime(), new Date(2026, 2, 29, 12).getTime() - new Date(2026, 2, 29).getTime()]).toEqual([13 * HOUR, 11 * HOUR]); });
  it("back: the hour that comes twice has the work of both", () => {
    const night = new Date(2026, 9, 25).getTime();
    setRows(busy(night, 6));
    const a = activityTable(night + 10 * HOUR), hours = Array.from(a.sec.slice(29 * 24, 29 * 24 + 7), (v) => Math.round(v / 60));
    expect(hours).toEqual([30, 30, 60, 30, 30, 0, 0]);
    expect(a.gen[29 * 24 + 2]).toBe(2000);
  });
  it("forward: the hour that does not exist is empty, and the one before the present is the right one", () => {
    const night = new Date(2026, 2, 29).getTime();
    setRows(busy(night, 6));
    const a = activityTable(night + 10 * HOUR), hours = Array.from(a.sec.slice(29 * 24, 29 * 24 + 8), (v) => Math.round(v / 60));
    expect(hours).toEqual([30, 30, 0, 30, 30, 30, 30, 0]);
    const { from, sec } = hourNow(new Date(2026, 2, 29, 3, 20).getTime(), []).before;
    expect([new Date(from).getHours(), Math.round(sec / 60)]).toEqual([1, 30]);
  });
});
