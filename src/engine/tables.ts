/* The tables and the details of one row, as the page shows them. */
import { lowerBound, maxOf, median, MINUTE, minOf, sumOf, together, type Span } from "../shared/base.ts";
import { dayKey, digits, duration, exact, fmtRate, keyToTime, percent, short, when, whole } from "../shared/format.ts";
import type { Activity, AdviceRow, Counters, DayRow, EventRow, HourNow, Person, RequestDetail, RequestRow, ServerInfo, SettingRow, SlotDetail, SlotRow, SpanFacts, TaskDetail, TaskRow, View } from "../shared/protocol.ts";
import { Seg } from "../shared/protocol.ts";
import { SENSORS } from "../shared/sensors.ts";
import { advice } from "./advice.ts";
import { hasMonitor } from "./env.ts";
import { shownEvents } from "./events.ts";
import { hwTable, sensorStats } from "./hardware.ts";
import { currentTask } from "./health.ts";
import { knownUntil, slotSpeed, watch } from "./live.ts";
import { log } from "./logfile.ts";
import { fileName, optionLabel } from "./options.ts";
import { CLIENT_GAP_MS, genSeconds, newest, news, otherStart, partsOf, promptOf, rows, rowsDuring, rowsIn, secondsOf, spansOf, startOf, startsIn, stepsOf, workBetween, workIn } from "./rows.ts";
import { server, settingChanges, speedChange } from "./settings.ts";
import { slowText } from "./slow.ts";
import { isLong, speedOf, speedOver } from "./speed.ts";
import { stats, taskById } from "./stats.ts";
import { agentsOf, goesInCircles, isShortTask, isSummary, mainTask, roomOf, rowsOfTask } from "./talks.ts";
import { sensorData, type Range, tilesOf } from "./view.ts";
import type { Lost, Row, Task } from "./types.ts";
import { nameOf, whoIs, whoRuns, whoSent } from "./who.ts";
import { runningWork, type Running } from "./work.ts";

const person = (v: Task): Person => { const w = whoIs(v.id, v.boss); return { id: v.id, name: w.name, no: w.no }; };

/* ── tasks ── */
/** How long the model worked for these conversations; what ran side by side counts once. */
function taskSeconds(list: Task[]): number {
  const own = list.length > 1 ? list.flatMap(rowsOfTask) : [], n = sumOf(list, (v) => v.n);
  return own.length && sumOf(own, (x) => x.n) === n ? workIn(spansOf(own), -Infinity, Infinity).model : sumOf(list, (v) => v.genSec + v.readSec);
}
function stateOf(v: Task, now: number, running: boolean): TaskRow["state"] {
  const room = roomOf(v);
  if (running) return "running";
  if (v.refused) return room && room.share >= 0.6 ? "full" : "refused";
  if (room && room.used >= v.nCtx! - 8) return "cut";
  if (goesInCircles(v) && now - v.last < 10 * MINUTE) return "circles";
  return room && room.share >= 0.9 ? "nearly" : "";
}
/** Forty columns from the first request to the last: the share of each in which the model worked. */
function workPicture(list: Task[], start: number, last: number): Float32Array<ArrayBuffer> {
  const n = 40, out = new Float32Array(n), step = Math.max(1, last - start) / n, ids = new Set(list.map((v) => v.id));
  for (let i = lowerBound(rows, start); i < rows.length && rows[i]!.t <= last + 1000; i++) {
    const x = rows[i]!;
    if (!x.conv || !ids.has(x.conv)) continue;
    const a = Math.max(0, startOf(x) - start), b = x.t - start;
    for (let k = Math.floor(a / step); k < n && k * step < b; k++) out[k]! += (Math.min(b, (k + 1) * step) - Math.max(a, k * step)) / step;
  }
  return out;
}
/** The picture of every task and how long it was at work: both change only with a request of its own. */
interface Done { work: Float32Array<ArrayBuffer>; sec: number }
let done = new Map<string, Done>();
/** Whose requests are running; of agents that have not finished one yet only who has started them is known. */
export function atWork(now: number): { own: Set<unknown>; boss: Set<unknown> } {
  const who = [...whoRuns(runningWork(now), now).values()], cur = currentTask(now);
  return { own: new Set(who.length ? who.map((w) => w.id) : cur.running && cur.task ? [cur.task.id] : []), boss: new Set(who.map((w) => w.boss)) };
}
export function taskTable(now: number): { tasks: TaskRow[]; short: TaskRow | null } {
  const busy = atWork(now), all = [...stats.tasks].sort((a, b) => b.last - a.last), main = mainTask(), ids = new Set(all.map((v) => v.id)), under = (v: Task) => !!v.boss && ids.has(v.boss);
  const small = all.filter((v) => v !== main && !under(v) && !all.some((q) => q.boss === v.id) && isShortTask(v) && !v.name && !v.refused), kept = new Map<string, Done>();
  const make = (v: Task, team: Task[], sums = 0, whole = false): TaskRow => {
    const every = [v, ...team], start = minOf(every, (q) => q.start), last = maxOf(every, (q) => q.last), room = roomOf(v.nCtx ? v : { ...v, nCtx: watch.nCtx }), sum = (f: (q: Task) => number) => sumOf(every, f), n = sum((q) => q.n);
    const key = [v.id, every.length, last, n, news.all].join(), own = done.get(key) ?? { work: workPicture(every, start, last), sec: taskSeconds(every) }, { work, sec } = own;
    kept.set(key, own);
    return { id: v.id, name: v.name, who: person(v), start, last, n, gen: sum((q) => q.gen), read: sum((q) => q.read), cached: sum((q) => q.cached), sec, wh: sum((q) => q.wh), ctx: room?.used ?? 0, nCtx: v.nCtx || watch.nCtx, packed: v.packed,
      state: stateOf(v, now, every.some((q) => busy.own.has(q.id)) || (whole && busy.boss.has(v.id))), team: [], ids: every.map((q) => q.id), sums, agents: team.filter((q) => !isSummary(q)).length, work };
  };
  const tasks = all.filter((v) => !small.includes(v) && !under(v)).map((v) => {
    const team = all.filter((q) => q.boss === v.id).sort((a, b) => a.start - b.start), row = make(v, team, 0, true), sums = team.filter(isSummary);
    /* those that were at work together in the order of their numbers */
    if (team.length) row.team = [make(v, []), ...team.filter((q) => !isSummary(q)).sort((a, b) => (Math.abs((a.batch ?? 0) - (b.batch ?? 0)) < 2000 ? whoIs(a.id).no - whoIs(b.id).no : a.start - b.start)).map((q) => make(q, [])), ...(sums.length ? [make(sums[0]!, sums.slice(1), sums.length)] : [])];
    return row;
  }).sort((a, b) => b.last - a.last);
  const out = { tasks, short: small.length ? { ...make(small[0]!, small.slice(1)), state: "" as const, ctx: 0 } : null };
  done = kept;
  return out;
}

/* ── requests ── */
const WHY: Record<string, string> = {
  full: "the shared context was full, so the request had to pause", gone: "other conversations had pushed it out of the cache",
  answer: "the client sent the last answer back slightly changed, so it had to be read", point: "the server had no saved point closer to the end",
};
export const lostWhy = (l: Lost): string => (l.why === "changed" ? (l.at ? `the client sent other text after the first ${short(l.at)} tokens` : "the client changed the beginning of the conversation") : WHY[l.why ?? ""] ?? "");
const SORT: Record<string, (x: Row) => number> = {
  t: (x) => x.t, who: (x) => { const w = whoSent(x); return w ? (w.no < 0 ? 99 : w.no) : 100; }, tps: (x) => (x.gen < 5 ? 0 : x.tps), gen: (x) => x.gen, prompt: promptOf, cached: (x) => (x.cached === null ? -1 : x.cached / Math.max(1, promptOf(x))),
  ctx: (x) => x.ctx || 0, draft: (x) => x.draft ?? -1, wait: (x) => x.readSec, time: secondsOf,
};
const SHOWN = 200;
export function requestTable(view: View, r: Range): { rows: RequestRow[]; cut: boolean; count: number; all: number; people: number; only: Person | null; draft: boolean } {
  const all = rowsIn(r.from, r.to), list = view.only === null ? all : all.filter((x) => x.conv === view.only), { key, down } = view.sort, by = SORT[key] ?? SORT["t"]!;
  /* in the order of time they are already */
  const shown = by !== SORT["t"] ? [...list].sort((a, b) => (down ? by(b) - by(a) : by(a) - by(b))).slice(0, SHOWN) : down ? list.slice(-SHOWN).reverse() : list.slice(0, SHOWN);
  const only = typeof view.only === "number" ? taskById(view.only) : undefined, talks = new Map<number, Row>();
  for (const x of all) if (x.conv && !x.side) talks.set(x.conv, x);
  const names = new Set([...talks.values()].map((x) => whoSent(x)!.name));
  return { cut: list.length > SHOWN, count: sumOf(list, (x) => x.n), all: sumOf(all, (x) => x.n), people: names.size, only: only ? person(only) : null, draft: list.some((x) => x.draft !== null && x.draft !== undefined),
    rows: shown.map((x) => {
      const w = whoSent(x);
      return { t: x.t, n: x.n, who: w && { id: w.id, name: w.name, no: w.no }, tps: x.gen < 5 ? 0 : x.tps, gen: x.gen, prompt: promptOf(x), cached: x.cached, ctx: x.ctx ?? 0, nCtx: x.nCtx ?? 0, draft: x.draft ?? null, wait: x.readSec, sec: secondsOf(x), hold: x.hold ?? 0,
        stopped: x.stopped ?? "", side: !!x.side, slow: x.slow ? slowText(x.tps, x.slow) : "", lost: x.lost ? `${whole(x.lost.tok)} tokens were read again, ${duration(x.lost.sec)}${x.lost.why ? ": " + lostWhy(x.lost) : ""}` : "", paused: !!x.paused };
    }) };
}
const param = (v: unknown): string => (typeof v === "number" ? String(+v.toFixed(3)) : String(v));
export function requestDetail(t: number): RequestDetail | null {
  const x = rows[lowerBound(rows, t)];
  if (!x || x.t !== t) return null;
  const items: RequestDetail["items"] = [], add = (label: string, text: string, wide = false) => { if (text) items.push([label, text, wide]); }, start = startOf(x), sec = genSeconds(x), steps = stepsOf(x), p = x.params ?? {}, h = hasMonitor() ? x.hw : null, who = whoSent(x);
  add("Started", when(start));
  add("Read", `${whole(x.read)} in ${duration(x.readSec)}` + (x.readSec > 0 && x.read > 0 ? ` · ${whole(x.read / x.readSec)} tok/s` : ""), true);
  add("From cache", x.cached === null ? "" : `${whole(x.cached)} (${percent(x.cached, promptOf(x))})`);
  if (x.lost) add("Read again", `${whole(x.lost.tok)} in ${duration(x.lost.sec)}` + (x.lost.why && x.lost.why !== "full" ? " · " + lostWhy(x.lost) : ""), !!x.lost.why && x.lost.why !== "full");
  if (x.hold) add("Paused", duration(x.hold) + " · the shared context was full", true);
  add("Generated", `${whole(x.gen)} in ${duration(sec)}`);
  add("Tokens per step", steps && sec ? `${(x.gen / steps).toFixed(1)} · ${fmtRate(steps / sec)} steps/s` : "", true);
  add("Context left", x.ctx && x.nCtx ? whole(x.nCtx - x.ctx) : "");
  add("At the same time", x.par ? `up to ${x.par} requests` : "");
  add("Sampling", Object.entries({ temperature: "temp", top_p: "top_p", top_k: "top_k", min_p: "min_p", repeat_penalty: "repeat", presence_penalty: "presence" }).filter(([k]) => p[k] !== undefined).map(([k, n]) => n + " " + param(p[k])).join(" · "), true);
  add("Answer limit", typeof p["max_tokens"] === "number" && p["max_tokens"] > 0 ? whole(p["max_tokens"]) + " tokens" : "");
  if (h) {
    add("GPU", [h.load === null ? "" : h.load + "%", h.power === null ? "" : h.power + " W", h.temp === null ? "" : h.temp + " °C", h.vram === null ? "" : h.vram + " GB"].filter(Boolean).join(" · "), true);
    add("Energy", h.wh === null ? "" : `${exact(h.wh)} Wh` + (x.gen ? ` · ${exact(h.wh / x.gen * 1000)} per 1k` : ""), true);
  }
  add("Sent by", who && (who.no || who.name !== "Main") ? who.name : "");
  add("Task", x.task === null || x.task === undefined ? "" : `#${x.task}` + (x.slot === null || x.slot === undefined ? "" : ` · slot ${x.slot}`));
  if (x.stopped) add("Ended", x.stopped === "client" ? "stopped by the client before the answer was complete" : "stopped by an error of the server", true);
  return { slow: x.slow ? "Slower than usual: " + slowText(x.tps, x.slow) : "", items, from: start, to: x.t, curve: paceCurve(x) };
}
/** The speed of one request while it ran. */
function paceCurve(x: Row): RequestDetail["curve"] {
  const p = x.pace?.gen, start = startOf(x), turn = partsOf(x).find((q) => q.kind === "gen")?.from;
  if (!p || p.length < 6 || turn === undefined) return null;
  const t = [turn - start], v = [p[1]!];
  for (let i = 0; i < p.length; i += 2) { t.push(x.t - p[i]! - start); v.push(p[i + 1]!); }
  /* the last look was a moment before its end */
  if (t[t.length - 1]! < x.t - start) { t.push(x.t - start); v.push(v[v.length - 1]!); }
  return { t: Float32Array.from(t), v: Float32Array.from(v) };
}

/* ── one task ── */
export function taskDetail(id: number, width: number): TaskDetail | null {
  const v = taskById(id), own = v ? rowsOfTask(v) : [];
  if (!v || !own.length) return null;
  /* what happened from the first request to the last */
  const agents: Span[] = agentsOf(v).map((q) => [q.start, q.last] as const), notes = spansOf(stats.tasks.filter((q) => isSummary(q) && q.of === v.id).flatMap(rowsOfTask)), parts: TaskDetail["parts"] = [];
  let ctx = 0;
  own.forEach((x, i) => {
    const before = own[i - 1], begin = startOf(x), start = before ? Math.max(before.t, begin) : begin;
    if (before && start > before.t) {
      const waited = agents.some(([a, b]) => Math.min(b, start) - Math.max(a, before.t) > (start - before.t) * 0.5), summed = notes.some(([a, b]) => a >= before.t - 500 && b <= start + 500);
      parts.push({ kind: summed ? Seg.summary : waited ? Seg.agents : start - before.t <= CLIENT_GAP_MS && !otherStart(before, x) ? Seg.tools : -1, from: before.t, to: start, ctx0: ctx, ctx1: ctx, t: 0, n: 0, tps: 0 });
    }
    for (const p of partsOf(x)) {
      if (p.to <= start) continue;
      const read = p.kind === "read", single = x.n === 1 && x.ctx, a = single ? promptOf(x) : ctx, b = single && p.kind === "gen" ? x.ctx! : a;
      parts.push({ kind: read ? Seg.read : p.kind === "gen" ? Seg.gen : Seg.hold, from: Math.max(start, p.from), to: p.to, ctx0: a, ctx1: b, t: x.t, n: read ? x.read : p.kind === "gen" ? x.gen : 0, tps: read ? (x.readSec > 0 ? x.read / x.readSec : 0) : p.kind === "gen" ? x.tps : 0 });
      if (single) ctx = b;
    }
  });
  const sums: Record<string, number> = {};
  for (const p of parts) sums[p.kind] = (sums[p.kind] ?? 0) + (p.to - p.from) / 1000;
  /* where the context comes from: the start, what the client added, the answers */
  const f = { ctx: 0, start: 0, added: 0, answers: 0 }, jumps: { t: number; d: number }[] = [];
  for (const x of own) {
    if (x.n > 1 || !x.ctx) continue;
    const prompt = promptOf(x), d = prompt - f.ctx;
    if (!f.ctx || x.ctx < f.ctx * 0.7) { f.start = prompt; f.added = f.answers = 0; }            /* the first one, or compacted */
    else { f.added += d; if (d > 0) jumps.push({ t: x.t, d }); }                                 /* negative: old reasoning removed */
    f.answers += x.gen;
    f.ctx = x.ctx;
  }
  const usual = median(jumps.map((j) => j.d)) ?? 0, known = own.filter((x) => stepsOf(x)), steps = sumOf(known, (x) => stepsOf(x)!), stepSec = sumOf(known, genSeconds), lost = own.filter((x) => x.lost), slow = own.filter((x) => x.slow).length, items: TaskDetail["items"] = [];
  const add = (label: string, text: string, hint = "") => { if (text) items.push([label, text, hint]); };
  add("Speed", fmtRate(v.gen / Math.max(0.001, v.genSec)) + " tok/s" + (steps ? ` · ${fmtRate(steps / stepSec)} steps/s × ${(sumOf(known, (x) => x.gen) / steps).toFixed(1)}` : ""), "tok/s = steps per second × tokens per step. Steps depend on the machine, tokens per step on the text");
  if (f.ctx) add("Context", `${short(f.start)} start · ${f.added < 0 ? "−" : "+"}${short(Math.abs(f.added))} client · +${short(f.answers)} answers`, "What fills the context: the first prompt, what the client added since then (messages, files, results of tools; minus what it removed) and the model's own answers. Counted since the last compaction");
  add("Read again", lost.length ? `${short(sumOf(lost, (x) => x.lost!.tok))} tokens, ${duration(sumOf(lost, (x) => x.lost!.sec))}` : "", "Text that had been in the cache before and had to be read again");
  add("Slow requests", slow ? `${slow} of ${own.length}` : "");
  add("Compacted", v.packed ? v.packed + "×" : "");
  add("Energy", hasMonitor() && v.wh ? exact(v.wh) + " Wh" : "");
  return { items, jumps: jumps.filter((j) => j.d >= Math.max(1500, usual * 1.5)).sort((a, b) => b.d - a.d).slice(0, 3), from: own[0] ? startOf(own[0]) : v.start, to: v.last, parts: thin(parts, width), breaks: parts.filter((p) => p.kind === -1).length, breakSec: sums[-1] ?? 0, sums };
}
/** With thousands of requests neighbours of one kind become one piece. */
function thin(parts: TaskDetail["parts"], width: number): TaskDetail["parts"] {
  if (parts.length <= width) return parts;
  const active = sumOf(parts, (p) => (p.kind === -1 ? 0 : p.to - p.from)), px = active / Math.max(1, width), out: TaskDetail["parts"] = [];
  for (const p of parts) { const q = out[out.length - 1]; if (q && p.kind !== -1 && q.kind !== -1 && p.to - p.from < px) { q.to = p.to; q.ctx1 = p.ctx1; } else out.push({ ...p }); }
  return out;
}

/* ── the averages of all charts while something ran ── */
export function spanFacts(q: { t?: number; ids?: number[]; from?: number; to?: number }): SpanFacts | null {
  const now = knownUntil(Date.now());
  let list: Row[] = [], from = q.from ?? 0, to = q.to ?? 0;
  if (q.t !== undefined) { const x = rows[lowerBound(rows, q.t)]; if (!x || x.t !== q.t) return null; list = [x]; }
  else if (q.ids) list = q.ids.flatMap((id) => { const v = taskById(id); return v ? rowsOfTask(v) : []; });
  if (list.length) { from = minOf(list, startOf); to = maxOf(list, (x) => x.t); } else to = Math.min(to, now);                 /* today is not over yet */
  if (!(to > from)) return null;
  const inside = list.length ? list : rowsDuring(from, to), few = inside.length <= 3000, clip = (l: readonly Span[]): Span[] => l.map(([a, b]) => [Math.max(from, a), Math.min(to, b)] as const).filter(([a, b]) => b > a);
  /* a stretch of time counts as it does when it is chosen: the requests that have ended in it, and the time with all that still runs and with pauses up to its edges */
  const running: Span[] = list.length ? [] : runningWork(now).map((g) => [g.from, now] as const), ran = clip([...spansOf(inside), ...running]), work = list.length ? workIn(ran, from, to, startsIn([...list].sort((a, b) => a.t - b.t))) : workBetween(from, to, running);
  /* requests are measured while they ran, whatever others did in their breaks; a stretch of time as a whole */
  const spans = ran.length ? merged(ran) : [[from, to] as const], over: readonly Span[] = list.length ? spans : [[from, to]], [one] = list.length === 1 ? list : [];
  const gen = one ? (one.gen > 0 ? one.tps : null) : speedOver(speedOf("gen", from, to), over), read = one ? (one.read > 0 && one.readSec > 0 ? one.read / one.readSec : null) : speedOver(speedOf("read", from, to), over);
  const range: Range = { from, to, live: false, label: "" };
  return { from, to, spans: spans.flat(), gen, read, busy: sumOf(spans, ([a, b]) => b - a) / (to - from), one: !!one, tiles: { ...tilesOf(list.length ? list : rowsIn(from, to)), ...(ran.length ? { time: together(ran).union / 1000 } : {}), ...(work.model + work.client ? { split: work.model / (work.model + work.client) * 100 } : {}) }, rows: few ? inside.map((x) => x.t) : [], talks: few ? [...new Set(inside.flatMap((x) => (x.conv ? [x.conv] : [])))] : [],
    sensors: hasMonitor() ? SENSORS.map((s, i) => { const f = over.length > 1500 ? sensorData(i, range, 200)?.facts : overSpans(i, over); return f ? (s.heat ? f.hi : f.avg) : null; }) : [] };
}
const merged = (spans: Span[]): Span[] => { const out: [number, number][] = []; for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) { const z = out[out.length - 1]; if (z && a <= z[1] + 500) z[1] = Math.max(z[1], b); else out.push([a, b]); } return out; };
function overSpans(index: number, spans: readonly Span[]): { avg: number; hi: number } | null {
  let sum = 0, ms = 0, hi = -Infinity;
  for (const [a, b] of spans) { const f = isLong(a, b) || a < hwTable.first - 5000 ? sensorData(index, { from: a, to: b, live: false, label: "" }, 200)?.facts : sensorStats(SENSORS[index]!.id, a, b); if (!f) continue; sum += f.avg * (b - a); ms += b - a; hi = Math.max(hi, f.hi); }
  return ms ? { avg: sum / ms, hi } : null;
}

/* ── days, settings, events ── */
const nextDay = (t: number): number => { const d = new Date(t); d.setDate(d.getDate() + 1); return d.getTime(); };
/** How long the model was at work on each day. On one that is over nothing changes any more, except by a request that was still running at midnight. */
const worked = new Map<string, { sign: string; sec: number }>();
export function dayTable(): DayRow[] {
  return Object.keys(stats.days).sort().reverse().map((key) => {
    const d = stats.days[key]!, from = keyToTime(key), to = nextDay(from), a = lowerBound(rows, from), b = lowerBound(rows, to), sign = [b - a, rows[a]?.t, rows[b - 1]?.t, d.n, news.all, ...rowsDuring(to - 1, to).map((x) => x.t)].join(), old = worked.get(key);
    /* side by side counts once; without the requests of that day the plain sums have to do */
    const sec = old?.sign === sign ? old.sec : b > a && sumOf(rows.slice(a, b), (x) => x.n) >= d.n * 0.95 ? workBetween(from, to).model : d.genSec + d.readSec;
    worked.set(key, { sign, sec });
    return { key, from, to, n: d.n, gen: d.gen, read: d.read, cached: d.cached, tps: d.genSec > 0 ? d.gen / d.genSec : 0, sec, wh: d.wh, away: d.away ?? 0 };
  });
}
export function settingTable(): SettingRow[] {
  return stats.runs.map((r, i): SettingRow => {
    const prev = stats.runs[i - 1], changed = prev ? settingChanges(prev.cfg, r.cfg) : [], { args } = r.cfg, b = Object.values(r.b), free = [0, 1, 2].map((k) => sumOf(b, (v) => v[k] ?? 0)) as [number, number, number], stepSum = [sumOf(b, (v) => v[3] ?? 0), sumOf(b, (v) => v[4] ?? 0)] as const;
    /* requests side by side are slower, whatever the settings: those that ran alone tell more */
    const mean = r.genSec > 0 ? r.gen / r.genSec : 0, own = free[2] >= 3 && free[1] > 0 ? free[0] / free[1] : null;
    const text = !prev ? [r.cfg.model, r.cfg.ctx ? short(r.cfg.ctx) + " context" : "", r.cfg.spec ? (/draft/.test(r.cfg.spec) ? "" : "draft ") + r.cfg.spec : ""].filter(Boolean).join(" · ") : changed.length ? changed.join(", ") : args && prev.cfg.args ? "restarted with the same settings" : "restarted, no visible change";
    const all = args ? Object.entries(args).map(([k, v]) => optionLabel(k) + (v === "on" ? "" : ": " + fileName(v))) : [r.cfg.model && "model: " + r.cfg.model, r.cfg.ctx && "context: " + short(r.cfg.ctx), r.cfg.slots && "slots: " + r.cfg.slots, r.cfg.spec && "draft: " + r.cfg.spec].filter((x): x is string => !!x);
    if (r.cfg.build) all.push("build: " + r.cfg.build);
    return { id: r.id, from: (r.from ?? r.id) - 1000, to: (r.last || r.id) + 1000, text: text || "—", note: r.note, all: all.join("\n"), n: r.n, tps: own ?? mean, mean, aloneN: own === null ? 0 : free[2], change: prev ? speedChange(r, prev, false) : null, steps: stepSum[1] ? stepSum[0] / stepSum[1] : null,
      stepChange: prev ? speedChange(r, prev, true) : null, prompt: r.readSec > 0 ? r.read / r.readSec : null, draft: r.draftGen ? r.draft / r.draftGen : null, wh1k: r.whGen ? r.wh / r.whGen * 1000 : null, first: !prev };
  }).reverse();
}
export function eventTable(seen: number): { events: EventRow[]; fresh: number; worst: string } {
  const list = shownEvents(), fresh = list.filter((e) => e.t > seen && e.level !== "info");
  return { events: list.slice(-100).reverse().map((e) => ({ t: e.t, end: e.end, level: e.level, label: e.label, text: e.text, fresh: e.t > seen })), fresh: fresh.length, worst: fresh.some((e) => e.level === "bad") ? "bad" : fresh.length ? "warn" : "" };
}
export const adviceTable = (): AdviceRow[] => advice.list;

/* ── activity by day and hour ── */
export const ACTIVITY_DAYS = 30;
export function activityTable(now: number): Activity {
  const days: number[] = [], today = keyToTime(dayKey(now));
  for (let d = today, i = 0; i < ACTIVITY_DAYS; i++) { days.unshift(d); const p = new Date(d); p.setDate(p.getDate() - 1); d = p.getTime(); }
  const make = () => new Float32Array(ACTIVITY_DAYS * 24), a: Activity = { days, gen: make(), read: make(), cached: make(), sec: make(), tools: make(), n: make() }, cell = (t: number) => { let d = days.length - 1; while (d > 0 && days[d]! > t) d--; return d * 24 + new Date(t).getHours(); };
  /* tokens belong to the hour in which a request has ended */
  for (let i = lowerBound(rows, days[0]!); i < rows.length; i++) { const x = rows[i]!, k = cell(x.t); a.gen[k]! += x.gen; a.read[k]! += x.read; a.cached[k]! += x.cached || 0; a.n[k]! += x.n; }
  /* time to every hour its part of what goes on over the full hour: none of them has more than sixty minutes */
  const add = (to: Float32Array, from: number, end: number) => { for (let t = from; t < end;) { const next = Math.min(end, new Date(t).setMinutes(60, 0, 0)); to[cell(t)]! += (next - t) / 1000; t = next; } }, { busy, gaps } = workBetween(days[0]!, now);
  for (const [from, end] of busy) add(a.sec, from, end);
  for (const g of gaps) add(a.tools, g.t - g.v * 1000, g.t);
  return a;
}
/** What the hour that is running has come to at this moment. */
export function hourNow(now: number, work: readonly Running[]): HourNow {
  const from = new Date(now).setMinutes(0, 0, 0), own = rowsIn(from, now), running = work.map((g) => [g.from, now] as const), sum = (f: (x: { gen: number; read: number; cached: number | null }) => number) => sumOf(own, f) + sumOf(work, f);
  /* What still runs may have begun before the full hour, or the pause before it. The table knows only what has ended: without this the hour that is over would lose its part, and get it back at the end */
  const { model, client } = workBetween(from, now, running), start = new Date(from - 1).setMinutes(0, 0, 0), was = workBetween(start, from, running);
  return { from, gen: sum((x) => x.gen), read: sum((x) => x.read), cached: sum((x) => x.cached || 0), sec: model, tools: client, n: sumOf(own, (x) => x.n) + work.length, before: { from: start, sec: was.model, tools: was.client } };
}

/* ── the slots ── */
export function slotTable(now: number): { slots: SlotRow[]; off: boolean; counters: Counters | null } {
  const work = runningWork(now), who = whoRuns(work, now), m = watch.metrics, of = (name: string) => m?.["llamacpp:" + name] ?? 0;
  const slots = [...watch.holds].map(([id, holds]): SlotRow => {
    const g = work.find((q) => q.slot === id && watch.slots.has(id)), w = g && who.get(g), x = newest(400, (q) => q.slot === id && q.log === log.run?.id), p = w ? nameOf(w) : g || !x ? null : whoSent(x);
    return { id, state: !g ? "free" : g.held ? "hold" : g.gen ? "gen" : "read", who: p && { id: p.id, name: p.name, no: p.no }, holds, nCtx: watch.nCtx, task: g?.task ?? x?.task ?? null, read: g?.read ?? x?.read ?? 0, cached: g?.cached ?? x?.cached ?? 0, gen: g?.gen ?? x?.gen ?? 0, tps: g ? Math.round(slotSpeed(id)) : x?.tps ?? 0, last: g ? null : x?.t ?? null };
  }).sort((a, b) => a.id - b.id);
  return { slots, off: watch.noSlots, counters: m && { read: of("prompt_tokens_total"), readSec: of("prompt_seconds_total"), cached: of("prompt_tokens_cached_total"), gen: of("tokens_predicted_total"), genSec: of("tokens_predicted_seconds_total"), decodes: of("n_decode_total"), busy: of("n_busy_slots_per_decode"), most: of("n_tokens_max"), waiting: watch.waiting, paused: of("kv_preemptions_total") } };
}
export function slotDetail(id: number): SlotDetail | null {
  const p = watch.params.get(id), text = (v: unknown): string => (Array.isArray(v) ? v.map(text).join(", ") : v !== null && typeof v === "object" ? JSON.stringify(v) : param(v));
  return p ? { params: Object.entries(p).map(([k, v]): [string, string] => [k.replace(/_/g, " "), text(v)]).filter(([, v]) => v !== "") } : null;
}

/* ── the server ── */
export function serverInfo(): ServerInfo {
  const p = server.props, m = server.models[0], args = log.run?.args ?? null, meta = m?.meta ?? {}, facts: [string, string][] = [], add = (k: string, v: string | undefined | null | false) => { if (v) facts.push([k, v]); };
  add("Parameters", meta.n_params ? (meta.n_params / 1e9).toFixed(1) + " B" : "");
  add("Size", meta.size ? digits(meta.size / 1024 ** 3, 1) + " GB" : "");
  add("Trained for", meta.n_ctx_train ? short(meta.n_ctx_train) + " context" : "");
  add("Understands", p?.modalities ? Object.keys(p.modalities).filter((k) => p.modalities![k]).join(", ") : "");
  return { model: fileName(m?.id || p?.model_alias || p?.model_path || ""), build: p?.build_info ?? "", ctx: watch.nCtx || p?.default_generation_settings?.n_ctx || 0, slots: watch.count || p?.total_slots || 0, started: log.run?.start ? Math.round(log.run.start / 1000) * 1000 : null, args: args ? Object.entries(args).map(([k, v]) => [optionLabel(k), v === "on" ? "" : fileName(v)]) : [],
    lora: server.lora.map((l) => fileName(l.path) + (l.scale === 1 ? "" : " × " + l.scale)).join(", "), facts, asleep: !!p?.is_sleeping };
}
