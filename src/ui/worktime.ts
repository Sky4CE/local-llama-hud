/* An axis of time without what says nothing. If there was work in less than half of a period, only that is shown, and
 * the breaks in it become narrow gaps: a day with two short chats would else be two hairs. */
import { clamp, DAY, MINUTE } from "../shared/base.ts";
import { clock, day, dayKey } from "../shared/format.ts";
import { timeTicks } from "./ticks.ts";

type Times = readonly [from: number, to: number];
/** Clock time from…to lies at a…b of the axis, which goes from 0 to 1. */
export interface Stretch { from: number; to: number; a: number; b: number }
export interface WorkTime { list: Stretch[]; at: (t: number) => number; /** The middle of every gap. */ cuts: number[]; whole: boolean; /** What lies outside is not on it. */ from: number; to: number }
/** What lies closer together belongs together, as everywhere on the page. */
const BREAK = 2 * MINUTE, LEAST = 10_000, EDGE = 0.02;
/** Stretches of work, out of requests in the order in which they ended. */
export function stretchesOf(requests: Iterable<Times>): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of requests) {
    let a = from;
    while (out.length && a - out[out.length - 1]![1] <= BREAK) a = Math.min(a, out.pop()![0]);
    out.push([a, Math.max(a, to)]);
  }
  return out;
}
export function workTime(work: readonly Times[], from: number, to: number): WorkTime {
  const own = work.length ? work.map(([a, b]): [number, number] => [Math.max(from, a), Math.max(from, b)]) : [[from, to] as [number, number]], sum = () => own.reduce((s, [a, b]) => s + b - a, 0), short = Math.min(to - from, LEAST) - sum();
  /* a single short request is no axis yet */
  if (short > 0) own[0]![0] = Math.max(from, own[0]![0] - short);
  /* it changes little by little, between half and three quarters of the period: while a run goes on nothing may jump */
  const all = sum(), p = clamp((all / Math.max(1, to - from) - 0.5) * 4, 0, 1), full = p * p * (3 - 2 * p), narrow = all * Math.min(0.05, 0.25 / own.length) * (1 - full), gaps = own.slice(1).map(([a], i) => (a - own[i]![1]) * full + narrow);
  const lead = (own[0]![0] - from) * full, tail = Math.max(0, to - own[own.length - 1]![1]) * full, k = (1 - EDGE * 2) / Math.max(1, lead + all + gaps.reduce((s, g) => s + g, 0) + tail), list: Stretch[] = [];
  if (full === 1) return { list: [{ from, to, a: EDGE, b: 1 - EDGE }], whole: true, cuts: [], from, to, at: (t) => clamp(EDGE + (t - from) * k, 0, 1) };
  let x = EDGE + lead * k;
  own.forEach(([a, b], i) => { list.push({ from: a, to: b, a: x, b: x += (b - a) * k }); x += (gaps[i] ?? 0) * k; });
  const at = (t: number): number => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (list[m]!.from <= t) lo = m + 1; else hi = m; }
    const s = list[lo - 1], next = list[lo];
    if (!s) return clamp(next!.a - (next!.from - t) * full * k, 0, 1);
    if (t <= s.to) return s.to > s.from ? s.a + (t - s.from) / (s.to - s.from) * (s.b - s.a) : s.a;
    return next ? s.b + (t - s.to) / (next.from - s.to) * (next.a - s.b) : clamp(s.b + (t - s.to) * full * k, 0, 1);
  };
  return { list, at, whole: false, cuts: list.slice(1).map((s, i) => (list[i]!.b + s.a) / 2), from: full ? from : own[0]![0], to: full ? to : own[own.length - 1]![1] };
}
export interface TimeMark { at: number; text: string; strong?: boolean }
/** Its clock times, at least `apart` from each other: both ends, then where work began, then round moments in between, two of
 * them at least if there is room: with fewer nobody can tell how long ago something was. Over many days it is dates. */
export function workTicks(x: WorkTime, apart: number, now: boolean): TimeMark[] {
  const { list } = x, first = list[0]!, last = list[list.length - 1]!, most = 1 / Math.max(0.01, apart), long = last.to - first.from > 1.5 * DAY, seconds = last.to - first.from <= 5 * MINUTE, name = (t: number) => (long ? day(t) : clock(t, seconds));
  const add = (to: TimeMark[], at: number, text: string, strong = false) => { if (!to.some((q) => Math.abs(q.at - at) < apart)) to.push({ at, text, strong }); }, out: TimeMark[] = [];
  /* what runs now may have begun right before: then both share one place */
  add(out, last.b, !now ? name(last.to) : !x.whole && list.length > 1 && last.b - last.a < apart ? clock(last.from, false) + "–now" : "now", now);
  add(out, first.a, name(first.from));
  if (!x.whole) {
    if (long) { let was = dayKey(first.from); for (const s of list) { const key = dayKey(s.from); if (key !== was) add(out, s.a, day(s.from)); was = key; } return out; }
    for (const s of [last, ...list.slice(1, -1).sort((p, q) => q.b - q.a - (p.b - p.a))]) add(out, s.a, clock(s.from, seconds));
  }
  let best = out;
  for (const finer of [1, 2, 4, 8]) {
    if (best.length >= 4) break;
    const next = [...out];
    for (const s of list) for (const q of timeTicks(s.from, s.to, Math.max(1, most * finer * (s.b - s.a)))) if (seconds || q.t % MINUTE === 0) add(next, x.at(q.t), long || q.strong ? q.text : clock(q.t, seconds), q.strong);
    if (next.length > best.length) best = next;
  }
  return best;
}

/* ── of many requests the newest ── */
/** Up to so many requests one can follow every line, and to draw them takes no longer than a picture may take. */
const FEW = 600;
/** From which request on each conversation is shown in full, `talk[i]` = whose request i is, `since` = the first one after the last
 * break. Of very many only the newest conversations are, the fewer the more there are of them. But whole ones: a line that begins
 * somewhere in the middle of a run is torn. */
export function fullFrom(talk: ArrayLike<number>, talks: number, since: number): Int32Array {
  const n = talk.length, first = new Int32Array(talks);
  if (n <= FEW) return first;
  const count = new Int32Array(talks), last = new Int32Array(talks), most = Math.min(900, 1150 - n * 0.15);
  let room = Math.max(120, FEW - (n - FEW) / 6), all = 0;
  for (let i = 0; i < n; i++) { count[talk[i]!]!++; last[talk[i]!] = i; }
  for (const k of [...last.keys()].sort((a, b) => last[b]! - last[a]!)) {
    /* those of the run after the last break belong together, all of them as far as that is possible */
    if (all + count[k]! <= (last[k]! >= since ? most : room)) all += count[k]!;
    /* one that is longer than all that by itself: what it did in this run */
    else if (last[k]! >= since) { first[k] = Math.max(since, Math.ceil(n - most + all)); for (let i = first[k]; i < n; i++) if (talk[i] === k) all++; }
    else { first[k] = n; room = 0; }
  }
  return first;
}
