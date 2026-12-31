/* What the page is to draw: a stretch of time, cut down to the pixels of its charts. */
import { ascending, best, HOUR, lowerBound, maxOf, median, MINUTE, minOf, overlap, sumOf, type Span } from "../shared/base.ts";
import { dayKey, daysAgo, stretchAround } from "../shared/format.ts";
import type { BigChart, ContextData, Curve, Facts, Frame, Kpis, LaneData, MapPoint, MiniChart, Person, RequestRef, SensorData, SpeedSide, Usual, View } from "../shared/protocol.ts";
import { Seg, wholeOf } from "../shared/protocol.ts";
import { SENSORS } from "../shared/sensors.ts";
import { keptByPosition, keptSoFar } from "./advice.ts";
import { archive, recordColumn, records } from "./archive.ts";
import { contextIn, contexts, fullestIn, heldNow, sharedContext, sharedPeak } from "./context.ts";
import { hasMonitor, versions } from "./env.ts";
import { column, energyIn, hwTable, sensorGap } from "./hardware.ts";
import { currentTask } from "./health.ts";
import { lanesIn, lastRun, type Lane, type Seg as Piece } from "./lanes.ts";
import { knownUntil, watch, watched } from "./live.ts";
import { log } from "./logfile.ts";
import { alone, genSeconds, newest, partsOf, promptOf, rows, rowsDuring, rowsIn, secondsOf, SPEAKS, spansOf, speedParts, startOf, stepRate, STEPS_FROM, stepsOf, workBetween, type Part, type SpeedKind, type Work } from "./rows.ts";
import { paceOf } from "./slow.ts";
import { isLong, speedBetween, speedCurve, speedFacts, speedOf, speedRecord } from "./speed.ts";
import { stats } from "./stats.ts";
import { decimate, Points, summary, Table } from "./table.ts";
import { roomOf } from "./talks.ts";
import type { Id, Row } from "./types.ts";
import { SMALL, whoIs } from "./who.ts";
import { runningWork, speedSoFar } from "./work.ts";

/* ── which stretch of time ── */
export interface Range { from: number; to: number; live: boolean; label: string }
/** Charts over more than six hours move on in steps of half a minute. */
const LONG_STEP = 30_000;
export function rangeOf(view: View, now: number): Range {
  if (view.range && !view.range.live) return { from: view.range.from, to: view.range.to, live: false, label: "" };
  if (view.period === "run" && !view.range) {
    now = knownUntil(now);
    const r = lastRun(now);
    if (!r) return { from: now - 5 * MINUTE, to: now, live: true, label: "" };
    /* between two requests it goes on: the client is working */
    const on = r.on || now - r.to < 15_000, to = on ? now : r.to, pad = Math.max(1000, (to - r.from) * 0.01);
    return { from: Math.round(r.from - pad), to: Math.round(on ? now : Math.min(now, to + pad)), live: on, label: "" };
  }
  const ms = view.range ? view.range.to - view.range.from : (view.period as number) * 1000;
  if (!isLong(now - ms, now)) return { from: now - ms, to: now, live: true, label: "" };
  const to = Math.ceil(now / LONG_STEP) * LONG_STEP;
  return { from: to - ms, to, live: true, label: "" };
}
/** The earliest moment something is known about. */
export const historyStart = (now: number): number => Math.min(now, archive.first, rows[0]?.t ?? now, hwTable.first);

/* ── curves ── */
const points = new Points(), highs = new Points(), lows = new Points();
const curveFrom = (band: boolean): Curve => ({ ...points.copy(), ...(band ? { hi: highs.copy().v, lo: lows.copy().v } : {}) });
/** Stretches that begin at full hours and at midnight of the local time. */
const STEPS = [10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440, 2880].map((m) => m * MINUTE);
const longStep = (from: number, to: number, width: number): number => { const most = Math.max(40, Math.min(160, width / 14)); return STEPS.find((s) => (to - from) / s <= most) ?? STEPS[STEPS.length - 1]!; };
function* stretches(from: number, to: number, size: number): Generator<[number, number]> {
  for (let t = from, last = -Infinity; t < to; t = last) { const [a, b] = stretchAround(t, size); yield [Math.max(a, last), last = b]; }
}
function speedLine(kind: SpeedKind, from: number, to: number, width: number): Curve {
  points.clear(); highs.clear(); lows.clear();
  const add = (t: number, v: number, hi: number, lo: number) => { points.add(t - from, v); highs.add(0, hi); lows.add(0, lo); };
  if (!isLong(from, to)) {
    for (const z of speedCurve(kind, from, to, width)) {
      if (points.n) add(z.a, NaN, NaN, NaN);
      for (const p of z.points) add(p.t, p.v, p.hi ?? p.v, p.lo ?? p.v);
    }
    return curveFrom(true);
  }
  const s = speedOf(kind, from, to), c = recordColumn(kind === "gen" ? "predicted_tps" : "prompt_tps"), up = records.cols[c + 1]!, down = records.cols[c + 2]!, since = Math.max(from, archive.lastT + MINUTE);
  const late = since < to && !isLong(since, to) ? speedRecord(kind, since, to).list : [];
  let open = false;
  for (const [a, b] of stretches(from, to, longStep(from, to, width))) {
    const p = Math.max(from, a), q = Math.min(to, b), v = speedBetween(s, p, q);
    if (v === null) { if (open) add(p, NaN, NaN, NaN); open = false; continue; }
    let hi = v, lo = v;
    for (let i = records.at(p), e = records.at(q); i < e; i++) { if (up[i]! > hi) hi = up[i]!; if (down[i]! > 0 && down[i]! < lo) lo = down[i]!; }
    for (const x of late) if (x.t >= p && x.t < q) { hi = Math.max(hi, x.v); lo = Math.min(lo, x.v); }
    /* a step: its height is the average of that stretch */
    add(p, v, hi, lo);
    add(q, v, hi, lo);
    open = true;
  }
  return curveFrom(true);
}
interface Change { pct: number; before: number }
let changeMemo = new Map<string, { at: number; is: Change | null }>();
/** Against the period before, if there is enough in both. */
function changeOf(kind: SpeedKind, view: View, from: number, to: number, now: number): Change | null {
  const len = to - from, key = kind + len, old = changeMemo.get(key);
  if (view.range || view.period === "run" || len < HOUR) return null;
  if (old && Math.abs(now - old.at) < 20_000) return old.is;
  let is: Change | null = null;
  const count = (a: number, b: number) => rowsIn(a, b).filter(SPEAKS[kind]).length;
  if (historyStart(now) <= from - len * 0.5 && count(from - len, from - 1) >= 10 && count(from, to) >= 10) {
    const a = speedBetween(speedOf(kind, from, to), from, to), was = speedFacts(kind, from - len, from - 1), b = was && was.many < 1.15 ? was.avg : null;
    if (a && b) is = { pct: (a / b - 1) * 100, before: b };
  }
  if (changeMemo.size > 20) changeMemo = new Map();
  changeMemo.set(key, { at: now, is });
  return is;
}
function sideOf(kind: SpeedKind, view: View, r: Range, now: number): SpeedSide {
  const facts = speedFacts(kind, r.from, r.to), last = newest(200, SPEAKS[kind]) ?? null;
  const v = last && speedParts(last, kind), change = facts && facts.many < 1.15 ? changeOf(kind, view, r.from, r.to, now) : null;
  return { curve: speedLine(kind, r.from, r.to, view.stage), facts, last: v && v[1] > 0 ? { t: last.t, v: v[0] / v[1], many: last.par ?? 1 } : null, change: change?.pct ?? null, before: change?.before ?? null };
}

/* ── the timeline ── */
/** How fast one request was, second by second, as far as that is known; nothing narrower than two pixels. */
function* pieces(s: Piece, px: number): Generator<[number, number, number]> {
  const least = Math.max(400, px * 2), { x, g } = s;
  if (x) {
    const list = x.pace?.gen ?? [];
    for (const p of partsOf(x)) if (p.kind === "gen") {
      if (list.length < 3 || p.to - p.from < least * 2) { yield [p.from, p.to, x.tps]; continue; }
      let at = p.from, sum = 0, ms = 0;
      for (let i = 0; i < list.length; i += 2) {
        const stop = i + 2 < list.length ? Math.min(p.to, x.t - list[i]!) : p.to, last = at + ms;
        if (stop <= last) continue;
        sum += list[i + 1]! * (stop - last);
        ms = stop - at;
        if (ms >= least || stop === p.to) { yield [at, stop, sum / ms]; at = stop; sum = ms = 0; }
      }
    }
    return;
  }
  const seen = watched.get(g!.task)?.list ?? [], first = seen[0], size = Math.max(900, least);
  if (!first || seen.length < 2) { yield* speedSoFar(g!, "gen"); return; }
  let a = first;
  for (const q of seen) if (q.t - a.t >= size || (q === seen[seen.length - 1] && q.t - a.t >= 300)) { yield [a.t, q.t, (q.n - a.n) / (q.t - a.t) * 1000]; a = q; }
}
const personOf = (id: Id | null, boss?: number | null, sum?: boolean | 1): Person => { const w = id === null ? null : whoIs(id, boss, sum); return { id, name: w?.name ?? "", no: w?.no ?? 0 }; };
/** How many requests a row is, and what each of them had in the context at its end. Without a log several may be one row, and more of them may have come and gone between two looks than
 * were seen. But nobody had more than was ever seen in a slot, so they were at least so many, and each has an equal part of it. */
const allOf = (x: Row): number => (x.cached ?? 0) + x.read + x.gen, manyIn = (x: Row): number => (x.ctx ? 1 : Math.max(x.n, x.most ? allOf(x) / x.most : 0)), sizeOf = (x: Row): number => x.ctx || allOf(x) / manyIn(x);
/** What somebody wrote in every one of these stretches: from his first moment there to his last (`least` ms, so that it can be seen), as fast as he was on average while he did,
 * and the largest of his texts. */
function blocksOf(list: readonly Piece[], steps: readonly (readonly [number, number])[], from: number, to: number, least: number): Float32Array<ArrayBuffer> {
  const n = steps.length, tokens = new Float64Array(n), time = new Float64Array(n), size = new Float64Array(n), first = new Float64Array(n).fill(Infinity), last = new Float64Array(n), out: number[] = [];
  const all: [a: number, b: number, tps: number, text: number][] = [];
  for (const { x, g } of list) {
    if (x) for (const p of partsOf(x)) { if (p.kind === "gen") all.push([p.from, p.to, x.tps, sizeOf(x)]); }
    else if (g) for (const [a, b, v] of speedSoFar(g, "gen")) all.push([a, b, v, Math.max(g.ctx, g.cached + g.read + g.gen)]);
  }
  let i = 0;
  /* one after the other. Two of one person may run side by side: then that time counts once, and he is as fast as both together, as the line on the wall is */
  for (const [a, b, tps, text] of all.sort((p, q) => p[0] - q[0])) {
    while (i < n - 1 && steps[i]![1] <= a) i++;
    for (let q = i; q < n && steps[q]![0] < b; q++) {
      const p = Math.max(a, from, steps[q]![0]), e = Math.min(b, to, steps[q]![1]);
      if (e <= p || !(tps > 0)) continue;
      tokens[q]! += tps * (e - p); time[q]! += Math.max(0, e - Math.max(p, last[q]!)); size[q] = Math.max(size[q]!, text); first[q] = Math.min(first[q]!, p); last[q] = Math.max(last[q]!, e);
    }
  }
  for (let q = 0; q < n; q++) if (time[q]! > 0) {
    /* the last step has only just begun: there is room for whoever is at work now in the one before it, as far as nobody stands there */
    const a = q === n - 1 ? from + (out.at(-3) ?? 0) : Math.max(from, steps[q]![0]), b = Math.min(to, steps[q]![1]), start = Math.max(a, Math.min(first[q]!, b - least));
    out.push(start - from, Math.min(b, Math.max(last[q]!, start + least)) - from, tokens[q]! / time[q]!, size[q]!);
  }
  return Float32Array.from(out);
}
function laneData(lanes: Lane[], from: number, to: number, width: number): { lanes: LaneData[]; refs: RequestRef[] } {
  const refs: RequestRef[] = [], px = (to - from) / Math.max(1, width), few = sumOf(lanes, (l) => l.list.length) <= 4000, long = isLong(from, to);
  const steps = long || !few ? [...stretches(from, to, long ? longStep(from, to, width) : STEPS_FINE.find((s) => (to - from) / s <= width / 24) ?? longStep(from, to, width))] : null;
  const out = lanes.map((l): LaneData => {
    const spans: number[] = [], kinds: number[] = [], own: number[] = [], pace: number[] = [];
    const add = (kind: Seg, a: number, b: number, ref: number) => {
      a = Math.max(from, a) - from; b = Math.min(to, b) - from;
      if (b <= a) return;
      const n = kinds.length - 1;
      /* what is narrower than a pixel is not drawn piece by piece */
      if (n >= 0 && kinds[n] === kind && a - spans[n * 2 + 1]! < px * 0.6 && (own[n] === ref || !few)) { spans[n * 2 + 1] = b; return; }
      /* but a pause that can be seen, or a long prompt, ends when somebody goes on with something else: else nobody would be left on a busy day */
      const ends = n >= 0 && kinds[n] !== Seg.gen && kinds[n] !== kind && kind <= Seg.hold && spans[n * 2 + 1]! - spans[n * 2]! >= px;
      if (!few && n >= 0 && !ends && b - a < px && a - spans[n * 2 + 1]! < px) {
        /* every run begins with reading, but most of it is writing */
        if (kind === Seg.gen && spans[n * 2 + 1]! - spans[n * 2]! < px) kinds[n] = kind;
        spans[n * 2 + 1] = b;
        return;
      }
      spans.push(a, b); kinds.push(kind); own.push(ref);
    };
    for (const s of l.list) {
      if (s.gap) { add(s.gap === "agents" ? Seg.agents : s.gap === "summary" ? Seg.summary : Seg.tools, s.from, s.to, few ? -Math.max(1, Math.round(s.to - s.from)) : -1); continue; }
      let ref = -1;
      if (few) {
        ref = refs.length;
        const { x, g } = s, many = x ? manyIn(x) : 1;
        const r: RequestRef = x ? { t: x.t, task: x.task, gen: x.gen, read: x.read, cached: x.cached ?? 0, tps: x.tps, readSec: x.readSec, ctx: x.ctx ?? 0, sec: secondsOf(x), on: false, ...(many > 1 ? { n: many } : {}) }
          : { t: g!.from, task: g!.task, gen: g!.gen, read: g!.read, cached: g!.cached, tps: 0, readSec: 0, ctx: g!.ctx, sec: (g!.to - g!.from) / 1000, on: true };
        if (g || s.from < from || s.to > to) {
          const all = { read: 0, gen: 0, readLater: 0, genLater: 0, before: g?.gen0 ?? 0 };
          /* what is known of one that runs is known since the last look, not up to now */
          for (const p of x ? partsOf(x) : g!.parts) if (p.kind === "read" || p.kind === "gen") { all[p.kind] += Math.max(0, (x ? p.to : Math.min(p.to, watch.slotsAt)) - p.from); all[`${p.kind}Later`] += Math.max(0, p.to - Math.max(to, p.from)); }
          r.whole = all;
        }
        refs.push(r);
      }
      if (s.x && !s.x.holds) { const turn = s.from + s.x.readSec * 1000; add(Seg.read, s.from, turn, ref); add(Seg.gen, turn, s.to, ref); }
      else for (const p of s.x ? partsOf(s.x) : s.g!.parts) add(p.kind === "read" ? Seg.read : p.kind === "gen" ? Seg.gen : Seg.hold, p.from, p.to, ref);
      if (few) {
        const begin = pace.length;
        for (const [a, b, v] of pieces(s, px)) if (b > from && a < to) pace.push(Math.max(from, a) - from, Math.min(to, b) - from, v);
        refs[ref]!.looks = [begin, pace.length];
      }
    }
    const first = l.ids[0] ?? null;
    return { who: { id: first, name: l.name, no: l.no }, full: l.full, ids: l.ids, spans: Float32Array.from(spans), kinds: Uint8Array.from(kinds), refs: Int32Array.from(own), pace: Float32Array.from(pace), gen: l.gen, ms: l.ms, n: l.n, ...(steps ? { blocks: blocksOf(l.list, steps, from, to, 5 * px) } : {}) };
  });
  return { lanes: out, refs };
}

/* ── the shared context ── */
/** How large it was column by column, if the server had another one in between than it has now. */
function limitsIn(from: number, step: number, columns: number, limit: number): ContextData["limits"] {
  const out = new Float32Array(columns).fill(limit), list = rowsIn(from, from + step * columns), own = (x: Row | undefined, before: number): number => (x?.nCtx ? x.nCtx * contexts() : before), at = (t: number): number => Math.min(columns - 1, Math.floor((t - from) / step));
  let c = 0, was = own(list[0], limit), other = false;
  for (const x of list) {
    /* up to the beginning of a request the texts of the one before are still there */
    for (const begin = at(startOf(x)); c < begin; c++) out[c] = was;
    was = own(x, was);
    if (was !== limit) other = true;
    for (const end = at(x.t); c <= end; c++) out[c] = was;
  }
  /* and those of the last one stay until the server is started anew */
  const next = log.runs.find((r) => r.start !== null && r.start > (list.at(-1)?.t ?? 0))?.start ?? Infinity;
  for (; c < columns && from + c * step < next; c++) out[c] = was;
  return other ? out : undefined;
}
function contextData(r: Range, width: number, now: number): ContextData | null {
  const columns = Math.max(60, Math.min(700, Math.round(width / 2))), people: Person[] = [], index = new Map<Id | null, number>();
  const at = (id: Id | null, boss?: number | null, sum?: boolean | 1): number => { let i = index.get(id); if (i === undefined) { index.set(id, i = people.length); people.push(personOf(id, boss, sum)); } return i; };
  at(null);
  if (r.to - r.from > 6.1 * HOUR) {
    /* over days only how full it was at most: all slots together where they share it. Of requests from long ago the slot is not known */
    const sizes = fullestIn(r.from, r.to, columns, now) ?? new Float32Array(columns), owners = new Uint8Array(columns).fill(0), step = (r.to - r.from) / columns;
    let limit = watch.nCtx * contexts();
    for (let i = lowerBound(rows, r.from); i < rows.length && rows[i]!.t < r.to; i++) { const x = rows[i]!, c = Math.min(columns - 1, Math.floor((x.t - r.from) / step)); if (x.ctx && x.ctx > sizes[c]!) sizes[c] = x.ctx; if (!limit) limit = x.nCtx ?? 0; }
    const most = maxOf([...sizes], (v) => v);
    return most ? { columns, slots: 1, sizes, owners, people: [{ id: null, name: "Largest", no: 0 }], limit, limits: limitsIn(r.from, step, columns, limit), most } : null;
  }
  const p = contextIn(r.from, r.to, columns, now);
  if (!p) return null;
  const owners = new Uint8Array(p.slots.length * columns);
  p.owners.forEach((list, s) => list.forEach((id, c) => { owners[s * columns + c] = Math.min(255, at(id)); }));
  return { columns, slots: p.slots.length, sizes: p.sizes, owners, people, limit: p.limit, limits: limitsIn(r.from, (r.to - r.from) / columns, columns, p.limit), most: p.most };
}

/* ── figures ── */
type Use = [from: number, to: number, kind: 0 | 1 | 2 | 3];
/** What the time was used for, one after the other. Every moment counts once: writing somewhere, else reading somewhere, else paused, else the
 * client's work. Of all that ran, the small requests that have no line of their own too. */
function usesOf(r: Range, now: number): Use[] {
  /* writing, reading, paused: when each of them begins and ends somewhere. Bare numbers are sorted many times faster than lists of lists */
  const begins: number[][] = [[], [], []], ends: number[][] = [[], [], []], out: Use[] = [], on = [0, 0, 0];
  const put = (k: 0 | 1 | 2, from: number, to: number) => { const a = Math.max(r.from, from), b = Math.min(r.to, to); if (b > a) { begins[k]!.push(a); ends[k]!.push(b); } }, add = (parts: readonly Part[]) => { for (const p of parts) put(p.kind === "gen" ? 0 : p.kind === "read" ? 1 : 2, p.from, p.to); };
  for (const x of rowsDuring(r.from, r.to)) if (x.holds) add(partsOf(x)); else { const from = startOf(x), turn = Math.min(x.t, from + x.readSec * 1000); put(1, from, turn); put(0, turn, x.t); }
  for (const g of runningWork(now)) add(g.parts);
  const turns = [...begins, ...ends].map(ascending), next = [0, 0, 0, 0, 0, 0];
  for (let was = 0;;) {
    let at = Infinity;
    for (let q = 0; q < 6; q++) { const t = turns[q]![next[q]!]; if (t !== undefined && t < at) at = t; }
    if (at === Infinity) break;
    const kind = on.findIndex((n) => n > 0) as 0 | 1 | 2 | -1, last = out[out.length - 1];
    if (kind >= 0) { if (last && last[2] === kind && last[1] === was) last[1] = at; else out.push([was, at, kind as Use[2]]); }
    for (let q = 0; q < 6; q++) while (turns[q]![next[q]!] === at) { next[q]!++; on[q % 3]! += q < 3 ? 1 : -1; }
    was = at;
  }
  for (const g of pausesIn(r, now).gaps) out.push([g.t - g.v * 1000, g.t, 3]);
  return out.sort((p, q) => p[0] - q[0]);
}
/** The pauses of the client have one rule for all cards. */
const pausesIn = (r: Range, now: number): Work => workBetween(r.from, Math.min(r.to, now), runningWork(now).map((g) => [g.from, now]));
function timeSplit(uses: Use[]): Kpis["time"] & { busy: number } {
  const sum = [0, 0, 0, 0];
  for (const [a, b, kind] of uses) sum[kind]! += b - a;
  return { gen: sum[0]! / 1000, read: sum[1]! / 1000, hold: sum[2]! / 1000, tools: sum[3]! / 1000, busy: (sum[0]! + sum[1]! + sum[2]!) / 1000 };
}
/** The same in columns: how much of each stretch of time the model wrote, read and was paused, and how much of it only the client worked. */
function splitOf(uses: Use[], r: Range, now: number, most: number): Pick<BigChart, "kind" | "curve" | "step" | "parts" | "end"> {
  const size = [1000, 2000, ...STEPS_FINE, ...STEPS].find((s) => (r.to - r.from) / s <= most) ?? STEPS[STEPS.length - 1]!, to = Math.min(r.to, now), columns = [...stretches(r.from, to, size)].map(([a, b]) => ({ a: Math.max(r.from, a), b: Math.min(to, b), ms: [0, 0, 0, 0] }));
  let c = 0;
  for (const [from, till, kind] of uses) {
    while (c < columns.length && columns[c]!.b <= from) c++;
    for (let i = c; i < columns.length && columns[i]!.a < till; i++) { const q = columns[i]!; q.ms[kind]! += Math.max(0, Math.min(till, q.b) - Math.max(from, q.a)); }
  }
  const used = columns.filter((q) => q.ms.some((v) => v > 0)), part = (q: { a: number; b: number }, ms: number) => ms / wholeOf(size, q.b - q.a) * 100;
  return { kind: "parts", step: size, end: to - r.from, curve: { t: Float32Array.from(used, (q) => (q.a + q.b) / 2 - r.from), v: Float32Array.from(used, (q) => part(q, sumOf(q.ms, (v) => v))) }, parts: [0, 1, 2, 3].map((k) => Float32Array.from(used, (q) => part(q, q.ms[k]!))) };
}
/** Seconds in which the server was on, as far as that is known: by its log, by the readings of the hardware and by its
 * requests. Hours in which the computer was off are not hours without work. */
function knownIn(r: Range, now: number): number {
  const begins: number[] = [], ends: number[] = [], to = Math.min(r.to, now), add = (a: number, b: number) => { a = Math.max(a, r.from); b = Math.min(b, to); if (b > a) { begins.push(a); ends.push(b); } };
  for (const q of log.runs) if (q.start !== null) add(q.start, q === log.run && log.exact ? now : q.start + q.lastAt);
  /* of the time that the log knows it says itself when the server was on: without the sensors a stored minute tells only that there was a request in it */
  const { t } = records, w = records.cols[0]!, load = records.cols[recordColumn("hw_gpu_load")]!, told = minOf(log.runs, (q) => q.start ?? Infinity);
  for (let i = records.at(r.from - 5 * MINUTE); i < records.end && t[i]! - w[i]! / 2 < r.to; i++) if (t[i]! < told || !Number.isNaN(load[i]!)) add(t[i]! - w[i]! / 2, t[i]! + w[i]! / 2);
  add(Math.max(archive.lastT + MINUTE, Math.min(hwTable.first, startedAt)), now);
  for (const x of rowsIn(r.from, r.to)) add(startOf(x), x.t);
  return overlap(begins, ends).union / 1000;
}
/** Since when this page has been watching. */
const startedAt = Date.now();
let slowKpi = { key: "", kept: [] as number[], pace: null as number | null, tokens: null as Kpis["tokens"] | null };
function kpisOf(list: Row[], uses: Use[], context: ContextData | null, r: Range, now: number): Kpis & { busy: number } {
  const live = r.to >= now - 1500, seen = knownUntil(now), told = live ? heldNow(seen) : null, last = live ? null : list.findLast((x) => x.n === 1 && x.ctx && !x.side) ?? null;
  /* the server was started again: what the last conversation had in it is gone, and the context may have another size */
  const gone = !!told && !told.length && !runningWork(seen).length, c = currentTask(seen), nCtx = (!live ? last?.nCtx : gone ? 0 : c.task?.nCtx || c.nCtx) || watch.nCtx, room = roomOf({ nCtx, ctx: c.task?.ctx ?? c.ctx, grow: c.task?.grow ?? [] }, c.ctx), peak = nCtx ? sharedPeak(list, nCtx) : null, time = timeSplit(uses);
  const lost = list.filter((x) => x.lost), by: Record<string, number> = {};
  for (const x of lost) if (x.lost!.why) by[x.lost!.why] = (by[x.lost!.why] ?? 0) + x.lost!.tok;
  const known = list.filter((x) => stepsOf(x)), steps = sumOf(known, (x) => stepsOf(x)!), gen = sumOf(known, (x) => x.gen), sec = sumOf(known, genSeconds), guessed = list.filter((x) => x.acc && x.draft), acc = sumOf(guessed, (x) => x.acc!), drafted = sumOf(guessed, (x) => x.acc! / x.draft! * 100);
  const measured = list.filter((x) => x.hw && x.hw.wh !== null), wh = sumOf(measured, (x) => x.hw!.wh!), key = [versions.rows, versions.stats, r.from, r.to].join();
  if (slowKpi.key !== key) {
    const a = stats.all, today = stats.days[dayKey(now)], days: number[] = [];
    for (let i = 13; i >= 0; i--) { const d = stats.days[dayKey(daysAgo(i, now))]; days.push(d ? d.gen + d.read + d.cached : 0); }
    slowKpi = { key, kept: keptByPosition(list).kept, pace: paceOf(list), tokens: { gen: 0, read: 0, cached: 0, all: a.gen + a.read + a.cached, allGen: a.gen, allRead: a.read, allCached: a.cached, today: today ? today.gen + today.read + today.cached : 0, since: a.since, days } };
  }
  const away = stats.away.filter((x) => x.from >= r.from - 1000 && x.to <= r.to + 1000), sum = (f: (x: { gen: number; read: number; cached: number | null }) => number) => sumOf(list, f) + sumOf(away, f), cached = sumOf(list, (x) => x.cached || 0);
  /* who has what of it: now, or at the end of a stretch that lies in the past */
  const held = told ? told.map((q) => ({ who: personOf(q.id), size: q.size })) : context && context.columns && context.people[1] ? (() => {
    const out: { who: Person; size: number }[] = [], k = context.sizes.length ? lastColumn(context) : -1;
    if (k >= 0) for (let s = 0; s < context.slots; s++) { const size = context.sizes[s * context.columns + k]!; if (size > 0) out.push({ who: context.people[context.owners[s * context.columns + k]!]!, size }); }
    return out;
  })() : [];
  return {
    context: { used: (live ? (gone ? 0 : room?.used) : last?.ctx) ?? 0, nCtx: nCtx * contexts(), left: live && !gone ? room?.left ?? null : null, peak: sharedContext() ? Math.min(nCtx, Math.max(peak?.most ?? 0, context?.most ?? 0)) : 0, agents: !!peak?.agents, now: held },
    cache: { cached, prompt: cached + sumOf(list, (x) => x.read), lostTok: sumOf(lost, (x) => x.lost!.tok), lostSec: sumOf(lost, (x) => x.lost!.sec), lostN: lost.length, why: best(Object.keys(by), (k) => -by[k]!) ?? "", by },
    draft: { accepted: drafted ? acc / drafted * 100 : null, perStep: steps ? gen / steps : null, steps: sec ? steps / sec : null, pace: slowKpi.pace, each: known.some((x) => x.par), kept: slowKpi.kept.length ? slowKpi.kept : drafted ? keptSoFar() : [], ever: !slowKpi.kept.length },
    time: { gen: time.gen, read: time.read, hold: time.hold, tools: time.tools },
    tokens: { ...slowKpi.tokens!, gen: sum((x) => x.gen), read: sum((x) => x.read), cached: sum((x) => x.cached || 0) },
    energy: { wh: measured.length ? wh : null, per1k: measured.some((x) => x.gen) ? wh / sumOf(measured, (x) => x.gen) * 1000 : null, whPeriod: hasMonitor() ? energyOf(r) : null },
    requests: sumOf(list, (x) => x.n), busy: time.busy,
  };
}
const lastColumn = (c: ContextData): number => { for (let k = c.columns - 1; k >= 0; k--) for (let s = 0; s < c.slots; s++) if (c.sizes[s * c.columns + k]! > 0) return k; return -1; };
/** Half of the longest record. */
const WIDEST = 2.5 * MINUTE;
function energyOf(r: Range): number {
  if (!isLong(r.from, r.to) && hwTable.first <= r.from + MINUTE) return energyIn(r.from, r.to);
  const c = records.cols[recordColumn("hw_gpu_power")]!, w = records.cols[0]!;
  let ws = 0;
  /* of a minute that is only partly in there, that part */
  for (let i = records.at(r.from - WIDEST); i < records.end && records.t[i]! - w[i]! / 2 < r.to; i++) if (!Number.isNaN(c[i]!)) ws += c[i]! * Math.max(0, Math.min(r.to, records.t[i]! + w[i]! / 2) - Math.max(r.from, records.t[i]! - w[i]! / 2)) / 1000;
  return ws / 3600 + energyIn(Math.max(r.from, archive.lastT + MINUTE), r.to);
}

/* ── sensors ── */
/** From single readings, or over long periods and before this page was opened from the minutes. */
export function sensorData(index: number, r: Range, width: number): SensorData | null {
  const s = SENSORS[index]!, long = isLong(r.from, r.to), old = !long && r.from < hwTable.first - 5000 && records.first < Math.min(r.to, hwTable.first);
  if (!long && !old) {
    const facts = summary(hwTable, column(s.id), r.from, r.to, sensorGap());
    return facts && { curve: { ...decimate(hwTable, column(s.id), r.from, r.to, width, sensorGap(), points).copy() }, facts };
  }
  const c = recordColumn(s.id), avg = records.cols[c]!, up = records.cols[c + 1]!, down = records.cols[c + 2]!, w = records.cols[0]!, end = long ? r.to : Math.min(r.to, hwTable.first), step = (r.to - r.from) / Math.max(1, width / 2);
  points.clear(); highs.clear(); lows.clear();
  let sum = 0, weight = 0, hi = -Infinity, lo = Infinity, n = 0, last = -Infinity;
  const add = (t: number, v: number, a: number, b: number) => { points.add(t - r.from, v); highs.add(0, a); lows.add(0, b); };
  const { t: at } = records, starts = (q: number): number => at[q]! - w[q]! / 2, ends = (q: number): number => at[q]! + w[q]! / 2, edge = (q: number, t: number): void => { if (!Number.isNaN(avg[q]!)) add(t, avg[q]!, up[q]!, down[q]!); };
  let i = records.at(r.from), e = records.at(end);
  /* a record at the edge counts with the part of it that lies in there */
  if (i > records.head && ends(i - 1) > r.from) i--;
  if (e < records.end && starts(e) < end) e++;
  /* the minute in which this page was opened is told better by its readings */
  if (!long) while (e > i && ends(e - 1) > hwTable.first) e--;
  if (i < e && starts(i) <= r.from) { edge(i, r.from); last = at[i]!; }
  while (i < e) {
    const k = Math.floor((at[i]! - r.from) / step);
    let cs = 0, cw = 0, chi = -Infinity, clo = Infinity, t = 0, m = 0;
    for (; i < e && Math.floor((at[i]! - r.from) / step) === k; i++) {
      if (Number.isNaN(avg[i]!)) continue;
      const ms = Math.min(end, ends(i)) - Math.max(r.from, starts(i));
      cs += avg[i]! * ms; cw += ms; chi = Math.max(chi, up[i]!); clo = Math.min(clo, down[i]!); n++;
      if (at[i]! - last > w[i]! * 2.2 + step && points.n && !m) add(at[i]!, NaN, NaN, NaN);
      last = at[i]!;
      if (at[i]! >= r.from && at[i]! < end) { t += at[i]!; m++; }
    }
    if (m) add(t / m, cs / cw, chi, clo);
    if (cw) { sum += cs; weight += cw; hi = Math.max(hi, chi); lo = Math.min(lo, clo); }
  }
  if (n && ends(e - 1) >= end) edge(e - 1, end);
  const since = long ? archive.lastT + MINUTE : hwTable.first, recent = since < r.to ? summary(hwTable, column(s.id), since, r.to, sensorGap()) : null;
  if (recent) {
    const own = decimate(hwTable, column(s.id), since, r.to, Math.max(1, width * (r.to - since) / (r.to - r.from)), sensorGap(), new Points()), begins = Math.max(since, since + (own.t[0] ?? 0));
    if (begins - last > 3 * MINUTE && points.n) add(begins, NaN, NaN, NaN);
    for (let i = 0; i < own.n; i++) add(since + own.t[i]!, own.v[i]!, own.v[i]!, own.v[i]!);
    const ms = r.to - begins;
    sum += recent.avg * ms; weight += ms; hi = Math.max(hi, recent.hi); lo = Math.min(lo, recent.lo); n += recent.n;
  }
  return n ? { curve: curveFrom(true), facts: { avg: sum / weight, hi, lo, n } } : null;
}

/* ── speed by context size ── */
const MAP_MOST = 5000;
/** Groups of so many requests, and the middle one of each: with smaller ones every new request bends the line, and one sees
 * trends that are none. */
const GROUP = 15, LINE_FROM = 12;
/** A list in so many pieces of the same length. */
const evenly = <T>(list: readonly T[], parts: number): T[][] => Array.from({ length: parts }, (_, k) => list.slice(Math.round(k * list.length / parts), Math.round((k + 1) * list.length / parts)));
/** How fast it usually was with small and with large contexts: [context, speed, …]. */
function usualLine(list: readonly (readonly [ctx: number, v: number])[], most: number): number[] {
  const n = list.length, parts = Math.min(most, Math.floor(n / GROUP));
  if (n < LINE_FROM) return [];
  const own = [...list].sort((a, b) => a[0] - b[0]), middle = (l: typeof own, k: 0 | 1) => median(l.map((p) => p[k]))!;
  /* too few for two groups: one height, there where most of them are */
  if (parts < 2) { const v = middle(own, 1); return [own[Math.floor(n * 0.1)]![0], v, own[Math.floor(n * 0.9)]![0], v]; }
  return evenly(own, parts).flatMap((g) => [middle(g, 0), middle(g, 1)]);
}
const usualMemo = { key: "", is: null as MapPoint["usual"] | null };
/** Of those that ran alone the same for every part of the time too: the others were slowed down by their neighbours. */
function usualOf(own: Row[], steps: Float32Array): MapPoint["usual"] {
  const key = [versions.rows, own.length, own[0]?.t, own[own.length - 1]?.t].join();
  if (usualMemo.is && usualMemo.key === key) return usualMemo.is;
  const of = (speed: (x: Row, i: number) => number): Usual => {
    const all = own.map((x, i) => ({ t: x.t, many: Math.min(4, Math.max(1, x.par ?? 1)), p: [x.ctx!, speed(x, i)] as const })).filter((q) => q.p[1] === q.p[1]), free = all.filter((q) => q.many === 1);
    return { many: [1, 2, 3, 4].map((k) => usualLine(all.filter((q) => q.many === k).map((q) => q.p), 8)),
      past: evenly(free, Math.min(9, Math.floor(free.length / 54))).map((g) => ({ t: g[g.length >> 1]!.t, line: usualLine(g.map((q) => q.p), 6) })) };
  };
  return Object.assign(usualMemo, { key, is: { tps: of((x) => x.tps), steps: of((_x, i) => steps[i]!) } }).is;
}
function mapOf(list: Row[]): MapPoint {
  const all = list.filter((x) => x.ctx && x.n === 1 && x.gen >= 5), own = all.slice(-MAP_MOST), talks: Person[] = [], index = new Map<Id, number>();
  const talk = Uint16Array.from(own, (x) => {
    /* a small request beside a conversation, such as giving it a name, is no part of it */
    const key = x.side ? "side" : x.conv ?? "";
    let k = index.get(key);
    if (k === undefined) { index.set(key, k = talks.length); talks.push(typeof key === "number" ? personOf(key, x.boss, x.sum) : { id: null, name: x.side ? SMALL.name : "", no: x.side ? SMALL.no : 0 }); }
    return k;
  }), steps = Float32Array.from(own, (x) => (x.gen >= STEPS_FROM ? stepRate(x) ?? NaN : NaN));
  return { all: all.length, ctx: Float32Array.from(own, (x) => x.ctx!), tps: Float32Array.from(own, (x) => x.tps), steps, sec: Float32Array.from(own, secondsOf), par: Uint8Array.from(own, (x) => x.par ?? 1), t: Float64Array.from(own, (x) => x.t), talk, talks, usual: usualOf(own, steps) };
}

/* ── the large chart ── */
/** `mean` = what the requests come to together: a share of many tokens counts for more than one of a few. */
interface PerRequest { of: (x: Row) => number | null; sum?: boolean; mean?: (list: Row[]) => number }
const ratio = (list: Row[], a: (x: Row) => number, b: (x: Row) => number, by = 1): number => sumOf(list, a) / Math.max(1e-9, sumOf(list, b)) * by;
const PER_REQUEST: Record<string, PerRequest> = {
  context: { of: (x) => (x.side ? null : x.ctx) }, tokens: { of: (x) => x.gen + promptOf(x), sum: true }, lost: { of: (x) => x.lost?.sec ?? null, sum: true }, time: { of: (x) => secondsOf(x) },
  cache: { of: (x) => (x.side || !promptOf(x) || x.cached === null ? null : x.cached / promptOf(x) * 100), mean: (l) => ratio(l, (x) => x.cached || 0, promptOf, 100) },
  draft: { of: (x) => (x.side ? null : x.draft), mean: (l) => ratio(l, (x) => x.acc ?? 0, (x) => (x.acc && x.draft ? x.acc / x.draft : 0), 1) },
  steps: { of: (x) => (x.gen >= STEPS_FROM && alone(x) ? stepRate(x) : null), mean: (l) => ratio(l, (x) => stepsOf(x) ?? 0, genSeconds) },
  energy: { of: (x) => (x.hw?.wh ? x.hw.wh / x.gen * 1000 : null), mean: (l) => { const m = l.filter((x) => x.hw?.wh); return ratio(m, (x) => x.hw!.wh!, (x) => x.gen, 1000); } },
};
interface Value { t: number; v: number; x?: Row }
const meanOf = (p: PerRequest | undefined, list: Value[]): number => (p?.mean ? p.mean(list.map((q) => q.x!)) : sumOf(list, (q) => q.v) / list.length);
/** Where there was nothing the chart has to say so: without an answer the page keeps the picture of the period before. */
const empty = (id: string): BigChart => ({ id, kind: "line", curve: { t: new Float32Array(), v: new Float32Array() }, facts: null, step: 0 });
/** How many requests were at work at the same time, for every column of the chart: on average, at most and at least. */
function atOnce(r: Range, width: number, now: number): BigChart {
  const to = Math.min(r.to, now), spans = [...spansOf(rowsDuring(r.from, to)), ...runningWork(now).map((g): Span => [g.from, now])].filter(([a, b]) => b > r.from && a < to), turns = spans.flatMap(([a, b]): [number, number][] => [[Math.max(a, r.from), 1], [Math.min(b, to), -1]]);
  if (!turns.length) return empty("atonce");
  turns.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  points.clear(); highs.clear(); lows.clear();
  const columns = Math.max(60, Math.min(1200, Math.round(width / 1.5))), step = (r.to - r.from) / columns;
  let i = 0, on = 0, all = 0, most = 0, least = Infinity;
  while (i < turns.length && turns[i]![0] <= r.from) on += turns[i++]![1];     /* those that were running already */
  for (let c = 0; c < columns && r.from + c * step < to; c++) {
    const a = r.from + c * step, b = Math.min(to, a + step);
    let at = a, sum = 0, hi = on, lo = on;
    for (; i < turns.length && turns[i]![0] < b; i++) { sum += on * (turns[i]![0] - at); at = turns[i]![0]; on += turns[i]![1]; hi = Math.max(hi, on); lo = Math.min(lo, on); }
    sum += on * (b - at);
    all += sum; most = Math.max(most, hi); least = Math.min(least, lo);
    points.add(a - r.from, sum / Math.max(1, b - a)); highs.add(0, hi); lows.add(0, lo);
  }
  return { id: "atonce", kind: "line", curve: curveFrom(true), facts: { avg: all / Math.max(1, to - r.from), hi: most, lo: least, n: spans.length }, step: 0 };
}
/** Also where there is nothing: without an answer the page would keep the chart of the time before. */
function bigChart(id: string, r: Range, width: number, now: number, uses: Use[]): BigChart | null {
  const sensor = SENSORS.findIndex((s) => s.id === id);
  if (sensor >= 0) { const d = sensorData(sensor, r, width); return d ? { id, kind: "line", curve: d.curve, facts: d.facts, step: 0 } : empty(id); }
  if (id === "gen" || id === "read") {
    const f = speedFacts(id, r.from, r.to);
    return { id, kind: "line", curve: speedLine(id, r.from, r.to, width), facts: f, step: isLong(r.from, r.to) ? longStep(r.from, r.to, width) : 0 };
  }
  if (id === "atonce") return atOnce(r, width, now);
  if (id === "split") return { id, facts: null, ...splitOf(uses, r, now, 160) };
  const p = PER_REQUEST[id];
  if (!p && id !== "pauses") return null;
  /* a pause belongs to the request that ended it */
  const all: Value[] = p ? rowsIn(r.from, r.to).flatMap((x) => { const v = p.of(x); return v !== null && Number.isFinite(v) ? [{ t: x.t, v, x }] : []; }) : pausesIn(r, now).gaps;
  if (!all.length) return empty(id);
  const facts: Facts = { avg: p?.mean ? p.mean(id === "steps" ? all.map((q) => q.x!) : rowsIn(r.from, r.to)) : meanOf(p, all), hi: maxOf(all, (q) => q.v), lo: minOf(all, (q) => q.v), n: all.length };
  if (!isLong(r.from, r.to) && all.length <= width / 6) return { id, kind: all.length <= width / 18 ? "stems" : "dots", curve: { t: Float32Array.from(all, (q) => q.t - r.from), v: Float32Array.from(all, (q) => q.v) }, facts, step: 0 };
  /* thousands of dots are only a cloud: equal stretches of time with their average (or sum), lowest and highest value */
  const size = isLong(r.from, r.to) ? longStep(r.from, r.to, width) : STEPS_FINE.find((s) => (r.to - r.from) / s <= 160)!, count: number[] = [];
  points.clear(); highs.clear(); lows.clear();
  let i = 0;
  for (const [a, b] of stretches(r.from, r.to, size)) {
    const own: Value[] = [];
    while (i < all.length && all[i]!.t < b) own.push(all[i++]!);
    if (!own.length) continue;
    points.add((Math.max(r.from, a) + Math.min(r.to, b)) / 2 - r.from, !p || p.sum ? sumOf(own, (q) => q.v) : meanOf(p, own));
    highs.add(0, maxOf(own, (q) => q.v)); lows.add(0, minOf(own, (q) => q.v));
    count.push(own.length);
  }
  return { id, kind: "columns", curve: curveFrom(!!p && !p.sum), facts, step: size, count: Float32Array.from(count) };
}
const STEPS_FINE = [5, 10, 15, 30, 60, 120, 300].map((s) => s * 1000);

/** What some requests came to, for each of the tiles: sums, shares of all their tokens, the largest context. */
export function tilesOf(list: Row[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of MINI) if (PER_REQUEST[id]) {
    const p = PER_REQUEST[id], all: Value[] = list.flatMap((x) => { const v = p.of(x); return v !== null && Number.isFinite(v) ? [{ t: x.t, v, x }] : []; });
    if (all.length) out[id] = id === "context" ? maxOf(all, (q) => q.v) : p.mean ? p.mean(list) : sumOf(all, (q) => q.v);
  }
  return out;
}

/* ── the small charts in the tiles ── */
const MINI = ["context", "tokens", "split", "cache", "lost", "energy"], MINI_MOST = 44;
/** A stem for each request as long as they can be told apart; then equal stretches of time. */
function miniOf(id: string, r: Range): MiniChart {
  const p = PER_REQUEST[id]!, all: Value[] = [];
  for (const x of rowsIn(r.from, r.to)) { const v = p.of(x); if (v !== null && Number.isFinite(v)) all.push({ t: x.t, v, x }); }
  if (all.length <= MINI_MOST) return { id, kind: "stems", curve: { t: Float32Array.from(all, (q) => q.t - r.from), v: Float32Array.from(all, (q) => q.v) }, step: 0 };
  const size = [...STEPS_FINE, ...STEPS].find((s) => (r.to - r.from) / s <= MINI_MOST) ?? STEPS[STEPS.length - 1]!, out = new Points();
  let i = 0;
  for (const [a, b] of stretches(r.from, r.to, size)) {
    const own: Value[] = [];
    while (i < all.length && all[i]!.t < b) own.push(all[i++]!);
    /* tokens add up; of a share the average counts, of sizes and times the highest */
    if (own.length) out.add((Math.max(r.from, a) + Math.min(r.to, b)) / 2 - r.from, p.sum ? sumOf(own, (q) => q.v) : p.mean ? p.mean(own.map((q) => q.x!)) : maxOf(own, (q) => q.v));
  }
  return { id, kind: "columns", curve: out.copy(), step: size };
}
const small = { at: 0, sign: "" };
/** They move on once a second at most, and at once when there is something new. */
function minisOf(view: View, r: Range, now: number, uses: Use[]): MiniChart[] | null {
  const sign = [view.period, view.range?.from, view.range?.to, versions.rows].join();
  if (sign === small.sign && Math.abs(now - small.at) < 900) return null;                 /* the clock may be set back */
  Object.assign(small, { at: now, sign });
  return MINI.filter((id) => id !== "energy" || hasMonitor()).map((id): MiniChart => (id === "split" ? { id, ...splitOf(uses, r, knownUntil(now), MINI_MOST) } as MiniChart : miniOf(id, r)));
}

/* ── waiting for a slot ── */
/** Moments at which requests had to wait: [time, how many], kept only when it changes. */
export const queueTable = new Table(1, 256);
function waitingIn(r: Range): Float32Array<ArrayBuffer> {
  const out: number[] = [], { t } = queueTable, v = queueTable.cols[0]!;
  for (let i = Math.max(queueTable.head, queueTable.at(r.from) - 1); i < queueTable.end && t[i]! < r.to; i++) if (v[i]! > 0) out.push(Math.max(r.from, t[i]!) - r.from, Math.min(r.to, i + 1 < queueTable.end ? t[i + 1]! : Date.now()) - r.from, v[i]!);
  return Float32Array.from(out);
}

const sensed = { at: 0, sign: "" };
function sensorsOf(view: View, r: Range, now: number): Frame["sensors"] {
  const sign = [view.period, view.range?.from, view.range?.to, view.spark].join();
  if (r.live && sign === sensed.sign && Math.abs(now - sensed.at) < (r.to - r.from > 2 * MINUTE ? 900 : 450)) return null;
  Object.assign(sensed, { at: now, sign });
  return hasMonitor() ? SENSORS.map((_s, i) => sensorData(i, r, view.spark)) : [];
}
export function buildFrame(view: View, now: number): Frame {
  const r = rangeOf(view, now), list = rowsIn(r.from, r.to), only = view.only === null ? list : list.filter((x) => x.conv === view.only), seen = knownUntil(now), all = lanesIn(r.from, r.to, seen), uses = usesOf(r, seen), context = contextData(r, view.stage, seen), k = kpisOf(list, uses, context, r, now);
  const { lanes, refs } = laneData(all, r.from, r.to, view.stage), { busy, ...kpis } = k, names = new Map(all.flatMap((l) => l.ids.map((id) => [id, l.name])));
  /* two chats are Main 1 and Main 2 there, so they are that everywhere in this picture */
  for (const p of [...(context?.people ?? []), ...kpis.context.now.map((q) => q.who)]) if (p.id !== null && p.name === "Main") p.name = names.get(p.id) ?? p.name;
  return {
    type: "frame", from: r.from, to: r.to, live: r.live, long: isLong(r.from, r.to), label: r.label, run: view.period === "run" && !view.range, first: historyStart(now), view: [view.period, view.range?.from, view.range?.to].join(),
    gen: sideOf("gen", view, r, now), read: sideOf("read", view, r, now),
    lanes, refs, context, waiting: waitingIn(r), busy, known: Math.max(busy, knownIn(r, seen)),
    kpis, sensors: sensorsOf(view, r, now), minis: minisOf(view, r, now, uses), map: mapOf(only), big: view.big && bigChart(view.big.id, r, view.big.width, seen, uses),
  };
}
/** The arrays of a frame, to be handed over instead of copied. */
export function arraysOf(f: Frame): Transferable[] {
  const out = new Set<ArrayBuffer>(), take = (a: { buffer: ArrayBuffer } | undefined | null) => { if (a?.buffer.byteLength) out.add(a.buffer); }, curve = (c: Curve | undefined) => { if (c) for (const a of [c.t, c.v, c.hi, c.lo]) take(a); };
  curve(f.gen.curve); curve(f.read.curve); curve(f.big?.curve); take(f.big?.count); f.big?.parts?.forEach(take);
  for (const s of f.sensors ?? []) curve(s?.curve);
  for (const m of f.minis ?? []) { curve(m.curve); m.parts?.forEach(take); }
  for (const l of f.lanes) { take(l.spans); take(l.kinds); take(l.refs); take(l.pace); take(l.blocks); }
  take(f.waiting); take(f.context?.sizes); take(f.context?.owners); take(f.context?.limits);
  for (const a of [f.map.ctx, f.map.tps, f.map.steps, f.map.sec, f.map.par, f.map.t, f.map.talk]) take(a);
  return [...out];
}
