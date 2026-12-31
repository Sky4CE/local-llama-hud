// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { sumOf } from "../src/shared/base.ts";
import { duration, fmtRate, short, whole } from "../src/shared/format.ts";
import { Chat, type Job, Server, size, words } from "../tools/llama.ts";
import { SCENES, Stage } from "../tools/scenes.ts";
import { drawn, show, type Shown } from "./page.ts";
import { type Answering, World } from "./world.ts";

/* The large chart in three sides as a part of the page. Where somebody stands, how high and how deep he is, is read off the picture and held against the requests of the
 * made-up server; what can be done with the chart is done on the flat one too, and has to come to the same. */

const trouble = vi.spyOn(console, "error");
afterEach(() => { vi.unstubAllGlobals(); expect(trouble.mock.calls.splice(0)).toEqual([]); });

/* ── what lies on the canvas ── */
type Spot = readonly [x: number, y: number];
/** Something that was drawn: an area or a box with its corners, a line with its points. "shaded" = in more than one colour. */
interface Mark { what: "area" | "line" | "box"; color: string; alpha: number; wide: number; at: Spot[] }
class Ink {
  /** What a browser would leave out without a word: places and colours that are none. */
  readonly wrong = new Set<string>();
  readonly canvas: Element;
  private times = 0;
  private list: Mark[] = [];
  constructor(canvas: Element) {
    this.canvas = canvas;
    const { context: c } = drawn(canvas), style = (v: unknown) => { if (typeof v !== "string") return "shaded"; if (/NaN|undefined|Infinity/.test(v)) this.wrong.add(v); return v; };
    let path: Spot[][] = [];
    const box = (x: number, y: number, w: number, h: number): Spot[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    const add = (what: Mark["what"], color: string, all: Spot[][]) => { const alpha = typeof c.globalAlpha === "number" ? c.globalAlpha : 1; this.marks.push(...all.map((at) => ({ what, color, alpha, wide: Number(c.lineWidth), at }))); };
    const own: Record<string, (x: number, y: number, w: number, h: number) => void> = {
      beginPath: () => { path = []; }, moveTo: (x, y) => { path.push([[x, y]]); }, lineTo: (x, y) => { path.at(-1)!.push([x, y]); }, arc: (x, y) => { path.push([[x, y]]); },
      rect: (...x) => { path.push(box(...x)); }, roundRect: (...x) => { path.push(box(...x)); }, fillRect: (...x) => { add("box", style(c.fillStyle), [box(...x)]); },
      fill: () => { add("area", style(c.fillStyle), path); }, stroke: () => { add("line", style(c.strokeStyle), path); },
    };
    for (const [name, f] of Object.entries(own)) Object.assign(c, { [name]: (...x: [number, number, number, number]) => { for (const v of x) if (!Number.isFinite(v)) this.wrong.add(`${name}(${x.join(", ")})`); f(...x); } });
  }
  /** How often it was drawn. */
  get pictures(): number { return drawn(this.canvas).calls.get("clearRect") ?? 0; }
  /** What was drawn since it was last wiped. */
  get marks(): Mark[] { if (this.pictures !== this.times) { this.times = this.pictures; this.list = []; } return this.list; }
}
const inside = (at: readonly Spot[], x: number, y: number): boolean => at.reduce((n, [a, b], i) => { const [c, d] = at.at(i - 1)!; return (b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b) ? n + 1 : n; }, 0) % 2 === 1;
/** How far a colour is from that of the panel: what steps back comes closer to it. */
const far = (c: string): number => Math.hypot(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) - parseInt(PANEL.slice(i, i + 2), 16)));
/** Where something lies that is only moved: "translate(12.0px,0.0px)". */
const placed = (n: HTMLElement): [x: number, y: number] => [...n.style.transform.matchAll(/-?[\d.]+(?=px)/g)].map(Number) as [number, number];
const px = (text: string): number => parseFloat(text);

/* ── somebody in front of the page ── */
const STAGE = ".stage-window", LOOK = "local-llama-hud-stage-3d", TOP = 9, PANEL = "#111821", TEXT = "#e8edf4", STILL = { "local-llama-hud-effects": "off", "local-llama-hud-period": "60" }, FLAT = { ...STILL, [LOOK]: "off" }, SOLID = { ...STILL, [LOOK]: "on" };
/** The front of somebody who writes: from when to when, how high, how deep, how far he leans to the side, and the colour of that side. A plate is one that is read. */
interface Front { left: number; right: number; high: number; deep: number; lean: number; side: string }
interface Strip { name: string; top: number; base: number; fronts: Front[]; plates: Front[]; marks: Mark[] }
class Visit {
  readonly ink: Ink;
  readonly world: World;
  readonly server: Server;
  readonly page: Shown;
  constructor(world: World, server: Server, page: Shown) { this.world = world; this.server = server; this.page = page; this.ink = new Ink(page.$(STAGE + " canvas")); }
  get frame() { return this.page.hud.state.frame!; }
  /** Where a moment of the server's own time lies. Nothing glides where the effects are off, and 28 pixels at the right edge are kept free. */
  x(ms: number): number { return (this.server.began + ms - this.frame.from) / (this.frame.to - this.frame.from) * 972; }
  /** The numbers at the left edge: how far down on the screen a speed lies. */
  y(tps: number): number { const [a, b] = this.page.$$(".scale span").filter((n) => /^\d+$/.test(n.textContent) && !n.style.color).map((n) => [Number(n.textContent), px(n.style.top) + 8] as const) as [Spot, Spot]; return a[1] + (tps - a[0]) * (b[1] - a[1]) / (b[0] - a[0]); }
  get names(): HTMLElement[] { return this.page.$$(".lane-name"); }
  /** Everybody on the ground, from the far one to the near one. */
  get strips(): Strip[] {
    const { marks } = this.ink;
    /* the averages of the wall and the pauses are drawn before all of them */
    let begin = marks.findLastIndex((m) => m.what === "line" && (m.wide === 1.25 || /^rgba\((88,166,255|224,108,159),0.5/.test(m.color))) + 1;
    return this.names.toSorted((a, b) => px(a.style.top) - px(b.style.top)).map(({ textContent: name, style }) => {
      const top = px(style.top), base = top + px(style.height) - 2, on = (p: Spot) => Math.abs(p[1] - base) < 0.01, front = (m: Mark) => m.what === "area" && m.color === "shaded" && on(m.at[0]!) && on(m.at.at(-1)!);
      const last = marks.findLastIndex(front), end = last < 0 ? begin : last + 1 + marks.slice(last + 1).findIndex((m) => m.what === "area"), own = marks.slice(begin, end);
      begin = end;
      const all = own.filter(front).map(({ at }): Front => {
        const left = at[0]![0], right = at.at(-1)![0], side = own.find((m) => m.what === "area" && m.color !== "shaded" && m.at.length === 4 && on(m.at[0]!) && m.at[1]![0] === m.at[0]![0] && m.at[0]![0] === (m.at[3]![0] < m.at[0]![0] ? left : right));
        return { left, right, high: base - Math.min(...at.map((p) => p[1])), deep: side ? base - side.at[3]![1] : 0, lean: side ? side.at[3]![0] - side.at[0]![0] : 0, side: side?.color ?? "" };
      });
      return { name, top, base, fronts: all.filter((q) => q.high > 4), plates: all.filter((q) => q.high <= 4), marks: own };
    });
  }
  /** Everything that goes all the way from the left to the right: the strips, and lines that are one pixel high. */
  get bands(): { top: number; high: number }[] { return this.ink.marks.filter((m) => m.what === "box" && m.at[1]![0] - m.at[0]![0] === 1000).map(({ at: [a, , c] }) => ({ top: a![1], high: c![1] - a![1] })); }
  /** Where the strip begins that ends at somebody's feet. */
  painted(base: number): number { return this.bands.find((q) => q.high > 1 && Math.abs(q.top + q.high - base) < 0.01)!.top; }
  strip(name: string): Strip { return this.strips.find((q) => q.name === name)!; }
  /** Where a request of the server stands in the picture. */
  front(j: Job): Front & Strip { const strip = this.strip(NAMES[j.who!.name]!), one = strip.fronts.find((q) => Math.abs(q.left - this.x(j.turn)) < 2); if (!one) throw new Error(`task ${j.task} does not stand there`); return { ...strip, ...one }; }
  move(x: number, y: number): void { this.page.point(STAGE, "pointermove", x, y); }
  async press(...keys: string[]): Promise<void> { for (const k of keys) { this.page.press(k); await this.world.pass(0.1); } }
  async click(x: number, y: number): Promise<void> { for (const type of ["pointermove", "pointerdown", "pointerup"]) this.page.point(STAGE, type, x, y); await this.world.pass(0.2); }
  /** Pulls something with the mouse; `alt` = with that key. */
  async drag(from: Spot, to: Spot, altKey = false): Promise<void> { this.page.point(STAGE, "pointerdown", ...from, { altKey }); this.page.point(STAGE, "pointermove", (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { altKey }); this.page.point(STAGE, "pointermove", ...to, { altKey }); this.page.point(STAGE, "pointerup", ...to, { altKey }); await this.world.pass(0.5); }
  async twice(x: number, y: number): Promise<void> { for (const type of ["pointerdown", "pointerup", "pointerdown", "pointerup"]) this.page.point(STAGE, type, x, y); this.page.$(STAGE).dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); await this.world.pass(0.5); }
  /** Tells whether the page behind the chart would have been scrolled by it. */
  turn(x: number, more: Partial<WheelEvent>): boolean { return this.page.$(STAGE).dispatchEvent(Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, clientX: x, clientY: 60, ...more })); }
  /** The other look, and until everybody has risen or sunk. */
  async cube(): Promise<void> { this.page.click(".cube"); await this.world.pass(1); }
  /** The note at the pointer, line by line; [] = there is none. */
  get note(): string[] {
    const [tip] = this.page.$$(".tip"), said = [...tip?.querySelectorAll(".tip-grid > *") ?? []].map((n) => n.textContent), foot = tip?.querySelector(".tip-foot");
    return !tip || tip.hidden ? [] : [tip.querySelector(".tip-title")!.textContent, ...Array.from({ length: said.length / 4 }, (_, i) => said.slice(i * 4 + 1, i * 4 + 4).filter(Boolean).join(" ")), ...(foot ? [foot.textContent] : [])];
  }
  /** What is set at the pointer onto everybody who is at work at that moment: where, in which colour, and what is said there. */
  get tops(): { at: Spot; color: string; text: string }[] { return this.page.$$(".spot.top").filter((n) => !n.hidden).map((n) => ({ at: placed(n), color: n.style.background, text: n.textContent })); }
}
/** Somebody opens the page, after `before` has happened. */
async function open(before: (s: Server) => Promise<unknown>, store: Record<string, string> = SOLID, server?: (w: World) => Server & Answering): Promise<Visit> {
  const world = new World(), s = server?.(world) ?? new Server(world);
  world.server = s;
  await world.play(() => before(s), 1e10);
  const v = new Visit(world, s, await show(world, { search: "?server=http://server", store }));
  await world.pass(4);
  return v;
}
/** The next request of a chat, that is written with so many tokens a second. */
function say(s: Server, chat: Chat, tps: number, gen: number, more = 0, rest = 1.5): Promise<boolean> { const done = chat.say(gen, more, rest); s.jobs.at(-1)!.genMs = gen / tps * 1000; return done; }
/** A chat and its three agents: one has much more text than the others, and another one writes much faster. */
const NAMES: Record<string, string> = { main: "Main", A: "Agent 1", B: "Agent 2", C: "Agent 3" };
const crew = async (s: Server): Promise<void> => {
  const main = new Chat(s, "main", words(9000)), agents = ([["A", 20_000, 90], ["B", 60_000, 150], ["C", 6000, 60]] as const).map(([name, n, tps]) => ({ tps, chat: new Chat(s, name, words(n), 500, main) }));
  await say(s, main, 200, 1000, 0, 1);
  await Promise.all(agents.map(async ({ tps, chat }, i) => { await s.clock.sleep(i * 0.6); for (let k = 0; k < 3; k++) await say(s, chat, tps + k * 10, tps * (4 + k), k ? 1500 : 0); }));
  await say(s, main, 180, 1200, 5000);
};
/** One agent is summed up while the other one writes all the time. */
const summed = async (s: Server): Promise<Chat> => {
  const main = new Chat(s, "main", words(26_000)), a = new Chat(s, "A", words(8200), 500, main), b = new Chat(s, "B", words(8200), 900, main);
  await main.say(300);
  await main.say(500, 1500);
  await Promise.all([(async () => { await a.say(250); await a.work(7, 250, 5000); await a.say(250, 5000, 0.1); await a.compact(20_000, 3000, 6000); await a.work(4, 400, 2000); })(), (async () => { await s.clock.sleep(1.6); await b.say(250); await b.work(24, 500, 1000); })()]);
  await main.say(600, 1500);
  return main;
};
/** What is in the context after an answer: its last token is not. */
const contextOf = (j: Job): number => size(j.text) + j.gen - 1;
const speedOf = (j: Job): number => j.gen / j.genMs * 1000;
const secondsOf = (j: Job): number => (j.readMs + j.genMs) / 1000;
/** What a row of the table of requests says of its answer. */
const written = (row: HTMLElement): string => row.children[[...row.closest("table")!.querySelectorAll("th")].findIndex((n) => n.textContent === "Written")]!.textContent;
/** "20k" */
const tokens = (text: string): number => px(text) * (text.endsWith("k") ? 1000 : 1);

describe("everybody on his strip", () => {
  it("stands where his time is, as high as he writes fast by the scale of the wall, and as deep as his text is long", async () => {
    const v = await open(crew), { jobs } = v.server, most = Math.max(...jobs.map(contextOf)), deepest = Math.max(...jobs.map((j) => v.front(j).deep)), wall = (tps: number) => v.y(0) - v.y(tps);
    expect([jobs.length, v.names.map((n) => n.textContent), v.strips.map((q) => q.fronts.length)]).toEqual([11, Object.values(NAMES), [2, 3, 3, 3]]);
    expect(deepest).toBeGreaterThan(20);
    for (const j of jobs) {
      const { left, right, high, deep, plates } = v.front(j), plate = plates.find((q) => Math.abs(q.right - left) < 0.5)!;
      expect([Math.abs(left - v.x(j.turn)) < 1, Math.abs(right - v.x(j.to)) < 1, Math.abs(plate.left - v.x(j.from)) < 1, Math.abs(high - wall(speedOf(j))) < 1.5, Math.abs(deep - deepest * contextOf(j) / most) < 0.6], `task ${j.task}`).toEqual([true, true, true, true, true]);
    }
    /* how fast somebody reads has another scale: all plates are equally low */
    expect(new Set(v.strips.flatMap((q) => q.plates.map((p) => p.high.toFixed(2)))).size).toBe(1);
  });
  it("in three sides nobody is wider to the side than he is to the front, and nobody stands on the strip of another one", async () => {
    const v = await open(crew), { strips } = v;
    for (const [i, { base, fronts }] of strips.entries()) {
      const top = v.painted(base);
      expect(base - top).toBeGreaterThan(20);
      if (i) expect(top).toBeGreaterThan(strips[i - 1]!.base);
      for (const f of fronts) { expect(f.lean).toBeGreaterThan(0); expect(f.lean).toBeLessThan(f.right - f.left); expect(f.deep).toBeLessThan(base - top + 1.5); }
    }
  });
  it.each([60, 300, 900, 604_800])("nobody leans further than half of what three in four fronts are wide, for that would look like time, but so far that one sees it (%i seconds)", async (period) => {
    const v = await open(crew, { ...SOLID, "local-llama-hud-period": String(period) }), fronts = v.strips.flatMap((q) => q.fronts), wide = fronts.map((f) => f.right - f.left).sort((a, b) => a - b), most = Math.max(...fronts.map((f) => f.lean));
    /* 2.5 pixels at least and 11 at most */
    expect(most).toBeLessThan(Math.min(11, Math.max(2.5, wide[wide.length >> 2]! / 2)) + 0.05);
    expect(most).toBeGreaterThan(2.2);
  });
  it("what runs is bright, what is over a little darker, and a summary darker still", async () => {
    const v = await open(async (s) => { void (await summed(s)).say(9000, 1500); }, { ...SOLID, "local-llama-hud-period": "300" });
    /* how much is left of the colour of everybody, on the side of his front */
    const left = (name: string, i: number) => far(v.strip(name).fronts.at(i)!.side) / far(v.names.find((n) => n.textContent === name)!.querySelector<HTMLElement>(".dot")!.style.background), runs = left("Main", -1);
    expect([left("Main", 0), left("Agent 1", -1), left("Summary", 0)].map((q) => q / runs)).toEqual([expect.closeTo(0.8, 1), expect.closeTo(0.8, 1), expect.closeTo(0.55, 1)]);
  });
  it("a summary stands at the back, before the wall: it runs beside the agents and must not hide them", async () => {
    const v = await open(summed, { ...SOLID, "local-llama-hud-period": "300" }), flat = v.frame.lanes.map((l) => l.who.name), places = v.names.map((n) => [n.textContent, px(n.style.top)] as const).toSorted((p, q) => p[1] - q[1]).map(([name]) => name);
    expect([flat, places]).toEqual([["Main", "Agent 1", "Agent 2", "Summary"], ["Summary", "Main", "Agent 1", "Agent 2"]]);
    /* where an agent stands before it, it is the agent that the pointer finds */
    const of = (name: string) => { const at = v.names.find((n) => n.textContent === name)!; return px(at.style.top) + px(at.style.height); };
    expect([of("Summary") < of("Main"), of("Main") < of("Agent 1"), of("Agent 1") < of("Agent 2")]).toEqual([true, true, true]);
    const job = v.server.jobs.find((j) => j.who!.name.startsWith("summary"))!, other = v.server.jobs.find((j) => j.who!.name === "B" && j.turn < job.to && j.to > job.turn)!, at = (Math.max(job.turn, other.turn) + Math.min(job.to, other.to)) / 2;
    v.move(v.x(at), of("Agent 2") - 6);
    expect(v.note[0]).toMatch(/^Agent 2/);
    v.move(v.x(at), of("Summary") - 6);
    expect(v.note[0]).toMatch(/^Summary/);
    expect([...v.ink.wrong]).toEqual([]);
  });
  /** What the legend says of the lines is held against those that are drawn. Tells what it says. */
  function legend(v: Visit): string {
    const { jobs } = v.server, [, speed = "", text = ""] = /height = speed, ([\d.]+k?) a line.*depth = context, ([\d.]+k?) a line/.exec(v.page.text(".lane-key")) ?? [];
    expect([speed, text], v.page.text(".lane-key")).not.toContain("");
    const deepest = Math.max(...jobs.map((j) => v.front(j).deep)), most = Math.max(...jobs.map(contextOf));
    for (const j of jobs) {
      const { left, right, high, deep, lean, base, marks } = v.front(j), within = (m: Mark) => m.at[0]![0] >= left - 0.01 && m.at.at(-1)![0] <= right + 0.01;
      /* how high the lines on the front lie, and how far behind it those on the top */
      const across = [...new Set(marks.filter((m) => m.what === "line" && m.color === PANEL && m.wide === 1 && within(m)).map((m) => m.at[0]![1]))].sort((a, b) => b - a), step = tokens(speed);
      expect(across.length, `speed ${speedOf(j)}`).toBe(Math.ceil(speedOf(j) / step - 0.02) - 1);
      across.forEach((y, k) => { expect(Math.abs(base - y - (v.y(0) - v.y(step * (k + 1))))).toBeLessThan(1.6); });
      const along = marks.filter((m) => m.what === "line" && m.wide === 0.8 && m.color !== PANEL && m.color !== TEXT).map((m) => ({ x: m.at[0]![0], u: base - high - m.at[0]![1] })).filter(({ x, u }) => u > 0.5 && u < deep + 0.5 && Math.abs(x - left - u * lean / deep) < 0.5), tall = tokens(text);
      expect(along.length, `context ${contextOf(j)}`).toBe(Math.ceil(contextOf(j) / tall) - 1);
      along.forEach(({ u }, k) => { expect(Math.abs(u - deepest * tall * (k + 1) / most)).toBeLessThan(0.8); });
    }
    return speed + "/" + text;
  }
  it("the legend says what a line stands for: so many tok/s across the fronts, so many tokens along the tops", async () => {
    const v = await open(crew), said = new Set([legend(v)]);
    /* seen from lower down there is less room for the one, and from higher up for the other. On a paused page no new picture comes to help */
    await v.press(" ");
    for (const by of [-300, 600]) { await v.drag([500, 400], [500, 400 + by], true); said.add(legend(v)); }
    expect(said.size).toBeGreaterThan(1);
    await v.press("f");
    await v.twice(500, 60);
    expect(legend(v)).toMatch(/\d/);
  });
  it("and in the corner of the chart too, for windows in which the key has no room", async () => {
    const v = await open(crew), small = () => v.page.$$(".lane-key.small").map((n) => [...n.children].map((q) => q.textContent)), [, , ...more] = [...v.page.$(".lane-key").children].map((q) => q.textContent), said = v.page.text(".lane-key");
    expect(small()).toEqual([[expect.stringMatching(/^height = speed, \d+ a line$/), expect.stringMatching(/^depth = context, \d+k a line$/)]]);
    for (const line of small()[0]!) expect(said).toContain(line);
    expect(more.length).toBeGreaterThan(0);
    await v.cube();
    expect(small()).toEqual([]);
  });
  it("in that corner it leaves room for the numbers of the pins, and for what is said of a stretch that is pointed at elsewhere", async () => {
    const v = await open(crew), { page, world } = v, small = () => { const { hidden, style } = page.$(".lane-key.small"); return [hidden, px(style.top) || 0]; };
    await v.press(" ");
    expect(small()).toEqual([false, 0]);
    await v.click(900, 60);
    /* the number of a pin is twelve pixels high */
    expect(small()).toEqual([false, 13]);
    page.point(STAGE, "pointerleave", 0, 0);
    page.point(page.$$(".requests tr.row")[2]!, "pointerover", 0, 0);
    await world.pass(0.4);
    expect(small()[0]).toBe(true);
    page.point(".requests tbody", "pointerleave", 0, 0);
    await world.pass(0.4);
    expect(small()).toEqual([false, 13]);
    /* what is pointed at in the chart itself has a note of its own */
    const f = v.front(v.server.jobs[2]!);
    v.move((f.left + f.right) / 2, f.base - 4);
    await world.pass(0.4);
    expect([!!page.hud.hover.span, small()[0]]).toEqual([true, false]);
    await v.click(900, 60);
    expect(small()).toEqual([false, 0]);
  });
  it("also where a line stands for a fraction of a token", async () => {
    expect(legend(await open((s) => say(s, new Chat(s, "main", words(9000)), 11, 220)))).toMatch(/^2\.5\//);
  });
  it("and says it at once when the look is chosen on a paused page", async () => {
    const v = await open(crew, FLAT);
    await v.press(" ");
    await v.cube();
    expect(legend(v)).toMatch(/\d+\/\d+/);
  });
  it("and is right when the chart comes back into the window, though another time was chosen meanwhile", async () => {
    const v = await open(crew), canvas = STAGE + " canvas";
    /* only the last answer, and that is not as fast as the first one. On a paused page no new picture comes to help */
    await v.press(" ");
    await v.drag([v.x(v.server.jobs.at(-1)!.turn) - 5, 60], [960, 60]);
    const before = v.page.text(".lane-key");
    v.page.near(canvas, false);
    await v.press("Escape", "Escape");
    await v.world.pass(1);
    v.page.near(canvas, true);
    await v.world.pass(0.1);
    legend(v);
    expect(v.page.text(".lane-key")).not.toBe(before);
  });
  it("over days there is a block for every step of the line: as high as he was on average in it, and as deep as his largest text", async () => {
    const v = await open(async (s) => {
      for (const [n, tps, more] of [[1, 100, 0], [2, 200, 40_000], [3, 50, 10_000]] as const) {
        const one = new Chat(s, "one " + n, words(9000)), two = new Chat(s, "two " + n, words(20_000 + more));
        await say(s, one, tps, tps * 60);
        await Promise.all([say(s, one, tps, tps * 60, 900), say(s, two, tps / 2, tps * 30)]);
        await s.clock.sleep(86_400);
      }
    }, { ...SOLID, "local-llama-hud-period": "604800" }), { jobs } = v.server;
    expect([v.frame.long, v.names.length > 1]).toEqual([true, true]);
    const blocks = v.strips.flatMap((q) => q.fronts.map((f) => ({ ...q, ...f })));
    expect(blocks.length).toBe(6);
    for (const b of blocks) {
      const own = jobs.filter((j) => v.x(j.turn) < b.right && v.x(j.to) > b.left), [many, few] = [own.filter((j) => j.who!.name.startsWith("one")), own.filter((j) => j.who!.name.startsWith("two"))] as [Job[], Job[]], is = [many, few].find((q) => Math.abs(v.y(0) - v.y(speedOf(q[0]!)) - b.high) < 1.5)!;
      expect(is.length).toBeGreaterThan(0);
      /* it tells of all that share it, also right at one of them: which one that is would be chance */
      v.move((b.left + b.right) / 2, b.base - b.high + 2);
      expect(v.note).toEqual(expect.arrayContaining([`${b.name} ${fmtRate(speedOf(is[0]!))} tok/s`, `its context ${short(Math.max(...is.map(contextOf)))} at most`]));
      expect(v.note).not.toContain("Click for details");
    }
  });
  it("and whoever is still at work has his block already", async () => {
    const v = await open(async (s) => { void new Chat(s, "main", words(9000)).say(60_000); await s.clock.sleep(60); }, { ...SOLID, "local-llama-hud-period": "604800" });
    /* a picture of days comes only twice a minute */
    await v.world.pass(35);
    const [{ fronts }] = v.strips as [Strip], [f] = fronts;
    expect([v.frame.long, v.frame.refs.map((r) => r.on), fronts.length, Math.abs(f!.high - v.y(0) + v.y(200)) < 1.5]).toEqual([true, [true], 1, true]);
  });
  it("more requests than can be told apart are still as fast and as large as they were", async () => {
    const world = new World(), rows = [100, 50].flatMap((tps, who) => Array.from({ length: 2100 }, (_, i) => { const t = world.now - 60_000 - i * 230_000 - who * 60_000; return { t, n: 1, gen: tps * 20, tps, read: 500, readSec: 0.5, cached: 1000, draft: 0, acc: 0, ctx: who ? 12_000 : 48_000, nCtx: 200_000, task: null, slot: who, conv: who ? world.now - 2e9 : world.now - 1e9 }; }));
    world.stores.set("requests", new Map(rows.map((value) => [`http://server||/${value.t}`, { key: ["http://server||", value.t] as [string, number], value }])));
    const server = new Server(world);
    world.server = server;
    const v = new Visit(world, server, await show(world, { search: "?server=http://server", store: { ...SOLID, "local-llama-hud-period": "604800" } }));
    await world.pass(4);
    expect(v.frame.lanes.every((l) => l.blocks && !l.pace.length)).toBe(true);
    const { strips } = v;
    expect([v.frame.lanes.length, strips.every((q) => q.fronts.length > 20)]).toEqual([2, true]);
    const said = strips.map((q) => { const f = q.fronts[5]!; expect(q.fronts.every((p) => Math.abs(p.high - f.high) < 0.5 && Math.abs(p.deep - f.deep) < 0.5)).toBe(true); v.move((f.left + f.right) / 2, q.base - f.high + 2); return v.note.filter((line) => line.startsWith(q.name) || line.startsWith("its context")).map((line) => line.replace(q.name + " ", "")); });
    expect(said.sort((a, b) => px(a[0]!) - px(b[0]!))).toEqual([["50 tok/s", "its context 12k at most"], ["100 tok/s", "its context 48k at most"]]);
    const [low, high] = strips.map((q) => q.fronts[5]!).sort((a, b) => a.high - b.high) as [Front, Front];
    expect([(high.high / low.high).toFixed(1), (high.deep / low.deep).toFixed(1)]).toEqual(["2.0", "4.0"]);
    expect([...v.ink.wrong]).toEqual([]);
  });
});

describe("what is seen of it", () => {
  it.each([["the flat one", FLAT], ["the one in three sides", SOLID]])("is not only drawn but seen, in %s: what has no opacity is drawn without a word", async (_name, store) => {
    const v = await open(crew, store), { marks } = v.ink, seen = marks.filter((m) => m.what === "area" && m.alpha === 1), read = marks.filter((m) => m.what === "area" && m.color === "rgba(224,108,159,0.55)");
    expect([read.length > 0, read.every((m) => m.alpha === 1)]).toEqual([true, true]);
    if (store === SOLID) return;
    for (const j of v.server.jobs) {
      /* in his lane while he writes, and as a point on the wall at his end */
      const { style } = v.names.find((n) => n.textContent === NAMES[j.who!.name])!, x = v.x((j.turn + j.to) / 2), y = px(style.top) + px(style.height) - 4;
      expect([seen.some((m) => inside(m.at, x, y)), seen.some((m) => m.at.length === 1 && Math.abs(m.at[0]![0] - v.x(j.to)) < 1)], `task ${j.task}`).toEqual([true, true]);
    }
  });
  it("the line of all goes over the bodies: whoever writes alone is as high as it and would hide it", async () => {
    const { ink: { marks }, strips } = await open(crew), last = marks.findLastIndex((m) => m.what === "area" && strips.some((q) => q.marks.includes(m)));
    /* from the first moment at which somebody wrote to the last one */
    const over = marks.slice(last + 1).filter((m) => m.what === "line" && m.color.startsWith("rgba(88,166,255,")).flatMap((m) => m.at.map(([x]) => x)), fronts = strips.flatMap((q) => q.fronts);
    expect([Math.abs(Math.min(...over) - Math.min(...fronts.map((f) => f.left))) < 6, Math.abs(Math.max(...over) - Math.max(...fronts.map((f) => f.right))) < 6]).toEqual([true, true]);
  });
  it("a text that nobody works at lies on the strip of whoever it belongs to, as deep as he was at last", async () => {
    const v = await open(crew), last = v.server.jobs.at(-1)!, { base, deep } = v.front(last), x = v.x(last.to + 1500), on = v.ink.marks.filter((m) => m.what === "area" && m.color.endsWith(",0.13)") && inside(m.at, x, base - 1));
    expect(on.length).toBe(1);
    expect(Math.abs(base - Math.min(...on[0]!.at.filter(([p]) => Math.abs(p - x) < 3).map(([, y]) => y)) - deep)).toBeLessThan(1.5);
  });
  it("the context below lies in the order of the lanes, whoever is in which slot, and its edge warms up as the room runs out, as on the flat stage", async () => {
    /* a small request has the first slot when the first chat comes, so the second chat gets that one. Together they fill 60,000 of 66,000 tokens */
    const two = async (s: Server) => { const small = s.ask(null, words(300), 300); await s.clock.sleep(0.5); const first = say(s, new Chat(s, "one", words(18_000)), 100, 3000); await small; await s.clock.sleep(0.5); await Promise.all([first, say(s, new Chat(s, "two", words(38_000)), 100, 1200)]); };
    const seen = async (store: Record<string, string>) => {
      const v = await open(two, store, (w) => new Server(w, { slots: 2, context: 66_000 })), [one, other] = v.server.jobs.filter((j) => j.who) as [Job, Job], x = v.x((other.turn + other.to) / 2), top = px(v.page.$(".ctx-now").style.top), { marks } = v.ink, order: string[] = [];
      expect([one.slot.id, other.slot.id, v.frame.lanes.length]).toEqual([1, 0, 2]);
      /* from the ground up, at a moment at which both are at work */
      for (let y = top + 70; y > top; y--) { const color = marks.findLast((m) => m.what === "area" && inside(m.at, x, y))?.color; if (color && color !== order.at(-1)) order.push(color); }
      return { order, warm: marks.filter((m) => m.what === "box" && m.at[0]![1] > top - 1 && Math.abs(m.at[2]![1] - m.at[0]![1] - 2) < 0.01).map((m) => m.color) };
    }, flat = await seen(FLAT), solid = await seen(SOLID);
    expect([flat.order.length, solid.order]).toEqual([2, flat.order.toReversed()]);
    expect([flat.warm.length > 20, solid.warm]).toEqual([true, flat.warm]);
  });
  it("those who wait for a slot stand before everybody, where nobody hides them", async () => {
    const v = await open(async () => {}, SOLID, (w) => new Server(w, { slots: 1 }));
    void Promise.all([1, 2, 3].map((k) => new Chat(v.server, "chat " + k, words(9000)).say(1600)));
    await v.world.pass(12);
    const marks = v.ink.marks.filter((m) => m.what === "box" && m.color === "#e0a03a" && Math.abs(m.at[2]![1] - m.at[0]![1] - 3) < 0.01 && m.at[0]![1] < px(v.page.$(".ctx-now").style.top));
    expect([marks.length > 0, marks.every((m) => m.at[0]![1] > Math.max(...v.strips.map((q) => q.base)))]).toEqual([true, true]);
  });
});

describe("the wall", () => {
  it("stays where it is, with its numbers, whoever comes and goes", async () => {
    const v = await open(async () => {}, FLAT), { world, server } = v, seen = new Set<number>(), count = new Set<number>();
    void crew(server);
    for (let s = 0; s < 40; s++) {
      await world.pass(1);
      const flat = v.y(0);
      if (s % 8 === 7) { await v.cube(); expect(Math.abs(v.y(0) - flat)).toBeLessThanOrEqual(1); await v.cube(); }
      seen.add(flat);
    }
    await v.cube();
    for (let s = 0; s < 60; s++) { await world.pass(1); seen.add(v.y(0)); count.add(v.names.length); }
    expect(Math.max(...seen) - Math.min(...seen)).toBeLessThanOrEqual(1);
    expect(count.size).toBeGreaterThan(0);
  });
  it.each([["to the side", 530, 100], ["a little more from above", 500, 110], ["from as far down as it goes", 500, -200]] as const)("also turned by hand, %s", async (_how, x, y) => {
    const v = await open(async (s) => { await say(s, new Chat(s, "main", words(9000)), 200, 600); }), { world, server } = v, seen = new Set<number>(), count = new Set<number>(), watch = async (seconds: number) => { for (let k = 0; k < seconds; k++) { await world.pass(1); seen.add(v.y(0)); count.add(v.names.length); } };
    await v.drag([500, 100], [x, y], true);
    const own = v.y(0);
    for (let round = 0; round < 2; round++) { void crew(server); await watch(100); }
    for (const key of ["f", "f"]) { await v.press(key); await world.pass(1); }
    seen.add(v.y(0));
    expect([[...seen], Math.min(...count), Math.max(...count) > 3]).toEqual([[own], 1, true]);
  });
  it("and what was read lie where nobody stands before them, with one lane and with nine", async () => {
    for (const many of [1, 9]) {
      const v = await open(async (s) => { await Promise.all(Array.from({ length: many }, (_, i) => say(s, new Chat(s, "one " + i, words(9000 + i * 1000)), 60, 600))); }, SOLID, (w) => new Server(w, { slots: 9, context: 400_000 })), pink = v.ink.marks.filter((m) => m.what === "area" && m.color === "rgba(224,108,159,0.55)"), feet = Math.max(...v.strips.map((q) => q.base));
      expect([v.names.length, pink.length > 0]).toEqual([many, true]);
      for (const { at } of pink) for (const [, y] of at) expect(y).toBeGreaterThan(feet + 3);
      /* and it hangs right above the context */
      expect(Math.min(...pink.flatMap((m) => m.at.map((p) => p[1]))) - feet).toBeLessThan(16);
    }
  });
});

describe("the button", () => {
  const pressed = (v: Visit) => v.page.$(".cube").getAttribute("aria-pressed"), places = (v: Visit) => [...v.names, ...v.page.$$(".lane-row"), v.page.$(".ctx-now"), v.page.$(".now-speed.read")].map((n) => n.style.top + "/" + n.style.height);
  it("is pressed at first: everybody stands there until somebody chooses otherwise", async () => {
    const v = await open(crew, STILL);
    expect([pressed(v), v.strips.map((q) => q.fronts.length > 1), v.world.local.get(LOOK)]).toEqual(["true", [true, true, true, true], undefined]);
  });
  it("turns it on and off, everything goes back to where it was, and the next visit begins with what was chosen", async () => {
    const v = await open(crew, FLAT), flat = places(v), kept = () => v.world.local.get(LOOK), high = v.page.$(".stage-body").style.height;
    expect([pressed(v), v.strips.some((q) => q.fronts.length)]).toEqual(["false", false]);
    await v.cube();
    const solid = places(v);
    expect([pressed(v), v.strips.every((q) => q.fronts.length > 1), kept(), v.page.$(".stage-body").style.height]).toEqual(["true", true, "on", high]);
    expect(solid).not.toEqual(flat);
    const again = await open(crew, { ...STILL, [LOOK]: kept()! });
    expect([pressed(again), places(again), again.strips.map((q) => q.fronts.length)]).toEqual(["true", solid, v.strips.map((q) => q.fronts.length)]);
    await again.cube();
    expect([pressed(again), places(again), again.world.local.get(LOOK), again.strips.some((q) => q.fronts.length)]).toEqual(["false", flat, "off", false]);
    expect(pressed(await open(crew, { ...STILL, [LOOK]: again.world.local.get(LOOK)! }))).toBe("false");
  });
  it("with the effects they rise out of the ground, and who changes his mind halfway is back where he was", async () => {
    const v = await open(crew, { ...FLAT, "local-llama-hud-effects": "on" }), { page, world } = v, high = () => px(v.names[0]!.style.top), flat = places(v), from = high(), way: number[] = [];
    page.click(".cube");
    for (let k = 0; k < 8; k++) { await world.pass(0.1); way.push(high()); }
    expect(new Set(way).size).toBeGreaterThan(4);
    expect(way).toEqual(way.toSorted((a, b) => (way.at(-1)! < from ? b - a : a - b)));
    page.click(".cube");
    await world.pass(0.25);
    page.click(".cube");
    await world.pass(0.2);
    page.click(".cube");
    await world.pass(1);
    expect([pressed(v), places(v), v.strips.some((q) => q.fronts.length), v.world.local.get(LOOK)]).toEqual(["false", flat, false, "off"]);
  });
  it("while they rise the lanes are drawn whenever their names are moved: else these would tremble", async () => {
    const v = await open(crew, { ...FLAT, "local-llama-hud-effects": "on" }), { page, world } = v, look = () => [v.names.at(-1)!.style.top, v.ink.pictures] as const, late: string[] = [];
    let moved = 0;
    page.click(".cube");
    /* one picture of the screen after the other */
    for (let k = 0; k < 45; k++) { const [top, pictures] = look(); await world.pass(0.016); const now = look(); if (now[0] === top) continue; moved++; if (now[1] === pictures) late.push(now[0]); }
    expect([moved > 15, late]).toEqual([true, []]);
  });
});

describe("who changes his mind while they sink", () => {
  it("has them standing again", async () => {
    const v = await open(crew, { ...SOLID, "local-llama-hud-effects": "on" }), { page, world } = v, state = () => [page.$(".cube").getAttribute("aria-pressed"), v.strips.every((q) => q.fronts.length > 1), v.world.local.get(LOOK), v.names.map((n) => n.style.top)], before = state();
    page.click(".cube");
    await world.pass(0.15);
    page.click(".cube");
    await world.pass(1);
    expect(state()).toEqual([before[0], before[1], "on", before[3]]);
  });
});

describe("names, figures of now and strips", () => {
  /** What belongs to one lane stands at one height, whoever has drawn it. */
  function level(v: Visit): void {
    const { page, bands } = v, rows = page.$$(".lane-row"), high = px(page.$(".stage-body").style.height), solid = page.$(".cube").getAttribute("aria-pressed") === "true";
    expect(rows.length).toBe(v.names.length);
    v.names.forEach((n, i) => {
      const top = px(n.style.top), tall = px(n.style.height);
      expect([px(rows[i]!.style.top), px(rows[i]!.style.height)]).toEqual([top, tall]);
      /* and the strip that is painted for it: in three sides they are level with those who stand on it */
      expect(bands.some((q) => q.high > 1 && Math.abs(q.top + q.high - top - tall + 2) < 0.01 && (solid ? q.top < top + 1.01 : Math.abs(q.top - top - 1) < 0.01)), n.textContent).toBe(true);
    });
    /* the speed of reading stands beside what was read, right below a line: in the flat stage that is the foot of the wall, in three sides it lies before all of them. The
     * context stands beside its own part */
    const zero = v.y(0), read = px(page.$(".now-speed.read").style.top), feet = px(v.names.at(-1)!.style.top) + px(v.names.at(-1)!.style.height), lines = bands.filter((q) => q.high === 1).map((q) => q.top);
    expect([lines.some((y) => Math.abs(y - zero) <= 1), lines.some((y) => Math.abs(y - read) <= 4 && (solid ? y > feet : Math.abs(y - zero) <= 1))]).toEqual([true, true]);
    const now = px(page.$(".ctx-now").style.top), middle = px(page.$(".ctx-name").style.top) + 8, foot = lines.filter((y) => y > now);
    expect([Math.abs(Math.max(...foot) - (2 * middle - now)) < 1, Math.max(...foot) < high, now > px(v.names.at(-1)!.style.top) + px(v.names.at(-1)!.style.height) - 1]).toEqual([true, true, true]);
  }
  it("are at one height in both looks, also paused, in the focus mode, and when all of that is changed at once", async () => {
    const v = await open(crew, FLAT), high = () => v.page.$(".stage-body").style.height;
    for (const mode of ["", " ", "f", " "]) {
      if (mode) await v.press(mode);
      await v.world.pass(1.5);
      level(v);
      const flat = high();
      await v.cube();
      level(v);
      /* in the same room: the page below does not jump */
      expect([high(), v.strips.every((q) => q.fronts.length > 1)]).toEqual([flat, true]);
      await v.cube();
      level(v);
      expect(high()).toBe(flat);
    }
    expect([v.page.hud.state.paused, document.body.classList.contains("focus")]).toEqual([false, true]);
    await v.cube();
    /* back to the page while it is in three sides */
    await v.press("f");
    level(v);
  });
  it("while they are at work the moving tokens run on the strip of everybody, and a bright point stands on top of him", async () => {
    const v = await open(async () => {}, { ...SOLID, "local-llama-hud-effects": "on" }), { world, server, page } = v, stream = new Ink(page.$(".stream canvas"));
    void (async () => { const main = new Chat(server, "main", words(9000)); await say(server, main, 200, 600); await Promise.all(["A", "B"].map(async (name, i) => { await world.sleep(i * 0.5); await say(server, new Chat(server, name, words(9000 + i * 30_000), 500, main), 120, 2400); })); })();
    await world.pass(16);
    const heads = () => page.$$(".head.own").filter((n) => !n.hidden).map(placed);
    for (const act of [() => world.pass(1), () => v.cube(), () => v.cube(), () => v.press("f")]) {
      await act();
      await world.pass(2);
      level(v);
      expect(page.$$(".lane-row").map((r) => r.dataset["state"])).toEqual(["", "gen", "gen"]);
      const lanes = v.names.slice(1).map((n) => [px(n.style.top), px(n.style.top) + px(n.style.height)] as const), dots = stream.marks.map((m) => m.at[0]![1]);
      for (const [top, end] of lanes) expect(dots.filter((y) => y > top - 8 && y < end + 8).length).toBeGreaterThan(30);
      expect(dots.filter((y) => !lanes.some(([top, end]) => y > (top + end) / 2 - 9 && y < (top + end) / 2 + 9))).toEqual([]);
      v.move(900, 60);
      if (page.$(".cube").getAttribute("aria-pressed") === "false") { expect([heads(), v.tops]).toEqual([[], []]); continue; }
      /* between two looks at the server it may have been a token more or less */
      expect(v.tops.map((q) => Math.abs(Number(q.text) - 120) <= 1)).toEqual([true, true]);
      expect(heads().length).toBe(2);
      heads().forEach(([x, y], i) => { const { base, fronts } = v.strips[i + 1]!, f = fronts.at(-1)!; expect([Math.round(x), y < base - f.high * 0.8, y > base - f.high * 1.2 - f.deep]).toEqual([972, true, true]); });
    }
    /* nobody is at work on a paused page */
    await v.press(" ");
    expect(heads()).toEqual([]);
  });
});

describe("the moving tokens", () => {
  it("go on while everybody rises, sinks or is turned, and on a paused page none of them leaves a second time", async () => {
    const v = await open(async () => {}, { ...FLAT, "local-llama-hud-effects": "on" }), { page, world, server } = v, canvas = page.$(".stream canvas"), stream = new Ink(canvas), looked = () => page.hud.state.live!.now;
    let at = 0;
    Object.assign(canvas, { animate: () => { at = performance.now(); return { cancel() {} }; } });
    void new Chat(server, "main", words(9000)).say(9000);
    await world.pass(7);
    /** When the last one that is known leaves the model: they go 92 pixels in a second, from a strip that is 54 wide. */
    const last = () => Math.max(...stream.marks.map((m) => at - (54 - m.at[0]![0]) / 0.092)), turn = (type: string, x: number) => page.point(STAGE, type, x, 100, { altKey: true });
    for (const act of [() => page.click(".cube"), () => { turn("pointerdown", 500); turn("pointermove", 540); turn("pointerup", 540); }, () => page.click(".cube")]) {
      /* between two looks at the server */
      for (const now = looked(); looked() === now;) await world.pass(0.02);
      await world.pass(0.2);
      const own = last(), now = looked(), drawn_ = stream.pictures;
      act();
      for (let k = 0; k < 20; k++) { await world.pass(0.02); expect(Math.abs(last() - own)).toBeLessThan(1); }
      expect([looked() === now, stream.pictures > drawn_]).toEqual([true, true]);
      await world.pass(1);
    }
    await v.press(" ");
    await world.pass(4);
    await v.cube();
    expect(stream.marks.length).toBe(0);
  });
  it("come again when the clock of the computer has been put back", async () => {
    const v = await open(async () => {}, { ...FLAT, "local-llama-hud-effects": "on" }), { page, world, server } = v, stream = new Ink(page.$(".stream canvas"));
    void new Chat(server, "main", words(9000)).say(1500);
    await world.pass(20);
    world.skew = -3_600_000;
    await world.pass(14);
    void new Chat(server, "another", words(9000)).say(3000);
    await world.pass(7);
    expect(stream.marks.length).toBeGreaterThan(20);
  });
  it.each([2000, 5000])("come with every look, also when something is drawn between two of them and the server is asked every %i ms only", async (poll) => {
    const v = await open(async () => {}, { ...FLAT, "local-llama-hud-effects": "on", "local-llama-hud-poll": String(poll) }), { page, world, server } = v, stream = new Ink(page.$(".stream canvas")), seen: number[] = [];
    void new Chat(server, "main", words(9000)).say(9000);
    await world.pass(poll / 1000 * 3);
    for (let k = 0; k < 4; k++) {
      for (const now = page.hud.state.live!.now; page.hud.state.live!.now === now;) await world.pass(0.02);
      await world.pass(0.05);
      seen.push(stream.marks.length);
      /* another period is chosen when all that is known has left */
      await world.pass(poll / 1000 - 0.3);
      await v.press(k % 2 ? "1" : "2");
    }
    expect(Math.min(...seen)).toBeGreaterThan(100);
  });
});

describe("the pointer", () => {
  it("over a block tells what stands there, and then of the one request that a click would open", async () => {
    /* 40 requests of a second each: at five minutes nobody can tell them apart. Every fourth one is much faster than the others */
    const v = await open(async (s) => { const one = new Chat(s, "main", words(9000)); for (let k = 0; k < 40; k++) await say(s, one, k % 4 ? 100 : 200, k % 4 ? 90 : 180, 0, 0.05); }, { ...SOLID, "local-llama-hud-period": "300" }), { jobs } = v.server, { fronts, base } = v.strip("Main");
    expect(fronts.length).toBeLessThan(12);
    for (const f of fronts.slice(1, -1)) {
      const own = jobs.filter((j) => v.x(j.from) > f.left - 0.5 && v.x(j.from) < f.right - 0.5), mean = own.reduce((n, j) => n + j.gen, 0) / own.reduce((n, j) => n + j.genMs, 0) * 1000;
      v.move((f.left + f.right) / 2, base - f.high / 2);
      const said = v.note.find((line) => line.startsWith("Main "))!;
      expect(Math.abs(parseFloat(said.slice(5)) - mean), said).toBeLessThan(2);
      expect([v.note.some((line) => line.startsWith("its context ")), v.note.some((line) => /^one of them .* at (100|200) tok/.test(line)), v.note.at(-1), v.note.some((line) => line.startsWith("context "))]).toEqual([true, true, "Click for details", false]);
      /* the frame goes around what it tells of */
      const frame = v.page.$(STAGE + " .outline");
      expect([frame.hidden, Math.abs(placed(frame)[0] - f.left) < 2, Math.abs(px(frame.style.width) - (f.right - f.left)) < 4]).toEqual([false, true, true]);
    }
  });
  it("goes straight up from a block to the ground behind it: the frame goes with what the note tells of", async () => {
    /* a slow run with a small text, and before it somebody with a large one: so the ground behind the blocks is seen */
    const v = await open(async (s) => { await say(s, new Chat(s, "one", words(60_000)), 240, 2400); const two = new Chat(s, "two", words(3000)); for (let k = 0; k < 40; k++) await say(s, two, 30, 40, 0, 0.05); }, { ...SOLID, "local-llama-hud-period": "300" }), strip = v.strips.toSorted((a, b) => b.fronts.length - a.fronts.length)[0]!, f = strip.fronts.at(-3)!, x = (f.left + f.right) / 2;
    for (const [y, block] of [[strip.base - 4, true], [v.painted(strip.base) + 3, false], [strip.base - 4, true]] as const) {
      v.move(x, y);
      await v.world.pass(0);
      expect([v.note.some((line) => line.startsWith("its context ")), px(v.page.$(STAGE + " .outline").style.width) > 20]).toEqual([block, block]);
    }
  });
  it("over a text that lies idle tells whose it is", async () => {
    const v = await open(crew), last = v.server.jobs.at(-1)!, { base } = v.strip("Main");
    v.move(v.x(last.to + 1500), base - 4);
    expect(v.note.filter((line) => line.includes("idle text") && line.includes(short(contextOf(last))))).toHaveLength(1);
    expect(v.note.join()).toContain("Main");
    /* above it there is nothing, and at the wall it is the time that counts */
    v.move(v.x(last.to + 1500), 40);
    expect(v.note.join()).not.toContain("idle text");
  });
  it("the speeds of everybody stand where the note does not cover them", async () => {
    const v = await open(crew), at = v.x(v.server.jobs[4]!.turn + 500), sides = (x: number) => { v.move(x, 60); const [tip] = v.page.$$(".tip"); return { note: placed(tip!)[0] < x ? "left" : "right", figures: [...new Set(v.page.$$(".spot.top").filter((n) => !n.hidden).map((n) => (n.classList.contains("left") ? "left" : "right")))] }; };
    /* a wide note has room on one side only, a narrow one stands to the right */
    expect(sides(at)).toEqual({ note: "left", figures: ["right"] });
    Object.defineProperty(v.page.$$(".tip")[0]!, "offsetWidth", { value: 200 });
    expect(sides(at + 3)).toEqual({ note: "right", figures: ["left"] });
  });
  it("finds a request on its front, its top and its side; a click opens it, and it is lit up elsewhere", async () => {
    const v = await open(crew), { page, world, server } = v;
    await v.press(" ");
    for (const j of server.jobs) {
      const f = v.front(j), middle = (f.left + f.right) / 2, name = NAMES[j.who!.name]!;
      for (const [x, y] of [[middle, f.base - 2], [middle, f.base - f.high / 2], [middle, f.base - f.high + 1.5], ...(f.deep > 3 ? [[middle + f.lean / 2, f.base - f.high - f.deep / 2], [f.right + f.lean / 2, f.base - f.high / 2 - f.deep / 2]] : [])] as unknown as Spot[]) {
        /* somebody who stands nearer may hide it: see the next story */
        if (v.strips.slice(v.strips.findIndex((q) => q.name === name) + 1).some((q) => q.fronts.some((p) => x >= p.left - 1 && x <= p.right + p.lean + 1 && y >= q.base - p.high - p.deep - 1))) continue;
        v.move(x, y);
        await world.pass(0.2);
        /* the log tells of hundredths of a millisecond: what lies on the edge of two tenths of a second may be either */
        const [title, first] = v.note, long = [-0.001, 0.001].map((more) => `${name}, ${duration(secondsOf(j) + more)}`);
        expect([long.includes(title!), first], `task ${j.task} at ${x}, ${y}: ${title}`).toEqual([true, `generated ${short(j.gen)} at ${fmtRate(speedOf(j))} tok/s`]);
        expect(page.$$(".requests tr.linked").map(written)).toEqual([whole(j.gen)]);
        /* its frame goes around all of it, from its first moment to its last */
        const frame = page.$(STAGE + " .outline"), [left, top] = placed(frame), wide = px(frame.style.width), high = px(frame.style.height);
        expect([frame.hidden, Math.abs(left - v.x(j.from)) < 3, Math.abs(left + wide - f.right) < 3, Math.abs(top - (f.base - f.high)) < 5, Math.abs(top + high - f.base) < 5]).toEqual([false, true, true, true, true]);
      }
    }
    const j = server.jobs[2]!, f = v.front(j);
    await v.click((f.left + f.right) / 2, f.base - f.high + 4);
    expect(page.text(".pop.inspect")).toContain(`#${j.task} `);
    await v.press("Escape");
    page.point(STAGE, "pointerleave", 0, 0);
    await world.pass(0.2);
    expect([page.$$(".pop").length, page.$$("tr.linked").length, page.$(STAGE + " .outline").hidden, v.tops, v.world.local.get("local-llama-hud-pins|http://server")]).toEqual([0, 0, true, [], undefined]);
  });
  /** From place to place over the ground: whose body is seen there, and whom the note at the pointer tells of. */
  function compare(v: Visit, from = 5, step = 17.7): { looked: number; wrong: string[] } {
    const { strips } = v, areas = strips.flatMap(({ name, marks }) => marks.filter((m) => m.what === "area").map((m) => ({ name, at: m.at }))), seen = (x: number, y: number) => areas.findLast((q) => inside(q.at, x, y))?.name ?? "", wrong: string[] = [];
    let looked = 0;
    for (let y = TOP; y < strips.at(-1)!.base; y += 7.3) for (let x = from; x < 971; x += step) {
      const name = seen(x, y);
      /* not at an edge */
      if (!name || [[-1.5, 0], [1.5, 0], [0, -1.5], [0, 1.5]].some(([a, b]) => seen(x + a!, y + b!) !== name)) continue;
      v.move(x, y);
      looked++;
      const { note } = v;
      if (!note[0]?.startsWith(name + ", ") && !note.some((line) => line.startsWith(name + " "))) wrong.push(`${name} at ${x.toFixed()}, ${y.toFixed()}: ${note.join("; ")}`);
    }
    return { looked, wrong };
  }
  it.each([0, -200])("what it finds is what is seen there, whoever hides whom (turned by %i pixels)", async (by) => {
    const v = await open(crew);
    if (by) await v.drag([500, 100], [500 + by, 130], true);
    const { looked, wrong } = compare(v);
    expect([looked > 120, wrong]).toEqual([true, []]);
  });
  it.each([300, 3600, 604_800])("also in a crowd, where many share a body (%i seconds)", async (period) => {
    const world = new World(), stage = new Stage(world, SCENES["crowd"]!.server);
    world.server = stage;
    await world.play(async () => { await SCENES["crowd"]!.play(stage); await stage.sleep(20); });
    const v = new Visit(world, stage.server, await show(world, { search: "?server=http://server", store: { ...SOLID, "local-llama-hud-period": String(period) } }));
    await world.pass(3);
    /* over days all of it lies in one block at the right edge */
    const { looked, wrong } = period > 3600 ? compare(v, 930, 0.7) : compare(v, 5, period > 300 ? 3.7 : 17.7);
    expect([looked > 60, wrong]).toEqual([true, []]);
  });
  it("the crosshair tells how fast everybody was at that moment, on top of him and in his colour, also with the keys", async () => {
    const v = await open(crew), { page, world, server: { jobs, began } } = v, colors = new Map(v.names.map((n) => [n.textContent, n.querySelector<HTMLElement>(".dot")!.style.background]));
    const right = (ms: number) => {
      const on = jobs.filter((j) => j.from < ms - 150 && j.to > ms + 150).sort((a, b) => NAMES[a.who!.name]!.localeCompare(NAMES[b.who!.name]!)), { tops } = v, [cross] = placed(page.$(STAGE + " .cross"));
      if (jobs.some((j) => [j.from, j.turn, j.to].some((t) => Math.abs(t - ms) < 150))) return 0;
      expect(tops.map((q) => q.text)).toEqual(on.map((j) => (ms < j.turn ? "" : fmtRate(speedOf(j)))));
      on.forEach((j, i) => { const { at: [x, y], color } = tops[i]!, f = v.front(j); expect([Math.abs(x - cross) < 1, Math.abs(y - (f.base - (ms < j.turn ? 3.5 : f.high))) < 1, color]).toEqual([true, true, ms < j.turn ? "#e06c9f" : colors.get(NAMES[j.who!.name]!)]); });
      return on.length;
    };
    let most = 0, none = 0;
    for (let x = v.x(jobs[0]!.from) - 20; x < 970; x += 21) { v.move(x, 60); await world.pass(0); const n = right(page.hud.hover.t! - began); most = Math.max(most, n); if (!n) none++; }
    expect([most, none > 3]).toEqual([3, true]);
    for (let k = 0; k < 12; k++) { await v.press("ArrowLeft"); right(page.hud.hover.t! - began); }
    /* at a moment that is chosen elsewhere too */
    await v.click(v.x(24_000), 60);
    page.point(STAGE, "pointerleave", 0, 0);
    expect(v.tops).toEqual([]);
    page.click(page.$(".chips [aria-label='1 pin']"));
    page.point(page.$(".pop.pins .entry"), "pointerenter", 0, 0);
    await world.pass(0.2);
    expect(right(page.hud.hover.t! - began)).toBe(3);
  });
  it("a row that is pointed at in a table lights up its stretch, and the front of that request", async () => {
    const v = await open(crew), { page, world, server } = v, j = server.jobs[4]!, lit = () => v.ink.marks.filter((m) => m.color === "rgba(201,214,232,.08)").map((m) => [m.at[0]![0], m.at[1]![0]]), traced = () => v.ink.marks.filter((m) => m.what === "line" && m.color === TEXT);
    expect([lit(), traced()]).toEqual([[], []]);
    page.point(page.$$(".requests tr.row").find((r) => written(r) === whole(j.gen))!, "pointerover", 0, 0);
    await world.pass(0.4);
    const f = v.front(j), [[a, b]] = lit() as unknown as [Spot], [line, ...more] = traced();
    expect([Math.abs(a - v.x(j.from)) < 1.5, Math.abs(b - v.x(j.to)) < 1.5, more.length]).toEqual([true, true, 0]);
    expect([...line!.at[0]!, ...line!.at.at(-1)!, Math.min(...line!.at.map((p) => p[1]))].map((q) => Math.round(q))).toEqual([f.left, f.base, f.right, f.base, f.base - f.high].map((q) => Math.round(q)));
    page.point(".requests tbody", "pointerleave", 0, 0);
    await world.pass(0.4);
    expect([lit(), traced()]).toEqual([[], []]);
  });
  it.each(["leaves it", "comes to the chart itself"])("a request that is pointed at elsewhere has its frame until the pointer %s, however many there are and also on a paused page", async (way) => {
    /* so many that the flat stage is not drawn anew for what is pointed at */
    const v = await open(async (s) => { const one = new Chat(s, "main", words(9000)); for (let k = 0; k < 120; k++) await say(s, one, 100, 205, 0, 0.05); }, { ...SOLID, "local-llama-hud-period": "300" }), { page, world } = v, framed = () => v.ink.marks.filter((m) => m.what === "line" && m.color === TEXT).length, { left, right } = v.strip("Main").fronts.at(-20)!;
    expect(v.frame.refs.length).toBeGreaterThan(972 / 12);
    await v.press(" ");
    await v.click((left + right) / 2, 40);
    page.point(STAGE, "pointerleave", 0, 0);
    page.click(page.$(".chips [aria-label='1 pin']"));
    page.point(".pop.pins .entry", "pointerenter", 0, 0);
    await world.pass(0.2);
    expect(framed()).toBe(1);
    if (way === "leaves it") page.point(".pop.pins .entry", "pointerleave", 0, 0); else v.move(300, 60);
    await world.pass(0.2);
    expect(framed()).toBe(0);
  });
  it("a chosen name makes the others step back: they get darker, but nobody can be seen through", async () => {
    const v = await open(crew), { page, world } = v, look = () => v.strips.map((q) => q.fronts[0]!.side), before = look(), name = (text: string) => v.names.find((n) => n.textContent === text)!;
    const alone = (who: string) => { look().forEach((c, i) => { if (v.names[i]!.textContent === who) expect(c).toBe(before[i]); else expect(far(c)).toBeLessThan(far(before[i]!) * 0.4); }); expect(v.strips.flatMap((q) => q.marks).filter((m) => m.what === "area" && m.alpha < 1)).toEqual([]); };
    page.click(name("Agent 2"));
    await world.pass(1);
    alone("Agent 2");
    expect(page.$$(".lane-name[aria-pressed=true]").map((n) => n.textContent)).toEqual(["Agent 2"]);
    await v.press("Escape");
    await world.pass(1);
    expect(look()).toEqual(before);
    /* and as long as it is only pointed at */
    page.point(name("Agent 3"), "pointerenter", 0, 0);
    await world.pass(0.5);
    alone("Agent 3");
    page.point(name("Agent 3"), "pointerleave", 0, 0);
    await world.pass(0.5);
    expect(look()).toEqual(before);
  });
});

describe("the same as on the flat stage", () => {
  it("a pin, a sweep, the wheel, the keys and a double-click", async () => {
    const doings = async (store: Record<string, string>): Promise<unknown[]> => {
      const v = await open(crew, store), { page, server, world } = v, out: unknown[] = [], when = (t: number | null | undefined) => (typeof t === "number" ? Math.round(t - server.began) : null);
      const now = (what: string) => { const { view, hover } = page.hud, { from, to } = v.frame; out.push([what, view.period, view.range && [when(view.range.from), when(view.range.to), !!view.range.live], when(hover.t), [when(from), when(to)], (JSON.parse(world.local.get("local-llama-hud-pins|http://server") ?? "[]") as { t: number; text: string }[]).map((p) => [when(p.t), p.text]), v.note, page.text(".range-chip"), page.$$(".pop").length]); };
      const act = async (what: string, f: () => unknown) => { await f(); await world.pass(1); now(what); };
      await act("opened", () => {});
      await act("a pin", () => v.click(520, 60));
      await act("one more", () => v.click(850, 60));
      await act("the first one is taken away", () => v.click(522, 60));
      await act("a stretch", () => v.drag([400, 60], [700, 60]));
      await act("a double-click", () => v.twice(600, 60));
      await act("the wheel is for the page", () => out.push(v.turn(600, { deltaY: -100 })));
      await act("the wheel with Ctrl", () => out.push(v.turn(600, { deltaY: -100, ctrlKey: true })));
      await act("the wheel sideways", () => out.push(v.turn(600, { deltaX: -120 })));
      await act("Escape", () => v.press("Escape", "Escape"));
      for (const keys of [["ArrowLeft", "ArrowLeft"], ["Enter"], ["ArrowRight"], ["+"], ["-", "-"], ["Escape", "Escape"], ["2"], ["r"], ["1"], [" "], ["ArrowLeft", "+"], [" "], ["Escape", "Escape"], ["f"]]) await act(keys.join(), () => v.press(...keys));
      await act("the wheel where there is no page", () => out.push(v.turn(500, { deltaY: 100 })));
      await act("a stretch in the focus mode", () => v.drag([600, 60], [300, 60]));
      expect(page.$(".cube").getAttribute("aria-pressed")).toBe(String(store === SOLID));
      return out;
    }, flat = await doings(FLAT);
    expect(await doings(SOLID)).toEqual(flat);
    expect(new Set(flat.map((q) => JSON.stringify(q))).size).toBeGreaterThan(18);
  });
});

describe("Alt and a drag", () => {
  it("turn it within limits, nothing changes its time by that, and a double-click turns it back", async () => {
    const v = await open(crew), { page, server } = v, fronts = () => v.strips.map((q) => q.fronts), times = () => fronts().map((l) => l.map((f) => [f.left.toFixed(1), f.right.toFixed(1)])), shape = () => JSON.stringify(v.strips.map((q) => [q.top.toFixed(1), q.base.toFixed(1), q.fronts.map((f) => [f.high.toFixed(1), f.deep.toFixed(1), f.lean.toFixed(1)])]));
    await v.press(" ");
    const before = shape(), at = times(), high = page.$(".stage-body").style.height, most = v.front(server.jobs[5]!), ground = () => v.strips.at(-1)!.base - v.y(0);
    /* to the other side, and then from higher up and from lower down */
    await v.drag([500, 100], [350, 100], true);
    expect([v.front(server.jobs[5]!).lean < 0, times()]).toEqual([true, at]);
    const was = ground();
    await v.drag([500, 100], [650, 140], true);
    expect([ground() > was, times()]).toEqual([true, at]);
    await v.drag([500, 140], [500, 60], true);
    expect(ground()).toBeLessThan(was);
    for (const [x, y] of [[3000, 3000], [-6000, 0], [0, -6000], [9000, 9000], [-9000, -9000]] as const) {
      await v.drag([500, 100], [500 + x, 100 + y], true);
      const { strips } = v;
      expect(times()).toEqual(at);
      /* there is always room for the figures of now beside the wall, and for everybody on the ground */
      expect(v.y(0)).toBeGreaterThan(90);
      strips.forEach((q, i) => { expect(q.base - q.top).toBeGreaterThan(8); if (i) expect(q.top).toBeGreaterThanOrEqual(strips[i - 1]!.base); });
      for (const f of fronts().flat()) expect(Math.abs(f.lean)).toBeLessThan(f.deep * 1.25 + 0.1);
      expect([page.$(".stage-body").style.height, page.hud.view.range, page.hud.hover.t, page.$(STAGE + " .sweep").hidden, v.world.local.get("local-llama-hud-pins|http://server")]).toEqual([high, null, null, true, undefined]);
    }
    expect([...v.ink.wrong]).toEqual([]);
    await v.twice(500, 60);
    expect([shape(), v.front(server.jobs[5]!).lean]).toEqual([before, most.lean]);
  });
  it("the first double-click turns it back and leaves the stretch, the second one gives the stretch back", async () => {
    const v = await open(crew), { page } = v;
    await v.drag([300, 60], [900, 60]);
    const chosen = page.hud.view.range!, own = v.y(0);
    await v.drag([500, 100], [560, 160], true);
    expect([page.hud.view.range === chosen, Math.abs(v.y(0) - own) > 5]).toEqual([true, true]);
    await v.twice(500, 60);
    expect([page.hud.view.range === chosen, v.y(0)]).toEqual([true, own]);
    await v.twice(500, 60);
    expect(page.hud.view.range).toBe(null);
  });
  it("ends with the button, also where nobody has heard that it was let go", async () => {
    const v = await open(crew), { page } = v, own = v.y(0);
    page.point(STAGE, "pointerdown", 500, 100, { altKey: true });
    page.point(STAGE, "pointermove", 500, 130, { altKey: true });
    await v.world.pass(0.5);
    const turned = v.y(0);
    expect(turned).toBeLessThan(own);
    page.point(STAGE, "pointermove", 500, 40, { altKey: true, buttons: 0 });
    await v.world.pass(0.5);
    expect(v.y(0)).toBe(turned);
  });
  it("on the flat stage it is a sweep as ever, and a turn is forgotten with the look it belongs to", async () => {
    const v = await open(crew, FLAT), { page } = v;
    await v.drag([400, 60], [700, 60], true);
    expect(page.hud.view.range).not.toBe(null);
    await v.twice(500, 60);
    await v.cube();
    const own = v.y(0);
    await v.drag([500, 100], [500, 160], true);
    expect(v.y(0)).not.toBe(own);
    await v.cube();
    await v.cube();
    expect(v.y(0)).toBe(own);
  });
});

describe("it draws nothing that is not a number", () => {
  it.each(["crowd", "many", "one", "plain", "apart"])("%s: over a minute, an hour and seven days, turned and not, from edge to edge", async (name) => {
    const world = new World(), scene = SCENES[name]!, stage = new Stage(world, scene.server);
    world.server = stage;
    if (name !== "plain") await world.play(() => scene.play(stage), 1e9);
    const page = await show(world, { search: "?server=http://server", store: { ...SOLID, "local-llama-hud-effects": "on" } }), v = new Visit(world, stage.server, page);
    void scene.play(stage);
    await world.pass(name === "plain" ? 70 : 25);
    let fronts = 0;
    for (const period of [60, 3600, 604_800]) {
      page.click(`[data-period='${period}']`);
      await world.pass(2.2);
      for (const turn of [false, true]) {
        if (turn) await v.drag([500, 100], [200, 180], true);
        for (let x = 0; x <= 1000; x += 125) for (const y of [30, 200, 240, 300]) v.move(x, y);
        await world.pass(1.2);
        fronts += sumOf(v.strips, (q) => q.fronts.length);
      }
      page.point(STAGE, "pointerleave", 0, 0);
      await v.twice(500, 60);
    }
    expect(fronts).toBeGreaterThan(6);
    expect([...v.ink.wrong]).toEqual([]);
    expect(page.$$(".stage [style]").map((n) => n.getAttribute("style")!).filter((s) => /NaN|undefined|Infinity/.test(s))).toEqual([]);
    expect(page.$$(".stage .spot b, .stage .lane-key, .stage .lane-row, .tip").map((n) => n.textContent).filter((s) => /NaN|undefined|Infinity/.test(s))).toEqual([]);
  });
});

describe("nothing piles up", () => {
  /** What the browser still moves. */
  function moving(): () => number { const all = new Set<object>(); Element.prototype.animate = () => { const own = { cancel: () => { all.delete(own); } }; all.add(own); return own as unknown as Animation; }; return () => all.size; }
  it("after the look was changed ten times", async () => {
    const v = await open(async (s) => { await crew(s); void new Chat(s, "main", words(9000)).say(90_000); }, { ...SOLID, "local-llama-hud-effects": "on" }), { page, world } = v, moves = moving();
    const cost = async () => { v.move(600, 60); page.point(STAGE, "pointerleave", 0, 0); await world.pass(2); const was = v.ink.pictures, told = page.told.length; await world.pass(5); return [page.$$(".stage *").length, v.ink.pictures - was, moves(), page.told.length - told]; };
    await v.cube(); await v.cube();
    const before = await cost();
    for (let k = 0; k < 10; k++) await v.cube();
    const after = await cost();
    expect(after[0]).toBe(before[0]);
    /* a picture for every look at the server, and one more where the seconds do not fit */
    expect([Math.abs(after[1]! - before[1]!) <= 1, after[2]! <= before[2]!, after[3]]).toEqual([true, true, before[3]]);
  });
  it("after agents have come and gone, and nobody leaves his point or his speed behind", async () => {
    const v = await open(async () => {}, { ...SOLID, "local-llama-hud-effects": "on" }), { page, world, server } = v, moves = moving(), sizes: number[] = [];
    const main = new Chat(server, "main", words(9000)), shown = (what: string) => page.$$(what).filter((n) => !n.hidden).length;
    await world.play(() => say(server, main, 200, 600));
    await world.pass(1);
    const high = page.$(".stage-body").style.height;
    for (let round = 0; round < 2; round++) {
      void Promise.all([1, 2, 3].map((k) => say(server, new Chat(server, `agent ${k} of ${round}`, words(4000), 1000 * k, main), 100, 1200)));
      await world.pass(8);
      v.move(960, 60);
      await world.pass(1.5);
      expect([v.names.length, shown(".head.own"), v.tops.length]).toEqual([4, 3, 3]);
      await world.pass(75);
      v.move(500, 60);
      void say(server, main, 200, 2400, 500);
      await world.pass(8);
      v.move(960, 60);
      await world.pass(1.5);
      expect([v.names.map((n) => n.textContent), shown(".head.own"), v.tops.length, v.strips.length, page.$(".stage-body").style.height]).toEqual([["Main"], 1, 1, 1, high]);
      /* the numbers at the edge change with the speed */
      sizes.push(page.$$(".stage *").filter((n) => !n.closest(".scale")).length);
      expect(moves()).toBeLessThan(5);
      await world.pass(8);
    }
    expect(new Set(sizes).size).toBe(1);
  });
});
