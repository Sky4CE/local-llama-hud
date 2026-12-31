/* What runs right now: the slots, how far each of them has come, and the speed of the last second. */
import { num, MINUTE } from "../shared/base.ts";
import { pollEvery } from "./env.ts";
import { Table } from "./table.ts";

/** A slot at work, as /slots tells it. */
export interface Working {
  task: number; sig: string; gen: number; read: number; ctx: number; most: number;
  /** The size of its prompt, once it is known. */
  size: number | null;
  /** Paused: it has worked already, and its text is not there any more. */
  held: boolean;
  cached: number; nCtx: number; since: number; read0: number; genAt: number | null; gen0: number; movedAt: number;
}
interface RawSlot {
  id: number; id_task?: number; n_ctx?: number; is_processing?: boolean; n_prompt_tokens?: number; n_prompt_tokens_processed?: number; n_prompt_tokens_cache?: number;
  next_token?: { n_decoded?: number } | { n_decoded?: number }[]; params?: Record<string, unknown>;
}
interface Seen { task: number; read: number; cached: number; gen: number; ctx: number; nCtx: number | null; params: Record<string, unknown> | null }
export const watch = {
  slots: new Map<number, Working>(), slotsAt: 0, count: 0, nCtx: 0,
  /** The last thing seen of a request in a slot, running or not: for the log, which says nothing about one that was stopped. */
  seen: new Map<number, Seen>(),
  /** The same by the number of the request, once its slot has the next one: for a server without a log. */
  past: new Map<number, Seen & { slot: number }>(),
  metrics: null as Record<string, number> | null, metricsAt: 0,
  waiting: 0,
  /** It was started without --slots. */
  noSlots: false,
  /** Since when it answers that it loads its model; 0 = it does not. */
  loading: 0,
  /** When it has said last that it is there, while it answered nothing else. */
  aliveAt: 0,
  /** When something was seen at work for the last time, and since when. */
  workedAt: 0, workedFrom: 0,
  /** What every slot holds of the context, those that have nothing to do too. */
  holds: new Map<number, number>(),
  /** The settings of the last request in each slot, as the server tells them. */
  params: new Map<number, Record<string, unknown>>(),
  /** Whether the texts of idle slots were gone when another request had begun; null = not seen yet. */
  clears: null as boolean | null,
  /** The slots hold more together than one of them could: each has a context of its own. */
  apart: false,
  fails: 0, failSince: 0, refused: false, freshAt: 0,
};
/** It answers about its slots only between two batches of a prompt, and on a slow machine one takes a minute. But that it is there it says at once. */
export const isAlive = (now: number): boolean => !watch.refused && now - watch.aliveAt < pollEvery() + 20_000;
export const slotsFresh = (now: number): boolean => now - watch.slotsAt < Math.max(5000, pollEvery() * 2.5);
/** Up to when the slots are known: now, or the last look at them if the server has not answered since. */
export const knownUntil = (now: number): number => (slotsFresh(now) || !watch.slotsAt || watch.metricsAt - watch.slotsAt > 5000 ? now : watch.slotsAt);

/* ── is there an answer at all ── */
export function noteAnswer(): void { watch.fails = 0; watch.failSince = 0; }
/** `began` = when the unanswered call was sent, `silent` = nothing came until the timeout, else it was refused at once. */
export function noteFailure(began: number, silent: boolean): void {
  watch.fails++;
  watch.loading = 0;
  watch.refused = !silent;
  watch.failSince ||= Math.max(began, Date.now() - 6500);                    /* not the hours a laptop slept */
}

/* ── speed of the last second ──
 * Growth of the token counts in /slots. /slots is answered between two batches, so a moment and a count
 * belong together exactly. Every reading is kept: the charts, their highest and their lowest value are made
 * of them. Columns: generating, reading. */
export const liveTable = new Table(2, 4096);
const FINE_MS = 15 * MINUTE;
const KINDS = [{ windowMs: 900, leastMs: 700 }, { windowMs: 3000, leastMs: 1000 }] as const;     /* prompts advance in big batches */
export const LEAST_MS = 700;
interface Track { task: number; size: number; seen: { t: number; n: number }[]; started: boolean; own: Watched | null }
const tracks: [Map<number, Track>, Map<number, Track>] = [new Map(), new Map()];
/** What was seen of a request from its first token to the last, and its fastest second, until it is stored. */
export interface Watched { list: { t: number; n: number }[]; hi: number; a: { t: number; n: number } | null; b: { t: number; n: number } | null }
export const watched = new Map<number, Watched>();
const watchedTask = (task: number): Watched => {
  let w = watched.get(task);
  if (!w) {
    if (watched.size >= 40) watched.delete(watched.keys().next().value!);
    watched.set(task, w = { list: [], hi: 0, a: null, b: null });
  }
  return w;
};
/** The last readings: {v, t} or null if nothing is being generated (read). */
export const speedNow: [{ t: number; v: number } | null, { t: number; v: number } | null] = [null, null];
let thinnedAt = 0;

const decoded = (s: RawSlot): number => num((Array.isArray(s.next_token) ? s.next_token[0] : s.next_token)?.n_decoded, 0);
export function takeSlots(data: unknown, now: number): void {
  const list = (Array.isArray(data) ? data : (data as { slots?: unknown })?.slots ?? []) as RawSlot[], working = new Map<number, Working>(), had = new Map([...watch.seen].map(([slot, s]) => [slot, s.task]));
  watch.count = list.length;
  watch.nCtx = num(list[0]?.n_ctx, watch.nCtx);
  for (const s of list) {
    const task = num(s.id_task, -1), gen = decoded(s), read = num(s.n_prompt_tokens_processed, 0), cached = num(s.n_prompt_tokens_cache, 0), ctx = num(s.n_prompt_tokens, 0), last = watch.seen.get(s.id);
    if (task >= 0 && (!last || task >= last.task)) {
      const same = last?.task === task;
      if (last && !same) { watch.past.set(last.task, { ...last, slot: s.id }); if (watch.past.size > 40) watch.past.delete(watch.past.keys().next().value!); }
      if (s.is_processing || !same) watch.seen.set(s.id, { task, read: Math.max(read, same ? last.read : 0), cached: Math.max(cached, same ? last.cached : 0), gen: Math.max(gen, same ? last.gen : 0),
        ctx: ctx || (same ? last.ctx : 0), nCtx: s.n_ctx ?? null, params: pickParams(s.params) ?? (same ? last.params : null) });
    }
    if (!s.is_processing) continue;
    const old = watch.slots.get(s.id), kept = old?.task === task ? old : null, sig = [task, gen, read, ctx].join();
    working.set(s.id, { task, sig, gen, read, ctx, most: Math.max(ctx, kept?.most ?? 0), size: kept?.size || (gen > 0 && ctx > gen ? ctx - gen : null), held: !ctx && gen + read + cached > 0, cached, nCtx: num(s.n_ctx, 0),
      since: kept?.since ?? now, read0: kept?.read0 ?? read, genAt: gen > 0 ? kept?.genAt ?? now : null, gen0: kept?.genAt ? kept.gen0 : gen, movedAt: old?.sig === sig ? old.movedAt : now });
  }
  /* a request has begun since the last look: what has become of the slots that were idle then and still are? Not where a whole request has come and gone meanwhile: that text is a new one */
  if ([...working].some(([slot, s]) => watch.slots.get(slot)?.task !== s.task)) for (const s of list) if (!working.has(s.id) && !watch.slots.has(s.id) && had.get(s.id) === num(s.id_task, -1) && (watch.holds.get(s.id) ?? 0) > 0) watch.clears = !num(s.n_prompt_tokens, 0);
  watch.holds = new Map(list.map((s) => [s.id, num(s.n_prompt_tokens, 0)]));
  if (watch.nCtx && [...watch.holds.values()].reduce((a, b) => a + b, 0) > watch.nCtx * 1.02) watch.apart = true;
  for (const s of list) if (s.params) watch.params.set(s.id, s.params);
  measure(list, now);
  if (working.size) { watch.workedFrom = Math.min(...[...working.values()].map((s) => s.since)); watch.workedAt = now; }
  watch.slots = working;
  watch.slotsAt = now;
}
const PARAMS = ["temperature", "top_p", "top_k", "min_p", "repeat_penalty", "presence_penalty", "max_tokens", "reasoning_format", "speculative.types"];
function pickParams(p: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!p) return null;
  const out: Record<string, unknown> = {};
  for (const k of PARAMS) if (p[k] !== undefined) out[k] = p[k];
  return out;
}
function measure(list: RawSlot[], now: number): void {
  const sums: [number | null, number | null] = [null, null];
  KINDS.forEach(({ windowMs, leastMs }, kind) => {
    for (const s of list) {
      const task = num(s.id_task, -1), gen = decoded(s), n = !s.is_processing ? 0 : kind === 0 ? gen : gen > 0 ? 0 : num(s.n_prompt_tokens_processed, 0), size = num(s.n_prompt_tokens, 0), map = tracks[kind]!;
      let tr = map.get(s.id);
      const last = tr?.seen[tr.seen.length - 1];
      if (n <= 0) { map.delete(s.id); continue; }
      /* a request that had to give back its part of the context is smaller all at once */
      if (!tr || !last || tr.task !== task || n < last.n || size < tr.size || now - last.t > Math.max(5000, pollEvery() * 2.5)) {
        const w = watch.slots.get(s.id), first = kind === 1 && w?.task === task && !w.read ? [{ t: w.since, n: 0 }] : [];
        tr = { task, size, seen: [...first, { t: now, n }], started: false, own: kind === 0 ? watchedTask(task) : null };
        map.set(s.id, tr);
        tr.own?.list.push(tr.seen[tr.seen.length - 1]!);
        continue;
      }
      tr.size = size;
      /* and it goes on when its count does */
      if (!tr.started && tr.seen.length === 1 && n === last.n) { last.t = now; continue; }
      const p = { t: now, n };
      tr.seen.push(p);
      tr.own?.list.push(p);
      while (tr.seen.length > 2 && now - tr.seen[1]!.t >= windowMs) tr.seen.shift();
      const base = tr.seen[0]!;
      if (now - base.t < leastMs) continue;
      const v = (n - base.n) / Math.max(1, now - base.t) * 1000;
      if (tr.own && v > tr.own.hi) Object.assign(tr.own, { hi: v, a: base, b: p });
      sums[kind] = (sums[kind] ?? 0) + v;
      tr.started = true;
    }
    const v = sums[kind];
    if (v !== null) speedNow[kind] = { t: now, v: v! };
    else if (!tracks[kind]!.size || now - (speedNow[kind]?.t ?? 0) > pollEvery() * 2 + 1000) speedNow[kind] = null;
  });
  if (sums[0] !== null || sums[1] !== null) liveTable.push(now, sums);
  if (now - thinnedAt > MINUTE) { thinnedAt = now; liveTable.thin(now - FINE_MS, "extremes"); liveTable.drop(now - 361 * MINUTE); }
}

/** Tokens per second of one slot, reading or generating. */
export function slotSpeed(slot: number): number {
  for (const map of tracks) {
    const seen = map.get(slot)?.seen, a = seen?.[0], b = seen?.[seen.length - 1];
    if (a && b && b.t - a.t >= 400) return (b.n - a.n) / (b.t - a.t) * 1000;
  }
  return 0;
}
export type Phase = "generating" | "reading" | "working" | "idle";
export function phaseNow(): Phase {
  if (speedNow[0]) return "generating";
  if (speedNow[1]) return "reading";
  if (!watch.slots.size) return (watch.metrics?.["llamacpp:requests_processing"] ?? 0) > 0 ? "working" : "idle";
  return [...watch.slots.values()].some((s) => s.gen > 0) ? "generating" : "reading";
}
