// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOUR, median, sumOf } from "../src/shared/base.ts";
import { clock, day, digits, duration, fmtRate, share, short, whole } from "../src/shared/format.ts";
import { Chat, type Job, type Reply, Server, words } from "../tools/llama.ts";
import { SCENES, Stage } from "../tools/scenes.ts";
import { type Address, show, type Shown } from "./page.ts";
import { type Answering, World } from "./world.ts";

/* The right edge of the page, its figures and its bar: what the server does at this moment, what the period has come to, and what is wrong. What stands there
 * is held against the jobs of the made-up server, and against what that has said of its slots the last time. */

/* a computer that has much else to do may take longer than usual */
vi.setConfig({ testTimeout: 30_000 });
const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/* ── who looks, and who listens ── */
interface Told { n_prompt_tokens: number; n_prompt_tokens_processed: number; n_prompt_tokens_cache: number; next_token: [{ n_decoded: number }] }
/** Between the page and the server: what was asked for, and what the server has said of its slots the last time. */
class Ear implements Answering {
  readonly asked: { path: string; key: string }[] = [];
  /** What the sensors have said: when, and how many watts the graphics card took. */
  readonly watts: [at: number, watts: number][] = [];
  slots: Told[] = [];
  private looks = 0;
  constructor(private readonly server: Answering, private readonly world: World) {}
  answer(path: string, method: string, range?: string, key = ""): Reply | "silent" | null {
    const a = this.server.answer(path, method, range, key);
    this.asked.push({ path, key });
    if (!a || a === "silent" || a.status !== 200) return a;
    if (path === "/slots") { this.slots = JSON.parse(a.body) as Told[]; this.looks++; }
    if (path === "/data.json") this.watts.push([this.world.now, Number(/"GPU Package"[^{}]*?"RawValue":([\d.]+)/.exec(a.body)![1])]);
    return a;
  }
  /** Until the page has looked at the slots once more, and shows what it has seen. */
  async next(): Promise<void> {
    for (const was = this.looks; this.looks === was;) await this.world.pass(0.05);
    await this.world.pass(0.15);
  }
  /** Tokens in the context. */
  get held(): number { return sumOf(this.slots, (s) => s.n_prompt_tokens); }
  count(path: string): number { return this.asked.filter((q) => q.path === path).length; }
}
/** The page is opened, after `before` has happened; without sensors, if nothing else is said. */
async function open<S extends Answering>(make: (world: World) => S, address: Address = {}, before?: (server: S, world: World) => Promise<unknown>): Promise<{ world: World; server: S; ear: Ear; page: Shown }> {
  const world = new World(), server = make(world), ear = new Ear(server, world);
  world.server = ear;
  if (before) await world.play(() => before(server, world), 30 * 24 * HOUR);
  const page = await show(world, { search: "?server=http://server", ...address });
  await world.pass(3);
  return { world, server, ear, page };
}
const SENSORS = "?server=http://server&monitor=http://monitor", /** The large chart with lanes. In 3D everybody stands before the line, see page-solid.test.ts. */ FLAT = { "local-llama-hud-stage-3d": "off" };
/** Every token takes as long as the one before: a prompt is read with 7,000 tokens a second, and every answer has 200 of them. */
const even = (world: World): Server => new Server(world);
/** Time passes until the page says so. How many seconds that took. */
async function until(world: World, says: () => boolean, longest: number): Promise<number> {
  const began = world.now;
  while (!says()) { if (world.now - began > longest * 1000) throw new Error(`it was not said within ${longest} seconds`); await world.pass(0.25); }
  return (world.now - began) / 1000;
}

/* ── what stands there ── */
const text = (n: Element | null | undefined): string => n?.textContent ?? "";
const num = (s: string): number => Number(s.replace(/[^\d.]/g, ""));
const figure = (page: Shown, name: string): { value: string; sub: string } => { const f = page.$$(".stage .figure").find((n) => text(n.querySelector(".label")).startsWith(name))!; return { value: text(f.querySelector("b")), sub: text(f.querySelector(".sub")) }; };
const tile = (page: Shown, name: string): HTMLElement => page.$$(".kpi").find((k) => text(k.querySelector("h3")) === name)!;
/** The large figure of a tile with its unit, the line below it and its corner. */
const told = (page: Shown, name: string): [value: string, sub: string, corner: string] => { const t = tile(page, name); return [text(t.querySelector(".value")), text(t.querySelector(".sub")), text(t.querySelector(".aside"))]; };
/** The lines of the timeline, each with what stands at its right end. */
const lanes = (page: Shown): { name: string; does: string; value: string; more: string }[] => page.$$(".lane-name").map((n, i) => { const row = page.$$(".lane-row")[i]!, [, value, more] = row.children; return { name: text(n), does: row.dataset["state"]!, value: text(value), more: text(more) }; });
const boxes = (page: Shown): string[] => page.$$(".slot-cells > i").map((b) => b.title.split("\n")[0]!);
const now = (page: Shown): { gen: string; read: string; state: string; sub: string; waits: string } => ({ gen: page.text(".now-speed.gen b"), read: page.text(".now-speed.read b"), state: page.text(".now-state"), sub: page.text(".now-sub span"), waits: page.text(".now-sub b") });
const banner = (page: Shown, id: string): string => text(page.$$(".banner").find((b) => b.dataset["id"] === id));
/** The lamp beside the address of the server. */
const lamp = (page: Shown): string => page.$(".server .led").className.replace("led", "").trim();
/** The colour of the icon in the tab of the browser, in a word: blue at work, grey at rest, amber and red for trouble. */
function mark(): string {
  const [r, g, b] = /fill="#(..)(..)(..)"/.exec(decodeURIComponent(document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href))!.slice(1).map((c) => parseInt(c, 16)) as [number, number, number], high = Math.max(r, g, b);
  return high - Math.min(r, g, b) < high * 0.35 ? "grey" : b === high ? "blue" : g > (r + b) / 2 ? "amber" : "red";
}
const ink = (n: Element): string => (n as HTMLElement).style.background;
const rows = (page: Shown, table: string): string[][] => page.$$(table + " tbody tr.row").map((r) => [...r.children].map(text));
/** One of the counters of the server, with what stands behind it. */
const counter = (page: Shown, name: string): string => [...page.$$(".counters > div").find((d) => text(d.firstElementChild) === name)?.lastElementChild?.children ?? []].map(text).join(", ");
const card = (page: Shown): [title: string, ...figures: string[]] => [page.text(".note-card h3"), ...page.$$(".note-card .figure").map(text)];

/* ── the truth ── */
type Stretch = readonly [from: number, to: number];
/** Seconds in which at least one of these was going on. */
function covered(spans: readonly Stretch[]): number {
  let sum = 0, end = -Infinity;
  for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) { sum += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
  return sum / 1000;
}
const seconds = (spans: readonly Stretch[]): number => sumOf(spans, ([a, b]) => (b - a) / 1000);
const running = (server: Server): Job[] => server.jobs.filter((j) => j.to === Infinity);
const all = (j: Job): number => j.gen + j.read + j.cached;
/** What some requests have come to. */
const sums = (jobs: readonly Job[]) => ({
  gen: sumOf(jobs, (j) => j.gen), read: sumOf(jobs, (j) => j.read), cached: sumOf(jobs, (j) => j.cached), all: sumOf(jobs, all), steps: sumOf(jobs, (j) => j.steps),
  work: jobs.map((j): Stretch => [j.from, j.to]), reading: jobs.map((j): Stretch => [j.from, j.turn]), writing: jobs.map((j): Stretch => [j.turn, j.to]),
});
/** A figure of the server itself, from its counters. */
const metric = (server: Server, name: string): number => Number(new RegExp(`llamacpp:${name} ([\\d.]+)`).exec(server.answer("/metrics", "GET").body)![1]);
/** 200 tokens a second; between two looks it may have been one more or less. */
const RATE = expect.stringMatching(/^(199|200|201)\/s$/) as string;

describe("what the server does now", () => {
  it("three agents side by side: how fast they are together and each of them, whose slot is whose, and what the context holds", async () => {
    const { world, server, ear, page } = await open((w) => new Server(w, { context: 60_000 })), chat = new Chat(server, "Main", words(9000));
    void (async () => {
      await chat.say(600, 0, 0.5);
      /* a small request, such as one that gives the chat a name, takes a slot of its own: so nobody is in the slot of his number */
      await server.ask(null, words(400), 10);
      await Promise.all([1, 2, 3].map(async (k) => { await world.sleep(k * 0.3); await new Chat(server, "Agent " + k, words(4000), 1000 * k, chat).say(4000); }));
    })();
    await world.pass(15);
    await ear.next();
    const on = running(server), slot = (j: Job) => ear.slots[j.slot.id]!, by = [0, 1, 2, 3].map((id) => on.find((j) => j.slot.id === id));
    expect(on.map((j) => [j.who!.name, j.slot.id])).toEqual([["Agent 1", 2], ["Agent 2", 3], ["Agent 3", 0]]);
    expect(now(page)).toEqual({ gen: expect.stringMatching(/^(59[89]|60[012])$/), read: "0", state: "Generating", sub: "3 of 4 slots", waits: "" });
    expect(lanes(page)).toEqual([{ name: "Main", does: "", value: "600", more: "tok, " + duration(seconds(sums(server.jobs.slice(0, 1)).work)) },
      ...on.map((j) => ({ name: j.who!.name, does: "gen", value: RATE, more: short(slot(j).next_token[0].n_decoded) + " tok" }))]);
    expect(page.$$(".lane-row").slice(1).map((r) => r.title.split("\n")[0])).toEqual(on.map((j) => `Slot ${j.slot.id}: generating, ${whole(slot(j).next_token[0].n_decoded)} tokens so far, ${whole(slot(j).n_prompt_tokens)} tokens of context`));
    expect(boxes(page)).toEqual(by.map((j, id) => `Slot ${id}: ` + (j ? `generating, ${j.who!.name}, ${whole(slot(j).n_prompt_tokens)} of 60,000 tokens` : "idle, empty")));
    /* the box of a slot is filled as far as its text goes, in the colour that its line has */
    const fills = page.$$(".slot-cells > i > b"), [, ...inks] = page.$$(".lane-name .dot").map(ink);
    expect(fills.map((b) => num(b.style.transform))).toEqual(by.map((j) => (j ? +(slot(j).n_prompt_tokens / 60_000).toFixed(3) : 0)));
    expect(on.map((j) => ink(fills[j.slot.id]!))).toEqual(inks);
    expect(new Set(inks).size).toBe(3);
    expect(page.text(".ctx-now")).toBe(short(ear.held) + share(ear.held / 600) + " of the context");
    expect(told(page, "Context").slice(0, 2)).toEqual([short(ear.held) + "of 60k", "3 chats"]);
    expect([...tile(page, "Context").querySelectorAll<HTMLElement>(".stack i")].map((n) => n.title)).toEqual(by.flatMap((j) => (j ? [`${j.who!.name}: ${whole(slot(j).n_prompt_tokens)} tokens`] : [])));
    /* what is being written counts at once */
    expect(told(page, "All time")[0]).toBe(whole(sums(server.jobs.slice(0, 2)).all + sumOf(on, (j) => slot(j).n_prompt_tokens_processed + slot(j).next_token[0].n_decoded)));
    expect([document.title, mark()]).toEqual([now(page).gen + " tok/s", "blue"]);
    expect([".slot-cells", ".ctx-now", ".stage .head"].map((part) => page.$(part).hidden)).toEqual([false, false, false]);
  });
  it("a long prompt: how far it has been read and how long that will still take, until the first word comes", async () => {
    const { world, server, ear, page } = await open(even), nothing = () => ["Tokens", "Guessed tokens", "Cache", "Read again"].map((name) => told(page, name)[1]);
    expect([figure(page, "At work"), new Set(nothing())]).toEqual([{ value: "0%", sub: "no requests" }, new Set(["no requests in this period"])]);
    void new Chat(server, "chat", words(80_000)).say(1000);
    await world.pass(3);
    /* how long a prompt is the server tells only now and then, in its log */
    expect([document.title, lanes(page)]).toEqual(["Reading…", [{ name: "Main", does: "read", value: "reading", more: expect.stringMatching(/^[67]\.\d+k\/s$/) }]]);
    await until(world, () => (lanes(page)[0]?.value ?? "").endsWith("%"), 12);
    await ear.next();
    const read = ear.slots[0]!.n_prompt_tokens_processed, line = lanes(page)[0]!;
    expect(now(page)).toMatchObject({ gen: "0", state: "Reading a prompt" });
    expect(Math.abs(num(now(page).read) - 7000)).toBeLessThan(700);
    expect(Math.abs(num(line.value) - read / 805)).toBeLessThan(2);
    expect(Math.abs(num(line.more) - (80_500 - read) / 7000)).toBeLessThan(1);
    expect(num(page.$(".lane-bar i").style.transform)).toBeCloseTo(num(line.value) / 100, 2);
    expect(document.title).toBe("Reading " + line.value);
    expect(boxes(page)[0]).toBe(`Slot 0: reading, Main, ${whole(read)} of 200,000 tokens`);
    expect(page.$(".lane-row").title).toMatch(`Slot 0: reading its prompt, ${whole(read)} tokens so far, `);
    expect([figure(page, "At work").sub, new Set(nothing())]).toEqual([expect.stringMatching(/^none ended, \d+(\.\d)?s$/), new Set(["none ended in this period"])]);
    await until(world, () => now(page).state === "Generating", 8);
    expect([now(page), document.title]).toEqual([expect.objectContaining({ gen: "…", read: "0" }), "Generating…"]);
    await world.pass(2);
    expect(lanes(page)).toEqual([{ name: "Main", does: "gen", value: RATE, more: expect.stringMatching(/^\d+ tok$/) }]);
  });
  it("a summary of a chat is told as such while it is written, on a line of its own that is only half as high", async () => {
    const { world, server, ear, page } = await open(even, { store: FLAT }), chat = new Chat(server, "chat", words(9000));
    await world.play(() => chat.work(3, 500, 4000));
    void chat.compact(9000, 4000, 2000);
    await world.pass(11);
    await ear.next();
    const [job] = running(server), { n_prompt_tokens: holds, next_token: [{ n_decoded: gen }] } = ear.slots[job!.slot.id]!;
    expect(lanes(page)).toEqual([expect.objectContaining({ name: "Main", does: "", value: "1.5k" }), { name: "Summary", does: "gen", value: RATE, more: short(gen) + " tok" }]);
    expect(boxes(page)[job!.slot.id]).toBe(`Slot ${job!.slot.id}: generating, Summary, ${whole(holds)} of 200,000 tokens`);
    const [high, low] = page.$$(".lane-row").map((r) => parseFloat(r.style.height));
    expect(low! / high!).toBeCloseTo(0.55, 1);
  });
  it("more text than the context has room for: who is paused, how many wait, and a card with what helps", async () => {
    const { world, server: stage, ear, page } = await open((w) => new Stage(w, { context: 60_000, slots: 3 }));
    void SCENES["crowd"]!.play(stage);
    await until(world, () => lanes(page).some((l) => l.does === "hold"), 40);
    await ear.next();
    const { slots } = stage.server, paused = slots.find((s) => s.job?.pause)!;
    expect(boxes(page)[paused.id]).toMatch(/: paused, /);
    expect(lanes(page).filter((l) => l.does === "hold")).toEqual([expect.objectContaining({ value: "paused", more: "context full" })]);
    expect(now(page)).toMatchObject({ sub: "3 of 3 slots", waits: metric(stage.server, "requests_deferred") + " waiting for a slot" });
    expect(figure(page, "At work").sub).toMatch(/, up to 2 waited$/);
    expect(page.text(".lane-key")).toMatch(/paused.*waits for a slot/);
    expect(document.title).toBe(`⚠ context full, ${now(page).gen} tok/s`);
    expect(rows(page, ".slots").map((r) => r[2])).toEqual(slots.map((s) => (s === paused ? "paused" : "generating")));
    expect([counter(page, "Paused"), counter(page, "Waiting")]).toEqual(["1, context was full", "2, for a free slot"]);

    const chip = page.$(".chip.warn"), need = Number(/^Context full, ([\d.]+)k of 60k$/.exec(text(chip))![1]) * 1000;
    expect(need).toBeGreaterThan(60_000);
    /* of the one that is paused the page knows only what it had at the last look before */
    expect(need).toBeLessThan(sumOf(slots, (s) => s.job!.pause?.size ?? ear.slots[s.id]!.n_prompt_tokens) + 100);
    page.click(chip);
    const parts = page.$$(".crowd-bar > i"), commands = page.text(".pop.crowd pre"), [main, each] = [...commands.matchAll(/_tokens (\d+)/g)].map((m) => Number(m[1])), many = Number(/(\d+) agents fit in/.exec(page.text(".pop.crowd"))![1]);
    expect(parts.length).toBe(3);
    expect(sumOf(parts, (n) => parseFloat(n.style.width))).toBeCloseTo(100, 0);
    expect(parseFloat(page.$(".crowd-bar > b").style.left)).toBeCloseTo(60_000 / need * 100, 0);
    /* what it proposes has to fit in */
    expect(main! + many * each!).toBeLessThan(60_000);
    const copied: string[] = [], button = page.$(".pop.crowd .code button");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s: string) => { copied.push(s); } } });
    page.click(button);
    await world.pass(0.5);
    expect([copied, text(button)]).toEqual([[commands], "Copied"]);
    await world.pass(1.5);
    expect(text(button)).toBe("Copy");
    page.press("Escape");
    expect([page.$$(".pop.crowd").length, chip.hidden]).toEqual([0, false]);
  });
  it("two chats that do not fit in together: one limit for both of them, the largest is named, and some minutes later nothing is said any more", async () => {
    const { world, server, page } = await open((w) => new Server(w, { context: 30_000 }));
    for (const k of [1, 2]) void new Chat(server, "chat " + k, words(11_000 + 1000 * k)).say(4000);
    await world.pass(6);
    server.pause(server.jobs[0]!);
    await world.pass(2);
    const chip = page.$(".chip.warn");
    page.click(chip);
    const says = page.text(".pop.crowd"), [limit] = /(?<=^hermes config set compression\.threshold_tokens )\d+$/m.exec(page.text(".pop.crowd pre"))!;
    expect(says).toMatch(`2 chats fit in together if the client sums each of them up at ${short(Number(limit))}.`);
    expect(page.text(".pop.crowd pre")).not.toMatch(/delegation/);
    expect(2 * Number(limit)).toBeLessThan(30_000);
    const [, name, size] = /The largest is (.+?) with ([\d.]+)k\./.exec(says)!, sizes = page.$$(".crowd-bar > i").map((n) => n.title);
    expect(sizes.map((s) => num(s.split(" ").at(-1)!)).sort((a, b) => b - a)[0]).toBe(Number(size));
    expect(sizes).toContain(`${name} ${size}k`);
    page.press("Escape");
    server.resume(server.jobs[0]!);
    await world.pass(60);
    expect([running(server).length, chip.hidden]).toEqual([0, false]);
    await world.pass(150);
    expect(chip.hidden).toBe(true);
  });
  it("without the log: a line for every slot, and the lamp says what is missing", async () => {
    const { world, server, ear, page } = await open((w) => new Server(w, { silent: true }));
    for (const size of [9000, 5000]) void new Chat(server, "chat " + size, words(size)).say(3000);
    await world.pass(7);
    await ear.next();
    expect(lanes(page)).toEqual(running(server).map(({ slot: { id } }) => ({ name: "Slot " + id, does: "gen", value: RATE, more: short(ear.slots[id]!.next_token[0].n_decoded) + " tok" })));
    expect(lanes(page).length).toBe(2);
    expect(page.$(".server").title).toMatch(/Connected, without the server log$/);
  });
  it("lists the slots: what each of them holds and has done, how long ago that was, and with which settings", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w)), { server } = stage;
    await world.play(async () => {
      const chat = new Chat(server, "Main", words(9000));
      await chat.say(500);
      await chat.say(400, 700);
      await new Chat(server, "Agent 1", words(5000), 500, chat).say(300);
      await server.ask(null, words(400), 20);
    });
    await world.pass(4);
    const [, one, two, three] = server.jobs, row = (j: Job, who: string, holds: string) => [String(j.slot.id), who, "idle", holds, short(j.read), j.cached ? short(j.cached) : "", whole(j.gen), fmtRate(j.gen / (j.to - j.turn) * 1000), expect.stringMatching(/^\d+s ago$/)];
    /* of each the last request; the text of the one before has to go when the next one begins */
    expect(rows(page, ".slots")).toEqual([row(one!, "Main", "empty"), row(two!, "Agent 1", "empty"), row(three!, "small", short(all(three!) - 1) + " 0%"), ["3", "", "idle", "empty", "", "", "", "", ""]]);
    const s = sums(server.jobs);
    expect(["Written", "Prompts read", "From the cache", "Largest context", "Slots in use"].map((name) => counter(page, name))).toEqual([
      `${short(s.gen)}, ${whole(s.gen / metric(server, "tokens_predicted_seconds_total"))} tok/s`, `${short(s.read)}, ${whole(s.read / metric(server, "prompt_seconds_total"))} tok/s`, `${short(s.cached)}, ${share(s.cached / (s.cached + s.read) * 100)} of all prompts`,
      `${short(all(one!))}, ${share(all(one!) / 4096)} of 410k`, "0 of 4, 1.00 per decode"]);
    /* nothing new comes, and yet it grows older */
    const age = () => num(rows(page, ".slots")[0]![8]!), really = () => (world.now - server.began - one!.to) / 1000;
    await world.pass(22);
    expect(age()).toBeGreaterThan(really() - 6.5);
    expect(age()).toBeLessThan(really() + 1);
    const line = page.$(".slots tbody tr.row");
    page.click(line);
    await world.pass(0.5);
    expect(page.$$(".slots tr.detail dl > div").map(text)).toEqual(expect.arrayContaining(["temperature0.6", "top k20", "speculative.typesdraft-mtp"]));
    page.click(line);
    expect(page.$$(".slots tr.detail").length).toBe(0);
    page.point(line, "pointerover", 5, 5);
    await world.pass(0.5);
    const { from, to } = page.hud.hover.span!;
    expect([(from - server.began - one!.from) / 1000, (to - server.began - one!.to) / 1000]).toEqual([expect.closeTo(0, 0), expect.closeTo(0, 0)]);
  });
});

describe("what the period has come to", () => {
  it("the figures above the charts: the speed of all together and of each, the highest and the lowest, and how much of the time there was work", async () => {
    const { world, server, page } = await open(even), chat = new Chat(server, "Main", words(9000));
    await world.play(async () => {
      await chat.say(600, 0, 0.5);
      await Promise.all([1, 2, 3].map(async (k) => { await world.sleep(k * 0.3); await new Chat(server, "Agent " + k, words(4000), 1000 * k, chat).say(1000 + 400 * k); }));
    });
    await world.pass(5);
    const { jobs } = server, s = sums(jobs), last = jobs.at(-1)!, { from, to } = page.hud.state.frame!;
    expect(figure(page, "Average, 5m")).toEqual({ value: fmtRate(s.gen / covered(s.writing)), sub: `200 each, ${digits(seconds(s.writing) / covered(s.writing), 1)} at once` });
    expect([num(figure(page, "Highest").value), num(figure(page, "Lowest").value)]).toEqual([expect.closeTo(600, -1), expect.closeTo(200, -1)]);
    const [, ago] = /^(\d+)s ago, one of \d$/.exec(figure(page, "Last request").sub)!;
    expect(figure(page, "Last request").value).toBe("200");
    expect(Math.abs(Number(ago) - (world.now - server.began - last.to) / 1000)).toBeLessThan(1.5);
    expect(num(figure(page, "Reading").value)).toBeCloseTo(s.read / covered(s.reading), -1);
    expect(figure(page, "Reading").sub).toMatch("last " + whole(last.read / (last.turn - last.from) * 1000));
    expect(figure(page, "At work")).toEqual({ value: share(covered(s.work) / (to - Math.max(from, server.began)) * 1e5), sub: `4 requests, ${duration(covered(s.work))}` });
    /* nothing runs any more: at the edge stands what each of them has done, and of what there was the legend tells the meaning */
    expect(now(page)).toEqual({ gen: "0", read: "0", state: "Idle", sub: "", waits: "" });
    expect([document.title, mark(), page.$(".stage .head").hidden]).toEqual(["Local Llama HUD", "grey", true]);
    expect(lanes(page)).toEqual(jobs.map((j) => ({ name: j.who!.name, does: "", value: short(j.gen), more: "tok, " + duration((j.to - j.from) / 1000) })));
    /* the texts of the agents stay where they are until somebody else begins */
    expect(boxes(page)).toEqual(jobs.map((j) => `Slot ${j.slot.id}: idle, ` + (j.slot.id ? `${j.who!.name}, ${whole(all(j) - 1)} of 200,000 tokens` : "empty")));
    expect(page.text(".lane-key")).toMatch(/waits for agents/);
    expect(page.text(".lane-key")).not.toMatch(/paused|waits for a slot/);
  });
  it("every tile says what the requests were, with the watts of the graphics card, and at once with the prices that are given", async () => {
    const { world, server: stage, ear, page } = await open((w) => new Stage(w), { search: SENSORS }), chat = new Chat(stage.server, "chat", words(9000));
    await world.play(async () => { for (const tools of [2, 4, 1, 3, 0]) await chat.say(1100, 1500, tools); });
    await world.pass(4);
    const { jobs } = stage.server, s = sums(jobs), sizes = jobs.map((j) => all(j) - 1), used = sizes.at(-1)!, model = covered(s.work), tools = (jobs.at(-1)!.to - jobs[0]!.from) / 1000 - model;
    expect(told(page, "Context")).toEqual([short(used) + "of 410k", `~${Math.floor((409_600 - used) / ((used - sizes[0]!) / 4))} requests left`, share(used / 4096)]);
    expect(told(page, "Tokens")).toEqual([short(s.all), `${short(s.gen)} written, ${short(s.read)} read`, ""]);
    expect(told(page, "Model / tools")).toEqual([share(model / (model + tools) * 100) + "model", `model ${duration(model)}, tools ${duration(tools)}`, ""]);
    expect(told(page, "Guessed tokens")).toEqual([digits(s.gen / s.steps, 2) + "per step", fmtRate(s.steps / seconds(s.writing)) + " steps/s", share((s.gen - s.steps) / (s.steps * 2) * 100) + " accepted"]);
    /* one token comes with every step, the others are guesses that were kept */
    const kept = [...tile(page, "Guessed tokens").querySelectorAll(".columns span")].map((n) => num(text(n)));
    expect([kept.length, 100 + sumOf(kept, (v) => v)]).toEqual([2, expect.closeTo(s.gen / s.steps * 100, -1)]);
    expect(told(page, "Cache")).toEqual([share(s.cached / (s.cached + s.read) * 100) + "from cache", `${short(s.cached)} of ${short(s.cached + s.read)} tokens`, ""]);
    expect(told(page, "Read again")).toEqual(["0", "nothing was read twice", ""]);
    expect(told(page, "All time")).toEqual([whole(s.all), " today " + short(s.all), "since " + day(world.now)]);
    /* a bar shows the parts of a whole */
    for (const [name, list] of [["Tokens", [s.gen, s.read, s.cached]], ["Model / tools", [...[s.writing, s.reading].map(covered), tools]], ["Cache", [s.cached, s.read]]] as const) {
      const widths = [...tile(page, name).querySelectorAll<HTMLElement>(".stack i")].map((n) => parseFloat(n.style.width)), whole_ = sumOf(list, (v) => v);
      expect(widths, name).toEqual(list.map((v) => expect.closeTo(v / whole_ * 100, 0) as number));
    }
    /* watts over time: of everything, and of the requests alone */
    const own = sumOf(jobs, (j) => { const w = ear.watts.filter(([t]) => t >= stage.server.began + j.from && t <= stage.server.began + j.to); return sumOf(w, ([, v]) => v) / w.length * (j.to - j.from) / HOUR; });
    const inAll = ear.watts.reduce((wh, [t, v], i) => wh + v * ((ear.watts[i + 1]?.[0] ?? t) - t) / HOUR, 0), per1k = digits(own / s.gen * 1000, 2) + "Wh per 1k";
    expect(told(page, "Energy")).toEqual([per1k, digits(inAll, 1) + " Wh in all set price", ""]);

    page.click(tile(page, "Energy").querySelector("button.link")!);
    const [kWh, , input, cached, output] = page.$$("dialog.ask input") as HTMLInputElement[];
    Object.assign(kWh!, { value: "0,30" }); Object.assign(input!, { value: "1" }); Object.assign(cached!, { value: "0.1" }); Object.assign(output!, { value: "5" });
    page.click("dialog.ask button[type=submit]");
    const euros = (wh: number) => "€" + +(wh / 1000 * 0.3).toPrecision(2), cloud = "$" + +((s.gen * 5 + s.read + s.cached * 0.1) / 1e6).toPrecision(2) + " in the cloud";
    expect(told(page, "Energy")).toEqual([per1k, `${digits(inAll, 1)} Wh, ${euros(own / s.gen * 1e6)} per 1M`, euros(inAll)]);
    expect([told(page, "Tokens")[2], told(page, "All time")[1].trim()]).toEqual([cloud, cloud]);
  });
  it("text that had to be read once more: how long that took, how much it was and why", async () => {
    const { world, server, page } = await open(even), chat = new Chat(server, "chat", words(9000));
    await world.play(async () => {
      await chat.say(300);
      await chat.say(300, 500);
      await new Chat(server, "another", words(12_000)).say(200);
      server.forget();
      await chat.say(300, 400);
    });
    await world.pass(3);
    const before = server.jobs[1]!, again = server.jobs[3]!, lost = before.read + before.cached;
    expect(again.cached).toBe(0);
    expect(told(page, "Read again")).toEqual([duration((again.turn - again.from) / 1000 * lost / again.read), `${short(lost)} tokens in 1 request`, "pushed out"]);
    expect(tile(page, "Read again").querySelector(".value b")!.classList.contains("warn")).toBe(true);
    expect([...tile(page, "Cache").querySelectorAll<HTMLElement>(".stack i")].at(-1)!.title).toBe(whole(lost) + " tokens read again");
  });
  it("points at a moment or at a row: every tile says in its corner what was then, and forgets it again", async () => {
    const { world, server, page } = await open(even, { store: FLAT }), chat = new Chat(server, "chat", words(9000));
    await world.play(async () => { await chat.say(600, 0, 3); await chat.say(1400, 2500, 4); await chat.say(400, 700); });
    await world.pass(3);
    const corners = (): string[] => ["Context", "Tokens", "Model / tools", "Cache"].map((name) => told(page, name)[2]), before = corners(), second = server.jobs[1]!, { from, to } = page.hud.state.frame!;
    /* the chart ends 28 pixels before its right edge */
    const at = (t: number, y: number) => { page.point(".stage-window", "pointermove", (server.began + t - from) / (to - from) * (1000 - 28), y); return world.pass(0.5); };
    const model = (a: number, b: number) => covered(server.jobs.map((j): Stretch => [Math.max(a, j.from), Math.min(b, j.to)]).filter(([p, q]) => q > p)), middle = (second.turn + second.to) / 2;
    const its = (what: string) => [short(all(second) - 1), short(all(second)), what, share(second.cached / (second.cached + second.read) * 100)], took = "took " + duration((second.to - second.from) / 1000);
    await at(middle, 50);
    /* ten seconds of the clock are one column of the model and the tools */
    const ten = Math.floor((server.began + middle) / 10_000) * 10_000 - server.began;
    expect(corners()).toEqual(its(share(model(ten, ten + 10_000) * 10) + " model"));
    /* on its line in the timeline a request is told as a whole, also where it has only just begun */
    await at(second.from + 200, 195);
    expect(corners()).toEqual(its(took));
    page.point(".stage-window", "pointerleave", 0, 0);
    await world.pass(0.3);
    expect(corners()).toEqual(before);
    page.point(page.$$(".requests tbody tr.row")[1]!, "pointerover", 5, 5);
    await world.pass(0.3);
    expect(corners()).toEqual(its(took));
    /* of all requests of a chat: the largest context, and what they are together */
    page.point(page.$(".tasks tbody tr.row"), "pointerover", 5, 5);
    await world.pass(0.3);
    const s = sums(server.jobs), busy = covered(s.work);
    expect(corners()).toEqual(["max " + short(Math.max(...server.jobs.map(all)) - 1), short(s.all), share(busy / (busy + 3 + 4) * 100) + " model", share(s.cached / (s.cached + s.read) * 100)]);
  });
  it("opened again after some days: what was missed, how much slower it is than an hour before, and the last fourteen days", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { store: { "local-llama-hud-period": "3600" } }, async (s, w) => {
      const talk = async (times: number, rest: number) => { const chat = new Chat(s.server, "chat " + w.now, words(9000)); for (let k = 0; k < times; k++) await chat.say(900, 400, rest); };
      await talk(15, 5);
      await w.sleep(3 * 24 * 3600);
      await talk(36, 90);
      await w.sleep(300);
      s.computer.other = 55;
      s.answer("/health", "GET");
      await talk(12, 270);
    });
    const { jobs } = stage.server, speed = (list: readonly Job[]) => sums(list).gen / seconds(sums(list).writing), [last, before] = [speed(jobs.slice(51)), speed(jobs.slice(15, 51))], n = jobs.length;
    expect(figure(page, "Average, 1h")).toEqual({ value: fmtRate(last), sub: "one request at a time" });
    expect([page.text(".stage .change"), page.$(".stage .change").className, page.$(".stage .change").hidden]).toEqual(["▼" + digits((1 - last / before) * 100) + "%", "change down", false]);
    expect(page.$(".stage .change").title).toMatch(`${fmtRate(last)} against ${fmtRate(before)} tok/s`);
    /* fourteen days of the calendar here, the last one is today */
    const date = (i: number) => { const d = new Date(world.now); d.setDate(d.getDate() - 13 + i); return d; }, days = Array.from({ length: 14 }, (_, i) => sums(jobs.filter((j) => new Date(stage.server.began + j.to).toDateString() === date(i).toDateString())).all);
    const columns = [...tile(page, "All time").querySelectorAll<HTMLElement>(".columns > div")];
    expect(columns.map((c) => c.title)).toEqual(days.map((v, i) => `${i === 13 ? "Today" : day(date(i).getTime())}: ${short(v)} tokens`));
    expect(columns.map((c) => parseFloat((c.firstElementChild as HTMLElement).style.height))).toEqual(days.map((v) => expect.closeTo(v / Math.max(...days) * 100, 0) as number));
    expect(told(page, "All time").slice(0, 2)).toEqual([whole(sums(jobs).all), " today " + short(days[13]!)]);

    expect(card(page)).toEqual(["While you were away", "+" + short(sums(jobs).all) + "tokens", expect.stringMatching(/tok\/s$/), short(sums(jobs).gen) + "written", n + "requests"]);
    page.click(".note-card .ghost");
    await world.pass(2);
    expect([page.$$(".note-card").length, page.text(".requests header")]).toEqual([0, expect.stringMatching(`${n} in selection`)]);
    page.click(".live-chip");
    await world.pass(2);
    expect([figure(page, "Average, 1h").value, page.$(".live-chip").hidden]).toEqual([fmtRate(last), true]);
  });
  it("the time in which the server was closed is not time without work", async () => {
    let first!: Server, closed = 0;
    const { world, server: stage, page } = await open((w) => new Stage(w), { store: { "local-llama-hud-period": "3600" } }, async (s, w) => {
      first = s.server;
      await new Chat(first, "chat", words(9000)).work(10, 900, 500, 55);
      closed = w.now;
      await s.restart(1800);
      await new Chat(s.server, "next", words(9000)).work(5, 900, 500, 55);
    });
    const busy = covered(sums(first.jobs).work) + covered(sums(stage.server.jobs).work), on = (closed - first.began + world.now - stage.server.began) / 1000;
    expect(figure(page, "At work")).toEqual({ value: share(busy / on * 100), sub: "15 requests, " + duration(busy) });
  });
  it("a run of more than a minute is told when it is over, and the card stays until somebody has had time to read it", async () => {
    const { world, server, page } = await open(even), chat = new Chat(server, "chat", words(9000));
    await world.play(async () => {
      await chat.say(600, 0, 0.5);
      await Promise.all([1, 2].map((k) => new Chat(server, "agent " + k, words(4000), 1000 * k, chat).say(5000)));
      await chat.say(6500, 900);
    });
    await world.pass(12);
    expect(page.$$(".note-card").length).toBe(0);
    await world.pass(6);
    const said = () => [...card(page), page.text(".note-card .note")], really = () => {
      const { jobs } = server, s = sums(jobs), long = (jobs.at(-1)!.to - jobs[0]!.from) / 1000, busy = covered(s.work);
      return ["Run finished", duration(long) + "from start to end", fmtRate(s.gen / covered(s.writing)) + "tok/s", short(s.gen) + "written", jobs.length + "requests", "2agents",
        `The model was at work for ${duration(busy)}, ${share(busy / long * 100)} of the time. ${short(s.read)} read, ${short(s.cached)} from the cache.`];
    };
    expect(said()).toEqual(really());
    /* the two agents had more in the context together than the chat has now */
    const [, one, two, last] = server.jobs.map(all) as [number, number, number, number];
    expect(told(page, "Context")[2]).toBe(`${share((last - 1) / 2000)}, peak ${share((one + two - 2) / 2000)}`);
    /* nobody looks at a tab behind another one: it waits there, and if the run has gone on there is one card for all of it */
    const hide = (hidden: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, value: hidden }); document.dispatchEvent(new Event("visibilitychange")); };
    hide(true);
    await world.play(() => chat.say(13_000, 400));
    await world.pass(40);
    hide(false);
    await world.pass(10);
    expect(said()).toEqual(really());
    await world.pass(12);
    expect(page.$$(".note-card").length).toBe(0);
  });
  it("the card of a run shows it, whatever was looked at before", async () => {
    const { world, server, page } = await open(even);
    await world.pass(60);
    await world.play(() => new Chat(server, "chat", words(9000)).say(12_500));
    await world.pass(18);
    page.click(".note-card .ghost");
    await world.pass(2);
    const [job] = server.jobs, { from, to } = page.hud.state.frame!;
    expect(figure(page, "Average, last run")).toEqual({ value: "200", sub: "one request at a time" });
    expect([(from - server.began - job!.from) / 1000, (to - server.began - job!.to) / 1000]).toEqual([expect.closeTo(-1, 0), expect.closeTo(1, 0)]);
    expect(page.$$(".note-card").length).toBe(0);
  });
});

describe("what is wrong", () => {
  it("an answer that gets stuck: says so in the tab, at the right edge and over the page, and takes it back when the client has given up", async () => {
    const { world, server: stage, ear, page } = await open((w) => new Stage(w), { search: SENSORS });
    void new Chat(stage.server, "chat", words(9000)).say(3000, 0, 0, { hangs: true });
    await world.pass(5);
    for (let was = -1; ear.slots[0]!.next_token[0].n_decoded !== was;) { was = ear.slots[0]!.next_token[0].n_decoded; await ear.next(); }
    expect(banner(page, "health")).toBe("");
    const took = await until(world, () => now(page).state === "Looks stuck", 30);
    expect(took).toBeGreaterThan(16);
    expect(took).toBeLessThan(22);
    expect(now(page)).toMatchObject({ gen: "0", sub: "no new tokens for 20s, GPU idle" });
    expect([document.title, mark()]).toEqual(["⚠ Looks stuck, no new tokens for 20s", "red"]);
    expect(banner(page, "health")).toMatch(/^The model looks stuck: no new tokens for 20s, GPU idle\. Cancel the request in the client/);
    expect(page.$(".banner").className).toBe("banner");
    stage.server.stop(stage.server.jobs.at(-1)!);
    await world.pass(3);
    expect([now(page).state, banner(page, "health"), document.title, mark()]).toEqual(["Idle", "", "Local Llama HUD", "grey"]);
  });
  it("a server that says nothing any more: first how old the figures are, then since when, and all is well again with its first answer", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS });
    void SCENES["silence"]!.play(stage);
    await until(world, () => stage.line === "silent", 30);
    const since = world.now, late = page.$(".server .late");
    expect([late.hidden, lamp(page)]).toEqual([true, "on"]);
    expect(await until(world, () => !late.hidden, 8)).toBeGreaterThan(3);
    expect(Math.abs(num(text(late)) - (world.now - since) / 1000)).toBeLessThan(1.5);
    expect([now(page).state, lamp(page)]).toEqual(["Idle", "on"]);
    await until(world, () => now(page).state === "Not answering", 20);
    const [, from] = /answered since (\d\d:\d\d:\d\d), and the GPU is idle/.exec(banner(page, "health"))!;
    expect([0, 1, 2].map((k) => clock(since + k * 1000))).toContain(from);
    expect(now(page)).toMatchObject({ gen: "—", read: "—", sub: "no answer since " + from });
    expect([lamp(page), document.title]).toEqual(["bad", "⚠ Not answering"]);
    expect(page.$(".server").title).toMatch(/No connection\nSensors: http:\/\/monitor$/);
    await until(world, () => stage.line === "open", 40);
    await until(world, () => lamp(page) === "on", 12);
    expect([banner(page, "health"), late.hidden, now(page).gen === "—"]).toEqual(["", true, false]);
    expect(page.$(".server").title).toMatch(/Connected, reads the server log\n/);
  });
  it("a connection that is lost: without sensors nobody can say more than that, and when it is back what was done meanwhile is told", async () => {
    const { world, server, ear, page } = await open(even);
    world.server = null;
    expect(await until(world, () => now(page).state === "No connection", 12)).toBeLessThan(8);
    expect(banner(page, "health")).toMatch(/^No answer since \d\d:\d\d:\d\d: the computer is off, asleep or not reachable over the network\.$/);
    expect([lamp(page), now(page).gen, document.title]).toEqual(["bad", "—", "⚠ No connection"]);
    /* it was only the network */
    await world.play(() => new Chat(server, "chat", words(9000)).say(3000));
    await world.pass(60);
    world.server = ear;
    await until(world, () => lamp(page) === "on", 15);
    await world.pass(3);
    expect([card(page).slice(0, 2), told(page, "All time")[0]]).toEqual([["While there was no connection", "+" + short(all(server.jobs[0]!)) + "tokens"], whole(all(server.jobs[0]!))]);
  });
  it("closed and started again: the server is off, then it counts anew, and what was before is still counted here", async () => {
    const { world, server: stage, ear, page } = await open((w) => new Stage(w), { search: SENSORS }), first = stage.server;
    await world.play(async () => { const chat = new Chat(first, "chat", words(9000)); await chat.say(500, 0, 0.5); await chat.say(400, 700, 0.5); });
    const back = stage.restart(15);
    expect(await until(world, () => now(page).state === "Server is off", 12)).toBeLessThan(8);
    expect(now(page)).toMatchObject({ gen: "—", read: "—" });
    expect([lamp(page), page.$(".slot-cells").hidden]).toEqual(["bad", true]);
    expect(banner(page, "health")).toMatch(/^llama-server has not answered since \d\d:\d\d:\d\d, but the computer is on/);
    await world.play(() => back);
    expect([banner(page, "health"), now(page).state, lamp(page)]).toEqual(["", "Idle", "on"]);
    await world.play(() => new Chat(stage.server, "next", words(7000)).say(300));
    await world.pass(3);
    const [own] = stage.server.jobs, most = short(Math.max(...first.jobs.map(all)) - 1);
    expect(stage.server).not.toBe(first);
    expect(["Written", "Prompts read", "Largest context"].map((name) => counter(page, name).split(", ")[0])).toEqual([short(own!.gen), short(own!.read), short(all(own!))]);
    expect(told(page, "All time")[0]).toBe(whole(sums([...first.jobs, own!]).all));
    expect(page.text(".ctx-now")).toBe(`${short(ear.held)}2% of the contextlargest ${most}`);
    /* in a chart of a day a column is as high as it was at most, but at the edge stands what is in there now */
    page.click('[data-period="86400"]');
    await world.pass(2);
    expect(page.text(".ctx-now")).toBe(`${short(ear.held)}2% of the contextlargest ${most}`);
  });
  it("a context that runs full: warns while there is still something left, and says when an answer was cut off and a request refused", async () => {
    const { world, server: stage, ear, page } = await open((w) => new Stage(w, { context: 100_000 }));
    void SCENES["full"]!.play(stage);
    await until(world, () => banner(page, "health") !== "", 40);
    await ear.next();
    expect(ear.held).toBeGreaterThan(90_000);
    const part = share(ear.held / 1000), heat = page.$(".ctx-now").style.getPropertyValue("--heat");
    expect(banner(page, "health")).toMatch(`The context of the current task is ${part} full`);
    expect(page.$(".banner").className).toBe("banner warn");
    expect([document.title, mark()]).toEqual([expect.stringContaining(`⚠ ctx ${part}, `), "amber"]);
    await until(world, () => now(page).state === "Context full", 40);
    expect(all(stage.server.jobs.at(-1)!)).toBe(100_000);
    expect(banner(page, "health")).toMatch(/^The answer at \d\d:\d\d:\d\d was cut off: it reached the end of the context \(100,000 tokens\)/);
    expect(page.$(".banner").className).toBe("banner");
    expect(told(page, "Context")).toEqual(["100kof 100k", "no room for another request", "99.9%"]);
    expect(page.text(".ctx-now")).toBe("100k99.9% of the context");
    expect(page.$(".ctx-now").style.getPropertyValue("--heat")).not.toBe(heat);
    expect([document.title, mark()]).toEqual(["⚠ Context full", "red"]);
    await until(world, () => now(page).sub.startsWith("request refused"), 12);
    expect(banner(page, "health")).toMatch(/^The server refused a request at .* \(it had 99,999 of 100,000 tokens before\)/);
  });
  it("an answer at half of the usual speed: how fast it usually is, and what slows it down", async () => {
    let chat!: Chat;
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS, store: { "local-llama-hud-period": "60" } }, async (s) => { chat = new Chat(s.server, "chat", words(9000)); await chat.work(45, 900, 100, 4); });
    /* those with about as much context tell how fast it usually is */
    const usual = median(stage.server.jobs.slice(-20).map((j) => j.gen / (j.to - j.turn) * 1000))!;
    stage.computer.other = 55;
    await world.pass(20);
    expect(now(page)).toMatchObject({ state: "Idle", sub: expect.stringMatching(/^GPU 5\d% busy with something else$/) });
    void chat.say(3000, 300);
    await until(world, () => /instead of/.test(now(page).sub), 15);
    const [, is, instead] = /^(\d+) instead of ~(\d+) tok\/s: another program uses the GPU \(5\d%\)$/.exec(now(page).sub)!.map(Number);
    expect(Math.abs(instead! - usual)).toBeLessThan(3);
    expect(Math.abs(is! / usual - 0.5)).toBeLessThan(0.1);
    expect(page.$(".now-sub span").classList.contains("warn")).toBe(true);
    /* it is the machine and not the text: with half of the card every step takes twice as long. Then nothing else is in the last minute */
    await until(world, () => stage.server.jobs.at(-1)!.to < Infinity, 40);
    await world.pass(10);
    const [, below] = /^, (\d+)% below usual$/.exec(text(tile(page, "Guessed tokens").querySelector(".sub .warn")))!;
    expect(Math.abs(Number(below) - 50)).toBeLessThan(6);
  });
  it("without --metrics: says what is missing, and counts by the log", async () => {
    const { world, server, page } = await open((w) => new Server(w, { noMetrics: true })), chat = new Chat(server, "chat", words(9000));
    await world.play(() => chat.work(2, 500, 700));
    await world.pass(6);
    expect(banner(page, "metrics")).toBe("llama-server gives no figures. Start it with --metrics.");
    expect([told(page, "All time")[0], lamp(page), page.$$(".counters > div").length]).toEqual([whole(sums(server.jobs).all), "on", 0]);
  });
  it("a model that is asleep: says so as long as nobody asks for anything", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w, { sleeps: 3600 }), { search: SENSORS });
    expect(now(page)).toMatchObject({ state: "Idle", sub: "" });
    stage.server.asleep = true;
    await world.pass(20);
    expect(now(page)).toMatchObject({ state: "Asleep", sub: "the next request loads the model again" });
    void new Chat(stage.server, "chat", words(9000)).say(1000);
    await world.pass(4);
    expect(now(page)).toMatchObject({ state: "Generating", sub: expect.stringMatching(/ tokens in \ds$/) });
  });
  it("a server with a key: asks for it, puts it where no browser sends it, and tells it to nobody but the server", async () => {
    const make = (w: World) => new Stage(w, { key: "a&b" }), without = await open(make, { search: SENSORS });
    expect(banner(without.page, "key")).toMatch(/^llama-server asks for an API key\./);
    expect([now(without.page).state, lamp(without.page)]).toEqual(["Connecting…", ""]);
    without.page.click('[data-id="key"] button');
    (without.page.$("dialog.ask input") as HTMLInputElement).value = " a&b ";
    without.page.click("dialog.ask button[type=submit]");
    const { hash, reload } = location;
    expect(reload).toHaveBeenCalledTimes(1);
    const { ear, page } = await open(make, { search: SENSORS, hash: "#" + hash });
    expect([banner(page, "key"), lamp(page)]).toEqual(["", "on"]);
    const keys = (sensors: boolean) => [...new Set(ear.asked.filter((q) => (q.path === "/data.json") === sensors).map((q) => q.key))];
    expect([keys(false), keys(true)]).toEqual([["a&b"], [""]]);
  });
});

describe("the page and its address", () => {
  it.each([
    ["no address of a server", "", "none", /^Add the address of llama-server/], ["one without http://", "?server=192.168.1.10:8080", "server", /^The address after \?server= cannot be read/], ["one of another kind", "?server=ftp://server", "server", /^The address after \?server= cannot be read/],
  ])("%s: says how it should look, and asks nobody", async (_what, search, id, says) => {
    const { ear, page } = await open(even, { search });
    expect(banner(page, id)).toMatch(says);
    expect([page.$("main").hidden, page.text(".server .place"), ear.asked, page.told]).toEqual([true, "no server", [], []]);
  });
  it("without sensors, or with an address for them that cannot be read, nothing about the hardware is shown or asked", async () => {
    for (const search of ["?server=http://server", "?server=http://server&monitor=ftp://monitor"]) {
      const { ear, page } = await open(even, { search });
      expect(banner(page, "monitor")).toMatch(search.includes("ftp") ? /^The address after &monitor= cannot be read/ : /^$/);
      expect([page.$$(".rail").length, page.$$(".kpi h3").map(text).includes("Energy"), ear.count("/data.json")]).toEqual([0, false, 0]);
      expect([lamp(page), page.$$(".slots").length]).toEqual(["on", 1]);
    }
  });
  it("a pause: nothing is asked and no speed is claimed, and then it says what has happened meanwhile", async () => {
    const { world, server, ear, page } = await open(even), chat = new Chat(server, "chat", words(9000)), button = page.$(".tools button");
    const story = (async () => { await chat.say(4000); await world.sleep(20); await chat.say(700, 900); })();
    await world.pass(8);
    page.click(button);
    await world.pass(1);
    const asked = ear.asked.length;
    expect(now(page)).toMatchObject({ gen: "—", read: "—", state: "Paused" });
    expect([document.title, lamp(page), button.title]).toEqual(["Paused", "warn", "Go on (Space)"]);
    await world.play(() => story);
    await world.pass(40);
    expect([ear.asked.length, now(page).state]).toEqual([asked, "Paused"]);
    page.click(button);
    await world.pass(4);
    expect([now(page).state, document.title, lamp(page)]).toEqual(["Idle", "Local Llama HUD", "on"]);
    expect(told(page, "All time")[0]).toBe(whole(sums(server.jobs).all));
    expect(card(page).slice(0, 2)).toEqual(["While the page was paused", "+" + short(sums(server.jobs).all) + "tokens"]);
  });
  it("asks as often as was chosen, and remembers it", async () => {
    const { world, ear, page } = await open(even), looks = async () => { const was = ear.count("/slots"); await world.pass(6); return ear.count("/slots") - was; };
    expect(Math.abs(await looks() - 6)).toBeLessThan(2);
    const often = page.$(".server select") as HTMLSelectElement;
    often.value = "250";
    often.dispatchEvent(new Event("change"));
    expect(Math.abs(await looks() - 24)).toBeLessThan(3);
    /* opened again, and with an address that says it itself */
    for (const [address, chosen] of [[{ store: Object.fromEntries(world.local) }, "0.25s"], [{ search: "?server=http://server&poll=300" }, "0.3s"]] as const) {
      const again = await open(even, address);
      expect((again.page.$(".server select") as HTMLSelectElement).selectedOptions[0]!.text).toBe(chosen);
    }
  });
  it("moves nothing on the computer of the model itself unless it is asked to, and elsewhere only while there is work", async () => {
    for (const host of ["localhost:8080", "server"]) {
      const { world, server, page } = await open(even, { search: "?server=http://" + host }), animate = vi.fn(() => ({ cancel() {} })), moves = async (seconds: number) => { animate.mockClear(); await world.pass(seconds); return animate.mock.calls.length > 0; };
      Object.assign(Element.prototype, { animate });
      expect(await moves(5)).toBe(false);
      void new Chat(server, "chat", words(5000)).say(3000);
      expect([await moves(5), now(page).gen]).toEqual([host === "server", expect.stringMatching(/^(199|200|201)$/)]);
      page.click('.tools [aria-label^="Effects"]');
      await world.pass(1);
      expect(await moves(4)).toBe(host !== "server");
    }
  });
});
