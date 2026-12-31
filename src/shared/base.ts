/* Small helpers without any state. */

export const SECOND = 1000, MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
export type Span = readonly [number, number];
export interface Timed { t: number }

export const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** Five digits are enough for a stored reading. */
export const brief = (v: number): number => +v.toPrecision(5);
export const sumOf = <T>(list: readonly T[], f: (x: T) => number): number => { let s = 0; for (const x of list) s += f(x); return s; };
export const maxOf = <T>(list: readonly T[], f: (x: T) => number, start = -Infinity): number => { let m = start; for (const x of list) { const v = f(x); if (v > m) m = v; } return m; };
export const minOf = <T>(list: readonly T[], f: (x: T) => number, start = Infinity): number => { let m = start; for (const x of list) { const v = f(x); if (v < m) m = v; } return m; };
/** The element with the lowest score, or null. */
export function best<T>(list: readonly T[], score: (x: T) => number): T | null {
  let out: T | null = null, low = Infinity;
  for (const x of list) { const s = score(x); if (out === null || s < low) { out = x; low = s; } }
  return out;
}
/** Index of the first element at or after `time`. */
export function lowerBound(list: readonly Timed[], time: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m]!.t < time) lo = m + 1; else hi = m; }
  return lo;
}
export function median(values: readonly (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => x !== null && x !== undefined).sort((a, b) => a - b);
  return v.length ? v[v.length >> 1]! : null;
}
/** Numbers in their order. A list of pairs with a rule of its own takes many times as long. */
export const ascending = (list: readonly number[]): Float64Array => Float64Array.from(list).sort();
/** How long stretches cover together, their sum, and how many lie over each other at most. */
export function together(spans: readonly Span[]): { union: number; sum: number; most: number } {
  const own = spans.filter(([a, b]) => b > a);
  return overlap(own.map((p) => p[0]), own.map((p) => p[1]));
}
/** The same of bare numbers: when each of them begins, and when it ends. */
export function overlap(from: readonly number[], to: readonly number[]): { union: number; sum: number; most: number } {
  const begins = ascending(from), ends = ascending(to);
  let on = 0, union = 0, sum = 0, most = 0, was = 0;
  for (let i = 0, k = 0; k < ends.length;) {
    /* one that ends just then makes room for the next one first */
    const more = begins[i]! < ends[k]!, at = more ? begins[i++]! : ends[k++]!;
    if (on > 0) { union += at - was; sum += on * (at - was); }
    on += more ? 1 : -1;
    if (on > most) most = on;
    was = at;
  }
  return { union, sum, most };
}
/** 32-bit FNV-1a, for names of things that only have a text. */
export function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
