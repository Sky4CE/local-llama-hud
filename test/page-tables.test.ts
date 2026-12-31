// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, money, percent, short, whole } from "../src/shared/format.ts";
import { Chance } from "../tools/clock.ts";
import { Chat, type Job, type Options, type Server, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, drawn, show, type Shown } from "./page.ts";
import { World } from "./world.ts";

/* The tables and what opens from them: tasks, requests, days, settings, suggestions, the log. Somebody looks at them while a made-up client is at work,
 * and what they say is held against what the made-up server has really done. */

/* the first page loads everything: a computer that has much else to do needs its time for that */
vi.setConfig({ testTimeout: 20_000 });
const trouble = vi.spyOn(console, "error");
/** What a page listens to outside of its own parts stays when it is gone: it would take the keys away from the next one. */
const ears = ([document, window] as EventTarget[]).map((at) => ({ at, heard: vi.spyOn(at, "addEventListener") }));
function leave(): void { for (const { at, heard } of ears) for (const [name, f, o] of heard.mock.calls.splice(0)) at.removeEventListener(name, f, o); }
afterEach(() => {
  leave();
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/* ── the client and its server ── */
const MAIN = words(12_000), AGENT = words(8000), OTHER = words(9000);
interface Open { world: World; stage: Stage; page: Shown; /** The requests as they really were, in the order in which they have ended. */ done: (who?: Chat) => Job[] }
/** Somebody opens the page, at once or after much has happened already. */
async function open(o: Options = {}, address?: Address, before?: (stage: Stage) => Promise<unknown>): Promise<Open> {
  const world = new World(), stage = new Stage(world, o);
  world.server = stage;
  if (before) await world.play(() => before(stage), 40 * 86_400_000);
  const page = await show(world, address), later = (node: HTMLElement, e: Event) => { world.later(0, () => node.dispatchEvent(e)); };
  /* that a card or a question was closed a real browser tells only when the click that has done it is over */
  Object.assign(HTMLElement.prototype, { hidePopover(this: HTMLElement) { if (this.hasAttribute("data-open")) { this.removeAttribute("data-open"); later(this, Object.assign(new Event("toggle"), { newState: "closed" })); } } });
  Object.assign(HTMLDialogElement.prototype, { close(this: HTMLDialogElement) { if (this.open) { this.open = false; later(this, new Event("close")); } } });
  await world.pass(3);
  return { world, stage, page, done: (who) => stage.server.jobs.filter((j) => j.to < Infinity && (!who || j.who === who)).sort((a, b) => a.to - b.to) };
}
/** For stories in which minutes go by: the server and the sensors are asked every five seconds only. */
const SELDOM: Address = { search: "?server=http://server&monitor=http://monitor&poll=5000" };
const chat = ({ server }: Stage, name: string, hello = 500, rules = MAIN): Chat => new Chat(server, name, rules, hello);
const agent = (of: Chat, name: string, hello = 600): Chat => new Chat(of.server, name, AGENT, hello, of);

const sum = (jobs: Job[], f: (j: Job) => number): number => jobs.reduce((n, j) => n + f(j), 0);
const prompt = (j: Job): number => j.read + j.cached;
/** What is in the context after an answer: its last token is not. */
const context = (j: Job): number => prompt(j) + j.gen - 1;
/** Tokens in a second of writing. */
const rate = (...jobs: Job[]): number => sum(jobs, (j) => j.gen) / sum(jobs, (j) => j.to - j.turn) * 1000;
/** Requests, tokens written, read and from the cache, all tokens, and the share of the prompts that came from the cache: as the tables say it. */
function totals(jobs: Job[]): { n: string; gen: string; read: string; all: string; cache: string } {
  const [gen, read, cached] = [sum(jobs, (j) => j.gen), sum(jobs, (j) => j.read), sum(jobs, (j) => j.cached)];
  return { n: whole(jobs.length), gen: short(gen), read: short(read), all: short(gen + read + cached), cache: percent(cached, cached + read) };
}
/** Seconds in which at least one of them ran. */
function together(jobs: Job[]): number {
  let ms = 0, end = 0;
  for (const j of [...jobs].sort((a, b) => a.from - b.from)) { ms += Math.max(0, j.to - Math.max(end, j.from)); end = Math.max(end, j.to); }
  return ms / 1000;
}

/* ── what stands on the page ── */
interface Line { row: HTMLElement; cell: (column: string) => HTMLElement; text: (column: string) => string }
/** A table as somebody reads it: every line by the names of its columns. */
function lines(page: Shown, card: string): Line[] {
  const names = heads(page, card);
  return page.$$(`${card} tbody tr[data-key]`).map((row) => {
    const cell = (column: string) => { const k = names.indexOf(column); if (k < 0) throw new Error(`no column "${column}" among ${names.join(", ")}`); return row.children[k] as HTMLElement; };
    return { row, cell, text: (column) => cell(column).textContent };
  });
}
const heads = (page: Shown, card: string): string[] => page.$$(`${card} th`).map((n) => n.textContent);
const column = (page: Shown, card: string, name: string): string[] => lines(page, card).map((l) => l.text(name));
const isLit = ({ row }: Line): boolean => row.classList.contains("linked");
/** Requests are known by the length of their answers, wherever no two are equally long. */
const written = (jobs: Job[]): string[] => jobs.map((j) => whole(j.gen));
/** One of the figures in a list of names and values. */
const item = (page: Shown, within: string, name: string): string => page.$$(`${within} .items > div`).find((n) => n.firstElementChild!.textContent === name)?.lastElementChild!.textContent ?? "";
function button(page: Shown, within: string, text: string): HTMLElement {
  const b = page.$$(`${within} button`).find((n) => n.textContent === text);
  if (!b) throw new Error(`no button "${text}" in ${within}`);
  return b;
}
/** How long a text says that something took: "tools 6.5s", "1 break, 3m 20s". */
const seconds = (text = ""): number => 60 * Number(/(\d+)m/.exec(text)?.[1] ?? 0) + Number(/([\d.]+)s/.exec(text)?.[1]);

describe("tasks", () => {
  /** The columns of the small picture in a line: from where to where, in percent of its width, and how high. */
  function bars({ row }: Line): { from: number; to: number; high: number }[] {
    const path = row.querySelector(".work path:last-child")!.getAttribute("d")!;
    return [...path.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)/g)].map(([, x, y, w]) => ({ from: Number(x), to: Number(x) + Number(w), high: 10 - Number(y) }));
  }

  it("lists a chat with the agents it has started: what each of them came to, and when it was at work", async () => {
    const { world, stage, page, done } = await open(), main = chat(stage, "main"), agents = [1, 2, 3].map((k) => agent(main, "agent " + k, 300 * k));
    await world.play(async () => {
      await main.say(700, 600, 1.5);
      await main.say(900, 1500, 1);
      await Promise.all(agents.map(async (a, k) => { await stage.sleep(k * 0.4); await a.work(k + 2, 400, 1500, 1); }));
      await main.say(1500, 3000);
    });
    await world.pass(3);
    const says = (l: Line) => ["Requests", "Tokens", "Written", "Read", "Cache", "Context", "Time"].map(l.text);
    const was = (jobs: Job[]) => { const t = totals(jobs); return [t.n, t.all, t.gen, t.read, t.cache, percent(context(jobs.at(-1)!), stage.server.context), Math.round(together(jobs)) + "s"]; };
    const [team, ...others] = lines(page, ".tasks");
    expect(others).toEqual([]);
    expect(team!.text("Task")).toMatch(/ 3 agents$/);
    expect(says(team!)).toEqual(was(done()));

    page.click(team!.row);
    const [again, ...parts] = lines(page, ".tasks"), people = [main, ...agents];
    expect(again!.row.getAttribute("aria-expanded")).toBe("true");
    expect(parts.map((l) => l.text("Task").replace(/ \d\d:.*/, ""))).toEqual(["Main", "Agent 1", "Agent 2", "Agent 3"]);
    expect(parts.map(says)).toEqual(people.map((who) => was(done(who))));

    /* a column wherever it was at work and none where it was not; all pictures have the same edges */
    const begin = Math.min(...done().map((j) => j.from)), len = done().at(-1)!.to - begin, at = (t: number) => (t - begin) / len * 100;
    [done(), ...people.map(done)].forEach((jobs, i) => {
      const own = bars([again!, ...parts][i]!), high = (t: number) => own.find((b) => b.from <= at(t) && b.to >= at(t))?.high ?? 0;
      for (const j of jobs) expect(high((j.from + j.to) / 2)).toBeGreaterThan(1);
      expect(own.filter((b) => !jobs.some((j) => at(j.from) - 1 < b.to && at(j.to) + 1 > b.from))).toEqual([]);
      if (i) return;
      /* and three at once are three times as high as one */
      const three = Math.max(...agents.map((a) => done(a)[0]!.from)) + 500, one = done(main)[0]!;
      expect(high(three) / high((one.from + one.to) / 2)).toBeCloseTo(3, 0);
    });

    page.click(again!.row);
    expect(lines(page, ".tasks").length).toBe(1);
  });

  it("says of every task how it goes", async () => {
    const { world, stage, page, done } = await open({ context: 60_000 }, SELDOM), one = chat(stage, "one"), two = chat(stage, "two", 900, OTHER), three = chat(stage, "three", 700, AGENT);
    const status = () => lines(page, ".tasks").map((l) => { const s = l.cell("Status").firstElementChild as HTMLElement; return [s.textContent, s.title].filter(Boolean).join(": "); });
    /** What somebody does, and until the page has heard of it. */
    const after = async (story: () => Promise<unknown>) => { await world.play(story); await world.pass(11); return status(); };
    await world.play(() => one.say(300));
    const answer = one.say(3000, 900);
    await world.pass(6);
    expect(status()).toEqual(["running"]);
    await world.pass(15);
    await answer;
    expect(status()).toEqual(["just now"]);
    /* it grows older though nothing happens */
    await world.pass(100);
    expect(status()).toEqual(["1m ago"]);

    const nearly = await after(() => one.say(300, 39_500));
    expect(nearly).toEqual([expect.stringMatching(new RegExp(`^${percent(context(done().at(-1)!), 60_000)} full: .*more than 90% full`))]);
    expect(await after(() => one.say(9000, 100))).toEqual([expect.stringMatching(/^cut off: .*end of the context/)]);
    const full = expect.stringMatching(/^context full: .*did not fit into the context/), refused = expect.stringMatching(/^refused: .*without an answer/);
    expect(await after(() => one.say(100, 500))).toEqual([full]);
    /* somebody else asks for far too much at once, though there was little in his context */
    expect(await after(async () => { await two.work(2, 300, 900, 6); await two.say(300, 70_000); })).toEqual([refused, full]);
    expect(await after(async () => { await stage.sleep(10); await three.work(9, 240, 310); })).toEqual([expect.stringMatching(/^repeating\?: .*going in circles/), refused, full]);
  });

  it("opens what is known of a chat: what its time was used for, how its context grew, and what went on at every moment", async () => {
    const added = [1500, 9500, 3000, 300], { world, stage, page, done } = await open({}, undefined, async (stage) => {
      const main = chat(stage, "main", 900);
      await chat(stage, "guest", 700, OTHER).say(300, 0, 12);
      await main.say(700, 0, 1.5);
      for (const [k, more] of added.entries()) await main.say(900 + 200 * k, more, [3, 125, 4, 0][k]);
    });
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);

    /* all that is told of it belongs to this chat alone, not to the guest before it */
    const jobs = done().slice(1), { began } = stage.server, gaps = jobs.slice(1).map((j, i) => j.from - jobs[i]!.to), tools = gaps.filter((ms) => ms < 120_000);
    const key = page.$$(".tasks .key > span").map((n) => n.textContent), used = (name: string) => seconds(key.find((s) => s.includes(name)));
    expect(used("reads")).toBeCloseTo(sum(jobs, (j) => j.turn - j.from) / 1000, 0);
    expect(used("writes")).toBeCloseTo(sum(jobs, (j) => j.to - j.turn) / 1000, 0);
    expect(used("tools")).toBeCloseTo(tools.reduce((a, b) => a + b, 0) / 1000, 0);
    expect(key.at(-1)).toMatch(/^1 break, /);
    expect(used("break")).toBeCloseTo(125, 0);
    expect(item(page, ".tasks", "Context")).toBe(`${short(prompt(jobs[0]!))} start · +${short(added.reduce((a, b) => a + b, 0))} client · +${short(sum(jobs, (j) => j.gen))} answers`);
    expect(parseFloat(item(page, ".tasks", "Speed"))).toBeCloseTo(rate(...jobs), -1);
    expect(item(page, ".tasks", "Largest additions")).toBe(`+9.5k at ${clock(began + jobs[2]!.to, false)}`);

    /* along the picture with the pointer. When the server was started is known to some tenths of a second */
    const real = (t: number): string => {
      const j = jobs.find((q) => t >= q.from && t <= q.to), i = jobs.findIndex((q) => q.from > t);
      return j ? (t < j.turn ? "reads" : "writes") : i > 0 && tools.includes(gaps[i - 1]!) ? "tools" : "break";
    };
    const moments: number[] = [], seen = new Set<string>();
    for (let x = 40; x <= 700; x += 12) {
      page.point(".task-plot", "pointermove", x, 60);
      const t = page.hud.hover.t! - began, what = /^\S+, (.*?) [\d.m ]+s$/.exec(page.text(".tip-title"))![1]!, j = jobs.find((q) => t > q.turn + 500 && t < q.to - 500), size = Number(page.$$(".tip b").at(-1)!.textContent.replace(",", ""));
      expect([-400, 0, 400].map((ms) => real(t + ms))).toContain(what);
      if (j) expect([size > prompt(j), size < context(j)]).toEqual([true, true]);
      moments.push(t);
      seen.add(what);
    }
    expect([...seen].sort()).toEqual(["break", "reads", "tools", "writes"]);
    expect(moments).toEqual([...moments].sort((a, b) => a - b));
    expect(Math.abs(moments[0]! - jobs[0]!.from)).toBeLessThan(500);
    expect(Math.abs(moments.at(-1)! - jobs.at(-1)!.to)).toBeLessThan(500);
    page.point(".task-plot", "pointermove", 9, 60);
    expect([page.$(".tip").hidden, page.hud.hover.t]).toEqual([true, null]);
    /* a moment that is pointed at on another chart has its line here too, at the place where it is found with the pointer */
    const marks: number[] = [];
    drawn(page.$(".task-plot canvas")).context.fillRect = (x, y, w) => { if (y === 0 && w === 1) marks.push(x); };
    for (const x of [500, 650, 800]) {
      page.point(".stage-window", "pointermove", x, 60);
      await world.pass(1);
      const t = page.hud.hover.t! - began;
      expect(Math.abs(marks.at(-1)! - 40 - 12 * moments.findIndex((m) => m >= t))).toBeLessThan(13);
    }
  });

  it("leads from the picture of a chat to each of its requests: what is known of it, its end as a pin, its time on all charts", async () => {
    const { world, stage, page, done } = await open({}, undefined, async (stage) => { const main = chat(stage, "main"); for (const [k, more] of [600, 700, 9500, 800].entries()) await main.say(500 + 100 * k, more, 1); });
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    const jobs = done(), it = jobs[1]!, { began } = stage.server, lit = () => lines(page, ".requests").filter(isLit).map((l) => l.text("Written")), card = ".pop.inspect";
    let x = 40;
    do page.point(".task-plot", "pointermove", x += 15, 60); while (page.hud.hover.t! < began + it.turn + 500);
    const click = async () => { page.point(".task-plot", "click", x, 60); page.point(".task-plot", "pointerleave", 0, 0); await world.pass(1); };
    await click();
    expect(item(page, card, "Generated")).toBe(`${whole(it.gen)} in ${((it.to - it.turn) / 1000).toFixed(1)}s`);
    expect(item(page, card, "From cache")).toBe(`${whole(it.cached)} (${percent(it.cached, prompt(it))})`);
    /* it is lit in the table as long as the card is open */
    expect(lit()).toEqual(written([it]));
    page.click(`${card} header button`);
    await world.pass(1);
    expect([page.$$(card), lit()]).toEqual([[], []]);
    await click();
    page.click(button(page, card, "Pin its end"));
    const [pin] = JSON.parse(world.local.get("local-llama-hud-pins|http://server")!) as { t: number; text: string }[];
    expect(Math.abs(pin!.t - began - it.to)).toBeLessThan(500);
    expect(seconds(pin!.text)).toBeCloseTo((it.to - it.from) / 1000, 0);
    await click();
    page.click(button(page, card, "Zoom to it"));
    await world.pass(1);
    const { from, to } = page.hud.view.range!;
    expect([from - began < it.from, to - began > it.to, to - from < (it.to - it.from) * 1.5, page.$$(card).length]).toEqual([true, true, true, 0]);
    page.press("Escape");
    await world.pass(1);

    /* the request that has added the most is one click away too */
    const most = button(page, ".tasks", item(page, ".tasks", "Largest additions"));
    page.point(most, "pointerenter", 5, 5);
    await world.pass(1);
    expect(lit()).toEqual(written([jobs[2]!]));
    page.point(most, "pointerleave", 5, 5);
    expect(lit()).toEqual([]);
    page.click(most);
    await world.pass(1);
    expect(item(page, card, "Task")).toContain(`#${jobs[2]!.task} `);
  });

  it("knows the summaries of a chat, and how often it was shortened to one", async () => {
    const { world, stage, page, done } = await open({}, undefined, async (stage) => {
      const main = chat(stage, "main");
      await main.say(200);
      await main.work(4, 160, 13_000);
      await main.compact(26_000, 3000, 4000);
      await main.say(160);
    });
    page.click(lines(page, ".tasks")[0]!.row);
    const [team, own, summary] = lines(page, ".tasks"), job = done().find((j) => j.who?.of)!;
    expect([own, summary].map((l) => l!.text("Task").replace(/ \d\d:.*/, ""))).toEqual(["Main", "Summary"]);
    expect(["Requests", "Written", "Read"].map(summary!.text)).toEqual(["1", short(job.gen), short(job.read)]);
    /* that is no agent, and there is nothing more to be told of it */
    expect(team!.text("Task")).not.toContain("agent");
    page.click(summary!.row);
    expect(page.$$(".tasks .unfold")).toEqual([]);
    expect(own!.cell("Context").querySelector("span")!.title).toBe(`${whole(context(done().at(-1)!))} of ${whole(stage.server.context)}, compacted 1×`);
    page.click(own!.row);
    await world.pass(1);
    expect(item(page, ".tasks", "Compacted")).toBe("1×");
  });

  it("goes on with what it tells of a chat as long as that is open, and leads to its time and to its requests", async () => {
    const { world, stage, page, done } = await open(), main = chat(stage, "main"), guest = chat(stage, "guest", 700, OTHER), helper = agent(main, "agent"), first = () => lines(page, ".tasks")[0]!.row;
    await world.play(async () => { await guest.work(2, 300, 200, 1); await stage.sleep(12); await main.work(3, 500, 800, 1); });
    await world.pass(3);
    page.click(first());
    await world.pass(1);
    const answers = () => item(page, ".tasks", "Context").split(" · ")[2], asked = () => page.told.filter((m) => m.type === "ask" && m.question.about === "task").length;
    expect(answers()).toBe("+1.5k answers");
    await world.play(() => main.say(900, 700));
    await world.pass(3);
    expect(answers()).toBe("+2.4k answers");

    page.click(button(page, ".tasks", "Show this time above"));
    await world.pass(1);
    const { began } = stage.server, { from, to } = page.hud.view.range!, jobs = done(main);
    expect(from - began).toBeLessThan(jobs[0]!.from);
    expect(from - began).toBeGreaterThan(done(guest).at(-1)!.to);
    expect(to - began).toBeGreaterThan(jobs.at(-1)!.to);
    page.press("Escape");
    page.click(button(page, ".tasks", "List its requests"));
    await world.pass(1);
    expect(column(page, ".requests", "Written")).toEqual(written(jobs.toReversed()));
    expect(page.text(".requests .chip")).toBe("Main: 4 of 6");

    /* folded again it asks for nothing more; and so does an agent whose line goes with that of its chat */
    const quiet = async (who: Chat) => { const before = asked(); await world.play(() => who.say(300, 500, 1)); await world.pass(3); expect([page.$$(".tasks .unfold"), asked()]).toEqual([[], before]); };
    page.click(first());
    await quiet(main);
    await quiet(helper);
    page.click(first());
    page.click(lines(page, ".tasks").find((l) => l.text("Task").startsWith("Agent 1"))!.row);
    await world.pass(1);
    expect(answers()).toBe("+300 answers");
    page.point(".task-plot", "click", 300, 60);
    await world.pass(1);
    expect(page.text(".pop.inspect h3")).toBe("Agent 1");
    page.click(first());
    await quiet(helper);
  });

  it("gives a task a name, and keeps it", async () => {
    const { world, page } = await open({}, undefined, async (stage) => { const main = chat(stage, "main"); await main.work(2, 300, 400, 1); await agent(main, "agent").work(2, 300, 500, 1); });
    const name = () => lines(page, ".tasks")[0]!.cell("Task").querySelector("button")!;
    const rename = async (to: string, how: string) => {
      page.click(name());
      const input = page.$("dialog input") as HTMLInputElement;
      expect(document.activeElement).toBe(input);
      input.value = to;
      page.click(button(page, "dialog", how));
      await world.pass(1);
      expect(page.$$("dialog")).toEqual([]);
    };
    await rename("nothing", "Cancel");
    expect(name().textContent).toMatch(/^\d\d:\d\d–\d\d:\d\d$/);
    await rename("  A new dashboard ", "Save");
    expect(name().querySelector("b")!.textContent).toBe("A new dashboard");
    /* it stands wherever the chat is named, and a click on it has not unfolded anything */
    expect(new Set(column(page, ".requests", "Sent by"))).toEqual(new Set(["A new dashboard", "Agent 1"]));
    expect(lines(page, ".tasks").length).toBe(1);

    leave();
    const later = await show(world);
    await world.pass(3);
    expect(column(later, ".tasks", "Task")).toEqual([expect.stringMatching(/^A new dashboard /)]);
  });
});

describe("requests", () => {
  /** A chat that is at work with two agents; no two answers are equally long. */
  async function crew(stage: Stage): Promise<Chat[]> {
    const main = chat(stage, "main"), agents = [1, 2].map((k) => agent(main, "agent " + k, 300 * k));
    let gen = 300;
    const say = (who: Chat, more: number) => who.say(gen = Math.floor(gen * 1.37 % 900 + 200), more, 0.8);
    await say(main, 900);
    await say(main, 1700);
    await Promise.all(agents.map(async (a, k) => { await stage.sleep(k * 0.5); for (let i = 0; i < 3; i++) await say(a, 700 + 900 * i); }));
    await say(main, 2300);
    return [main, ...agents];
  }
  /** How the page calls them. */
  const CALLED = ["Main", "Agent 1", "Agent 2"];

  it("has a line for every request, as it really was, in the order that somebody asks for", async () => {
    let people: Chat[] = [];
    const { world, stage, page, done } = await open({}, undefined, async (stage) => { people = await crew(stage); }), jobs = done(), sec = (ms: number) => (ms / 1000).toFixed(1) + "s";
    expect(new Set(written(jobs)).size).toBe(9);
    const told = lines(page, ".requests");
    expect(told.map((l) => ["Sent by", "tok/s", "Written", "Prompt", "Cache", "Context", "Reading", "Total"].map(l.text))).toEqual(jobs.toReversed().map((j) => [
      CALLED[people.indexOf(j.who as Chat)], whole(rate(j)), whole(j.gen), whole(prompt(j)), percent(j.cached, prompt(j)), `${short(context(j))} ${percent(context(j), stage.server.context)}`, sec(j.turn - j.from), sec(j.to - j.from),
    ]));
    jobs.toReversed().forEach((j, i) => {
      expect([-500, 500].map((ms) => clock(stage.server.began + j.to + ms))).toContain(told[i]!.text("Time"));
      /* two tokens are guessed with every step */
      expect(Math.abs(parseFloat(told[i]!.text("Guessed")) - (j.gen - j.steps) / (j.steps * 2) * 100)).toBeLessThan(1);
    });

    const by: [string, (j: Job) => number][] = [
      ["Written", (j) => j.gen], ["Prompt", prompt], ["Cache", (j) => j.cached / prompt(j)], ["Context", context],
      ["Reading", (j) => j.turn - j.from], ["Total", (j) => j.to - j.from], ["tok/s", (j) => rate(j)], ["Time", (j) => j.to],
    ];
    for (const [name, of] of by) for (const down of [true, false]) {
      page.click(button(page, ".requests thead", name));
      await world.pass(1);
      expect(column(page, ".requests", "Written"), `${name}, ${down ? "most" : "least"} first`).toEqual(written([...jobs].sort((a, b) => (down ? of(b) - of(a) : of(a) - of(b)))));
      expect(page.$$(".requests th[aria-sort]").map((n) => [n.textContent, n.getAttribute("aria-sort")])).toEqual([[name, down ? "descending" : "ascending"]]);
    }
  });

  it("lists the first two hundred of very many, and says so", async () => {
    const { world, page, done } = await open({}, undefined, async (stage) => { const busy = chat(stage, "busy", 500, OTHER); for (let k = 0; k < 230; k++) await busy.say(20 + k, 10, 0); });
    expect(page.text(".requests header .sub")).toBe("230 in 5m, first 200 shown");
    expect(column(page, ".requests", "Written")).toEqual(written(done().slice(-200).reverse()));
    page.click(button(page, ".requests thead", "Time"));
    await world.pass(1);
    expect(column(page, ".requests", "Written")).toEqual(written(done().slice(0, 200)));
  });

  it("names nobody as long as there is a single chat, and lists those of one person alone after a click on a name", async () => {
    const { world, stage, page, done } = await open(), chip = page.$(".requests .chip");
    await world.play(() => chat(stage, "first").say(300, 0, 15));
    expect(heads(page, ".requests")).not.toContain("Sent by");
    let people: Chat[] = [];
    await world.play(async () => { people = await crew(stage); });
    await world.pass(3);
    const many = done().length;
    expect(heads(page, ".requests")).toContain("Sent by");
    /* whoever was the fastest: then the length of the bars does not change, and the lines stay as they are but for the name */
    const fast = done().sort((a, b) => rate(b) - rate(a))[0]!.who as Chat, own = done(fast), called = CALLED[people.indexOf(fast)]!;
    const name = (of: Job) => lines(page, ".requests").find((l) => l.text("Written") === whole(of.gen))!.cell("Sent by").querySelector("button")!, marked = () => name(own[0]!).classList.contains("on");
    const alone = () => { expect(column(page, ".requests", "Written")).toEqual(written(own.toReversed())); expect([chip.hidden, chip.textContent, marked()]).toEqual([false, `${called}: ${own.length} of ${many}`, true]); };
    const everybody = () => expect([lines(page, ".requests").length, chip.hidden, marked()]).toEqual([many, true, false]);
    everybody();
    /* back with a click on the chip, on the name once more, or with Esc */
    for (const back of [() => page.click(chip), () => page.click(name(own[0]!)), () => page.press("Escape")]) {
      page.click(name(own[1]!));
      await world.pass(1);
      alone();
      back();
      await world.pass(1);
      everybody();
    }
  });

  it("opens what is known of a request below it, one at a time, with the mouse and with the keys", async () => {
    const { world, stage, page, done } = await open(), main = chat(stage, "main"), rows = () => lines(page, ".requests").map((l) => l.row);
    await world.play(() => main.work(5, 600, 900, 1));
    await world.pass(3);
    /** Below which line something is unfolded, and of which request that tells. */
    const unfolded = () => page.$$(".requests tr.detail").map((d) => [rows().indexOf(d.previousElementSibling as HTMLElement), item(page, ".requests", "Task").split(" ")[0]]);
    const task = (k: number) => "#" + done().at(-1 - k)!.task, focused = () => rows().indexOf(document.activeElement as HTMLElement);
    page.click(rows()[1]!);
    await world.pass(1);
    expect(unfolded()).toEqual([[1, task(1)]]);
    page.click(rows()[3]!);
    await world.pass(1);
    expect(unfolded()).toEqual([[3, task(3)]]);
    expect(rows().map((r) => r.getAttribute("aria-expanded"))).toEqual(["false", "false", "false", "true", "false"]);
    const job = done().at(-4)!;
    expect(item(page, ".requests", "Read")).toMatch(new RegExp(`^${whole(job.read)} in ${((job.turn - job.from) / 1000).toFixed(1)}s`));
    /* another one ends, not the fastest of all: every line and what is unfolded stay what they are */
    const before = rows(), detail = page.$(".requests tr.detail");
    await world.play(() => main.say(600, 900, 0, { perStep: 1.4 }));
    await world.pass(3);
    expect(rows().map((r) => before.indexOf(r))).toEqual([-1, 0, 1, 2, 3, 4]);
    expect([page.$(".requests tr.detail") === detail, unfolded()]).toEqual([true, [[4, task(4)]]]);
    /* its time, on all the charts */
    page.click(button(page, ".requests", "Show this time above"));
    await world.pass(1);
    const { from, to } = page.hud.view.range!, { began } = stage.server;
    expect(from - began).toBeLessThan(job.from);
    expect(to - began).toBeGreaterThan(job.to);
    expect(to - from).toBeLessThan((job.to - job.from) * 1.5);
    page.press("Escape");
    await world.pass(1);
    page.click(rows()[4]!);
    expect(unfolded()).toEqual([]);

    rows()[1]!.focus();
    page.press("Enter");
    await world.pass(1);
    expect(unfolded()).toEqual([[1, task(1)]]);
    page.press("ArrowDown");
    expect(focused()).toBe(2);
    page.press(" ");
    await world.pass(1);
    expect(unfolded()).toEqual([[2, task(2)]]);
    page.press("ArrowUp");
    page.press("ArrowUp");
    expect(focused()).toBe(0);
    page.press("ArrowDown");
    page.press("ArrowDown");
    page.press("Enter");
    expect(unfolded()).toEqual([]);
    /* the keys were meant for the table: Space has not paused the page, Enter has not pinned anything */
    expect([page.hud.state.paused, page.$$(".bar .chip:not([hidden])").length]).toEqual([false, 0]);
  });

  it("warns where something went wrong with a request, and nowhere else", async () => {
    const { world, stage, page, done } = await open({ context: 60_000 }), { server, computer } = stage, one = chat(stage, "one"), two = chat(stage, "two", 900, OTHER);
    /** The last request is stopped in the middle of its answer. */
    const stopped = async (who: Chat, error = "") => { const answer = who.say(3000, 500, 2); await stage.sleep(4); server.stop(server.jobs.at(-1)!, error); await answer; };
    await world.play(async () => {
      await one.work(6, 700, 300, 0.5);
      await stopped(one);
      /* somebody else takes the place of its text, and in ordinary memory it is not kept either */
      await two.say(300, 0, 2);
      server.forget();
      await one.say(400, 300, 3);
      computer.other = 55;
      await stage.sleep(25);
      await one.say(1000, 300, 5);
      computer.other = 0;
      /* together they do not fit into the context: the one that has come last has to wait */
      await Promise.all([one.say(1500, 300), stage.sleep(1).then(() => two.say(750, 29_000))]);
      await stopped(two, "failed to process image: invalid input batch");
    });
    await world.pass(6);
    const jobs = done(), [half, , again, slow] = jobs.slice(6), paused = jobs.find((j) => j.waited)!, broken = jobs.at(-1)!;
    const warnings = lines(page, ".requests").map(({ row, text }) => [text("Written"), ...[...row.querySelectorAll<HTMLElement>(".warn")].map((w) => w.title)]).filter((w) => w.length > 1);
    expect(warnings).toEqual([
      [whole(broken.gen), expect.stringMatching(/error of the server/)],
      [whole(paused.gen), expect.stringMatching(/ read again.*context was full/), expect.stringMatching(/^Includes a pause of .*context was full/)],
      [whole(slow!.gen), expect.stringMatching(new RegExp(`^${whole(rate(slow!))} instead of ~\\d+ tok/s: another program uses the GPU`))],
      [whole(again!.gen), expect.stringMatching(new RegExp(`^${whole(prompt(half!))} tokens were read again, .*pushed it out of the cache`))],
      [whole(half!.gen), expect.stringMatching(/by the client/)],
    ]);
    expect(seconds(/a pause of \S+/.exec(warnings[1]![2]!)![0])).toBeCloseTo(paused.waited / 1000, 0);
    const usual = jobs.slice(0, 6).map((j) => Math.round(rate(j))), said = Number(/~(\d+)/.exec(warnings[2]![1]!)![1]);
    expect([said >= Math.min(...usual), said <= Math.max(...usual)]).toEqual([true, true]);
    expect(lines(page, ".requests").filter((l) => l.text("Total").endsWith("stopped")).map((l) => l.text("Written"))).toEqual(written([broken, half!]));
    /* and in words where the request is unfolded */
    for (const [answer, why] of [warnings[2]!, warnings[3]!]) {
      page.click(lines(page, ".requests").find((l) => l.text("Written") === answer)!.row);
      await world.pass(1);
      expect(page.$$(".requests .note.warn").map((n) => n.textContent)).toEqual([expect.stringContaining(why!)]);
    }
  });

  it("does without the log, and says nothing about the hardware where nobody has asked for the sensors", async () => {
    const { world, stage, page, done } = await open({ silent: true }, { search: "?server=http://server" });
    await world.play(() => chat(stage, "one").work(3, 700, 900, 1.5));
    await world.pass(3);
    expect(lines(page, ".requests").map((l) => ["Written", "Prompt"].map(l.text))).toEqual(done().toReversed().map((j) => [whole(j.gen), whole(prompt(j))]));
    /* wherever that could stand: below a request and a task, in the days, the settings and the prices */
    for (const card of [".requests", ".tasks"]) page.click(lines(page, card)[0]!.row);
    page.click(button(page, ".days", "Prices"));
    await world.pass(1);
    expect(page.$$(".unfold .items").length).toBe(2);
    expect(document.body.textContent).not.toMatch(/Energy|\bWh\b|GPU|°C|Electricity/);
  });

  it("lights up in both tables what belongs to the line that somebody points at", async () => {
    const { world, page, done } = await open({}, undefined, async (stage) => {
      const main = chat(stage, "main");
      await main.work(2, 310, 700, 1);
      await agent(main, "agent").work(3, 420, 500, 1);
      await stage.sleep(10);
      await chat(stage, "guest", 900, OTHER).work(2, 530, 600, 1);
      for (const gen of [21, 22]) await stage.server.ask(null, words(900), gen);
    });
    page.click(lines(page, ".tasks")[1]!.row);
    const names = ["the guest", "the chat with its agent", "the chat", "the agent", "the short ones"], tasks = () => lines(page, ".tasks"), requests = () => lines(page, ".requests");
    /** The requests of somebody, the newest first. */
    const of = (name?: string) => written(done().filter((j) => j.who?.name === name).reverse());
    expect(column(page, ".tasks", "Task").at(-1)).toBe("2 short ones");
    const lit = () => [names.filter((_, k) => isLit(tasks()[k]!)), requests().filter(isLit).map((l) => l.text("Written"))];
    const at = async ({ row }: Line) => { page.point(row.lastElementChild!, "pointerover", 5, 5); await world.pass(1); return lit(); };
    /* the line itself is seen to be the one: only what else belongs to it is lit */
    expect(await at(tasks()[0]!)).toEqual([[], of("guest")]);
    expect(await at(tasks()[1]!)).toEqual([["the chat", "the agent"], [...of("agent"), ...of("main")]]);
    expect(await at(tasks()[2]!)).toEqual([["the chat with its agent"], of("main")]);
    expect(await at(tasks()[3]!)).toEqual([["the chat with its agent"], of("agent")]);
    expect(await at(tasks()[4]!)).toEqual([[], of()]);
    const newest = (name: string) => requests().find((l) => l.text("Written") === of(name)[0])!;
    expect(await at(newest("guest"))).toEqual([["the guest"], []]);
    expect(await at(newest("agent"))).toEqual([["the chat with its agent", "the agent"], []]);
    page.point(".requests tbody", "pointerleave", 0, 0);
    expect(lit()).toEqual([[], []]);
  });
});

describe("days and settings", () => {
  it("adds up every day of the calendar, and tells what it has cost", async () => {
    const { world, page, stage, done } = await open({}, undefined, async (stage) => {
      const morning = new Date(stage.clock.now), long = chat(stage, "long", 500, OTHER);
      for (const [day, hour, minute] of [[0, 16, 0], [0, 23, 57], [1, 0, 1], [1, 18, 0], [3, 16, 0]] as const) {
        await stage.sleep((new Date(morning.getFullYear(), morning.getMonth(), morning.getDate() + day, hour, minute).getTime() - stage.clock.now) / 1000);
        /* one day is much slower than the others, so the speed of all is not that of the middle one */
        stage.server.drag = day === 1 ? 0.4 : 1;
        /* some of it side by side: that time counts once */
        await Promise.all([long.work(2, 3000 + day * 500, 900, 5), stage.sleep(4).then(() => chat(stage, "beside", 100 * hour, AGENT).say(5000))]);
      }
    }), { began } = stage.server, days = () => lines(page, ".days");
    /* and some while the sensors are read */
    const last = chat(stage, "last", 500, OTHER);
    await world.play(() => last.work(3, 3000, 900));
    await world.pass(21);

    const date = (j: Job) => new Date(began + j.to), jobs = done(), dates = [...Map.groupBy(jobs, (j) => date(j).toDateString()).values()].reverse(), every = [jobs, ...dates];
    const name = (j: Job) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" }).format(date(j)).replace(",", "");
    expect(dates.map((own) => own.length)).toEqual([6, 6, 6]);
    expect(column(page, ".days", "Day")).toEqual(["30 days", "Today", name(dates[1]![0]!), name(dates[2]![0]!)]);
    expect(days().map((l) => ["Requests", "Tokens", "Written", "Read", "Cache", "tok/s each"].map(l.text))).toEqual(every.map((own) => { const t = totals(own); return [t.n, t.all, t.gen, t.read, t.cache, whole(rate(...own))]; }));
    every.forEach((own, i) => expect(Math.abs(seconds(days()[i]!.text("Time")) - together(own))).toBeLessThan(1));

    /* what it has cost: prices with a comma, as they are written in many countries */
    const fields = (label: string) => page.$$("dialog label").filter((n) => n.textContent === label).map((n) => n.querySelector("input")!);
    const tell = async (prices: Record<string, string>) => {
      page.click(button(page, ".days", "Prices"));
      for (const [label, value] of Object.entries(prices)) fields(label)[0]!.value = value;
      page.click(button(page, "dialog", "Save"));
      await world.pass(1);
    };
    const cloud = (own: Job[], cached: number) => money(sum(own, (j) => j.gen * 12.5 + j.read * 3 + j.cached * cached) / 1e6, "$");
    expect(heads(page, ".days")).not.toContain("Cloud");
    await tell({ "Price per kWh": "0,30", Input: "3", Output: "12,5" });
    /* no price of its own for what comes from the cache: it costs as much as the rest of the prompt */
    expect(column(page, ".days", "Cloud")).toEqual(every.map((own) => cloud(own, 3)));
    expect(lines(page, ".tasks")[0]!.cell("Tokens").querySelector("b")!.title).toContain(cloud(done(last), 3) + " in the cloud");
    const [, wh, cost] = /^([\d.]+) Wh, €([\d.]+)$/.exec(days()[1]!.text("Energy"))!.map(Number);
    expect(cost! / (wh! / 1000 * 0.3)).toBeCloseTo(1, 1);
    /* at work the card of the made-up computer takes about 450 W */
    expect(wh! / (450 * together(done(last)) / 3600)).toBeCloseTo(1, 0);
    page.click(button(page, ".days", "Prices"));
    expect(["Price per kWh", "Input", "Cached input", "Output"].map((label) => fields(label)[0]!.value)).toEqual(["0.3", "3", "", "12.5"]);
    page.click(button(page, "dialog", "Cancel"));
    for (const [said, price] of [["0", 0], ["0,3", 0.3]] as const) {
      await tell({ "Cached input": said });
      expect(column(page, ".days", "Cloud")).toEqual(every.map((own) => cloud(own, price)));
    }
    expect(["price", "cloud"].map((k) => JSON.parse(world.local.get("local-llama-hud-" + k)!) as unknown)).toEqual([{ v: 0.3, cur: "€" }, { in: 3, out: 12.5, cache: 0.3, cur: "$" }]);
    await tell({ "Price per kWh": "", Input: "", Output: "" });
    expect(heads(page, ".days")).not.toContain("Cloud");
    expect(days()[1]!.text("Energy")).toBe(`${wh} Wh`);

    /* a click shows that day alone, from midnight to midnight; and pointed at it lights up its requests */
    page.click(days()[2]!.row);
    await world.pass(1);
    const midnight = new Date(date(dates[1]![0]!)).setHours(0, 0, 0, 0);
    expect(page.hud.view.range).toMatchObject({ from: midnight, to: new Date(midnight).setDate(new Date(midnight).getDate() + 1) });
    expect(page.text(".requests header")).toContain("6 in selection");
    page.click('[data-period="604800"]');
    await world.pass(1);
    /* what is not from today has its date */
    const old = `${name(jobs[0]!).slice(4)} ${clock(began + jobs[0]!.from, false)}`;
    expect(column(page, ".requests", "Time").at(-1)).toBe(old);
    expect(column(page, ".tasks", "Task")).toContainEqual(expect.stringContaining(old + "–"));
    page.point(days()[1]!.row, "pointerover", 5, 5);
    await world.pass(1);
    expect(lines(page, ".requests").map(isLit)).toEqual(jobs.toReversed().map((j) => dates[0]!.includes(j)));
  });

  it("compares one start of the server with the one before", async () => {
    /* prices that were kept in this browser count at once, and what is broken counts as nothing */
    const store = { "local-llama-hud-price": "{", "local-llama-hud-cloud": '{"in":0,"out":10,"cache":null,"cur":"$"}' };
    const { world, page, stage } = await open({}, { store }), rows = () => lines(page, ".settings"), first = stage.server;
    const alone = (name: string) => chat(stage, name, 500, words(17_000)).work(4, 700, 600, 0.5);
    await world.play(async () => { await alone("before"); await stage.restart(5, { draft: 3, args: "-ctk q8_0" }); stage.computer.spill = 5; await alone("after"); });
    await world.pass(5);
    const runs: Server[] = [stage.server, first], change = () => rows()[0]!.cell("Change").firstElementChild!;
    expect(rows().map((l) => ["Requests", "tok/s alone"].map(l.text))).toEqual(runs.map(({ jobs }) => ["4", whole(rate(...jobs))]));
    rows().forEach((l, i) => { const { jobs } = runs[i]!; expect(Number(l.text("Reading").replace(",", "")) / (sum(jobs, (j) => j.read) / sum(jobs, (j) => j.turn - j.from) * 1000)).toBeCloseTo(1, 2); });
    expect(rows()[0]!.text("What changed")).toBe("draft max 2 → 3, + K cache q8_0");
    /* the memory of the graphics card is full now: that is much slower */
    expect([change().textContent, change().className]).toEqual([`${Math.round((rate(...runs[0]!.jobs) / rate(...runs[1]!.jobs) - 1) * 100)}%`, "bad"]);
    expect(rows()[1]!.text("Change")).toBe("—");
    expect(["Cloud", "Energy"].map(lines(page, ".days")[0]!.text)).toEqual([money(sum(runs.flatMap((s) => s.jobs), (j) => j.gen) / 1e5, "$"), expect.stringMatching(/Wh$/)]);

    page.click(rows()[0]!.cell("What changed").firstElementChild!);
    (page.$("dialog input") as HTMLInputElement).value = " after the update ";
    page.click(button(page, "dialog", "Save"));
    await world.pass(1);
    expect(rows()[0]!.text("What changed")).toBe("after the update draft max 2 → 3, + K cache q8_0");
    /* the time of each of them, and its requests */
    page.point(rows()[1]!.row, "pointerover", 5, 5);
    await world.pass(1);
    expect(lines(page, ".requests").map(isLit)).toEqual([false, false, false, false, true, true, true, true]);
    page.click(rows()[1]!.row);
    await world.pass(1);
    expect(page.hud.view.range!.from).toBeLessThan(first.began + first.jobs[0]!.from);
    expect(page.text(".requests header")).toContain("4 in selection");
    expect(column(page, ".requests", "Prompt")).toEqual(first.jobs.toReversed().map((j) => whole(prompt(j))));
  });
});

describe("suggestions", () => {
  it("come with a dot at the figure they are about, stay as they are left, and go for a month when they are not wanted", async () => {
    const { world, stage, page } = await open({ context: 40_000 }, SELDOM), one = chat(stage, "one"), hidden = "local-llama-hud-tips-hidden", box = () => page.$(".advice details") as HTMLDetailsElement;
    /** What is suggested, and at which figures there is a dot. */
    const said = ({ $, $$ }: Shown) => [$(".advice").hidden, $$(".advice summary").map((n) => n.textContent), $$(".tip-dot:not([hidden])").map((n) => n.closest(".kpi")!.querySelector("h3")!.textContent)];
    expect(said(page)).toEqual([true, [], []]);
    /* an answer that comes to the end of the context; what is to be suggested is looked at once a minute */
    await world.play(async () => { await one.say(300, 0, 1); await one.say(9000, 20_000, 2); });
    await world.pass(65);
    expect(said(page)).toEqual([false, ["The context ran full1× in 7 days"], ["Context"]]);
    expect(page.text(".advice p")).toContain("40,000 tokens");
    /* a single one is open at once, but only at first */
    expect(box().open).toBe(true);
    page.click(".advice summary");
    await world.play(() => one.say(100, 900, 2));
    await world.pass(65);
    expect(said(page)).toEqual([false, ["The context ran full2× in 7 days"], ["Context"]]);
    expect(box().open).toBe(false);
    page.click(".tip-dot:not([hidden])");
    expect(box().open).toBe(true);
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([box()]);

    page.click(button(page, ".advice", "Hide for 30 days"));
    await world.pass(1);
    expect(said(page)).toEqual([true, [], []]);
    expect((JSON.parse(world.local.get(hidden)!) as Record<string, number>)["ctx_full"]! - world.now).toBeCloseTo(30 * 86_400_000, -4);
    /* not on the next day either; but when the month is over */
    for (const [until, there] of [[world.now + 86_400_000, false], [world.now - 1, true]] as const) {
      leave();
      world.local.set(hidden, JSON.stringify({ ctx_full: until }));
      const later = await show(world, SELDOM);
      await world.pass(6);
      expect(said(later)).toEqual(there ? [false, [expect.any(String)], ["Context"]] : [true, [], []]);
    }
  });
});

describe("the server", () => {
  /** A box scrolls no further than its content goes, and tells of it a moment later. The made-up browser lays nothing out and knows nothing of that. */
  function scrolls(world: World, box: HTMLElement, content: HTMLElement): void {
    let top = 0;
    const most = () => Math.max(0, content.offsetHeight - box.clientHeight);
    Object.defineProperty(content, "offsetHeight", { get: () => parseFloat(content.style.height) || 0 });
    Object.defineProperty(box, "scrollTop", {
      get: () => (top = Math.min(top, most())),
      set: (v: number) => { const to = Math.max(0, Math.min(v, most())); if (to !== top) { top = to; world.later(16, () => box.dispatchEvent(new Event("scroll"))); } },
    });
  }
  /** What its log says, without the times. */
  const log = ({ server }: Stage) => server.answer("/server.log", "GET").body.split("\r\n").filter(Boolean).map((s) => s.replace(/^\S+ . /, "").replace(/\s+/g, " ").trim());

  it("has a log that is shown line by line: it follows the end, finds words, and keeps the warnings apart", async () => {
    const { world, stage, page } = await open(), one = chat(stage, "one"), list = page.$(".log-lines"), search = page.$(".log input") as HTMLInputElement;
    /** The lines that are in the page, each with its place in the whole. */
    const seen = () => page.$$(".log-line").map((n) => [parseInt(n.style.top) / 17, n.lastElementChild!.textContent] as const), texts = () => seen().map(([, s]) => s);
    /** Every line is where it belongs, and the last one is there too. */
    const atEnd = () => { const full = log(stage); expect(seen()).toEqual(seen().map(([k]) => [k, full[k]])); expect(texts().at(-1)).toBe(full.at(-1)); };
    scrolls(world, list, page.$(".log-inner"));
    expect(page.text(".log summary")).toContain("no warnings");
    page.click(".log summary");
    await world.pass(1);
    expect(texts()).toEqual(log(stage));
    await world.play(() => one.work(12, 200, 500));
    await world.pass(2);
    /* however long it is, only what can be seen is in the page, and a little more */
    expect([log(stage).length > 80, seen().length < 45]).toEqual([true, true]);
    atEnd();
    /* somebody reads further up: there it stays, whatever comes */
    list.scrollTop = 0;
    await world.play(() => one.work(2, 200, 500));
    await world.pass(2);
    expect([list.scrollTop, seen()[0], seen().length < 45]).toEqual([0, [0, log(stage)[0]], true]);
    list.scrollTop = 1e6;
    await world.pass(1);
    await world.play(() => one.work(2, 200, 500));
    await world.pass(2);
    atEnd();

    /* of a long answer only the latest word stands there, and none when it is over */
    const soFar = (s: string) => s.includes("| n_gen = "), long = one.say(1800, 200);
    await world.pass(5);
    expect(texts().filter(soFar)).toEqual(log(stage).filter(soFar).slice(-1));
    await world.pass(6);
    await long;
    expect([texts().filter(soFar), texts().at(-1)]).toEqual([[], log(stage).at(-1)]);
    /* the same warning three times is one line that counts */
    const warning = "srv middleware_va: unauthorized: Invalid API Key ×3", find = async (s: string) => { search.value = s; search.dispatchEvent(new Event("input")); await world.pass(1); };
    let last = 0;
    await world.play(async () => { for (let k = 0; k < 3; k++) { stage.server.say("W srv  middleware_va: unauthorized: Invalid API Key"); last = world.now; await stage.sleep(1); } });
    await world.pass(6);
    expect(page.text(".log-last").replace(/^\d\d:\d\d:\d\d {2}/, "")).toBe(warning);
    await find(" Prompt EVAL ");
    expect(texts()).toEqual(log(stage).filter((s) => s.includes("prompt eval")).slice(-texts().length));
    await find("api key");
    expect(texts()).toEqual([warning]);
    await find("");
    expect([texts().at(-1), seen().length > 20]).toEqual([warning, true]);
    page.click(button(page, ".log-tools", "Warnings"));
    await world.pass(1);
    expect(texts()).toEqual([warning]);
    expect(page.$$(".log-tools button").map((n) => n.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
    /* its moment on the charts, and after a click a minute with it */
    page.point(".log-line", "pointerenter", 5, 5);
    expect(Math.abs(page.hud.hover.t! - last)).toBeLessThan(700);
    page.point(".log-line", "pointerleave", 5, 5);
    expect(page.hud.hover.t).toBe(null);
    page.click(".log-line button");
    await world.pass(1);
    const { from, to } = page.hud.view.range!;
    expect([from < last - 1000, to > last, to - from]).toEqual([true, true, 60_000]);
    /* a new start is told among the warnings too */
    await world.play(() => stage.restart(5));
    await world.pass(6);
    expect(texts()).toEqual([warning, "The server was started again"]);
    /* it is open the next time as well */
    leave();
    const later = await show(world);
    await world.pass(3);
    expect((later.$(".log") as HTMLDetailsElement).open).toBe(true);
    expect(later.told.at(-1)).toMatchObject({ type: "view", view: { log: true } });
  });

  it("is described with the settings of its start but never with its key, and its history goes only when that is confirmed", async () => {
    const { world, stage, page, done } = await open({ key: "a-secret", slots: 3 }, { hash: "#key=a-secret" }, (stage) => chat(stage, "one").work(3, 400, 700, 1));
    /* the totals come a moment after the rest */
    await world.pass(2);
    expect(["Model", "Context", "context", "slots", "ubatch", "kv unified"].map((k) => item(page, ".about", k))).toEqual(["made-up", "409,600", "409600", "3", "512", "on"]);
    expect(page.text(".about summary")).toContain("410k context, 3 slots, running since");
    expect(document.documentElement.outerHTML).not.toContain("a-secret");

    const kept = () => [".tasks", ".days"].map((card) => lines(page, card).map((l) => ["Requests", "Tokens"].map(l.text))), before = kept(), stored = () => world.stores.get("requests")!.size;
    const ask = () => page.click(button(page, ".about", "Delete the history of this server"));
    expect([before[0]![0]![0], stored()]).toEqual(["3", 3]);
    /* not with Cancel, Esc or a click beside the question */
    for (const no of [() => page.click(button(page, "dialog", "Cancel")), () => page.press("Escape"), () => page.point("dialog", "pointerdown", 1, 1)]) {
      ask();
      expect(page.$$("dialog[open]").length).toBe(1);
      no();
      await world.pass(1);
      expect([page.$$("dialog").length, lines(page, ".requests").length, stored()]).toEqual([0, 3, 3]);
    }
    ask();
    page.click(button(page, "dialog", "Delete"));
    await world.pass(1);
    expect(page.text(".requests tbody")).toBe("No finished requests in this period");
    expect([kept(), stored()]).toEqual([before, 0]);
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    expect(page.text(".tasks .unfold")).toContain("no longer stored");
    /* and it goes on from here */
    await world.play(() => chat(stage, "two", 900, OTHER).say(500));
    await world.pass(3);
    expect(column(page, ".requests", "Written")).toEqual(written(done().slice(-1)));
  });
});

describe("what the page is made of", () => {
  it("cards lie within the window beside what they belong to, and a second click puts them away", async () => {
    const { world, page } = await open(), { pop } = await import("../src/ui/pop.ts");
    const place = (card: HTMLElement) => { const [x, y] = [parseFloat(card.style.left), parseFloat(card.style.top)]; return { x, y, right: x + card.offsetWidth, bottom: y + card.offsetHeight }; };
    for (const x of [0, 500, innerWidth - 1]) for (const y of [0, 200, 420, innerHeight - 1]) {
      const { box, close } = pop({ x, y }, "test", "A card", ["text"]), p = place(box);
      expect([p.x > 0, p.y > 0, p.right < innerWidth, p.bottom < innerHeight, p.y > y || p.bottom < y], `${x}, ${y}`).toEqual([true, true, true, true, true]);
      close();
      await world.pass(1);
      expect(box.isConnected).toBe(false);
    }
    /* what lies outside an open dialog cannot be used */
    const dialog = document.createElement("dialog");
    document.body.append(dialog);
    dialog.showModal();
    expect(pop({ x: 5, y: 5 }, "test", "A card", []).box.parentElement).toBe(dialog);
    dialog.remove();

    /* a click on the chart pins a moment, and then there is a button for all pins at the right end of the bar */
    for (const type of ["pointermove", "pointerdown", "pointerup"]) page.point(".stage-window", type, 500, 60);
    const chip = page.$$(".bar .chip:not([hidden])")[0]!, cards = async () => { page.click(chip); await world.pass(1); return page.$$(".pop").length; };
    chip.getBoundingClientRect = () => new DOMRect(innerWidth - 70, innerHeight - 26, 60, 22);
    expect(await cards()).toBe(1);
    const p = place(page.$(".pop.pins"));
    expect([p.x > 0, p.right < innerWidth, p.bottom <= innerHeight - 26]).toEqual([true, true, true]);
    expect(await cards()).toBe(0);
    expect(await cards()).toBe(1);
  });

  it("a list keeps every line that is still the same, in whatever order they come", async () => {
    const { h, keyed } = await import("../src/ui/dom.ts"), chance = new Chance(3), box = h("div");
    let before = new Map<string, { sign: string; node: Element }>();
    for (let round = 0; round < 150; round++) {
      const list = "abcdefg".split("").filter(() => chance.next() < 0.6).map((key) => ({ key, sign: String(chance.whole(1, 3)), at: chance.next() })).sort((a, b) => a.at - b.at);
      keyed(box, list, (x) => x.key, (x) => x.sign, (x) => h("p", null, x.key + x.sign));
      const nodes = [...box.children];
      expect(nodes.map((n) => n.textContent)).toEqual(list.map((x) => x.key + x.sign));
      /* the same element as long as nothing about it has changed, and only then */
      expect(nodes.map((n, i) => n === before.get(list[i]!.key)?.node)).toEqual(list.map((x) => x.sign === before.get(x.key)?.sign));
      before = new Map(list.map((x, i) => [x.key, { sign: x.sign, node: nodes[i]! }]));
    }
    /* a new one at the top and an old one that falls off at the end: nothing in between is touched, so what somebody has marked there stays marked */
    const put = (keys: string) => keyed(box, keys.split(""), (k) => k, () => "", (k) => h("p", null, k)), watch = new MutationObserver(() => {});
    put("cba");
    watch.observe(box, { childList: true });
    put("dcb");
    expect(watch.takeRecords().flatMap((r) => [...[...r.addedNodes].map((n) => "+" + n.textContent), ...[...r.removedNodes].map((n) => "-" + n.textContent)]).sort()).toEqual(["+d", "-a"]);
  });

  it("a text is written only when it has changed, and whoever stops listening keeps nobody else from hearing", async () => {
    const { h, setText, Signal } = await import("../src/ui/dom.ts"), node = h("p", null, "12"), text = node.firstChild, watch = new MutationObserver(() => {});
    watch.observe(node, { childList: true, characterData: true, subtree: true });
    setText(node, "12");
    expect(watch.takeRecords()).toEqual([]);
    setText(node, "13");
    expect([node.textContent, node.firstChild === text]).toEqual(["13", true]);
    node.append(h("b", null, "more"));
    setText(node, "14");
    expect(node.innerHTML).toBe("14");
    setText(node, "");
    expect(node.textContent).toBe("");

    const signal = new Signal<number>(), heard: string[] = [], off = signal.on((v) => { heard.push("a" + v); off(); });
    signal.on((v) => heard.push("b" + v));
    signal.tell(1);
    signal.tell(2);
    expect(heard).toEqual(["a1", "b1", "b2"]);
  });

  it("copies a text the old way where the browser does not allow the new one, and says whether it could", async () => {
    const { copy } = await import("../src/ui/dom.ts"), clip: string[] = [], areas = () => [...document.querySelectorAll("textarea")], before = areas().length;
    vi.stubGlobal("navigator", { clipboard: { writeText: async (s: string) => { clip.push(s); } } });
    expect(await copy("one\ttwo")).toBe(true);
    vi.stubGlobal("navigator", {});
    expect(await copy("three")).toBe(false);
    /* what is marked on the page is what an old browser copies */
    Object.assign(document, { execCommand: () => { const a = areas().at(-1)!; clip.push(a.value.slice(a.selectionStart, a.selectionEnd)); return true; } });
    expect(await copy("four")).toBe(true);
    Object.assign(document, { execCommand: undefined });
    expect([clip, areas().length]).toEqual([["one\ttwo", "four"], before]);
  });
});

describe("mistakes that were made once", () => {
  it("a click on the name of an agent that has not finished a request yet does not empty the table", async () => {
    const { world, stage, page } = await open(), main = chat(stage, "main");
    await world.play(async () => { await main.say(400, 0, 1); await main.say(300, 700, 0.2); });
    void agent(main, "a").say(6000);
    await world.pass(6);
    const name = page.$$(".lane-name").find((n) => n.textContent === "Agent 1")!, before = lines(page, ".requests").length;
    page.click(name);
    await world.pass(1);
    expect([page.hud.view.only, lines(page, ".requests").length, before]).toEqual([null, 2, 2]);
  });
  it("what is open below a chat can be closed also when the chat has started an agent meanwhile", async () => {
    const { world, stage, page } = await open(), main = chat(stage, "main");
    await world.play(() => main.say(400, 0, 1));
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    expect(page.$$(".tasks tr.detail").length).toBe(1);
    await world.play(async () => { await main.say(300, 700, 0.2); await agent(main, "a").work(2, 300, 900); });
    await world.pass(2);
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    expect([page.$$(".tasks tr.detail").length, lines(page, ".tasks").length]).toEqual([0, 1]);
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    expect([page.$$(".tasks tr.detail").length, lines(page, ".tasks").length]).toEqual([0, 3]);
  });
  it("after midnight yesterday is not today any more, though nothing happens", async () => {
    const { world, page } = await open({}, SELDOM, async (stage) => { const { clock: c } = stage; await stage.sleep((new Date(c.now).setHours(23, 40, 0, 0) - c.now) / 1000); await chat(stage, "main").work(2, 300, 500); });
    page.click("[data-period='43200']");
    await world.pass(6);
    const says = () => [column(page, ".requests", "Time")[0]!, page.$$(".settings tbody tr")[0]!.children[0]!.textContent].map((s) => /^\d\d:\d\d/.test(s));
    expect(says()).toEqual([true, true]);
    await world.pass(3600);
    expect(new Date(world.now).getHours()).toBe(0);
    expect(says()).toEqual([false, false]);
  });
  it("with the keyboard a card opens at its button, and the next button opens the next card", async () => {
    const { world, page } = await open({}, undefined, async (stage) => { const main = chat(stage, "main"); for (const [k, more] of [600, 700, 9500, 800, 8800, 900].entries()) await main.say(500 + 100 * k, more, 1); });
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    const [first, second] = page.$$(".tasks .items button.more"), cards: string[] = [];
    for (const b of [first!, second!]) { page.enter(b); await world.pass(1); cards.push(page.$$(".pop.inspect").map(() => item(page, ".pop.inspect", "Task")).join()); }
    expect([cards.every((c) => /^#\d+ /.test(c)), new Set(cards).size]).toEqual([true, 2]);
    /* the same one once more closes it */
    page.enter(second!);
    await world.pass(1);
    expect(page.$$(".pop.inspect").length).toBe(0);
  });
  it("two buttons that say the same open two cards", async () => {
    const { world, page } = await open({}, undefined, async (stage) => { const main = chat(stage, "main"); for (const more of [600, 700, 9500, 800, 9500, 900]) await main.say(500, more, 1); });
    page.click(lines(page, ".tasks")[0]!.row);
    await world.pass(1);
    const [first, second] = page.$$(".tasks .items button.more"), cards: string[] = [];
    expect(first!.textContent).toBe(second!.textContent);
    for (const b of [first!, second!]) { page.enter(b); await world.pass(1); cards.push(page.$$(".pop.inspect").map(() => item(page, ".pop.inspect", "Task")).join()); }
    expect([cards.every((c) => /^#\d+ /.test(c)), new Set(cards).size]).toEqual([true, 2]);
  });
  it("after midnight a task with a fixed state, an event and a pin have their day too", async () => {
    let late = 0;
    const { world, stage, page } = await open({ context: 60_000 }, SELDOM, async (s) => { const { clock: c } = s; await s.sleep((new Date(c.now).setHours(23, 40, 0, 0) - c.now) / 1000); await chat(s, "main").say(300, 44_000); late = c.now; });
    stage.server.say("W srv  middleware_va: unauthorized: Invalid API Key");
    await world.pass(12);
    page.click("[data-period='900']");
    await world.pass(6);
    page.press("ArrowLeft");
    page.press("Enter");
    await world.pass(1);
    const says = async (): Promise<boolean[]> => {
      const told = [lines(page, ".tasks")[0]!.text("Task")];
      for (const [chip, list] of [[".chip:has(.icon-bell), .bar .chips button", ".pop.events time"], [".chip:has(.many):not([hidden])", ".pop.pins b"]] as const) {
        page.click(page.$$(".bar .chips button").find((b) => !b.hidden && (list.includes("events") ? /new|Events/.test(b.textContent) : /^\d$/.test(b.textContent.trim()))) ?? chip);
        await world.pass(1);
        told.push(page.text(list));
        page.press("Escape");
        await world.pass(1);
      }
      return told.map((t) => /^\d\d:\d\d/.test(t.trim()));
    };
    expect(new Date(late).getHours()).toBe(23);
    expect(await says()).toEqual([true, true, true]);
    await world.pass(3600);
    expect(await says()).toEqual([false, false, false]);
  });
  it("who is at a row with the keyboard goes with it when it moves up", async () => {
    const { keyed, h } = await import("../src/ui/dom.ts"), box = h("div"), fill = (list: string[]) => { keyed(box, list, (x) => x[0]!, (x) => x, (x) => h("button", null, x)); };
    document.body.append(box);
    fill(["a1", "b1", "c1"]);
    (box.children[1] as HTMLElement).focus();
    fill(["b2", "a1", "c1"]);
    expect([document.activeElement!.textContent, box.textContent]).toEqual(["b2", "b2a1c1"]);
  });
  it("another price is in the note of every task at once", async () => {
    const { world, page } = await open({}, { store: { "local-llama-hud-cloud": JSON.stringify({ in: 1, out: 0, cache: null, cur: "$" }) } }, async (stage) => { await chat(stage, "main").work(3, 900, 700); });
    const note = () => lines(page, ".tasks")[0]!.cell("Tokens").firstElementChild!.getAttribute("title")!, before = note();
    page.click(button(page, ".days", "Prices"));
    const field = page.$$("dialog.ask label").find((n) => n.textContent.startsWith("Output"))!.querySelector("input")!;
    field.value = "100";
    page.$("dialog.ask form").dispatchEvent(new Event("submit", { cancelable: true }));
    await world.pass(1);
    expect([before.includes("$"), note() === before]).toEqual([true, false]);
  });
  it("lines of the log get their time as soon as the start of the server is known", async () => {
    const world = new World(), stage = new Stage(world), others = stage.answer.bind(stage);
    /* there is no start file beside this log */
    stage.answer = (path, ...more) => (path.endsWith("start.txt") ? { status: 404, body: "", headers: {} } : others(path, ...more));
    world.server = stage;
    const page = await show(world, { search: "?server=http://server" });
    await world.pass(3);
    page.$("details.log").setAttribute("open", "");
    page.$("details.log").dispatchEvent(new Event("toggle"));
    await world.pass(2);
    await world.play(() => chat(stage, "main").work(3, 500, 700, 2));
    await world.pass(3);
    const times = page.$$(".log-lines [data-key] button, .log-lines [data-key] .t").map((n) => n.textContent.trim()).filter(Boolean);
    expect(times.length).toBeGreaterThan(5);
    expect(times.filter((t) => t.startsWith("+"))).toEqual([]);
  });
  it("what two chats have written between two looks is not put down to one of them", async () => {
    const { world, stage, page } = await open({ silent: true }, SELDOM), one = chat(stage, "one"), two = chat(stage, "two", 700, OTHER);
    await world.pass(6);
    await world.play(() => Promise.all([one.say(300), two.say(310)]));
    await world.pass(11);
    expect(column(page, ".requests", "Sent by")).toEqual(["2 together"]);
    expect(page.text(".requests header")).toContain("2 in 5m");
  });
  it("'repeating?' is said for some minutes only", async () => {
    const { world, stage, page } = await open({}, SELDOM), main = chat(stage, "main"), status = () => lines(page, ".tasks")[0]!.text("Status");
    await world.play(async () => { for (let k = 0; k < 12; k++) await main.say(400, 60, 1); });
    await world.pass(11);
    expect(status()).toBe("repeating?");
    await world.pass(12 * 60);
    expect(status()).toMatch(/^1\dm ago$/);
  });
  it("a line that goes from the top of a list moves none of the others, and what is open is as wide as the table", async () => {
    const { keyed } = await import("../src/ui/dom.ts"), box = document.createElement("div"), fill = (from: number) => { keyed(box, Array.from({ length: 40 }, (_, i) => i + from), String, String, (x) => Object.assign(document.createElement("p"), { textContent: String(x) })); };
    fill(0);
    const own = [...box.children], moved = vi.spyOn(box, "insertBefore");
    fill(1);
    expect([moved.mock.calls.length, [...box.children].slice(0, 39).every((n, i) => n === own[i + 1])]).toEqual([1, true]);

    const { world, stage, page } = await open(), main = chat(stage, "main");
    await world.play(() => main.say(400, 0, 1));
    page.click(lines(page, ".requests")[0]!.row);
    await world.pass(1);
    const wide = () => page.$(".requests tr.detail > td").getAttribute("colspan") === String(heads(page, ".requests").length), before = heads(page, ".requests").length;
    await world.play(async () => { await main.say(300, 700, 0.2); await agent(main, "a").say(500); });
    await world.pass(2);
    expect([heads(page, ".requests").length, wide()]).toEqual([before + 1, true]);
  });
});
