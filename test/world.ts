import { setImmediate as settled } from "node:timers/promises";
import { vi } from "vitest";
import type { Answer, Frame, FromEngine, Live, Question, Table, ToEngine, View } from "../src/shared/protocol.ts";

/* The engine in a world of its own. The clock goes on only when it is told to, so minutes pass in milliseconds and every run is the same.
 * The server is asked through a made-up fetch, and the database is a few lists in memory. Nothing real is asked and nothing is waited for. */

const RealDate = Date, MORNING = Date.UTC(2030, 0, 7, 9, 0, 0, 500), AN_HOUR = 3_600_000;

/* ── what a server says ── */
export interface Reply { ok: boolean; status: number; headers: Headers; text(): Promise<string>; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }
export const reply = (body: string, status = 200, headers: Record<string, string> = {}): Reply => ({
  ok: status < 300, status, headers: new Headers({ "Content-Length": String(body.length), ...headers }),
  text: async () => body, json: async () => JSON.parse(body), arrayBuffer: async () => new TextEncoder().encode(body).buffer,
});
interface Asked { method?: string; headers?: Record<string, string> }

/* ── what the browser keeps ── */
type Key = [owner: string, at: number | string];
type Keys = Key | { from: Key; to: Key };
/** As in the real database: numbers come before texts. */
const rank = ([owner, at]: Key): string => owner + (typeof at === "number" ? "/0" : "/1");
const order = (a: Key, b: Key): number => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

export interface Opened { poll?: number; hidden?: boolean; host?: string; view?: Partial<View> }
export class World {
  now = MORNING;
  /** Who answers at the address of the server; null = nobody is there. */
  server: { answer(path: string, method: string, range?: string): Reply } | null = null;
  /** localStorage, and the lists of the database. */
  readonly local = new Map<string, string>();
  readonly stores = new Map<string, Map<string, { key: Key; value: unknown }>>();
  private timers: { at: number; id: number; run: () => void }[] = [];
  private ids = 0;
  private tabs: Tab[] = [];

  constructor() {
    const now = () => Math.round(this.now);
    vi.stubGlobal("Date", class extends RealDate {
      constructor(...x: unknown[]) { super(...(x.length ? x : [now()]) as [number]); }
      static override now() { return now(); }
    });
    vi.stubGlobal("setTimeout", (run: () => void, ms = 0) => this.later(ms, run));
    vi.stubGlobal("clearTimeout", (id: number) => this.cancel(id));
    vi.stubGlobal("AbortSignal", { timeout: () => undefined });
    vi.stubGlobal("fetch", (url: string, o: Asked = {}) => this.fetch(url, o));
    vi.stubGlobal("indexedDB", { open: () => this.soon(() => this.database()) });
    vi.stubGlobal("IDBKeyRange", { bound: (from: Key, to: Key) => ({ from, to }) });
  }

  /* ── the clock ── */
  later(ms: number, run: () => void): number {
    const timer = { at: this.now + Math.max(0, ms), id: ++this.ids, run };
    let i = this.timers.length;
    while (i && this.timers[i - 1]!.at > timer.at) i--;
    this.timers.splice(i, 0, timer);
    return timer.id;
  }
  cancel(id: number): void { this.timers = this.timers.filter((t) => t.id !== id); }
  /** The next timer, and all that follows from it before the one after. */
  private async step(): Promise<void> {
    const t = this.timers.shift();
    if (!t) throw new Error("nothing is left to happen");
    this.now = t.at;
    t.run();
    await settled();
  }
  /** Time passes. */
  async pass(seconds: number): Promise<void> {
    const until = this.now + seconds * 1000;
    while (this.timers[0] && this.timers[0].at <= until) await this.step();
    this.now = until;
  }
  /** Time passes until a story has come to its end. Whoever acts in it does not let time pass but sleeps. */
  async play(story: () => Promise<unknown>): Promise<void> {
    const began = this.now;
    let over = false, wrong: unknown;
    void story().catch((e: unknown) => { wrong = e; }).finally(() => { over = true; });
    await settled();
    while (!over && this.now - began < AN_HOUR) await this.step();
    if (wrong || !over) throw wrong ?? new Error("this story has no end");
  }
  sleep(seconds: number): Promise<void> { return new Promise((ok) => this.later(seconds * 1000, ok)); }

  /* ── the network ── */
  /** An answer takes some milliseconds. The slots come last: whoever needs them has to wait for them. */
  private fetch(url: string, { method = "GET", headers }: Asked): Promise<Reply> {
    const path = new URL(url).pathname;
    return new Promise((ok, fail) => this.later(path === "/slots" ? 8 : 3, () => {
      if (this.server) ok(this.server.answer(path, method, headers?.Range)); else fail(new TypeError("no connection"));
    }));
  }

  /* ── the database ── only what the engine asks of it; everything is copied on the way in and out, as the real one does */
  private soon<T>(work: () => T): { result?: T; onsuccess?: () => void } {
    const request: { result?: T; onsuccess?: () => void } = {};
    this.later(0, () => { request.result = work(); request.onsuccess?.(); });
    return request;
  }
  private database() {
    return { transaction: () => {
      const all: { oncomplete?: () => void } = {};
      this.later(1, () => all.oncomplete?.());
      return Object.assign(all, { objectStore: (name: string) => this.store(name), commit: () => {} });
    } };
  }
  private store(name: string) {
    const items = this.stores.get(name) ?? new Map<string, { key: Key; value: unknown }>();
    this.stores.set(name, items);
    const within = (keys: Keys) => {
      const { from, to } = Array.isArray(keys) ? { from: keys, to: keys } : keys;
      return [...items.values()].filter((x) => order(x.key, from) >= 0 && order(x.key, to) <= 0).sort((a, b) => order(a.key, b.key));
    };
    return {
      getAll: (keys: Keys) => this.soon(() => structuredClone(within(keys).map((x) => x.value))),
      put: (value: unknown, key: Key) => { const x = structuredClone({ key, value }); return this.soon(() => { items.set(key.join("/"), x); }); },
      delete: (keys: Keys) => this.soon(() => { for (const x of within(keys)) items.delete(x.key.join("/")); }),
    };
  }

  /* ── the page ── */
  /** Opens it in a new tab: an engine of its own, for which every module is loaded anew. The first tab of a server counts and writes. */
  async open({ poll = 1000, hidden = false, host = "server", view = {} }: Opened = {}): Promise<Tab> {
    vi.resetModules();
    const { inside, receive } = await import("../src/engine/main.ts"), server = "http://" + host, tab = new Tab(inside, receive, server);
    inside.env.send = (m) => { if (m.type === "save") this.save(tab, m.key, m.value); else tab.hear(m); };
    tab.tell({
      type: "start", params: { server, key: "", monitor: null, log: null, poll, bases: [server + "/"] }, store: [...this.local], writer: !this.tabs.some((t) => t.server === server), hidden,
      view: { period: 300, range: null, stage: 600, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false, ...view },
    });
    this.tabs.push(tab);
    return tab;
  }
  /** What is not stored yet is written down, and then this tab does nothing any more. */
  async close(tab: Tab): Promise<void> {
    tab.tell({ type: "flush" });
    tab.tell({ type: "set", paused: true, writer: false });
    this.tabs = this.tabs.filter((t) => t !== tab);
    await this.pass(1);
  }
  /** What one tab stores the others get to know, as from the events of the real localStorage. */
  private save(from: Tab, key: string, value: string | null): void {
    if (value === null) this.local.delete(key); else this.local.set(key, value);
    for (const t of this.tabs) if (t !== from) this.later(5, () => t.tell({ type: "store", key, value }));
  }
}

/** The page's side of an engine: what it was told last, and what it can ask. */
export class Tab {
  live!: Live;
  frame!: Frame;
  readonly tables: { [N in Table["name"]]?: Extract<Table, { name: N }> } = {};
  /** Called with everything that the engine says. */
  onHear: (m: FromEngine) => void = () => {};
  private answer: Answer = null;

  constructor(readonly engine: typeof import("../src/engine/main.ts").inside, readonly tell: (m: ToEngine) => void, readonly server: string) {}
  hear(m: FromEngine): void {
    if (m.type === "live") this.live = m;
    else if (m.type === "frame") this.frame = m;
    else if (m.type === "table") Object.assign(this.tables, { [m.table.name]: m.table });
    else if (m.type === "answer") this.answer = m.answer;
    this.onHear(m);
  }
  /** Somebody looks at it and chooses what is to be seen. */
  look(change: Partial<View> = {}): Frame {
    this.tell({ type: "set", hidden: false });
    this.tell({ type: "view", view: { ...this.engine.view(), ...change } });
    return this.frame;
  }
  ask<A extends Answer>(question: Question): A { this.tell({ type: "ask", id: 1, question }); return this.answer as A; }
}
