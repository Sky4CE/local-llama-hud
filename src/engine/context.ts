/* What the shared context held at any moment. A slot keeps the text of its last request until the next one takes
 * its place. With one context for all slots their sum is what counts, and an idle slot does not keep its text for
 * long: as soon as a request begins in another one, the server moves it out of the context into its cache in RAM.
 * (Checked with a real log: right in all of the 145 cases in which it said what a slot still had.) */
import { lowerBound, MINUTE } from "../shared/base.ts";
import { slotsFresh, watch } from "./live.ts";
import { log } from "./logfile.ts";
import type { Options } from "./options.ts";
import { newest, promptOf, rows, startOf } from "./rows.ts";
import { stats } from "./stats.ts";
import type { Id, Row } from "./types.ts";
import { whoRuns } from "./who.ts";
import { runningWork } from "./work.ts";

/** One context for all slots (--kv-unified): the log says so, or the start file. */
export const sharedContext = (): boolean => !!log.run && !!(log.run.unified || log.run.args?.["kv-unified"]);

/** How many contexts of the size that a slot tells there are: one for all slots, or one for each of them (-np without --kv-unified). Where the log does not say it, it shows
 * as soon as the slots hold more together than one of them could. */
export const contexts = (): number => (!sharedContext() && (log.run?.unified === false || watch.apart) ? Math.max(1, watch.count) : 1);

/** Whether the server empties idle slots: it needs one context for all and a cache in RAM to move the texts to. */
const empties = (unified: boolean, args: Options | null | undefined): boolean => (unified || !!args?.["kv-unified"]) && args?.["cache-ram"] !== "0" && !args?.["no-cache-idle-slots"];
function clearsIdle(id: string | undefined): boolean {
  if (!id) return watch.clears === true;                                          /* no log: only what was seen */
  const own = log.runs.find((r) => r.id === id), args = own?.args ?? stats.runs.find((r) => r.log === id)?.cfg.args, run = own ?? (args ? undefined : log.run);     /* a start of which nothing is known any more: as the one of now */
  if (run?.keeps || (run && run === log.run && watch.clears === false)) return false;
  return empties(!!run?.unified, args ?? run?.args);
}

/** The text of one request in its slot: what it found there, read and wrote; then it stays. */
interface Held { task: number | null; slot: number; from: number; mid: number; end: number; to: number; found: number; prompt: number; size: number; id: Id | null; log: string | undefined; /** How large the context was then: another start may have had another one. */ nCtx: number; /** Paused: its text is out of the context until it is read again, which takes the last part of the pause; pace = tokens per ms. */ holds?: [number, number][]; pace?: number; /** What there is of it now, if that is not all. */ now?: number }
export interface ContextPicture {
  /** Tokens by column and slot, as a share of nothing: slots × columns. */
  sizes: Float32Array<ArrayBuffer>; owners: (Id | null)[][]; slots: number[]; columns: number; limit: number; most: number;
}
const LOOK_BACK = 6 * 60 * MINUTE;

/** Every text that lay in the slots, with when it came and when it left. */
interface Texts { slots: number[]; held: Held[][]; limit: number; shared: boolean }
function textsIn(from: number, to: number, now: number): Texts | null {
  const list: Row[] = [];
  for (let i = lowerBound(rows, from - LOOK_BACK); i < rows.length && rows[i]!.t < to + 60 * MINUTE; i++) { const x = rows[i]!; if (x.n === 1 && x.ctx && x.slot !== null && x.slot !== undefined && startOf(x) < to) list.push(x); }
  const bySlot = new Map<number, Held[]>(), add = (h: Held) => { const l = bySlot.get(h.slot); if (l) l.push(h); else bySlot.set(h.slot, [h]); };
  for (const x of list) {
    const start = startOf(x), h: Held = { task: x.task ?? null, slot: x.slot!, from: start, mid: Math.min(x.t, start + x.readSec * 1000), end: x.t, to: Infinity, found: x.cached || 0, prompt: promptOf(x), size: x.ctx!, id: x.side ? null : x.conv ?? null, log: x.log, nCtx: x.nCtx ?? 0 };
    /* what it had to read again is known with the time that this took; its own prompt may have been read far more slowly, beside others */
    if (x.holds) { h.holds = x.holds; h.pace = x.lost?.why === "full" && x.lost.sec ? x.lost.tok / (x.lost.sec * 1000) : x.read / Math.max(1, x.readSec * 1000); }
    add(h);
  }
  const work = runningWork(now), who = whoRuns(work, now);
  for (const g of work) if (g.from <= to) {
    /* the log tells its pauses, and the slot the one that goes on */
    const start = g.run?.start ?? 0, readMs = g.parts.reduce((ms, p) => (p.kind === "read" ? ms + p.to - p.from : ms), 0), pace = g.read / Math.max(1, readMs), holds = (g.open?.holds ?? []).map((q): [number, number] => [start + q.from, start + (q.to ?? Infinity)]);
    if (g.held && holds.at(-1)?.[1] !== Infinity) holds.push([watch.slots.get(g.slot)?.movedAt ?? now, Infinity]);
    const waits = holds.at(-1)?.[1] === Infinity, size = waits ? g.most : g.ctx || g.cached + g.read + g.gen;
    /* it is being read again: so much is there, and so long the rest still takes */
    if (waits && g.ctx) holds.at(-1)![1] = now + (g.most - g.ctx) / (pace || Infinity);
    add({ task: g.task, slot: g.slot, from: g.from, mid: g.gen && readMs ? g.from + readMs : g.to, end: g.to, to: Infinity, found: g.cached, prompt: g.gen ? Math.max(0, size - g.gen) : size, size, id: who.get(g)?.side ? null : who.get(g)?.id ?? null, log: g.run?.id, nCtx: watch.nCtx, ...(holds.length ? { holds, pace } : {}), ...(waits ? { now: g.ctx } : {}) });
  }
  if (!bySlot.size) return null;
  const limit = watch.nCtx || list[list.length - 1]?.nCtx || 0, known = new Map(log.runs.map((r) => [r.id, r]));
  const starts = log.runs.filter((r) => r.start !== null).map((r) => r.start!), clears = new Map<string | undefined, boolean>();
  for (const l of bySlot.values()) for (const h of l) if (!clears.has(h.log)) clears.set(h.log, clearsIdle(h.log));
  /* the log knows to the millisecond which slots were idle when a request began; of older starts only the requests are left */
  const guessed = (h: Held): boolean => { const first = h.log ? known.get(h.log)?.first : undefined; return !!clears.get(h.log) && (first === undefined || h.task === null || h.task < first); };
  const begins = [...bySlot.values()].flat().filter((h) => !!clears.get(h.log)).map((h) => ({ t: h.from, slot: h.slot })).sort((a, b) => a.t - b.t);
  for (const [slot, held] of bySlot) {
    held.sort((a, b) => a.from - b.from);
    held.forEach((h, i) => {
      const next = held[i + 1];
      h.to = Math.min(next ? next.from : Infinity, h.end + LOOK_BACK);
      const again = next && next.log === h.log ? undefined : starts.find((s) => s > h.end) ?? (next ? h.end : undefined);
      if (again !== undefined) h.to = Math.min(h.to, again);     /* started again: empty */
      const run = h.log ? known.get(h.log) : undefined;
      if (run && h.task !== null) h.to = Math.min(h.to, h.end + Math.min(run.gone.get(h.task) ?? Infinity, clears.get(h.log) ? run.idle.get(h.task) ?? Infinity : Infinity));
      /* a request that runs and of which the log has not told yet, for that is read only every few seconds */
      if (clears.get(h.log)) for (const g of work) if (!g.open && g.slot !== slot && g.from >= h.end) h.to = Math.min(h.to, g.from);
      if (guessed(h)) for (let k = lowerBound(begins, h.end); k < begins.length && begins[k]!.t < h.to; k++) if (begins[k]!.slot !== slot) { h.to = begins[k]!.t; break; }
    });
  }
  const slots = [...bySlot.keys()].sort((a, b) => a - b);
  return { slots, held: slots.map((s) => bySlot.get(s)!), limit: limit * contexts(), shared: contexts() === 1 };
}
/** How much of a text is in its slot at a moment. */
function sizeAt(h: Held, time: number): number {
  if (time >= h.end) return h.now ?? h.size;
  const { holds } = h;
  if (!holds) return time <= h.mid ? part(h.found, h.prompt, time - h.from, h.mid - h.from) : part(h.prompt, h.size, time - h.mid, h.end - h.mid);
  /* the time of a pause does not count: it goes on where it was */
  const worked = (until: number) => holds.reduce((n, [a, b]) => n - Math.max(0, Math.min(until, b) - a), until), own = worked(time), hold = holds.find(([a, b]) => time > a && time < b);
  const full = own <= h.mid ? part(h.found, h.prompt, own - h.from, h.mid - h.from) : part(h.prompt, h.size, own - h.mid, worked(h.end) - h.mid);
  return hold ? Math.max(0, full - (hold[1] - time) * (h.pace || Infinity)) : full;
}
const part = (a: number, b: number, ms: number, of: number): number => a + (b - a) * Math.min(1, ms / Math.max(1, of));
/** What each slot holds, and all of them together, at one moment after the other. With every step it is the same object. */
function heldAt({ held: all, limit, shared }: Texts, moments: ArrayLike<number>, tell: (now: { sizes: number[]; who: (Id | null)[]; sum: number }, i: number) => void): void {
  const at = all.map(() => 0), out = { sizes: all.map(() => 0), who: all.map((): Id | null => null), sum: 0 }, idle: { s: number; end: number }[] = [];
  for (let i = 0; i < moments.length; i++) {
    const time = moments[i]!;
    let most = 0;
    out.sum = idle.length = 0;
    for (let s = 0; s < all.length; s++) {
      const held = all[s]!;
      while (at[s]! < held.length && held[at[s]!]!.to <= time) at[s]!++;
      const h = held[at[s]!], on = h && h.from <= time;
      out.who[s] = on ? h.id : null;
      out.sum += out.sizes[s] = on ? sizeAt(h, time) : 0;
      if (on) most = Math.max(most, h.nCtx);
      if (on && time >= h.end) idle.push({ s, end: h.end });
    }
    most ||= limit;
    /* older texts of idle slots have to go when the room is needed: the log tells it, but not that of long ago */
    if (shared && most && out.sum > most) for (const { s } of idle.sort((a, b) => a.end - b.end)) { if (out.sum <= most) break; out.sum -= out.sizes[s]!; out.sizes[s] = 0; }
    /* and one that is paused comes back only as far as there is room: when exactly it is read again the log does not say */
    if (shared && most && out.sum > most) all.forEach((held, s) => {
      if (!held[at[s]!]?.holds?.some(([a, b]) => time > a && time < b)) return;
      const more = Math.min(out.sizes[s]!, Math.max(0, out.sum - most));
      out.sum -= more;
      out.sizes[s]! -= more;
    });
    /* what is still too much comes from reckoning with averages */
    if (shared && most && out.sum > most) { const part = most / out.sum; out.sizes.forEach((v, s) => { out.sizes[s] = v * part; }); out.sum = most; }
    tell(out, i);
  }
}
/** How much was in there at most, column by column, while the server was at work: that is when a request ends, right before the next one begins
 * and the idle slots are emptied, or at the end of the column if one goes on. */
function fullest(texts: Texts, from: number, to: number, columns: number, now: number): Float32Array<ArrayBuffer> {
  const end = Math.min(to, now), step = (to - from) / columns, list: number[] = [], most = new Float32Array(columns), note = (t: number) => { if (t >= from && t <= end) list.push(t); };
  for (const held of texts.held) for (const h of held) { note(h.from - 1); note(h.end); for (let t = from + Math.max(1, Math.ceil((h.from - from) / step)) * step; t < h.end; t += step) note(t - 1); }
  const moments = Float64Array.from(list).sort();
  heldAt(texts, moments, ({ sum }, i) => { const c = Math.min(columns - 1, Math.floor((moments[i]! - from) / step)); if (sum > most[c]!) most[c] = sum; });
  return most;
}
/** Only that: for periods in which a column stands for hours. */
export function fullestIn(from: number, to: number, columns: number, now: number): Float32Array<ArrayBuffer> | null { const texts = textsIn(from, to, now); return texts && fullest(texts, from, to, columns, now); }
export function contextIn(from: number, to: number, columns: number, now: number): ContextPicture | null {
  const texts = textsIn(from, to, now);
  if (!texts) return null;
  const { slots, limit } = texts, sizes = new Float32Array(slots.length * columns), owners: (Id | null)[][] = slots.map(() => new Array<Id | null>(columns).fill(null)), step = (to - from) / columns;
  /* the columns tell how it was at their ends: what was highest may lie between two of them */
  let most = fullest(texts, from, to, 1, now)[0]!;
  heldAt(texts, Array.from({ length: columns }, (_, k) => from + (k + 1) * step).filter((t) => t <= now + step), (q, c) => {
    for (let s = 0; s < slots.length; s++) { sizes[s * columns + c] = q.sizes[s]!; owners[s]![c] = q.who[s]!; }
    most = Math.max(most, q.sum);
  });
  /* what an idle slot holds now it tells itself */
  if (to >= now - 1500 && slotsFresh(now)) for (let c = Math.min(columns - 1, Math.floor((now - from) / step)), k = Math.max(0, c - 1); k <= c; k++) slots.forEach((slot, s) => { const own = watch.slots.has(slot) ? undefined : watch.holds.get(slot); if (own !== undefined) sizes[s * columns + k] = own; });
  return { sizes, owners, slots, columns, limit, most };
}

/** What lies in the context at this moment, and whose it is. Null as long as the server has not told it. */
export function heldNow(now: number): { id: Id | null; size: number }[] | null {
  if (!slotsFresh(now) || !watch.holds.size) return null;
  const work = runningWork(now), who = whoRuns(work, now), out: { id: Id | null; size: number }[] = [];
  for (const [slot, size] of watch.holds) {
    const g = work.find((q) => q.slot === slot && watch.slots.has(slot)), x = g ? undefined : newest(400, (q) => q.slot === slot && q.log === log.run?.id);
    if (size > 0) out.push({ id: g ? (who.get(g)?.side ? null : who.get(g)?.id ?? null) : x && !x.side ? x.conv ?? null : null, size });
  }
  return out;
}

/** The most that conversations answered at the same time took of the context they share. */
export interface Peak { most: number; at: number; many: number; agents: boolean }
let peakMemo: Peak & { key: string } = { key: "", most: 0, at: 0, many: 0, agents: false };
export function sharedPeak(all: Row[], nCtx: number): Peak {
  const list = all.filter((x) => x.ctx && x.n === 1 && x.nCtx === nCtx), key = [nCtx, list.length, list[0]?.t, list[list.length - 1]?.t].join();
  if (key === peakMemo.key) return peakMemo;
  const starts = list.map((x) => ({ x, a: startOf(x) })).sort((p, q) => p.a - q.a), on = new Set<Row>();
  let i = 0, most = 0, at = 0, many = 0, agents = false;
  for (const x of list) {                                                      /* in the order in which they ended */
    /* one right after the other is not at the same time */
    while (i < starts.length && starts[i]!.a < x.t - 250) on.add(starts[i++]!.x);
    const sizes = new Map<number | Row, number>();                             /* a conversation has one request at a time */
    for (const p of on) {
      if (p.t < x.t) { on.delete(p); continue; }
      const who = p.conv || p, size = p.ctx! - p.gen * Math.max(0, Math.min(1, (p.t - x.t) / Math.max(1, p.gen / p.tps * 1000)));
      if (p === x || !sizes.has(who)) sizes.set(who, size);
    }
    const sum = [...sizes.values()].reduce((a, b) => a + b, 0);
    if (sum > most) { most = sum; at = x.t; many = sizes.size; agents = [...on].some((p) => p.boss); }
  }
  peakMemo = { key, most: Math.round(most), at, many, agents };
  return peakMemo;
}
