import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { archive, recordColumn, records } from "../src/engine/archive.ts";
import { env } from "../src/engine/env.ts";
import { column, hwTable } from "../src/engine/hardware.ts";
import { log } from "../src/engine/logfile.ts";
import { setRows } from "../src/engine/rows.ts";
import { spanFacts } from "../src/engine/tables.ts";
import type { Row } from "../src/engine/types.ts";
import { buildFrame } from "../src/engine/view.ts";
import type { View } from "../src/shared/protocol.ts";

/* What is known of the time before today: single readings only of the last six hours, a record for every minute of two days, and one for every five minutes before that.
 * Here the graphics card takes 300 W all the time, so every stretch of time has to say so, however old and however short it is. */
const MIN = 60_000, HOUR = 60 * MIN, NOW = Math.floor(Date.now() / MIN) * MIN + 20_000, WATTS = 300, POWER = column("hw_gpu_power");
function fill(watts: (t: number) => number = () => WATTS): void {
  env.params.monitor = "http://x";
  log.runs.length = 0;
  log.run = null;
  const c = recordColumn("hw_gpu_power"), put = (t: number, w: number) => { const v = new Float32Array(records.width).fill(NaN); v[0] = w; v[c] = v[c + 1] = v[c + 2] = watts(t + w / 2); records.push(t + w / 2, v); }, two = Math.floor((NOW - 48 * HOUR) / (5 * MIN)) * 5 * MIN;
  records.clear(); hwTable.clear();
  for (let t = two - 48 * HOUR; t < two; t += 5 * MIN) put(t, 5 * MIN);
  for (let t = two; t + MIN <= NOW - 3000; t += MIN) { put(t, MIN); archive.lastT = t; }
  archive.first = records.first - MIN;
  archive.near = archive.ready = true;
  const row = new Array<number>(hwTable.width).fill(NaN);
  for (let t = NOW - 6 * HOUR; t <= NOW; t += 2000) { row[POWER] = watts(t); hwTable.push(t, row); }
}
afterAll(() => { records.clear(); hwTable.clear(); env.params.monitor = null; });
const row = (more: Partial<Row>): Row => ({ n: 1, gen: 9900, tps: 100, read: 5000, readSec: 1, cached: 0, draft: null, ctx: 9000, nCtx: 100_000, task: 1, slot: 0, conv: 1, hw: null, ...more }) as unknown as Row;
const look = (from: number, to: number) => buildFrame({ period: 300, range: { from, to }, stage: 1000, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false } satisfies View, NOW);

describe("a stretch of three days ago", () => {
  /** A full five minutes. */
  const at = Math.floor((NOW - 72 * HOUR) / (5 * MIN)) * 5 * MIN;
  beforeEach(() => { fill(); setRows([row({ t: at + 4 * MIN + 10_000, gen: 3900 })]); });

  it.each([[3, 7], [2, 3], [2.4, 2.6], [0, 5], [1, 9]])("has the energy of its length, whatever records have their middle in it: minutes %s to %s", (a, b) => { expect(look(at + a * MIN, at + b * MIN).kpis.energy.whPeriod).toBeCloseTo(WATTS * (b - a) / 60, 1); });
  it.each([[3, 7], [4, 11], [2.4, 2.45], [0, 5], [-20, 20]])("shows its sensors from edge to edge: minutes %s to %s", (a, b) => {
    const from = at + a * MIN, to = at + b * MIN, { facts, curve } = look(from, to).sensors![POWER]!;
    expect(facts!.avg).toBeCloseTo(WATTS, 3);
    expect([curve.t[0], curve.t.at(-1)]).toEqual([0, to - from]);
    expect(new Set(curve.v)).toEqual(new Set([WATTS]));
  });
  it("weighs a record by the part of it that lies in the stretch", () => {
    /* 100 W up to the full five minutes, 400 W from there on */
    fill((t) => (t < at ? 100 : 400));
    expect(look(at - 1 * MIN, at + 2 * MIN).sensors![POWER]!.facts!.avg).toBeCloseTo((100 + 2 * 400) / 3, 3);
  });
  it("measures the share at work by all of it: 40 seconds in four minutes, and the computer was on", () => {
    const f = look(at + 3 * MIN, at + 7 * MIN);
    expect(f.busy).toBeCloseTo(40, 0);
    expect(f.known).toBeCloseTo(240, 0);
  });
});

describe("what is pointed at in a table of yesterday", () => {
  const hour = Math.floor((NOW - 26 * HOUR) / HOUR) * HOUR, rows = [3, 13, 23, 33].map((m) => row({ t: hour + m * MIN, task: m }));
  /* 300 W while it was at work, up to three minutes after the half hour, and 60 W at rest */
  beforeEach(() => { fill((t) => (t < hour + 34 * MIN ? WATTS : 60)); setRows(rows.map((x) => ({ ...x }))); });

  it("has the sensors of an hour as they are when it is chosen", () => {
    const chosen = look(hour, hour + HOUR).sensors![POWER]!.facts!.avg;
    expect(chosen).toBeCloseTo((34 * WATTS + 26 * 60) / 60, 3);
    expect(spanFacts({ from: hour, to: hour + HOUR })!.sensors[POWER]).toBeCloseTo(chosen, 3);
  });
  it("has those of a request while it ran", () => { expect(spanFacts({ t: rows[1]!.t })!.sensors[POWER]).toBeCloseTo(WATTS, 3); });
});
