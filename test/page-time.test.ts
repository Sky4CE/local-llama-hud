// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { between, clock, day, digits, duration, fromTo, percent, share, short, weekday, whole } from "../src/shared/format.ts";
import { axisText, roundUp, timeTicks, valueTicks } from "../src/ui/ticks.ts";
import { valueAt } from "../src/ui/values.ts";
import { Chat, type Job, type Options, Server, size, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { drawn, show, type Shown } from "./page.ts";
import { type Course, watchSlots } from "./story.ts";
import { World } from "./world.ts";

/* Moving through time: the pointer, the keys, the periods and the large charts. What the page says of a moment is held against what the
 * made-up server did at that moment. It writes 200 tokens a second, whatever else it does, and reads 7 in a millisecond after a start of 50. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/* ── somebody in front of the page ── */
const STAGE = ".stage-window", PINS = "local-llama-hud-pins|http://server", /** With lanes. In 3D everybody stands before the line, see page-solid.test.ts. */ FLAT = { "local-llama-hud-stage-3d": "off" };
interface Pin { n: number; t: number; what: string; text: string }
class Visit {
  readonly world: World;
  readonly server: Server;
  readonly page: Shown;
  constructor(world: World, server: Server, page: Shown) { this.world = world; this.server = server; this.page = page; }
  /** A moment of the server's own time. */
  at(ms: number): number { return this.server.began + ms; }
  /** The first and the last mark on the axis of a chart: they tell where which moment lies. */
  private axis(canvas: string): [a: { x: number; t: number }, b: { x: number; t: number }] {
    const marks = drawn(this.page.$(canvas)).texts.flatMap(({ text, x }) => {
      const [, h, m, s = "0"] = /^(\d\d):(\d\d)(?::(\d\d))?$/.exec(text) ?? [];
      return h && m ? [{ x, t: new Date(this.world.now).setHours(Number(h), Number(m), Number(s), 0) }] : [];
    });
    return [marks[0]!, marks.at(-1)!];
  }
  placeOf(t: number, canvas = STAGE + " canvas"): number { const [a, b] = this.axis(canvas); return a.x + (t - a.t) * (b.x - a.x) / (b.t - a.t); }
  momentAt(x: number, canvas = STAGE + " canvas"): number { const [a, b] = this.axis(canvas); return a.t + (x - a.x) * (b.t - a.t) / (b.x - a.x); }
  /** The moment of the crosshair, as the axis below it tells it. */
  get crossed(): number { return this.momentAt(placed(this.page.$(STAGE + " .cross"))[0]!); }
  /** The middle of a line of the timeline. */
  lane(name: string): number { const { top, height } = this.page.$$(".lane-name").find((n) => n.textContent === name)!.style; return parseFloat(top) + parseFloat(height) / 2; }
  /** Rests with the pointer where a moment lies, and tells which one it is then: the picture may have moved on below it. */
  async pointAt(t: number, y = 60): Promise<number> { this.page.point(STAGE, "pointermove", this.placeOf(t), y); await this.world.pass(0.2); return this.crossed; }
  /** With a hand that trembles a little. */
  async click(t: number, y = 60, chart = STAGE): Promise<void> { const x = this.placeOf(t, chart + " canvas"); for (const [type, off] of [["pointermove", 0], ["pointerdown", 0], ["pointermove", 3], ["pointerup", 3]] as const) this.page.point(chart, type, x + off, y); await this.world.pass(0.2); }
  /** Draws a stretch of time with the mouse; `then` = what is looked at before the button is let go. */
  async draw(from: number, to: number, then: () => void = () => {}): Promise<void> {
    const [a, b] = [this.placeOf(from), this.placeOf(to)];
    this.page.point(STAGE, "pointerdown", a, 60);
    this.page.point(STAGE, "pointermove", (a + b) / 2, 60);
    this.page.point(STAGE, "pointermove", b, 60);
    then();
    this.page.point(STAGE, "pointerup", b, 60);
    await this.world.pass(1);
  }
  /** A click with the mouse, on what can be seen. */
  tap(n: HTMLElement | string): void { const node = typeof n === "string" ? this.page.$(n) : n; if (!node.isConnected || node.closest("[hidden]")) throw new Error("nobody can click what is not there"); this.page.click(node); }
  async press(...keys: string[]): Promise<void> { for (const k of keys) { this.page.press(k); await this.world.pass(0.1); } }
  /** One turn of the wheel at a place of a chart. Tells whether the page behind the chart would have been scrolled by it. */
  turn(chart: string, x: number, more: Partial<WheelEvent>): boolean {
    return this.page.$(chart).dispatchEvent(Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, clientX: x, clientY: 60, ...more }));
  }
  /** The note at the pointer, line by line; null = there is none. */
  note(): string[] | null {
    const [tip] = this.page.$$(".tip"), said = [...tip?.querySelectorAll(".tip-grid > *") ?? []].map((n) => n.textContent), foot = tip?.querySelector(".tip-foot");
    return !tip || tip.hidden ? null : [tip.querySelector(".tip-title")!.textContent, ...Array.from({ length: said.length / 4 }, (_, i) => said.slice(i * 4 + 1, i * 4 + 4).filter(Boolean).join(" ")), ...(foot ? [foot.textContent] : [])];
  }
  private tile(name: string): HTMLElement { return this.page.$$(".kpi").find((k) => k.querySelector("h3")!.textContent === name)!; }
  /** What a tile says, and what stands in its corner. */
  figure(tile: string): string { return this.tile(tile).querySelector(".value b")!.textContent; }
  corner(tile: string): string { return this.tile(tile).querySelector(".aside")!.textContent; }
  get pins(): Pin[] { return JSON.parse(this.world.local.get(PINS) ?? "[]") as Pin[]; }
  /** The tab is closed: it asks for nothing any more. */
  async leave(): Promise<void> { if (!this.page.hud.state.paused) await this.press(" "); window.dispatchEvent(new Event("pagehide")); await this.world.pass(1); }
}
/** What stands in a card, by the names of its parts. */
const items = (card: HTMLElement): Record<string, string> => Object.fromEntries([...card.querySelectorAll("dt")].map((n) => [n.textContent, n.nextElementSibling!.textContent]));
const button = (root: HTMLElement, text: string): HTMLElement => { const b = [...root.querySelectorAll("button")].find((q) => q.textContent === text); if (!b) throw new Error("no button says " + text); return b; };
/** What the newest picture of a chart is made of, from now on: its rectangles, its points and its dashed lines from left to right. */
interface Ink { boxes: { x: number; y: number; w: number; h: number; color: string }[]; dots: { x: number; y: number }[]; dashes: { from: number; to: number; y: number }[] }
function watchInk(canvas: Element): Ink {
  const d = drawn(canvas), { context: c } = d, ink: Ink = { boxes: [], dots: [], dashes: [] };
  let picture = 0, dashed = false, at = [0, 0];
  /* every picture begins with an empty sheet */
  const now = (): Ink => { const n = d.calls.get("clearRect") ?? 0; if (n !== picture) { picture = n; ink.boxes.length = ink.dots.length = ink.dashes.length = 0; } return ink; };
  c.fillRect = (x, y, w, h) => { now().boxes.push({ x, y, w, h, color: String(c.fillStyle) }); };
  c.roundRect = ((x: number, y: number, w: number, h: number) => { now().boxes.push({ x, y, w, h, color: String(c.fillStyle) }); }) as typeof c.roundRect;
  c.arc = (x, y) => { now().dots.push({ x, y }); };
  c.setLineDash = (list) => { dashed = [...list].length > 0; };
  c.moveTo = (x, y) => { at = [x, y]; };
  c.lineTo = (x, y) => { if (dashed && y === at[1]) now().dashes.push({ from: at[0]!, to: x, y }); };
  return ink;
}
/** Where something lies that is only moved: "translate(12.0px,0.0px)". */
const placed = (n: HTMLElement): number[] => [...n.style.transform.matchAll(/-?[\d.]+(?=px)/g)].map(Number);

interface Look { server?: Options; store?: Record<string, string>; world?: World; /** What has happened before the page is opened: then all of it is told by the log at once, and every length is exact. */ before?: (s: Server) => Promise<unknown> }
/** Somebody opens the page. */
async function visit({ server: o = {}, store = {}, world = new World(), before }: Look = {}): Promise<Visit> {
  const server = world.server instanceof Server ? world.server : new Server(world, o);
  world.server = server;
  if (before) await world.play(() => before(server), 90 * 86_400_000);
  const v = new Visit(world, server, await show(world, { search: "?server=http://server", store }));
  await world.pass(3);
  return v;
}
/** The page is open while the client is at work, and is looked at some seconds later. */
async function watch(story: (s: Server) => Promise<unknown>, look: Look = {}): Promise<Visit> {
  const v = await visit(look);
  await v.world.play(() => story(v.server));
  await v.world.pass(3);
  return v;
}
/** A chat with a pause of some seconds after every request. No two requests are alike. */
const talk = (times: number) => async (s: Server): Promise<void> => { const chat = new Chat(s, "main", words(9000)); for (let k = 0; k < times; k++) await chat.say(600 + k * 100, k ? 800 + k * 300 : 0, 2 + k); };
/** What is in the context after an answer: its last token is not. */
const contextOf = (j: Job): number => size(j.text) + j.gen - 1;
/** How many seconds a line of a note ends with: "tools at work 2.1s", "1m 02s". The log is some tenths of a second off until the page knows when the server was started. */
const lasts = (line = ""): number => { const [, m = "0", s = "NaN"] = /(?:(\d+)m )?([\d.]+)s$/.exec(line) ?? []; return Number(m) * 60 + Number(s); };
/** A moment as it may be written: a pixel is some hundredths of a second, and the next second may begin in it. */
const around = (t: number, ms = 100): string[] => [-1, -0.5, 0, 0.5, 1].map((k) => clock(t + k * ms));
/** The period that is chosen in the bar. */
const chosen = (page: Shown): string => page.$$(".periods [aria-pressed=true]").map((n) => n.textContent).join();
const middle = (j: Job): number => (j.from + j.to) / 2;
const secondsOf = (j: Job): number => (j.readMs + j.genMs) / 1000;

describe("the pointer in the large picture", () => {
  it("tells of every request what the server knows of it, and lights it up in the table, the tiles and the timeline", async () => {
    const v = await watch(talk(4), { store: FLAT }), { page, server } = v;
    await v.press("1");
    await v.world.pass(1);
    expect(server.jobs.length).toBe(4);
    /* each has a point on the line of the speed: at its end, as high as the scale beside it says */
    const ink = watchInk(page.$(STAGE + " canvas")), height = parseFloat(page.$$(".scale span").find((n) => n.textContent === "200")!.style.top) + 8;
    await v.world.pass(1);
    for (const j of server.jobs) expect(ink.dots.some((d) => Math.abs(d.x - v.placeOf(v.at(j.to))) < 9 && Math.abs(d.y - height) < 1.5)).toBe(true);
    for (const j of server.jobs) {
      await v.pointAt(v.at(middle(j)), v.lane("Main"));
      expect(v.note()).toEqual([`Main, ${duration(secondsOf(j))}`, `generated ${short(j.gen)} at 200 tok/s`, `read ${short(j.read)} in ${duration(j.readMs / 1000)}`, ...(j.cached ? ["from cache " + short(j.cached)] : []), "context " + short(contextOf(j)), "Click for details"]);
      expect(page.$$(".requests tr.linked").map((r) => r.children[2]!.textContent)).toEqual([String(j.gen)]);
      expect([v.corner("Tokens"), v.corner("Context"), v.corner("Model / tools")]).toEqual([short(j.gen + j.read + j.cached), short(contextOf(j)), "took " + duration(secondsOf(j))]);
      /* its frame: from its beginning to its end, as far as the time of the log is known (some tenths of a second) */
      const frame = page.$(STAGE + " .outline"), [x = 0, y = 0] = placed(frame);
      expect(frame.hidden).toBe(false);
      expect(Math.abs(x - v.placeOf(v.at(j.from)))).toBeLessThan(9);
      expect(Math.abs(x + parseFloat(frame.style.width) - v.placeOf(v.at(j.to)))).toBeLessThan(9);
      expect(y).toBeLessThan(v.lane("Main"));
    }
    /* as soon as the pointer has left the chart nothing is lit up any more */
    page.point(STAGE, "pointerleave", 0, 0);
    await v.world.pass(0.2);
    expect([v.note(), page.$(STAGE + " .cross").hidden, page.$(STAGE + " .outline").hidden, page.$$("tr.linked").length, v.corner("Tokens"), page.hud.hover.t]).toEqual([null, true, true, 0, "", null]);
    /* quickly straight up from a request: it is still the same moment, but no request any more */
    const last = v.at(middle(server.jobs[3]!)), x = v.placeOf(last);
    page.point(STAGE, "pointermove", x, v.lane("Main"));
    page.point(STAGE, "pointermove", x, 60);
    await v.world.pass(0);
    expect(page.$(STAGE + " .outline").hidden).toBe(true);
    expect(around(last)).toContain(v.note()![0]);
    expect(v.note()![1]).toBe("generating 200 tok/s");
    /* the small charts tell of the one that ran then, and of none in the pause before it, however near that one is on them */
    const [, , c, d] = server.jobs as [Job, Job, Job, Job];
    await v.pointAt(last);
    expect(v.corner("Tokens")).toBe(short(d.gen + d.read + d.cached));
    await v.pointAt(v.at((c.to + d.from) / 2));
    expect([v.note()![1], v.corner("Tokens")]).toEqual(["generating —", ""]);
  });
  it("opens with a click what is known of a request, goes to its time and pins its end", async () => {
    const v = await watch(talk(3)), { page, server } = v, j = server.jobs[1]!, open = () => v.click(v.at(middle(j)), v.lane("Main"));
    await v.press("1");
    await open();
    const card = page.$(".pop.inspect");
    expect(card.querySelector("header")!.textContent).toContain(duration(secondsOf(j)));
    expect(items(card)).toMatchObject({
      Read: expect.stringContaining(`${whole(j.read)} in ${duration(j.readMs / 1000)}`) as string, Generated: `${whole(j.gen)} in ${duration(j.genMs / 1000)}`,
      "From cache": `${whole(j.cached)} (${percent(j.cached, j.cached + j.read)})`, "Context left": whole(server.context - contextOf(j)), Task: `#${j.task} · slot ${j.slot.id}`,
    });
    v.tap(button(card, "Zoom to it"));
    await v.world.pass(1);
    /* a little more than the request itself, and the card has gone */
    const { from, to } = page.hud.state.frame!;
    expect(page.$$(".pop").length).toBe(0);
    expect((to - from) / 1000).toBeCloseTo(secondsOf(j) * 1.3, 1);
    expect(Math.abs((from + to) / 2 - v.at(middle(j)))).toBeLessThan(400);
    expect(page.text(".requests header")).toContain("1 in selection");
    await open();
    v.tap(button(page.$(".pop.inspect"), "Pin its end"));
    await v.world.pass(0.2);
    expect(v.pins.map((p) => [p.n, p.what, p.text])).toEqual([[1, "Request", duration(secondsOf(j))]]);
    expect(Math.abs(v.pins[0]!.t - v.at(j.to))).toBeLessThan(400);
    expect(page.$$(".pop").length).toBe(0);
  });
  it("shows the stretch that was drawn with the mouse, in either direction, and nothing if it was less than a second", async () => {
    const v = await watch(talk(4)), { page, server } = v, [, b, c] = server.jobs as [Job, Job, Job, Job], from = v.at(b.from - 700), to = v.at(c.to + 700);
    await v.press("1");
    await v.world.pass(1);
    await v.draw(from, from + 700);
    expect([page.hud.view.range, v.pins]).toEqual([null, []]);
    for (const [p, q] of [[from, to], [to, from]] as const) {
      await v.draw(p, q, () => {
        const [title, foot] = v.note()!, box = page.$(STAGE + " .sweep");
        expect(foot).toBe("Let go to look at this time");
        expect(title).toContain(duration((to - from) / 1000));
        expect(Math.abs(placed(box)[0]! - v.placeOf(from))).toBeLessThan(1.5);
        expect(Math.abs(parseFloat(box.style.width) - (v.placeOf(to) - v.placeOf(from)))).toBeLessThan(1.5);
        expect(page.$(STAGE + " .cross").hidden).toBe(true);
      });
      const r = page.hud.view.range!, all = [b, c], sum = all.reduce((n, j) => n + j.gen + j.read + j.cached, 0);
      expect(Math.abs(r.from - from) + Math.abs(r.to - to)).toBeLessThan(200);
      expect(page.text(".range-chip")).toBe(`${fromTo(r.from, r.to)}, ${duration((to - from) / 1000)}`);
      expect([v.figure("Tokens"), v.figure("Cache"), page.text(".requests header"), page.text(".card.stage .figure .label")]).toEqual([short(sum), share((b.cached + c.cached) / (b.cached + b.read + c.cached + c.read) * 100), "Requests2 in selection", "Average, selection"]);
      expect(page.$$(".periods [aria-pressed=true]").length).toBe(0);
      /* the mouse still rests on the chart: it tells of the moment there again */
      expect([page.$(STAGE + " .sweep").hidden, v.note()!.includes("Let go to look at this time")]).toEqual([true, false]);
      expect(page.text(".live-chip")).toBe("Back to live");
      /* two ways lead back: the button above the chart, and the chip in the bar */
      v.tap(p === from ? ".live-chip" : ".range-chip");
      await v.world.pass(1);
      expect([page.hud.view.range, page.$(".range-chip").hidden, page.$(".live-chip").hidden, page.text(".periods [aria-pressed=true]")]).toEqual([null, true, true, "1m"]);
    }
  });
  it("tells what a pause was for, how many ran at once, who shares the context, and who had to wait for a slot", async () => {
    let held: Course = [];
    const v = await watch(async (s) => {
      held = watchSlots(s.clock as World);
      const main = new Chat(s, "main", words(12_000)), agents = ["A", "B", "C"].map((name, i) => new Chat(s, name, words(8000), 600 + i * 400, main));
      await main.say(600, 0, 2);
      await main.say(500, 1500, 0.5);
      /* two slots: the third has to wait until one of the others has ended */
      await Promise.all(agents.map(async (a, i) => { await s.clock.sleep(i * 0.5); await a.say(1200, 0, 3); await a.say(900, 2500, 2); }));
      await main.say(1200, 3000, 0);
    }, { server: { slots: 2 }, store: FLAT }), { page, server } = v, of = (name: string) => server.jobs.filter((j) => j.who?.name === name), [a, b, c] = ["A", "B", "C"].map((n) => of(n)[0]!) as [Job, Job, Job];
    await v.press("1");
    await v.world.pass(1);
    expect(page.$$(".lane-name").map((n) => n.textContent)).toEqual(["Main", "Agent 1", "Agent 2", "Agent 3"]);
    expect(page.$$(".lane-key span").map((n) => n.textContent)).toEqual(["reading", "writing, height = speed", "waits for agents", "tools", "waits for a slot"]);
    /* the two write side by side, the third waits, and so does the chat that has started them */
    expect(c.from).toBe(Math.min(a.to, b.to));
    const t = await v.pointAt(v.at((b.from + b.readMs + a.to) / 2), v.lane("Main")), [time, speed, many, pause, context = "", ...more] = v.note()!, tokens = (line: string) => Number(/([\d.]+)k/.exec(line)![1]) * 1000;
    expect(around(t)).toContain(time);
    expect([speed, many]).toEqual(["generating 400 tok/s", "at the same time 2 requests"]);
    expect(pause).toMatch(/^Main waiting for its agents /);
    expect(lasts(pause)).toBeCloseTo((of("main")[2]!.from - of("main")[1]!.to) / 1000, 0);
    /* what the slots held, all together and each of them: a request has its prompt and what it has written up to then */
    const all = held.filter(([at]) => Math.abs(at - t) < 400).map(([, n]) => n);
    expect(tokens(context)).toBeGreaterThan(Math.min(...all) - 100);
    expect(tokens(context)).toBeLessThan(Math.max(...all) + 100);
    expect(more.map((line) => line.replace(/ [\d.]+k$/, "")).sort()).toEqual(["Agent 1", "Agent 2", "waiting for a slot 1"]);
    for (const [name, j] of [["Agent 1", a], ["Agent 2", b]] as const) expect(Math.abs(tokens(more.find((line) => line.startsWith(name))!) - size(j.text) - 0.2 * (t - v.at(j.from + j.readMs)))).toBeLessThan(150);
    /* of two that ran at the same time the one that is pointed at, and in its own line */
    await v.pointAt(t, v.lane("Agent 2"));
    expect(v.note()![0]).toBe("Agent 2, " + duration(secondsOf(b)));
    expect(Math.abs(placed(page.$(STAGE + " .outline"))[1]! + 11 - v.lane("Agent 2"))).toBeLessThan(2);
    /* its own tools */
    const next = of("A")[1]!;
    await v.pointAt(v.at((a.to + next.from) / 2), v.lane("Agent 1"));
    expect(lasts(v.note()!.find((line) => line.startsWith("Agent 1 tools at work ")))).toBeCloseTo((next.from - a.to) / 1000, 0);
    /* while a prompt is read */
    const [ask] = of("main") as [Job], high = () => parseFloat(page.$(".stage-body").style.height), all4 = high();
    await v.pointAt(v.at(ask.from + ask.readMs / 2));
    expect(v.note()!.some((q) => /^reading [5-7],\d{3} tok\/s$/.test(q))).toBe(true);
    /* in a stretch with nobody else there is one line, and no empty room for the other three */
    await v.draw(v.at(ask.from), v.at(ask.to));
    expect([page.$$(".lane-name").map((n) => n.textContent), all4 - high()]).toEqual([["Main"], 3 * 22]);
  });
  it("keeps the moment under the pointer where it is when the wheel zooms, and on the page only with Ctrl", async () => {
    const v = await watch(talk(3)), { page } = v, x = 700, length = () => { const { from, to } = page.hud.state.frame!; return to - from; };
    await v.press("1");
    await v.world.pass(1);
    const t = v.momentAt(x), before = length();
    /* without Ctrl the page is scrolled */
    expect([v.turn(STAGE, x, { deltaY: -100 }), page.hud.view.range]).toEqual([true, null]);
    expect(v.turn(STAGE, x, { deltaY: -100, ctrlKey: true })).toBe(false);
    await v.world.pass(1);
    expect(length()).toBeLessThan(before * 0.9);
    expect(Math.abs(v.momentAt(x) - t)).toBeLessThan(150);
    /* sideways: what was under the pointer is moved by as much as the wheel */
    await v.world.pass(1);
    const later = v.momentAt(x);
    v.turn(STAGE, x, { deltaX: -120 });
    await v.world.pass(1);
    expect(Math.abs(v.momentAt(x + 120) - later)).toBeLessThan(150);
    /* with only the large chart in the window there is no page to scroll */
    await v.press("f", "1");
    await v.world.pass(1);
    expect(v.turn(STAGE, x, { deltaY: 100 })).toBe(false);
    await v.world.pass(1);
    expect(length()).toBeGreaterThan(before * 1.1);
  });
  it("takes a stretch back with a double click, and leaves no pin behind", async () => {
    const v = await watch(talk(3)), { page, server } = v, [, b] = server.jobs as [Job, Job, Job];
    await v.press("1");
    await v.world.pass(1);
    await v.draw(v.at(b.from - 1000), v.at(b.to + 1000));
    expect(page.hud.view.range).not.toBe(null);
    for (let k = 0; k < 2; k++) for (const type of ["pointerdown", "pointerup"]) page.point(STAGE, type, 940, 60);
    page.$(STAGE).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await v.world.pass(1);
    expect([page.hud.view.range, v.pins, page.$$(".pop").length]).toEqual([null, [], 0]);
  });
  it("tells the moment that is seen under it while the picture glides", async () => {
    const v = await visit(), { page, world } = v, sheet = page.$(STAGE + " canvas.data");
    /* what the browser would do with it: it moves the picture back to its place */
    let glide = { by: 0, since: 0, ms: 1 };
    Element.prototype.animate = function (this: Element, frames: Keyframe[], o: KeyframeAnimationOptions) {
      if (this === sheet) glide = { by: Number(/[\d.]+/.exec(String(frames[0]!["transform"]).slice("translate3d(".length))![0]), since: world.now, ms: Number(o.duration) };
      return { cancel: () => { if (this === sheet) glide.by = 0; } } as unknown as Animation;
    };
    void new Chat(v.server, "main", words(9000)).say(9000);
    await v.press("1");
    await world.pass(10);
    let most = 0;
    for (let k = 0; k < 9; k++) {
      await world.pass(0.27);
      page.point(STAGE, "pointermove", 600, 60);
      const off = glide.by * Math.max(0, 1 - (world.now - glide.since) / glide.ms);
      most = Math.max(most, off);
      expect(Math.abs(page.hud.hover.t! - v.momentAt(600 - off))).toBeLessThan(100);
      expect(around(page.hud.hover.t!)).toContain(v.note()![0]);
    }
    /* it was at least half a second away from its place now and then */
    expect(most).toBeGreaterThan(8);
  });
});

describe("pins", () => {
  const list = (page: Shown): string[][] => page.$$(".pop.pins .entry").map((n) => [n.querySelector(".flag")!, n.querySelector("b")!, n.querySelector(".dim")!, n.children[2]!].map((q) => q.textContent));
  it("mark a moment on every chart, tell how far they are apart, and lead back to their time", async () => {
    const v = await watch(talk(3), { store: FLAT }), { page, server, world } = v, [a, b] = server.jobs as [Job, Job, Job], chip = page.$$(".chips button")[2]!;
    await v.press("1");
    await world.pass(1);
    expect(chip.hidden).toBe(true);
    /* one while it writes, one in the pause after that. The right button is for the menu of the browser */
    const times = [v.at(a.to - 1000), v.at((a.to + b.from) / 2)];
    for (const type of ["pointerdown", "pointerup"]) page.point(STAGE, type, 300, 60, { button: 2 });
    for (const t of times) await v.click(t);
    await world.pass(1);
    v.pins.forEach((p, i) => expect(Math.abs(p.t - times[i]!)).toBeLessThan(100));
    expect(v.pins.map((p) => [p.n, p.what, p.text])).toEqual([[1, "Speed", "200 tok/s"], [2, "Speed", ""]]);
    const [one, two] = v.pins as [Pin, Pin], flags = drawn(page.$(STAGE + " canvas")).texts.filter((q) => /^\d$/.test(q.text));
    expect(flags.map((q) => q.text)).toEqual(["1", "2"]);
    flags.forEach((q, i) => expect(Math.abs(v.momentAt(q.x) - v.pins[i]!.t)).toBeLessThan(100));
    v.tap(chip);
    expect([chip.textContent, list(page)]).toEqual(["2", [["1", clock(one.t), "Speed 200 tok/s", ""], ["2", clock(two.t), "Speed", `+${Math.round((two.t - one.t) / 1000)}s`]]]);
    /* pointed at in the list, the crosshair is there on all charts */
    const [first, second] = page.$$(".pop.pins .entry") as [HTMLElement, HTMLElement];
    page.point(first, "pointerenter", 0, 0);
    expect([Math.abs(v.crossed - one.t) < 100, page.$(STAGE + " .cross").hidden]).toEqual([true, false]);
    page.point(first, "pointerleave", 0, 0);
    expect(page.$(STAGE + " .cross").hidden).toBe(true);
    v.tap(second.children[2] as HTMLElement);
    await world.pass(1);
    expect([page.hud.view.range, page.text(".range-chip")]).toEqual([{ from: one.t, to: two.t }, `${fromTo(one.t, two.t)}, ${duration((two.t - one.t) / 1000)}`]);
    /* ten minutes around it, or up to now if that is not so long ago */
    v.tap(second.children[1] as HTMLElement);
    const r = page.hud.view.range!;
    expect([r.to, r.to - r.from]).toEqual([Math.round(world.now), 600_000]);
    /* the first one goes: there is nothing left to be apart from */
    v.tap(first.querySelector<HTMLElement>("[title='Remove pin']")!);
    expect([chip.textContent, list(page), v.pins]).toEqual(["1", [["2", clock(two.t), "Speed", ""]], [two]]);
    await v.press("Escape", "Escape");
    await world.pass(1);
    expect([page.$$(".pop").length, page.hud.view.range]).toEqual([0, null]);
    /* a click at its place takes it away again */
    await v.click(two.t);
    expect([v.pins, chip.hidden]).toEqual([[], true]);
  });
  it("are remembered, come from the other tabs too, and are forgotten after 60 days", async () => {
    const world = new World(), { now } = world, pin = (n: number, t: number): Pin => ({ n, t, what: "Speed", text: n + "0 tok/s" }), old = pin(1, now - 61 * 86_400_000), kept = pin(3, now - 60_000);
    const v = await visit({ world, store: { [PINS]: JSON.stringify([old, null, kept]) } }), { page } = v, chip = page.$$(".chips button")[2]!;
    const elsewhere = (pins: Pin[]) => { const text = JSON.stringify(pins); world.local.set(PINS, text); window.dispatchEvent(new StorageEvent("storage", { key: PINS, newValue: text })); };
    expect([chip.hidden, chip.textContent]).toEqual([false, "1"]);
    v.tap(chip);
    expect(list(page)).toEqual([["3", clock(kept.t), "Speed 30 tok/s", ""]]);
    elsewhere([kept, pin(4, now - 20_000)]);
    expect([chip.textContent, list(page)[1]]).toEqual(["2", ["4", clock(now - 20_000), "Speed 40 tok/s", "+40s"]]);
    await world.pass(1);
    expect(drawn(page.$(STAGE + " canvas")).texts.filter((q) => /^[34]$/.test(q.text)).length).toBe(2);
    /* the next one has a number of its own */
    for (const type of ["pointerdown", "pointerup"]) page.point(STAGE, type, 500, 60);
    expect(v.pins.map((p) => p.n)).toEqual([5, 3, 4]);
    v.tap(chip);
    v.tap(button(page.$(".pop.pins"), "Remove all"));
    expect([v.pins, chip.hidden, page.$$(".pop").length]).toEqual([[], true, 0]);
    /* the last one is taken away in the other tab while the list is open here */
    elsewhere([kept]);
    v.tap(chip);
    elsewhere([]);
    expect([chip.hidden, page.$$(".pop").length]).toEqual([true, 0]);
    /* a store that was damaged does not keep the page from opening */
    await v.leave();
    const again = await visit({ store: { [PINS]: '[{"n":1,"t":' } });
    expect([again.page.$$(".chips button")[2]!.hidden, again.page.hud.state.live!.connected]).toEqual([true, "on"]);
  });
});

describe("the keys", () => {
  it("choose the period, pause, zoom and move through time, and go back to the period itself", async () => {
    const v = await watch(talk(2)), { page, world, server } = v, answer = server.answer.bind(server), minutes = () => { const r = page.hud.view.range; return r && (r.to - r.from) / 60_000; };
    let asked = 0;
    server.answer = (...x) => { asked++; return answer(...x); };
    for (const [key, name] of ["2d", "1m", "5m", "15m", "30m", "1h", "3h", "6h", "12h", "1d"].entries()) { await v.press(String(key)); expect(chosen(page)).toBe(name); }
    await v.press("R");
    await world.pass(1);
    /* the last run: from its first request on, and a little before it */
    expect(chosen(page)).toBe("Last run");
    expect(Math.abs(page.hud.state.frame!.from - v.at(server.jobs[0]!.from) + 1000)).toBeLessThan(500);
    await v.press("2", " ");
    asked = 0;
    await world.pass(10);
    expect([asked, page.hud.state.paused, page.text(".now-state")]).toEqual([0, true, "Paused"]);
    await v.press(" ");
    await world.pass(3);
    expect([asked > 3, page.hud.state.paused]).toEqual([true, false]);
    /* nearer, up to the present, and as many steps back */
    await v.press("+");
    await world.pass(1);
    expect([minutes()!.toFixed(2), page.text(".range-chip"), page.text(".live-chip"), page.$(".live-chip").hidden]).toEqual(["3.50", "last 3m 30s", "Back to 5m", false]);
    await v.press("-");
    expect([minutes(), chosen(page)]).toEqual([null, "5m"]);
    /* a quarter of what is shown, back and on again */
    page.press("ArrowLeft", { shiftKey: true });
    await world.pass(0.1);
    expect([minutes(), Math.round((world.now - page.hud.view.range!.to) / 5000) * 5]).toEqual([5, 75]);
    for (let k = 0; k < 2; k++) { await world.pass(1); page.press("ArrowRight", { shiftKey: true }); }
    expect([minutes(), page.hud.view.period]).toEqual([null, 300]);
  });
  it("step through the chart: a moment that was chosen stays the same while the picture moves on, until Esc", async () => {
    const v = await visit(), { page, world } = v, cross = page.$(STAGE + " .cross");
    void new Chat(v.server, "main", words(9000)).say(12_000);
    await v.press("1");
    await world.pass(15);
    await v.press("ArrowLeft");
    const first = page.hud.hover.t!;
    expect([cross.hidden, world.now - first < 2000, world.now - first > 200]).toEqual([false, true, true]);
    await v.press(...Array<string>(9).fill("ArrowLeft"));
    const t = page.hud.hover.t!, x = placed(cross)[0]!, step = (first - t) / 9;
    expect(step).toBeGreaterThan(200);
    expect(around(t)).toContain(v.note()![0]);
    expect(v.note()![1]).toBe("generating 200 tok/s");
    await world.pass(6);
    expect([page.hud.hover.t, cross.hidden, clock(t)]).toEqual([t, false, v.note()![0]]);
    /* six seconds of a minute further to the left */
    expect(x - placed(cross)[0]!).toBeGreaterThan(972 / 10 - 20);
    await v.press("ArrowRight");
    expect(page.hud.hover.t! - t).toBeCloseTo(step, -1);
    await v.press("Enter");
    expect(v.pins).toEqual([{ n: 1, t: Math.round(page.hud.hover.t!), what: "Speed", text: "200 tok/s" }]);
    /* the next picture does not bring it back */
    await v.press("Escape");
    await world.pass(3);
    expect([page.hud.hover.t, cross.hidden, v.note(), page.hud.view.period]).toEqual([null, true, null, 60]);
    /* a pointer that rests stays at its place instead */
    page.point(STAGE, "pointermove", 500, 60);
    const under = page.hud.hover.t!;
    await world.pass(5);
    expect([Math.abs(page.hud.hover.t! - under - 5000) < 1100, Math.abs(placed(cross)[0]! - 500) < 1]).toEqual([true, true]);
  });
  it("are left alone while somebody types, while a question is asked, with Ctrl or Alt, and on a button", async () => {
    const v = await watch(talk(2)), { page } = v, shown = () => [page.hud.view.period, page.hud.view.range, page.hud.state.paused, page.hud.hover.t, document.body.className, page.$$("dialog").length, v.pins.length], calm = shown(), KEYS = ["1", "r", " ", "+", "ArrowLeft", "f", "?", "Enter"];
    for (const field of ["textarea", "footer select"]) {
      page.$(field).focus();
      await v.press(...KEYS);
      expect(shown()).toEqual(calm);
      page.$(field).blur();
    }
    for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) for (const k of KEYS) page.press(k, more);
    await v.world.pass(0.2);
    expect(shown()).toEqual(calm);
    /* a button that was reached with Tab has Space and Enter for itself, also while there is a moment that could be pinned */
    page.point(STAGE, "pointermove", 500, 60);
    const resting = shown();
    page.$(".periods button").focus();
    page.press(" ");
    page.press("Enter");
    expect(shown()).toEqual(resting);
    page.point(STAGE, "pointerleave", 0, 0);
    /* one that was clicked with the mouse does not keep them */
    page.$("[data-period='300']").focus();
    v.tap("[data-period='300']");
    page.press(" ");
    expect(page.hud.state.paused).toBe(true);
    page.press(" ");
    /* the name of a task is asked for */
    v.tap(".tasks button.link");
    expect(page.$$("dialog.ask").length).toBe(1);
    (document.activeElement as HTMLElement).blur();
    await v.press(...KEYS.filter((k) => k !== "?"));
    expect(shown()).toEqual([...calm.slice(0, 5), 1, 0]);
  });
  it("show themselves in a card, that lets no other key through and closes with the same key", async () => {
    const v = await watch(talk(1)), { page } = v;
    await v.press("?");
    expect(page.text("dialog.help h3")).toBe("Keys and hints");
    await v.press("1", " ", "f");
    expect([page.hud.view.period, page.hud.state.paused, document.body.className]).toEqual([300, false, ""]);
    await v.press("?");
    expect(page.$$("dialog").length).toBe(0);
    await v.press("?", "Escape", "1");
    expect([page.$$("dialog").length, page.hud.view.period]).toEqual([0, 60]);
  });
  it("go back with Esc one step at a time: a card, the time, whose requests, the large picture", async () => {
    const v = await watch(talk(2)), { page, server } = v, [a] = server.jobs as [Job, Job], state = () => [page.$$(".pop").length, page.hud.view.range !== null, page.hud.view.only !== null, document.body.classList.contains("focus")];
    await v.press("f", "1");
    await v.world.pass(1);
    await v.click(v.at(a.to - 1000));
    v.tap(page.$(".lane-name"));
    await v.draw(v.at(a.from), v.at(a.to));
    page.point(STAGE, "pointerleave", 0, 0);
    v.tap(page.$$(".chips button")[2]!);
    await v.world.pass(1);
    const seen = [state()];
    for (let k = 0; k < 4; k++) { await v.press("Escape"); seen.push(state()); }
    expect(seen).toEqual([[1, true, true, true], [0, true, true, true], [0, false, true, true], [0, false, false, true], [0, false, false, false]]);
    /* and first of all the crosshair */
    await v.press("f", "ArrowLeft", "Escape");
    expect([page.hud.hover.t, state()]).toEqual([null, [0, false, false, true]]);
  });
});

describe("a large chart", () => {
  const PLOT = ".large-plot", CANVAS = PLOT + " canvas", total = (j: Job): number => j.gen + j.read + j.cached, sum = (list: Job[], f: (j: Job) => number): number => list.reduce((n, j) => n + f(j), 0);
  const large = (page: Shown): HTMLSelectElement => page.$("dialog.large select.title") as HTMLSelectElement, titleOf = (page: Shown): string => large(page).options[large(page).selectedIndex]!.textContent;
  /** The figures above the chart that can be seen: ["Average 13,025", …]. */
  const figures = (page: Shown): string[] => page.$$("dialog.large .figure").filter((n) => !n.hidden).map((n) => [...n.children].map((q) => q.textContent).join(" "));
  async function choose(v: Visit, title: string): Promise<void> { const s = large(v.page), o = [...s.options].find((q) => q.textContent === title)!; s.value = o.value; s.dispatchEvent(new Event("change")); await v.world.pass(1); }
  const open = async (v: Visit, title = "Generation speed"): Promise<void> => { v.tap(".figure.gen"); await v.world.pass(1); if (title !== "Generation speed") await choose(v, title); };
  const seconds = (n: number): string => digits(n, 1) + " s", cachedShare = (j: Job): number => j.cached / (j.cached + j.read) * 100;

  it("has the figures of the requests, and the arrow keys go from one to the next", async () => {
    const v = await visit({ before: talk(4) }), { page, server } = v, { jobs } = server, pauses = jobs.slice(1).map((j, i) => ({ t: j.from, v: (j.from - jobs[i]!.to) / 1000 }));
    const each = (f: (j: Job) => number) => jobs.map((j) => ({ t: j.to, v: f(j) })), mean = (list: { v: number }[]) => list.reduce((n, q) => n + q.v, 0) / list.length;
    const charts: [title: string, values: { t: number; v: number }[], text: (v: number) => string, average?: number | undefined, unit?: string][] = [
      ["Context after every request", each(contextOf), whole], ["Tokens per request", each(total), whole], ["Duration of every request", each(secondsOf), seconds],
      ["Prompt taken from the cache", each(cachedShare), (n) => digits(n, n < 10 ? 1 : 0) + "%", sum(jobs, (j) => j.cached) / sum(jobs, (j) => j.cached + j.read) * 100], ["Steps per second", each(() => 200), (n) => n + " steps/s"], ["Pauses of the client", pauses, seconds, undefined, "Pauses"],
    ];
    for (const [title, values, text, average, unit = "Requests"] of charts) {
      const numbers = values.map((q) => q.v);
      await open(v, title);
      expect(figures(page)).toEqual(["Under the pointer —", "Average " + text(average ?? mean(values)), "Highest " + text(Math.max(...numbers)), "Lowest " + text(Math.min(...numbers)), `${unit} ${values.length}`]);
      /* from the last one back to the first, where it stays */
      for (const { t, v: value } of [...values.toReversed(), values[0]!]) {
        await v.press("ArrowLeft");
        const [at, under] = [...page.$("dialog.large .figure").children].map((n) => n.textContent);
        expect(around(v.at(t), 400)).toContain(at);
        expect(under).toBe(text(value));
      }
      await v.press("ArrowRight");
      expect(figures(page)[0]).toContain(text(values[1]!.v));
      /* a pointer some pixels beside it means it too, and is told its moment */
      page.point(PLOT, "pointermove", v.placeOf(v.at(values[1]!.t), CANVAS) + 9, 300);
      expect(around(v.at(values[1]!.t), 400)).toContain(v.note()![0]);
      expect(v.note()![1]).toContain(text(values[1]!.v));
      await v.press("Escape");
      /* closed it is no longer worked out, and its crosshair is gone from all the other charts */
      expect([page.$$("dialog").length, page.tab.view().big, page.hud.hover.t]).toEqual([0, null, null]);
    }
  });
  it("tells how fast it was, how many ran at once and what the time was used for", async () => {
    const v = await visit({ before: async (s) => {
      const main = new Chat(s, "main", words(9000)), guest = new Chat(s, "guest", words(7000));
      await main.say(800, 0, 9);
      await Promise.all([main.say(3000, 2000, 0), s.clock.sleep(2).then(() => guest.say(2400))]);
    } }), { page, server } = v, [a, b, c] = server.jobs as [Job, Job, Job];
    await open(v);
    /* one after the other they write 200 a second, side by side twice as many. How long somebody wrote: the third one began and ended while the second one did */
    const wrote = a.genMs + b.genMs, each = [a, b, c].reduce((n, j) => n + j.genMs, 0);
    expect([c.from > b.from, c.to < b.to]).toEqual([true, true]);
    expect(figures(page)).toEqual(["Under the pointer —", `Average ${whole(200 * each / wrote)} tok/s`, "Each request 200 tok/s", "At once " + digits(each / wrote, 1), "Highest 400 tok/s", "Lowest 200 tok/s", "Requests 3"]);
    const [from, to] = [page.hud.state.frame!.from, page.hud.state.frame!.to];
    await v.pointAt(v.at((c.from + c.readMs + c.to) / 2));
    expect(figures(page)[0]).toMatch(/400 tok\/s$/);
    /* nobody writes in the middle of the pause */
    await v.pointAt(v.at((a.to + b.from) / 2));
    expect(figures(page)[0]).toMatch(/ —$/);
    page.point(STAGE, "pointerleave", 0, 0);

    await choose(v, "Requests at once");
    const busy = [a, b, c].reduce((n, j) => n + j.to - j.from, 0) / (to - from);
    expect(figures(page)).toEqual(["Under the pointer —", "Now 0", "Average " + digits(busy, 1), "Highest 2", "Lowest 0", "Requests 3"]);

    await choose(v, "Model / tools");
    /* every moment counts once, and while somebody writes nobody else's reading counts */
    const writing = wrote / 1000, reading = (a.readMs + b.readMs) / 1000, tools = (b.from - a.to) / 1000, work = writing + reading;
    expect(figures(page)).toEqual(["Under the pointer —", `Model ${percent(work, work + tools)}, ${duration(work)}`, "Writing " + duration(writing), "Reading " + duration(reading), "Tools " + duration(tools)]);
    await choose(v, "Reading speed");
    expect(figures(page)[1]).toMatch(/^Average [67],\d{3} tok\/s$/);
    /* through all of them with the keys, and round again */
    const all = [...large(page).options].map((o) => o.textContent), seen = [titleOf(page)];
    for (let k = 0; k < all.length; k++) { await v.press("]"); seen.push(titleOf(page)); }
    expect([seen[0], new Set(seen).size, seen.at(-1)]).toEqual(["Reading speed", all.length, "Reading speed"]);
    await v.press("[");
    expect(titleOf(page)).toBe("Generation speed");
    await v.press("[");
    expect([all.length, titleOf(page)]).toEqual([12, all.at(-1)]);
  });
  it("counts the pause of a request that had to wait for room as a part of its time, and as time of the model", async () => {
    const v = await visit({ store: FLAT, before: async (s) => {
      const answer = new Chat(s, "main", words(9000)).say(2400);
      await s.clock.sleep(6);
      s.pause(s.jobs[0]!);
      await s.clock.sleep(8);
      s.resume(s.jobs[0]!);
      await answer;
    } }), { page, server } = v, j = server.jobs[0]!, held = j.waited / 1000, inside = v.at(j.from + 10_000);
    expect(held).toBeGreaterThan(8);
    expect(page.$$(".lane-key span").map((n) => n.textContent)).toEqual(["reading", "writing, height = speed", "paused"]);
    /* in the middle of the pause it is still this request */
    await v.click(inside, v.lane("Main"));
    expect(page.text(".pop.inspect header")).toContain(duration(secondsOf(j) + held));
    expect(items(page.$(".pop.inspect"))["Paused"]).toBe(`${duration(held)} · the shared context was full`);
    page.point(STAGE, "pointerleave", 0, 0);
    await v.press("Escape");
    await open(v, "Model / tools");
    expect(figures(page)).toEqual(["Under the pointer —", `Model 100%, ${duration(secondsOf(j) + held)}`, "Writing " + duration(j.genMs / 1000), "Reading " + duration(j.readMs / 1000), "Paused " + duration(held), "Tools 0"]);
    page.point(PLOT, "pointermove", v.placeOf(inside, CANVAS), 300);
    expect(v.note()![1]).toBe("paused 100% 2.0s");
    expect(figures(page)[0]).toContain("100% model");
  });
  it("knows how much time went into text that was read once more, and how many of the guessed tokens were kept", async () => {
    const DRAFT = 2, steps = [1.6, 2, 2.4], v = await visit({ server: { draft: DRAFT }, before: async (s) => {
      const one = new Chat(s, "one", words(9000)), two = new Chat(s, "two", words(4000));
      await one.say(600, 0, 2, { perStep: steps[0]! });
      /* another chat takes its place in the context, and then RAM is needed for something else */
      await two.say(800, 0, 2, { perStep: steps[1]! });
      s.forget();
      await one.say(1000, 1200, 2, { perStep: steps[2]! });
    } }), { page, server } = v, [a, , c] = server.jobs as [Job, Job, Job];
    expect(c.cached).toBe(0);
    await open(v, "Time lost by reading again");
    /* what had been read before is the prompt of its first request. The answer to it does not count: a client may send that back in other words */
    const again = seconds(c.readMs / 1000 * size(a.text) / c.read);
    expect(figures(page)).toEqual(["Under the pointer —", "Average " + again, "Highest " + again, "Lowest " + again, "Requests 1"]);
    await choose(v, "Guessed tokens accepted");
    /* a step gives one token of its own and those of the guesses that fit */
    const kept = steps.map((n) => (n - 1) / DRAFT * 100), all = sum(server.jobs, (j) => j.gen - j.steps) / (sum(server.jobs, (j) => j.steps) * DRAFT) * 100;
    expect(figures(page)).toEqual(["Under the pointer —", `Average ${whole(all)}%`, `Highest ${whole(kept[2])}%`, `Lowest ${whole(kept[0])}%`, "Requests 3"]);
    await choose(v, "Steps per second");
    for (const n of steps.toReversed()) { await v.press("ArrowLeft"); expect(figures(page)[0]).toContain(` ${whole(200 / n)} steps/s`); }
  });
  it.each([["a few requests", "1", talk(4)], ["a hundred", "2", async (s: Server) => { const chat = new Chat(s, "main", words(9000)); for (let k = 0; k < 100; k++) await chat.say(60 + 2 * k, 40, 1.5); }]] as const)("draws %s, each at its end and as high as the scale on the left says, and the average as a line", async (_many, key, before) => {
    const v = await visit({ before }), { page, server } = v;
    await v.press(key);
    await open(v);
    const ink = watchInk(page.$(CANVAS));
    for (const [title, value] of [["Tokens per request", total], ["Duration of every request", secondsOf]] as const) {
      await choose(v, title);
      /* the numbers on the left stand beside lines from edge to edge */
      const numbers = drawn(page.$(CANVAS)).texts.filter((q) => q.x < 48).map((q) => Number(q.text.replace("k", "")) * (q.text.endsWith("k") ? 1000 : 1)), lines = ink.boxes.filter((b) => b.w > 1000 && b.h === 1).map((b) => b.y);
      expect([numbers.length > 3, lines.length]).toEqual([true, numbers.length]);
      const height = (n: number) => lines[0]! + (n - numbers[0]!) * (lines.at(-1)! - lines[0]!) / (numbers.at(-1)! - numbers[0]!);
      expect(ink.dots.length).toBe(server.jobs.length);
      server.jobs.forEach((j, i) => {
        expect(Math.abs(ink.dots[i]!.x - v.placeOf(v.at(j.to), CANVAS))).toBeLessThan(10);
        expect(Math.abs(ink.dots[i]!.y - height(value(j)))).toBeLessThan(1.5);
      });
      const mean = sum(server.jobs, value) / server.jobs.length;
      expect(ink.dashes.some((d) => Math.abs(d.y - height(mean)) < 1.5 && d.to - d.from > 1000)).toBe(true);
    }
  });
  it("pins with one click one moment, however often it was opened, and writes the value beside the pin", async () => {
    const v = await visit({ before: talk(3) }), { page, server } = v, [a, b] = server.jobs as [Job, Job, Job], click = () => v.click(v.at(a.to), 300, PLOT);
    await v.press("1");
    for (let k = 0; k < 3; k++) { await open(v, "Tokens per request"); await v.press("Escape"); }
    await open(v, "Tokens per request");
    for (const type of ["pointerdown", "pointerup"]) page.point(PLOT, type, 800, 300, { button: 2 });
    await click();
    expect(v.pins.map((p) => [p.n, p.what, p.text])).toEqual([[1, "Tokens per request", whole(total(a)) + " tokens"]]);
    /* the note beside the pointer: when it ended, and how much it was */
    expect(around(v.at(a.to), 400)).toContain(v.note()![0]);
    expect(v.note()![1]).toBe(`Tokens per request ${whole(total(a))} tokens`);
    await v.world.pass(1);
    expect(drawn(page.$(CANVAS)).texts.filter((q) => q.y < 20 && q.x > 48).map((q) => q.text)).toEqual(["1", whole(total(a)) + " tokens"]);
    /* between two requests there is nothing to tell, but a moment to pin */
    page.point(PLOT, "pointermove", v.placeOf(v.at((a.to + b.to) / 2), CANVAS), 300);
    await v.world.pass(0.1);
    expect(v.note()).toBe(null);
    page.point(PLOT, "pointerleave", 0, 0);
    /* with the keys: the last request */
    await v.press("ArrowLeft", "Enter");
    expect(v.pins.map((p) => [p.n, p.text])).toEqual([[1, whole(total(a)) + " tokens"], [2, whole(total(server.jobs[2]!)) + " tokens"]]);
    /* nearer to the present: the first one is not in the picture any more, neither here nor on the page behind */
    const flags = () => [CANVAS, STAGE + " canvas"].map((q) => drawn(page.$(q)).texts.filter((p) => p.y < 20 && /^[12]$/.test(p.text)).map((p) => p.text));
    await v.press("Enter", "Enter");
    await v.world.pass(1);
    expect(flags()).toEqual([["1", "2"], ["1", "2"]]);
    for (let k = 0; k < 3; k++) await v.press("+");
    await v.world.pass(1);
    expect(flags()).toEqual([["2"], ["2"]]);
    for (let k = 0; k < 3; k++) await v.press("-");
    await v.world.pass(1);
    await v.press("Enter");
    await click();
    expect(v.pins).toEqual([]);
  });
  it("goes on with the picture under a mouse that rests, but stays at a moment that was chosen with the keys", async () => {
    const v = await visit(), { page, world } = v, told = () => page.text("dialog.large .figure .label");
    void new Chat(v.server, "main", words(9000)).say(9000);
    await v.press("1");
    await world.pass(12);
    await open(v);
    page.point(PLOT, "pointermove", v.placeOf(world.now - 5000, CANVAS), 300);
    const under = page.hud.hover.t!;
    await world.pass(5);
    expect(Math.abs(page.hud.hover.t! - under - 5000)).toBeLessThan(1100);
    expect(around(page.hud.hover.t!)).toContain(told());
    expect(v.note()![1]).toBe("Generation speed 200 tok/s");
    /* on a line every step is some pixels back, or on */
    const from = page.hud.hover.t!, moments: number[] = [];
    for (const key of ["ArrowLeft", "ArrowLeft", "ArrowRight"]) { page.press(key); moments.push(page.hud.hover.t! - from); }
    expect(moments[0]).toBeLessThan(-100);
    expect([moments[1]! / moments[0]!, moments[2]! / moments[0]!].map((n) => n.toFixed(2))).toEqual(["2.00", "1.00"]);
    const t = page.hud.hover.t!;
    await world.pass(3);
    expect([page.hud.hover.t, v.note()]).toEqual([t, null]);
    expect(around(t)).toContain(told());
    /* beside the scale on the left there is no time: that is the left edge */
    page.point(PLOT, "pointermove", 10, 300);
    expect(page.hud.hover.t).toBe(page.hud.state.frame!.from);
    /* the wheel needs no Ctrl here, and what is under the pointer stays there */
    const at = v.momentAt(900, CANVAS);
    expect(v.turn(PLOT, 900, { deltaY: -100 })).toBe(false);
    await world.pass(1);
    expect(page.hud.state.frame!.to - page.hud.state.frame!.from).toBeLessThan(50_000);
    expect(Math.abs(v.momentAt(900, CANVAS) - at)).toBeLessThan(100);
  });
  it("shows a stretch that is drawn on it, and Esc goes back to the time it was opened with before it closes", async () => {
    const v = await visit({ before: talk(4) }), { page, server } = v, [, b, c] = server.jobs as [Job, Job, Job, Job];
    await v.press("1");
    await v.world.pass(1);
    await v.draw(v.at(b.from - 1000), v.at(c.to + 1000));
    const before = page.hud.view.range!;
    await open(v, "Tokens per request");
    expect(figures(page).at(-1)).toBe("Requests 2");
    const [from, to] = [v.at(c.to - 1800), v.at(c.to + 700)].map((t) => v.placeOf(t, CANVAS)) as [number, number];
    page.point(PLOT, "pointerdown", to, 300);
    page.point(PLOT, "pointermove", from, 300);
    expect(v.note()!.at(-1)).toBe("Let go to look at this time");
    expect(v.note()![0]).toMatch(/, 2\.5s$/);
    page.point(PLOT, "pointerup", from, 300);
    page.point(PLOT, "pointerleave", 0, 0);
    await v.world.pass(1);
    expect((page.hud.view.range!.to - page.hud.view.range!.from) / 1000).toBeCloseTo(2.5, 0);
    expect([figures(page).at(-1), figures(page)[1], page.text("dialog.large .periods-too .chip")]).toEqual(["Requests 1", "Average " + whole(total(c)), "Selection"]);
    await v.press("Escape");
    expect([page.hud.view.range, page.$$("dialog.large").length]).toEqual([before, 1]);
    /* from there to the present, or to another period: then nothing is left to go back to */
    v.tap("dialog.large .periods-too .chip");
    await v.world.pass(1);
    expect([page.hud.view.range, page.$$("dialog.large .periods-too .chip").length, page.text("dialog.large .periods-too [aria-pressed=true]")]).toEqual([null, 0, "1m"]);
    v.tap(page.$$("dialog.large .periods-too button").find((n) => n.textContent === "15m")!);
    await v.world.pass(1);
    expect([page.hud.view.period, page.hud.view.range, page.text("dialog.large .periods-too [aria-pressed=true]"), figures(page).at(-1)]).toEqual([900, null, "15m", "Requests 4"]);
    /* a double click takes back what was drawn */
    for (const [type, x] of [["pointerdown", 900], ["pointermove", 1100], ["pointerup", 1100]] as const) page.point(PLOT, type, x, 300);
    expect(page.hud.view.range).not.toBe(null);
    page.$(PLOT).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(page.hud.view.range).toBe(null);
    page.point(PLOT, "pointerleave", 0, 0);
    await v.press("Escape");
    expect([page.$$("dialog.large").length, page.hud.view.period]).toEqual([0, 900]);
  });
  it("hands out its values as a table, one line for every request", async () => {
    const v = await visit({ before: talk(3) }), { page, server } = v, copied: string[] = [], write = vi.spyOn(navigator.clipboard, "writeText").mockImplementation((text) => { copied.push(text); return Promise.resolve(); });
    await open(v, "Tokens per request");
    const copy = button(page.$("dialog.large"), "Copy values");
    v.tap(copy);
    await v.world.pass(0.1);
    expect(copy.textContent).toBe("Copied");
    const [head, ...rows] = copied[0]!.split("\n").map((line) => line.split("\t"));
    expect(head).toEqual(["time", "tokens"]);
    expect(rows.map((r) => r[1])).toEqual(server.jobs.map((j) => whole(total(j))));
    rows.forEach((r, i) => expect(around(v.at(server.jobs[i]!.to), 400).map((t) => day(v.world.now) + " " + t)).toContain(r[0]));
    await v.world.pass(2);
    expect(copy.textContent).toBe("Copy values");
    /* what a column is made of: a share for each */
    await choose(v, "Model / tools");
    v.tap(copy);
    await v.world.pass(0.1);
    const [names, ...parts] = copied[1]!.split("\n").map((line) => line.split("\t"));
    expect(names).toEqual(["time", "writing %", "reading %", "paused %", "tools %"]);
    /* 5 minutes in columns of 2 seconds */
    const [writes, reads, , tools] = [1, 2, 3, 4].map((i) => parts.reduce((n, r) => n + Number(r[i]) / 100 * 2, 0)) as [number, number, number, number];
    expect(writes).toBeCloseTo(sum(server.jobs, (j) => j.genMs) / 1000, 0);
    expect(reads).toBeCloseTo(sum(server.jobs, (j) => j.readMs) / 1000, 0);
    expect(tools).toBeCloseTo(sum(server.jobs.slice(1), (j) => j.from) / 1000 - sum(server.jobs.slice(0, -1), (j) => j.to) / 1000, 0);
    write.mockRestore();
  });

  const HOUR = 3_600_000;
  /** Points at a moment of a chart whose axis tells days. */
  const pointThere = (v: Visit, t: number): void => { const { from, to } = v.page.hud.state.frame!; v.page.point(PLOT, "pointermove", 48 + (t - from) / (to - from) * 1442, 300); };
  it("adds up long periods in columns, and says for which hours or which day each of them stands", async () => {
    const v = await visit({ before: async (s) => {
      for (let d = 0; d < 3; d++) {
        const chat = new Chat(s, "day " + d, words(9000 + 500 * d));
        for (const many of [2, 3]) { for (let k = 0; k < many; k++) await chat.say(400 + 100 * k, 900, 5); await s.clock.sleep(5 * 3600); }
        await s.clock.sleep(14 * 3600);
      }
    } }), { page, server } = v;
    /** By the even hour of the local time, or by the day, in which they ended. */
    const by = (start: (d: Date) => number) => { const out = new Map<number, Job[]>(); for (const j of server.jobs) { const k = start(new Date(v.at(j.to))); out.set(k, [...out.get(k) ?? [], j]); } return [...out]; };
    v.tap("[data-period='604800']");
    await open(v, "Tokens per request");
    const hours = by((d) => d.setHours(d.getHours() - d.getHours() % 2, 0, 0, 0));
    expect([hours.length, page.text("dialog.large > .note")]).toEqual([6, "Generated, read and cached tokens together. Every column adds up 2 h."]);
    for (const [from, jobs] of hours.toReversed()) {
      /* with the keys from one to the one before it, and the mouse says of it what it is */
      await v.press("ArrowLeft");
      expect(figures(page)[0]).toContain(whole(sum(jobs, total)));
      pointThere(v, from + HOUR);
      expect(v.note()!.slice(0, 3)).toEqual([between(from, from + 2 * HOUR), `Tokens per request ${whole(sum(jobs, total))} tokens`, `requests ${jobs.length}`]);
    }
    page.point(PLOT, "pointerleave", 0, 0);
    /* an average of single requests would say nothing beside sums of many: there is no line for it, but for a share there is */
    const ink = watchInk(page.$(CANVAS)), across = () => ink.dashes.filter((d) => d.to - d.from > 1000).length;
    await v.press("ArrowLeft");
    expect([ink.boxes.length > 6, across()]).toEqual([true, 0]);
    await choose(v, "Prompt taken from the cache");
    expect(across()).toBe(1);
    /* of a share the average of all their tokens, and how far it went up and down */
    const [from, jobs] = hours[1]!, shares = jobs.map((j) => whole(cachedShare(j)) + "%");
    pointThere(v, from + HOUR);
    expect(v.note()!.slice(1, 4)).toEqual([`Prompt taken from the cache ${percent(sum(jobs, (j) => j.cached), sum(jobs, (j) => j.cached + j.read))}`, `from – to ${shares[0]!} – ${shares.at(-1)!}`, "requests 3"]);
    /* two months: a column for every day */
    v.tap(page.$$("dialog.large .periods-too button").find((n) => n.textContent === "60d")!);
    await choose(v, "Tokens per request");
    const days = by((d) => d.setHours(0, 0, 0, 0));
    expect([days.length > 2, page.text("dialog.large > .note").endsWith("Every column adds up a day.")]).toEqual([true, true]);
    for (const [midnight, own] of days) if (midnight + 24 * HOUR < v.world.now) { pointThere(v, midnight + 12 * HOUR); expect(v.note()!.slice(0, 3)).toEqual([`${weekday(midnight)} ${day(midnight)}`, `Tokens per request ${whole(sum(own, total))} tokens`, `requests ${own.length}`]); }
  });
  it("tells of every column what its time was used for: a share for each and how long, and only how long while it is not over", async () => {
    const v = await visit({ before: async (s) => { const chat = new Chat(s, "main", words(9000)); for (let k = 0; k < 20; k++) await chat.say(5000, 3000, 14); } }), { jobs } = v.server, STEP = 300_000;
    await v.press("8");
    await open(v, "Model / tools");
    expect(v.page.text("dialog.large > .note")).toContain("Every column stands for 5 min, its height is the share of that time.");
    const first = Math.floor(v.at(jobs[0]!.from) / STEP) * STEP, within = (a: number, b: number, c: number) => Math.max(0, Math.min(v.at(b), c + STEP) - Math.max(v.at(a), c)) / 1000;
    const used = (c: number): Record<string, number> => ({ writing: sum(jobs, (j) => within(j.from + j.readMs, j.to, c)), reading: sum(jobs, (j) => within(j.from, j.from + j.readMs, c)), tools: jobs.slice(1).reduce((n, j, i) => n + within(jobs[i]!.to, j.from, c), 0) });
    for (const [column, over] of [[first, true], [first + STEP, true], [first + 2 * STEP, false]] as const) {
      pointThere(v, over ? column + STEP / 2 : (column + v.world.now) / 2);
      const [title, ...lines] = v.note()!, told = lines.filter((q) => /^(writing|reading|tools)/.test(q));
      /* one that is not over goes up to the last look at the server */
      expect(over ? [between(column, column + STEP)] : [0, 1000].map((ms) => `${clock(column)} – ${clock(v.world.now - ms)}`)).toContain(title);
      expect(told.map((q) => q.split(" ")[0])).toEqual(["writing", "reading", "tools"]);
      for (const q of told) {
        const sec = used(column)[q.split(" ")[0]!]!, part = /([\d.]+)%/.exec(q)?.[1];
        expect(Math.abs(lasts(q) - sec)).toBeLessThan(1.1);
        if (over) expect(Math.abs(Number(part) - sec / 3)).toBeLessThan(0.7); else expect(part).toBe(undefined);
      }
    }
    /* and above it the share of the model in that column */
    const { writing, reading, tools } = used(first) as { writing: number; reading: number; tools: number };
    pointThere(v, first + STEP / 2);
    expect(Math.abs(Number(/(\d+)% model/.exec(figures(v.page)[0]!)![1]) - (writing + reading) / (writing + reading + tools) * 100)).toBeLessThan(1);
  });
  it("shows a sensor as the monitor told it, and beside it what it says now", async () => {
    const world = new World(), stage = new Stage(world), answer = stage.answer.bind(stage), told: { t: number; v: number }[] = [];
    interface Node { SensorId?: string; RawValue?: number; Children: Node[] }
    const load = (n: Node): number | undefined => (n.SensorId === "/gpu-nvidia/0/load/0" ? n.RawValue : n.Children.map(load).find((q) => q !== undefined));
    stage.answer = (path, ...more) => { const a = answer(path, ...more); if (path === "/data.json" && a && a !== "silent") told.push({ t: world.now, v: load(JSON.parse(a.body) as Node)! }); return a; };
    world.server = stage;
    const v = new Visit(world, stage.server, await show(world)), { page } = v;
    await world.pass(3);
    await world.play(() => talk(2)(stage.server));
    await v.press("1");
    await open(v, "GPU load");
    await world.pass(1);
    const text = (n: number) => (n > 99 ? share(n) : digits(n, n < 10 ? 1 : 0) + "%"), most = Math.max(...told.map((q) => q.v)), least = Math.min(...told.map((q) => q.v)), shown = figures(page);
    expect([shown[1], shown[3], shown[4]]).toEqual(["Now " + text(told.at(-1)!.v), "Highest " + text(most), "Lowest " + text(least)]);
    expect(Math.abs(Number(shown[5]!.replace("Values ", "")) - told.length)).toBeLessThan(2);
    /* right at a reading it is that reading */
    const high = told.find((q) => q.v === most)!;
    page.point(PLOT, "pointermove", v.placeOf(high.t, CANVAS), 300);
    expect(Math.abs(parseFloat(v.note()![1]!.replace("GPU load ", "")) - high.v)).toBeLessThan(3);
    expect(v.note()![0]).toBe(clock(high.t));
    /* the scale of a temperature goes up to where it is red, at 80 degrees, however cool it was */
    await choose(v, "GPU temperature");
    expect(Number(/\d+/.exec(figures(page).find((q) => q.startsWith("Highest"))!)![0])).toBeLessThan(65);
    expect(Math.max(...drawn(page.$(CANVAS)).texts.filter((q) => q.x < 48).map((q) => Number(q.text)))).toBeGreaterThanOrEqual(80);
  });
  it("says that there is nothing where nothing was, and the keys do no harm there", async () => {
    const v = await visit(), { page } = v;
    for (const [title, zeros] of [["Tokens per request", ["Requests 0"]], ["Generation speed", ["Requests 0"]], ["Model / tools", ["Writing 0", "Reading 0", "Tools 0"]], ["Requests at once", ["Now 0", "Requests 0"]]] as const) {
      await open(v, title);
      await v.press("ArrowLeft");
      pointThere(v, v.world.now - 60_000);
      expect(drawn(page.$(CANVAS)).texts.map((q) => q.text)).toContain("nothing in this period");
      /* besides the moment itself there are only zeros */
      expect([v.note(), figures(page).filter((q) => /\d/.test(q.replace(/^[\d:]+ /, "")))]).toEqual([null, zeros]);
      page.point(PLOT, "pointerleave", 0, 0);
      await v.press("Escape");
    }
    expect(v.pins).toEqual([]);
  });
});

describe("the bar at the bottom", () => {
  it("keeps the period for the next visit, and in a narrow window it is chosen from a list", async () => {
    const world = new World(), first = await visit({ world });
    first.tap("[data-period='900']");
    await first.leave();
    const v = await visit({ world }), { page } = v, list = page.$(".period-pick") as HTMLSelectElement, pick = async (value: string) => { list.value = value; list.dispatchEvent(new Event("change")); await world.pass(1); };
    expect([chosen(page), list.value]).toEqual(["15m", "900"]);
    await pick("60");
    expect([chosen(page), world.local.get("local-llama-hud-period")]).toEqual(["1m", "60"]);
    /* while a stretch is shown none of them is chosen in the list, so the one from before can be chosen again */
    await v.draw(world.now - 40_000, world.now - 20_000);
    expect([page.hud.view.range === null, list.value]).toEqual([false, ""]);
    await pick("60");
    expect([page.hud.view.range, chosen(page)]).toEqual([null, "1m"]);
    await pick("run");
    expect(chosen(page)).toBe("Last run");
  });
  it("shows in grey the periods that would show no more than the shorter one beside them", async () => {
    const { page, world, server } = await watch(talk(1)), names = page.$$(".periods button").map((n) => n.textContent), grey = () => page.$$(".periods .beyond").map((n) => n.textContent);
    expect(grey()).toEqual(names.slice(names.indexOf("5m")));
    await world.pass(60);
    /* what is known is more than a minute old: five minutes show it all, a quarter of an hour would show nothing more. It is stored by the minute */
    expect(grey()).toEqual(names.slice(names.indexOf("15m")));
    expect(page.$("[data-period='900']").title).toBe("The last 15m (key 3)\nThe history begins " + clock(Math.floor(server.began / 60_000) * 60_000));
    expect(page.$("[data-period='300']").title).toBe("The last 5m (key 2)");
  });
  it("tells what has happened, marks it on the charts and leads to its time", async () => {
    const v = await watch(async (s) => {
      const world = s.clock as World, chat = new Chat(s, "main", words(9000)), broken = chat.say(3000);
      await s.clock.sleep(6);
      s.stop(s.jobs[0]!, "failed to process image: invalid input batch");
      await broken;
      await s.clock.sleep(30);
      /* nobody is there for 40 seconds */
      world.server = null;
      await s.clock.sleep(40);
      world.server = s;
      await s.clock.sleep(20);
    }), { page, world, server } = v, chip = page.$$(".chips button")[1]!, entries = () => page.$$(".pop.events .entry"), entry = (label: string) => entries().find((n) => n.querySelector("b")!.textContent === label)!;
    expect([chip.hidden, chip.textContent]).toEqual([false, "2 new"]);
    v.tap(chip);
    expect(entries().length).toBe(2);
    const error = v.at(server.jobs[0]!.to), away = error + 30_000, [wrong, off] = [entry("Server error"), entry("No connection")];
    expect(wrong.textContent).toContain("invalid input batch");
    expect(around(error, 1000)).toContain(wrong.querySelector("time")!.textContent);
    expect(Math.abs(lasts(off.querySelector("span")!.textContent) - 40)).toBeLessThan(5);
    /* a moment is shown by the crosshair, what took longer is lit up from its beginning to its end */
    page.point(wrong, "pointerenter", 0, 0);
    expect(Math.abs(page.hud.hover.t! - error)).toBeLessThan(1000);
    page.point(wrong, "pointerleave", 0, 0);
    page.point(off, "pointerenter", 0, 0);
    await world.pass(0.3);
    const { from, to } = page.hud.hover.span!;
    expect([page.hud.hover.t, Math.abs(from - away) < 2000, Math.abs(to - away - 40_000) < 5000]).toEqual([null, true, true]);
    page.point(off, "pointerleave", 0, 0);
    expect(page.hud.hover.span).toBe(null);
    /* a click shows its time and a minute more on both sides, but nothing that is still to come, and closes the list. Then they are not new any more */
    v.tap(off.querySelector<HTMLElement>("button")!);
    await world.pass(1);
    const r = page.hud.view.range!;
    expect([page.$$(".pop").length, chip.textContent, r.from < from - 59_000, r.to >= to, r.to <= world.now]).toEqual([0, "Events", true, true, true]);
    expect(r.to - r.from).toBeCloseTo(to - from + 120_000, -1);
    /* below the lines it is marked from its beginning to its end, and the note tells of it */
    const ink = watchInk(page.$(STAGE + " canvas"));
    await v.pointAt((from + to) / 2);
    expect(v.note()!.at(-1)).toBe("No connection");
    page.point(STAGE, "pointerleave", 0, 0);
    v.tap(page.$(".periods [data-period='300']"));
    await world.pass(1);
    const marks = () => ink.boxes.filter((b) => b.h === 3 && b.y > 300).map((b) => [b.x, b.x + b.w]);
    expect(marks().length).toBe(2);
    expect(marks().some(([a, b]) => Math.abs(a! - v.placeOf(from)) < 2 && Math.abs(b! - v.placeOf(to)) < 2)).toBe(true);
    /* also in a picture that begins in the middle of it */
    await v.draw((from + to) / 2, to + 10_000);
    expect(marks().map(([a, b]) => [Math.round(a!), Math.abs(b! - v.placeOf(to)) < 5])).toEqual([[0, true]]);
    v.tap(chip);
    v.tap(button(page.$(".pop.events"), "Clear all"));
    await world.pass(1);
    expect([chip.hidden, page.$$(".pop").length]).toEqual([true, 0]);
  });
});

describe("what belongs together", () => {
  /** A chat that starts an agent, which asks three times, and goes on. */
  const pair = async (s: Server): Promise<void> => { const main = new Chat(s, "main", words(9000)), a = new Chat(s, "A", words(7000), 500, main); await main.say(600, 0, 2); await main.say(700, 1500, 0.4); for (let k = 0; k < 3; k++) await a.say(400 + k * 50, 700, 1); await main.say(900, 1200, 0); };
  it("is lit up on the charts when a row of a table is pointed at: from when to when, how fast it was and how large", async () => {
    const v = await watch(pair), { page, server, world } = v, ink = watchInk(page.$(STAGE + " canvas"));
    await v.press("1");
    await world.pass(1);
    /** What stands on the chart besides its axis, and from where to where it is lit up. */
    const said = () => drawn(page.$(STAGE + " canvas")).texts.filter((q) => q.y < 300).map((q) => q.text), lit = () => ink.boxes.filter((b) => b.color === "rgba(201,214,232,.08)" && b.h > 100).map((b) => [v.momentAt(b.x), v.momentAt(b.x + b.w)]);
    const point = async (row: HTMLElement | null) => { if (row) page.point(row.children[0]!, "pointerover", 0, 0); else for (const table of [".tasks tbody", ".requests tbody"]) page.point(table, "pointerleave", 0, 0); await world.pass(0.3); };
    const j = server.jobs[3]!, own = page.$$(".requests tr.row").find((r) => r.children[3]!.textContent === String(j.gen))!;
    /* the same in the tiles that have a chart of these requests: context, tokens, what the time was used for, cache */
    const tiles = watchInk(page.$(".kpis > canvas")), small = () => tiles.boxes.filter((b) => b.color === "rgba(201,214,232,.08)").map((b) => Math.round(b.w / 110 * 60));
    await world.pass(1);
    expect([said(), lit(), small(), tiles.boxes.length > 4]).toEqual([[], [], [], true]);
    await point(own);
    /* as many seconds of the minute as it took */
    expect(small()).toEqual(Array<number>(4).fill(Math.round((j.to - j.from) / 1000)));
    expect(said()).toEqual(["200 tok/s", expect.stringMatching(/^[\d,]+ tok\/s read$/) as string, short(contextOf(j)) + " context"]);
    expect(Math.abs(Number(said()[1]!.replace(/\D/g, "")) / (j.read / j.readMs * 1000) - 1)).toBeLessThan(0.01);
    expect(lit().length).toBe(1);
    expect(Math.abs(lit()[0]![0]! - v.at(j.from)) + Math.abs(lit()[0]![1]! - v.at(j.to))).toBeLessThan(600);
    expect([v.corner("Tokens"), v.corner("Context"), v.corner("Cache")]).toEqual([short(j.gen + j.read + j.cached), short(contextOf(j)), percent(j.cached, j.cached + j.read)]);
    expect(page.$$(".tasks tr.linked").length).toBe(1);
    await point(null);
    expect([said(), lit(), small(), page.$$("tr.linked").length, v.corner("Tokens")]).toEqual([[], [], [], 0, ""]);
    /* a task: from its first request to its last one, with the average of all and the largest */
    await point(page.$(".tasks tr.row"));
    const { jobs } = server, all = (f: (q: Job) => number) => jobs.reduce((n, q) => n + f(q), 0);
    expect(said()).toEqual(["avg 200 tok/s", expect.stringMatching(/^avg [\d,]+ tok\/s read$/) as string, `max ${short(Math.max(...jobs.map(contextOf)))} context`]);
    expect(Math.abs(Number(said()[1]!.replace(/\D/g, "")) / (all((q) => q.read) / all((q) => q.readMs) * 1000) - 1)).toBeLessThan(0.02);
    expect(Math.abs(lit()[0]![0]! - v.at(jobs[0]!.from)) + Math.abs(lit()[0]![1]! - v.at(jobs.at(-1)!.to))).toBeLessThan(700);
    expect(page.$$(".requests tr.linked").length).toBe(jobs.length);
    expect([v.corner("Tokens"), v.corner("Context")]).toEqual([short(all((q) => q.gen + q.read + q.cached)), "max " + short(Math.max(...jobs.map(contextOf)))]);
    await point(null);
    /* whoever moves on before the engine has answered does not leave it lit up */
    page.point(own.children[0]!, "pointerover", 0, 0);
    await point(null);
    expect([page.hud.hover.span, said()]).toEqual([null, []]);
  });
  it("knows over days too how full the context was at most while a task ran, with all that others had in it", async () => {
    let held: Course = [];
    const v = await visit({ before: async (s) => {
      held = watchSlots(s.clock as World);
      await Promise.all([9000, 25_000].map(async (rules) => { const chat = new Chat(s, `of ${rules}`, words(rules)); for (let k = 0; k < 3; k++) await chat.say(900, 500, 1); }));
    } }), { page, server } = v, jobs = server.jobs.filter((j) => j.who?.name === "of 9000");
    v.tap("[data-period='604800']");
    await v.world.pass(1);
    const row = page.$$(".tasks tr.row").find((r) => r.children[4]!.textContent === short(jobs.reduce((n, j) => n + j.gen + j.read + j.cached, 0)))!;
    page.point(row.children[0]!, "pointerover", 0, 0);
    await v.world.pass(0.3);
    const said = drawn(page.$(STAGE + " canvas")).texts.find((q) => q.text.startsWith("max "))!.text, most = Math.max(...held.filter(([at]) => at >= v.at(jobs[0]!.from) && at <= v.at(jobs[2]!.to)).map(([, n]) => n));
    expect(most).toBeGreaterThan(Math.max(...jobs.map(contextOf)) + 25_000);
    expect(Math.abs(Number(/^max ([\d.]+)k context$/.exec(said)![1]) * 1000 / most - 1)).toBeLessThan(0.02);
  });
  it("is lit up in the tables too: the requests of a name, and those that ran at a moment", async () => {
    const v = await watch(pair), { page, server, world } = v, names = () => page.$$(".requests tr.linked").map((r) => r.children[1]!.textContent), agent = page.$$(".lane-name")[1]!;
    page.point(agent, "pointerenter", 0, 0);
    await world.pass(0.3);
    expect([agent.textContent, names()]).toEqual(["Agent 1", ["Agent 1", "Agent 1", "Agent 1"]]);
    page.point(agent, "pointerleave", 0, 0);
    await world.pass(0.3);
    expect(names()).toEqual([]);
    /* the crosshair of the keys: whose request it was at that moment, in the tables and in the small charts */
    const j = server.jobs[1]!, line = page.$$(".kpis .cross");
    await v.press("1");
    await world.pass(1);
    page.point(STAGE, "pointermove", v.placeOf(v.at(middle(j))), 60);
    await v.press("ArrowLeft");
    expect([names(), page.$$(".tasks tr.linked").length]).toEqual([["Main"], 1]);
    const share_ = placed(page.$(STAGE + " .cross"))[0]! / 972;
    expect(line.filter((n) => !n.hidden).length).toBeGreaterThan(0);
    for (const n of line) if (!n.hidden) expect(Math.abs(placed(n)[0]! / 110 - share_)).toBeLessThan(0.02);
    /* and the other way round: what is pointed at on a small chart is that moment on the large one, and can be pinned */
    const { from, to } = page.hud.state.frame!;
    page.point(page.$$(".kpi-chart")[1]!, "pointermove", (v.at(j.to) - from) / (to - from) * 110, 20);
    expect(v.note()![1]).toBe(`Tokens ${whole(j.gen + j.read + j.cached)} tokens`);
    expect([Math.abs(v.crossed - v.at(j.to)) < 700, page.$(STAGE + " .cross").hidden]).toEqual([true, false]);
    await v.press("Enter");
    expect(v.pins.map((p) => Math.abs(p.t - v.at(j.to)) < 700)).toEqual([true]);
    page.point(page.$$(".kpi-chart")[1]!, "pointerleave", 0, 0);
    /* a click on the name lists only its requests, a second one all of them again */
    v.tap(agent);
    await world.pass(1);
    expect([page.$$(".requests tr.row").length, page.text(".requests header .chip")]).toEqual([3, "Agent 1: 3 of 6"]);
    v.tap(page.$$(".lane-name")[1]!);
    await world.pass(1);
    expect(page.$$(".requests tr.row").length).toBe(6);
  });
});

describe("a card as large as the window", () => {
  const grown = (page: Shown): HTMLElement | null => page.$$("dialog.full")[0] ?? null, enlarge = (card: string): HTMLElement => [...document.querySelectorAll<HTMLElement>(`${card} header button`)].at(-1)!;
  it("is the card itself, with the periods beside it, and goes back to its place with all it was", async () => {
    const v = await watch(talk(3)), { page, world } = v, places = () => page.$$(".quad > *").map((n) => n.className), before = places(), card = page.$(".landscape"), pressed = () => page.$$("dialog.full .periods-too [aria-pressed=true]").map((n) => n.textContent), chart = ".landscape .map-box";
    /* on the page the wheel over it is for the page */
    expect([v.turn(chart, 100, { deltaY: -100 }), page.hud.view.range]).toEqual([true, null]);
    v.tap(enlarge(".landscape"));
    expect([grown(page)!.contains(card), places(), pressed()]).toEqual([true, before, ["5m"]]);
    v.tap(button(grown(page)!, "15m"));
    await world.pass(0.5);
    expect([page.hud.view.period, pressed()]).toEqual([900, ["15m"]]);
    /* it has no crosshair, and the one behind it is not meant */
    await v.press("ArrowLeft", "Enter");
    expect([page.hud.hover.t, v.pins]).toEqual([null, []]);
    v.tap(button(card, "3D"));
    await v.press("+");
    await world.pass(1);
    expect([pressed(), page.text("dialog.full .periods-too .chip")]).toEqual([[], "last 10m 30s"]);
    /* the mouse goes over the flat chart until it finds a request, and that is clicked */
    let [x, y] = [0, 0];
    while (v.note() === null && y < 250) { x += 6; if (x > 480) { x = 0; y += 6; } page.point(chart, "pointermove", x, y); }
    for (const type of ["pointerdown", "pointerup"]) page.point(chart, type, x, y, { buttons: 1 });
    await world.pass(0.5);
    expect(grown(page)!.querySelectorAll(".pop.inspect").length).toBe(1);
    /* one after the other: the card with the request, the time, the chart */
    await v.press("Escape");
    expect([page.$$(".pop").length, page.hud.view.range !== null]).toEqual([0, true]);
    await v.press("Escape");
    expect([page.hud.view.range, pressed(), grown(page) === null]).toEqual([null, ["15m"], false]);
    expect(v.turn(chart, 100, { deltaY: -100 })).toBe(false);
    await world.pass(0.5);
    expect(page.hud.view.range).not.toBe(null);
    await v.press("Escape", "Escape");
    expect([grown(page), places(), page.$(".quad").contains(card), page.$$(".periods-too").length, page.hud.view.period]).toEqual([null, before, true, 0, 900]);
    /* once more, and closed with a click beside it: the keys belong to the page again */
    v.tap(enlarge(".landscape"));
    page.point(grown(page)!, "pointerdown", 1, 1);
    await v.press("ArrowLeft");
    expect([grown(page), page.hud.hover.t !== null]).toEqual([null, true]);
  });
  it("shows fewer days or hours with + and all of them again with Esc, and an hour that is clicked is shown by the page", async () => {
    const v = await watch(talk(2)), { page, world } = v, title = () => page.text(".activity h2"), map = ".activity .map-box", places = () => page.$$(".quad > *").map((n) => n.className), before = places();
    /* the last one of 24 columns, close to the right edge */
    const present = 480 - 12;
    v.tap("button[aria-label='24 hours']");
    v.tap(enlarge(".activity"));
    await v.press("+");
    expect([title(), page.hud.view.range]).toEqual(["Tokens by hour, last 17 hours", null]);
    page.press("ArrowLeft", { shiftKey: true });
    await v.press("Escape");
    expect([title(), page.hud.view.range, grown(page) === null]).toEqual(["Tokens by hour", null, false]);
    /* the hour that is not over yet: up to now */
    page.point(map, "pointermove", present, 100);
    await world.pass(0.3);
    expect([page.hud.hover.span !== null, v.note()!.at(-1)]).toEqual([true, "Click to look at it above"]);
    for (const type of ["pointerdown", "pointerup"]) page.point(map, type, present, 100, { buttons: 1 });
    await world.pass(0.3);
    const full = new Date(world.now).setMinutes(0, 0, 0);
    expect([grown(page), page.hud.view.range!.from, Math.abs(page.hud.view.range!.to - world.now) < 1000]).toEqual([null, full, true]);
    /* what is moved to another place never hears that the pointer has left it */
    expect([page.hud.hover.span, v.note(), places()]).toEqual([null, null, before]);
    /* in its place it always has all of them */
    v.tap(enlarge(".activity"));
    await v.press("+");
    expect(title()).toBe("Tokens by hour, last 17 hours");
    v.tap(enlarge(".activity"));
    expect([grown(page), title(), places()]).toEqual([null, "Tokens by hour", before]);
  });
});

describe("several tabs", () => {
  const TOTALS = "local-llama-hud-stats|http://server", CLAIM = TOTALS + "|writer";
  it("count every request once, also when the one that counts is closed", async () => {
    const world = new World(), server = new Server(world), write = world.local.set.bind(world.local);
    world.server = server;
    /* of the first tab the other one notices only what it writes down: that it is there, and what it has counted */
    const first = await world.open(), here = () => { if (open) { world.local.set(CLAIM, JSON.stringify({ id: "first", t: world.now })); world.later(4000, here); } };
    let open = true, own = false;
    here();
    const v = await visit({ world }), keep = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (key, value) => { own = true; keep(key, value); own = false; };
    world.local.set = (key, newValue) => { write(key, newValue); if (!own) window.dispatchEvent(new StorageEvent("storage", { key, newValue })); return world.local; };
    const all = () => server.jobs.reduce((n, j) => n + j.gen + j.read + j.cached, 0), stored = () => { const { gen, read, cached } = (JSON.parse(world.local.get(TOTALS)!) as { all: Record<"gen" | "read" | "cached", number> }).all; return gen + read + cached; };
    await world.play(() => talk(3)(server));
    await world.pass(5);
    expect([v.figure("All time"), v.page.$$(".requests tr.row").length, v.page.told.some((m) => "writer" in m && m.writer)]).toEqual([whole(all()), 3, false]);
    open = false;
    await world.close(first);
    await world.pass(20);
    await world.play(() => talk(2)(server));
    await world.pass(5);
    expect([v.figure("All time"), v.page.$$(".requests tr.row").length, stored()]).toEqual([whole(all()), 5, all()]);
  });
  it("take over from one another 15 seconds after the last sign of life", async () => {
    const world = new World(), other = () => world.local.set(CLAIM, JSON.stringify({ id: "other", t: world.now })), claim = () => JSON.parse(world.local.get(CLAIM) ?? "null") as { id: string; t: number } | null;
    other();
    const v = await visit({ world }), counts = () => v.page.told.flatMap((m) => ((m.type === "start" || m.type === "set") && m.writer !== undefined ? [m.writer] : []));
    void talk(1)(v.server);
    for (let k = 0; k < 5; k++) { other(); await world.pass(4); }
    expect([counts(), claim()!.id, world.local.has(TOTALS)]).toEqual([[false], "other", false]);
    await world.pass(10);
    expect(counts()).toEqual([false]);
    await world.pass(6);
    expect(counts()).toEqual([false, true]);
    expect(claim()!.id).not.toBe("other");
    /* and says so again and again */
    await world.pass(15);
    expect(world.now - claim()!.t).toBeLessThan(6000);
    /* what was counted is written down, and the place is free at once */
    await world.play(() => talk(1)(v.server));
    await v.leave();
    expect([claim(), v.page.told.slice(-2), world.local.has(TOTALS)]).toEqual([null, [{ type: "flush" }, { type: "set", writer: false }], true]);
  });
});

describe("the axes", () => {
  it("end at the next round number, and have about as many round values as there is room for", () => {
    for (let v = 0.00037; v < 5e8; v *= 1.37) {
      const top = roundUp(v), first = top / 10 ** Math.floor(Math.log10(top) + 1e-9);
      expect(top).toBeGreaterThanOrEqual(v);
      expect(top).toBeLessThan(v * 1.34);
      expect([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8].some((n) => Math.abs(n - first) < 1e-9)).toBe(true);
      for (const low of [0, v * 0.8]) for (const count of [3, 5, 11]) {
        const list = valueTicks(low, top, count), step = list[1]! - list[0]!;
        expect(list.length).toBeGreaterThanOrEqual(Math.floor(count / 2.5));
        expect(list.length).toBeLessThanOrEqual(count + 1);
        /* evenly from edge to edge, each of them a whole number of steps */
        expect([list[0]! >= low - step * 1e-6, list[0]! - low < step * 1.001, list.at(-1)! <= top + step * 1e-6, top - list.at(-1)! < step * 1.001]).toEqual([true, true, true, true]);
        for (const q of list) expect(Math.abs(q / step - Math.round(q / step))).toBeLessThan(1e-6);
      }
    }
    expect([roundUp(0), roundUp(1000), roundUp(1001), valueTicks(0, 100, 5)]).toEqual([1, 1000, 1250, [0, 20, 40, 60, 80, 100]]);
    /* with every digit it has: after 10 comes 12.5, not 13 */
    expect([0, 0.25, 12.5, 2500, 12_500, 1_000_000].map(axisText)).toEqual(["0", "0.25", "12.5", "2,500", "12.5k", "1M"]);
  });
  it("mark round moments of the local time, as many as fit, and name a new day", () => {
    const now = new Date(2030, 0, 7, 9, 41, 7).getTime(), DAY = 86_400_000;
    for (const seconds of [60, 300, 900, 1800, 3600, 10_800, 21_600, 43_200, 86_400, 2 * 86_400, 4 * 86_400]) {
      const from = now - seconds * 1000, list = timeTicks(from, now, 10.5), step = list[1]!.t - list[0]!.t, midnight = new Date(now).setHours(0, 0, 0, 0);
      expect(list.length).toBeGreaterThanOrEqual(4);
      expect(list.length).toBeLessThanOrEqual(11);
      expect([list[0]!.t >= from && list[0]!.t < from + step, list.at(-1)!.t < now && list.at(-1)!.t >= now - step]).toEqual([true, true]);
      list.forEach((q, i) => {
        const isDay = (q.t - midnight) % DAY === 0;
        if (i) expect(q.t - list[i - 1]!.t).toBe(step);
        expect(Math.abs((q.t - midnight) % step)).toBe(0);
        expect([q.text, q.strong]).toEqual(isDay ? [day(q.t), true] : [clock(q.t, step < 60_000), false]);
      });
    }
    /* over a week and more there are only days, by their names as long as these say which one it is */
    const week = timeTicks(now - 7 * DAY, now, 10.5), month = timeTicks(now - 30 * DAY, now, 10.5), two = timeTicks(now - 60 * DAY, now, 10.5);
    expect(week.map((q) => q.text)).toEqual(["Tue 1", "Wed 2", "Thu 3", "Fri 4", "Sat 5", "Sun 6", "Mon 7"]);
    for (const list of [month, two]) {
      expect(new Set(list.slice(1).map((q, i) => Math.round((q.t - list[i]!.t) / DAY)))).toEqual(new Set([7]));
      for (const q of list) expect([q.text, new Date(q.t).getHours()]).toEqual([day(q.t), 0]);
    }
    /* one for every week: which day that is depends on the place */
    expect([month.length === 4 || month.length === 5, two.length === 8 || two.length === 9]).toEqual([true, true]);
  });
  it("tell the value between two points of a line, and none in a gap unless it is only a little beside it", () => {
    const line = { t: [0, 10, 20, 30, 40, 50], v: [100, 200, NaN, 50, 50, 80] };
    expect([0, 5, 10, 34, 45, 50].map((t) => valueAt(line, t))).toEqual([100, 150, 200, 50, 65, 80]);
    expect([-1, 12, 20, 29, 51].map((t) => valueAt(line, t))).toEqual([null, null, null, null, null]);
    expect([-1, 12, 29, 51].map((t) => valueAt(line, t, 3))).toEqual([100, 200, 50, 80]);
    expect([-4, 14, 26, 54].map((t) => valueAt(line, t, 3))).toEqual([null, null, null, null]);
    expect(valueAt({ t: [], v: [] }, 5, 100)).toBe(null);
  });
});

describe("mistakes that were made once", () => {
  const PLOT = ".large-plot", CANVAS = PLOT + " canvas";
  const large = async (v: Visit, name: string): Promise<void> => {
    if (!v.page.$$("dialog.large").length) { v.page.click(".stage .expand, .stage [aria-label*='large']"); await v.world.pass(1); }
    const pick = v.page.$("dialog.large select.title") as HTMLSelectElement;
    pick.selectedIndex = [...pick.options].findIndex((o) => o.textContent === name);
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    await v.world.pass(1);
  };
  const figure = (v: Visit, name: string): string => v.page.$$("dialog.large .figure").find((n) => n.querySelector(".label")!.textContent.startsWith(name))?.querySelector(".value")!.textContent ?? "";
  /** Four answers, 40 seconds apart. */
  const apart = async (s: Server): Promise<void> => { const chat = new Chat(s, "main", words(9000)); for (let k = 0; k < 4; k++) await chat.say(600 + k * 100, k ? 800 : 0, 40); };

  it("from between two values the arrows go to the one on that side, not to the last of all", async () => {
    const v = await watch(apart), { page, server } = v, [, b, c] = server.jobs as [Job, Job, Job];
    await large(v, "Tokens per request");
    for (const [key, j] of [["ArrowLeft", b], ["ArrowRight", c]] as const) {
      page.point(PLOT, "pointermove", v.placeOf(v.at((b.to + c.to) / 2), CANVAS), 300);
      await v.world.pass(0.2);
      await v.press(key);
      expect(Math.abs(page.hud.hover.t! - v.at(j.to))).toBeLessThan(600);
    }
  });
  it("a pause is as long as it was, also where its beginning lies outside of the picture", async () => {
    const v = await watch(async (s) => { const chat = new Chat(s, "main", words(9000)); await chat.say(600, 0, 90); await chat.say(700, 800); }), [a, b] = v.server.jobs as [Job, Job];
    for (const key of ["2", "1"]) {
      await v.press(key);
      await v.world.pass(1);
      await v.pointAt(v.at(b.from - 8000), v.lane("Main"));
      const said = v.note()!.find((l) => l.includes("tools at work"));
      expect(Math.abs(lasts(said) - (b.from - a.to) / 1000)).toBeLessThan(1.5);
    }
  });
  it("a pin in the chart of model and tools says what the figure above it says", async () => {
    const v = await watch(talk(5));
    await large(v, "Model / tools");
    v.page.point(PLOT, "pointermove", v.placeOf(v.at(v.server.jobs[1]!.to), CANVAS), 300);
    await v.world.pass(0.2);
    const above = figure(v, v.page.$$("dialog.large .figure .label")[0]!.textContent);
    expect(above).toMatch(/^\d+% model$/);
    await v.press("Enter");
    expect(v.pins.map((p) => p.text)).toEqual([above]);
  });
  it("two requests that have begun in the same moment are two", async () => {
    const v = await visit();
    for (const name of ["one", "two"]) void new Chat(v.server, name, words(9000)).say(4000);
    await v.world.pass(12);
    await v.pointAt(v.world.now - 4000);
    expect(v.note()).toContain("at the same time 2 requests");
  });
  it("a quarter back and a quarter on again leads back to the present", async () => {
    const v = await watch(talk(3)), { page } = v;
    for (const rest of [0.5, 2, 6]) {
      page.press("ArrowLeft", { shiftKey: true });
      await v.world.pass(rest);
      expect(page.hud.view.range).not.toBe(null);
      page.press("ArrowRight", { shiftKey: true });
      await v.world.pass(0.5);
      expect(page.hud.view.range).toBe(null);
    }
  });
  it("where nothing was written the large chart tells no speed", async () => {
    const v = await watch(async (s) => { const chat = new Chat(s, "main", words(9000)); await chat.say(900, 0, 5); await chat.say(900, 800); }), [a, b] = v.server.jobs as [Job, Job];
    await large(v, "Generation speed");
    const at = async (t: number): Promise<string> => { v.page.point(PLOT, "pointermove", v.placeOf(v.at(t), CANVAS), 300); await v.world.pass(0.2); return figure(v, clock(v.page.hud.hover.t!)); };
    /* a second after its end already: a reading of a sensor would count for longer */
    expect(await at(a.to + 1000)).toBe("—");
    expect(await at((a.to + b.from) / 2)).toBe("—");
    expect(await at((b.turn + b.to) / 2)).toBe("200 tok/s");
  });
  it("people have one name in the note and in the timeline", async () => {
    const v = await watch(async (s) => { const one = new Chat(s, "one", words(9000)), two = new Chat(s, "two", words(8000)); await one.say(600, 0, 3); await Promise.all([one.work(3, 900, 600, 2), two.work(3, 900, 600, 2)]); });
    await v.press("1");
    await v.world.pass(1);
    const own = v.page.$$(".lane-name").map((n) => n.textContent);
    expect(own).toEqual(["Main 1", "Main 2"]);
    const both = v.server.jobs.filter((j) => v.server.jobs.some((q) => q !== j && q.from < j.to - 1500 && q.to > j.to));
    await v.pointAt(v.at(both[0]!.to - 700));
    expect(own.every((name) => v.note()!.some((l) => l.startsWith(name + " ")))).toBe(true);
  });
  it("a column of pauses counts pauses", async () => {
    const v = await visit({ before: async (s) => { for (let d = 0; d < 3; d++) { const chat = new Chat(s, "day " + d, words(9000)); for (let k = 0; k < 4; k++) await chat.say(500, 900, 5); await s.clock.sleep(20 * 3600); } } });
    v.tap("[data-period='604800']");
    await large(v, "Pauses of the client");
    await v.press("ArrowLeft");
    const { from, to } = v.page.hud.state.frame!;
    /* the chart has 48 pixels for its scale and ends ten before its edge */
    v.page.point(PLOT, "pointermove", 48 + (v.page.hud.hover.t! - from) / (to - from) * (1500 - 58), 300);
    await v.world.pass(0.2);
    expect(v.note()).toContain("pauses 3");
  });
});
