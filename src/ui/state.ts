/* What the page knows, and its line to the engine. */
import { clamp, DAY } from "../shared/base.ts";
import { duration } from "../shared/format.ts";
import type { Activity, AdviceRow, Answer, DayRow, Frame, FromEngine, HardwareNow, Id, Live, LogLine, Note, Order, Params, Period, Question, ServerInfo, SettingRow, SpanFacts, Table, ToEngine, View } from "../shared/protocol.ts";
import { drawAll } from "./canvas.ts";
import { recall, remember, Signal } from "./dom.ts";

/* ── the address of the page ── */
const query = new URLSearchParams(location.search);
export const POLLS = [250, 500, 1000, 2000, 5000];
/** Only http and https; anything else would fail much later and nobody would know why. What clients of the server have at the end of its address, /v1, is no part of it,
 * nor is the page of LibreHardwareMonitor itself. */
function address(raw: string | null, bare = false): string | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  try {
    const u = new URL(bare && !/^[a-z]+:\/\//i.test(text) ? "http://" + text : text, location.href);
    return /^https?:$/.test(u.protocol) && u.hostname ? u.origin + u.pathname.replace(bare ? /\/[\w-]+\.(html|json)$/ : /\/v1\/*$/, "").replace(/\/+$/, "") : null;
  } catch { return null; }
}
const given = address(query.get("server")), own = /^https?:$/.test(location.protocol) ? location.origin : null, wantedPoll = Number(query.get("poll"));
/** A + in the key is one: many keys have it, and here it would mean a space. A header carries bytes, so other letters go as the server has them. */
const key = String.fromCharCode(...new TextEncoder().encode(new URLSearchParams(location.hash.slice(1).replace(/\+/g, "%2B")).get("key") ?? ""));
/** Without the key, which is only in the part of the address that a browser never sends. */
export const params: Params = {
  server: given ?? own ?? "", key, monitor: address(query.get("monitor"), true), log: query.has("log") ? query.get("log")! : null,
  poll: wantedPoll ? clamp(Math.round(wantedPoll), 200, 60_000) : POLLS.includes(Number(recall("local-llama-hud-poll"))) ? Number(recall("local-llama-hud-poll")) : 1000, bases: [],
};
params.bases = [...(own ? [location.href] : []), params.server + "/"];
export const badMonitor = !!query.get("monitor")?.trim() && !params.monitor, badServer = !!query.get("server")?.trim() && !given;
/** The engine reads the log only from the llama-server, or from where the page is. */
export const strangeLog = !!params.server && !!params.log && !params.bases.some((b) => { try { const { origin } = new URL(params.log!, b); return params.bases.some((q) => new URL(q).origin === origin); } catch { return false; } });
export const hasMonitor = params.monitor !== null, firstPrompt = query.get("prompt") ?? "";
/** The page was opened on the computer whose graphics card runs the model. */
export const onServer = /^(localhost|127\.|\[::1\])/.test(params.server.replace(/^https?:\/\//, ""));

/* ── what the engine has told ── */
export const state = {
  live: null as Live | null, frame: null as Frame | null, hardware: null as HardwareNow | null,
  tasks: null as Extract<Table, { name: "tasks" }> | null, requests: null as Extract<Table, { name: "requests" }> | null,
  days: [] as DayRow[], settings: [] as SettingRow[], events: null as Extract<Table, { name: "events" }> | null, advice: [] as AdviceRow[], activity: null as Activity | null, server: null as ServerInfo | null, slots: null as Extract<Table, { name: "slots" }> | null,
  paused: false,
};
export const on = {
  live: new Signal<Live>(), frame: new Signal<Frame>(), hardware: new Signal<HardwareNow>(), table: new Signal<Table["name"]>(),
  log: new Signal<{ reset: boolean; lines: LogLine[]; dropped: number[]; last: LogLine | null }>(), note: new Signal<Note>(), sound: new Signal<"done" | "notice" | "alarm">(),
  /** What is to be shown has changed: the period, a filter, an open chart. */
  view: new Signal(), hover: new Signal(), pins: new Signal(), pause: new Signal(), failed: new Signal<string>(),
};

/* ── the engine ── */
let send: (m: ToEngine) => void = () => {}, asked = 0;
const waiting = new Map<number, (a: Answer) => void>();
export const order = (o: Order): void => send({ type: "order", order: o });
export function ask<T extends Answer>(question: Question): Promise<T | null> {
  return new Promise((ok) => { waiting.set(++asked, ok as (a: Answer) => void); send({ type: "ask", id: asked, question }); });
}
/** What comes within one picture of the screen is shown together: every change of its own would cost a whole one. */
const fresh = new Set<"hardware" | "frame" | "live">(), tables = new Set<Table["name"]>();
let planned = 0, held = 0, holds = 0;
function tellAll(): void {
  planned = 0;
  clearTimeout(held);
  held = 0;
  for (const name of tables) { tables.delete(name); on.table.tell(name); }
  if (fresh.delete("hardware")) on.hardware.tell(state.hardware!);
  if (fresh.delete("frame")) on.frame.tell(state.frame!);
  if (fresh.delete("live")) on.live.tell(state.live!);
  if (!document.hidden) drawAll();
}
/** `wait`: something that belongs into the same picture is on its way, and comes within so many ms. */
function plan(wait = 0): void {
  if (document.hidden) { tellAll(); return; }
  if (planned || (held && wait >= holds)) return;
  clearTimeout(held);
  held = 0;
  if (wait) { holds = wait; held = window.setTimeout(() => { held = 0; planned ||= requestAnimationFrame(tellAll); }, wait); } else planned = requestAnimationFrame(tellAll);
}
function receive(m: FromEngine): void {
  switch (m.type) {
    case "live": state.live = m; renewClaim(); fresh.add("live"); plan(); break;
    /* what the slots do follows as soon as the engine has done the tables; only the answer to a choice does not wait for it */
    case "frame": state.frame = m; fresh.add("frame"); plan(m.view === awaited ? 0 : 50); if (m.view === awaited) { awaited = ""; if (owed) tellView(); } break;
    /* the sensors wait for the next look at the server, which is never far */
    case "hardware": state.hardware = m; fresh.add("hardware"); plan(300); break;
    case "table": {
      const t = m.table;
      if (t.name === "tasks") state.tasks = t; else if (t.name === "requests") state.requests = t; else if (t.name === "days") state.days = t.days; else if (t.name === "settings") state.settings = t.rows;
      else if (t.name === "events") state.events = t; else if (t.name === "advice") state.advice = t.list; else if (t.name === "activity") state.activity = t.activity; else if (t.name === "slots") state.slots = t; else state.server = t.info;
      tables.add(t.name);
      plan(50);
      break;
    }
    case "save": remember(m.key, m.value); break;
    case "answer": waiting.get(m.id)?.(m.answer); waiting.delete(m.id); break;
    case "log": on.log.tell(m); break;
    case "note": on.note.tell(m.note); break;
    case "sound": on.sound.tell(m.tune); break;
    case "failed": on.failed.tell(m.text); break;
  }
}

/* ── one tab counts ──
 * With several tabs open only one of them writes down what it sees. Which one a lock of the browser says: it stays with its tab while the computer sleeps, and is free
 * as soon as that is closed or dies. The claim in localStorage is for pages that get no locks (those that come over http) and for a tab with an older version of this page. */
const tab = Math.random().toString(36).slice(2), CLAIM = "local-llama-hud-stats|" + params.server + "|writer";
let writer = false, claimedAt = 0, locks = (navigator as { locks?: LockManager }).locks, letGo: (() => void) | null = null, waits = false;
/** Asks for the lock: at once or not at all, or for as long as it takes. True = it is ours, until `letGo`. */
function lock(how: LockOptions): Promise<boolean> {
  return new Promise((ok) => {
    if (!locks) { ok(false); return; }
    locks.request(CLAIM, how, (got) => {
      const own = !!got && !state.paused;                         /* nobody counts on a paused page */
      ok(own);
      return own ? new Promise<void>((free) => { letGo = () => { letGo = null; free(); }; }) : undefined;
    }).catch(() => { locks = undefined; ok(false); });
  });
}
async function hold(): Promise<void> {
  if (!locks || letGo || waits || await lock({ ifAvailable: true })) return;
  waits = true;
  void lock({}).then((own) => {
    waits = false;
    /* what the other one has written down last comes a moment later */
    if (own) setTimeout(() => { claimedAt = 0; renewClaim(); }, 1000);
  });
}
function claim(): boolean {
  if (locks && !letGo) return false;
  const now = Date.now();
  let c: { id: string; t: number } | null = null;
  try { c = JSON.parse(recall(CLAIM) ?? "null"); } catch { /* nobody's */ }
  if (c && c.id !== tab && now - c.t < 15_000) return false;
  claimedAt = now;
  /* where nothing can be kept nobody else has it either */
  return !remember(CLAIM, JSON.stringify({ id: tab, t: now })) || (recall(CLAIM) ?? "").includes(tab);
}
function setWriter(on_: boolean): void { if (on_ !== writer) { writer = on_; send({ type: "set", writer }); } }
function renewClaim(): void {
  if (state.paused || Date.now() - claimedAt < (writer ? 4000 : 2000)) return;
  claimedAt = Date.now();
  setWriter(claim());
}
/** Another tab may count now. */
function giveUp(): void {
  if (writer) remember(CLAIM, null);
  setWriter(false);
  claimedAt = 0;
  letGo?.();
}

/* ── what is to be shown ── */
export const PERIODS: [seconds: number, name: string][] = [[60, "1m"], [300, "5m"], [900, "15m"], [1800, "30m"], [3600, "1h"], [10_800, "3h"], [21_600, "6h"], [43_200, "12h"], [86_400, "1d"], [2 * 86_400, "2d"], [7 * 86_400, "7d"], [30 * 86_400, "30d"], [60 * 86_400, "60d"]];
/** How the stretch of time that is shown is called in a sentence. */
export const periodName = (): string => (view.range ? (view.range.live ? "last " + duration((view.range.to - view.range.from) / 1000) : "selection") : periodText());
export const periodText = (): string => (view.period === "run" ? "last run" : PERIODS.find(([s]) => s === view.period)?.[1] ?? "");
const savedPeriod = recall("local-llama-hud-period");
export const view: View = { period: savedPeriod === "run" ? "run" : PERIODS.some(([s]) => String(s) === savedPeriod) ? Number(savedPeriod) : 300, range: null, stage: 2000, spark: 500, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false };
/** What is chosen, as the picture that answers it says it too (`Frame.view`). */
const choice = (): string => [view.period, view.range?.from, view.range?.to].join();
let told = false, awaited = "", owed = 0;
function tellView(): void {
  told = false;
  clearTimeout(owed);
  owed = 0;
  awaited = choice();
  send({ type: "view", view: { ...view } });                       /* a copy, also where the engine runs in the page: it looks for what has changed */
  on.view.tell();
}
/** `soon`: it may wait for the picture of the change before. The wheel turns faster than a long period is worked out. */
export function setView(change: Partial<View>, soon = false): void {
  Object.assign(view, change);
  if (soon && awaited) { owed ||= window.setTimeout(tellView, 400); return; }
  if (!told) { told = true; queueMicrotask(tellView); }
}
export function setPeriod(p: Period): void { remember("local-llama-hud-period", String(p)); if (entry !== undefined) entry = null; setView({ period: p, range: null }); }
/** The stretch that was shown when something was opened over the whole window: Esc goes back to it first, and closes only then. */
let entry: View["range"] | undefined;
export const enter = (): void => { entry = view.range; };
export const leave = (): void => { entry = undefined; };
export function zoomedOver(): boolean { return entry !== undefined && view.range !== entry; }
export const zoomBack = (): void => setView({ range: entry ?? null });
/** The narrowest stretch that can be looked at. */
export const LEAST_SPAN = 1000;
export function setRange(from: number, to: number): void {
  const now = Date.now(), len = clamp(to - from, LEAST_SPAN, 60 * DAY);
  to = Math.min(now, from + len);
  setView({ range: { from: Math.round(Math.max(to - len, now - 60 * DAY)), to: Math.round(to) } });
}
export const clearRange = (): void => { if (!view.range) return; if (entry !== undefined) entry = null; setView({ range: null }); };
/** The present, or paused the moment at which the picture has stopped. */
let stopped = 0;
const present = (): number => (state.paused ? stopped : Date.now());
/** The stretch that is chosen, and up to where there is something in it. If its picture is there already, it is taken as it is seen: that is a
 * moment behind, and paused it stands still. `behind`: a picture that glides is still so far from its end. */
function wanted(behind: number): { from: number; to: number; end: number } | null {
  const r = view.range, f = state.frame, now = present();
  if (f?.view === choice()) return { from: f.from - behind, to: f.to - behind, end: f.live ? Math.min(f.to - behind, now) : now };
  if (r && !r.live) return { from: r.from, to: r.to, end: now };
  /* how long the last run was only its picture tells */
  if (!r && view.period === "run") return null;
  return { from: now - (r ? r.to - r.from : Number(view.period) * 1000), to: now, end: now };
}
/** To another stretch, step by step. What ends at the present goes on with it, and what is then as long as the period is the period again. */
function go(from: number, to: number, was: number, end: number, on_ = false): void {
  const now = present(), len = to - from, own = view.period === "run" ? 0 : view.period * 1000, off = Math.abs(len - own);
  /* nothing is older than 60 days: there it stops, and stays as long as it is */
  to = Math.max(from, now - 60 * DAY) + len;
  /* on the way out, and on the way back to it, a few pixels before the present are the present: while one looked at something it has gone on */
  if (to < end - Math.max(50, on_ ? len * 0.03 : len > was ? Math.max(Math.min(1500, len * 0.03), len * 0.005) : 0)) { setView({ range: { from: Math.round(to - len), to: Math.round(to) } }, true); return; }
  /* as many steps back as there were: only what was rounded is still between them */
  if (own && (off < 1 || (view.range && ((was - own) * (len - own) <= 0 || off < Math.min(own * 0.005, Math.abs(was - own)))))) { setView({ range: null }, true); return; }
  setView({ range: { from: Math.round(now - len), to: Math.round(now), live: true } }, true);
}
/** Nearer (below 1) or farther. `around` = the place that stays where it is, from 0 at the left to 1 at the right. */
export function zoomTime(factor: number, around = 0.5, behind = 0): void {
  const b = wanted(behind);
  if (!b) return;
  /* close to an end the end itself is meant */
  const p = around > 0.98 ? 1 : around < 0.02 ? 0 : around, was = b.to - b.from, len = clamp(was * factor, LEAST_SPAN, 60 * DAY), at = b.from + was * p;
  go(at - len * p, at + len * (1 - p), was, b.end);
}
/** Back (below 0) or on, by a share of what is shown. After the present there is nothing. */
export function panTime(by: number, behind = 0): void {
  const b = wanted(behind);
  if (b && (by < 0 || b.to < b.end - 500)) go(b.from + by * (b.to - b.from), b.to + by * (b.to - b.from), b.to - b.from, b.end, by > 0);
}
/** One turn of the wheel in pixels: some browsers count lines or pages. */
const pixels = (e: WheelEvent): [x: number, y: number] => { const k = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1; return [e.deltaX * k, e.deltaY * k]; };
/** By how much a turn of the wheel, or a pinch, brings something nearer (below 1) or farther. */
export const nearer = (e: WheelEvent): number => { const [, y] = pixels(e); return Math.exp(e.ctrlKey || e.metaKey ? clamp(y, -25, 25) * 0.012 : clamp(y, -150, 150) * 0.0022); };
let way: "zoom" | "pan" | null = null, wayAt = -1e9;
/** The wheel over a chart that shows time: with Ctrl, or as a pinch, it zooms around the pointer, sideways or with Shift it moves through time.
 * `alone`: it zooms without Ctrl too, where there is no page behind the chart that could be scrolled. */
export function turned(e: WheelEvent, around: number, width: number, alone: boolean, behind = 0): void {
  const [x, y] = pixels(e), now = performance.now();
  /* two fingers never move quite straight: as it has begun it goes on */
  if (e.ctrlKey || e.metaKey) way = "zoom"; else if (now - wayAt > 160) way = e.shiftKey || Math.abs(x) > Math.abs(y) ? "pan" : alone ? "zoom" : null;
  wayAt = now;
  if (!way) return;
  e.preventDefault();
  if (way === "pan") panTime((e.shiftKey && !x ? y : x) / Math.max(1, width), behind); else zoomTime(nearer(e), clamp(around, 0, 1), behind);
}
export const only = (id: Id | null): void => setView({ only: view.only === id ? null : id });
export const setPoll = (ms: number): void => { params.poll = ms; remember("local-llama-hud-poll", String(ms)); send({ type: "set", poll: ms }); };
export const setPaused = (on_: boolean): void => { if (on_) stopped = Math.min(Date.now(), state.frame?.live ? state.frame.to : Infinity); state.paused = on_; send({ type: "set", paused: on_ }); on.pause.tell(); if (on_) setTimeout(() => { if (state.paused) giveUp(); }, 1500); else void hold().then(() => { claimedAt = 0; renewClaim(); }); };

/* ── the moment under the pointer, on every chart at once ── */
export const hover = {
  t: null as number | null,
  /** The chart it comes from. */
  by: null as object | null,
  /** A stretch that is pointed at in a table: when it ran and, once the engine has answered, the averages. */
  span: null as SpanFacts | null,
};
export function setHover(t: number | null, by: object | null = null): void {
  if (hover.t === t && hover.by === by) return;
  hover.t = t;
  hover.by = by;
  on.hover.tell();
}
let spanAsked = 0;
export function pointAt(q: { t?: number; ids?: number[]; from?: number; to?: number } | null): void {
  const mine = ++spanAsked;
  if (!q) { if (hover.span) { hover.span = null; on.hover.tell(); } return; }
  void ask<SpanFacts>({ about: "span", ...q }).then((a) => { if (mine === spanAsked && a) { hover.span = a; on.hover.tell(); } });
}

/** The event at a moment, as a line of a note. `near` = how many ms beside it still count. */
export function eventAt(t: number, near: number): string { const e = state.events?.events.find((q) => t > q.t - near && t < Math.max(q.t, q.end) + near); return e ? e.label + (e.text ? ": " + e.text : "") : ""; }

/* ── pins ── */
export interface Pin { n: number; t: number; what: string; text: string }
const PINS = "local-llama-hud-pins|" + params.server;
export let pins: Pin[] = readPins();
function readPins(): Pin[] {
  try { const l = JSON.parse(recall(PINS) ?? "[]"); return Array.isArray(l) ? l.filter((p) => p && p.t > Date.now() - 60 * DAY && p.n > 0) : []; } catch { return []; }
}
export function setPins(list: Pin[]): void { pins = list.sort((a, b) => a.t - b.t).slice(-50); remember(PINS, JSON.stringify(pins)); on.pins.tell(); }
export const addPin = (t: number, what: string, text: string): void => setPins([...pins, { n: Math.max(0, ...pins.map((p) => p.n)) + 1, t: Math.round(t), what, text }]);
/** A click on a chart: a pin that is there goes, else there is a new one. `near` = how close counts as there, in ms. */
export function togglePin(t: number, near: number, what: string, text: string): void {
  const old = pins.filter((p) => Math.abs(p.t - t) <= near).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  if (old) setPins(pins.filter((p) => p !== old)); else addPin(t, what, text);
}

/* ── start ── */
export async function connect(source: string): Promise<void> {
  await hold();
  const store: [string, string][] = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith("local-llama-hud-")) store.push([k, localStorage.getItem(k)!]); } } catch { /* private mode: nothing is kept */ }
  writer = claim();
  const start: ToEngine = { type: "start", params, store, writer, hidden: document.hidden, view };
  let worker: Worker | null = null, heard = false;
  /** Where no worker is allowed the page does the sums itself: the same code, only slower. */
  const inPage = () => {
    if (heard) return;
    heard = true;
    worker?.terminate();
    worker = null;
    const port: { send: (m: FromEngine) => void; receive?: (m: ToEngine) => void } = { send: receive };
    (globalThis as unknown as { enginePort: typeof port }).enginePort = port;
    const s = document.createElement("script");
    s.textContent = source;
    document.head.append(s);
    send = (m) => port.receive?.(m);
    send({ ...start, view: { ...view } });
  };
  try {
    worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })), { name: "engine" });
    worker.onmessage = (e: MessageEvent<FromEngine>) => { heard = true; receive(e.data); };
    worker.onerror = (e) => { if (!heard) { e.preventDefault(); inPage(); } };
    send = (m) => worker?.postMessage(m);
    send(start);
    /* a worker that was refused without a word */
    setTimeout(inPage, 8000);
  } catch { inPage(); }

  document.addEventListener("visibilitychange", () => send({ type: "set", hidden: document.hidden }));
  window.addEventListener("storage", (e) => {
    if (!e.key?.startsWith("local-llama-hud-") || e.key === CLAIM) return;
    if (e.key === PINS) { pins = readPins(); on.pins.tell(); return; }
    send({ type: "store", key: e.key, value: e.newValue });
  });
  window.addEventListener("pagehide", () => {
    send({ type: "flush" });
    giveUp();
  });
  /* back from the browser's cache */
  window.addEventListener("pageshow", (e) => { if (e.persisted) void hold().then(renewClaim); });
}
