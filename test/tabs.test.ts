// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FromEngine, ToEngine } from "../src/shared/protocol.ts";
import { World } from "./world.ts";

/* The page may be open in several tabs, and only one of them may count: with none all totals stand still, with two everything is counted twice. */

afterEach(() => { vi.unstubAllGlobals(); });

/** The locks of the browser, for all tabs together. It takes some ms until one is given. */
class Locks {
  constructor(private readonly world: World) {}
  private holder: { tab: object; free: () => void } | null = null;
  private line: { tab: object; run: () => void }[] = [];
  /** What one tab sees of them. */
  of(tab: object) {
    return { request: (_name: string, { ifAvailable = false }: LockOptions, take: (lock: object | null) => unknown): Promise<unknown> => new Promise((ok) => {
      const run = () => {
        let over = false;
        const free = () => { if (over) return; over = true; this.holder = null; ok(undefined); this.line.shift()?.run(); };
        this.holder = { tab, free };
        void Promise.resolve(take({})).then(free);
      };
      this.world.later(3, () => { if (!this.holder) run(); else if (ifAvailable) ok(take(null)); else this.line.push({ tab, run }); });
    }) };
  }
  /** The tab is gone, however that came. */
  gone(tab: object): void { this.line = this.line.filter((w) => w.tab !== tab); if (this.holder?.tab === tab) this.holder.free(); }
}

class Browser {
  readonly world = new World();
  readonly locks = new Locks(this.world);
  full = false;
  constructor(private readonly secure = true) {
    const { local } = this.world, list = () => [...local.keys()];
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => { if (this.full) throw new DOMException("full", "QuotaExceededError"); local.set(k, String(v)); },
      removeItem: (k: string) => { local.delete(k); }, key: (i: number) => list()[i] ?? null, get length() { return local.size; },
    });
    vi.stubGlobal("location", { search: "?server=http://server", hash: "", protocol: "file:", href: "file:///index.html" });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:engine" }));
  }
  /** Another tab with the page. */
  async open(): Promise<OneTab> {
    const tab = new OneTab(this);
    vi.resetModules();
    vi.stubGlobal("Worker", class { onmessage: ((e: { data: FromEngine }) => void) | null = null; constructor() { tab.worker = this; } postMessage(m: ToEngine) { tab.hear(m); } terminate() {} });
    Object.defineProperty(navigator, "locks", { configurable: true, value: this.secure ? this.locks.of(tab) : undefined });
    tab.page = await import("../src/ui/state.ts");
    const ready = tab.page.connect("/* the engine */");
    await this.world.pass(0.01);
    await ready;
    return tab;
  }
}
class OneTab {
  /** Whether its engine has been told to count. */
  counts = false;
  worker: { onmessage: ((e: { data: FromEngine }) => void) | null } | null = null;
  page!: typeof import("../src/ui/state.ts");
  private readonly browser: Browser;
  constructor(browser: Browser) { this.browser = browser; }
  hear(m: ToEngine): void { if ((m.type === "start" || m.type === "set") && m.writer !== undefined) this.counts = m.writer; }
  /** The engine says what is going on, as it does every second. */
  live(): void { this.worker?.onmessage?.({ data: { type: "live" } as FromEngine }); }
  close(): void { this.worker = null; this.counts = false; this.browser.locks.gone(this); }
}
/** Seconds go by, and every tab that is still there hears of its engine. */
async function pass(browser: Browser, seconds: number, ...tabs: OneTab[]): Promise<void> { for (let i = 0; i < seconds; i++) { await browser.world.pass(1); for (const t of tabs) t.live(); } }

describe("one tab counts", () => {
  it("and it stays the same one when the computer has slept, whichever wakes up first", async () => {
    const browser = new Browser(), a = await browser.open(), b = await browser.open();
    await pass(browser, 5, a, b);
    expect([a.counts, b.counts]).toEqual([true, false]);
    /* nothing happens for an hour, then the second one is first */
    browser.world.now += 3_600_000;
    b.live();
    a.live();
    await pass(browser, 20, b, a);
    expect([a.counts, b.counts]).toEqual([true, false]);
  });
  it("and another one goes on as soon as that is closed or has died", async () => {
    const browser = new Browser(), a = await browser.open(), b = await browser.open(), c = await browser.open();
    await pass(browser, 5, a, b, c);
    a.close();
    browser.world.local.delete("local-llama-hud-stats|http://server|writer");
    await pass(browser, 3, b, c);
    expect([b.counts, c.counts]).toEqual([true, false]);
    /* this one could not even take its claim away */
    b.close();
    await pass(browser, 20, c);
    expect(c.counts).toBe(true);
  });
  it("and not one that is paused", async () => {
    const browser = new Browser(), a = await browser.open(), b = await browser.open();
    await pass(browser, 3, a, b);
    a.page.setPaused(true);
    await pass(browser, 5, b);
    expect([a.counts, b.counts]).toEqual([false, true]);
    a.page.setPaused(false);
    await pass(browser, 5, a, b);
    expect([a.counts, b.counts]).toEqual([false, true]);
    b.close();
    browser.world.local.clear();
    await pass(browser, 3, a);
    expect(a.counts).toBe(true);
  });
  it("and goes on by itself after a pause if there is no other", async () => {
    const browser = new Browser(), a = await browser.open();
    await pass(browser, 3, a);
    a.page.setPaused(true);
    await pass(browser, 60);
    expect(a.counts).toBe(false);
    a.page.setPaused(false);
    await pass(browser, 3, a);
    expect(a.counts).toBe(true);
  });
  it("and at once after a pause: what has ended meanwhile is told only once", async () => {
    const browser = new Browser(), a = await browser.open();
    await pass(browser, 3, a);
    a.page.setPaused(true);
    await pass(browser, 20);
    a.page.setPaused(false);
    /* the engine says something before the browser has given the lock */
    a.live();
    await browser.world.pass(0.1);
    expect(a.counts).toBe(true);
  });
  it("also where nothing can be stored", async () => {
    const browser = new Browser();
    browser.full = true;
    const a = await browser.open(), b = await browser.open();
    await pass(browser, 5, a, b);
    expect([a.counts, b.counts]).toEqual([true, false]);
  });
  it("and leaves it to one with an older version of the page, for as long as that is there", async () => {
    const browser = new Browser(), { local } = browser.world, older = () => local.set("local-llama-hud-stats|http://server|writer", JSON.stringify({ id: "older", t: browser.world.now }));
    older();
    const a = await browser.open();
    for (let i = 0; i < 5; i++) { await pass(browser, 4, a); older(); }
    expect(a.counts).toBe(false);
    await pass(browser, 20, a);
    expect(a.counts).toBe(true);
  });
  it("without locks too, as for a page that comes over http: there the claim says it", async () => {
    const browser = new Browser(false), a = await browser.open(), b = await browser.open();
    await pass(browser, 30, a, b);
    expect([a.counts, b.counts]).toEqual([true, false]);
    a.close();
    await pass(browser, 20, b);
    expect(b.counts).toBe(true);
  });
});
