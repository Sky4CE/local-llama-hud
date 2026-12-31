/* The long history, in the browser's database: every finished request, and one record for every minute with the
 * average, the highest and the lowest value of each series; after two days five minutes share a record.
 * The readings of the last six hours are in a small database of their own: they survive a crash and a new tab
 * too. Beside them lies a copy of the totals, which otherwise are only in localStorage. */
import { brief, DAY, HOUR, maxOf, MINUTE, minOf, sumOf, together, type Span } from "../shared/base.ts";
import { SENSORS } from "../shared/sensors.ts";
import { bump, env, hasMonitor, keep, KEYS, owner } from "./env.ts";
import { hwTable } from "./hardware.ts";
import { liveTable } from "./live.ts";
import { addRow, allIsNew, markSides, promptOf, rowKey, rows, rowsDuring, rowsIn, ROWS_DAYS, setRows, SPEAKS, startOf, genSeconds } from "./rows.ts";
import { longRecord, speedRecord } from "./speed.ts";
import { loadStats, taskById } from "./stats.ts";
import { isSummary } from "./talks.ts";
import { Table } from "./table.ts";
import type { Bucket, Row } from "./types.ts";
import { runningWork } from "./work.ts";

const FINE_DAYS = 2, COARSE = 5 * MINUTE;
/** `near` = the last day is there already, `ready` = all of it. */
export const archive = { near: false, ready: false, lastT: 0, first: Infinity };

/* ── series ── */
const RATES = ["predicted_tps", "prompt_tps", "draft_accept", "cache_share"] as const;
const LEVELS = new Set(["processing", "deferred", "busy_slots", "n_tokens_max"]);
type Kind = "rate" | "total" | "level";
/** rate [average, highest, lowest, count], total [last, growth], level [average, highest, lowest, share of time above zero] or just [value] */
const kindOf = (id: string): Kind => ((RATES as readonly string[]).includes(id) ? "rate" : LEVELS.has(id) || id.startsWith("hw_") ? "level" : "total");
/** Those that are looked at over long periods, each with its average, highest and lowest value. */
const KEPT: readonly string[] = [...RATES, "processing", ...SENSORS.map((s) => s.id)];
const place = new Map(KEPT.map((id, i) => [id, 1 + i * 3]));
/** Moments are the middle of each record; the first column is its length. */
export const records = new Table(1 + KEPT.length * 3, 2048);
export const recordColumn = (id: string): number => place.get(id)!;

function valuesFor(b: Bucket): Float32Array {
  const v = new Float32Array(records.width).fill(NaN);
  v[0] = b.w;
  for (const id in b.s) {
    const c = place.get(id), a = b.s[id]!;
    if (c === undefined || (!hasMonitor() && id.startsWith("hw_"))) continue;
    v[c] = a[0]!;
    v[c + 1] = a.length > 1 ? a[1]! : a[0]!;
    v[c + 2] = a.length > 1 ? a[2]! : a[0]!;
  }
  return v;
}
function addRecord(b: Bucket, to = records): void {
  to.push(b.t + b.w / 2, valuesFor(b));
  archive.lastT = b.t;
  archive.first = Math.min(archive.first, b.t);
}
longRecord.extremes = (kind, from, to) => {
  const c = recordColumn(kind === "gen" ? "predicted_tps" : "prompt_tps"), up = records.cols[c + 1]!, down = records.cols[c + 2]!;
  let hi = -Infinity, lo = Infinity;
  for (let i = records.at(from), b = records.at(to + 1); i < b; i++) { if (up[i]! > hi) hi = up[i]!; if (down[i]! > 0 && down[i]! < lo) lo = down[i]!; }
  return { hi, lo, last: archive.lastT ? archive.lastT + MINUTE : 0 };
};

/* ── the databases ── */
const opened = new Map<string, Promise<IDBDatabase | null>>();
function database(name: string, stores: string[]): Promise<IDBDatabase | null> {
  let p = opened.get(name);
  if (!p) opened.set(name, p = new Promise((ok) => {
    try {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => { for (const s of stores) r.result.createObjectStore(s); };
      /* closed by the browser, as when its data are cleared, or not opened at all: whoever needs it next tries again */
      const again = () => { opened.delete(name); };
      r.onsuccess = () => { r.result.onclose = again; r.result.onversionchange = () => { r.result.close(); again(); }; ok(r.result); };
      r.onerror = r.onblocked = () => { again(); ok(null); };
    } catch { ok(null); }                                                        /* blocked: long periods last as long as the page */
  }));
  return p;
}
const history = () => database("local-llama-hud", ["buckets", "requests"]);
const recent = () => database("local-llama-hud-recent", ["recent"]);
const between = (a: number, b: number): IDBKeyRange => IDBKeyRange.bound([owner(), a], [owner(), b]);
const all = <T>(db: IDBDatabase, store: string, range: IDBKeyRange | IDBValidKey): Promise<T[]> => new Promise((ok, fail) => {
  const r = db.transaction(store).objectStore(store).getAll(range);
  r.onsuccess = () => ok(r.result as T[]);
  r.onerror = () => fail(r.error);
});
async function put(store: string, list: { t: number }[]): Promise<void> {
  const db = await history();
  if (!db || !list.length || !env.writer) return;
  try {
    const os = db.transaction(store, "readwrite", { durability: "relaxed" }).objectStore(store);
    for (const x of list) os.put(x, [owner(), x.t]);
  } catch { /* full or closed: the page goes on without it */ }
}
export const writeRows = (list: Row[]): void => { void put("requests", list); };
const writeBuckets = (list: Bucket[]): void => { void put("buckets", list); };

/** The last day comes first: it is there at once, however long the history is. */
export async function loadArchive(near: () => void): Promise<void> {
  const db = await history(), now = Date.now(), day = now - DAY;
  let stored: Row[] = [];
  if (db) try {
    const [minutes, late] = await Promise.all([all<Bucket>(db, "buckets", between(day, Infinity)), all<Row>(db, "requests", between(day, Infinity))]);
    for (const b of minutes) addRecord(b);
    setRows([...late, ...unknown(late)]);
    archive.near = true;
    near();
    if (env.writer) await compact(db, now).catch(() => {});                      /* no room on the disk: they stay as they are until the next time */
    const whole = new Table(records.width, 4096);
    archive.first = Infinity;
    /* in parts, so the readings of now are not held up */
    for (let d = ROWS_DAYS; d >= 0; d -= 10) for (const b of await all<Bucket>(db, "buckets", between(now - d * DAY, d ? now - (d - 10) * DAY - 1 : Infinity))) addRecord(b, whole);
    records.adopt(whole);
    stored = await all<Row>(db, "requests", between(now - ROWS_DAYS * DAY, day - 1));
  } catch { /* unreadable: go on with what there is */ }
  /* what has come in meanwhile */
  setRows([...stored, ...unknown(stored)]);
  markSides();
  archive.near = archive.ready = true;
  bump("archive");
}
/** From when on there may be requests of which this tab does not know yet whose they are. */
let since = Infinity;
/** Only one tab counts, and only that one finds out whose a request is. The others read it from what it has stored. `from` = when the first of those that have just come in has ended:
 * after some days without the page these can be thousands, and the tab that counts may need longer for them than this one waits. */
export async function adoptRows(from = Infinity): Promise<void> {
  since = Math.min(since, from);
  /* what it has found out since about those that are known: a summary that was none, an agent that got its chat */
  let any = false;
  if (!env.writer) for (const x of rows.slice(-400)) {
    const v = taskById(x.conv);
    if (!v || (isSummary(v) === !!x.sum && (v.boss ?? null) === (x.boss ?? null))) continue;
    if (isSummary(v)) x.sum = 1; else delete x.sum;
    if (v.boss) x.boss = v.boss; else delete x.boss;
    any = true;
  }
  const open = rows.filter((x, i) => (i > rows.length - 400 || x.t >= since) && x.conv === null), db = open.length && !env.writer ? await history() : null;
  if (!open.length) since = Infinity;
  const tell = () => { if (any) { allIsNew(); bump("rows"); bump("tasks"); } };
  if (!db) { tell(); return; }
  const stored = new Map((await all<Row>(db, "requests", between(open[0]!.t - 10_000, Infinity)).catch(() => [])).map((x) => [rowKey(x), x]));
  for (const x of open) { const y = stored.get(rowKey(x)); if (y?.conv) { Object.assign(x, y, { t: x.t }); any = true; } }
  tell();
}
/** Requests that another tab has stored while this one did not look. Without a log both have seen the others, each at a moment of its own: `seen` = when this one has looked last. */
export async function foundRows(seen: number): Promise<void> {
  const db = await history(), list = db && archive.ready ? await all<Row>(db, "requests", between((rows.at(-1)?.t ?? 0) - HOUR, Infinity)).catch(() => []) : [], have = new Set(rows.map(rowKey));
  for (const x of list) if ((x.log || x.t > seen) && !have.has(rowKey(x))) addRow(x);
}
/** Those in memory that are not in a list. */
const unknown = (list: Row[]): Row[] => { const have = new Set(list.map(rowKey)); return rows.filter((x) => !have.has(rowKey(x))); };
/** Minutes older than two days become records of five; what is too old goes. */
async function compact(db: IDBDatabase, now: number): Promise<void> {
  const until = Math.floor((now - FINE_DAYS * DAY) / COARSE) * COARSE, since = Number(env.store.get(KEYS.compacted())) || 0;
  if (until <= since) return;
  const groups = Map.groupBy(await all<Bucket>(db, "buckets", between(since, until - 1)), (b) => Math.floor(b.t / COARSE) * COARSE);
  await new Promise<void>((ok, fail) => {
    const tx = db.transaction(["buckets", "requests"], "readwrite"), os = tx.objectStore("buckets");
    os.delete(between(since, until - 1));
    for (const [k, list] of groups) os.put(merge(list, k, COARSE), [owner(), k]);
    for (const s of ["buckets", "requests"]) tx.objectStore(s).delete(between(0, now - ROWS_DAYS * DAY));
    tx.oncomplete = () => ok();
    tx.onerror = tx.onabort = () => fail(tx.error);
  });
  keep(KEYS.compacted(), String(until));
}
export function merge(list: Bucket[], t: number, w: number): Bucket {
  const s: Bucket["s"] = {}, length = sumOf(list, (b) => b.w);
  for (const id of new Set(list.flatMap((b) => Object.keys(b.s)))) {
    const own = list.filter((b) => b.s[id]), v = own.map((b) => b.s[id]!), hi = maxOf(v, (a) => a[1] ?? a[0]!), lo = minOf(v, (a) => a[2] ?? a[0]!), mean = sumOf(own, (b) => b.s[id]![0]! * b.w) / sumOf(own, (b) => b.w);
    if (kindOf(id) === "total") s[id] = [v[v.length - 1]![0]!, +sumOf(v, (a) => a[1] ?? 0).toFixed(3)];
    else if (kindOf(id) === "rate") { const n = sumOf(v, (a) => a[3] ?? 0); s[id] = [brief(n ? sumOf(v, (a) => a[0]! * (a[3] ?? 0)) / n : mean), hi, lo, n]; }
    else s[id] = hi === lo ? [hi] : [brief(mean), hi, lo, +(sumOf(own, (b) => (b.s[id]!.length > 1 ? b.s[id]![3]! : b.s[id]![0]! > 0 ? 1 : 0) * b.w) / length).toFixed(3)];
  }
  /* it may have been watched for a part of the time only */
  return length < w ? { t: list[0]!.t, w: length, s } : { t, w, s };
}

/* ── a finished minute becomes a record ── */
/** What the requests say about it; null if there were none. */
function fromRows(m: number, now: number): Bucket["s"] | null {
  const end = m + MINUTE, during = rowsDuring(m, end), work = now - end < HOUR ? runningWork(now).filter((g) => g.from < end) : [], s: Bucket["s"] = {};
  if (!during.length && !work.length && liveTable.at(m) === liveTable.at(end)) return null;
  const done = rowsIn(m, end - 1), put_ = (id: string, v: number[], more: { hi: number; lo: number; list: number[] }) => {
    const base = v.length ? v : more.list;
    if (base.length) s[id] = [brief(sumOf(base, (x) => x) / base.length), brief(Math.max(maxOf(v, (x) => x), more.hi)), brief(Number.isFinite(more.lo) ? more.lo : minOf(v, (x) => x)), v.length];
  };
  for (const [id, kind] of [["predicted_tps", "gen"], ["prompt_tps", "read"]] as const) {
    const near = rowsIn(m - HOUR, end), worth = (x: Row) => SPEAKS[kind](x) || !near.some(SPEAKS[kind]), r = speedRecord(kind, m, end - 1);
    const v = done.filter(worth).map((x) => (kind === "gen" ? (x.gen >= 5 ? x.tps : 0) : x.read > 0 && x.readSec > 0 ? x.read / x.readSec : 0)).filter((n) => n > 0);
    put_(id, v, { hi: r.hi, lo: r.lo, list: r.list.map((p) => p.v) });
  }
  const main = done.filter((x) => !x.side), none = { hi: -Infinity, lo: Infinity, list: [] };
  put_("draft_accept", main.filter((x) => x.draft !== null).map((x) => Math.max(0.01, x.draft!)), none);
  put_("cache_share", main.filter((x) => promptOf(x) > 0).map((x) => Math.max(0.01, (x.cached || 0) / promptOf(x) * 100)), none);
  const spans: Span[] = [...during.map((x) => [Math.max(m, startOf(x)), Math.min(end, x.t)] as const), ...work.map((g) => [Math.max(m, g.from), end] as const)], { union, sum, most } = together(spans);
  s["processing"] = !union ? [0] : [brief(sum / MINUTE), most, union >= MINUTE - 1 ? 1 : 0, +(union / MINUTE).toFixed(3)];
  const totals = { predicted_total: sumOf(done, (x) => x.gen), predicted_seconds_total: sumOf(done, genSeconds), prompt_total: sumOf(done, (x) => x.read), prompt_seconds_total: sumOf(done, (x) => x.readSec), cached_total: sumOf(done, (x) => x.cached || 0),
    prompt_all_total: sumOf(done, promptOf), draft_accepted_total: sumOf(done, (x) => x.acc ?? 0), draft_tokens_total: sumOf(done, (x) => (x.acc && x.draft ? x.acc / x.draft * 100 : 0)) };
  for (const [id, up] of Object.entries(totals)) if (up > 0) s[id] = [+up.toFixed(3), +up.toFixed(3)];
  return s;
}
function fromSensors(m: number): Bucket["s"] {
  const s: Bucket["s"] = {}, a = hwTable.at(m), b = hwTable.at(m + MINUTE);
  if (a < b) SENSORS.forEach((c, k) => {
    const col = hwTable.cols[k]!;
    let sum = 0, n = 0, hi = -Infinity, lo = Infinity, on = 0;
    for (let i = a; i < b; i++) { const v = col[i]!; if (Number.isNaN(v)) continue; sum += v; n++; if (v > hi) hi = v; if (v < lo) lo = v; if (v > 0) on++; }
    if (n) s[c.id] = hi === lo ? [brief(hi)] : [brief(sum / n), brief(hi), brief(lo), +(on / n).toFixed(3)];
  });
  return s;
}
/** Turns finished minutes into records. Called often, works once a minute. */
export function roll(now: number): void {
  if (!archive.ready) return;
  const first = Math.min(hwTable.first, liveTable.first, rows[0]?.t ?? Infinity);
  let m = Math.max(archive.lastT ? archive.lastT + MINUTE : 0, Number.isFinite(first) ? Math.floor(first / MINUTE) * MINUTE : now);
  m = Math.ceil(m / MINUTE) * MINUTE;
  const made: Bucket[] = [], blank: number[] = [];
  for (; m + MINUTE <= now - 3000; m += MINUTE) {
    const own = fromSensors(m), s = { ...own, ...fromRows(m, now) };
    if (hasMonitor() && !Object.keys(own).length) blank.push(m);
    else if (Object.keys(s).length) { const b = { t: m, w: MINUTE, s }; addRecord(b); made.push(b); }
    archive.lastT = m;
  }
  if (made.length) { bump("archive"); writeBuckets(made); }
  /* while this tab was paused another one may have looked at the sensors: what that has stored of these minutes stays */
  if (blank.length) void remake(blank, now);
}
/** Requests that came to be known late, after the computer had slept: their minutes are made anew. */
export async function touch(late: Row[], now: number): Promise<void> {
  const minutes = new Set<number>();
  for (const x of late) if (x.t < archive.lastT + MINUTE) for (let m = Math.floor(startOf(x) / MINUTE) * MINUTE; m <= Math.min(x.t, archive.lastT); m += MINUTE) minutes.add(m);
  if (minutes.size) await remake([...minutes].sort((a, b) => a - b), now);
}
/** Of what is stored of these minutes only what the requests tell is new. */
async function remake(minutes: number[], now: number): Promise<void> {
  const db = await history(), made: Bucket[] = [], stored = new Map((db ? await all<Bucket>(db, "buckets", between(minutes[0]!, minutes.at(-1)!)).catch(() => []) : []).map((b) => [b.t, b.s]));
  for (const m of minutes) {
    const s = { ...stored.get(m), ...fromRows(m, now) }, b = { t: m, w: MINUTE, s }, i = records.at(m), v = valuesFor(b);
    if (!Object.keys(s).length) continue;
    made.push(b);
    if (i < records.end && records.t[i]! < m + MINUTE) for (let c = 0; c < records.width; c++) { if (!Number.isNaN(v[c]!)) records.cols[c]![i] = v[c]!; }
    else insert(m + MINUTE / 2, v);
  }
  if (!made.length) return;
  bump("archive");
  writeBuckets(made);
}
function insert(time: number, v: Float32Array): void {
  const i = records.at(time), last = records.t[records.end - 1], end = Array.from(records.cols, (c) => c[records.end - 1]!);
  if (i >= records.end || last === undefined) { records.push(time, v); return; }
  records.push(last, end);
  records.t.copyWithin(i + 1, i, records.end - 1);
  records.t[i] = time;
  records.cols.forEach((c, k) => { c.copyWithin(i + 1, i, records.end - 1); c[i] = v[k]!; });
}
/** Deleted here or in another tab. */
export function forgetHistory(): void {
  records.clear();
  setRows([]);
  archive.lastT = 0;
  archive.first = Infinity;
  bump("archive");
}
export async function erase(): Promise<void> {
  const db = await history(), near = await recent();
  forgetHistory();
  if (db) for (const s of ["buckets", "requests"]) db.transaction(s, "readwrite").objectStore(s).delete(between(0, Infinity));
  near?.transaction("recent", "readwrite").objectStore("recent").delete(between(0, Infinity));
}

/* ── the readings of the last hours ── */
interface Chunk { hw?: { t: Float64Array; cols: Float32Array[] }; live?: { t: Float64Array; cols: Float32Array[] } }
const piece = (x: Table, from: number, to: number) => { const a = x.at(from), b = x.at(to); return a < b ? { t: x.t.slice(a, b), cols: x.cols.map((c) => c.slice(a, b)) } : undefined; };
let saved = 0, copied = "";
/** The place of the copy among the minutes: a text, so no stretch of time ever includes it. */
const COPY = (): IDBValidKey => [owner(), "stats"];
/** The minute that is running is written over a few times, so little is lost when the page is closed. */
export async function saveRecent(now: number, closing = false): Promise<void> {
  if (!env.writer) return;
  const db = await recent(), first = Math.max(Math.floor(saved / MINUTE), Math.floor(now / MINUTE) - 360), last = Math.floor(now / MINUTE), totals = env.store.get(KEYS.stats()) ?? "";
  if (!db) return;
  try {
    const tx = db.transaction("recent", "readwrite", { durability: "relaxed" }), os = tx.objectStore("recent");
    for (let m = saved ? first : last; m <= last; m++) {
      const hw = piece(hwTable, m * MINUTE, (m + 1) * MINUTE), live = piece(liveTable, m * MINUTE, (m + 1) * MINUTE);
      if (hw || live) os.put({ ...(hw ? { hw } : {}), ...(live ? { live } : {}) } satisfies Chunk, [owner(), m]);
    }
    if (Math.floor(saved / HOUR) !== Math.floor(now / HOUR)) os.delete(between(0, last - 361));
    if (totals && totals !== copied && (closing || Math.floor(saved / MINUTE) !== last)) { os.put(totals, COPY()); copied = totals; }
    /* at once: the page may be closing */
    tx.commit();
    saved = now;
  } catch { /* full or closed */ }
}
/** How many requests are counted in it. The number only ever grows, so it tells which of two is newer. */
const countedIn = (text: string | undefined): number => { try { return (JSON.parse(text ?? "null") as { all?: { n?: number } } | null)?.all?.n ?? -1; } catch { return -1; } };
/** The page could not write down the last ones when it was closed, or the browser has lost them. */
export function restoreTotals(text: string | undefined): void {
  if (!env.writer || !text || countedIn(text) <= countedIn(env.store.get(KEYS.stats()))) return;
  keep(KEYS.stats(), text);
  loadStats();
}
/** The totals as the tab that counted has put them into the database last. */
export async function copyOfTotals(): Promise<string | undefined> { const db = await recent(); return db ? all<string>(db, "recent", COPY()).then((list) => list[0], () => undefined) : undefined; }
/** Before the first reading of this page. */
export async function loadRecent(now: number): Promise<void> {
  const db = await recent();
  if (!db) return;
  try {
    restoreTotals(await copyOfTotals());
    for (const c of await all<Chunk>(db, "recent", between(Math.floor(now / MINUTE) - 360, Infinity))) for (const [table, part] of [[hwTable, c.hw], [liveTable, c.live]] as const) {
      if (!part || part.cols.length !== table.width || (table === hwTable && !hasMonitor())) continue;
      for (let i = 0; i < part.t.length; i++) if (part.t[i]! > table.last && part.t[i]! < now) table.push(part.t[i]!, part.cols.map((q) => q[i]!));
    }
  } catch { /* unreadable */ }
}
