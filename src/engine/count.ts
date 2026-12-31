/* Finished requests: made out of what the log tells, filled in with everything that follows from them, put into
 * their conversation, counted and stored. */
import { DAY, maxOf, median, MINUTE, sumOf, type Span } from "../shared/base.ts";
import { dayKey, whole } from "../shared/format.ts";
import { archive, writeRows } from "./archive.ts";
import { bump, env } from "./env.ts";
import { events, logEvent, type NewEvent } from "./events.ts";
import { hardwareDuring } from "./hardware.ts";
import { watch } from "./live.ts";
import { log, noteCounted, readMark, saveMark, setStart } from "./logfile.ts";
import { FULL_ERROR, MAKES_ROOM, plainError, SERIOUS } from "./logfollow.ts";
import { addRow, alone, CLIENT_GAP_MS, companyOf, genSeconds, isSide, otherStart, promptOf, rowOfTask, rows, rowsIn, secondsOf, sidesOf, startOf } from "./rows.ts";
import { countSettings, settingsFor } from "./settings.ts";
import { fillAnew, paceFor } from "./speed.ts";
import { addHour, batch, dayOf, flushStats, saveStats, stats, taskById } from "./stats.ts";
import { findTalk, findTask, GROUPED, goesInCircles, heldBy, isShortTask, joinTask, newTask, noteEnds, parentOf, regroup, startTask, usedUp } from "./talks.ts";
import type { Entry, LogRequest, LogRun, Lost, LostWhy, Row, Sums, Task } from "./types.ts";
import { whySlow } from "./slow.ts";

/* ── from the log to a row ── */
interface Figures { gen: number; read: number; cached: number; genSec: number; readSec: number; hold: number; stopped: boolean }
/** Tokens and seconds of a request, without the time it was paused. */
function figuresOf(run: LogRun, r: LogRequest): Figures | null {
  let read = r.read ?? 0, readMs = r.readMs ?? 0, gen = r.gen ?? 0, genMs = r.genMs ?? 0, cached: number | null = null;
  const stopped = r.gen === undefined;
  if (stopped && r.error && FULL_ERROR.test(r.error)) return null;                 /* refused: what is in the slot was there before */
  if (stopped) { const g = stoppedFigures(run, r); if (!g) return null; ({ read, readMs, gen, genMs, cached } = g); }
  const held: [number, number] = [0, 0], turn = r.done! - genMs;                 /* the moment the prompt was read */
  /* a pause that begins with the first token belongs to the writing. The line of the end comes some ms after the last token, so that moment is not exact; but a pause that lies
   * in the reading is over by then, or has begun long before: the first token had to wait for it */
  for (const h of r.holds) held[h.from < turn - 50 || (h.to ?? Infinity) <= turn ? 0 : 1] += (h.to ?? r.done!) - h.from;
  cached ??= Math.max(0, r.ctx! - Math.max(0, gen - 1) - read);
  return { gen, read, cached, genSec: Math.max(1, genMs - held[1]) / 1000, readSec: Math.max(0, readMs - held[0]) / 1000, hold: (held[0] + held[1]) / 1000, stopped };
}
/** The client went away before the answer was complete: then the server writes no figures. They come from what
 * this page saw of the request, or from the last sign of progress. */
function stoppedFigures(run: LogRun, r: LogRequest): { read: number; readMs: number; gen: number; genMs: number; cached: number } | null {
  const all = r.done! - r.at, w = run === log.run ? [watch.seen.get(r.slot), watch.past.get(r.task)].find((q) => q?.task === r.task) : undefined, seen = w && w.read + w.cached > 0 ? w : null, ctx = r.ctx!;
  let gen = 0, prompt = ctx, cached = r.pick && r.pick.sim > 0 ? Math.min(prompt, Math.round(r.pick.keep * r.had)) : 0;
  if (seen) {
    cached = seen.cached;
    prompt = seen.gen > 0 ? seen.cached + seen.read : Math.max(ctx, seen.cached + seen.read);
    if (seen.gen > 0) gen = Math.max(seen.gen, ctx - prompt + 1);
  } else if (r.said) {
    gen = Math.min(ctx, Math.round(r.said.gen + r.said.tps * (r.done! - r.said.at) / 1000));
    prompt = ctx - gen + 1;
    cached = Math.min(cached, prompt);
  }
  const read = Math.max(0, prompt - cached);
  if (!gen && !read) return null;
  const tps = r.said?.tps ?? median(rows.slice(-30).map((x) => x.tps)) ?? 100, told = r.said && r.said.tps > 0 ? r.done! - (r.said.at - r.said.gen / r.said.tps * 1000) : null, genMs = gen ? told === null ? Math.min(all * 0.95, gen / tps * 1000) : Math.min(all, told) : 0;
  return { read, readMs: all - genMs, gen, genMs, cached };
}
function rowFrom(run: LogRun, r: LogRequest, f: Figures): Row {
  const w = run === log.run ? watch.seen.get(r.slot) : undefined, mine = w?.task === r.task ? w : null;
  const x: Row = { t: Math.round(run.start! + r.done!), n: 1, gen: f.gen, tps: f.gen > 0 ? +(f.gen / f.genSec).toFixed(2) : 1, read: f.read, readSec: +f.readSec.toFixed(3), cached: f.cached,
    draft: r.drafted ? +(r.acc! / r.drafted * 100).toFixed(1) : null, ctx: r.ctx!, nCtx: run.nCtx || mine?.nCtx || null, task: r.task, params: mine?.params ?? null, slot: r.slot, log: run.id };
  if (r.drafted) x.acc = r.acc!;
  if (r.holds.length) { x.hold = +f.hold.toFixed(2); x.holds = r.holds.map((h) => [Math.round(run.start! + h.from), Math.round(run.start! + (h.to ?? r.done!))]); }
  if (f.stopped) x.stopped = r.error ? "error" : "client";
  const pace = paceFor(run, r, x);
  if (pace) x.pace = pace;
  return x;
}
function addSums(s: Sums, r: LogRequest, f: Figures): void {
  s.gen += f.gen; s.genSec += f.genSec; s.read += f.read; s.readSec += f.readSec; s.cached += f.cached;
  s.drafted += r.drafted ?? 0; s.acc += r.acc ?? 0; s.most = Math.max(s.most, r.ctx!);
}

/* ── text that was processed again, and why ── */
/** With the request it goes on from known: if that is reused as a whole, all that was read is new. Reused only up
 * to the point saved before the answer, the client has changed the answer. */
function lostAfter(x: Row, parent: { x: Row; whole: boolean } | null | undefined, r: LogRequest | null, seen = 0): Lost | null {
  if (!parent || parent.whole) return null;
  const p = parent.x, prompt = promptOf(x), common = seen || (r?.pick && r.pick.sim > 0 && r.after === p.task ? Math.min(prompt, r.pick.sim * prompt) : Math.min(prompt, p.ctx!)), tok = Math.min(x.read, common - (x.cached || 0));
  return tok > Math.max(1000, prompt * 0.02) ? { tok: Math.round(tok), sec: +(x.readSec * tok / x.read).toFixed(2), why: "answer" } : null;
}
/** The log tells how much of a prompt the slot had already (sim) and how much of the slot's text that was (keep). */
function lostIn(x: Row, q: Entry & { r: LogRequest }): Lost | null {
  const { run, r } = q, prompt = promptOf(x), limit = Math.max(1000, prompt * 0.02), v = talkOf(x, q), cached = x.cached || 0;
  let tok = 0, why: LostWhy = "", at = 0;
  if (q.parent) {
    const lost = lostAfter(x, q.parent, r);
    if (lost) { tok = lost.tok; why = lost.why ?? ""; }
  } else if (q.packed) tok = 0;
  else if (r.pick && r.pick.sim > 0) {
    const common = Math.min(prompt, r.pick.sim * prompt), had = r.pick.keep > 0 ? common / r.pick.keep : r.had, behind = common - cached, before = rowOfTask(run.id, r.after);
    /* the rest of the same conversation has other text now, unless it was made shorter on purpose */
    const changed = before && v && before.conv === v.id && prompt > had * 0.7 ? Math.min(had, prompt) - common : 0;
    if (changed > limit && changed >= behind) { tok = changed + Math.max(0, behind); why = "changed"; at = Math.round(common); }
    else if (behind > limit) { tok = behind; why = "point"; }
  } else if (v?.prompt && !isShortTask(v)) {
    const back = Math.min(v.prompt, prompt) - cached;
    /* its text was still in a slot, and yet it did not match */
    if (back > limit) { tok = back; why = heldBy(v, run, r) ? "changed" : "gone"; }
  }
  tok = Math.min(x.read, tok);
  let sec = tok > 0 ? x.readSec * tok / x.read : 0;
  if (r.again > 0) {
    const read = rows.slice(-60).filter((p) => p.read >= 2000 && p.readSec > 0), speed = sumOf(read, (p) => p.read) / (sumOf(read, (p) => p.readSec) || Infinity);
    if (r.again >= tok) why = "full";
    sec += Math.min(x.hold || 0, speed ? r.again / speed : Infinity);
    tok += r.again;
    x.paused = r.again;
  }
  return tok > 0 ? { tok: Math.round(tok), sec: +sec.toFixed(2), why, ...(at && why === "changed" ? { at } : {}) } : null;
}
function talkOf(x: Row, q: Entry & { r: LogRequest }): Task | null {
  if (q.talk === undefined) q.talk = findTalk(x, q);
  return q.talk;
}

/* ── one finished request ── */
function enrich(x: Row, q: (Entry & { r: LogRequest }) | null): void {
  const from = startOf(x), others: Span[] = q ? q.r.others!.map((at) => [Math.max(from, q.run.start! + at), x.t] as const) : [], company = companyOf(x, others);
  if (company.avg >= 1.2) { x.par = company.most; x.share = +(1 / company.avg).toFixed(3); }
  x.hw = hardwareDuring(from, x.t);
  if (x.share && x.hw?.wh) x.hw.wh = +(x.hw.wh * x.share).toFixed(4);
  x.run = settingsFor(x, q?.run ?? null);
  if (isSide(x, [...watch.slots.values()].map((s) => s.ctx))) x.side = true;
  const small = sidesOf(x);
  for (const p of small) p.side = true;
  writeRows(small);
  x.lost = q ? lostIn(x, q) : null;
  x.slow = alone(x) && x.gen >= 50 ? whySlow({ ctx: x.ctx, run: x.run, tps: x.tps, t: x.t, from, hw: x.hw, draft: x.draft, gen: x.gen, many: company.most, ...(x.acc === undefined ? {} : { acc: x.acc }), ...(x.steps === undefined ? {} : { steps: x.steps }) }) : null;
  count(x, q);
}
function count(x: Row, q: (Entry & { r: LogRequest }) | null): void {
  if (!env.writer) {                                                             /* the other tab counts it */
    const p = q ? parentOf(x, q.run.id, q.run.start! + q.r.at, q.r.after) : null;
    x.conv = p?.x.conv ?? null;
    if (p?.x.boss) x.boss = p.x.boss;
    if (q) noteEnds(x);
    return;
  }
  const d = dayOf(x.t);
  d.n += x.n; d.gen += x.gen; d.genSec += genSeconds(x); d.read += x.read; d.readSec += x.readSec; d.cached += x.cached || 0; d.lostSec += x.lost?.sec ?? 0;
  const a = stats.all, day = dayKey(x.t);
  if (day < a.since) a.since = day;
  a.n += x.n; a.gen += x.gen; a.read += x.read; a.cached += x.cached || 0;
  toTask(x, q);
  countSettings(x);
  saveStats();
}
function toTask(x: Row, q: (Entry & { r: LogRequest }) | null): void {
  const start = q ? Math.min(startOf(x), q.run.start! + q.r.at) : startOf(x);
  let v = q ? talkOf(x, q) : findTalk(x, null);
  if (x.n > 1 && (!v || x.t - v.last > 10 * MINUTE)) v = null;
  if (!v) { v = newTask(x, start); startTask(v, x, q?.run.id ?? null, start, q?.r.others?.map((at) => q.run.start! + at), q?.r.given); }
  if (q?.packed) usedUp(v, start, writeRows);
  joinTask(v, x, start, writeRows);
  if (q) { Object.assign(v, { log: x.log, slot: x.slot, task: x.task }); noteEnds(x); }
  const before = rows[rows.lastIndexOf(x) - 1], gap = before && !otherStart(before, x) ? start - before.t : 0, client = gap > 0 && gap <= CLIENT_GAP_MS ? gap / 1000 : 0, d = dayOf(x.t);
  addHour(x.t, [x.gen, x.read, x.cached || 0, secondsOf(x) * (x.share || 1), client]);
  d.agentSec = (d.agentSec || 0) + client;
  if (Date.now() - x.t > 5 * MINUTE) return;                                     /* counted later: nothing new happened */
  if (x.n === 1 && x.ctx && v.nCtx && x.ctx >= v.nCtx - 8) logEvent({ kind: "cut", t: x.t, level: "bad", label: "Answer cut off", text: `end of the context, ${whole(v.nCtx)} tokens` });
  if (goesInCircles(v)) logEvent({ kind: "circles", t: x.t, level: "warn", label: "Going in circles?", text: [v.name, "eight almost equal answers in a row"].filter(Boolean).join(" · ") });
}

/* ── working off what the log told ── */
/** This tab only showed them, because another one was counting. If that one is gone, what it did not get to is
 * counted now. */
let shown: (Entry & { r: LogRequest })[] = [], notes: NewEvent[] = [];
const say = (e: NewEvent): void => { if (env.writer) logEvent(e); else notes = [...notes, e].slice(-50); };
/** Somebody has cleared the events, in whatever tab. */
export const forgetNotes = (): void => { notes = []; };
/** Those that the other tab has not counted either. */
function uncounted(list: typeof shown): typeof shown {
  const mark = readMark(), order = (id: string) => log.runs.findIndex((r) => r.id === id), at = mark ? order(mark.id) : -1;
  return list.filter((q) => order(q.run.id) > at || (order(q.run.id) === at && q.pos > mark!.pos));
}
function countShown(): void {
  if (!(shown.length || notes.length) || !env.writer) return;
  for (const e of notes.splice(0)) if (!events.some((q) => q.kind === e.kind && Math.abs(q.t - e.t) < 3000)) logEvent(e);
  const list = uncounted(shown);
  shown = [];
  if (!list.length) return;
  batch.on = true;
  try { for (const q of list) { delete q.talk; delete q.parent; q.x!.run = settingsFor(q.x!, q.run); count(q.x!, q); } } finally { batch.on = false; }
  writeRows(list.map((q) => q.x!));
}
/** Works in what was read, in the order in which it happened. Returns the new requests. */
export function takeLogged(): Row[] {
  if (!log.exact || !archive.ready) return [];
  if (!(stats.chained! >= GROUPED)) {
    regroup(new Map(log.queue.filter((q) => q.r).map((q) => [q.run.id + "/" + q.r!.task, q as Entry & { r: LogRequest }])), (x, parent, seen) => lostAfter(x, parent, null, seen), writeRows);
    saveStats();
  }
  countShown();
  const fresh: Entry[] = [], marked: Row[] = [];
  let i = 0;
  for (; i < log.queue.length; i++) {
    const q = log.queue[i]!, { run, r } = q, byPlace = run.counted !== null && q.pos <= run.counted;
    /* the next line will tell when that was; but to the log of an earlier start none is added any more */
    if (!byPlace && run.start === null && !timeByRows(run)) { if (run === log.run) break; continue; }
    if (!r) { if (!byPlace) fresh.push(q); continue; }
    /* by its place in the log, or counted without the log while that was away */
    if (!byPlace && !run.plain.some(([a, b]) => run.start! + q.at > a && run.start! + q.at <= b)) { fresh.push(q); continue; }
    const f = figuresOf(run, r), x = rowOfTask(run.id, r.task);
    if (f) addSums(run.sums, r, f);
    /* stored by a version that did not keep the pace of a request */
    if (x && !x.pace && (r.marks.gen.length || r.marks.read.length)) { const pace = paceFor(run, r, x); if (pace) { x.pace = pace; marked.push(x); } }
  }
  if (marked.length) { fillAnew(); bump("rows"); writeRows(marked); }
  log.queue.splice(0, i);
  const made: Row[] = [];
  batch.on = true;
  try {
    for (const e of fresh) {
      /* a request that was refused is held against the ones before it: they have to be there */
      if (!e.r) { noteTrouble(e); continue; }
      const q = e as Entry & { r: LogRequest }, f = figuresOf(q.run, q.r);
      if (!f) continue;
      addSums(q.run.sums, q.r, f);
      if (rowOfTask(q.run.id, q.r.task)) continue;                                /* stored by another tab or an earlier visit */
      const x = q.x = rowFrom(q.run, q.r, f);
      addRow(x);
      fillAnew(x);
      enrich(x, q);
      made.push(x);
      if (!env.writer) shown.push(q);
    }
  } finally { batch.on = false; }
  if (made.length) writeRows(made);
  if (shown.length) shown = uncounted(shown).slice(-20_000);
  /* the totals first: a mark that is ahead of them would mean that what is missing in there is lost */
  flushStats();
  saveMark();
  return made;
}
/** No start file and nothing new in the log yet: requests this page has seen itself tell the time. */
function timeByRows(run: LogRun): boolean {
  const seen = new Map<string, number>(), found: number[] = [];
  for (const x of rows.slice(-3000)) if (!x.log && x.n === 1 && x.task) seen.set(x.task + "/" + x.gen, x.t);
  for (const q of log.queue) { const t = q.run === run && q.r ? seen.get(q.r.task + "/" + q.r.gen) : undefined; if (t !== undefined) found.push(t - q.r!.done!); }
  const m = median(found), near = found.filter((v) => Math.abs(v - m!) < 3000);
  if (near.length < 2) return false;
  run.guess = Math.min(...near);                                                  /* seen a moment after it ended, never before */
  setStart(run);
  return run.start !== null;
}

/* ── trouble that the log tells ── */
/** It goes into the list of events, so nobody has to look for it in the log. */
function noteTrouble({ run, e, at }: Entry): void {
  if (!e) return;
  const base = { t: run.start! + at, end: run.start! + e.until };
  if (e.kind === "key") { say({ ...base, kind: "key", near: 30 * MINUTE, level: "warn", label: "Wrong API key", text: "a client sends no key or a wrong one" }); return; }
  if (e.kind === "error") { say({ ...base, kind: "error", level: "bad", label: "Server error", text: plainError(e.text) }); return; }
  const m = /\((\d+) tokens\)\D+(\d+)/.exec(e.text), size = m ? Number(m[1]) : 0;
  say({ ...base, kind: "full", level: "bad", label: "Context full", text: m ? `request refused, its ${whole(size)} tokens do not fit into ${whole(Number(m[2]))}` : plainError(e.text) });
  if (!env.writer || !stats.tasks.length) return;
  const before = e.r?.pick && e.r.pick.sim > 0 ? rowOfTask(run.id, e.r.after) : null, v = taskById(before?.conv) ?? (size ? findTask({ prompt: size, cached: 0, t: base.t }) : null);
  if (v && v.last < base.t) { v.refused = { t: base.t, n: (v.refused?.n ?? 0) + 1 }; bump("tasks"); saveStats(); }
}
/** A server that went down with an error says why in its last lines. */
export function noteEnd(run: LogRun): void {
  if (run.clean || run.start === null) return;
  const bad = run.tail.find((x) => run.lastAt - x.at! < 5000 && !MAKES_ROOM.test(x.text) && (x.level === "E" || SERIOUS.test(x.text)));
  if (!bad) return;
  log.queue = log.queue.filter((q) => q.run !== run || q.e?.kind !== "error" || q.at < run.lastAt - 5000);      /* the same trouble */
  say({ kind: "crash", single: true, t: run.start + run.lastAt, level: "bad", label: "Server stopped with an error", text: plainError(bad.text) });
}

/* ── without a log ──
 * Only the counters of /metrics are left. What they have grown by since the last look is one row, however many
 * requests it was; for a single one the slot tells the rest. Good enough to see something, no more. */
const COUNTERS = { gen: "llamacpp:tokens_predicted_total", genSec: "llamacpp:tokens_predicted_seconds_total", read: "llamacpp:prompt_tokens_total", readSec: "llamacpp:prompt_seconds_total",
  cached: "llamacpp:prompt_tokens_cached_total", drafted: "llamacpp:spec_decode_num_draft_tokens_total", acc: "llamacpp:spec_decode_num_accepted_tokens_total" } as const;
type Counters = Record<keyof typeof COUNTERS, number>;
/** Where they stood when counting began, or when something was counted last, and since when that is. */
let base: Counters | null = null, since = 0;
/** The largest text in a slot at every look of the last minute. */
let largest: [at: number, size: number][] = [];
const open = new Set<number>(), gone = new Set<number>();
export function countersOf(m: Record<string, number>): Counters { return Object.fromEntries(Object.entries(COUNTERS).map(([k, name]) => [k, m[name] ?? 0])) as Counters; }
export function forgetCounters(): void { base = null; open.clear(); gone.clear(); }
export function countPlain(m: Record<string, number>, now: number): Row | null {
  const c = countersOf(m), on = [...watch.slots.values()], running = new Set(on.map((s) => s.task)), over = [...open].filter((t) => !running.has(t)), before = new Set(open);
  largest = [...largest.filter(([at]) => now - at < MINUTE), [now, Math.max(0, ...watch.holds.values())]];
  for (const t of running) open.add(t);
  if (!base || c.gen < base.gen || c.read < base.read) { base = c; since = now; return null; }
  const d = (k: keyof Counters) => Math.max(0, c[k] - base![k]), gen = d("gen"), genSec = d("genSec");
  if (!(gen > 0 && genSec > 0)) {
    /* away for two looks and nothing was counted: the client had stopped it */
    for (const t of over) if (gone.delete(t)) open.delete(t); else gone.add(t);
    if (!open.size) base = c;                                                      /* what such a one had read belongs to nobody */
    return null;
  }
  gone.clear();
  const own = over.length === 1 ? [...watch.seen].find(([, s]) => s.task === over[0]) : undefined, one = own ? { ...own[1], slot: own[0] } : over.length === 1 ? watch.past.get(over[0]!) : undefined;
  /* what was in the cache is counted when a request begins, so those that are running have had that counted already. A prompt is counted with the first token
   * of its answer, but batch by batch as soon as another slot writes beside it: one that writes now, or the one that has just ended */
  const beside = (s: { task: number }) => m[COUNTERS.cached] !== undefined && (before.has(s.task) || on.some((q) => q.gen > 0));
  const cached = Math.max(0, d("cached") - sumOf(on, (s) => s.cached)), read = Math.max(0, d("read") - sumOf(on, (s) => (s.gen || beside(s) ? s.read : 0)));
  /* more from the cache than that one found there: another one has begun and ended between two looks */
  const more = !!one && one.cached + one.read > 0 && cached > one.cached + 8, last = more ? undefined : one, whole = last && last.gen > 0 ? last : { read, cached };
  /* an older server does not count what was in the cache, but its slot tells it: then all of the text adds up */
  const known = m[COUNTERS.cached] !== undefined || (!!last && last.gen > 0 && (last.cached > 0 || last.read + last.gen >= last.ctx - 8));
  const x: Row = { t: now, n: Math.max(more ? 2 : 1, over.length), gen, tps: +(gen / genSec).toFixed(2), read: whole.read, readSec: +(d("readSec") * Math.min(1, whole.read / Math.max(1, d("read")))).toFixed(3), cached: known ? whole.cached : null,
    draft: d("drafted") ? +(d("acc") / d("drafted") * 100).toFixed(1) : null, ctx: last && (last.gen > 0 || m[COUNTERS.cached] !== undefined) ? whole.cached + whole.read + gen - 1 : last?.ctx || null, nCtx: last?.nCtx ?? (watch.nCtx || null), task: over.length === 1 && !more ? over[0]! : null, slot: last?.slot ?? null, params: last?.params ?? null };
  if (d("drafted")) x.acc = d("acc");
  if (!x.ctx) x.most = maxOf(largest, ([, size]) => size);
  /* never beyond the counters: the next look would take that for a restart, and what has ended meanwhile would be lost */
  base = { ...c, read: Math.min(c.read, base.read + whole.read), cached: Math.min(c.cached, base.cached + whole.cached), readSec: Math.min(c.readSec, base.readSec + x.readSec) };
  for (const t of over) open.delete(t);
  addRow(x);
  enrich(x, null);
  writeRows([x]);
  noteCounted(since, now);
  return x;
}
/** 95 of 100 answers are shorter than this; null while too few are known. */
export function usualLength(): number | null {
  const v = rowsIn(Date.now() - DAY, Date.now()).slice(-100).filter((x) => x.n === 1).map((x) => x.gen).sort((a, b) => a - b);
  return v.length < 8 ? null : v[Math.floor(v.length * 0.95)]!;
}
