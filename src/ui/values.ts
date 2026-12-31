/* A line as numbers. */
export interface Trace { t: ArrayLike<number>; v: ArrayLike<number> }
/** The value of a line at a moment, between its points; null where there is none. */
export function valueAt(c: Trace, at: number, slack = 0): number | null {
  const { t, v } = c, n = t.length;
  let lo = 0, hi = n;
  while (lo < hi) { const m = (lo + hi) >> 1; if (t[m]! <= at) lo = m + 1; else hi = m; }
  const a = lo - 1, b = lo, va = a >= 0 ? v[a]! : NaN, vb = b < n ? v[b]! : NaN;
  if (va === va && vb === vb) return t[b]! > t[a]! ? va + (vb - va) * (at - t[a]!) / (t[b]! - t[a]!) : vb;
  if (va === va && at - t[a]! <= slack) return va;
  if (vb === vb && t[b]! - at <= slack) return vb;
  return null;
}
