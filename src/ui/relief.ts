/* The lanes of the stage in three sides: everybody has a strip of the ground before the wall with the speed of all, and stands on it as high as he writes
 * fast, by the scale of the wall, and as deep as his text is long. The bodies lean a little to the side, so that one sees how deep they are, but nothing
 * else does: the front of everything stands where its time is. So the line on the wall is right above those who make it, and the context right below them. */
import { clamp } from "../shared/base.ts";
import type { ContextData, Floats, Frame, LaneData, RequestRef } from "../shared/protocol.ts";
import { Seg } from "../shared/protocol.ts";
import type { Ctx } from "./canvas.ts";
import { HOLD, mix, PANEL, personColor, READ } from "./theme.ts";

/* ── what stands there ── */
/** One request, or several that are too short to be told apart, from one point to the next: when (ms since the left edge), how fast (1 = the top of the scale) and
 * how large its text is (1 = the largest of all). Reading and pauses are flat plates: how fast somebody reads has another scale, and is told in front of all strips. */
export interface Body { kind: Seg; ref: number; on: boolean; t: number[]; h: number[]; d: number[]; /** The speed piece by piece: from, to, tokens per second, … */ pace: number[] }
/** What a request has in the context. Of one that is read again after a pause the server tells only what is back already, and of several in one only all of it together. */
const sizeOf = (r: RequestRef): number => { const all = (r.cached + r.read + r.gen) / (r.n ?? 1); return r.on ? Math.max(r.ctx, all) : r.ctx || all; };
/** Narrower than so many pixels a request is no body of its own: it shares one with those beside it, as high as they were on average and as deep as the largest.
 * Such a block is about as wide as `BLOCK`, for a long run is not equally fast all the time, and a slice of less than `SLICE` belongs to the one beside it. A request that is
 * not wider than a block is as high as it was on average, too: its edges would be nothing but splinters. */
const NARROW = 5, BESIDE = 3, LEAST = 1.5, BLOCK = 24, SLICE = 8;
/** From one speed to the next it goes within so many pixels: an edge, but no cliff. */
const SLOPE = 5;
type High = (tps: number) => number;
/** `px` = how many ms a pixel is. `scale` = the size of the largest text, `carpets` = what of everybody lies in the context, column by column: 1 = as much as that. */
export function bodiesOf(f: Frame, top: number, px: number): { rows: Body[][]; carpets: Float32Array[]; scale: number } {
  /* that counts too, for it lies on the same strips: a text may be left from before the picture, and one person may have two */
  const held = f.long ? [] : f.lanes.map((l) => heldBy(f, l));
  let scale = held.reduce((most, q) => Math.max(most, ...q), 1000);
  for (const { refs, kinds, blocks } of f.lanes) if (blocks) for (let k = 3; k < blocks.length; k += 4) scale = Math.max(scale, blocks[k]!); else refs.forEach((r, k) => { if (r >= 0 && kinds[k]! <= Seg.hold) scale = Math.max(scale, sizeOf(f.refs[r]!)); });
  const high: High = (tps) => Math.min(1.02, tps / top);
  return { rows: f.lanes.map((l) => (l.blocks ? blocksOf(l.blocks, high, px, scale) : laneOf(f, l, high, px, scale))), carpets: held.map((q) => q.map((v) => v / scale)), scale };
}
/** Over days the line on the wall goes in steps, each as high as it was on average in that stretch of time. Then so do those who made it: below every step a block, from
 * when to when he wrote in it. */
function blocksOf(own: ArrayLike<number>, high: High, px: number, scale: number): Body[] {
  return Array.from({ length: own.length / 4 }, (_, i): Body => {
    /* a small gap parts one from the next */
    const [a, b, tps, size] = [0, 1, 2, 3].map((k) => own[i * 4 + k]!) as [number, number, number, number], end = Math.max(b - px, a + (b - a) * 0.8);
    return { kind: Seg.gen, ref: -1, on: false, t: [a, end], h: [high(tps), high(tps)], d: [size / scale, size / scale], pace: [a, end, tps] };
  });
}
interface Shared { a: number; b: number; until: number; tok: number; ms: number; size: number; on: boolean; body: Body | null }
function laneOf(f: Frame, l: LaneData, high: High, px: number, scale: number): Body[] {
  const { spans, kinds, refs, pace } = l, out: Body[] = [], ms = (k: number) => spans[k * 2 + 1]! - spans[k * 2]!, held = holds(f, l);
  /* those that share one: tokens, the time they took, and the largest text. It is cut at the same moments while the picture goes on */
  let many: Shared | null = null, last: Shared | null = null, taken = 0;
  const cut = (a: number): number => { const wide = BLOCK * px, next = (Math.floor((f.from + a) / wide) + 1) * wide - f.from; return next - a < SLICE * px ? next + wide : next; };
  const close = () => {
    if (!many) return;
    if (last && last.body === out.at(-1) && many.a - last.b <= BESIDE * px && many.b - many.a < SLICE * px) {
      out.pop();
      many = { ...last, b: many.b, tok: last.tok + many.tok, ms: last.ms + many.ms, size: Math.max(last.size, many.size), on: last.on || many.on };
    }
    const { a, tok, ms: long, size, on } = many, end = Math.max(many.b, a + LEAST * px), v = tok / long;
    out.push(many.body = { kind: Seg.gen, ref: -1, on, t: [a, end], h: [high(v), high(v)], d: [size / scale, size / scale], pace: [a, end, v] });
    taken = end;
    last = many;
    many = null;
  };
  /* whoever begins on the same strip before the last of these segments ends: he can not stand there too, so what he writes meanwhile is added */
  const beside = (e: number, to: number): Floats[] => { const out = new Map<number, Floats>(); for (let q = e + 1; q < kinds.length && spans[q * 2]! < to; q++) { const own = f.refs[refs[q]!]?.looks; if (own) out.set(refs[q]!, pace.subarray(own[0], own[1])); } return [...out.values()]; };
  for (let k = 0, e = 0; k < kinds.length; k = e + 1) {
    const ref = refs[k]!, r = f.refs[ref];
    e = k;
    if (kinds[k]! > Seg.hold || !r) continue;
    /* all parts of it: reading, writing, and what a pause has torn apart */
    while (e + 1 < kinds.length && refs[e + 1] === ref) e++;
    const from = spans[k * 2]!, to = spans[e * 2 + 1]!, full = sizeOf(r);
    let wrote = 0, was = 0;
    for (let q = k; q <= e; q++) if (kinds[q] === Seg.gen) wrote += ms(q); else if (kinds[q] === Seg.read) was += ms(q);
    /* how long it has read and written in all, for the edges of the picture may cut something off, and what it has written since somebody looks. Of one that has only just begun
     * nobody knows yet how fast it is: until then it is as fast as the others */
    const { read, gen, readLater, genLater, before } = r.whole ?? { read: r.readSec * 1000, gen: wrote, readLater: 0, genLater: 0, before: 0 }, own = r.gen - before;
    const rate = own / Math.max(1, gen) * 1000, others = gen < 1500 ? f.gen.facts?.per ?? rate : rate, usual = r.tps || (own > 0 ? Math.min(rate, others) : others);
    if (to - from < NARROW * px) {
      /* somebody else on the same strip may not have ended yet: nobody can stand where another one stands */
      if (!wrote || to <= taken) continue;
      if (many && (from - many.b > BESIDE * px || from >= many.until)) close();
      many ??= { a: Math.max(from, taken), b: to, until: cut(from), tok: 0, ms: 0, size: 0, on: false, body: null };
      many.b = to; many.tok += usual * wrote; many.ms += wrote; many.size = Math.max(many.size, full); many.on ||= r.on;
      continue;
    }
    close();
    /* what was seen of its speed, and what it wrote while nobody watched: all of it without what is known, in the rest of the time */
    const [begin, stop] = r.looks ?? [0, pace.length];
    let p = begin, tok = 0, seen = 0, left = wrote + genLater, unread = was + readLater;
    while (p < stop && pace[p + 1]! <= from) p += 3;
    for (let q = p; q < stop && pace[q]! < to - 0.5; q += 3) { const part = Math.min(to, pace[q + 1]!) - Math.max(from, pace[q]!); tok += pace[q + 2]! * part / 1000; seen += part; }
    const unseen = own > 0 && gen - seen > 400 ? clamp((own - tok) / (gen - seen) * 1000, usual * 0.25, usual * 2) : usual;
    /* its text grows while it is read, from what was in the cache already, and while it is written. That is counted back from its end */
    const n = r.n ?? 1, prompt = Math.max(0, full - r.gen / n), had = Math.min(prompt, r.cached / n), writing = usual / 1000 / n, reading = (prompt - had) / Math.max(1, read);
    for (let q = k; q <= e; q++) {
      const kind = kinds[q]! as Seg, a = Math.max(spans[q * 2]!, Math.min(taken, spans[q * 2 + 1]!)), b = Math.max(spans[q * 2 + 1]!, a + LEAST * px), body: Body = { kind, ref, on: r.on, t: [a, b], h: [0, 0], d: [], pace: [] };
      if (kind === Seg.read) body.d = [unread - (a - spans[q * 2]!), unread -= ms(q)].map((v) => clamp(prompt - reading * v, had, prompt) / scale);
      else if (kind === Seg.hold) { body.t = held.at(a, b); body.h = body.t.map(() => 0); body.d = body.t.map((t) => held.size(t) / scale); }
      else {
        const end = spans[q * 2 + 1]!, looks: number[] = [];
        left -= ms(q);
        while (p < stop && pace[p + 1]! <= a) p += 3;
        for (; p < stop && pace[p]! < end - 0.5; p += 3) looks.push(Math.max(a, pace[p]!), Math.min(end, pace[p + 1]!), pace[p + 2]!);
        body.pace = whole(r.on ? calm(looks) : looks, a, end, unseen, r.on);
        for (const other of beside(e, to)) body.pace = together(body.pace, other);
        if (end - a < BLOCK * px) body.pace = [a, end, average(body.pace)];
        [body.t, body.h] = steps(body.pace, SLOPE * px, high, b);
        body.d = body.t.map((t) => clamp(full - writing * (left + Math.max(0, end - t)), prompt, full) / scale);
      }
      /* what is over before the one before it ends, as wide as that is drawn, lies behind it */
      if (spans[q * 2 + 1]! > taken) { out.push(body); taken = b; }
    }
  }
  close();
  return out;
}
function average(pace: readonly number[]): number { let tok = 0, ms = 0; for (let i = 0; i < pace.length; i += 3) { const own = pace[i + 1]! - pace[i]!; tok += pace[i + 2]! * own; ms += own; } return tok / Math.max(1e-9, ms); }
/** As fast as both, as long as the first one lasts. */
function together(own: readonly number[], other: ArrayLike<number>): number[] {
  const a = own[0]!, b = own.at(-2)!, at = (list: ArrayLike<number>, t: number) => { for (let i = 0; i < list.length; i += 3) if (t >= list[i]! && t < list[i + 1]!) return list[i + 2]!; return 0; };
  const cuts = [...own, ...Array.from(other)].filter((t, i) => i % 3 < 2 && t >= a && t <= b).sort((p, q) => p - q), out: number[] = [];
  for (let i = 1; i < cuts.length; i++) { const p = cuts[i - 1]!, q = cuts[i]!; if (q - p > 0.5) out.push(p, q, at(own, (p + q) / 2) + at(other, (p + q) / 2)); }
  return out.length ? out : [...own];
}
/** After a look at the server that came late the next one follows at once, and what was written in between seems to have taken no time. So the last moment counts
 * together with the one before it, as long as it is short. */
function calm(own: number[]): number[] {
  const n = own.length, [a = 0, b = 0, v = 0, c = 0, d = 0, w = 0] = own.slice(-6);
  return n > 3 && d - c < 700 ? [...own.slice(0, -6), a, d, (v * (b - a) + w * (d - c)) / Math.max(1, b - a + d - c)] : own;
}
/** The speed from `a` to `b` without a hole. Where nobody has watched it is `rest`; a moment between two looks belongs to one of them, and `on` = what still runs goes on as it did
 * at the last look. */
function whole(own: readonly number[], a: number, b: number, rest: number, on: boolean): number[] {
  const out: number[] = [];
  let at = a;
  for (let i = 0; i < own.length; i += 3) {
    const from = own[i]! - at > 400 ? own[i]! : at;
    if (from > at) out.push(at, from, rest);
    out.push(from, at = own[i + 1]!, own[i + 2]!);
  }
  if (!out.length || (b - at > 400 && !on)) out.push(at, b, rest); else out[out.length - 2] = b;
  return out;
}
/** Level as long as the speed was the same, and a short slope to the next: what is seen at a moment is what it was then. */
function steps(pace: readonly number[], slope: number, high: High, end: number): [t: number[], h: number[]] {
  const t = [pace[0]!], h = [high(pace[2]!)];
  for (let i = 3; i < pace.length; i += 3) { const c = pace[i]!, w = Math.min(slope / 2, (c - pace[i - 3]!) * 0.35, (pace[i + 1]! - c) * 0.35); t.push(c - w, c + w); h.push(high(pace[i - 1]!), high(pace[i + 2]!)); }
  t.push(end); h.push(h[h.length - 1]!);
  return [t, h];
}
/** What somebody had in the context while he was paused: his text is out of it until it is read again. */
function holds({ context: c, from, to }: Frame, { ids }: LaneData): { at: (a: number, b: number) => number[]; size: (t: number) => number } {
  if (!c || !ids.length) return { at: (a, b) => [a, b], size: () => 0 };
  const step = (to - from) / c.columns, mine = c.people.map((p) => p.id !== null && ids.includes(p.id));
  return {
    at: (a, b) => { const out = [a]; for (let k = Math.floor(a / step) + 1; k * step < b; k++) out.push(k * step); out.push(b); return out; },
    size: (t) => { const k = clamp(Math.floor(t / step), 0, c.columns - 1); let sum = 0; for (let s = 0; s < c.slots; s++) if (mine[c.owners[s * c.columns + k]!]) sum += c.sizes[s * c.columns + k]!; return sum; },
  };
}
/** How wide a front is at least, in ms, but for a quarter of them: the sides must not be wider, else they look like time. */
export function usualWidth(rows: readonly Body[][]): number { const w = rows.flat().filter((q) => q.kind === Seg.gen).map((q) => q.t[q.t.length - 1]! - q.t[0]!).sort((a, b) => a - b); return w[w.length >> 2] ?? 0; }

/* ── how it is drawn ── */
/** A strip: where its front edge is, how many pixels go to its back, how high the scale is, how high a plate is, and how far a body leans to the right for every pixel that it goes back. */
export interface Ground { base: number; deep: number; high: number; low: number; slant: number; x: (t: number) => number }
/** The least that is seen of a text: a small one is still somebody. */
const THIN = 1.5;
const up = (g: Ground, { kind, h }: Body, i: number): number => (kind === Seg.gen ? h[i]! * g.high : g.low), back = (g: Ground, { d }: Body, i: number): number => Math.max(Math.min(THIN, g.deep), d[i]! * g.deep);
interface Tones { shades: string[]; side: string; head: string; foot: string; line: string }
const tones = new Map<string, Tones>(), SHADES = 9;
/** What falls towards the light is a little lighter. The front is dark at its foot, so that the ridges stand out and not the walls below them. */
function tonesOf(color: string, low: boolean): Tones {
  const key = color + low;
  let t = tones.get(key);
  if (!t) {
    if (tones.size > 60) tones.clear();
    const dark = mix(color, PANEL, 0.4), light = mix(color, "#ffffff", low ? 0.06 : 0.14);
    tones.set(key, t = { shades: Array.from({ length: SHADES }, (_, i) => mix(dark, light, i / (SHADES - 1))), side: mix(color, PANEL, 0.62), head: mix(color, PANEL, low ? 0.3 : 0.22), foot: mix(color, PANEL, low ? 0.4 : 0.84), line: mix(color, "#ffffff", low ? 0.15 : 0.5) });
  }
  return t;
}
/** Lines like the floors of a house go across the fronts at some speeds, and along the tops at some sizes: so both can be counted without pointing at them. */
export interface Lines { speeds: readonly number[]; sizes: readonly number[] }
/** What of somebody lies in the context, column by column, in tokens. */
function heldBy(f: Frame, l: LaneData): Float32Array {
  const n = f.context?.columns ?? 0, { size } = holds(f, l);
  return Float32Array.from({ length: n }, (_, k) => size((k + 0.5) * (f.to - f.from) / n));
}
/** It lies on his strip while he does nothing, as deep as the text is large, and is gone as soon as the server puts it away. `step` = how long a column is. */
export function drawCarpet(ctx: Ctx, deep: Float32Array, step: number, g: Ground): void {
  const n = deep.length;
  ctx.beginPath();
  for (let k = 0; k < n; k++) {
    if (!(deep[k]! > 0)) continue;
    ctx.moveTo(g.x(k * step), g.base);
    for (; k < n && deep[k]! > 0; k++) { const y = g.base - Math.max(THIN, deep[k]! * g.deep); ctx.lineTo(g.x(k * step), y); ctx.lineTo(g.x((k + 1) * step), y); }
    ctx.lineTo(g.x(k * step), g.base);
    ctx.closePath();
  }
  ctx.fill();
}
/** Everybody on one strip, from the far end to the near one. `dim` = how far a body steps back, 0 to 1. It gets darker and not thinner: whatever is behind it stays hidden. */
export function drawBodies(ctx: Ctx, bodies: readonly Body[], no: number, g: Ground, lines: Lines, dim: (q: Body) => number): void {
  const { base, slant, x } = g, n = bodies.length, right = slant >= 0, person = personColor(no), of = (q: Body): string => { const c = q.kind === Seg.read ? READ : q.kind === Seg.hold ? HOLD : person, k = dim(q); return k ? mix(c, PANEL, k) : c; };
  /* a dark edge around all of them, half of it below them: two of one colour that stand one before the other would be one */
  ctx.beginPath();
  for (const q of bodies) if (q.kind === Seg.gen) {
    const m = q.t.length - 1, u = back(g, q, 0), v = back(g, q, m);
    ctx.moveTo(x(q.t[0]!), base); ctx.lineTo(x(q.t[0]!) + u * slant, base - u);
    q.t.forEach((t, i) => { const w = back(g, q, i); ctx.lineTo(x(t) + w * slant, base - up(g, q, i) - w); });
    ctx.lineTo(x(q.t[m]!) + v * slant, base - v); ctx.lineTo(x(q.t[m]!), base);
    q.t.forEach((_t, i) => ctx.lineTo(x(q.t[m - i]!), base - up(g, q, m - i)));
    ctx.closePath();
  }
  ctx.strokeStyle = PANEL; ctx.lineWidth = 3; ctx.lineJoin = "round"; ctx.stroke();
  for (let i = 0; i < n; i++) {
    const q = bodies[right ? i : n - 1 - i]!, { t, d } = q, m = t.length, gen = q.kind === Seg.gen, { shades, side } = tonesOf(of(q), !gen), e = right ? m - 1 : 0;
    for (let j = 0; j < m - 1; j++) {
      const k = right ? j : m - 2 - j, xa = x(t[k]!), xb = x(t[k + 1]!), ya = base - up(g, q, k), yb = base - up(g, q, k + 1), ua = back(g, q, k), ub = back(g, q, k + 1), run = xb - xa;
      /* turned away: hidden behind the front */
      if (run + (yb - ya) * slant <= 0) continue;
      ctx.fillStyle = shades[Math.round(clamp(0.6 + (yb - ya) / Math.max(1, run) * 0.12, 0.2, 1) * (SHADES - 1))]!;
      /* a hair wider than it is: between two of them the ground would shine through */
      const more = j < m - 2 ? 0.4 : 0;
      ctx.beginPath(); ctx.moveTo(xa, ya); ctx.lineTo(xb + more, yb); ctx.lineTo(xb + more + ub * slant, yb - ub); ctx.lineTo(xa + ua * slant, ya - ua); ctx.closePath(); ctx.fill();
    }
    if (gen && lines.sizes.length) {
      ctx.beginPath();
      for (const w of lines.sizes) for (let k = 0; k < m - 1; k++) {
        const xa = x(t[k]!), run = x(t[k + 1]!) - xa, ya = base - up(g, q, k), fall = base - up(g, q, k + 1) - ya, u = w * g.deep;
        if (d[k + 1]! <= w || run + fall * slant <= 0) continue;
        const c = d[k]! >= w ? 0 : (w - d[k]!) / (d[k + 1]! - d[k]!);
        ctx.moveTo(xa + run * c + u * slant, ya + fall * c - u); ctx.lineTo(xa + run + u * slant, ya + fall - u);
      }
      /* light ones here and dark ones on the front: they count different things */
      ctx.strokeStyle = mix(of(q), "#ffffff", 0.42); ctx.lineWidth = 0.8; ctx.stroke();
    }
    const xe = x(t[e]!), u = back(g, q, e), y = base - up(g, q, e);
    if (u * Math.abs(slant) > 0.3) { ctx.fillStyle = side; ctx.beginPath(); ctx.moveTo(xe, base); ctx.lineTo(xe, y); ctx.lineTo(xe + u * slant, y - u); ctx.lineTo(xe + u * slant, base - u); ctx.closePath(); ctx.fill(); }
  }
  /* all fronts lie in one plane before everything else on the strip, so those of one colour are painted together at the end */
  const groups = new Map<string, Body[]>();
  for (const q of bodies) { const key = of(q) + (q.kind !== Seg.gen), own = groups.get(key); if (own) own.push(q); else groups.set(key, [q]); }
  let most = 0;
  for (const q of bodies) if (q.kind === Seg.gen) for (const v of q.h) if (v > most) most = v;
  for (const own of groups.values()) {
    const gen = own[0]!.kind === Seg.gen, { head, foot, line } = tonesOf(of(own[0]!), !gen), paint = ctx.createLinearGradient(0, base - (gen ? most * g.high : g.low), 0, base);
    /* equally high is equally light, all along the strip */
    paint.addColorStop(0, head); paint.addColorStop(1, foot);
    ctx.fillStyle = paint; ctx.beginPath();
    for (const q of own) { ctx.moveTo(x(q.t[0]!), base); q.t.forEach((t, i) => ctx.lineTo(x(t), base - up(g, q, i))); ctx.lineTo(x(q.t[q.t.length - 1]!), base); ctx.closePath(); }
    ctx.fill();
    if (gen && lines.speeds.length) {
      ctx.beginPath();
      for (const v of lines.speeds) if (v < most) {
        const y = Math.round(base - v * g.high) + 0.5;
        for (const { t, h } of own) for (let i = 0; i < t.length - 1; i++) { const p = h[i]!, q = h[i + 1]!; if (p <= v && q <= v) continue; const a = p >= v ? 0 : (v - p) / (q - p), b = q >= v ? 1 : (v - p) / (q - p), w = t[i + 1]! - t[i]!; ctx.moveTo(x(t[i]! + w * a), y); ctx.lineTo(x(t[i]! + w * b), y); }
      }
      const was = ctx.globalAlpha; ctx.globalAlpha = was * 0.5; ctx.strokeStyle = PANEL; ctx.lineWidth = 1; ctx.stroke(); ctx.globalAlpha = was;
    }
    ctx.strokeStyle = line; ctx.lineWidth = gen ? 1.4 : 0.8; ctx.lineJoin = "round"; ctx.beginPath();
    for (const q of own) q.t.forEach((t, i) => { if (i) ctx.lineTo(x(t), base - up(g, q, i)); else ctx.moveTo(x(t), base - up(g, q, i)); });
    ctx.stroke();
  }
}
/** The edges of its front, how high it is at one of its points, and at most. */
export function traceFront(ctx: Ctx, q: Body, g: Ground): void { ctx.beginPath(); ctx.moveTo(g.x(q.t[0]!), g.base); q.t.forEach((t, i) => ctx.lineTo(g.x(t), g.base - up(g, q, i))); ctx.lineTo(g.x(q.t[q.t.length - 1]!), g.base); ctx.closePath(); }
export const heightAt = up, heightOf = (q: Body, g: Ground): number => Math.max(...q.t.map((_t, i) => up(g, q, i)));

/* ── what is seen at a point ── */
/** Where the top of somebody is at a moment, in pixels above his strip, and how fast he was. */
export function topAt(bodies: readonly Body[], g: Ground, at: number): { y: number; tps: number; body: Body } | null {
  /* a plate that is narrower than can be seen reaches into who comes after it, and he is what is seen */
  for (let b = bodies.length - 1; b >= 0; b--) {
    const body = bodies[b]!, { t, pace } = body, n = t.length;
    if (at < t[0]! || at > t[n - 1]!) continue;
    let i = 1;
    while (i < n - 1 && t[i]! < at) i++;
    const a = up(g, body, i - 1), k = (at - t[i - 1]!) / Math.max(1e-9, t[i]! - t[i - 1]!);
    let tps = 0;
    for (let p = 0; p < pace.length; p += 3) if (at >= pace[p]!) tps = pace[p + 2]!;
    return { y: a + (up(g, body, i) - a) * k, tps, body };
  }
  return null;
}
/** The body that is seen at a point, or null: its front, its top, or the side that is turned to us. `at` = the moment of that point. */
export function bodyAt(bodies: readonly Body[], g: Ground, px: number, py: number, at: number): Body | null {
  const { base, slant, x } = g, front = py <= base ? topAt(bodies, g, at) : null;
  if (front && py >= base - front.y - 1) return front.body;
  for (let i = bodies.length - 1; i >= 0; i--) { const q = bodies[slant >= 0 ? i : bodies.length - 1 - i]!; if (behind(q)) return q; }
  return null;
  /* u = how many pixels a point lies behind the front. On the top: px = x + u·slant and py = y − u, with x and y along one piece */
  function behind(q: Body): boolean {
    const { t } = q, n = t.length;
    for (let i = 0; i < n - 1; i++) {
      const xa = x(t[i]!), ya = base - up(g, q, i), run = x(t[i + 1]!) - xa, fall = base - up(g, q, i + 1) - ya, det = run + fall * slant;
      if (det <= 0) continue;
      const k = (px - xa - (ya - py) * slant) / det, u = ya + fall * k - py, a = back(g, q, i);
      if (k >= 0 && k <= 1 && u >= -0.5 && u <= a + (back(g, q, i + 1) - a) * k + 0.5) return true;
    }
    const e = slant >= 0 ? n - 1 : 0, u = slant ? (px - x(t[e]!)) / slant : -1;
    return u >= 0 && u <= back(g, q, e) && py <= base - u && py >= base - u - up(g, q, e);
  }
}

/* ── the context by whose text it is ── */
export interface Layer { who: number; own: Float32Array; /** What lies below it. */ under: Float32Array }
/** By person and not by slot, in the order of the lanes: so nobody changes his place in it when he gets another slot. */
export function layersOf(c: ContextData, lanes: readonly LaneData[]): { layers: Layer[]; sum: Float32Array<ArrayBuffer> } {
  const n = c.columns, sum = new Float32Array(n), place = c.people.map((p, i) => { const lane = p.id === null ? -1 : lanes.findIndex((l) => l.ids.includes(p.id!)); return { i, k: lane >= 0 ? lane : p.name ? 1e3 : 1e4 }; }).sort((p, q) => p.k - q.k || p.i - q.i);
  const layers = place.map(({ i: who }): Layer => {
    const own = new Float32Array(n), under = Float32Array.from(sum);
    for (let s = 0; s < c.slots; s++) for (let k = 0; k < n; k++) if (c.owners[s * n + k] === who) own[k]! += c.sizes[s * n + k]!;
    for (let k = 0; k < n; k++) sum[k]! += own[k]!;
    return { who, own, under };
  });
  return { layers, sum };
}
