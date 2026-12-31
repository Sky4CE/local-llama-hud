import { beforeEach, describe, expect, it } from "vitest";
import { contextIn, fullestIn } from "../src/engine/context.ts";
import { crowd, crowdLimits } from "../src/engine/crowd.ts";
import { blankRun, log, parseLine } from "../src/engine/logfile.ts";
import { follow } from "../src/engine/logfollow.ts";
import { rows, setRows } from "../src/engine/rows.ts";
import type { LogRun, Row } from "../src/engine/types.ts";

/* A chat of 195k tokens ends in slot 2. A tenth of a second later a small request begins in slot 0: the server moves the
 * long text out of the context, and the chat goes on in slot 3. In the words of llama-server b13809. */
const LINES = `
211.36.100.000 I slot launch_slot_: id  2 | task 193786 | processing task, is_child = 0
211.54.493.591 I slot      release: id  2 | task 193786 | stop processing: n_tokens = 194858, truncated = 0
211.54.611.000 I slot launch_slot_: id  0 | task 195000 | processing task, is_child = 0
211.55.339.000 I slot       select: id  3 | task -1 | selected slot by LRU, n_tokens = 0
211.55.738.000 I slot launch_slot_: id  3 | task 195002 | processing task, is_child = 0
211.55.900.000 I slot      release: id  0 | task 195000 | stop processing: n_tokens = 746, truncated = 0
212.31.900.000 I slot      release: id  3 | task 195002 | stop processing: n_tokens = 204339, truncated = 0`.trim().split("\n");
const read = (run: LogRun, lines: string[]): void => lines.forEach((l, i) => { follow(run, parseLine(l, i + 1, run), []); });
const START = Date.UTC(2026, 11, 30, 8, 41, 47), ms = (min: number, sec: number): number => (min * 60 + sec) * 1000;
/** As they are stored: with the time the page took for right when they ended. */
const row = (task: number, slot: number, end: number, ctx: number, read_: number, gen: number, sec: number, off = 0): Row => ({ t: START + off + end, task, slot, ctx, n: 1, read: read_, readSec: 0.5, cached: ctx - gen - read_, gen, tps: gen / Math.max(0.1, sec - 0.5), nCtx: 512_000, log: "a", conv: 1, run: 1 }) as unknown as Row;

describe("what the slots hold", () => {
  let run: LogRun;
  beforeEach(() => { run = blankRun("a"); Object.assign(run, { unified: true, nCtx: 512_000, start: START }); log.runs.length = 0; log.runs.push(run); log.run = run; });

  it("knows from the log when an idle slot was emptied", () => {
    read(run, LINES);
    expect(run.idle.get(193786)).toBe(118);                                        /* ms after its end */
    expect(run.idle.has(195002)).toBe(false);
    expect(run.first).toBe(193786);
    expect(run.keeps).toBeUndefined();
  });
  it("does not empty a slot whose request still runs, nor the one that is chosen", () => {
    read(run, [LINES[0]!, LINES[2]!]);
    expect(run.idle.size).toBe(0);
    read(run, [LINES[1]!, LINES[0]!.replace("193786", "195001")]);
    expect(run.idle.has(193786)).toBe(false);
  });
  it("sees that a server keeps the texts", () => {
    read(run, [...LINES.slice(0, 3), "211.58.000.000 I slot       select: id  2 | task -1 | selected slot by LCP similarity, f_sim_best = 0.991 (> 0.100 thold), f_keep = 1.000"]);
    expect(run.keeps).toBe(true);
  });
  it("gives up what a failed request held", () => {
    read(run, [LINES[0]!, "211.50.000.000 E srv    send_error: task id = 193786, error: Context size has been exceeded.", LINES[1]!]);
    expect(run.gone.get(193786)).toBe(0);
  });
  it("adds up only what is really there, also when the start was corrected later", () => {
    read(run, LINES);
    for (const off of [0, 400, -400]) {
      setRows([row(193786, 2, ms(211, 54.493), 194_858, 2_000, 3_050, 18.4, off), row(195000, 0, ms(211, 55.9), 746, 728, 18, 1.3, off), row(195002, 3, ms(212, 31.9), 204_339, 5_091, 7_443, 36.2, off)]);
      expect(rows.length).toBe(3);
      const from = START + ms(211, 30), to = START + ms(212, 40), c = contextIn(from, to, 700, to + 3_600_000)!, at = (s: number) => c.slots.reduce((sum, _q, i) => sum + c.sizes[i * 700 + Math.floor((START + ms(0, s) - from) / (to - from) * 700)]!, 0);
      expect(Math.round(at(211 * 60 + 53))).toBeGreaterThan(190_000);
      expect(at(211 * 60 + 58)).toBeLessThan(200_000);                             /* and not the two long texts together */
      /* nothing has begun since the small one ended: its text is still there */
      expect(at(212 * 60 + 35)).toBe(204_339 + 746);
      expect(c.most).toBeLessThan(206_000);
    }
  });
  it("tells over days how much was in it at most, as it does over minutes", () => {
    read(run, LINES);
    setRows([row(193786, 2, ms(211, 54.493), 194_858, 2_000, 3_050, 18.4), row(195000, 0, ms(211, 55.9), 746, 728, 18, 1.3), row(195002, 3, ms(212, 31.9), 204_339, 5_091, 7_443, 36.2)]);
    const from = START + ms(211, 30), to = START + ms(212, 40), most = (since: number) => Math.max(...fullestIn(since, to, 700, to + 3_600_000)!);
    expect(most(from)).toBe(Math.round(contextIn(from, to, 700, to + 3_600_000)!.most));
    /* three wide columns: the end of the first text lies between two of them, and is not missed */
    expect(contextIn(from, START + ms(211, 55.7), 3, to + 3_600_000)!.most).toBe(194_858);
    /* the first text and the last one were never in there together, however long the period is */
    for (const days of [1, 30]) expect(most(to - days * 86_400_000)).toBe(204_339 + 746);
  });
  it("takes a start of which nothing is known any more to have been like the one of now", () => {
    const old = (r: Row): Row => ({ ...r, log: "long ago" });
    setRows([old(row(1, 0, ms(1, 0), 100_000, 2_000, 1_000, 10)), old(row(2, 1, ms(2, 0), 90_000, 2_000, 1_000, 10))]);
    expect(Math.max(...fullestIn(START, START + ms(5, 0), 10, START + ms(500, 0))!)).toBe(100_000);
    run.unified = false;
    expect(Math.max(...fullestIn(START, START + ms(5, 0), 10, START + ms(500, 0))!)).toBe(190_000);
  });
  it("adds up everything where nothing is moved out", () => {
    run.unified = false;
    read(run, LINES);
    setRows([row(193786, 2, ms(211, 54.493), 194_858, 2_000, 3_050, 18.4), row(195002, 3, ms(212, 31.9), 204_339, 5_091, 7_443, 36.2)]);
    const from = START + ms(211, 30), to = START + ms(212, 40);
    expect(contextIn(from, to, 700, to + 3_600_000)!.most).toBe(194_858 + 204_339);
  });
});

/* "4 chats fit in together if the client sums each of them up at …", with a command to be copied. An answer comes on top of every limit */
describe("what is advised when the context is full", () => {
  it.each([8192, 16_384, 32_768, 65_536, 131_072, 409_600])("fits into one of %s tokens", (ctx) => {
    const answer = Math.min(8000, ctx * 0.02), several = (n: number) => Array.from({ length: n }, (_, id) => ({ id, name: "x", no: id, size: 1 }));
    for (const chats of [2, 3, 4]) { Object.assign(crowd, { ctx, agents: 0, list: several(chats) }); const { each } = crowdLimits(); expect(each).toBeGreaterThan(ctx * 0.1); expect(chats * (each + answer)).toBeLessThanOrEqual(ctx); }
    for (const agents of [1, 2, 3, 4]) { Object.assign(crowd, { ctx, agents, list: several(agents + 1) }); const { each, main } = crowdLimits(); expect(Math.min(each, main!)).toBeGreaterThan(ctx * 0.1); expect(main! + agents * (each + answer) + answer).toBeLessThanOrEqual(ctx * 1.02); }
  });
});
