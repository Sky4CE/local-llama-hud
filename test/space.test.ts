import { describe, expect, it } from "vitest";
import { fullFrom, stretchesOf, workTicks, workTime } from "../src/ui/worktime.ts";

/* the surfaces to draw on ask the browser about their size as soon as they are loaded */
for (const name of ["ResizeObserver", "IntersectionObserver"]) Object.assign(globalThis, { [name]: class { observe() {} unobserve() {} } });
const { Camera, drawScales, pickBar, Texts, View } = await import("../src/ui/space.ts"), { area, trace } = await import("../src/ui/canvas.ts");

const HOME = { yaw: -0.5, pitch: 0.4 }, PAD = { left: 40, right: 20, top: 20, bottom: 30 }, views = Array.from({ length: 60 }, (_, i) => new View({ yaw: i * 0.37 - 4, pitch: 0.08 + (i % 9) * 0.16 }, HOME, 480, 250, PAD, 0.9, 1.5));

describe("the box", () => {
  it("stays in the picture from every side", () => {
    for (const v of views) for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) {
      expect(v.x(x, z)).toBeGreaterThan(PAD.left - 0.5); expect(v.x(x, z)).toBeLessThan(480 - PAD.right + 0.5);
      expect(v.y(x, y, z)).toBeGreaterThan(PAD.top - 0.5); expect(v.y(x, y, z)).toBeLessThan(250 - PAD.bottom + 0.5);
    }
  });
  it("finds the place on the floor again", () => { for (const v of views) { const f = v.floorAt(v.x(0.3, 0.8), v.y(0.3, 0, 0.8))!; expect(f.x).toBeCloseTo(0.3, 6); expect(f.z).toBeCloseTo(0.8, 6); } });
  it("keeps the name of the upright side off what stands in there, also in a narrow card", () => {
    const written: [string, number][] = [], ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? (s: string) => ({ width: s.length * 5.6 }) : k === "getTransform" ? () => ({ a: 1 }) : k === "fillText" ? (s: string, _x: number, y: number) => written.push([s, y]) : () => {}), set: () => true }) as unknown as CanvasRenderingContext2D;
    for (let w = 330; w <= 900; w += 10) {
      const cam = new Camera(() => {}, { yaw: -0.3, pitch: 0.23 }, { yaw: 0, pitch: 0 });
      cam.fit(w, 265);
      const v = new View(cam, cam.home, w, 265, { left: 48, right: 30, top: 18, bottom: 32 }, 1, 1.8), texts = new Texts(ctx, w, 265);
      /* who is who stands in the first line */
      texts.keep(0, 0, w, 16);
      drawScales(texts, v, { x: { title: "context", ticks: [] }, y: { title: "speed", ticks: [{ at: 1, text: "250" }] }, z: { title: "time", ticks: [] } });
      expect(written.findLast(([s]) => s === "speed")![1]).toBeLessThan(v.y(0, 1, 0));
    }
  });
  it("has its walls at the back", () => { for (const v of views) for (const [x, z] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) expect(v.near(v.bx, 0, v.bz)).toBeLessThanOrEqual(v.near(x, 0, z) + 1e-9); });
  it("picks the bar one sees, never one behind it", () => {
    const high = (i: number, j: number) => ((i * 7 + j * 5) % 4 ? ((i * 13 + j * 29) % 10) / 10 : 0);
    let own = 0, all = 0;
    for (const v of views) for (let j = 0; j < 9; j++) for (let i = 0; i < 8; i++) {
      const h = high(i, j);
      if (!h) continue;
      const x = (i + 0.5) / 8, z = (j + 0.5) / 9, p = pickBar(v, 8, 9, high, v.x(x, z), v.y(x, h, z))!;
      all++;
      if (p.i === i && p.j === j) own++; else expect(v.near((p.i + 1 - v.bx) / 8, 0, (p.j + 1 - v.bz) / 9)).toBeGreaterThan(v.near((i + 1 - v.bx) / 8, 0, (j + 1 - v.bz) / 9) - 1e-9);
    }
    expect(own / all).toBeGreaterThan(0.6);
  });
});

describe("the axis of time", () => {
  const MIN = 60_000, day = 1440 * MIN, T0 = new Date(2026, 11, 29).getTime();
  const chats = stretchesOf([[T0 + 600 * MIN, T0 + 601 * MIN], [T0 + 601.5 * MIN, T0 + 610 * MIN], [T0 + 900 * MIN, T0 + 905 * MIN]]);
  it("joins what lies close together", () => { expect(chats).toEqual([[T0 + 600 * MIN, T0 + 610 * MIN], [T0 + 900 * MIN, T0 + 905 * MIN]]); });
  it("leaves out the hours without work", () => {
    const x = workTime(chats, T0, T0 + day);
    expect(x.whole).toBe(false);
    expect(x.cuts.length).toBe(1);
    /* ten minutes and five: two thirds and one */
    expect((x.list[0]!.b - x.list[0]!.a) / (x.list[1]!.b - x.list[1]!.a)).toBeCloseTo(2, 5);
    expect(x.list[1]!.b - x.list[0]!.a).toBeGreaterThan(0.9);
    expect([x.from, x.to]).toEqual([T0 + 600 * MIN, T0 + 905 * MIN]);
  });
  it("never goes back", () => { for (const list of [chats, [[T0, T0 + day * 0.6]] as const, [[T0 + 3 * MIN, T0 + 5 * MIN], [T0 + 500 * MIN, T0 + 1400 * MIN]] as const]) { const x = workTime(list, T0, T0 + day); let was = 0; for (let t = T0; t <= T0 + day; t += MIN) { expect(x.at(t)).toBeGreaterThanOrEqual(was); was = x.at(t); } } });
  it("shows a busy period as it is", () => { const x = workTime([[T0, T0 + day * 0.8]], T0, T0 + day); expect([x.whole, x.from, x.to]).toEqual([true, T0, T0 + day]); expect(x.at(T0 + day / 2)).toBeCloseTo(0.5, 6); });
  it("keeps its numbers apart", () => { for (const apart of [0.05, 0.15, 0.4]) { const l = workTicks(workTime(chats, T0, T0 + day), apart, true).map((q) => q.at).sort((a, b) => a - b); expect(l.length).toBeGreaterThan(0); l.forEach((p, i) => { if (i) expect(p - l[i - 1]!).toBeGreaterThanOrEqual(apart - 1e-9); }); } });
  it("tells both ends, and two moments in between wherever there is room for them", () => {
    /* one run of eleven minutes, and periods from a minute to half an hour, at all kinds of moments */
    for (let k = 0; k < 40; k++) for (const [long, whole] of [[11, false], [1, true], [5, true], [15, true], [30, true]] as const) {
      const from = T0 + 600 * MIN + k * 17_321, to = from + long * MIN, x = whole ? workTime([[from, to]], from, to) : workTime([[from, to]], from - 60 * MIN, to + 15 * MIN), l = workTicks(x, 0.266, whole);
      expect(l[0]!.at).toBeCloseTo(0.98, 5); expect(l[0]!.text === "now").toBe(whole);
      expect(l[1]!.at).toBeCloseTo(0.02, 5);
      expect(l.length).toBeGreaterThanOrEqual(whole ? 4 : 3);
    }
  });
});

describe("the newest of many requests", () => {
  /** Conversations of so many requests each, `side` of them side by side; the last `late` of them in the run after the last break. */
  const story = (sizes: number[], side: number, late: number) => {
    const talk: number[] = [], left = [...sizes];
    let since = 0;
    for (let k = 0; k < sizes.length; k += side) { if (k >= sizes.length - late && !since) since = talk.length; for (let more = true; more;) { more = false; for (let q = k; q < Math.min(sizes.length, k + side); q++) if (left[q]!-- > 0) { talk.push(q); more = true; } } }
    return { talk, since }; };
  const shown = (talk: number[], first: Int32Array) => talk.filter((k, i) => i >= first[k]!).length, whole = (first: Int32Array) => [...first].map((q) => q === 0);

  it("shows every line of a few hundred", () => { for (const n of [26, 50, 60]) { const { talk, since } = story(Array(10).fill(n), 10, 10); expect(whole(fullFrom(talk, 10, since)).every(Boolean)).toBe(true); } });
  it("cuts no conversation of a long run in the middle", () => { const { talk, since } = story(Array(10).fill(85), 10, 10), first = fullFrom(talk, 10, since); expect(talk.length).toBe(850); expect(whole(first).every(Boolean)).toBe(true); });
  it("takes the newest ones, and whole ones", () => {
    for (const many of [70, 150, 300]) {
      const { talk, since } = story(Array(many).fill(15), 3, 9), n = talk.length, first = fullFrom(talk, many, since), full = whole(first);
      expect([...first].every((q) => q === 0 || q === n)).toBe(true);
      expect(full.slice(-9).every(Boolean)).toBe(true);
      /* once one is left out, so are all before it */
      expect(full.lastIndexOf(false)).toBe(full.filter((q) => !q).length - 1);
      expect(shown(talk, first)).toBeLessThanOrEqual(600);
      expect(shown(talk, first)).toBeGreaterThan(100);
    }
  });
  it("loses one conversation at a time, not nine tenths of all", () => { const few = story(Array(40).fill(15), 1, 1), more = story(Array(41).fill(15), 1, 1); expect(shown(few.talk, fullFrom(few.talk, 40, few.since))).toBe(600); expect(shown(more.talk, fullFrom(more.talk, 41, more.since))).toBeGreaterThan(570); });
  it("shows of a chat of weeks what it did since the last break", () => { const talk = Array<number>(3000).fill(0); expect(fullFrom(talk, 1, 2920)[0]).toBe(2920); expect(shown(talk, fullFrom(talk, 1, 100))).toBeLessThanOrEqual(700); });
});

describe("a line", () => {
  /* a value alone, a gap, and two close to each other */
  const c = { t: [0, 10, 20, 20.2], v: [5, NaN, 7, 8] }, same = (q: number) => q;
  const drawn = (f: (ctx: CanvasRenderingContext2D) => void) => { const list: [number, number][] = [], put = (x: number, y: number) => { list.push([x, y]); }; f({ moveTo: put, lineTo: put, closePath() {} } as unknown as CanvasRenderingContext2D); return list; };
  it("is at least a pixel wide between two gaps", () => {
    expect(drawn((ctx) => trace(ctx, c, same, same))).toEqual([[0, 5], [1, 5], [20, 7], [20.2, 8], [21, 8]]);
    const base = drawn((ctx) => area(ctx, c, same, same, 0)).filter(([, y]) => y === 0).map(([x]) => x);
    expect(base).toEqual([1, 0, 21, 20]);
  });
});
