// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, day, short } from "../src/shared/format.ts";
import { Chat, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, show, type Shown } from "./page.ts";
import { World } from "./world.ts";

/* What somebody does with the mouse, the keyboard or two fingers while the page goes on: nothing is taken out of the hands, and nothing stays behind. Each of these went wrong once. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

interface Open { world: World; stage: Stage; page: Shown; chat: Chat; /** Some more requests of the chat, and a moment to see them. */ more: (times?: number) => Promise<void> }
async function open(times = 6, address: Address = {}): Promise<Open> {
  const world = new World(), stage = new Stage(world), page = await show(world, (world.server = stage, address)), chat = new Chat(stage.server, "one", words(9000));
  await world.pass(3);
  const more = async (n = 1) => { await world.play(() => chat.work(n, 300, 900, 1)); await world.pass(6); };
  await more(times);
  return { world, stage, page, chat, more };
}
const active = (): HTMLElement => document.activeElement as HTMLElement;

describe("what is unfolded below a row", () => {
  it("stays the same element while new requests come in above it, with whatever is at work in it", async () => {
    const { page, more, world } = await open();
    page.click(page.$$(".requests tr.row")[3]!);
    await world.pass(1);
    const detail = page.$(".requests tr.detail"), above = () => (detail.previousElementSibling as HTMLElement).dataset["key"], key = above(), button = detail.querySelector("button")!, gone = vi.fn();
    button.focus();
    /* out of the page for a moment would be enough to lose the focus, the marked text and the place in the table */
    new MutationObserver((list) => { if (list.some((m) => [...m.removedNodes].includes(detail))) gone(); }).observe(detail.parentElement!, { childList: true });
    await more(3);
    expect(page.$$(".requests tr.row").length).toBe(9);
    expect(page.$(".requests tr.detail")).toBe(detail);
    expect(above()).toBe(key);
    expect(active()).toBe(button);
    expect(gone).not.toHaveBeenCalled();
  });
});

describe("who works with the keyboard", () => {
  it("stays at the head of a column after it has sorted by it", async () => {
    const { page, world } = await open(), head = () => page.$$(".requests thead button").find((b) => b.textContent === "tok/s")!;
    page.enter(head());
    await world.pass(1);
    expect(active()).toBe(head());
    expect(page.hud.view.sort).toEqual({ key: "tps", down: true });
    page.enter(active());
    await world.pass(1);
    expect(active()).toBe(head());
    expect(page.hud.view.sort.down).toBe(false);
  });
  it("stays at a row whose figures change", async () => {
    const { page, more } = await open(), row = () => page.$(".tasks tr.row");
    row().focus();
    const was = row();
    await more();
    expect(row()).not.toBe(was);
    expect(active()).toBe(row());
  });
  it("stays at a period in the large chart", async () => {
    const { page, world } = await open();
    page.click(".stage .strip-end button.plain");
    await world.pass(1);
    const period = () => page.$$("dialog.large .periods-too button").find((b) => b.textContent === "15m")!;
    page.enter(period());
    await world.pass(1);
    expect(page.hud.view.period).toBe(900);
    expect(active()).toBe(period());
  });
  it.each([["к", "KeyR", "run"], ["r", "KeyR", "run"], ["3", "Digit3", 900]])("finds the letters where they are on other keyboards: %s", async (key, code, period) => {
    const { page, world } = await open(1);
    page.press(key, { code });
    await world.pass(1);
    expect(page.hud.view.period).toBe(period);
  });
  it("finds the brackets behind Alt too, and with another alphabet", async () => {
    const { page, world } = await open(1), chart = () => page.hud.view.big!.id;
    page.click(".stage .strip-end button.plain");
    await world.pass(1);
    const first = chart();
    page.press("]", { code: "Digit6", altKey: true });
    const second = chart();
    page.press("х", { code: "BracketLeft" });
    expect([second === first, chart()]).toEqual([false, first]);
    page.press("а", { code: "KeyF" });
    expect(document.body.classList.contains("focus")).toBe(false);
    page.press("Escape");
    await world.pass(1);
    page.press("а", { code: "KeyF" });
    expect(document.body.classList.contains("focus")).toBe(true);
  });
  it("does not change the period of a page that is behind a card without one", async () => {
    const { page, world } = await open(1), open_ = (card: string) => page.click(`.${card} > header > button.plain`);
    open_("activity");
    await world.pass(1);
    for (const key of ["3", "r"]) page.press(key);
    expect(page.hud.view.period).toBe(300);
    page.press("Escape");
    await world.pass(1);
    open_("landscape");
    await world.pass(1);
    page.press("3");
    expect(page.hud.view.period).toBe(900);
  });
});

describe("what is opened", () => {
  it("is opened once, however quickly it is asked for twice", async () => {
    const { page, world } = await open(1, { store: { "local-llama-hud-effects": "on" } }), waiting: (() => void)[] = [];
    /* the browser takes a picture first, and only then the page may change */
    Object.assign(document, { startViewTransition: (f: () => void) => { waiting.push(f); return { finished: Promise.resolve(), ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition() {} }; } });
    try {
      for (let i = 0; i < 2; i++) page.click(".stage .strip-end button.plain");
      expect(waiting.length).toBe(2);
      for (const f of waiting) f();
      await world.pass(1);
      expect([page.$$("dialog.large").length, page.$$("dialog.large canvas").length > 0]).toEqual([1, true]);
    } finally { Reflect.deleteProperty(document, "startViewTransition"); }
  });
  it("takes the crosshair with it when it goes, also if the pointer was in it", async () => {
    const { page, world, chat } = await open(1), { style } = page.$(".lane-name"), y = parseFloat(style.top) + parseFloat(style.height) / 2;
    /* the card of a request that took some seconds has a small chart of its own. The timeline glides on, so one has to look where the request is */
    await world.play(() => chat.say(2500, 900));
    await world.pass(6);
    for (let x = 990; x > 850 && !page.$$(".inspect-plot").length; x -= 3) { for (const type of ["pointermove", "pointerdown", "pointerup"]) page.point(".stage-window", type, x, y, { isPrimary: true, buttons: type === "pointerdown" ? 1 : 0 }); await world.pass(0.1); }
    page.point(".stage-window", "pointerleave", 0, 0);
    page.point(".inspect-plot", "pointermove", 200, 20);
    expect(page.hud.hover.t).not.toBe(null);
    page.press("Escape");
    await world.pass(1);
    expect(page.$$(".inspect-plot")).toEqual([]);
    expect(page.hud.hover.t).toBe(null);
  });
  it("is copied from where it is: beside an open dialog nothing can be marked", async () => {
    const { page, world } = await open(2);
    page.click(".stage .strip-end button.plain");
    await world.pass(1);
    let within: Element | null = null;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.assign(document, { execCommand: () => { within = document.querySelector("textarea[style]")!.closest("dialog"); return true; } });
    page.click("dialog.large header .ghost");
    await world.pass(1);
    expect(within).toBe(page.$("dialog.large"));
  });
});

describe("a drag over the timeline", () => {
  const at = (page: Shown, type: string, x: number, more: PointerEventInit = {}) => page.point(".stage-window", type, x, 60, { buttons: type === "pointerup" ? 0 : 1, isPrimary: true, ...more });
  it("chooses the stretch between both ends", async () => {
    const { page, world } = await open(3), { from, to } = page.hud.state.frame!, x = (part: number) => Math.round(1000 * part);
    at(page, "pointerdown", x(0.5)); at(page, "pointermove", x(0.6)); at(page, "pointermove", x(0.7)); at(page, "pointerup", x(0.7));
    await world.pass(1);
    const { range } = page.hud.view;
    expect(range!.to - range!.from).toBeGreaterThan((to - from) * 0.15);
    expect(range!.to - range!.from).toBeLessThan((to - from) * 0.25);
  });
  it("is given up as soon as a second finger comes", async () => {
    const { page, world } = await open(3), touch = { pointerType: "touch" };
    at(page, "pointerdown", 500, touch); at(page, "pointermove", 560, touch);
    at(page, "pointerdown", 700, { ...touch, pointerId: 2, isPrimary: false });
    at(page, "pointermove", 640, { ...touch, pointerId: 2, isPrimary: false }); at(page, "pointerup", 640, { ...touch, pointerId: 2, isPrimary: false }); at(page, "pointerup", 560, touch);
    await world.pass(1);
    expect(page.hud.view.range).toBe(null);
  });
  it("does not stick to the pointer when it was let go where the page could not hear it", async () => {
    const { page, world } = await open(3);
    at(page, "pointerdown", 500); at(page, "pointermove", 600);
    /* back again without a button */
    at(page, "pointermove", 700, { buttons: 0 }); at(page, "pointerup", 720);
    await world.pass(1);
    expect(page.hud.view.range).toBe(null);
  });
  it("does not begin with a click that opens the menu on a Mac", async () => {
    const { page, world } = await open(3);
    at(page, "pointerdown", 500, { ctrlKey: true }); at(page, "pointermove", 700); at(page, "pointerup", 700);
    await world.pass(1);
    expect(page.hud.view.range).toBe(null);
  });
});

describe("the log of the server", () => {
  it("stays where somebody reads it, also when older lines are dropped above", async () => {
    const { page, world, stage } = await open(1), say = (n: number, from = 0) => { for (let i = 0; i < n; i++) stage.server.say(`I srv  a line of the log, number ${from + i} of many`); };
    say(2500);
    await world.pass(6);
    (page.$("details.log") as HTMLDetailsElement).open = true;
    await world.pass(1);
    const list = page.$(".log-lines"), top = () => page.$$(".log-line").find((l) => parseFloat(l.style.top) >= list.scrollTop)!.textContent.replace(/^[\d:]+/, "");
    list.scrollTop = 17 * 400;
    list.dispatchEvent(new Event("scroll"));
    await world.pass(1);
    const was = top();
    say(300, 2500);
    await world.pass(6);
    expect(was).toContain("number");
    expect(top()).toBe(was);
  });
  it("keeps the lines that are there, so what is marked in them stays marked", async () => {
    const { page, world, more } = await open(1);
    (page.$("details.log") as HTMLDetailsElement).open = true;
    await world.pass(1);
    const lines = page.$$(".log-line").slice(-12, -4);
    await more();
    expect(lines.filter((l) => !l.isConnected)).toEqual([]);
  });
});

describe("what is written on the page", () => {
  it("names both days of a task that went on over midnight", async () => {
    const { world, page, more } = await open(2), began = page.tab.stats().tasks[0]!.start;
    await world.asleep(() => world.sleep(40 * 3600));
    await more();
    const { last } = page.tab.stats().tasks[0]!;
    expect(page.$$(".tasks tr.row").length).toBe(1);
    expect(page.$(".tasks tr.row td").textContent).toContain(`${day(began)} ${clock(began, false)} – ${day(last)} ${clock(last, false)}`);
    expect(day(last)).not.toBe(day(began));
  });
  it("adds up thirty days where it says thirty days", async () => {
    const world = new World(), stage = new Stage(world), DAY = 86_400_000, days: Record<string, object> = {};
    world.server = stage;
    for (let i = 0; i < 45; i++) { const d = new Date(world.now - i * DAY), key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; days[key] = { n: 1, gen: 1000, genSec: 10, read: 1000, readSec: 1, cached: 0, lostSec: 0, wh: 0 }; }
    const page = await show(world, { store: { "local-llama-hud-stats|http://server": JSON.stringify({ days, runs: [], tasks: [], hours: {}, away: [] }) } });
    await world.pass(5);
    const sum = page.$$(".days tr").map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent)).find(([name]) => name === "30 days")!;
    expect(sum.slice(1, 5)).toEqual(["30", short(60_000), short(30_000), short(30_000)]);
  });
  it("says that a slot gives no answer when the server is gone, not that it goes on writing", async () => {
    const { page, world, stage, chat } = await open(1);
    void chat.say(9000, 500);
    await world.pass(12);
    const states = () => page.$$(".slots tr.row").map((r) => r.children[2]!.textContent);
    expect(states()).toContain("generating");
    stage.line = "refused";
    await world.pass(20);
    expect(states().filter((s) => s !== "idle")).toEqual(["no answer"]);
  });
});
