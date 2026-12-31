import { vi } from "vitest";
import type { Answer, Frame, FromEngine, Live, Question, Table, ToEngine, View } from "../src/shared/protocol.ts";
import { Clock, type Timer } from "../tools/clock.ts";
import type { Reply } from "../tools/llama.ts";

/* The engine in a world of its own. The clock goes on only when it is told to, so minutes pass in milliseconds and every run is the same.
 * The server is asked through a made-up fetch, and the database is a few lists in memory. Nothing real is asked and nothing is waited for. */

const RealDate = Date, MORNING = Date.UTC(2030, 0, 7, 9, 0, 0, 500);

/* ── what a server says ── */
/** The answer as fetch gives it. */
const wrap = ({ body, status, headers }: Reply) => ({
  ok: status < 300, status, headers: new Headers({ "Content-Length": String(body.length), ...headers }),
  text: async () => body, json: async () => JSON.parse(body) as unknown, arrayBuffer: async () => new TextEncoder().encode(body).buffer,
});
export interface Asked { method?: string; headers?: Record<string, string>; redirect?: string; signal?: { ms: number } }
/** null = nobody is there, "silent" = the call is taken and never answered, `after` = the answer takes so many ms. */
export interface Answering { answer(path: string, method: string, range?: string, key?: string): (Reply & { after?: number }) | "silent" | null }

/* ── what the browser keeps ── */
type Key = [owner: string, at: number | string];
type Keys = Key | { from: Key; to: Key };
/** As in the real database: numbers come before texts. */
const rank = ([owner, at]: Key): string => owner + (typeof at === "number" ? "/0" : "/1");
const order = (a: Key, b: Key): number => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);

export interface Opened { poll?: number; hidden?: boolean; host?: string; key?: string; /** Where the log may be, if not only on the server. */ bases?: string[]; /** With the sensors of the computer. */ monitor?: boolean; view?: Partial<View> }
export class World extends Clock {
  /** Who answers at the address of the server; null = nobody is there. */
  server: Answering | null = null;
  /** Called with everything that is asked, whoever is asked. */
  onAsk: (url: string, o: Asked) => void = () => {};
  /** By how much the clock of the page's computer is wrong. */
  skew = 0;
  /** The timers of the page. */
  private readonly own = new Set<number>();
  /** localStorage, and the lists of the database. */
  readonly local = new Map<string, string>();
  readonly stores = new Map<string, Map<string, { key: Key; value: unknown }>>();
  private tabs: Tab[] = [];

  constructor() {
    super(MORNING);
    const now = () => Math.round(this.now + this.skew), mine = (id: number) => { this.own.add(id); return id; };
    vi.stubGlobal("Date", class extends RealDate {
      constructor(...x: unknown[]) { super(...(x.length ? x : [now()]) as [number]); }
      static override now() { return now(); }
    });
    vi.stubGlobal("setTimeout", (run: () => void, ms = 0) => mine(this.later(ms, run)));
    vi.stubGlobal("clearTimeout", (id: number) => this.cancel(id));
    vi.stubGlobal("setInterval", (run: () => void, ms = 0) => this.every(ms, run));
    vi.stubGlobal("clearInterval", (id: number) => this.stopped.add(id));
    vi.stubGlobal("AbortSignal", { timeout: (ms: number) => ({ ms }) });
    vi.stubGlobal("fetch", (url: string, o: Asked = {}) => this.fetch(url, o));
    vi.stubGlobal("indexedDB", { open: () => this.soon(() => this.database()) });
    vi.stubGlobal("IDBKeyRange", { bound: (from: Key, to: Key) => ({ from, to }) });
  }

  /** The computer of the page sleeps while a story goes on elsewhere: its timers stand still, and go on afterwards where they were. */
  async asleep(story: () => Promise<unknown>): Promise<void> {
    const began = this.now, mine = this.timers.filter((t) => this.own.has(t.id));
    this.timers = this.timers.filter((t) => !this.own.has(t.id));
    await this.play(story, Infinity);
    this.timers = [...this.timers, ...mine.map((t): Timer => ({ ...t, at: t.at + this.now - began }))].sort((a, b) => a.at - b.at);
  }

  private readonly stopped = new Set<number>();
  /** Again and again, until it is stopped by the number that it is given here. */
  private every(ms: number, run: () => void): number {
    const wait = () => { const next = this.later(Math.max(1, ms), again); this.own.add(next); return next; }, again = () => { if (this.stopped.has(id)) return; run(); wait(); }, id = wait();
    return id;
  }

  /* ── the network ── */
  /** An answer takes some milliseconds. The slots come last: whoever needs them has to wait for them. */
  private fetch(url: string, o: Asked): Promise<ReturnType<typeof wrap>> {
    const path = new URL(url).pathname, { method = "GET", headers, signal } = o, key = headers?.["X-Api-Key"];
    this.onAsk(url, o);
    /* a header is made of bytes, and the server reads them as text */
    if (key && Buffer.from(key, "latin1").toString("latin1") !== key) return Promise.reject(new TypeError("String contains non ISO-8859-1 code point."));
    return new Promise((ok, fail) => this.later(path === "/slots" ? 8 : 3, () => {
      const a = this.server?.answer(path, method, headers?.["Range"], key && Buffer.from(key, "latin1").toString()) ?? null;
      const limit = signal?.ms ?? 30_000, wait = a === "silent" ? Infinity : a?.after ?? 0;
      if (a === null) fail(new TypeError("no connection"));
      else if (a === "silent" || wait >= limit) this.later(limit, () => fail(Object.assign(new Error("no answer"), { name: "TimeoutError" })));
      else if (wait) this.later(wait, () => ok(wrap(a)));
      else ok(wrap(a));
    }));
  }

  /* ── the database ── only what the engine asks of it; everything is copied on the way in and out, as the real one does */
  private soon<T>(work: () => T): { result?: T; onsuccess?: () => void } {
    const request: { result?: T; onsuccess?: () => void } = {};
    this.later(0, () => { request.result = work(); request.onsuccess?.(); });
    return request;
  }
  /** The disk has no room left: whatever is to be written is refused. */
  full = false;
  private readonly connections: { closed: boolean; onclose?: () => void }[] = [];
  /** Somebody clears the data of the browser: what was stored is gone, and nobody has the database open any more. */
  forget(): void { this.stores.clear(); for (const db of this.connections.splice(0)) { db.closed = true; db.onclose?.(); } }
  private database() {
    const db: (typeof this.connections)[number] = { closed: false };
    this.connections.push(db);
    return Object.assign(db, { transaction: (_stores: unknown, mode?: string) => {
      if (db.closed) throw new DOMException("The database connection is closing.", "InvalidStateError");
      const all: { oncomplete?: () => void; onabort?: () => void; error?: DOMException } = {}, refused = this.full && mode === "readwrite";
      this.later(1, () => { if (refused) { all.error = new DOMException("No room", "QuotaExceededError"); all.onabort?.(); } else all.oncomplete?.(); });
      return Object.assign(all, { objectStore: (name: string) => this.store(name, refused), commit: () => {} });
    } });
  }
  private store(name: string, refused: boolean) {
    const items = this.stores.get(name) ?? new Map<string, { key: Key; value: unknown }>();
    this.stores.set(name, items);
    const within = (keys: Keys) => {
      const { from, to } = Array.isArray(keys) ? { from: keys, to: keys } : keys;
      return [...items.values()].filter((x) => order(x.key, from) >= 0 && order(x.key, to) <= 0).sort((a, b) => order(a.key, b.key));
    };
    return {
      getAll: (keys: Keys) => this.soon(() => structuredClone(within(keys).map((x) => x.value))),
      put: (value: unknown, key: Key) => { const x = structuredClone({ key, value }); return this.soon(() => { if (!refused) items.set(key.join("/"), x); }); },
      delete: (keys: Keys) => this.soon(() => { if (!refused) for (const x of within(keys)) items.delete(x.key.join("/")); }),
    };
  }

  /* ── the page ── */
  /** Opens it in a new tab: an engine of its own, for which every module is loaded anew. The first tab of a server counts and writes. */
  async open({ poll = 1000, hidden = false, host = "server", key = "", bases = [`http://${host}/`], monitor = false, view = {} }: Opened = {}): Promise<Tab> {
    vi.resetModules();
    const { inside, receive } = await import("../src/engine/main.ts"), server = "http://" + host, tab = new Tab(inside, receive, server);
    inside.env.send = (m) => { if (m.type === "save") this.save(tab, m.key, m.value); else tab.hear(m); };
    tab.tell({
      type: "start", params: { server, key, monitor: monitor ? "http://monitor" : null, log: null, poll, bases }, store: [...this.local], writer: !this.tabs.some((t) => t.server === server), hidden,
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
