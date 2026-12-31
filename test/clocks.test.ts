/* The two nights of the year in which the clocks are changed, where they are: a day of 25 hours and one of 23. */
process.env["TZ"] = "Europe/Berlin";
import { beforeEach, describe, expect, it } from "vitest";
import { log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { dayOf, stats } from "../src/engine/stats.ts";
import { activityTable, dayTable, hourNow } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame } from "../src/engine/view.ts";
import { stretchAround } from "../src/shared/format.ts";
import type { View } from "../src/shared/protocol.ts";
import { timeTicks } from "../src/ui/ticks.ts";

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
  it("back: the hour that came twice keeps the work of both while the next one runs", () => {
    const night = new Date(2026, 9, 25).getTime(), now = new Date(2026, 9, 25, 3, 20).getTime();
    setRows(busy(night + HOUR, 3));
    const { before } = hourNow(now, []), a = activityTable(now);
    expect([new Date(before.from).getHours(), Math.round(before.sec / 60), Math.round(a.sec[29 * 24 + 2]! / 60)]).toEqual([2, 60, 60]);
  });
});

describe("the weeks after such a night", () => {
  const view = (period: number, id: string | null = null): View => ({ period, range: null, stage: 1000, spark: 300, big: id ? { id, width: 1000 } : null, only: null, sort: { key: "t", down: true }, log: false, sensors: false });
  /** Every day has its own number of tokens, 1,000 times the day of the month: half of it at half past midnight, half of it at noon. */
  function fill(first: Date, days: number): void {
    for (const k of Object.keys(stats.days)) delete stats.days[k];
    const rows: Row[] = [];
    for (let i = 0; i < days; i++) for (const h of [0.5, 12]) { const t = new Date(first.getFullYear(), first.getMonth(), first.getDate() + i, h, h % 1 * 60).getTime(), gen = new Date(t).getDate() * 500, d = dayOf(t); rows.push({ ...ran(t - 1000, t), gen, tps: 100, ctx: gen, nCtx: 100_000 }); d.n++; d.gen += gen; d.genSec += gen / 100; }
    setRows(rows);
  }
  beforeEach(() => { log.runs.length = 0; log.run = null; });

  it("have every one of the last 14 days once, late in the evening in autumn and right after midnight in spring", () => {
    fill(new Date(2026, 9, 1), 32);
    expect(buildFrame(view(300), new Date(2026, 10, 1, 23, 30).getTime()).kpis.tokens.days.map((v) => v / 1000)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 1]);
    fill(new Date(2026, 2, 1), 36);
    expect(buildFrame(view(300), new Date(2026, 3, 5, 0, 40).getTime()).kpis.tokens.days.map((v) => v / 1000)).toEqual([23, 24, 25, 26, 27, 28, 29, 30, 31, 1, 2, 3, 4, 5]);
  });
  it("have columns of days that begin at midnight before it too, and say what the table of the days says", () => {
    fill(new Date(2026, 8, 20), 51);
    const { from, big } = buildFrame(view(60 * 86_400, "tokens"), new Date(2026, 10, 10, 15).getTime()), days = dayTable();
    expect(big!.step).toBe(24 * HOUR);
    for (const [i, t] of big!.curve.t.entries()) { const d = days.find((q) => q.from <= from + t && q.to > from + t), day = new Date(from + t).toDateString(); expect([day, big!.curve.v[i]]).toEqual([day, d?.gen ?? 0]); }
  });
  it("have round hours on both sides of it", () => {
    /* three days around the night in which the clocks go back: every six hours, and midnight by the name of the day */
    expect(timeTicks(new Date(2026, 9, 24).getTime(), new Date(2026, 9, 26, 12).getTime(), 12).map((t) => t.text)).toEqual(["24 Oct", "06:00", "12:00", "18:00", "25 Oct", "06:00", "12:00", "18:00", "26 Oct", "06:00"]);
    expect(timeTicks(new Date(2026, 2, 28, 1).getTime(), new Date(2026, 3, 1).getTime(), 5).map((t) => t.text)).toEqual(["Sun 29", "Mon 30", "Tue 31"]);
  });
  it.each([10, 30, 60, 120, 360, 1440, 2880])("are cut into stretches of %s minutes without a gap, and each of them begins at a round time", (minutes) => {
    for (const [first, last] of [[new Date(2026, 9, 23, 5, 7), new Date(2026, 9, 28)], [new Date(2026, 2, 27, 5, 7), new Date(2026, 3, 1)]] as const) {
      let [a, b] = stretchAround(first.getTime(), minutes * 60_000);
      while (b < last.getTime()) {
        for (const t of [a, (a + b) / 2, b - 1]) expect(stretchAround(t, minutes * 60_000)).toEqual([a, b]);
        const at = new Date(a), round = at.getHours() * 60 + at.getMinutes();
        /* in spring there is no two o'clock: what would begin there begins at three */
        expect(round % Math.min(minutes, 1440) === 0 || (round === 180 && at.getDate() === 29)).toBe(true);
        const next = stretchAround(b, minutes * 60_000);
        expect(next[0]).toBe(b);
        [a, b] = next;
      }
    }
  });
});
