/* Readings in columns: one array of moments and one array of numbers for every series. A reading of 24
 * sensors takes 104 bytes this way instead of about 1,300 as objects, and the garbage collector has
 * nothing to look at. NaN stands for "not known". */

export class Table {
  t: Float64Array<ArrayBuffer>;
  cols: Float32Array<ArrayBuffer>[];
  /** Rows [head, end) are in use. */
  head = 0;
  end = 0;
  private thinned = -Infinity;

  constructor(readonly width: number, capacity = 1024) {
    this.t = new Float64Array(capacity);
    this.cols = Array.from({ length: width }, () => new Float32Array(capacity));
  }
  get size(): number { return this.end - this.head; }
  get first(): number { return this.size ? this.t[this.head]! : Infinity; }
  get last(): number { return this.size ? this.t[this.end - 1]! : -Infinity; }

  push(time: number, values: ArrayLike<number | null | undefined>): void {
    if (this.end === this.t.length) this.room();
    this.t[this.end] = time;
    for (let c = 0; c < this.width; c++) this.cols[c]![this.end] = values[c] ?? NaN;
    this.end++;
  }
  /** Moves the rows to the front if a good part of the array is free there, else doubles it. */
  private room(): void {
    const n = this.size, keep = this.head > this.t.length >> 2, size = keep ? this.t.length : this.t.length * 2;
    const move = <A extends Float64Array<ArrayBuffer> | Float32Array<ArrayBuffer>>(old: A, make: (n: number) => A): A => {
      if (keep) { old.copyWithin(0, this.head, this.end); return old; }
      const bigger = make(size);
      bigger.set(old.subarray(this.head, this.end));
      return bigger;
    };
    this.t = move(this.t, (k) => new Float64Array(k));
    this.cols = this.cols.map((c) => move(c, (k) => new Float32Array(k)));
    this.head = 0;
    this.end = n;
  }
  /** The first row at or after a moment. */
  at(time: number): number {
    let lo = this.head, hi = this.end;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.t[m]! < time) lo = m + 1; else hi = m; }
    return lo;
  }
  /** Takes over the rows of another one of the same width. */
  adopt(from: Table): void { this.t = from.t; this.cols = from.cols; this.head = from.head; this.end = from.end; this.thinned = -Infinity; }
  drop(before: number): void { this.head = this.at(before); }
  /** The clock was set back: what lies after that moment has not happened yet. */
  turnBack(to: number): void { this.end = this.at(to); this.thinned = Math.min(this.thinned, to); }
  clear(): void { this.head = this.end = 0; this.thinned = -Infinity; }

  /** Several readings a second are kept only for a while, then one row a second. `pick` gets the rows
   * [a, b) of one second and says which of them stay, in order of time; with "max" they become one row
   * with the highest value of each column. */
  thin(until: number, pick: "max" | "extremes"): void {
    const from = this.at(this.thinned), to = this.at(until);
    this.thinned = until;
    if (to - from < 2) return;
    let w = from;
    for (let a = from; a < to;) {
      const second = Math.floor(this.t[a]! / 1000);
      let b = a + 1;
      while (b < to && Math.floor(this.t[b]! / 1000) === second) b++;
      if (b - a === 1) this.copy(a, w++);
      else if (pick === "max") {
        for (const c of this.cols) { let m = NaN; for (let i = a; i < b; i++) { const v = c[i]!; if (!(m >= v)) m = Number.isNaN(v) ? m : v; } c[w] = m; }
        this.t[w++] = this.t[b - 1]!;
      } else {
        const c = this.cols[0]!, d = this.cols[1] ?? c;
        let hi = a, lo = a;
        const v = (i: number) => (Number.isNaN(c[i]!) ? d[i]! : c[i]!);
        for (let i = a + 1; i < b; i++) { if (v(i) > v(hi)) hi = i; if (v(i) < v(lo)) lo = i; }
        this.copy(Math.min(hi, lo), w++);
        if (hi !== lo) this.copy(Math.max(hi, lo), w++);
      }
      a = b;
    }
    if (w === to) return;
    this.t.copyWithin(w, to, this.end);
    for (const c of this.cols) c.copyWithin(w, to, this.end);
    this.end -= to - w;
  }
  private copy(from: number, to: number): void {
    if (from === to) return;
    this.t[to] = this.t[from]!;
    for (const c of this.cols) c[to] = c[from]!;
  }
}

/** Points on their way to the page: moments as distance from the left edge of a chart. */
export class Points {
  t = new Float32Array(512);
  v = new Float32Array(512);
  n = 0;
  clear(): this { this.n = 0; return this; }
  add(t: number, v: number): void {
    if (this.n === this.t.length) {
      const t2 = new Float32Array(this.n * 2), v2 = new Float32Array(this.n * 2);
      t2.set(this.t); v2.set(this.v);
      this.t = t2; this.v = v2;
    }
    this.t[this.n] = t;
    this.v[this.n++] = v;
  }
  /** Ends a line: what follows is not joined to what was before. */
  cut(): void { if (this.n && !Number.isNaN(this.v[this.n - 1]!)) this.add(this.t[this.n - 1]!, NaN); }
  copy(): { t: Float32Array<ArrayBuffer>; v: Float32Array<ArrayBuffer> } { return { t: this.t.slice(0, this.n), v: this.v.slice(0, this.n) }; }
}

/** What a line needs on `width` pixels: of every pixel column the first, the lowest, the highest and the last
 * reading (M4). The picture is the same to the pixel as with all of them. Reads one row before and one after,
 * so the line runs up to both edges. `gap` = a longer silence is a break. */
export function decimate(table: Table, col: number, from: number, to: number, width: number, gap: number, out: Points): Points {
  out.clear();
  const { t } = table, v = table.cols[col]!, a = Math.max(table.head, table.at(from) - 1), b = Math.min(table.end, table.at(to + 1) + 1), step = (to - from) / Math.max(1, width);
  let last = -Infinity;
  for (let i = a; i < b;) {
    if (Number.isNaN(v[i]!)) { i++; continue; }
    if (t[i]! - last > gap) out.cut();
    const column = Math.floor((t[i]! - from) / step);
    let lo = i, hi = i, end = i, j = i + 1;
    for (; j < b && t[j]! - t[end]! <= gap && Math.floor((t[j]! - from) / step) === column; j++) {
      const x = v[j]!;
      if (Number.isNaN(x)) continue;
      if (x < v[lo]!) lo = j;
      if (x > v[hi]!) hi = j;
      end = j;
    }
    const p = Math.min(lo, hi), q = Math.max(lo, hi);
    out.add(t[i]! - from, v[i]!);
    if (p !== i && p !== end) out.add(t[p]! - from, v[p]!);
    if (q !== p && q !== i && q !== end) out.add(t[q]! - from, v[q]!);
    if (end !== i) out.add(t[end]! - from, v[end]!);
    last = t[end]!;
    i = j;
  }
  return out;
}
/** Average over time, highest and lowest value between two moments; null without readings. */
export function summary(table: Table, col: number, from: number, to: number, gap: number): { avg: number; hi: number; lo: number; n: number } | null {
  const { t } = table, v = table.cols[col]!, a = table.at(from), b = table.at(to + 1);
  let sum = 0, weight = 0, hi = -Infinity, lo = Infinity, n = 0, p = -1;
  for (let i = a; i < b; i++) {
    const x = v[i]!;
    if (Number.isNaN(x)) continue;
    n++;
    if (x > hi) hi = x;
    if (x < lo) lo = x;
    if (p >= 0 && t[i]! - t[p]! <= gap) { const ms = Math.max(1, t[i]! - t[p]!); sum += (x + v[p]!) / 2 * ms; weight += ms; }
    p = i;
  }
  if (!n) return null;
  return { avg: weight ? sum / weight : v[p]!, hi, lo, n };
}
