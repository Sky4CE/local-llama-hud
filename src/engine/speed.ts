/* The speed of all slots together, second by second. "Now" is the speed of the last second, and every reading
 * of it is kept. The chart, its highest and its lowest value are made of these same readings: they never say
 * less than what was to be seen. Where there are none, because the page was closed or a request was over too
 * soon, the log fills in: it tells every three seconds how far a request has come. */
import { lowerBound, MINUTE, type Span } from "../shared/base.ts";
import { pollEvery } from "./env.ts";
import { knownUntil, LEAST_MS, liveTable, watch, watched, type Watched } from "./live.ts";
import { log } from "./logfile.ts";
import { partsOf, rows, rowsDuring, SPEAKS, speedParts, startOf, type Part, type SpeedKind } from "./rows.ts";
import { runningWork, speedSoFar, type Running } from "./work.ts";
import type { LogRequest, LogRun, Pace, Row } from "./types.ts";

/** Where only the log tells the speed: an average over four seconds. */
const CURVE_MS = 4000;
export const LONG = 361 * MINUTE;
export const isLong = (from: number, to: number): boolean => to - from > LONG;

/* ── what was generated (or read) at any moment by all requests together ── */
interface Stretch { a: number; b: number; v: number; n: number }
/** Stretches with running totals of the tokens and of the time it took. */
interface Sum { list: Stretch[]; tok: number[]; busy: number[] }
export interface Speed extends Sum { kind: SpeedKind; rows: Row[]; key: string }
type Step = [at: number, speed: number, count: number];

function sumUp(steps: Step[]): Sum {
  steps.sort((p, q) => p[0] - q[0]);
  const list: Stretch[] = [], tok = [0], busy = [0];
  let v = 0, n = 0;
  for (let i = 0; i < steps.length; i++) {
    const [at, dv, dn] = steps[i]!, next = steps[i + 1];
    n += dn;
    v = n ? v + dv : 0;
    if (!n || !next || next[0] - at < 0.5) continue;
    list.push({ a: at, b: next[0], v, n });
    tok.push(tok[tok.length - 1]! + v * (next[0] - at) / 1000);
    busy.push(busy[busy.length - 1]! + next[0] - at);
  }
  return { list, tok, busy };
}
let speeds: Speed[] = [];
/** What still runs and had begun by then: up to now, or as far as it is known. */
const runningBy = (time: number): Running[] => runningWork(knownUntil(Date.now())).filter((g) => g.from < time);
/** A finished request piece by piece, each with its speed: as it was seen, or as the log tells it, else its average. */
function* piecesOf(x: Row, kind: SpeedKind): Generator<[number, number, number]> {
  const list = x.pace?.[kind] ?? [];
  for (const p of partsOf(x)) if (p.kind === kind) {
    let at = p.from;
    for (let i = 0; i < list.length; i += 2) {
      const stop = i + 2 < list.length ? Math.min(p.to, x.t - list[i]!) : p.to;
      if (stop > at) yield [at, at = stop, list[i + 1]!];
    }
    if (!list.length) yield [p.from, p.to, kind === "gen" ? x.tps : x.read / x.readSec];
  }
}
/** A handful of tokens says little about the speed: such requests count only where there is nothing else. */
export function speedOf(kind: SpeedKind, from: number, to: number): Speed {
  const all: Row[] = [];
  for (let i = lowerBound(rows, from); i < rows.length && rows[i]!.t <= to + 60 * MINUTE; i++) if (startOf(rows[i]!) < to) all.push(rows[i]!);
  const told = all.filter(SPEAKS[kind]), list = told.length ? told : all, work = runningBy(to);
  const key = [kind, from, to, list.length, list[list.length - 1]?.t, ...work.map((g) => g.to)].join(), old = speeds.find((s) => s.key === key);
  if (old) return old;
  const steps: Step[] = [], add = (a: number, b: number, v: number) => { a = Math.max(a, from); b = Math.min(b, to); if (b > a && v >= 0) steps.push([a, v, 1], [b, -v, -1]); };
  for (const x of list) {
    if (kind === "gen" ? x.gen < 2 : !(x.read > 0 && x.readSec > 0)) continue;
    const v = kind === "gen" ? x.tps : x.read / x.readSec;
    /* of one that is only partly in there the average would say how fast it was somewhere else */
    if (x.t > to || startOf(x) < from) for (const [a, b, q] of piecesOf(x, kind)) add(a, b, q);
    else if (!x.holds) { const turn = startOf(x) + x.readSec * 1000; if (kind === "gen") add(turn, x.t, v); else add(startOf(x), turn, v); }
    else for (const p of partsOf(x)) if (p.kind === kind) add(p.from, p.to, v);
  }
  for (const g of work) for (const [a, b, v] of g.from < from || g.to > to ? fromMarks(g, kind) : speedSoFar(g, kind)) add(a, b, v);
  const out: Speed = { ...sumUp(steps), kind, key, rows: list };
  speeds = [out, ...speeds].slice(0, 8);
  return out;
}
/** The last stretch that has begun by then, or -1. */
function stretchAt(s: Sum, time: number): number {
  let lo = 0, hi = s.list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (s.list[m]!.a <= time) lo = m + 1; else hi = m; }
  return lo - 1;
}
/** What was generated up to a moment, and the ms that it took. */
function upTo(s: Sum, time: number): [tokens: number, ms: number] {
  const i = stretchAt(s, time), p = s.list[i];
  if (!p) return [0, 0];
  const ms = Math.min(time, p.b) - p.a;
  return [s.tok[i]! + p.v * ms / 1000, s.busy[i]! + ms];
}
/** Average speed while anything was generated between two moments, or null. */
export function speedBetween(s: Sum, a: number, b: number): number | null {
  const [t1, b1] = upTo(s, a), [t2, b2] = upTo(s, b);
  return b2 - b1 > 0.5 ? (t2 - t1) / (b2 - b1) * 1000 : null;
}
/** The same over several stretches together that do not lie over each other. */
export function speedOver(s: Sum, spans: readonly Span[]): number | null {
  let tokens = 0, ms = 0;
  for (const [a, b] of spans) { const [t1, b1] = upTo(s, a), [t2, b2] = upTo(s, b); tokens += t2 - t1; ms += b2 - b1; }
  return ms > 0.5 ? tokens / ms * 1000 : null;
}
const speedAt = (s: Sum, time: number): number => speedBetween(s, time - CURVE_MS / 2, time + CURVE_MS / 2) ?? 0;
/** When anything was generated (or read); pauses up to `join` ms belong to it. */
export function busyTimes(s: Sum, join: number): { a: number; b: number }[] {
  const out: { a: number; b: number }[] = [];
  for (const p of s.list) { const z = out[out.length - 1]; if (z && p.a - z.b <= join) z.b = p.b; else out.push({ a: p.a, b: p.b }); }
  return out;
}

/* ── second by second ── */
export interface Reading_ { t: number; v: number; ms?: number }
export interface Record_ { s: Speed; list: Reading_[]; hi: number; lo: number; key: string }
let records: Record_[] = [];
/** Of the time before today the minutes have kept their highest and lowest reading. */
export const longRecord = { extremes: (_kind: SpeedKind, _from: number, _to: number): { hi: number; lo: number; last: number } => ({ hi: -Infinity, lo: Infinity, last: 0 }) };
export function speedRecord(kind: SpeedKind, from: number, to: number): Record_ {
  const s = speedOf(kind, from, to), col = liveTable.cols[kind === "gen" ? 0 : 1]!, a = liveTable.at(from), b = liveTable.at(to + 1), key = [s.key, b - a, liveTable.t[b - 1]].join("/"), old = records.find((r) => r.key === key);
  if (old) return old;
  const out: Record_ = { s, list: [], hi: -Infinity, lo: Infinity, key }, { list } = out;
  const note = (hi: number, lo: number) => { if (hi > out.hi) out.hi = hi; if (lo < out.lo) out.lo = lo; };
  records = [out, ...records].slice(0, 6);
  /* prompts are mostly read within a second or two; for them the log is the better source, and the readings
   * only show how fast it went at best */
  const live: Reading_[] = [];
  for (let i = a; i < b; i++) { const v = col[i]!; if (Number.isNaN(v)) continue; if (kind === "gen") live.push({ t: liveTable.t[i]!, v }); else note(v, Infinity); }
  if (isLong(from, to)) {
    for (const p of s.list) { const v = speedAt(s, (p.a + p.b) / 2); note(v, v); }
    for (const p of live) note(p.v, p.v);
    const e = longRecord.extremes(kind, from, to), since = Math.max(from, e.last);
    note(e.hi, e.lo);
    if (since < to && !isLong(since, to)) { const r = speedRecord(kind, since, to); if (r.hi > 0) note(r.hi, r.lo); }
    return out;
  }
  const slack = Math.max(kind === "gen" ? LEAST_MS : 1000, pollEvery() * 1.3), windowMs = kind === "gen" ? 900 : 3000;
  let i = 0;
  for (const z of busyTimes(s, 1000)) {
    const n = list.length;
    let at = z.a;
    for (; i < live.length && live[i]!.t <= z.b + 300; i++) {
      const p = live[i]!, seen = p.t - windowMs - 100;                          /* a reading stands for the time before it */
      if (seen - at > slack) list.push(...fillIn(kind, at, seen));
      list.push(p);
      at = Math.max(at, p.t);
    }
    if (z.b - at > slack || list.length === n) list.push(...fillIn(kind, at, z.b));
  }
  for (; i < live.length; i++) list.push(live[i]!);
  for (const p of list) note(p.v, p.v);
  return out;
}
/** Stretches that were filled in from what is stored. */
const filled = new Map<string, { a: number; b: number; list: Reading_[] }>();
/** A request has come in, or all of them (no argument): what was filled in there is out of date. */
export function fillAnew(x?: Row): void {
  if (!x) { filled.clear(); speeds = []; return; }
  const start = startOf(x);
  for (const [key, q] of filled) if (q.b >= start && q.a <= x.t) filled.delete(key);
}
/** What is stored about a stretch without readings: once a second, or where the pieces of its requests end. */
function fillIn(kind: SpeedKind, a: number, b: number): Reading_[] {
  const key = kind + "/" + a + "/" + b, old = filled.get(key);
  if (old) return old.list;
  const from = a - CURVE_MS / 2, to = b + CURVE_MS / 2, steps: Step[] = [], out: Reading_[] = [], ends = new Set<number>();
  /* when a request ran of which only averages are known */
  const dim: [number, number][] = [];
  const add = (p: number, q: number, v: number) => { if (q > p && q > from && p < to) steps.push([p, v, 1], [q, -v, -1]); };
  for (const x of rowsDuring(from, to)) {
    if (kind === "gen" ? x.gen < 2 : !(x.read > 0 && x.readSec > 0)) continue;
    const paced = !!x.pace?.[kind]?.length;
    if (!(x.pace?.seen && paced)) dim.push([startOf(x), x.t]);
    for (const [p, q, v] of piecesOf(x, kind)) { add(p, q, v); if (paced) ends.add(q); }
  }
  const open = runningBy(to);
  for (const g of open) { dim.push([g.from, g.to]); for (const [p, q, v] of fromMarks(g, kind)) add(p, q, v); }
  /* averages of whole requests side by side would jump with every one that comes or goes */
  const f = sumUp(steps), near = (time: number) => dim.some(([q, r]) => q < time + CURVE_MS / 2 && r > time - CURVE_MS / 2);
  const beside = (time: number) => { for (let i = Math.max(0, stretchAt(f, time - CURVE_MS / 2)); i < f.list.length && f.list[i]!.a < time + CURVE_MS / 2; i++) if (f.list[i]!.n > 1) return true; return false; };
  const put = (time: number) => {
    const p = f.list[stretchAt(f, time)];
    if (!p || time > p.b + 1) return;
    const v = near(time) && beside(time) ? speedAt(f, time) : time - a < 1000 ? speedBetween(f, a, a + 1000) : speedBetween(f, time - 1000, time);
    if (v !== null) out.push({ t: time, v, ms: 1000 });
  };
  put(a);
  if (dim.length) for (let time = Math.floor(a / 1000) * 1000 + 1000; time < b; time += 1000) ends.add(time);
  for (const time of [...ends].sort((p, q) => p - q)) if (time > a && time < b) put(time);
  if (b > a) put(b);
  if (filled.size > 4000) filled.clear();
  if (!open.length) filled.set(key, { a: from, b: to, list: out });
  return out;
}
/** The speed of a running request from mark to mark of the log: [[from, to, speed]] */
function fromMarks(g: Running, kind: SpeedKind): [number, number, number][] {
  const parts = g.parts.filter((p) => p.kind === kind), start = g.run?.start ?? null, marks = g.open && start !== null ? g.open.marks[kind] : [], all = kind === "gen" ? g.gen : g.read;
  if (!parts.length) return [];
  const out: [number, number, number][] = [], over = parts[parts.length - 1]!.to, end = Math.min(over, watch.slotsAt);
  let a = parts[0]!.from, n = kind === "gen" ? g.gen0 : g.read0;
  const piece = (time: number, m: number) => {
    const own = parts.map((p) => [Math.max(a, p.from), Math.min(time, p.to)] as const).filter(([p, q]) => q > p), ms = own.reduce((k, [p, q]) => k + q - p, 0);
    if (ms < 500 || m < n) return;                                             /* too short to tell anything: it goes with the next one */
    for (const [p, q] of own) out.push([p, q, (m - n) / ms * 1000]);
    a = time;
    n = m;
  };
  for (let i = 0; i < marks.length; i += 2) if (start! + marks[i]! < end - 700) piece(start! + marks[i]!, marks[i + 1]!);
  if (out.length) { piece(end, all); out[out.length - 1]![1] = Math.max(out[out.length - 1]![1], over); }
  const flat = speedSoFar(g, kind)[0]?.[2] ?? 0;
  return out.length ? out : parts.map((p) => [p.from, p.to, flat]);
}

/* ── the figures of a period ── */
export interface SpeedFacts { avg: number; hi: number; lo: number; n: number; per: number; many: number }
/** Average of all together and of a single request, how many at once, highest and lowest. */
export function speedFacts(kind: SpeedKind, from: number, to: number): SpeedFacts | null {
  const s = speedOf(kind, from, to), avg = speedBetween(s, from, to);
  if (avg === null) return null;
  const r = speedRecord(kind, from, to), list = s.rows.filter((x) => x.t <= to);
  const many = s.list.reduce((a, p) => a + (p.b - p.a) * p.n, 0) / s.busy[s.list.length]!;
  let top = Math.max(r.hi, avg);
  for (const x of list) {
    const [n, sec] = speedParts(x, kind);
    if (sec > 0 && n > 1 && startOf(x) >= from) top = Math.max(top, n / sec);   /* all together were at least as fast as one of them. The first token takes no time */
  }
  return { avg, hi: top, lo: Math.min(r.lo, avg), n: list.length, per: avg / many, many };
}

/* ── the curve ── */
export interface Zone { a: number; b: number; points: { t: number; v: number; hi?: number; lo?: number }[] }
/** Stretches without a longer pause. Every reading, as long as there is room for them; else columns with the
 * average, the highest and the lowest of them. The columns are tied to the clock and their width only
 * doubles, so nothing jumps while the chart moves on. */
export function speedCurve(kind: SpeedKind, from: number, to: number, width: number): Zone[] {
  const r = speedRecord(kind, from, to), px = (to - from) / Math.max(1, width), step = px * 1.5 <= 250 ? 0 : 250 * 2 ** Math.ceil(Math.log2(px * 1.5 / 250)), join = Math.max(1500, step * 3);
  type Open = { a: number; b: number; list: Reading_[] };
  const zones: Open[] = busyTimes(r.s, join).map((z) => ({ ...z, list: [] })), apart: Open[] = [];
  let i = 0;
  for (const p of r.list) {
    while (i < zones.length && zones[i]!.b + 500 < p.t) i++;
    let z = zones[i];
    if (!z || p.t < z.a - 500) {                                               /* seen here, but not known to the log */
      z = apart[apart.length - 1];
      if (!z || p.t - z.b > join) apart.push(z = { a: p.t - 500, b: p.t, list: [] });
    }
    z.list.push(p);
    z.b = Math.max(z.b, p.t);
  }
  return [...zones, ...apart].filter((z) => z.list.length).sort((p, q) => p.a - q.a).map((z) => {
    const own = step ? columnsOf(z, step) : z.list.filter((p) => p.t > z.a && p.t < z.b), first = own[0] ?? z.list[0]!, last = own[own.length - 1] ?? first;
    return { a: z.a, b: z.b, points: [{ ...first, t: z.a }, ...own, { ...last, t: z.b }] };
  });
}
function columnsOf(z: { a: number; b: number; list: Reading_[] }, step: number): Zone["points"] {
  const cols: { k: number; sum: number; ms: number; hi: number; lo: number }[] = [];
  let was = z.a, c: (typeof cols)[number] | null = null;
  for (const p of z.list) {
    const k = Math.floor(p.t / step), ms = p.ms ?? Math.min(1500, Math.max(1, p.t - was));
    if (!c || c.k !== k) cols.push(c = { k, sum: 0, ms: 0, hi: -Infinity, lo: Infinity });
    c.sum += p.v * ms;
    c.ms += ms;
    if (p.v > c.hi) c.hi = p.v;
    if (p.v < c.lo) c.lo = p.v;
    was = p.t;
  }
  /* the line is calm, an average with the columns beside it; how far it went up and down shows around it */
  return cols.map((q, i) => {
    let { sum, ms } = q;
    for (const o of [cols[i - 1], cols[i + 1]]) if (o && Math.abs(o.k - q.k) === 1) { sum += o.sum; ms += o.ms; }
    return { t: Math.max(z.a, Math.min(z.b, (q.k + 0.5) * step)), v: sum / ms, hi: q.hi, lo: q.lo };
  });
}

/* ── the speed of one request, as it is stored with it ── */
/** Second by second where this page was watching, else from the marks that the log has every three seconds. */
export function paceFor(run: LogRun, r: LogRequest, x: Row): Pace | null {
  const out: Pace = {}, shift = x.t - r.done!, parts = partsOf(x);
  for (const [kind, total] of [["gen", x.gen], ["read", x.read]] as const) {
    const mine: Part[] = parts.filter((p) => p.kind === kind), told: [number, number][] = [], seen = kind === "gen" && run === log.run ? watched.get(r.task) : undefined, own = seen && seen.list.length > 1 ? cutsOf(seen) : [];
    for (let i = 0; i < r.marks[kind].length; i += 2) if (r.marks[kind][i + 1]! < total) told.push([shift + r.marks[kind][i]!, r.marks[kind][i + 1]!]);
    if (!mine.length || (!told.length && own.length < 2)) continue;
    const start = mine[0]!.from, end = mine[mine.length - 1]!.to, a = own[0]?.[0] ?? Infinity, b = own[own.length - 1]?.[0] ?? -Infinity, list: number[] = [];
    const worked = (from: number, to: number) => mine.reduce((k, p) => k + Math.max(0, Math.min(to, p.to) - Math.max(from, p.from)), 0);
    let at = start, n = 0;
    /* the clocks of this page and of the log differ a little: at the ends the nearest speed holds */
    if (a - start < 900) [at, n] = own[0]!;
    const cuts = [...told.filter((p) => p[0] < a - 900), ...own, ...(own.length ? told.filter((p) => p[0] > b + 900) : [])];
    if (end - b > 900) cuts.push([end, total]);
    for (const [time, m] of cuts) {
      const ms = worked(at, time);
      if (ms < 400 || m < n) continue;
      list.push(Math.max(0, Math.round(x.t - time)), +((m - n) / ms * 1000).toPrecision(3));
      at = time;
      n = m;
    }
    if (list.length > 2) out[kind] = list;
    if (own.length && b - a > (end - start) / 2) out.seen = 1;
  }
  watched.delete(r.task);
  return out.gen || out.read ? out : null;
}
/** Token counts about a second apart; the second in which the most came stays whole. */
function cutsOf({ list, a, b }: Watched): [number, number][] {
  const end = list.length - 1, step = Math.max(950, (list[end]!.t - list[0]!.t) / 120), i = a ? Math.max(0, list.indexOf(a)) : 0, j = b ? Math.max(i, list.indexOf(b)) : i, out = i === j ? [list[i]!] : [list[i]!, list[j]!];
  for (let k = i - 1; k >= 0; k--) if (out[0]!.t - list[k]!.t >= (k ? step : 400)) out.unshift(list[k]!);
  for (let k = j + 1; k <= end; k++) if (list[k]!.t - out[out.length - 1]!.t >= (k < end ? step : 400)) out.push(list[k]!);
  return out.map((p) => [p.t, p.n]);
}
