/* The timeline: one line for the main chat and one for each of its agents, wherever in the slots they were;
 * without the log one line for each slot. */
import { MINUTE, together } from "../shared/base.ts";
import { log } from "./logfile.ts";
import { CLIENT_GAP_MS, lastRow, activeSince, rowsDuring, rowsIn, startOf, startsIn } from "./rows.ts";
import { taskById } from "./stats.ts";
import type { Id, Row } from "./types.ts";
import { fullName, setFresh, whoIs, whoRan, whoRuns, type RunningWho, type Who } from "./who.ts";
import { runningWork, type Running } from "./work.ts";

const MOST = 10;
export interface Seg {
  from: number; to: number; id: Id;
  /** A finished request, a running one, or what lies between two of them. */
  x?: Row; g?: Running; gap?: "agents" | "summary" | "tools";
}
export interface Lane { name: string; full: string; no: number; ids: Id[]; list: Seg[]; gen: number; ms: number; n: number }

interface Talk { id: Id; boss: number | null; sum: boolean; of?: number; fresh: boolean; list: Seg[]; first: number; last: number; end: number; /** What came after the stretch: when it went on, and its last sign of life. */ next: number; till: number }

/** How long its requests ran. What it waited for, its tools and its agents, is not its own work. */
const workOf = (list: readonly Seg[], from: number, to: number): number => list.reduce((a, s) => (s.gap ? a : a + Math.max(0, Math.min(to, s.to) - Math.max(from, s.from))), 0);
export function lanesIn(from: number, to: number, now: number): Lane[] {
  /* what still runs belongs to every stretch that it has begun before, also to one that ended a while ago */
  const near = [...rowsIn(from - 10 * MINUTE, to + 15 * MINUTE), ...rowsDuring(from, to).filter((x) => x.t > to + 15 * MINUTE)], list = near.filter((x) => startOf(x) < to), all = runningWork(now), work = all.filter((g) => g.from < to), running = whoRuns(all, now);
  if (!log.exact && !list.some((x) => x.log && x.conv)) return slotLanes(list, work, from, to, near);
  const talks = new Map<Id, Talk>(), talk = (id: Id, boss: number | null, more: { sum?: boolean; of?: number; fresh?: boolean } = {}): Talk => {
    let v = talks.get(id);
    if (!v) talks.set(id, v = { id, boss, sum: !!more.sum, ...(more.of ? { of: more.of } : {}), fresh: !!more.fresh, list: [], first: 0, last: 0, end: 0, next: 0, till: 0 });
    return v;
  };
  let small = false;
  const fresh: RunningWho[] = [], note = (w: RunningWho) => { if (w.key && w.boss && !w.sum && !w.fresh && !fresh.some((q) => q.key === w.key)) fresh.push(w); };
  for (const x of list) {
    const was = whoRan(x);
    if (was && !was.side) { note(was); talk(was.id, was.boss, was).list.push({ from: startOf(x), to: x.t, x, id: was.id }); continue; }
    if (x.side || !x.conv) { if (x.t > from) small = true; continue; }
    const of = x.sum ? taskById(x.conv)?.of : undefined;
    talk(x.conv, x.boss ?? null, { sum: !!x.sum, ...(of ? { of } : {}) }).list.push({ from: startOf(x), to: x.t, x, id: x.conv });
  }
  for (const g of all) {
    const who = running.get(g), inside = g.from < to;
    /* what it goes on from shows only after a moment */
    if (who?.side && inside) small = true;
    if (!who || who.side || (who.key && !g.size && now - g.from < 1500)) continue;
    /* new agents are numbered whatever stretch is shown: their names stand in the boxes of the slots too */
    note(who);
    if (inside) talk(who.id, who.boss, who).list.push({ from: g.from, to: g.to, g, id: who.id });
  }
  setFresh(fresh);
  /* agents can be at work for longer than that: the chat that waits for them goes by its last request, however long ago it was */
  for (const { id, boss, sum } of [...talks.values()]) if (boss && !sum && !talks.has(boss)) {
    const x = rowsIn(((typeof id === "number" ? taskById(id)?.start : undefined) ?? from) - 10 * MINUTE, from).findLast((q) => q.conv === boss);
    if (x) talk(boss, null).list.push({ from: startOf(x), to: x.t, x, id: boss });
  }
  const every = [...talks.values()];
  for (const v of every) {
    v.list.sort((a, b) => a.from - b.from);
    v.first = v.list[0]!.from;
    v.last = v.till = v.list.reduce((a, s) => Math.max(a, s.to), 0);
  }
  /* what a pause was that goes on over the right edge only the request that ended it can tell */
  const after = (id: Id | null | undefined, a: number, b: number) => { const v = id ? talks.get(id) : undefined; if (v) { v.next ||= a; v.till = Math.max(v.till, b); } };
  for (const x of near) if (startOf(x) >= to && !x.side) after(x.conv ?? whoRan(x)?.id, startOf(x), x.t);
  for (const g of all) if (g.from >= to) after(running.get(g)?.id, g.from, g.to);
  /* a main chat stays for as long as its agents are at work: it waits for them. And everybody whose pause goes on over both edges */
  const paused = (v: Talk) => v.next > v.last && v.next - v.last <= CLIENT_GAP_MS, seen = every.filter((v) => v.last > from || paused(v) || every.some((q) => q.boss === v.id && !q.sum && q.till > from)).sort((a, b) => a.first - b.first);
  if (!seen.length) return slotLanes(small ? list : [], [], from, to);
  /* whom a conversation waits for: its agents, or its own summary */
  const crew = new Map<Id, Talk[]>(), none: Talk[] = [];
  for (const q of every) { const of = q.sum ? q.of : q.boss; if (of) { const l = crew.get(of); if (l) l.push(q); else crew.set(of, [q]); } }
  /* a main chat lasts as long as its agents: it waits for them. Who goes on later keeps the line for himself */
  for (const v of seen) v.end = v.next || (v.boss ? v.last : (crew.get(v.id) ?? none).reduce((a, q) => (q.boss === v.id ? Math.max(a, q.last) : a), v.last));
  type Open = { talks: Talk[]; end: number };
  const mains: Open[] = [], agents: Open[] = [], notes: Open[] = [], open: Open[] = [];
  for (const v of seen) {
    const kind = v.fresh ? open : v.sum ? notes : v.boss ? agents : mains, lane = kind.find((l) => l.end <= v.first);
    if (lane) { lane.talks.push(v); lane.end = v.end; } else kind.push({ talks: [v], end: v.end });
  }
  if (mains.length + agents.length + notes.length + open.length > MOST) return slotLanes(list, work, from, to, near);
  const starts = startsIn(near);
  const finish = (lane: Open, name: (who: Who[]) => string, fixed?: number): Lane => {
    const who = lane.talks.map((v) => whoIs(v.id, v.boss, v.sum)), one = who.length === 1 ? who[0]! : null, segs: Seg[] = [];
    for (const v of lane.talks) {
      const mine = crew.get(v.id) ?? none;
      v.list.forEach((s, i) => {
        const p = v.list[i - 1];
        if (p && s.from > p.to) segs.push(...gapBetween(p.to, s.from, mine, v.id, starts));
        segs.push(s);
      });
      /* the pause at the right edge: up to its next request, or it waits even now. An agent is not gone between two of its requests */
      const edge = Math.min(to, now), late = mine.filter((q) => q.till >= Math.min(edge, now - (q.sum ? 1500 : 15_000)));
      if (v.next > v.last) segs.push(...gapBetween(v.last, v.next, mine, v.id, starts));
      else if (late.length && v.last < edge - 500) segs.push({ from: v.last, to: now, gap: late.some((q) => !q.sum) ? "agents" : "summary", id: v.id });
      else {
        /* they have ended and it has not gone on yet: it waited up to there */
        const over = mine.reduce((a, q) => (q.sum ? a : Math.max(a, q.till)), 0);
        if (over > v.last + 500) segs.push(...gapBetween(v.last, over, mine, v.id, starts).filter((s) => s.gap === "agents"));
      }
    }
    const shown = segs.filter((s) => s.to > from && s.from < to), own = shown.filter((s) => !s.gap);
    return { name: one && one.name !== "Main" && fixed === undefined ? one.name : name(who), full: [...new Set(who.map(fullName))].join(", "), no: fixed ?? (one ?? who[who.length - 1]!).no, ids: lane.talks.map((v) => v.id), list: shown,
      gen: own.reduce((a, s) => a + (s.x ? s.x.gen : s.g!.gen), 0), ms: workOf(shown, from, to), n: own.length };
  };
  const numbersOf = (who: Who[]) => { const n = [...new Set(who.map((w) => w.no))].filter((k) => k > 0).sort((a, b) => a - b); return n.length ? "Agent " + n.join(", ") : "Agent"; };
  const firstNo = (l: Open) => Math.min(...l.talks.map((v) => whoIs(v.id, v.boss).no));
  /* only those that have something in the stretch are numbered */
  const chats = mains.map((l) => finish(l, () => "Main")).filter((l) => l.list.length);
  if (chats.length > 1) chats.forEach((l, i) => { if (l.name === "Main") l.name += " " + (i + 1); });
  return [...chats, ...agents.sort((a, b) => firstNo(a) - firstNo(b)).map((l) => finish(l, numbersOf)),
    ...notes.map((l) => finish(l, () => "Summary", -2)), ...open.map((l) => finish(l, () => "New", -3))].filter((l) => l.list.length);
}
/** What happened between two requests of a conversation: it waited for its agents, or the client worked. */
function gapBetween(from: number, to: number, mine: Talk[], id: Id, starts: readonly number[]): Seg[] {
  /* while its summary is written it may go on: it waits only if all of that falls into the pause */
  if (mine.some((q) => q.sum && q.list.some((s) => s.from >= from - 500 && s.to <= to + 500))) return [{ from, to, gap: "summary", id }];
  const busy = mine.length ? together(mine.filter((q) => !q.sum && q.till > from && q.first < to).map((q) => [Math.max(from, q.first), Math.min(to, q.till)] as const)).union : 0;
  if (busy > (to - from) * 0.5) return [{ from, to, gap: "agents", id }];
  return to - from <= CLIENT_GAP_MS && !starts.some((t) => t >= from && t <= to) ? [{ from, to, gap: "tools", id }] : [];
}
/** What is known without the log. */
function slotLanes(list: Row[], work: Running[], from: number, to: number, near: Row[] = []): Lane[] {
  const lanes = new Map<number, { list: Seg[]; last: Seg | null }>(), busy: number[] = [];
  const add = (slot: number, s: Seg, again: boolean) => {
    let l = lanes.get(slot);
    if (!l) lanes.set(slot, l = { list: [], last: null });
    if (l.last && again && s.from > l.last.to && s.from - l.last.to <= CLIENT_GAP_MS) l.list.push({ from: l.last.to, to: s.from, gap: "tools", id: s.id });
    l.list.push(s);
    l.last = s;
  };
  for (const x of list) {
    const a = startOf(x);
    let slot = x.slot;
    /* it may be unknown which slot it was: the first that was free */
    if (slot === undefined || slot === null) { slot = 0; while (busy[slot]! > a + 500) slot++; }
    busy[slot] = x.t;
    add(slot, { from: a, to: x.t, x, id: x.conv ?? x.t }, !!x.conv && lanes.get(slot)?.last?.x?.conv === x.conv);
  }
  for (const g of work) add(g.slot, { from: g.from, to: g.to, g, id: "slot/" + g.slot }, g.again);
  /* what a pause was that goes on over the right edge only the request that ended it can tell */
  for (const [slot, { last, list: own }] of lanes) { const next = last?.x?.conv ? near.find((x) => startOf(x) >= to && x.slot === slot) : undefined; if (next && next.conv === last!.x!.conv && startOf(next) - last!.to <= CLIENT_GAP_MS) own.push({ from: last!.to, to: startOf(next), gap: "tools", id: last!.id }); }
  return [...lanes].sort((a, b) => a[0] - b[0]).map(([slot, l]) => {
    const shown = l.list.filter((s) => s.to > from && s.from < to), own = shown.filter((s) => !s.gap);
    return { name: "Slot " + slot, full: "Slot " + slot, no: slot, ids: [], list: shown, n: own.length, gen: own.reduce((a, s) => a + (s.x ? s.x.gen : s.g!.gen), 0),
      ms: workOf(shown, from, to) };
  }).filter((l) => l.list.length);
}

/* ── the last run ── */
/** From the first request after a longer pause to the last answer, or up to now. */
export function lastRun(now: number): { from: number; to: number; on: boolean } | null {
  const busy = runningWork(now), last = lastRow()?.t ?? 0;
  if (busy.length) return { from: activeSince(Math.min(now, ...busy.map((g) => g.from))), to: now, on: true };
  return last ? { from: activeSince(last), to: last, on: false } : null;
}
