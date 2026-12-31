// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clock, day, fmtRate, short, whole } from "../src/shared/format.ts";
import { Chance } from "../tools/clock.ts";
import { Chat, type Job, type Server, size, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, Drawn, drawn, show, type Shown } from "./page.ts";
import { World } from "./world.ts";

/* The two large pictures, "Speed by context" and "Tokens by hour", and what they are drawn on. Where something stands, what is said of it and what a click
 * does is held against the requests of the made-up server: every place is read off the picture itself, by the numbers at its edges or by where all others are. */

const trouble = vi.spyOn(console, "error"), undo: (() => void)[] = [];
/* a page that is gone would go on listening, and take the keys from the next one */
for (const place of [document, window]) {
  const listen = place.addEventListener.bind(place) as (type: string, f: EventListener, o?: boolean) => void;
  Object.assign(place, { addEventListener: (type: string, f: EventListener, o?: boolean) => { undo.push(() => place.removeEventListener(type, f, o)); listen(type, f, o); } });
}
function leave(): void {
  for (const f of undo.splice(0)) f();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
}
afterEach(leave);
/* for the first page all of the source has to be read, which can take a while: no test has to wait for that */
beforeAll(async () => { await open(); leave(); }, 60_000);

/* ── what lies on a canvas ── */
type Spot = readonly [x: number, y: number];
/** Something that was drawn in one go: a small picture (a dot), a box, an area or a line, in which colour and where on the screen. What glows has no colour of its own. */
interface Mark { what: "dot" | "box" | "area" | "line"; color: string; alpha: number; at: Spot[]; dashed: boolean }
/** A text from its left to its right end; `y` = the middle of its letters. */
interface Word { text: string; left: number; right: number; y: number; color: string }
const inks = new WeakMap<Element, Ink>();
function inkOf(canvas: Element): Ink { let ink = inks.get(canvas); if (!ink) inks.set(canvas, ink = new Ink(canvas)); return ink; }
/** Notes what drawn() does not tell. */
class Ink {
  private readonly now = { times: 0, marks: [] as Mark[], words: [] as Word[] };
  constructor(readonly canvas: Element) {
    const { context: ctx, texts } = drawn(canvas), style = (v: unknown) => (typeof v === "string" ? v : "");
    let path: Spot[][] = [], [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0], dashed = false;
    const on = (x: number, y: number): Spot => [a * x + c * y + e, b * x + d * y + f], begin = (...at: Spot[]) => { path.push(at); };
    const box = (x: number, y: number, w: number, h: number) => begin(on(x, y), on(x + w, y), on(x + w, y + h), on(x, y + h));
    const add = (what: Mark["what"], color: string, ...list: Spot[][]) => {
      const alpha = typeof ctx.globalAlpha === "number" ? ctx.globalAlpha : 1;
      this.marks.push(...list.map((at) => ({ what, color, alpha, at, dashed })));
    };
    Object.assign(ctx, {
      setTransform: (...m: [number, number, number, number, number, number]) => { [a, b, c, d, e, f] = m; },
      setLineDash: (list: number[]) => { dashed = list.length > 0; },
      beginPath: () => { path = []; },
      moveTo: (x: number, y: number) => begin(on(x, y)),
      lineTo: (x: number, y: number) => { path.at(-1)!.push(on(x, y)); },
      arc: (x: number, y: number) => begin(on(x, y)), rect: box, roundRect: box,
      fill: () => add("area", style(ctx.fillStyle), ...path),
      stroke: () => add("line", style(ctx.strokeStyle), ...path.filter((at) => at.length > 1)),
      fillRect: (x: number, y: number, w: number, h: number) => add("box", style(ctx.fillStyle), [on(x, y), on(x + w, y + h)]),
      strokeRect: (x: number, y: number, w: number, h: number) => add("line", style(ctx.strokeStyle), [on(x, y), on(x + w, y + h)]),
      drawImage: (dot: HTMLCanvasElement, x: number, y: number, w: number, h: number) => {
        const ball = inkOf(dot).marks.findLast((q) => q.what === "area" && q.color);
        add("dot", ball?.color ?? "", [on(x + w / 2, y + h / 2)]);
      },
    });
    texts.push = (...list) => {
      for (const { text, x, y } of list) {
        const wide = text.length * 5.6, left = ctx.textAlign === "right" ? x - wide : ctx.textAlign === "center" ? x - wide / 2 : x;
        this.words.push({ text, left, right: left + wide, y: y - 4, color: style(ctx.fillStyle) });
      }
      return Array.prototype.push.apply(texts, list);
    };
  }
  /** How often it was drawn. */
  get times(): number { return drawn(this.canvas).calls.get("clearRect") ?? 0; }
  /** What was drawn since it was last wiped. */
  private get fresh() { const { now, times } = this; return now.times === times ? now : Object.assign(now, { times, marks: [], words: [] }); }
  get marks(): Mark[] { return this.fresh.marks; }
  get words(): Word[] { return this.fresh.words; }
  all(what: Mark["what"], color?: string): Mark[] { return this.marks.filter((q) => q.what === what && (color === undefined || q.color === color)); }
  dots(color?: string): Spot[] { return this.all("dot", color).map((q) => q.at[0]!); }
  /** How strong the strongest dot is. */
  get strength(): number { return Math.max(...this.all("dot").map((q) => q.alpha)); }
}
const far = ([x, y]: Spot, [u, v]: Spot): number => Math.hypot(x - u, y - v);
const nearest = (list: readonly Spot[], at: Spot): number => Math.min(...list.map((q) => far(q, at)));
/** How far a text is from a place. */
const beside = ({ left, right, y }: Word, [u, v]: Spot): number => Math.hypot(Math.max(0, left - u, u - right), y - v);
/** Whether a line lies between two places, or a piece of one, and nothing of it elsewhere. */
function joined(lines: readonly Mark[], a: Spot, b: Spot): boolean {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const off = ([x, y]: Spot) => {
    const k = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    return far([x, y], [a[0] + k * dx, a[1] + k * dy]);
  };
  return lines.some(({ at }) => at.every((p) => off(p) < 0.1) && far(at[0]!, at.at(-1)!) > 1);
}
/** Texts that lie over each other, or are not all in the picture. */
function crossing({ words: all }: Ink): string[] {
  const cut = all.filter((a) => a.left < -0.6 || a.right > 480.6 || a.y < 3 || a.y > 247).map((a) => a.text + " is cut off");
  const over = (a: Word, b: Word) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && Math.abs(a.y - b.y) < 9;
  return [...cut, ...all.flatMap((a, i) => all.slice(i + 1).filter((b) => over(a, b)).map((b) => `${a.text} over ${b.text}`))];
}

/* ── the page ── */
/** What the server has said of its slots, and when: more than that the page cannot know. */
interface Told {
  t: number;
  slots: { id: number; id_task: number; is_processing: boolean; n_prompt_tokens: number; n_prompt_tokens_processed: number; next_token: [{ n_decoded: number }] }[];
}
interface Open extends Address {
  /** When it all begins. */
  from?: number;
  /** What has happened before somebody opens the page. */
  before?: (server: Server, stage: Stage) => Promise<unknown>;
  /** What the browser has kept of earlier days. */
  kept?: Kept[];
}
/** A server on which every request is a little faster or slower than the one before, and the page that watches it. */
async function open({ from, before, kept, search = "?server=http://server", ...more }: Open = {}) {
  const world = new World();
  if (from) world.now = from;
  const stage = new Stage(world, { context: 400_000, slots: 6 }, 3), { server } = stage, told: Told[] = [];
  world.server = { answer: (path, ...x) => {
    const a = server.answer(path, ...x);
    if (path === "/slots") told.push({ t: world.now, slots: JSON.parse(a.body) as Told["slots"] });
    return a;
  } };
  if (before) await world.play(() => before(server, stage), 40 * 86_400_000);
  if (kept) {
    for (const x of kept) x.t = Math.round(x.t + world.now);
    const list = kept.map((value) => ({ key: ["http://server||", value.t] as [string, number], value }));
    world.stores.set("requests", new Map(list.map((x) => [x.key.join("/"), x])));
  }
  const page = await show(world, { search, ...more });
  const [speed, speedOver, hours, hoursOver] = [...page.$$(".landscape canvas"), ...page.$$(".activity canvas")].map(inkOf) as [Ink, Ink, Ink, Ink];
  /* the small pictures of the dots are made only later */
  const plain = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, ...x: unknown[]) => unknown;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...x: unknown[]) {
    const ctx = plain.apply(this, x);
    inkOf(this);
    return ctx;
  } as HTMLCanvasElement["getContext"];
  await world.pass(3);
  return { world, server, page, jobs: server.jobs, speed, speedOver, hours, hoursOver, told };
}
type Opened = Awaited<ReturnType<typeof open>>;
/** Until the page has looked at the server once more. */
async function look({ page, world }: Opened): Promise<void> {
  const { now } = page.hud.state.live!;
  while (page.hud.state.live!.now === now) await world.pass(0.02);
  await world.pass(0.04);
}
/** What a request does at that moment: its context, and how much it has written in the second before. */
function doing({ told }: Opened, { slot }: Job): { t: number; held: number; tps: number } {
  const [was, is] = told.slice(-2).map(({ t, slots }) => {
    const s = slots.find((q) => q.id === slot.id)!;
    return { t, held: s.n_prompt_tokens, n: s.next_token[0].n_decoded };
  }) as [{ t: number; n: number }, { t: number; held: number; n: number }];
  return { t: is.t, held: is.held, tps: (is.n - was.n) / (is.t - was.t) * 1000 };
}
const button = (page: Shown, card: string, name: string): HTMLElement =>
  page.$$(`${card} header button`).find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
/** A part of the page that is always the same one, looked up once: to search all of the page takes a while. */
const parts = new WeakMap<Shown, Map<string, HTMLElement>>();
function part(page: Shown, name: string): HTMLElement | undefined {
  const own = parts.get(page) ?? new Map<string, HTMLElement>(), node = own.get(name) ?? page.$$(name)[0];
  if (node) parts.set(page, own.set(name, node));
  return node;
}
/** The note beside the pointer. */
function tip(page: Shown): string {
  const box = part(page, ".tip");
  if (!box || box.hidden) return "";
  return [...box.children].flatMap((n) => (n.className === "tip-grid" ? [...n.children] : [n])).map((n) => n.textContent).filter(Boolean).join(" ");
}
const MAP = ".landscape .map-box", HOURS = ".activity .map-box";
async function point({ page, world }: Opened, at: Spot, on = MAP): Promise<void> { page.point(on, "pointermove", ...at); await world.pass(0.1); }
/** The button of the mouse goes down, it is moved by so much, and comes up again: without a way it is a click. */
function drag({ page }: Opened, on: string, at: Spot, ...way: Spot[]): void {
  const to = (type: string, [x, y]: Spot = [0, 0]) => page.point(on, type, at[0] + x, at[1] + y, { buttons: type === "pointerup" ? 0 : 1 });
  to("pointerdown");
  for (const q of way) to("pointermove", q);
  to("pointerup", way.at(-1));
}

/* ── the truth ── */
const endOf = (server: Server, j: Job): number => server.began + j.to, contextOf = (j: Job): number => size(j.text) + j.gen - 1;
const speedOf = (j: Job): number => j.gen / (j.to - j.turn) * 1000, stepsOf = (j: Job): number => j.steps / (j.to - j.turn) * 1000;
/** A moment as a clock shows it. The start of a server is known only to some milliseconds. */
const clocks = (t: number): string[] => [clock(t - 500), clock(t + 500)];
const amount = (text: string): number => {
  const [, n = "NaN", k = ""] = /^([\d.,]+)([kM]?)/.exec(text) ?? [];
  return Number(n.replace(/,/g, "")) * (k === "k" ? 1e3 : k === "M" ? 1e6 : 1);
};
/** From the numbers at an edge of a chart to the place of any other. */
function scaleOf(list: readonly (readonly [value: number, px: number])[]): (v: number) => number {
  const [a, b] = [list[0]!, list.at(-1)!];
  return (v) => a[1] + (v - a[0]) / (b[0] - a[0]) * (b[1] - a[1]);
}
interface Fit { k: number[]; off: number }
/** How much of each of these is in `y`, as nearly as that can be told, and how far the worst of them is off then: next to nothing,
 * if `y` is made of them and of nothing else. (The least squares, solved the way one learns it at school.) */
function fit(list: readonly (readonly number[])[], y: readonly number[]): Fit {
  const n = list[0]!.length, sum = (f: (x: readonly number[], i: number) => number) => list.reduce((s, x, i) => s + f(x, i), 0);
  const m = Array.from({ length: n }, (_, a) => [...Array.from({ length: n }, (_q, b) => sum((x) => x[a]! * x[b]!)), sum((x, i) => x[a]! * y[i]!)]);
  for (let c = 0; c < n; c++) {
    const best = m.slice(c).reduce((p, r) => (Math.abs(r[c]!) > Math.abs(p[c]!) ? r : p));
    m.splice(m.indexOf(best), 1);
    m.splice(c, 0, best);
    for (const r of m) if (r !== best) { const q = r[c]! / best[c]!; r.forEach((_v, i) => { r[i]! -= q * best[i]!; }); }
  }
  const k = m.map((r, i) => r[n]! / r[i]!);
  return { k, off: Math.max(...list.map((x, i) => Math.abs(made(k, x) - y[i]!))) };
}
const made = (k: readonly number[], x: readonly number[]): number => x.reduce((s, v, i) => s + v * k[i]!, 0);
/** The same for places: across and down. */
function fits(list: readonly (readonly number[])[], places: readonly Spot[]): { across: Fit; down: Fit; at: (x: readonly number[]) => Spot; off: number } {
  const across = fit(list, places.map((q) => q[0])), down = fit(list, places.map((q) => q[1]));
  return { across, down, at: (x) => [made(across.k, x), made(down.k, x)], off: Math.max(across.off, down.off) };
}

/* ── speed by context ── */
const FLAT = { "local-llama-hud-ctx-3d": "off" }, /** The shadows on the walls. */ SHADE = "#50627a";
/** A chat, then its three agents side by side, and then the chat again. */
async function crew(server: Server): Promise<Chat> {
  const main = new Chat(server, "Main", words(12_000), 900);
  for (let k = 0; k < 5; k++) await main.say(250 + k * 60, 700, 1.5);
  await Promise.all([1, 2, 3].map(async (n) => {
    await server.clock.sleep(n * 0.4);
    const agent = new Chat(server, "Agent " + n, words(3000 + n * 1700), 500, main);
    for (let k = 0; k < 4; k++) await agent.say(260 + n * 30 + k * 20, 900, 1);
  }));
  await main.say(500, 2500, 1);
  return main;
}
/** The same, with the chat at hand that goes on then. */
async function crewAt(more: Open = {}): Promise<Opened & { main: Chat }> {
  let main!: Chat;
  const o = await open({ before: async (server) => { main = await crew(server); }, ...more });
  return { ...o, main };
}
/** A finished request as the browser keeps it, its end in ms from now; `acc` = tokens that were guessed ahead, `par` = how many ran at once, if it was not alone. */
interface Kept {
  t: number; n: number; gen: number; tps: number; read: number; readSec: number; cached: number; draft: number; acc: number;
  ctx: number; nCtx: number; task: null; slot: number; conv: number; par?: number;
}
/** What is left of earlier days: so many conversations of so many requests each, one after the other up to a few minutes ago. The larger the context, the slower. */
function history(...parts: { talks: number; each: number; par?: number; tps?: number }[]): Kept[] {
  const c = new Chance(5), rows: Kept[] = [];
  let t = 0;
  for (const { talks, each, par, tps: usual = 260 } of parts) for (let k = 0; k < talks; k++) {
    const conv = rows.length + 1;
    t += 130_000;
    for (let i = 0; i < each; i++) {
      const ctx = c.whole(3000, 6000) + i * 1800, tps = Math.max(40, c.around(usual - ctx / 400, 25)), gen = c.whole(100, 600);
      t += gen / tps * 1000 + 1500;
      rows.push({
        t, n: 1, gen, tps, read: 700, readSec: 0.5, cached: Math.max(0, ctx - gen - 700), draft: 60, acc: Math.round(gen * 0.4),
        ctx, nCtx: 400_000, task: null, slot: 0, conv, ...(par ? { par } : {}),
      });
    }
  }
  return rows.map((x) => ({ ...x, t: x.t - t - 200_000 }));
}
/** Of how many of these requests the speed lies above a line of [context, speed], as far as that goes: of half of them, if it is the usual one. */
function fasterThan(line: readonly Spot[], list: readonly Spot[]): number {
  const own = list.filter(([ctx]) => ctx > line[0]![0] && ctx <= line.at(-1)![0]);
  expect(own.length).toBeGreaterThan(list.length / 2);
  return own.filter(([ctx, tps]) => { const i = line.findIndex(([c]) => c >= ctx); return tps > scaleOf([line[i - 1]!, line[i]!])(ctx); }).length / own.length;
}
/** Who is who in the picture: in which colour, and how fast he is right now. */
const members = (page: Shown) => new Map(([...part(page, ".landscape .key")!.children] as HTMLElement[]).map((node) => {
  const now = node.lastElementChild!.textContent ?? "", all = node.textContent;
  return [all.slice(0, all.length - now.length), { node, now, color: node.querySelector("i")!.style.background }];
}));
/** How far down on the screen the stem below a dot ends: there it stands on the floor. */
const footOf = (stems: readonly Mark[], [x, y]: Spot): number => stems.find(({ at: [top] }) => Math.abs(top![0] - x) < 0.51 && Math.abs(top![1] - y) < 0.01)!.at[1]![1];
/** Which dot is which request. Every conversation has its colour, and what comes later in it stands nearer on the floor. */
function dotsOf({ page, speed: { marks }, jobs }: Opened): Map<Job, Spot> {
  const out = new Map<Job, Spot>(), stems = marks.filter((q) => q.what === "box");
  const [corner, right, , front] = marks.find((q) => q.what === "area")!.at as [Spot, Spot, Spot, Spot];
  const cross = ([x, y]: Spot, [u, v]: Spot) => (x - corner[0]) * (v - corner[1]) - (y - corner[1]) * (u - corner[0]);
  /** How far from the wall behind to the edge in front, 0 to 1. */
  const depth = (dot: Spot) => cross(right, [dot[0], footOf(stems, dot)]) / cross(right, front);
  for (const [name, { color }] of members(page)) {
    const own = jobs.filter((j) => (j.who?.name.startsWith("summary") ? "Summary" : j.who?.name) === name && j.to < Infinity).sort((a, b) => a.to - b.to);
    const dots = marks.filter((q) => q.what === "dot" && q.color === color).map((q) => q.at[0]!).sort((a, b) => depth(a) - depth(b));
    expect(dots.length, name).toBe(own.length);
    own.forEach((j, i) => out.set(j, dots[i]!));
  }
  return out;
}
/** Where a context, a moment and a speed are in the picture, worked out from the requests that are drawn in it. */
function roomOf(o: Opened, speed = speedOf) {
  const list = [...dotsOf(o)], row = (tokens: number, ms: number, tps: number) => [1, tokens / 1000, ms / 1000, tps / 100];
  const all = fits(list.map(([j]) => row(contextOf(j), j.to, speed(j))), list.map(([, at]) => at)), { across, down } = all;
  /** What is meant by a place on the floor. */
  const [[u, a, b], [v, c, d]] = [across.k, down.k] as unknown as [[number, number, number], [number, number, number]];
  const from = ([x, y]: Spot) => {
    const p = x - u, q = y - v, both = a * d - b * c;
    return { tokens: (p * d - q * b) / both * 1000, ms: (q * a - p * c) / both * 1000 };
  };
  /* the floor from corner to corner: the walls stand on its far left one and its far right one */
  const [left, right, , front] = o.speed.all("area")[0]!.at.map(from) as [ReturnType<typeof from>, ReturnType<typeof from>, unknown, ReturnType<typeof from>];
  return {
    list, across, down, off: all.off, from, at: (tokens: number, ms: number, tps: number) => all.at(row(tokens, ms, tps)),
    /** The moments at which the floor begins and ends, and the context at its right edge. */
    behind: left.ms, front: front.ms, most: right.tokens,
  };
}
/** The exact figures at the edges of the box: they are written before all others. */
const exact = ({ speedOver }: Opened): string[] => speedOver.words.slice(0, 3).map((q) => q.text);
/** What stands on the card of a request, and what has to stand there. */
const card = (page: Shown): Record<string, string> =>
  Object.fromEntries(page.$$(".pop.inspect .items > div").map((d) => [d.firstElementChild!.textContent, d.lastElementChild!.textContent]));
const cardOf = (j: Job) => {
  const begins = (n: number) => expect.stringMatching(new RegExp(`^${whole(n)} in `)) as string;
  return { Generated: begins(j.gen), Read: begins(j.read) };
};

describe("speed by context, with time as the third side", () => {
  it("puts every request where its context, its speed and its moment are, by the scale of the numbers at the edges", async () => {
    const o = await open({ before: crew }), { list, across, down, at, off, behind, front, most } = roomOf(o), { words: written } = o.speedOver;
    const place = (text: string): Spot => { const w = written.find((q) => q.text === text)!; return [(w.left + w.right) / 2, w.y]; };
    expect([list.length, off < 0.05]).toEqual([o.jobs.length, true]);
    /* there is room for all of them and not much more: of the five minutes only those in which somebody was at work */
    const largest = Math.max(...o.jobs.map(contextOf)), first = Math.min(...o.jobs.map((j) => j.from)), last = Math.max(...o.jobs.map((j) => j.to));
    expect([most >= largest, most < largest * 2.1, behind <= first, front >= last, front - behind < (last - first) * 1.3]).toEqual([true, true, true, true, true]);
    /* what is faster is higher and nowhere else, and equally much everywhere */
    expect(across.k[3]).toBeCloseTo(0, 2);
    expect(place("200")[1] - place("100")[1]).toBeCloseTo(down.k[3]!, 0);
    for (const [side, { k }] of [[0, across], [1, down]] as const) expect(Math.abs(place("30k")[side] - place("10k")[side] - k[1]! * 20)).toBeLessThan(1.1);
    /* and the grid goes on from the numbers: over the wall behind and over the floor */
    const grid = o.speed.all("line", "#222e3d").map((q) => q.at as [Spot, Spot]);
    for (const [a, b] of [
      ...[100, 200].map((tps) => [at(0, behind, tps), at(most, behind, tps)] as const),
      ...[10_000, 20_000].map((tokens) => [at(tokens, behind, 0), at(tokens, front, 0)] as const),
    ]) expect(grid.some(([p, q]) => far(p, a) < 0.1 && far(q, b) < 0.1)).toBe(true);
    /* its stem stands on the floor, and has a notch at every round speed below its own */
    const boxes = o.speed.all("box").map(({ at: [a, b] }) => ({ x: (a![0] + b![0]) / 2, top: a![1], bottom: b![1] }));
    for (const [j, [x, y]] of list) {
      const own = boxes.filter((q) => q.x === Math.round(x) + 0.5), height = (tps: number) => at(contextOf(j), j.to, tps)[1];
      expect(own.filter((q) => Math.abs(q.top - y) < 0.01 && Math.abs(q.bottom - height(0)) < 0.05).length).toBe(1);
      for (const tps of [100, 200, 300]) expect(own.some((q) => q.bottom - q.top < 1.5 && Math.abs(q.top - height(tps)) < 0.6)).toBe(tps < speedOf(j));
    }
    /* everybody's name stands beside his largest */
    for (const [name, { color }] of members(o.page)) {
      const w = written.find((q) => q.text === name)!;
      const [, dot] = list.filter(([j]) => j.who!.name === name).reduce((a, b) => (contextOf(b[0]) > contextOf(a[0]) ? b : a));
      expect([w.color, beside(w, dot) < 15]).toEqual([color, true]);
    }
  });
  it("tells the exact figures of the request under the pointer, and brings out its conversation while all others step back", async () => {
    const o = await open({ before: crew }), { page, world, server, speed, speedOver } = o, who = members(page), { list, at, behind, front } = roomOf(o);
    expect([...who.keys()]).toEqual(["Main", "Agent 1", "Agent 2", "Agent 3"]);
    for (const [j, dot] of list) {
      await point(o, dot);
      const [rate, tokens, moment] = speedOver.words as [Word, Word, Word], { name } = j.who!, ctx = contextOf(j), tps = speedOf(j);
      expect([rate.text, tokens.text]).toEqual([fmtRate(tps) + " tok/s", whole(ctx) + " tokens"]);
      expect(clocks(endOf(server, j))).toContain(moment.text);
      expect(tip(page)).toMatch(new RegExp(`^${name}, (alone|\\d at once) Click for details$`));
      expect([speedOver.dots(who.get(name)!.color).length, speedOver.dots("#ffffff")]).toEqual([o.jobs.filter((q) => q.who === j.who).length, [dot]]);
      expect(speed.strength).toBeLessThan(0.21);
      /* from it to the floor, to the wall and on to the three numbers */
      const foot = at(ctx, j.to, 0), wall = at(ctx, behind, tps), [below, left, up] = [at(ctx, front, 0), at(0, j.to, 0), at(0, behind, tps)];
      const guides = speedOver.all("line").filter((q) => q.dashed).map((q) => q.at);
      for (const way of [[foot, below], [foot, left], [foot, at(ctx, behind, 0), wall, up], [dot, wall]]) {
        expect(guides.some((q) => q.length === way.length && q.every((p, i) => far(p, way[i]!) < 0.1))).toBe(true);
      }
      /* below the edge that is nearest, to the left of the floor, and to the left of the wall as high as it is itself */
      expect([tokens.y > below[1] + 8, Math.abs((tokens.left + tokens.right) / 2 - below[0]) < 30]).toEqual([true, true]);
      expect([moment.y > left[1] + 5, moment.right < left[0] + 5]).toEqual([true, true]);
      expect([Math.abs(rate.y - up[1]) < 1.5, rate.left < up[0]]).toEqual([true, true]);
    }
    page.point(MAP, "pointerleave", 0, 0);
    await world.pass(0.1);
    expect([tip(page), speedOver.dots(), speed.strength > 0.9]).toEqual(["", [], true]);
  });
  it("gives every request a shadow right below it and on both walls, and they stand for it too", async () => {
    const o = await open({ before: crew }), { list, at, behind, most } = roomOf(o), all = o.speed.dots(), dots = list.map(([, q]) => q);
    let free = 0;
    for (const [j] of list) for (const q of [at(contextOf(j), j.to, 0), at(contextOf(j), behind, speedOf(j)), at(most, j.to, speedOf(j))]) {
      expect(nearest(all, q)).toBeLessThan(0.05);
      if (nearest(dots, q) > 17) { free++; await point(o, q); expect(exact(o)[1]).toBe(whole(contextOf(j)) + " tokens"); }
    }
    expect(free).toBeGreaterThan(list.length);
  });
  it("joins the requests of a conversation, and begins anew after its summary: there never was anything in between", async () => {
    let main!: Chat;
    const o = await open({ before: async (server) => {
      main = new Chat(server, "Main", words(9000), 900);
      for (let k = 0; k < 7; k++) await main.say(300 + k * 40, 7000, 1);
      await main.compact(12_000, 2600, 16_000);
    } });
    const { page, world, speed, speedOver } = o, talk = () => {
      const { list, at } = roomOf(o), own = list.filter(([j]) => j.who === main);
      return { own, foot: ([j]: (typeof own)[number]) => at(contextOf(j), j.to, 0), color: members(page).get("Main")!.color };
    };
    /* its first answer after that comes from nowhere: only the floor tells who it is */
    void main.say(2000);
    await world.pass(8);
    await look(o);
    const now = talk(), before = now.own.at(-1)!, ways = speedOver.all("line", now.color);
    expect(ways.map(({ at, dashed }) => [dashed, far(at[0]!, now.foot(before)) < 0.5, nearest(at, before[1]) > 20])).toEqual([[true, true, true], [false, false, true]]);
    await world.pass(12);
    await world.play(async () => { for (let k = 0; k < 3; k++) await main.say(300 + k * 40, 3000, 1); });
    await world.pass(3);
    const { own, foot, color } = talk(), pairs = own.slice(1).map((b, i) => [own[i]!, b] as const);
    expect([...members(page).keys()]).toEqual(["Main", "Summary"]);
    const lines = speed.all("line", color), solid = lines.filter((q) => !q.dashed);
    /* dots that touch need no line */
    expect(pairs.map(([a, b]) => far(a[1], b[1]) < 9 || joined(solid, a[1], b[1]))).toEqual(pairs.map((_, i) => i !== 6));
    /* only the floor tells that it is the same one that goes on smaller */
    expect(solid.filter((q) => q.at.length > 2).map((q) => q.at.length)).toEqual([7, 4]);
    expect(lines.filter((q) => q.dashed).map((q) => q.at.map((p, i) => far(p, foot(pairs[6]![i as 0 | 1])) < 0.5))).toEqual([[true, true]]);
  });
  it("joins nothing that does not belong together: small requests stand alone", async () => {
    const { page, speed } = await open({ before: async (server) => {
      const main = new Chat(server, "Main", words(6000));
      for (let k = 0; k < 4; k++) { await main.say(300, 500, 1); await server.ask({ name: "title" }, words(300 + k * 50), 60); }
    } });
    const lines = (name: string) => { const { color } = members(page).get(name)!; return [speed.dots(color).length, speed.all("line", color).length > 0]; };
    expect([lines("Main"), lines("Small request")]).toEqual([[4, true], [4, false]]);
  });
  it("shows what writes where it is now, on its way from its last request, and in the key how fast it is", async () => {
    const o = await crewAt(), { page, world, server, speedOver, jobs, told, main } = o;
    void main.say(3400, 600);
    await world.pass(9);
    const job = jobs.at(-1)!, last = jobs.at(-2)!;
    /** Its context at a moment, between two looks at the server. */
    const known = (ms: number) => {
      const i = told.findIndex((q) => q.t - server.began >= ms);
      return scaleOf([told[i - 1]!, told[i]!].map((q) => [q.t - server.began, q.slots.find((s) => s.id === job.slot.id)!.n_prompt_tokens]))(ms);
    };
    /** `each` = what every token of it counts. */
    const check = async (speed: (j: Job) => number, each: number) => {
      await look(o);
      const { t, held, tps } = doing(o, job), { at, from, list, down } = roomOf(o, speed), { now, color } = members(page).get("Main")!;
      const place = at(held, t - server.began, tps * each), foot = at(held, t - server.began, 0), [, dot] = list.find(([j]) => j === last)!;
      expect(now).toBe(fmtRate(tps * each));
      expect(speedOver.dots("#ffffff").map((q) => far(q, place) < 0.5)).toEqual([true]);
      /* on the floor and in the air: from there it has come, and here it is */
      const [below, above] = speedOver.all("line", color).map((q) => q.at) as [Spot[], Spot[]];
      for (const [a, b] of [[below[0]!, at(contextOf(last), last.to, 0)], [below.at(-1)!, foot], [above[0]!, dot], [above.at(-1)!, place]] as const) expect(far(a, b)).toBeLessThan(0.5);
      /* in between as large and as fast as it was then, three seconds together */
      expect(below.length).toBeGreaterThan(3);
      below.slice(1, -1).forEach((q, i) => {
        const { ms, tokens } = from(q), was = (above[i + 1]![1] - q[1]) / down.k[3]! * 100 / each;
        expect(Math.abs(tokens - known(ms))).toBeLessThan(100);
        /* before that it was still reading */
        if (ms - 1500 > job.turn) expect(Math.abs(was - (known(ms + 1000) - known(ms - 1000)) / 2)).toBeLessThan(15);
      });
    };
    for (let k = 0; k < 3; k++) await check(speedOf, 1);
    await point(o, speedOver.dots("#ffffff")[0]!);
    expect(tip(page)).toMatch(/^Main, running now [\d.]+k tokens written, alone$/);
    /* it is still there while one looks at another one */
    const { held, t, tps } = doing(o, job), other = dotsOf(o).get(jobs[2]!)!, here = roomOf(o).at(held, t - server.began, tps);
    await point(o, other);
    expect([[other, here].map((q) => nearest(speedOver.dots("#ffffff"), q) < 0.5), speedOver.dots("#ffffff").length]).toEqual([[true, true], 2]);
    page.point(MAP, "pointerleave", 0, 0);
    /* how many steps it needs the server tells only at its end: until then as many for each token as in its last answer */
    page.click(button(page, ".landscape", "Steps/s"));
    await check(stepsOf, last.steps / last.gen);
    await world.pass(12);
    expect([dotsOf(o).size, speedOver.dots("#ffffff"), members(page).get("Main")!.now]).toEqual([jobs.length, [], ""]);
  });
  it("says of one that has to wait for room that it is paused, and leaves it where it was", async () => {
    const o = await crewAt(), { page, world, server, speedOver, jobs, main } = o;
    void main.say(3400, 600);
    await world.pass(5);
    await look(o);
    const job = jobs.at(-1)!, { held } = doing(o, job);
    server.pause(job);
    await look(o);
    await look(o);
    expect(members(page).get("Main")!.now).toBe("paused");
    const [place, ...more] = speedOver.dots("#ffffff"), { from } = roomOf(o);
    expect([more, Math.abs(from(place!).tokens - held) < 300]).toEqual([[], true]);
    await point(o, place!);
    expect(tip(page)).toBe("Main, running now paused, the context is full, alone");
    server.resume(job);
    await world.pass(8);
    expect(Number(members(page).get("Main")!.now)).toBeGreaterThan(100);
  });
  it("shows a prompt that is being read on the floor alone, and in the key how much of it has been read", async () => {
    const o = await open({ before: crew }), { page, world, server, speedOver, jobs } = o, prompt = 120_700, shown: string[] = [], sizes = new Set<number>();
    void new Chat(server, "guest", words(prompt - 700), 700).say(900);
    for (let k = 0; k < 14; k++) {
      await look(o);
      const { t, held } = doing(o, jobs.at(-1)!), now = [...members(page).values()].map((q) => q.now).join("");
      shown.push(now);
      if (now !== "reads") expect(Math.abs(parseInt(now) - held / prompt * 100)).toBeLessThan(1.6);
      if (parseInt(now) > 5) sizes.add(Math.round(roomOf(o).most / 1000));
      expect(speedOver.dots("#ffffff").map((q) => far(q, roomOf(o).at(held, t - server.began, 0)) < 0.5)).toEqual([true]);
      expect(speedOver.all("line")).toEqual([]);
    }
    /* as soon as one can tell how long it is there is room for all of it */
    expect([shown[0], shown.at(-1)!.endsWith("%"), [...sizes]]).toEqual(["reads", true, [150]]);
    /* and when its client gives it up nothing of it stays, nor does the time still end with now */
    const now = () => [speedOver.dots("#ffffff").length, speedOver.words.some((q) => q.text === "now")];
    expect(now()).toEqual([1, true]);
    server.stop(jobs.at(-1)!);
    await world.pass(3);
    expect(now()).toEqual([0, false]);
  });
  it("brings out everybody at his name in the key, and a click on it lists only his requests", async () => {
    const o = await open({ before: crew }), { page, world, speed, speedOver, jobs } = o, own = jobs.filter((j) => j.who!.name === "Agent 2").length;
    const name = () => members(page).get("Agent 2")!, listed = () => [dotsOf(o).size, page.$$(".requests tr.row").length, name().node.getAttribute("aria-pressed")];
    page.point(name().node, "pointerover", 100, 5);
    await world.pass(0.2);
    expect([speedOver.dots().length, speedOver.dots(name().color).length, speed.strength < 0.21]).toEqual([own, own, true]);
    /* the key lies over the chart: what is behind it is not meant */
    page.point(name().node, "pointermove", ...dotsOf(o).get(jobs[0]!)!);
    await world.pass(0.2);
    expect([speedOver.dots().length, tip(page)]).toEqual([own, ""]);
    page.point(MAP, "pointerover", 100, 150);
    await world.pass(0.2);
    expect([speedOver.dots().length, speed.strength > 0.9]).toEqual([0, true]);
    page.click(name().node);
    await world.pass(1.5);
    expect([...members(page).keys()]).toEqual(["Agent 2"]);
    expect(listed()).toEqual([own, own, "true"]);
    page.click(name().node);
    await world.pass(1.5);
    expect(listed()).toEqual([jobs.length, jobs.length, "false"]);
  });
  it("lists of several chats that share a name the one that runs, else the newest", async () => {
    const chats: Chat[] = [];
    const { page, world, speed, speedOver } = await open({ before: async (server) => {
      for (const n of [4, 3]) {
        const chat = new Chat(server, "chat of " + n, words(4000 + n * 1500), 700);
        for (let k = 0; k < n; k++) await chat.say(400, 900, 1);
        chats.push(chat);
        await server.clock.sleep(20);
      }
    } });
    const main = () => [...members(page).values()][0]!, names = () => [...members(page).keys()];
    const listed = async () => { page.click(main().node); await world.pass(1.5); return [speed.dots(main().color).length, page.$$(".requests tr.row").length]; };
    expect([names(), speed.dots(main().color).length]).toEqual([["Main"], 7]);
    expect(await listed()).toEqual([3, 3]);
    expect(await listed()).toEqual([7, 7]);
    /* one of them gets a name of its own: it does not stand for both */
    page.click(page.$(".tasks tr.row .name button"));
    Object.assign(page.$("dialog.ask input"), { value: "My book" });
    page.click(page.$("dialog.ask button[type=submit]"));
    await world.pass(1.5);
    expect([names(), speed.dots(main().color).length]).toEqual([["Main chats"], 7]);
    void chats[0]!.say(3000, 800);
    await world.pass(3);
    expect(await listed()).toEqual([4, 4]);
    /* and nobody else is shown then, though he is at work too */
    void chats[1]!.say(3000, 800);
    await world.pass(3);
    expect(speedOver.dots("#ffffff").length).toBe(1);
  });
  it("opens what is known of a request at a click, but not when the box is turned, and not at the double-click that turns it back", async () => {
    const o = await open({ before: crew }), { page, world } = o, [j, at] = [...dotsOf(o)][3]!;
    drag(o, MAP, at);
    await world.pass(0.2);
    expect(page.$$(".pop").length).toBe(0);
    await world.pass(0.2);
    expect(card(page)).toMatchObject(cardOf(j));
    page.press("Escape");
    for (let k = 0; k < 2; k++) { drag(o, MAP, at); await world.pass(0.1); }
    page.$(MAP).dispatchEvent(new MouseEvent("dblclick"));
    await world.pass(1);
    expect(page.$$(".pop").length).toBe(0);
    /* turned there and back again, so that the pointer is at the same one */
    drag(o, MAP, at, [40, 8], [0, 0]);
    await world.pass(0.5);
    expect(page.$$(".pop").length).toBe(0);
  });
  it("turns under the hand with all that is in it, and at a double-click back to where it was", async () => {
    const o = await open({ before: crew }), { page, world, speed } = o, was = speed.dots(), before = roomOf(o);
    drag(o, MAP, [100, 100], [30, 5], [60, 10]);
    await world.pass(0.4);
    const { list, across, down, off } = roomOf(o), [j, at] = list[7]!;
    expect(off).toBeLessThan(0.05);
    /* the wall behind goes to the right against what is in front, and one sees more of the floor */
    expect(across.k[2]).toBeLessThan(before.across.k[2]! - 1);
    expect(down.k[2]).toBeGreaterThan(before.down.k[2]! + 0.1);
    await point(o, at);
    expect(exact(o)[1]).toBe(whole(contextOf(j)) + " tokens");
    page.$(MAP).dispatchEvent(new MouseEvent("dblclick"));
    await world.pass(0.3);
    expect(nearest(speed.dots(), was[0]!)).toBeGreaterThan(0.1);
    await world.pass(0.5);
    expect(Math.max(...speed.dots().map((q, i) => far(q, was[i]!)))).toBeLessThan(0.01);
    /* however far one pulls: the floor is never seen from below, and the walls stand on it */
    for (const dy of [2000, -4000]) {
      drag(o, MAP, [100, 100], [0, dy]);
      await world.pass(0.1);
      const [floor, wall] = speed.all("area").map((q) => q.at) as [Spot[], Spot[]];
      expect([floor[3]![1] > floor[0]![1], wall[3]![1] < wall[0]![1]]).toEqual([true, true]);
    }
  });
  it("grows out of the flat chart without a jump, so that one sees what has become what", async () => {
    const o = await open({ before: crew, store: FLAT }), { page, world, speed } = o, pictures = [speed.dots()];
    const balls = () => speed.all("dot").filter((q) => q.color && q.color !== SHADE).map((q) => q.at[0]!), way = (from: Spot[], to: Spot[]) => Math.max(...to.map((q) => nearest(from, q)));
    page.click(button(page, ".landscape", "3D"));
    for (let k = 0; k < 24; k++) { await world.pass(0.033); pictures.push(balls()); }
    const steps = pictures.slice(1).map((q, i) => way(pictures[i]!, q));
    expect(Math.max(...steps)).toBeLessThan(25);
    expect(way(pictures[0]!, pictures.at(-1)!)).toBeGreaterThan(50);
    expect([steps.at(-1), roomOf(o).off < 0.05]).toEqual([0, true]);
  });
  it("of thousands shows the newest conversations in full, all others as dust, and between them how fast it usually was", async () => {
    const EACH = 20, MOST = 5000, RIDGE = "#14243a", rows = history({ talks: 260, each: EACH }), newest = rows.slice(-MOST);
    const o = await open({ store: { "local-llama-hud-period": "86400" }, kept: rows }), { page, world, speed, speedOver } = o, { color } = members(page).get("Main")!;
    expect(speedOver.words.map((q) => q.text)).toEqual(expect.arrayContaining(["newest 5,000 of 5,200 requests", "white lines: usual speed when alone"]));
    const grain = (q: Mark) => q.what === "box" && q.color === color && q.at[1]![0] - q.at[0]![0] === 2;
    const balls = speed.dots(color), dust = speed.marks.filter(grain).map(({ at: [a, b] }): Spot => [(a![0] + b![0]) / 2, (a![1] + b![1]) / 2]);
    /* whole conversations: a line that begins in the middle of one would be torn */
    expect([balls.length % EACH, balls.length >= 6 * EACH, balls.length + dust.length]).toEqual([0, true, MOST]);
    /* without work the axis of time goes on only by a narrow gap: so a place is made of the context, the speed, the work before it and the breaks */
    let work = 0;
    const places = newest.map((x, i) => {
      const before = i % EACH ? newest[i - 1]!.t : x.t - (x.gen / x.tps + x.readSec) * 1000;
      work += x.t - before;
      return [1, x.ctx / 1000, x.tps / 100, work / 1e6, Math.floor(i / EACH) / 100];
    });
    const { across, down, at, off } = fits(places.slice(0, dust.length), dust);
    expect(off).toBeLessThan(0.6);
    expect(Math.max(...places.slice(dust.length).map((x) => nearest(balls, at(x))))).toBeLessThan(0.2);
    /* from the first of them (0) to the last one (1) the axis of time goes this way */
    const [a, b] = [across.k, down.k] as [number[], number[]], end = places.at(-1)!, [dx, dy] = [a, b].map((k) => k[3]! * end[3]! + k[4]! * end[4]!) as [number, number];
    /** How far on it a place on the floor is, and what a line says that stands so far from the wall. */
    const depthOf = ([x, y]: Spot) => ((y - b[0]!) * a[1]! - (x - a[0]!) * b[1]!) / (dy * a[1]! - dx * b[1]!);
    const told = (line: Spot[], depth: number) => line.map(([x, y]): Spot => {
      const ctx = (x - a[0]! - depth * dx) / a[1]!;
      return [ctx * 1000, (y - b[0]! - b[1]! * ctx - depth * dy) / b[2]! * 100];
    });
    const usual = (line: Spot[], list: Kept[]) => Math.abs(fasterThan(line, list.map((x) => [x.ctx, x.tps])) - 0.5) < 0.07;
    /* on the wall behind is the usual speed of them all */
    const [wall, , ...lines] = speed.all("line", "#d3e8ff").map((q) => q.at) as [Spot[], Spot[]], corner = speed.all("area")[0]!.at[0]!;
    expect(usual(told(wall, depthOf(corner)), newest)).toBe(true);
    /* and a ridge for every ninth of them: as many were faster as were slower, what gets slower falls, and it hides what is behind it and nothing else */
    const order = speed.marks.filter((q) => q.color === RIDGE || grain(q)), ridges = speed.all("area", RIDGE).map((q) => q.at);
    const behind = order.flatMap((q, i) => (q.color === RIDGE ? [order.slice(0, i).filter((p) => p.color !== RIDGE).length] : []));
    expect([ridges.length, lines.length]).toEqual([9, 8]);
    ridges.forEach((ridge, r) => {
      const top = ridge.slice(0, -2), depth = depthOf(ridge.at(-1)!);
      expect(depth).toBeCloseTo((r + 0.5) / 9, 1);
      expect(Math.abs(behind[r]! / MOST - (r + 0.5) / 9)).toBeLessThan(0.02);
      expect(usual(told(top, depth), newest.slice(Math.round(r * MOST / 9), Math.round((r + 1) * MOST / 9)))).toBe(true);
      expect(top[0]![1]).toBeLessThan(top.at(-1)![1]);
    });
    /* from either side what is further up on the floor is further away and comes first: the newest are before all others, or behind them */
    const drawnNow = () => {
      const feet = speed.all("area", RIDGE).map((q) => q.at.at(-1)![1]), first = speed.marks.findIndex((q) => q.what === "dot" && q.color === color);
      return [feet.length, feet.every((y, i) => !i || y > feet[i - 1]!), first > speed.marks.findLastIndex((q) => q.color === RIDGE)];
    };
    expect(drawnNow()).toEqual([9, true, true]);
    drag(o, MAP, [100, 100], [390, 0]);
    await world.pass(0.1);
    expect(drawnNow()).toEqual([9, true, false]);
  });
  it("of some hundreds draws the older conversations as thin lines, and of all others the nearer one over what is behind it", async () => {
    const EACH = 20, rows = history({ talks: 50, each: EACH }), { page, speed } = await open({ store: { "local-llama-hud-period": "86400" }, kept: rows }), { color } = members(page).get("Main")!;
    /* they are stronger than the shadows on the floor */
    const dust = speed.all("box", color).filter(({ alpha, at: [a, b] }) => alpha > 0.5 && b![0] - a![0] === 2), grains = dust.map(({ at: [a, b] }): Spot => [(a![0] + b![0]) / 2, (a![1] + b![1]) / 2]);
    const thin = speed.all("line", color).filter((q) => q.alpha > 0.07 && q.alpha <= 0.5 && q.at.every((p) => nearest(grains, p) < 1));
    const balls = speed.dots(color);
    expect([balls.length + grains.length, grains.length % EACH, grains.length > 300]).toEqual([rows.length, 0, true]);
    /* every request but the first one of each conversation is joined to the one before it */
    expect(thin.length).toBe(grains.length / EACH * (EACH - 1));
    /* of two that lie over each other the nearer one is that which stands further down */
    const stems = speed.all("box", color).filter(({ at: [a, b] }) => b![0] - a![0] === 1), feet = balls.map((q) => footOf(stems, q));
    const over = balls.flatMap((q, i) => balls.slice(0, i).flatMap((p, k) => (far(p, q) < 5 && Math.abs(feet[i]! - feet[k]!) > 1 ? [feet[i]! > feet[k]!] : [])));
    expect([over.length > 300, over.filter((right) => !right).length]).toEqual([true, 0]);
  });
});

describe("speed by context, flat", () => {
  /** One after the other, then two, three and five side by side. */
  const groups = () => open({ store: FLAT, before: async (server) => {
    let n = 0;
    const one = () => new Chat(server, "chat " + ++n, words(2000 + n * 3100), 700).say(900 + n * 40, 0, 2);
    for (const many of [1, 1, 1, 2, 2, 3, 5]) await Promise.all(Array.from({ length: many }, one));
  } });
  /** Where a context and a speed are, going by the numbers at the edges. The last one below has not always room at its own place. */
  function axes({ speed: { words: all } }: Opened) {
    const bottom = Math.max(...all.map((q) => q.y)), left = all.filter((q) => q.y < bottom).map((q) => [amount(q.text), q.y] as const);
    const below = all.filter((q) => q.y === bottom && !/tokens/.test(q.text)).map((q) => [amount(q.text), (q.left + q.right) / 2] as const);
    return { x: scaleOf(below), y: scaleOf(left), top: Math.max(...left.map(([v]) => v)) };
  }
  const colors = (page: Shown) => page.$$(".landscape .key i").map((i) => i.style.background);
  const company = (jobs: Job[], j: Job) => jobs.filter((q) => q.from < j.to && q.to > j.from).length;

  it("puts every request where its context and its speed are, in the colour that the key gives to so many at once", async () => {
    const o = await groups(), { speed, page, jobs } = o, { x, y, top } = axes(o), many = jobs.map((j) => company(jobs, j));
    expect(page.$$(".landscape .key span").map((s) => s.textContent)).toEqual(["alone", "2", "3", "4+"]);
    expect(many).toEqual([1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 5, 5, 5, 5, 5]);
    expect(speed.dots().length).toBe(jobs.length);
    jobs.forEach((j, i) => {
      const own = speed.dots(colors(page)[Math.min(4, many[i]!) - 1]);
      expect(nearest(own, [x(contextOf(j)), y(speedOf(j))]), `request ${i}`).toBeLessThan(2);
    });
    /* they fill the chart, and none is beyond its scale */
    const most = Math.max(...jobs.map(speedOf));
    expect([top > most, top < most * 1.3]).toEqual([true, true]);
  });
  it("says of the request under the pointer what the server knows of it, and a click opens the rest at once", async () => {
    const o = await groups(), { page, world, server, jobs, speed } = o, { x, y } = axes(o), place = (j: Job): Spot => [x(contextOf(j)), y(speedOf(j))];
    for (const j of jobs) {
      await point(o, place(j));
      const many = company(jobs, j), [, moment, ...figures] = /^.+, (\S+) speed (\S+) tok\/s context (\S+) at once (\S+) Click for details$/.exec(tip(page))!;
      expect(figures).toEqual([fmtRate(speedOf(j)), short(contextOf(j)), many > 1 ? String(many) : "alone"]);
      expect(clocks(endOf(server, j))).toContain(moment);
    }
    drag(o, MAP, place(jobs[8]!));
    await world.pass(0.05);
    expect(card(page)).toMatchObject({ ...cardOf(jobs[8]!), "At the same time": "up to 3 requests" });
    /* where nothing is there is nothing to say */
    page.press("Escape");
    await point(o, Array.from({ length: 40 }, (_, i): Spot => [60 + i * 10, 20]).find((q) => nearest(speed.dots(), q) > 15)!);
    expect([tip(page), page.$(MAP).style.cursor]).toEqual(["", ""]);
  });
  it("rings what writes now, with its name and its speed", async () => {
    const o = await crewAt({ store: FLAT }), { page, world, speedOver, jobs, main } = o;
    void main.say(3400, 600);
    await world.pass(4);
    for (let k = 0; k < 3; k++) {
      await look(o);
      const { held, tps } = doing(o, jobs.at(-1)!), { x, y } = axes(o), rings = speedOver.all("area").map((q) => q.at[0]!), [name, figure] = speedOver.words as [Word, Word];
      expect(rings.map((q) => far(q, [x(held), y(tps)]) < 2)).toEqual([true]);
      expect([name.text, figure.text, beside({ ...name, right: figure.right }, rings[0]!) < 16]).toEqual(["Main", fmtRate(tps), true]);
    }
    await point(o, speedOver.all("area")[0]!.at[0]!);
    const { held, tps } = doing(o, jobs.at(-1)!);
    expect(tip(page)).toBe(`Main, running now writes ${fmtRate(tps)} tok/s context ${short(held)} written ${short(held - size(main.text))} at once alone`);
    expect(page.$(".tip-grid i").style.background).toBe(colors(page)[0]);
    void new Chat(o.server, "other", words(9000)).say(3000);
    await world.pass(3);
    expect([page.$(".tip-grid i").style.background, tip(page).endsWith(' at once 2')]).toEqual([colors(page)[1], true]);
    await world.pass(25);
    expect([speedOver.all("area").length, tip(page)]).toEqual([0, ""]);
  });
  it("writes no name and no speed over another one nor over a ring, however close to each other they are", async () => {
    const o = await open({ store: FLAT, before: crew }), { server, speedOver } = o, shown: number[] = [];
    for (let k = 0; k < 6; k++) void new Chat(server, "chat " + k, words(2000 + k * 500), 600).say(2500);
    for (let k = 0; k < 10; k++) {
      await look(o);
      const rings = speedOver.all("area").map((q) => q.at[0]!);
      expect([crossing(speedOver), speedOver.words.filter((w) => rings.some((q) => beside(w, q) < 5)).map((w) => w.text)]).toEqual([[], []]);
      shown.push(speedOver.words.length);
    }
    /* of most of them there is something to read */
    expect(Math.max(...shown)).toBeGreaterThan(6);
  });
  it("draws a line through the middle of those that ran alone, and one of those that had company", async () => {
    const rows = history({ talks: 3, each: 30 }, { talks: 3, each: 30, par: 2, tps: 170 }), o = await open({ store: { ...FLAT, "local-llama-hud-period": "1800" }, kept: rows });
    const { page, speed } = o, { x, y } = axes(o), [alone, two] = colors(page) as [string, string], back = (scale: (v: number) => number, px: number) => (px - scale(0)) / (scale(1) - scale(0));
    expect(speed.dots().length).toBe(rows.length);
    for (const [color, par] of [[alone, undefined], [two, 2]] as const) {
      const [line, ...more] = speed.all("line", color).map(({ at }) => at.map((q): Spot => [back(x, q[0]), back(y, q[1])]));
      expect(more).toEqual([]);
      expect(Math.abs(fasterThan(line!, rows.filter((q) => q.par === par).map((q) => [q.ctx, q.tps])) - 0.5)).toBeLessThan(0.12);
    }
  });
  it("follows what is faster than all before only when it stays so, and goes back when nothing has been so for a while", async () => {
    const o = await crewAt({ store: FLAT }), { world, server, speedOver, jobs, main } = o;
    /** The highest number at the edge, and whether the ring stands where it belongs or at the upper edge. */
    const after = async (wait: number) => {
      await world.pass(wait);
      const { top, y } = axes(o), [, ring] = speedOver.all("area")[0]!.at[0]!;
      return [top, Math.abs(ring - y(doing(o, jobs.at(-1)!).tps)) < 2 ? "in its place" : ring === 6 ? "at the edge" : ring];
    };
    server.drag = 1.9;
    void main.say(5000, 600);
    expect(await after(3)).toEqual([300, "at the edge"]);
    expect(await after(3)).toEqual([400, "in its place"]);
    server.drag = 0.5;
    server.settle();
    expect(await after(9)).toEqual([400, "in its place"]);
    expect(await after(9)).toEqual([300, "in its place"]);
  });
  it("tells the steps instead of the tokens: those of the machine alone", async () => {
    const o = await open({ before: crew, store: FLAT }), { page, world, speed, jobs } = o;
    page.click(button(page, ".landscape", "Steps/s"));
    await world.pass(0.1);
    const { x, y } = axes(o);
    expect(speed.dots().length).toBe(jobs.length);
    for (const j of jobs) {
      const at: Spot = [x(contextOf(j)), y(stepsOf(j))];
      expect(nearest(speed.dots(), at)).toBeLessThan(2);
      await point(o, at);
      expect(tip(page)).toContain(` steps ${fmtRate(stepsOf(j))} per second context ${short(contextOf(j))} `);
    }
    expect(world.local.get("local-llama-hud-ctx-mode")).toBe("steps");
  });
  it("tells what lies under a resting pointer when another stretch of time is chosen", async () => {
    const o = await open({ store: FLAT, before: async (server) => { await new Chat(server, "large", words(52_000), 600).say(900); await server.clock.sleep(400); await crew(server); } });
    const { page, world, jobs } = o, j = jobs[3]!, small = axes(o), at: Spot = [small.x(contextOf(j)), small.y(speedOf(j))];
    await point(o, at);
    expect(tip(page)).toContain(` context ${short(contextOf(j))} `);
    page.press("3");
    await world.pass(1.5);
    /* the scale is another one now, so it is somebody else, or nobody */
    const { x, y } = axes(o), list = jobs.map((q) => ({ q, d: far([x(contextOf(q)), y(speedOf(q))], at) })).sort((a, b) => a.d - b.d);
    expect(list[0]!.q).not.toBe(j);
    expect(tip(page)).toEqual(list[0]!.d < 13 ? expect.stringContaining(` context ${short(contextOf(list[0]!.q))} `) : "");
  });
  it("says why there is nothing to see", async () => {
    const { page, world, speed } = await open({ before: async (server) => {
      const chat = new Chat(server, "Main", words(3000), 300);
      for (let k = 0; k < 4; k++) await chat.say(20, 200, 1);
      await server.clock.sleep(70);
    } });
    const said = async (wait: number) => { await world.pass(wait); return speed.words.map((q) => q.text); };
    expect(speed.dots(members(page).get("Main")!.color).length).toBe(4);
    page.click(button(page, ".landscape", "Steps/s"));
    expect(await said(0.1)).toEqual(["the answers were too short to tell the steps"]);
    page.click(button(page, ".landscape", "tok/s"));
    page.press("1");
    expect(await said(1.5)).toEqual(["no requests in this period"]);
    page.press("2");
    await world.pass(1.5);
    page.click(members(page).get("Main")!.node);
    page.press("1");
    expect(await said(1.5)).toEqual(["no requests of this conversation in this period"]);
  });
});

/* ── tokens by hour ── */
const GEN = "#58a6ff", READ = "#e06c9f", TOOLS = "#5d6b7d", /** The sums of the hours beside the map. */ BY_HOUR = "#3b6ea8", /** The numbers at the edges. */ NUMBERS = "#738397";
const HOUR = 3_600_000, COLUMNS = { "local-llama-hud-hours": "day" };
interface Sum { gen: number; read: number; cached: number; n: number; model: number; tools: number }
/** What really was from one moment to another: the tokens of what has ended then, and the seconds in which the model was at work and in which only the client was,
 * looked up every tenth of a second. A pause of more than two minutes is none of its tools, it is a break. */
function truthOf({ server, jobs, world }: Opened): (from: number, to: number) => Sum {
  const now = Math.round((world.now - server.began) / 100), used = new Uint8Array(now), at = (t: number) => Math.min(now, Math.max(0, Math.round((t - server.began) / 100)));
  for (const j of jobs) used.fill(1, at(server.began + j.from), at(endOf(server, j)));
  let last = used.indexOf(1);
  for (let i = last; i < now; i++) if (used[i] === 1) {
    if (i - last > 1 && i - last <= 1201) used.fill(2, last + 1, i);
    last = i;
  }
  /* how many there were of each up to every moment */
  const [model, tools] = [1, 2].map((what) => {
    const sum = new Uint32Array(now + 1);
    for (let i = 0; i < now; i++) sum[i + 1] = sum[i]! + (used[i] === what ? 1 : 0);
    return (from: number, to: number) => (sum[at(to)]! - sum[at(from)]!) / 10;
  }) as [(from: number, to: number) => number, (from: number, to: number) => number];
  return (from, to) => {
    const own = jobs.filter((j) => endOf(server, j) >= from && endOf(server, j) < to), sum = (f: (j: Job) => number) => own.reduce((n, j) => n + f(j), 0);
    return { gen: sum((j) => j.gen), read: sum((j) => j.read), cached: sum((j) => j.cached), n: own.length, model: model(from, to), tools: tools(from, to) };
  };
}
function tokensOf(o: Opened): (from: number, to: number) => Spot { const truth = truthOf(o); return (from, to) => { const { gen, read } = truth(from, to); return [gen, read]; }; }
type Stretch = readonly [from: number, to: number];
/** The last 24 full hours, and the last 30 days. */
function lastHours(now: number): Stretch[] {
  const at = new Date(now).setMinutes(0, 0, 0);
  return Array.from({ length: 24 }, (_, i) => [at - (23 - i) * HOUR, at - (22 - i) * HOUR]);
}
function lastDays(now: number): Stretch[] {
  const begin = (back: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); };
  return Array.from({ length: 30 }, (_, i) => [begin(29 - i), begin(28 - i)]);
}
/** What stands below a column. */
const pad = (n: number): string => String(n).padStart(2, "0"), hourName = (t: number): string => (new Date(t).getHours() ? pad(new Date(t).getHours()) : day(t));
const dayName = (now: number) => (t: number): string => (t === lastDays(now)[29]![0] ? "today" : day(t));
/** "23m 05s" in seconds, and whether that is so many: from an hour on it is told in minutes. */
const UNITS: Record<string, number> = { d: 86_400, h: 3600, m: 60, s: 1 }, seconds = (text: string): number => [...text.matchAll(/([\d.]+)([dhms])/g)].reduce((n, [, v, u]) => n + Number(v) * UNITS[u!]!, 0);
const about = (text: string, v: number): boolean => Math.abs(seconds(text) - v) < (v > 3595 ? 61 : 3);
/** What all of it comes to, above the chart. */
const sums = (page: Shown): Record<string, string> => Object.fromEntries(page.$$(".activity .sums > span").map((s) => {
  const b = s.querySelector("b")!.textContent;
  return [s.textContent.slice(0, -b.length).trim(), b];
}));
interface Reading {
  /** The lower and the upper part of a column, and the colour of the upper one. */
  of: (from: number, to: number) => Spot; upper?: string;
  /** What has to stand below it, and whether a text is the figure over it. */
  name?: (from: number) => string; same?: (text: string, v: number) => boolean;
  /** How much a number at the edge is. */
  unit?: (text: string) => number;
  /** How many columns there are, if the list has only the last of them. */
  count?: number;
}
/** The columns read by somebody who goes by the numbers at their edges and knows what really was: what is wrong with them. */
function wrongColumns({ hours: { words: all, marks } }: Opened, list: readonly Stretch[], more: Reading): string[] {
  const { of, name = hourName, upper = READ, unit = amount, same = (text, v) => text === short(v), count = list.length } = more, wrong: string[] = [];
  const bottom = Math.max(...all.map((q) => q.y)), [grid] = marks.filter((q) => q.what === "box" && q.color === "#1f2a37"), [l, r] = [grid!.at[0]![0], grid!.at[1]![0]];
  const column = (px: number) => Math.floor((px - l) / (r - l) * count) - count + list.length, middle = (q: Word) => (q.left + q.right) / 2;
  const y = scaleOf(all.filter((q) => q.right < l && q.y < bottom).map((q) => [unit(q.text), q.y]));
  const parts = list.map(([from, to]) => of(from, to)), totals = parts.map(([a, b]) => a + b), names = list.map(([from]) => name(from));
  parts.forEach(([low, high], i) => {
    for (const [color, from, to] of [[GEN, 0, low], [upper, low, low + high]] as const) {
      const own = marks.filter((q) => q.what === "area" && q.color === color && column((q.at[0]![0] + q.at[2]![0]) / 2) === i);
      const is = own.map((q) => [q.at[2]![1], q.at[0]![1]].map(Math.round)), shall = to > from ? [[y(from), y(to)].map(Math.round)] : [];
      const right = is.length === shall.length && is.every((q, n) => q.every((v, end) => Math.abs(v - shall[n]![end]!) <= 2));
      if (!right) wrong.push(`${names[i]}: ${JSON.stringify(is)} instead of ${JSON.stringify(shall)}`);
    }
  });
  /* a text stands over the middle of its column, unless the border of the chart is in its way */
  const own = all.filter((q) => column(middle(q)) >= 0 && q.right > l), right = (q: Word, i: number) => (q.y === bottom ? q.text === names[i] : same(q.text, totals[i]!));
  const under = (q: Word) => (q.right > r ? list.map((_, i) => i).filter((i) => i >= column(q.left)) : [column(middle(q))]);
  for (const q of own) if (!under(q).some((i) => right(q, i))) wrong.push(`${q.text} at ${names[column(middle(q))]}, where ${totals[column(middle(q))]} is`);
  if (count > list.length) return wrong;
  const most = Math.max(...totals);
  if (!own.some((q) => q.y < bottom && under(q).includes(totals.indexOf(most)))) wrong.push("no figure over the highest");
  if (y(most) < 5 || y(most) > bottom / 2) wrong.push("they do not fill the chart");
  return wrong;
}
/** Which of so many columns are lit up. */
const lit = ({ hours }: Opened, count = 24): number[] =>
  hours.all("box", "rgba(201,214,232,.1)").map(({ at: [a, b] }) => Math.round(((a![0] + b![0]) / 2 - 36) / 440 * count - 0.5));
/** Three days on which somebody has worked now and then, but never at night. */
async function threeDays(server: Server, { chance: c, clock: time }: Stage): Promise<void> {
  for (const until = time.now + 3 * 24 * HOUR; time.now < until - HOUR;) {
    const hour = new Date(time.now).getHours();
    if (hour < 8 || hour > 21) { await time.sleep(1800); continue; }
    const chat = new Chat(server, "chat at " + time.now, words(c.whole(3000, 12_000)), 600);
    for (let k = c.whole(3, 7); k; k--) await chat.say(c.whole(300, 3000), c.whole(300, 6000), c.between(1, 90));
    await time.sleep(c.between(1500, 9000));
  }
}
/** They begin at three in the afternoon wherever one is: so there is something in the last hours, and it is the same in every time zone. */
const THREE_DAYS = { from: new Date(2030, 0, 7, 15, 0, 20).getTime(), before: threeDays };
/** The hours in the map, and where its days and its hours are. */
function mapOf({ hours }: Opened): { cells: Mark[]; xs: number[]; ys: number[] } {
  const cells = hours.all("box").filter((q) => q.color !== GEN && q.color !== BY_HOUR);
  const places = (k: 0 | 1) => [...new Set(cells.map((q) => q.at[0]![k]))].sort((a, b) => a - b);
  return { cells, xs: places(0), ys: places(1) };
}
/** The map against the truth: an hour is the brighter the more there was, with the sums of the days below and those of the hours beside. */
function wrongMap(o: Opened, of: (from: number, to: number) => number): string[] {
  const { hours, world } = o, list = lastDays(world.now), { cells, xs, ys } = mapOf(o);
  if (xs.length !== 30 || ys.length !== 24 || cells.length !== 720) return [`${cells.length} hours on ${xs.length} days`];
  const real = list.map(([from]) => ys.map((_, h) => { const t = new Date(from).setHours(h); return of(t, t + HOUR); })), wrong: string[] = [];
  const light = (color: string) => [1, 3, 5].reduce((s, i) => s + parseInt(color.slice(i, i + 2), 16), 0), EMPTY = light("#151d28");
  const all = cells.map(({ color, at: [a] }) => {
    const [d, h] = [xs.indexOf(a![0]), ys.indexOf(a![1])];
    return { name: `${h}:00 of day ${d}`, much: real[d]![h]!, light: light(color) };
  });
  const busy = all.filter((q) => q.much);
  for (const q of all) {
    const right = q.much ? !busy.some((p) => p.much < q.much * 0.98 && p.light >= q.light) : q.light === EMPTY;
    if (!right) wrong.push(`${q.name} with ${q.much} is ${q.light} bright`);
  }
  /* the longest of the bars at the edges is the largest sum, and all others are measured by it */
  for (const [sizes, color, along, places] of [
    [real.map((q) => q.reduce((a, b) => a + b, 0)), GEN, 1, xs], [ys.map((_, h) => real.reduce((a, q) => a + q[h]!, 0)), BY_HOUR, 0, ys],
  ] as const) {
    const bars = hours.all("box", color).map(({ at: [a, b] }) => ({ at: a![1 - along]!, long: b![along] - a![along] })), most = Math.max(...bars.map((q) => q.long));
    sizes.forEach((v, i) => {
      const is = bars.find((p) => Math.abs(p.at - places[i]!) < 1.5)?.long ?? 0, shall = v && Math.max(1, v / Math.max(...sizes) * most);
      if (Math.abs(is - shall) > 0.2) wrong.push(`the sum ${i} is ${is} long instead of ${shall}`);
    });
  }
  return busy.length > 15 ? wrong : ["hardly anything has happened"];
}
/** What is seen at a place: the last of the areas that were drawn over it, as its number. */
function seenAt(areas: readonly Mark[], [x, y]: Spot): number {
  return areas.findLastIndex(({ at }) => at.reduce((inside, [u, v], i) => {
    const [p, q] = at.at(i - 1)!;
    return (v > y) !== (q > y) && x < (p - u) * (y - v) / (q - v) + u ? !inside : inside;
  }, false));
}
/** The roofs of the bars, each with its place among the areas: of every bar first the sides are drawn, and before all of them the floor and the walls. */
function roofsOf({ hours }: Opened) {
  const areas = hours.all("area").filter((q) => q.color.startsWith("#")), upright = ({ at }: Mark) => at.some(([x], i) => Math.abs(x - at.at(i - 1)![0]) < 1e-6);
  const roofs = areas.flatMap((q, i) => {
    if (i < 3 || upright(q)) return [];
    const [a, b, c] = q.at as [Spot, Spot, Spot], at: Spot = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
    return [{ i, at, sides: [far(a, b), far(b, c)] as const }];
  });
  return { areas, roofs };
}
/** The bars of the town against the truth: every hour has one where its day and its hour are, as high as its tokens, and what one sees at a place is what one is
 * told there. `every` = the pointer goes only to every so many of them. */
async function wrongBars(o: Opened, every = 1): Promise<string[]> {
  o.page.point(HOURS, "pointerleave", 0, 0);
  await o.world.pass(0.03);
  const { areas, roofs } = roofsOf(o), list = lastDays(o.world.now), of = tokensOf(o), told = new Map<number, { d: number; hour: number; much: string }>(), wrong: string[] = [];
  const all = list.flatMap(([from], d) => Array.from({ length: 24 }, (_, hour) => { const t = new Date(from).setHours(hour), [a, b] = of(t, t + HOUR); return { d, hour, tokens: a + b }; }));
  const real = all.filter((q) => q.tokens);
  /* the figures of the highest ones, and only of those of which one sees the roof */
  const figures = o.hoursOver.words.filter((q) => q.color !== NUMBERS && /^[\d.]+[kM]?$/.test(q.text));
  for (let k = 0; k < roofs.length; k += every) {
    o.page.point(HOURS, "pointermove", ...roofs[k]!.at);
    await o.world.pass(0.03);
    const [much, hour, on] = o.hoursOver.words.map((q) => q.text) as [string, string, string];
    told.set(k, { much, hour: parseInt(hour), d: list.findIndex(([from]) => day(from) === on) });
  }
  /* those of which one sees the roof tell where all of them have to stand */
  const free = [...told].flatMap(([k, { d, hour, much }]) => {
    const { i, at } = roofs[k]!, q = real.find((p) => p.d === d && p.hour === hour);
    if (seenAt(areas, at) !== i) return [];
    if (q && short(q.tokens) === much) return [{ ...q, at }];
    wrong.push(`${much} at ${hour}:00 of day ${d}`);
    return [];
  });
  const row = (q: (typeof real)[number]) => [1, q.hour, q.d, q.tokens / 1e4], { across, down, off, at: place } = fits(free.map(row), free.map((q) => q.at));
  const own = roofs.map(({ at }) => real.find((q) => far(at, place(row(q))) < 0.1));
  if (off > 0.05 || Math.abs(across.k[3]!) > 0.01) wrong.push("they do not stand in rows, or are not as high as their tokens");
  /* there is a little room between an hour and the next one, and between a day and the next one */
  if (roofs.some((q) => q.sides.some((l, k) => l > 0.99 * Math.hypot(across.k[k + 1]!, down.k[k + 1]!)))) wrong.push("they stand in each other's way");
  if (roofs.length !== real.length || new Set(own).size !== real.length) wrong.push(`${roofs.length} bars for ${real.length} hours`);
  for (const q of figures) {
    const above = ([x, y]: Spot) => Math.abs((q.left + q.right) / 2 - x) < 1.1 && y > q.y && y - q.y < 14;
    if (!roofs.some(({ i, at }, k) => above(at) && short(own[k]?.tokens ?? 0) === q.text && seenAt(areas, at) === i)) wrong.push(`${q.text} stands over nothing that one sees`);
  }
  if (figures.length < 3) wrong.push("hardly a figure over the highest");
  /* on the walls the busiest day of every hour, and the busiest hour of every day */
  const walls = o.hours.all("area", "rgba(88,166,255,0.13)").map(({ at: [a, , , b] }) => (a![1] - b![1]) / -down.k[3]! * 1e4);
  const busiest = (k: "hour" | "d") => [...new Set(real.map((q) => q[k]))].sort((a, b) => a - b).map((v) => Math.max(...real.filter((q) => q[k] === v).map((q) => q.tokens)));
  const most = [...busiest("hour"), ...busiest("d")], right = walls.length === most.length && walls.every((v, i) => Math.abs(v - most[i]!) < most[i]! * 0.01 + 100);
  if (!right) wrong.push(`the shadows are ${walls.map(Math.round).join()} instead of ${most.join()}`);
  for (const [k, { hour, d }] of told) {
    const seen = seenAt(areas, roofs[k]!.at), top = own[roofs.findIndex(({ i }) => i >= seen)];
    if (top?.hour !== hour || top.d !== d) wrong.push(`one sees ${top?.hour}:00 of day ${top?.d} and is told of ${hour}:00 of day ${d}`);
  }
  return wrong;
}

describe("tokens by hour", () => {
  it("has a column for each of the last 24 hours and of the last 30 days, as high as its tokens: those that were read on top of those that were written", async () => {
    const o = await open(THREE_DAYS), { page, world } = o, truth = truthOf(o), of = tokensOf(o);
    const all = (from: number) => { const { gen, read, cached } = truth(from, world.now); return { generated: short(gen), read: short(read), "from cache": short(cached) }; };
    page.click(button(page, ".activity", "24 hours"));
    await world.pass(0.1);
    expect(wrongColumns(o, lastHours(world.now), { of })).toEqual([]);
    expect([page.text(".activity h2"), sums(page)]).toEqual(["Tokens by hour", all(lastHours(world.now)[0]![0])]);
    page.click(button(page, ".activity", "30 days"));
    await world.pass(0.1);
    expect(wrongColumns(o, lastDays(world.now), { of, name: dayName(world.now) })).toEqual([]);
    expect([page.text(".activity h2"), sums(page), crossing(o.hours)]).toEqual(["Tokens by day", all(0), []]);
  });
  it("tells the time as well: that of the model, and on top of it that in which only the client was at work", async () => {
    const o = await open(THREE_DAYS), { page, world } = o, truth = truthOf(o);
    const of = (from: number, to: number): Spot => { const { model, tools } = truth(from, to); return [model, tools]; };
    page.click(button(page, ".activity", "Time"));
    for (const [name, list, title] of [["24 hours", lastHours(world.now), "Time by hour"], ["30 days", lastDays(world.now), "Time by day"]] as const) {
      page.click(button(page, ".activity", name));
      await world.pass(0.1);
      expect(wrongColumns(o, list, { of, name: list.length === 24 ? hourName : dayName(world.now), upper: TOOLS, unit: seconds, same: about })).toEqual([]);
      const [model, tools] = of(list[0]![0], world.now), { model: a, tools: b } = sums(page) as { model: string; tools: string };
      expect([page.text(".activity h2"), about(a, model), about(b, tools), crossing(o.hours)]).toEqual([title, true, true, []]);
    }
  });
  it("tells the time in hours where it comes to hours", async () => {
    const rows = history({ talks: 120, each: 40 }), o = await open({ kept: rows, store: { "local-llama-hud-hours": "month", "local-llama-hud-activity": "time" } }), { world, hours } = o;
    const work = rows.map((x, i) => {
      const model = x.gen / x.tps + x.readSec, pause = i ? (x.t - rows[i - 1]!.t) / 1000 - model : Infinity;
      return { t: x.t, model, tools: pause <= 120 ? pause : 0 };
    });
    const of = (from: number, to: number) => work.filter((q) => q.t >= from && q.t < to).reduce(([a, b], q): Spot => [a + q.model, b + q.tools], [0, 0]);
    expect(wrongColumns(o, lastDays(world.now), { of, name: dayName(world.now), upper: TOOLS, unit: seconds, same: about })).toEqual([]);
    expect(hours.words.filter((q) => /^\dh$/.test(q.text)).length).toBeGreaterThan(1);
  });
  it("has sharp edges on every screen, and figures only where there is room for them", async () => {
    vi.stubGlobal("devicePixelRatio", 1.5);
    /* the same in every hour */
    const [one] = history({ talks: 1, each: 1 }) as [Kept], kept = Array.from({ length: 24 }, (_, i) => ({ ...one, gen: 1200, read: 5000 + i, t: -i * HOUR - 600_000 }));
    const { hours } = await open({ from: new Date(2030, 0, 8, 12, 50).getTime(), kept, store: COLUMNS }), edges = hours.all("area").flatMap((q) => q.at.flat());
    expect(edges.length).toBe(24 * 2 * 4 * 2);
    expect(edges.filter((v) => Math.abs(v - Math.round(v)) > 1e-6)).toEqual([]);
    expect([crossing(hours), hours.words.filter((q) => q.text.startsWith('6.2')).length > 3]).toEqual([[], true]);
  });
  it("shines the brighter in the map the more there was, with the sums of the days below and those of the hours beside", async () => {
    const o = await open({ ...THREE_DAYS, store: { "local-llama-hud-hours-3d": "off" } }), { page, world } = o, truth = truthOf(o), all = truth(0, world.now);
    expect(wrongMap(o, (from, to) => { const { gen, read } = truth(from, to); return gen + read; })).toEqual([]);
    expect(sums(page)).toEqual({ "generated and read": short(all.gen + all.read), "from cache": short(all.cached) });
    /* a colour tells one amount only: of the time that of the model */
    page.click(button(page, ".activity", "Time"));
    await world.pass(0.1);
    expect(wrongMap(o, (from, to) => truth(from, to).model)).toEqual([]);
    const { model, requests } = sums(page) as { model: string; requests: string };
    expect([about(model, all.model), requests]).toEqual([true, whole(all.n)]);
    /* an hour of yesterday can be clicked, but not one that is still to come */
    const { xs, ys } = mapOf(o), chosen: unknown[] = [];
    for (const [d, h] of [[29, 23], [28, 12]] as const) {
      const at: Spot = [xs[d]! + 3, ys[h]! + 3];
      await point(o, at, HOURS);
      const hand = page.$(HOURS).style.cursor;
      drag(o, HOURS, at);
      await world.pass(1.5);
      chosen.push([hand, page.hud.view.range]);
    }
    const noon = new Date(lastDays(world.now)[28]![0]).setHours(12);
    expect(chosen).toEqual([["", null], ["pointer", { from: noon, to: noon + HOUR }]]);
  });
  it("stands there as a town, and from every side what one sees is what one is told", async () => {
    const o = await open(THREE_DAYS);
    /* only the hours in which somebody has ever worked */
    expect(o.hoursOver.words.filter((q) => /^0[0-6]:00$/.test(q.text))).toEqual([]);
    expect(await wrongBars(o)).toEqual([]);
    drag(o, HOURS, [100, 100], [380, 0]);
    await o.world.pass(0.1);
    expect(await wrongBars(o, 3)).toEqual([]);
  });
  it("writes figures only over those bars of which one sees the roof", async () => {
    /* one three days ago, and a low one of yesterday that stands right behind that of today */
    const [one] = history({ talks: 1, each: 1 }) as [Kept], some = (tokens: number, ago: number): Kept => ({ ...one, gen: 1000, read: tokens - 1000, t: -ago * HOUR });
    const o = await open({ from: new Date(2030, 0, 10, 15).getTime(), kept: [some(60_000, 68.5), some(40_000, 26.5), some(100_000, 2.5)] });
    /* the last day comes first, and of so few the others some seconds later */
    await o.world.pass(5);
    const { areas, roofs } = roofsOf(o);
    expect(roofs.map(({ i, at }) => seenAt(areas, at) === i)).toEqual([true, false, true]);
    expect(o.hoursOver.words.filter((q) => q.color !== NUMBERS && q.text.endsWith('k')).map((q) => q.text)).toEqual(["100k", "60k"]);
  });
  it("lets the present hour grow with what is running, and does not jump when that has ended", async () => {
    const o = await open({ before: crew, store: COLUMNS }), { page, world, server, told, jobs } = o, shown: string[] = [];
    void new Chat(server, "late", words(40_000)).say(1600);
    page.point(HOURS, "pointermove", 467, 150);
    for (let k = 0; k < 9; k++) {
      await look(o);
      await look(o);
      const j = jobs.at(-1)!, slot = told.at(-1)!.slots.find((s) => s.id === j.slot.id)!, on = j.to === Infinity, { gen, read, n } = truthOf(o)(0, world.now);
      const all: Spot = [gen + (on ? slot.next_token[0].n_decoded : 0), read + (on ? slot.n_prompt_tokens_processed : 0)], [a, b] = all.map((v) => short(v));
      /* drawn anew only when it can be seen: half a pixel */
      expect(wrongColumns(o, lastHours(world.now).slice(-1), { of: () => all, count: 24, same: (text, v) => Math.abs(amount(text) / v - 1) < 0.006 })).toEqual([]);
      expect(sums(page)).toMatchObject({ generated: a, read: b });
      expect(tip(page)).toMatch(new RegExp(` generated ${a} read ${b} .* requests ${n + (on ? 1 : 0)} `));
      shown.push(on ? "runs" : "over");
    }
    expect([shown[0], shown.at(-1)]).toEqual(["runs", "over"]);
  });
  it("takes nothing from an hour that is over while its last request still runs", async () => {
    const full = new Date(2030, 0, 8, 12).getTime(), o = await open({
      from: full - 40_000, store: { ...COLUMNS, "local-llama-hud-activity": "time" },
      before: async (server) => { const chat = new Chat(server, "one", words(3000)); for (let k = 0; k < 3; k++) await chat.say(500, 300, 3); },
    });
    const { world, server, jobs } = o;
    void new Chat(server, "two", words(2000)).say(9000);
    await world.until(full - 2000);
    for (let k = 0; k < 8; k++) {
      await world.pass(3);
      await look(o);
      const truth = truthOf(o), of = (from: number, to: number): Spot => { const { model, tools } = truth(from, to); return [model, tools]; };
      expect(wrongColumns(o, lastHours(world.now).slice(-2), { of, upper: TOOLS, unit: seconds, same: about, count: 24 })).toEqual([]);
    }
    expect(jobs.at(-1)!.to).toBeLessThan(world.now - server.began - 3000);
  });
  it("shows the hour that is clicked on all charts, but not what of it is still to come", async () => {
    const o = await open({ ...THREE_DAYS, store: COLUMNS }), { page, world } = o, truth = truthOf(o), list = lastHours(world.now);
    const i = list.findIndex(([from, to]) => truth(from, to).n), at = (k: number): Spot => [36 + (k + 0.5) * 440 / 24, 200];
    drag(o, HOURS, at(i));
    await world.pass(1.5);
    expect(page.hud.view.range).toEqual({ from: list[i]![0], to: list[i]![1] });
    expect(page.$$(".requests tr.row").length).toBe(truth(...list[i]!).n);
    drag(o, HOURS, at(23));
    await world.pass(0.01);
    const { from, to } = page.hud.view.range!;
    expect([from, Math.abs(to - world.now) < 100]).toEqual([list[23]![0], true]);
    /* in the town only a bar leads anywhere, and there a second click may follow */
    page.click(button(page, ".activity", "Map"));
    page.press("Escape");
    await world.pass(1.5);
    const { at: roof } = roofsOf(o).roofs.at(-1)!;
    await point(o, roof, HOURS);
    const [, hour, on] = o.hoursOver.words.map((q) => q.text) as [string, string, string];
    const begin = new Date(lastDays(world.now).find(([t]) => day(t) === on)![0]).setHours(parseInt(hour));
    drag(o, HOURS, roof);
    await world.pass(0.2);
    expect(page.hud.view.range).toBe(null);
    await world.pass(0.2);
    expect(page.hud.view.range).toEqual({ from: begin, to: begin + HOUR });
    page.press("Escape");
    /* an hour that was empty, on another day than today */
    let empty: Spot | null = null;
    for (let x = 90; x < 400 && !empty; x += 20) {
      await point(o, [x, 190], HOURS);
      const [much, , when] = o.hoursOver.words.map((q) => q.text);
      if (much === "0" && when !== day(world.now)) empty = [x, 190];
    }
    drag(o, HOURS, empty!);
    await world.pass(0.5);
    expect(page.hud.view.range).toBe(null);
  });
  it("lights up the hour of what is pointed at in a table", async () => {
    const o = await open({ ...THREE_DAYS, store: { ...COLUMNS, "local-llama-hud-period": "86400" } }), { page, world, server, jobs, hoursOver } = o;
    const back = 12, t = endOf(server, jobs.at(-1 - back)!), list = lastHours(world.now);
    page.point(page.$$(".requests tr.row")[back]!, "pointerover", 5, 5);
    await world.pass(0.2);
    expect(lit(o)).toEqual([list.findIndex(([from]) => from === new Date(t).setMinutes(0, 0, 0))]);
    /* and in the town the edges of its bar */
    page.click(button(page, ".activity", "Map"));
    await world.pass(0.2);
    const [top] = hoursOver.all("line", "#fff").map((q) => q.at);
    await point(o, [(top![0]![0] + top![2]![0]) / 2, (top![0]![1] + top![2]![1]) / 2], HOURS);
    expect(hoursOver.words.slice(1, 3).map((q) => q.text)).toEqual([pad(new Date(t).getHours()) + ":00", day(t)]);
  });
  it("brings the last hours or days nearer when it is as large as the window, and goes back step by step", async () => {
    const o = await open({ ...THREE_DAYS, store: COLUMNS }), { page, world } = o, of = tokensOf(o), now = () => [page.text(".activity h2"), page.$$("dialog[open]").length];
    page.click(button(page, ".activity", "Tokens by hour: as large as the window"));
    await world.pass(0.5);
    page.$(HOURS).dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    await world.pass(0.1);
    expect(now()).toEqual(["Tokens by hour, last 19 hours", 1]);
    expect(wrongColumns(o, lastHours(world.now).slice(-19), { of })).toEqual([]);
    for (let k = 0; k < 6; k++) page.press("+");
    await world.pass(0.1);
    const last = lastHours(world.now).slice(-6), [gen, read] = of(last[0]![0], world.now);
    expect(now()).toEqual(["Tokens by hour, last 6 hours", 1]);
    expect(wrongColumns(o, last, { of })).toEqual([]);
    expect(sums(page)).toMatchObject({ generated: short(gen), read: short(read) });
    page.press("Escape");
    expect(now()).toEqual(["Tokens by hour", 1]);
    page.click(button(page, ".activity", "30 days"));
    page.press("+");
    await world.pass(0.1);
    expect(now()).toEqual(["Tokens by day, last 21 days", 1]);
    expect(wrongColumns(o, lastDays(world.now).slice(-21), { of, name: dayName(world.now) })).toEqual([]);
    page.press("Escape");
    page.press("Escape");
    await world.pass(0.5);
    expect(now()).toEqual(["Tokens by day", 0]);
  });
  it("begins a new column at midnight, while the page stays open", async () => {
    const midnight = new Date(2030, 0, 9).getTime(), o = await open({
      from: midnight - 300_000, store: { "local-llama-hud-hours": "month" },
      before: async (server) => { const chat = new Chat(server, "one", words(3000)); for (let k = 0; k < 5; k++) await chat.say(800, 300, 45); },
    });
    const { page, world, server } = o, wrong = () => wrongColumns(o, lastDays(world.now), { of: tokensOf(o), name: dayName(world.now) });
    await world.pass(4);
    page.point(page.$(".requests tr.row"), "pointerover", 5, 5);
    await world.pass(0.2);
    expect([wrong(), lit(o, 30)]).toEqual([[], [29]]);
    /* now it was yesterday */
    await world.until(midnight + 3000);
    expect([wrong(), lit(o, 30)]).toEqual([[], [28]]);
    await world.play(() => new Chat(server, "two", words(2000)).say(900, 300, 0));
    await world.pass(7);
    expect([wrong(), tokensOf(o)(midnight, world.now)[0]]).toEqual([[], 900]);
    page.click(button(page, ".activity", "24 hours"));
    await world.pass(0.1);
    expect(wrongColumns(o, lastHours(world.now), { of: tokensOf(o) })).toEqual([]);
  });
  it("counts nothing twice in the night in which the clocks go back: the hour that comes twice has one column for both", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({
      from: Date.UTC(2030, 10, 3, 2), store: COLUMNS,
      before: async (server) => {
        const chat = new Chat(server, "one", words(3000));
        for (let k = 0; k < 17; k++) { await chat.say(500 + k * 100, 300, 0); await server.clock.sleep(1700); }
      },
    });
    const { page, world } = o, of = tokensOf(o), name = hourName;
    await world.pass(6);
    const list = lastHours(world.now), again = (t: number) => name(t) === name(t - HOUR), all = of(list[0]![0], world.now);
    expect(wrongColumns(o, list, { of: (from, to) => (again(to) ? [0, 0] : of(again(from) ? from - HOUR : from, to)) })).toEqual([]);
    expect(sums(page)).toMatchObject({ generated: short(all[0]), read: short(all[1]) });
  });
  it("says that there was nothing", async () => {
    const { page, world, hours } = await open({ store: COLUMNS });
    expect(hours.words.map((q) => q.text)).toContain("no requests in the last 24 hours");
    page.click(button(page, ".activity", "30 days"));
    await world.pass(0.1);
    expect(hours.words.map((q) => q.text)).toContain("no requests in the last 30 days");
  });
});

describe("both pictures", () => {
  it("are there again as somebody has left them", async () => {
    const { page, world } = await open({ before: crew }), which = (p: Shown, card: string) => p.$$(`${card} header button[aria-pressed="true"]`);
    const pressed = (p: Shown) => [".landscape", ".activity"].map((card) => which(p, card).map((b) => b.getAttribute("aria-label") ?? b.textContent));
    expect(pressed(page)).toEqual([["tok/s", "3D"], ["Map", "Tokens", "3D"]]);
    for (const name of ["3D", "Steps/s"]) page.click(button(page, ".landscape", name));
    for (const name of ["3D", "24 hours", "Time"]) page.click(button(page, ".activity", name));
    const left = [["Steps/s"], ["24 hours", "Time"]], again = await show(world, { search: "?server=http://server" });
    expect([pressed(page), pressed(again)]).toEqual([left, left]);
    expect([again.text(".landscape .key"), again.text(".activity h2")]).toEqual([expect.stringContaining("at once"), "Time by hour"]);
  });
  it("never have a text over another one, from wherever one looks at them", async () => {
    let main!: Chat;
    const o = await open({ ...THREE_DAYS, before: async (server, stage) => { await threeDays(server, stage); main = await crew(server); } });
    const { world, server, speedOver, hoursOver } = o;
    void main.say(6000, 500);
    void new Chat(server, "other", words(9000), 500, main).say(6000);
    await world.pass(6);
    /* once around */
    for (let k = 0; k < 12; k++) {
      expect([crossing(speedOver), crossing(hoursOver), speedOver.words.length > 8, hoursOver.words.length > 8]).toEqual([[], [], true, true]);
      for (const on of [MAP, HOURS]) drag(o, on, [200, 100], [70, k % 4 ? 17 : -40]);
      await world.pass(0.3);
      await point(o, [150 + k * 15, 130], k % 2 ? MAP : HOURS);
    }
  });
  it("are not drawn again while nothing happens: that would cost the model something", async () => {
    const { world, server, speed, speedOver, hours, hoursOver } = await open({ before: crew }), times = () => [speed, speedOver, hours, hoursOver].map((q) => q.times);
    await world.pass(8);
    const was = times();
    await world.pass(20);
    expect(times()).toEqual(was);
    void new Chat(server, "new", words(3000)).say(1500);
    await world.pass(5);
    expect(times().every((n, i) => n > was[i]!)).toBe(true);
  });
});

/* ── what they are drawn on, and what moves only to be looked at ── */
/** The sheets by themselves, in a browser that says how large they are and whether they are near the window only when it is told to. */
async function surfaces(dpr = 1) {
  const world = new World(), failed: unknown[] = [], watcher = () => {
    const seen = new Set<Element>(), own = { tell: (_list: object[]) => {}, seen };
    return { own, kind: class {
      constructor(tell: (list: object[]) => void) { own.tell = tell; }
      observe(node: Element) { seen.add(node); }
      unobserve(node: Element) { seen.delete(node); }
    } };
  };
  const [sizes, places] = [watcher(), watcher()];
  vi.resetModules();
  for (const [name, value] of Object.entries({
    ResizeObserver: sizes.kind, IntersectionObserver: places.kind, devicePixelRatio: dpr, performance: { now: () => world.now },
    requestAnimationFrame: (f: (t: number) => void) => world.later(16, () => f(world.now)), cancelAnimationFrame: (id: number) => world.cancel(id),
    reportError: (e: unknown) => { failed.push(e); },
  })) vi.stubGlobal(name, value);
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) { return new Drawn(this).context; } as unknown as HTMLCanvasElement["getContext"];
  return {
    world, failed, host: document.createElement("div"), canvas: await import("../src/ui/canvas.ts"),
    size: (target: Element, width: number, height: number) => { if (sizes.own.seen.has(target)) sizes.own.tell([{ target, contentRect: { width, height } }]); },
    near: (target: Element, isIntersecting: boolean) => { if (places.own.seen.has(target)) places.own.tell([{ target, isIntersecting }]); },
  };
}
describe("a sheet", () => {
  it("is drawn once in the next picture however often it was asked for, what waits for it comes after it, and what fails holds up nobody", async () => {
    const { world, canvas: { afterDraw, Sheet }, host, size: give, failed } = await surfaces(), done: string[] = [];
    const top = () => { done.push("top"); }, picture = async () => { await world.pass(0.02); return done.splice(0); };
    let broken = false;
    const [a, b, c] = ["a", "b", "c"].map((name) => new Sheet(host, () => { done.push(name); if (broken && name === "b") throw new Error("b cannot be drawn"); }));
    for (const s of [a!, b!, c!]) give(s.canvas, 300, 100);
    done.length = 0;
    broken = true;
    afterDraw(top);
    for (const s of [a!, b!, a!, c!, b!]) s.later();
    afterDraw(top);
    expect(done).toEqual([]);
    expect(await picture()).toEqual(["a", "b", "c", "top"]);
    expect(failed.splice(0).map((e) => (e as Error).message)).toEqual(["b cannot be drawn"]);
    expect(await picture()).toEqual([]);
    /* and it goes on after that */
    broken = false;
    b!.later();
    afterDraw(top);
    expect(await picture()).toEqual(["b", "top"]);
    /* one that is gone is drawn no more */
    a!.later();
    c!.later();
    a!.remove();
    expect([await picture(), host.children.length]).toEqual([["c"], 2]);
  });
  it("waits until it is near the window, and is drawn anew as soon as it has another size", async () => {
    const { world, canvas: { Sheet }, host, size: give, near } = await surfaces(2), seen: string[] = [];
    const s = new Sheet(host, (_ctx, w, h) => { seen.push(`${w} × ${h}`); }), later = async () => { await world.pass(0.02); return seen.splice(0); };
    s.later();
    expect(await later()).toEqual([]);
    give(s.canvas, 300, 100);
    expect([seen.splice(0), s.canvas.width, s.canvas.height, s.dpr]).toEqual([["300 × 100"], 600, 200, 2]);
    give(s.canvas, 300, 100);
    expect(seen).toEqual([]);
    near(s.canvas, false);
    s.later();
    expect(await later()).toEqual([]);
    near(s.canvas, true);
    expect(await later()).toEqual(["300 × 100"]);
    /* nothing was missed */
    near(s.canvas, false);
    near(s.canvas, true);
    expect(await later()).toEqual([]);
    /* put away, and shown again */
    give(s.canvas, 0, 0);
    s.later();
    expect(await later()).toEqual([]);
    give(s.canvas, 300, 100);
    expect(seen).toEqual(["300 × 100"]);
  });
  it("draws all of it larger where there is much room, and the pointer is still at what it shows", async () => {
    const { canvas: { grow, Sheet, zoomOf }, host, size: give } = await surfaces(), { Camera, handle } = await import("../src/ui/space.ts"), still = { yaw: 0, pitch: 0 };
    const sizes: Spot[] = [], at: Spot[] = [], s = new Sheet(host, (_ctx, w, h) => { sizes.push([w, h]); });
    handle(host, new Camera(() => {}, still, still), () => true, { point: (x, y) => { at.push([x, y]); }, leave() {}, click: () => null });
    Object.assign(host, { getBoundingClientRect: () => new DOMRect(100, 50, 1800, 1040) });
    for (const large of [false, true]) {
      grow(host, large);
      give(s.canvas, 1800, 1040);
      host.dispatchEvent(new PointerEvent("pointermove", { clientX: 1000, clientY: 570 }));
    }
    /* twice as large as usual: letters and lines by half as much, but never by more than two fifths */
    const near = (all: Spot[], shall: Spot[]) => all.length === shall.length && all.every((q, i) => far(q, shall[i]!) < 0.001);
    expect([near(sizes, [[1800, 1040], [1800 / 1.4, 1040 / 1.4]]), near(at, [[900, 520], [900 / 1.4, 520 / 1.4]])]).toEqual([true, true]);
    give(s.canvas, 1080, 624);
    expect(zoomOf(host)).toBeCloseTo(1.1, 6);
    grow(host, false);
    give(s.canvas, 480, 250);
    expect([zoomOf(host), sizes.at(-1)]).toEqual([1, [480, 250]]);
  });
  it("shows a box the more from the front the wider it is, unless somebody has turned it", async () => {
    const { world } = await surfaces(), { Camera } = await import("../src/ui/space.ts"), box = new Camera(() => {}, { yaw: -0.3, pitch: 0.23 }, { yaw: 0, pitch: 0 });
    const view = (w: number, h: number) => { box.fit(w, h); return box.yaw; }, usual = view(480, 250), wide = view(1200, 400);
    expect([usual, wide > usual, wide < 0]).toEqual([-0.3, true, true]);
    box.turn(50, 0);
    expect(view(480, 250)).toBeCloseTo(wide + 0.4, 9);
    /* turned back it goes with the window again */
    box.back(false);
    await world.pass(0.7);
    expect([box.yaw, box.pitch, box.part, view(1200, 400)]).toEqual([usual, 0.23, 1, wide]);
  });
  it("has its texts on whole pixels of the screen, else they would look washed out", async () => {
    const { canvas: { label } } = await surfaces(), at: number[] = [];
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const fillText = (_text: string, x: number, y: number) => { at.push(x * dpr, y * dpr); expect(far([x, y], [33.3, 20.7 + 3.85])).toBeLessThan(0.8 / dpr); };
      label({ getTransform: () => ({ a: dpr }), fillText } as unknown as CanvasRenderingContext2D, "12k", 33.3, 20.7);
    }
    expect([at.length, at.filter((v) => Math.abs(v - Math.round(v)) > 1e-9)]).toEqual([8, []]);
  });
  it("encloses exactly what lies between two lines, and nothing in a gap", async () => {
    const { canvas: { area } } = await surfaces(), t = [0, 10, 20, 30, 40, 50], hi = [5, 9, NaN, 8, 7, 9], lo = [1, 2, NaN, 3, 6, 5], shapes: Spot[][] = [];
    const ctx = { moveTo: (x: number, y: number) => { shapes.push([[x, y]]); }, lineTo: (x: number, y: number) => { shapes.at(-1)!.push([x, y]); }, closePath() {} };
    area(ctx as unknown as CanvasRenderingContext2D, { t, v: hi }, (q) => q, (q) => q, { t, v: lo });
    /* they are 4 and then 7 apart, and after the gap 5, 1 and 4 */
    const large = (all: Spot[]) => Math.abs(all.reduce((s, [x, y], i) => { const [u, v] = all.at(i - 1)!; return s + u * y - x * v; }, 0)) / 2;
    expect(shapes.map(large)).toEqual([55, 30 + 25]);
  });
});
describe("what is pointed at", () => {
  it("in the box is lit up on the stage from its first moment to its last, and how fast it was stands beside it", async () => {
    const o = await open({ before: crew }), { page, world, server } = o, stage = inkOf(page.$(".stage-window canvas"));
    const moment = (text: string) => { const [h, m, s] = text.split(":").map(Number) as [number, number, number]; return new Date(world.now).setHours(h, m, s, 0); };
    for (const k of [2, 9]) {
      const [j, at] = [...dotsOf(o)][k]!;
      await point(o, at);
      await world.pass(0.6);
      const x = scaleOf(stage.words.filter((q) => /^\d\d:\d\d:\d\d$/.test(q.text)).map((q) => [moment(q.text), (q.left + q.right) / 2]));
      const [[left], [right]] = stage.all("box", "rgba(201,214,232,.08)")[0]!.at as [Spot, Spot];
      expect([Math.abs(left - x(server.began + j.from)) < 1, Math.abs(right - x(server.began + j.to)) < 1]).toEqual([true, true]);
      expect(stage.words.map((q) => q.text)).toEqual(expect.arrayContaining([fmtRate(speedOf(j)) + " tok/s", short(contextOf(j)) + " context"]));
    }
  });
  it("on the stage stands as a moment in the box, with those that ran then, and in the column of its hour", async () => {
    const o = await open({ before: crew, store: COLUMNS }), { page, world, server, speedOver, jobs } = o, { at, most } = roomOf(o);
    const third = jobs.filter((j) => j.who!.name === "Agent 2")[2]!, { from, to } = page.hud.state.frame!;
    page.point(".stage-window", "pointermove", (server.began + (third.turn + third.to) / 2 - from) / (to - from) * 972, 60);
    await world.pass(0.2);
    const ms = page.hud.hover.t! - server.began, on = jobs.filter((j) => j.from <= ms && j.to >= ms);
    expect(on).toContain(third);
    /* over the floor and up the wall */
    const way = [at(0, ms, 0), at(most, ms, 0), at(most, ms, 300)];
    expect(speedOver.all("line", "rgba(220,230,243,.6)").map((q) => q.at.map((p, i) => far(p, way[i]!) < 0.6))).toEqual([[true, true, true]]);
    expect(speedOver.all("dot").filter((q) => q.color).length).toBe(on.length);
    expect(lit(o)).toEqual([lastHours(world.now).findIndex(([a]) => a === new Date(page.hud.hover.t!).setMinutes(0, 0, 0))]);
  });
  it("in the table of tasks lies on the floor and on the wall of the box for as long as something of it ran", async () => {
    const o = await open({ before: crew }), { page, world, speedOver, jobs } = o, { at, most } = roomOf(o), runs: [number, number][] = [];
    for (const { from, to } of [...jobs].sort((a, b) => a.from - b.from)) {
      const last = runs.at(-1);
      if (last && from <= last[1] + 500) last[1] = Math.max(last[1], to); else runs.push([from, to]);
    }
    page.point(page.$(".tasks tr.row"), "pointerover", 5, 5);
    await world.pass(0.2);
    const bands = speedOver.all("area", "rgba(201,214,232,.09)").map((q) => q.at);
    expect(runs.length).toBeGreaterThan(3);
    expect(bands.length).toBe(runs.length * 2);
    runs.forEach(([a, b], i) => {
      const floor = [at(0, a, 0), at(most, a, 0), at(most, b, 0), at(0, b, 0)], wall = [at(most, a, 0), at(most, a, 300), at(most, b, 300), at(most, b, 0)];
      [...floor, ...wall].forEach((p, n) => expect(far([...bands[i * 2]!, ...bands[i * 2 + 1]!][n]!, p)).toBeLessThan(0.6));
    });
  });
});
describe("the stream of tokens", () => {
  it("has a dot for every token, in the colour of whoever writes it, and glides on just as far as its next picture is", async () => {
    const o = await crewAt(), { page, told, jobs, server, main } = o, canvas = page.$(".stream canvas"), stream = inkOf(canvas), left = new Map<string, Set<number>>();
    const animate = vi.fn((_frames: { transform: string }[], _how: { duration: number }) => ({ cancel() {} }));
    Object.assign(canvas, { animate });
    /* where in its moment each of them leaves is left to chance: here always in the middle, else two of them could be taken for one */
    const chance = vi.spyOn(Math, "random").mockReturnValue(0.5);
    undo.push(() => chance.mockRestore());
    /* the second answer begins right after the first one, in the same slot */
    void main.say(1000, 500, 0).then(() => main.say(700, 300));
    void new Chat(server, "Agent 4", words(9000), 500, main).say(1500);
    /** Pixels in a millisecond. */
    const pace = () => { const [[, to], { duration }] = animate.mock.calls[0]!; return parseFloat(/\((-?[\d.]+)px/.exec(to!.transform)![1]!) / duration; };
    for (let k = 0; k < 20; k++) {
      await look(o);
      /* the moment at which it left on the right tells it from all others, in whatever picture it is */
      for (const { color, at: [at] } of stream.all("area")) {
        const own = left.get(color) ?? new Set();
        left.set(color, own.add(Math.round((page.hud.state.live!.now + (54 - at![0]) / pace()) * 100)));
      }
    }
    for (const [name, answers] of [["Main", 2], ["Agent 4", 1]] as const) {
      const own = jobs.slice(-3).filter((j) => j.who!.name === name);
      /* what there was already when it was seen first does not run any more */
      const all = own.reduce((n, { task }) => {
        const seen = told.flatMap(({ slots }) => slots.filter((s) => s.id_task === task && s.is_processing)).map((s) => s.next_token[0].n_decoded).filter(Boolean);
        return n + seen.at(-1)! - seen[0]!;
      }, 0);
      expect([own.length, all > 1000, left.get(members(page).get(name)!.color)!.size]).toEqual([answers, true, all]);
    }
    expect([pace() < 0, stream.all("area").length]).toEqual([true, 0]);
  });
});
describe("effects", () => {
  const star = (page: Shown) => page.$$(".tool").find((b) => (b.getAttribute("aria-label") ?? "").startsWith("Effects"))!;
  const on = (page: Shown) => { const is = star(page).getAttribute("aria-pressed") === "true"; expect(document.documentElement.classList.contains("still")).toBe(!is); return is; };
  it("are off at first where the graphics card belongs to the model and for whoever wants less motion, and what is chosen stays", async () => {
    const world = new World();
    const visit = async (address: string, less = false) => { vi.stubGlobal("matchMedia", () => ({ matches: less })); return show(world, { search: "?server=" + address }); };
    expect(on(await visit("http://192.168.1.10:8080"))).toBe(true);
    expect(on(await visit("http://192.168.1.10:8080", true))).toBe(false);
    expect(on(await visit("http://127.0.0.1:8080"))).toBe(false);
    const page = await visit("http://localhost:8080");
    expect(on(page)).toBe(false);
    page.click(star(page));
    expect([on(page), on(await visit("http://localhost:8080"))]).toEqual([true, true]);
  });
  it("take the tokens away as soon as they are turned off, and the box turns at once", async () => {
    const o = await crewAt(), { page, world, main, speed } = o, stream = inkOf(page.$(".stream canvas"));
    void main.say(1500, 500);
    await world.pass(5);
    expect(stream.all("area").length).toBeGreaterThan(50);
    page.click(star(page));
    expect(stream.all("area").length).toBe(0);
    await world.pass(8);
    expect(stream.all("area").length).toBe(0);
    const was = speed.dots();
    drag(o, MAP, [100, 100], [60, 10]);
    await world.pass(0.1);
    page.$(MAP).dispatchEvent(new MouseEvent("dblclick"));
    await world.pass(0.05);
    expect(Math.max(...speed.dots().map((q, i) => far(q, was[i]!)))).toBeLessThan(0.01);
  });
  it("move a card to where it is as large as the window, if the browser can do that, and without them it is there at once", async () => {
    const { page, world } = await open(), chart = page.$(".activity"), large = button(page, ".activity", "Tokens by hour: as large as the window"), seen: string[][] = [];
    const named = () => [chart, ...page.$$("dialog")].map((n) => n.style.viewTransitionName || "-");
    let over!: () => void;
    const start = vi.fn((change: () => void) => {
      seen.push(named());
      change();
      seen.push(named());
      return { ready: Promise.resolve(), finished: new Promise<void>((ok) => { over = ok; }) };
    });
    Object.assign(document, { startViewTransition: start });
    undo.push(() => { Reflect.deleteProperty(document, "startViewTransition"); });
    page.click(large);
    expect(seen).toEqual([["morph"], ["-", "morph"]]);
    over();
    await world.pass(0.01);
    expect([named(), page.$("dialog").contains(chart)]).toEqual([["-", "-"], true]);
    page.press("Escape");
    over();
    await world.pass(0.01);
    expect([named(), start.mock.calls.length]).toEqual([["-"], 2]);
    page.click(star(page));
    page.click(large);
    expect([page.$("dialog").contains(chart), start.mock.calls.length]).toEqual([true, 2]);
  });
});

/** Frames as in a browser: all that was asked for comes in one go at the next one, and what a pointer does comes right before it. */
function frames(world: World): { before: (() => void)[]; count: () => number } {
  let list = new Map<number, (t: number) => void>(), n = 0, id = 0;
  const before: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => {
    if (!list.size) world.later(16 - world.now % 16, () => {
      n++;
      for (const q of before.splice(0)) q();
      const own = list;
      list = new Map();
      for (const q of own.values()) q(performance.now());
    });
    list.set(++id, f);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (k: number) => { list.delete(k); });
  return { before, count: () => n };
}

describe("mistakes that were made once", () => {
  it("the stream of tokens has no hole, also when an answer of the server comes a tenth of a second late", async () => {
    const o = await crewAt(), { page, world, server, main } = o, ask = fetch, canvas = page.$(".stream canvas"), stream = inkOf(canvas), left = new Set<number>();
    const animate = vi.fn((_frames: { transform: string }[], _how: { duration: number }) => ({ cancel() {} }));
    Object.assign(canvas, { animate });
    const chance = vi.spyOn(Math, "random").mockReturnValue(0.5);
    undo.push(() => chance.mockRestore());
    void new Chat(server, "Agent 4", words(9000), 500, main).say(2500);
    let asked = 0;
    vi.stubGlobal("fetch", async (url: string, how?: RequestInit) => { if (url.endsWith("/slots") && ++asked === 6) await world.sleep(0.1); return ask(url, how); });
    const pace = () => { const [[, to], { duration }] = animate.mock.calls[0]!; return parseFloat(/\((-?[\d.]+)px/.exec(to!.transform)![1]!) / duration; };
    for (let k = 0; k < 12; k++) { await look(o); for (const { at: [at] } of stream.all("area")) left.add(Math.round((page.hud.state.live!.now + (54 - at![0]) / pace()) * 100)); }
    const moments = [...left].sort((a, b) => a - b), gaps = moments.slice(1).map((t, i) => (t - moments[i]!) / 100);
    /* a token comes every five milliseconds or so */
    expect([moments.length > 1000, gaps.filter((ms) => ms > 10)]).toEqual([true, []]);
  });
  it("the box turns back in every frame, not in every second one", async () => {
    const o = await open({ before: crew }), { page, world, speed } = o, { count } = frames(world);
    drag(o, MAP, [100, 100], [60, 10]);
    await world.pass(0.5);
    const was = speed.times, first = count();
    page.$(MAP).dispatchEvent(new MouseEvent("dblclick"));
    await world.pass(0.65);
    expect(speed.times - was).toBeGreaterThan((count() - first) * 0.9);
  });
  it("the note tells of the request under the pointer, also when the pointer comes there in the frame in which there is a new map", async () => {
    const o = await open({ before: crew, store: { "local-llama-hud-period": "60" } }), { page, world, jobs } = o, { before } = frames(world), first = page.hud.state.frame!.map.t[0];
    const [j, at] = [...dotsOf(o)].filter(([q]) => q.who!.name === "Agent 3").at(-2)!;
    /* until the oldest request drops out of the last minute, and so all others move up by one in the list */
    let place = at;
    while (page.hud.state.frame!.map.t[0] === first) { const { color } = members(page).get("Agent 3")!; place = o.speed.dots(color).at(-2)!; await world.pass(0.001); }
    before.push(() => page.point(MAP, "pointermove", ...place));
    await world.pass(0.5);
    expect(jobs).toContain(j);
    expect(exact(o)[1]).toBe(whole(contextOf(j)) + " tokens");
  });
  it("a click on today shows all of it, also on the day that has 25 hours", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: new Date(2030, 10, 3, 22, 58).getTime(), store: { "local-llama-hud-hours": "month" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      for (let k = 0; k < 6; k++) { await chat.say(700, 300, 0); await server.clock.sleep(60); }
    } });
    await o.world.pass(6);
    drag(o, HOURS, [465, 200]);
    await o.world.pass(1.5);
    expect(o.page.$$(".requests tr.row").length).toBe(6);
  });
  /** Today in the flat map, which begins at 26 px and ends 36 px before the right edge, with 46 px for the days below. */
  const today = (hour: number): Spot => [26 + 29.5 * (480 - 62) / 30, 2 + (hour + 0.5) * (250 - 48) / 24];
  it("a click on the hour that comes twice shows as many requests as its note tells", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: Date.UTC(2030, 10, 3, 4, 50), store: { "local-llama-hud-hours-3d": "off" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      for (let k = 0; k < 9; k++) { await chat.say(700, 300, 0); await server.clock.sleep(1200); }
    } });
    await o.world.pass(6);
    await point(o, today(1), HOURS);
    const [, told] = / requests (\d+) /.exec(tip(o.page))!;
    drag(o, HOURS, today(1));
    await o.world.pass(1.5);
    expect(o.page.$$(".requests tr.row").length).toBe(Number(told));
  });
  it("an hour is told of in the map, also when the pointer comes from the one that was left out in spring", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: new Date(2030, 2, 10, 0, 40).getTime(), store: { "local-llama-hud-hours-3d": "off" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      for (let k = 0; k < 9; k++) { await chat.say(700, 300, 0); await server.clock.sleep(900); }
    } });
    await o.world.pass(6);
    await point(o, today(2), HOURS);
    await point(o, today(3), HOURS);
    expect(tip(o.page)).toContain(" requests 3 ");
  });
  it("a click on the hour that is left out in spring leads nowhere", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: new Date(2030, 2, 10, 0, 40).getTime(), store: { "local-llama-hud-hours-3d": "off" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      for (let k = 0; k < 9; k++) { await chat.say(700, 300, 0); await server.clock.sleep(900); }
    } });
    await o.world.pass(6);
    await point(o, today(2), HOURS);
    expect(tip(o.page)).toMatch(/02:00–03:00 .*nothing/);
    drag(o, HOURS, today(2));
    await o.world.pass(1.5);
    expect(o.page.hud.view.range).toBe(null);
    drag(o, HOURS, today(3));
    await o.world.pass(1.5);
    expect(o.page.hud.view.range).not.toBe(null);
  });
  it("in the second of the two hours in autumn a click on the column of now shows both, up to now", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: Date.UTC(2030, 10, 3, 4, 50), store: { "local-llama-hud-hours": "day" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      while (server.clock.now < Date.UTC(2030, 10, 3, 6, 28)) { await chat.say(700, 300, 0); await server.clock.sleep(600); }
    } });
    await o.world.pass(6);
    /* 36 pixels at the left and 4 at the right, and 24 columns between them */
    const last: Spot = [36 + 23.5 * (480 - 40) / 24, 200];
    await point(o, last, HOURS);
    const [, told] = / requests (\d+) /.exec(tip(o.page))!;
    drag(o, HOURS, last);
    await o.world.pass(1.5);
    expect([o.page.$$(".requests tr.row").length, Number(told) > 6]).toEqual([Number(told), true]);
  });
  it("the last 24 hours keep their names on a page that was paused before midnight", async () => {
    vi.stubEnv("TZ", "America/New_York");
    const o = await open({ from: new Date(2030, 4, 7, 22, 0).getTime(), store: { "local-llama-hud-hours": "day" }, before: async (server) => {
      const chat = new Chat(server, "one", words(3000));
      for (let k = 0; k < 6; k++) { await chat.say(700, 300, 0); await server.clock.sleep(900); }
    } });
    await o.world.pass(6);
    o.page.press(" ");
    await o.world.pass(3 * 3600);
    /* it is half past two now, and of the new day nothing is known */
    const names: string[] = [];
    for (const i of [23, 22, 21]) { await point(o, [36 + (i + 0.5) * (480 - 40) / 24, 200], HOURS); names.push(/\d\d:\d\d–\d\d:\d\d/.exec(tip(o.page))?.[0] ?? ""); }
    expect(names).toEqual(["02:00–03:00", "01:00–02:00", "00:00–01:00"]);
  });
  it("a request that is pointed at in the table is lit up in the tiles, also over a month", async () => {
    const o = await open({ before: async (server) => { for (let d = 0; d < 5; d++) { const chat = new Chat(server, "day " + d, words(9000)); await chat.say(400, 0, 7); await chat.say(700, 900, 7); await server.clock.sleep(5 * 3600 + 777.7); } } }), { page, world } = o, tiles = inkOf(page.$(".kpis > canvas"));
    await world.pass(5);
    page.click("[data-period='2592000']");
    await world.pass(2);
    const rows = page.$$(".requests tr.row"), dark: number[] = [];
    expect(rows.length).toBe(10);
    for (const [i, r] of rows.entries()) {
      page.point(r.children[0]!, "pointerover", 0, 0);
      await world.pass(0.5);
      /* the end of its stem is a ball in white */
      if (tiles.all("area", "#e8edf4").filter((q) => q.at.length === 1).length < 3) dark.push(i);
      page.point(".requests tbody", "pointerleave", 0, 0);
      await world.pass(0.3);
    }
    expect(dark).toEqual([]);
  });
  it("the hours show what the log has told as soon as all other charts do", async () => {
    const o = await open({ store: COLUMNS, before: async (server) => {
      const chat = new Chat(server, "Main", words(3000));
      for (let k = 0; k < 12; k++) await chat.say(700, 300, 1);
      await server.clock.sleep(5000);
    } });
    expect(sums(o.page)["generated"]).toBe(short(12 * 700));
  });
  it("a chat is one conversation, also when it goes on half a minute after its summary with a long answer", async () => {
    const o = await open({ before: async (server) => {
      const main = new Chat(server, "Main", words(9000), 900);
      for (let k = 0; k < 7; k++) await main.say(300 + k * 40, 7000, 1);
      await main.compact(12_000, 2600, 16_000);
      await server.clock.sleep(30);
      await main.say(3000);
      for (let k = 0; k < 3; k++) await main.say(300 + k * 40, 3000, 1);
    } });
    expect([o.page.hud.state.frame!.map.talks.map((t) => t.name), o.page.$$(".tasks tr.row").length]).toEqual([["Main", "Summary"], 1]);
  });
});
