// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { between, clock } from "../src/shared/format.ts";
import { markdown } from "../src/ui/markdown.ts";
import { Chat, Server, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, drawn, show, type Shown } from "./page.ts";
import { type Answering, World } from "./world.ts";

/* Mistakes of the page that were made once, each with the story that has shown it: all of these were red before their repair. AUDIT.md tells of them. */

const trouble = vi.spyOn(console, "error"), back: (() => void)[] = [];
afterEach(() => { vi.unstubAllGlobals(); for (const f of back.splice(0)) f(); expect(trouble.mock.calls.splice(0)).toEqual([]); });

const PLAIN = "?server=http://server", SENSORS = PLAIN + "&monitor=http://monitor";
async function open<S extends Answering>(make: (world: World) => S, address: Address = {}, before?: (server: S, world: World) => Promise<unknown>): Promise<{ world: World; server: S; page: Shown }> {
  const world = new World(), server = make(world);
  world.server = server;
  if (before) await world.play(() => before(server, world), 1e10);
  const page = await show(world, { search: PLAIN, ...address });
  await world.pass(3);
  return { world, server, page };
}
const text = (n: Element | null | undefined): string => n?.textContent ?? "";
const tile = (page: Shown, name: string): HTMLElement => page.$$(".kpi").find((k) => text(k.querySelector("h3")) === name)!;

describe("what the page says", () => {
  it("a request that is paused before it has read anything is paused, and its text is not in the context", async () => {
    const { world, server, page } = await open((w) => new Server(w)), chat = new Chat(server, "chat", words(9000));
    await world.play(() => chat.say(300));
    void new Chat(server, "another", words(3000)).say(8000);
    await world.pass(1);
    void chat.say(500, 3000);
    const paused = server.jobs[2]!;
    server.pause(paused);
    await world.pass(5);
    expect(paused.cached).toBeGreaterThan(9000);
    expect([page.$$(".lane-row").map((r) => r.dataset["state"] ?? "").sort((p, q) => p.localeCompare(q)), page.$$(".slot-cells > i")[paused.slot.id]!.dataset["state"]]).toEqual([["gen", "hold"], "hold"]);
    expect(Math.abs(Number(page.text(".ctx-now b").replace("k", "")) * 1000 - server.held())).toBeLessThan(400);
  });
  it("a prompt that is paused in the middle has no 'moment left'", async () => {
    const { world, server, page } = await open((w) => new Server(w));
    void new Chat(server, "one", words(3000)).say(8000);
    await world.pass(1);
    void new Chat(server, "two", words(90_000)).say(500);
    await world.pass(9);
    expect(page.text(".now-sub span")).toMatch(/left/);
    server.pause(server.jobs[1]!);
    await world.pass(12);
    expect(page.$$(".lane-row").map((r) => r.dataset["state"])).toContain("hold");
    expect(page.text(".now-sub span")).toBe("2 of 4 slots");
  });
  it("a model that has just answered is not asleep", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w, { sleeps: 3600 }), { search: SENSORS });
    stage.server.asleep = true;
    await world.pass(21);
    expect(page.text(".now-state")).toBe("Asleep");
    await world.play(() => new Chat(stage.server, "chat", words(5000)).say(400));
    await world.pass(2);
    expect(stage.server.asleep).toBe(false);
    expect(page.text(".now-state")).toBe("Idle");
  });
  it("without the key nobody knows what the graphics card is busy with, nor how fast it is", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w, { key: "x" }), { search: SENSORS });
    void new Chat(stage.server, "chat", words(9000)).say(6000);
    await world.pass(20);
    expect(stage.server.busy.writes).toBe(1);
    expect([page.text(".now-sub span"), page.text(".now-speed.gen b")]).toEqual(["", "—"]);
  });
  it("'Show it' on the card of a finished run shows that run, also when the next one goes on already", async () => {
    const { world, server, page } = await open((w) => new Server(w)), chat = new Chat(server, "chat", words(9000));
    await world.play(() => chat.say(13_000));
    await world.pass(17);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await world.pass(150);
    void chat.say(20_000, 900);
    await world.pass(30);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    await world.pass(2);
    expect(page.text(".note-card h3")).toBe("Run finished");
    page.click(".note-card .ghost");
    await world.pass(2);
    const { from, to } = page.hud.state.frame!, [first] = server.jobs;
    expect([clock(from).slice(0, 5), clock(to).slice(0, 5)]).toEqual([clock(server.began + first!.from).slice(0, 5), clock(server.began + first!.to).slice(0, 5)]);
  });
  it("on the day on which the clocks go back, yesterday is not today once more", async () => {
    const zone = process.env["TZ"];
    process.env["TZ"] = "America/New_York";
    try {
      const { world, page } = await open((w) => { w.now = new Date(2026, 9, 31, 12).getTime(); return new Server(w); }, {}, async (s, w) => {
        const until = (d: number, h: number, m: number) => w.sleep((new Date(2026, 10, d, h, m).getTime() - w.now) / 1000);
        await new Chat(s, "saturday", words(3000)).say(1000);
        await until(1, 20, 0);
        await new Chat(s, "sunday", words(5000)).say(1000);
        await until(1, 23, 20);
      });
      await world.pass(5);
      expect([...tile(page, "All time").querySelectorAll<HTMLElement>(".columns > div")].slice(-3).map((n) => n.title)).toEqual(["30 Oct: 0 tokens", "31 Oct: 4.5k tokens", "Today: 6.5k tokens"]);
    } finally { if (zone === undefined) delete process.env["TZ"]; else process.env["TZ"] = zone; }
  });
  it("'since' is the day of the first request that is counted", async () => {
    const { world, page } = await open((w) => new Server(w), {}, async (s, w) => { await new Chat(s, "old", words(9000)).say(500); await w.sleep(3 * 86_400); await new Chat(s, "new", words(3000)).say(500); }), day = new Date(new World().now).getDate();
    await world.pass(2);
    expect([text(tile(page, "All time").querySelector(".value")), text(tile(page, "All time").querySelector(".aside"))]).toEqual(["14,000", `since ${day} Jan`]);
  });
  it("after a new start nothing is in the context any more", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS });
    await world.play(async () => { await new Chat(stage.server, "chat", words(9000)).work(2, 500, 700); await stage.restart(6); });
    await world.pass(60);
    expect(stage.server.held()).toBe(0);
    expect([page.text(".ctx-now b"), text(tile(page, "Context").querySelector(".value b"))]).toEqual(["—", "—"]);
  });
  it("a minute in which the server was closed after some seconds is no minute without work", async () => {
    const { server: stage, world, page } = await open((w) => new Stage(w), {}, async (s) => { await new Chat(s.server, "chat", words(9000)).work(4, 900, 500, 1); await s.restart(100); await new Chat(s.server, "next", words(5000)).work(2, 900, 500, 1); });
    await world.pass(2);
    /* on for 21 seconds, closed for 100, then on again; at work for 26 seconds of these 45 */
    const [, on] = /of the (\S+) in which the server was on/.exec(page.$$(".stage .figure").at(-1)!.title)!;
    expect([on, stage.server.jobs.length]).toEqual([expect.stringMatching(/^4\ds$/), 2]);
  });
  it("a server that still loads its model is not idle", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS });
    await world.play(() => new Chat(stage.server, "chat", words(9000)).work(2, 500, 700));
    void stage.restart(6, { loads: 60_000 });
    await world.pass(30);
    expect(stage.server.answer("/health", "GET").body).toMatch("Loading model");
    expect(page.text(".now-state")).toBe("Loading model");
  });
});

/* ── the chat, the small window and the sensors ── */
const passing = (world: World) => (seconds: number): Promise<void> => world.play(() => world.sleep(seconds));
const event = (x: object): string => `data: ${JSON.stringify(x)}\n\n`, piece = (content: string): string => event({ choices: [{ index: 0, delta: { content } }] });
const html = (text: string): string => { const box = document.createElement("div"); box.append(...markdown(text)); return box.innerHTML.replace(/ (target|rel)="[^"]*"/g, ""); };

async function talk(answer: (write: (text: string) => void, n: number, world: World) => Promise<void>) {
  const world = new World(), asked: { messages: { role: string }[]; temperature?: number }[] = [], others = fetch;
  world.server = new Stage(world);
  vi.stubGlobal("fetch", (url: string, o: RequestInit = {}) => {
    if (!url.endsWith("/chat/completions")) return others(url, o);
    const n = asked.push(JSON.parse(String(o.body)) as (typeof asked)[number]) - 1;
    return new Promise((ok) => world.later(20, () => ok({ ok: true, status: 200, body: new ReadableStream<Uint8Array>({ start(c) { void answer((x) => c.enqueue(new TextEncoder().encode(x)), n, world).then(() => c.close()); } }) })));
  });
  const page = await show(world, { search: "?server=http://server" }), pass = passing(world), input = page.$(".chat-input textarea") as HTMLTextAreaElement;
  await pass(1);
  return { world, page, pass, asked, say: async (text: string, seconds = 2) => { input.focus(); input.value = text; page.press("Enter"); await pass(seconds); } };
}
class Floating extends EventTarget { readonly document = document.implementation.createHTMLDocument(""); readonly devicePixelRatio = 1; }

describe("what is said of now", () => {
  const TILE = "Context", figure = (page: Shown, name: string): string => page.$$("dialog.large .figure").filter((n) => !n.hidden).map((n) => [...n.children].map((q) => q.textContent).join(" ")).find((s) => s.startsWith(name)) ?? "";
  it("is of now over a day too, though a new picture comes only twice a minute then", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS }, (s) => new Chat(s.server, "before", words(9000)).work(3, 400, 300, 1));
    page.click("[data-period='86400']");
    await world.pass(1);
    page.click(".stage .strip-end button.plain");
    await world.pass(35);
    void new Chat(stage.server, "one", words(150_000)).say(6000);
    const off: number[] = [], thousand = (s: string): number => (s.endsWith("k") ? Number(s.slice(0, -1)) * 1000 : Number(s.replace(",", "")));
    for (let k = 0; k < 8; k++) { await world.pass(3); for (const s of [page.text(".ctx-now b"), text(tile(page, TILE).querySelector(".value b"))]) off.push(Math.abs(thousand(s) - stage.server.held())); }
    /* a second's reading at the most */
    expect(Math.max(...off)).toBeLessThan(9000);
    await world.pass(6);
    expect(figure(page, "Now")).toBe(`Now ${page.text(".now-speed.gen b")} tok/s`);
    const pick = page.$("dialog.large select.title") as HTMLSelectElement;
    pick.value = "hw_gpu_power";
    pick.dispatchEvent(new Event("change", { bubbles: true }));
    await world.pass(4);
    expect(figure(page, "Now")).toBe(`Now ${Math.round(page.hud.state.hardware!.reading!.gpuPower!)} W`);
  });
  it("everything that comes with one look at the server is drawn in one picture", async () => {
    const { world, server, page } = await open((w) => new Server(w)), { env } = page.tab, { send } = env, picture = window.requestAnimationFrame;
    /* a real engine needs a moment between the charts and what the slots do, and the browser would have time for a picture in there */
    env.send = (m, arrays) => { if (m.type === "live") world.later(25, () => { send(m, arrays); }); else send(m, arrays); };
    void new Chat(server, "one", words(3000)).say(6000);
    await world.pass(5);
    let pictures = 0;
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => { pictures++; return picture(f); });
    await world.pass(10);
    /* it looks twice a second */
    expect(pictures).toBeGreaterThanOrEqual(18);
    expect(pictures).toBeLessThanOrEqual(22);
  });
});

describe("a page that is paused while the server is off", () => {
  it("stays at its picture, and forgets nothing of what the sensors have told", async () => {
    const { world, server: stage, page } = await open((w) => new Stage(w), { search: SENSORS }), { hwTable } = page.tab, readings = () => hwTable.end - hwTable.head;
    await world.play(() => new Chat(stage.server, "one", words(9000)).work(3, 400, 300, 1));
    /* somebody plays a game: the computer and its sensors go on */
    stage.line = "refused";
    await world.pass(600);
    page.press(" ");
    await world.pass(1);
    const before = readings(), { to } = page.hud.state.frame!;
    expect(before).toBeGreaterThan(600);
    for (const key of ["1", "4", "2"]) { page.press(key); await world.pass(1); expect(Math.abs(page.hud.state.frame!.to - to)).toBeLessThan(2000); }
    page.press(" ");
    await world.pass(3);
    expect(readings()).toBeGreaterThan(before);
  });
});

describe("who has the keys", () => {
  /* a browser gives the keys to what is clicked, and takes them from what is hidden */
  const click = async (page: Shown, world: World, n: HTMLElement): Promise<void> => { n.focus(); page.click(n); await world.pass(1); };
  it("nobody after a click with the mouse, also when the click has made the row anew: the space bar is the pause", async () => {
    const { world, server, page } = await open((w) => new Server(w), {}, async (s) => { const main = new Chat(s, "main", words(9000)); await main.say(500); await main.say(300, 900, 0.2); await new Chat(s, "agent", words(5000), 400, main).work(2, 300, 600); await main.say(300, 900); });
    await world.pass(3);
    expect(server.jobs.length).toBe(5);
    for (let k = 0; k < 2; k++) {
      await click(page, world, page.$(".tasks tr.team"));
      expect(document.activeElement).toBe(document.body);
    }
    page.press(" ");
    expect(page.hud.state.paused).toBe(true);
  });
  it("the button with the same name, when others have come before it", async () => {
    await open((w) => new Server(w));
    const { h, renew } = await import("../src/ui/dom.ts"), box = h("div"), make = (...names: string[]) => { renew(box, names.map((n) => h("button", null, n))); };
    document.body.append(box);
    make("List its requests", "Show this time above");
    (box.children[1] as HTMLElement).focus();
    make("List its requests", "+6k at 04:11", "+3k at 04:12", "Show this time above");
    expect(text(document.activeElement)).toBe("Show this time above");
    /* and where it is gone the one that stands in its place */
    make("List its requests", "+6k at 04:11");
    expect(text(document.activeElement)).toBe("List its requests");
    box.remove();
  });
  it("a card stays where its button was when that is made anew, and comes along when the window gets smaller", async () => {
    await open((w) => new Server(w));
    const { h } = await import("../src/ui/dom.ts"), { pop } = await import("../src/ui/pop.ts"), button = h("button", null, "more"), was = innerWidth;
    button.getBoundingClientRect = () => new DOMRect(600, 200, 60, 20);
    document.body.append(button);
    const { box, close } = pop(button, "test", "A card", ["text"]), place = () => [parseFloat(box.style.left), parseFloat(box.style.top)];
    const before = place();
    expect(before[0]).toBeGreaterThan(4);
    button.remove();
    window.dispatchEvent(new Event("resize"));
    expect(place()).toEqual(before);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
    window.dispatchEvent(new Event("resize"));
    expect(place()[0]!).toBeLessThan(before[0]!);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: was });
    close();
  });
  it("the box of the chat after a click on Send, for what is typed next", async () => {
    const { page, world } = await talk(async (write) => { write(piece("fine")); }), input = page.$(".chat-input textarea") as HTMLTextAreaElement;
    input.value = "hello";
    await click(page, world, page.$("[aria-label='Send']"));
    expect(document.activeElement).toBe(input);
  });
});

describe("the chat, the small window and the sensors", () => {
  it("a model that writes one sign again and again does not bring down the page, and one can go on asking", async () => {
    const deep = (text: string) => { const box = document.createElement("div"); box.append(...markdown(text)); let n = 0; for (let at: Element | null = box; at; at = at.querySelector("blockquote, li")) n++; return n; };
    expect([deep(">".repeat(1500)), deep("1. ".repeat(700) + "x"), deep("- ".repeat(700) + "x")].every((n) => n < 60)).toBe(true);
    const { page, say, asked, pass } = await talk(async (write, n, world) => { for (let k = 0; k < (n ? 1 : 80); k++) { write(piece(n ? "fine" : ">".repeat(100))); await world.sleep(0.02); } });
    await say("draw a line", 4).catch(() => {});
    await pass(1).catch(() => {});
    await say("are you there?");
    expect([asked.length, page.$("[aria-label='Send']").hidden]).toEqual([2, false]);
  });
  it("an answer that has ended leaves the keyboard where it is", async () => {
    const { page, pass, say } = await talk(async (write, _n, world) => { for (let k = 0; k < 20; k++) { write(piece("word ")); await world.sleep(0.1); } });
    await say("hello", 1);
    (document.activeElement as HTMLElement).blur();
    await pass(3);
    page.press("1");
    await pass(0.3);
    expect(page.hud.view.period).toBe(60);
  });
  it("an error in the middle of an answer is told", async () => {
    const { page, say } = await talk(async (write) => { write(piece("One two") + event({ error: { code: 500, message: "Context size has been exceeded.", type: "server_error" } })); });
    await say("hello");
    expect([page.text(".msg.assistant .foot span"), page.$(".msg.assistant .foot").classList.contains("bad"), page.text(".msg.assistant .text")]).toEqual([expect.stringContaining("Context size has been exceeded."), true, "One two"]);
  });
  it("a long conversation still begins with a question", async () => {
    const { say, asked } = await talk(async (write) => { write(piece("ok")); });
    for (let k = 0; k < 23; k++) await say("question " + k, 0.3);
    expect(asked.map((a) => a.messages[0]!.role).filter((r) => r !== "user")).toEqual([]);
  });
  it("a blank in the field of the temperature is none", async () => {
    const { page, say, asked } = await talk(async (write) => { write(piece("ok")); }), field = page.$$(".chat-settings input")[0] as HTMLInputElement;
    field.value = " ";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await say("hello");
    expect(asked[0]!.temperature).toBe(undefined);
  });
  it("a column of two days that ends today says so", () => { const d = new Date(), today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime(); expect(between(today - 36 * 3_600_000, today)).toMatch(/00:00 – \d+ \w{3} 12:00$/); });
  it("bold and thin at once, and brackets in an address", () => {
    expect(html("a ***both*** b")).toBe("<p>a <strong><em>both</em></strong> b</p>");
    expect(html("**bold *in* it** and **x**")).toBe("<p><strong>bold <em>in</em> it</strong> and <strong>x</strong></p>");
    expect(html("[Foo](https://en.wikipedia.org/wiki/Foo_(bar)), [x](https://a.example/y).")).toBe('<p><a href="https://en.wikipedia.org/wiki/Foo_(bar)">Foo</a>, <a href="https://a.example/y">x</a>.</p>');
  });
  it("the past keeps its colours when the sensors are gone", async () => {
    const world = new World(), stage = new Stage(world), pass = passing(world);
    world.server = stage;
    const page = await show(world);
    void new Chat(stage.server, "one", words(9000)).say(3000);
    await pass(10);
    stage.computer.on = false;
    await pass(12);
    const { calls } = drawn(page.$(".sensor-tiles canvas")), was = calls.get("createLinearGradient") ?? 0;
    await pass(3);
    expect((calls.get("createLinearGradient") ?? 0) > was).toBe(true);
  });

  it("the small window tells the context of now while the page is in the background", async () => {
    const world = new World(), stage = new Stage(world), win = new Floating(), pass = passing(world);
    stage.server = new Server(world, {});
    world.server = stage;
    vi.stubGlobal("documentPictureInPicture", { requestWindow: async () => win });
    const page = await show(world);
    await pass(2);
    page.click(page.$$(".tool").find((n) => /small window/i.test(n.title))!);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    back.push(() => { Reflect.deleteProperty(document, "hidden"); });
    document.dispatchEvent(new Event("visibilitychange"));
    await world.play(() => new Chat(stage.server, "one", words(50_000)).say(300, 0, 3));
    expect([win.document.querySelector(".c > :last-child")!.textContent, stage.server.held()]).toEqual(["50.8k of 200k", 50_799]);
  });
  it("the small window tells the context of now while the page shows an earlier stretch", async () => {
    const world = new World(), stage = new Stage(world), win = new Floating(), pass = passing(world);
    stage.server = new Server(world, {});
    world.server = stage;
    vi.stubGlobal("documentPictureInPicture", { requestWindow: async () => win });
    const page = await show(world), one = new Chat(stage.server, "one", words(9000));
    await world.play(() => one.say(300, 0, 20));
    const before = world.now;
    await world.play(() => one.say(300, 50_000, 5));
    page.click(page.$$(".tool").find((n) => /small window/i.test(n.title))!);
    await pass(1);
    /* two pins, and a click on the time between them */
    for (const back of [18_000, 3000]) {
      for (let k = 0, x = 900; k < 3; k++) { page.point(".stage-window", "pointermove", x, 100); await pass(0.05); x += (before - back - page.hud.hover.t!) / 300; }
      page.press("Enter");
      await pass(0.2);
    }
    page.click(".chip:has(.many):not([hidden])");
    page.click(".pop.pins .link.dim");
    await pass(3);
    expect(page.hud.view.range!.to).toBeLessThan(before);
    expect([win.document.querySelector(".c > :last-child")!.textContent, stage.server.held()]).toEqual(["60.1k of 200k", 60_099]);
  });
});
