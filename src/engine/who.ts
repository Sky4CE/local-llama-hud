/* Who a request belongs to: the main chat, which of its agents, or a summary. */
import { lowerBound } from "../shared/base.ts";
import { env, versions } from "./env.ts";
import { log } from "./logfile.ts";
import { activeSince, CLIENT_GAP_MS, isSide, rows } from "./rows.ts";
import { stats, taskById } from "./stats.ts";
import { crewmates, findTalk, isSummary, packedFrom, parentOf, recentRoot, rootOf, starterOf, summedUp } from "./talks.ts";
import type { Person } from "../shared/protocol.ts";
import type { Id, Row } from "./types.ts";
import type { Running } from "./work.ts";

/** no: 0 = a main chat, 1… = its agents, -1 = some agent, -2 = a summary, -3 = new, nobody can say yet, -4 = a small one beside a conversation */
export interface Who { id: Id; no: number; name: string; of?: number }
/** A running request; one without a conversation yet has a key, and perhaps the chat that has started it. */
export interface RunningWho { id: Id; boss: number | null; sum?: boolean; of?: number; key?: string; start?: number; batch?: number; fresh?: boolean; /** A small one beside a large conversation: no line of its own. */ side?: boolean }

let numbers = new Map<Id, number>(), signature = "";
/** New agents that have not finished a request yet. */
let fresh: RunningWho[] = [];
export function setFresh(list: RunningWho[]): void { fresh = list; }
/** Its first request: in which log, and its number there. Several agents begin in the same millisecond, and the server numbers what it gets one after the other. */
const firstOf = (id: Id): [log: string | undefined, task: number] => { if (typeof id === "string") return [log.run?.id, Number(id.slice(4))]; const x = rows[lowerBound(rows, id)]; return x?.t === id && x.task !== null ? [x.log, x.task] : [undefined, 0]; };
/** Agents are counted anew in every run of the main chat. */
function number(): void {
  const sig = versions.tasks + "/" + stats.tasks.length + "/" + fresh.map((v) => v.key).join();
  if (sig === signature) return;
  signature = sig;
  numbers = new Map();
  const count = new Map<string, number>(), all = [...stats.tasks.filter((v) => v.boss && !isSummary(v)).map((v) => ({ id: v.id as Id, boss: v.boss!, batch: v.batch ?? 0, start: v.start })),
    ...fresh.map((v) => ({ id: v.key as Id, boss: v.boss!, batch: v.batch ?? 0, start: v.start ?? 0 }))].map((v) => ({ ...v, first: firstOf(v.id) }));
  for (const v of all.sort((a, b) => (a.first[0] && a.first[0] === b.first[0] ? a.first[1] - b.first[1] : a.start - b.start))) {
    const key = v.boss + "/" + Math.round(v.batch / 2000), n = (count.get(key) ?? 0) + 1;
    count.set(key, n);
    numbers.set(v.id, n);
  }
}
/** What nobody can say yet, and what belongs to no conversation. */
const NEW = { name: "New", no: -3 };
export const SMALL = { name: "Small request", no: -4 };
export function whoIs(id: Id, boss?: number | null, sum?: boolean | 1): Who {
  number();
  if (typeof id === "string" && boss === undefined && sum === undefined) {
    /* it runs and has no conversation yet: only what is known of the running ones tells whose it is */
    const w = [...memo.out.values()].find((q) => q.id === id);
    if (w?.fresh || w?.side) return { id, ...(w.side ? SMALL : NEW) };
    boss = w?.boss; sum = w?.sum;
  }
  const v = typeof id === "number" ? taskById(id) : undefined;
  if (v ? isSummary(v) : sum) return { id, no: -2, name: "Summary", ...(v?.of ? { of: v.of } : {}) };
  const no = numbers.get(id) ?? (boss || v?.boss ? -1 : 0);
  return { id, no, name: v?.name || (no > 0 ? "Agent " + no : no ? "Agent" : "Main") };
}
/** How a running request is called. */
export function nameOf(w: RunningWho): Person {
  if (w.fresh || w.side) return { id: w.id, ...(w.side ? SMALL : NEW) };
  const { id, name, no } = whoIs(w.id, w.boss, w.sum);
  return { id, name, no };
}
export const whoSent = (x: Row): Who | null => (x.conv && !x.side ? whoIs(x.conv, x.boss, x.sum) : null);
/** "Summary of Agent 2" */
export function fullName(who: Who): string {
  const v = who.of ? taskById(who.of) : undefined;
  return v ? "Summary of " + whoIs(v.id, v.boss).name : who.name;
}

/** What it has found of its own: what was taken over from another one at work says nothing about it. */
const ownCache = (g: Running): number => (g.cached <= (g.open?.given ?? 0) + 8 ? 0 : g.cached);
/** Who the last requests were while they ran. In a tab that does not count this has to do until the other one has stored it. */
const ranAs = new Map<number, RunningWho>();
export function whoRan(x: Row): RunningWho | undefined {
  if (x.conv || x.side || env.writer || !x.task) return undefined;
  /* the totals come first, and every conversation in them names its last request */
  const v = stats.tasks.find((q) => q.log === x.log && q.task === x.task);
  return v ? { id: v.id, boss: v.boss ?? null, sum: isSummary(v) } : ranAs.get(x.task);
}
let memo: { key: unknown; at: number; out: Map<Running, RunningWho> } = { key: null, at: -1, out: new Map() };
/** Whose requests are running. The text one goes on from tells that right away, else its size does as soon as it
 * is known. `fresh` = it takes long to read and nobody can say yet whose it is. */
export function whoRuns(work: Running[], now: number): Map<Running, RunningWho> {
  const run = log.exact ? log.run : null;
  if (memo.key === work && memo.at === versions.tasks) return memo.out;
  const out = new Map<Running, RunningWho>(), taken = new Set<number>();
  memo = { key: work, at: versions.tasks, out };
  if (!run) return out;
  for (const g of work) {
    const p = parentOf({ cached: g.cached, n: 1 }, run.id, g.from, g.after);
    if (p?.x.conv) { out.set(g, { id: p.x.conv, boss: p.x.boss ?? null, sum: !!p.x.sum }); taken.add(p.x.conv); } else if (p) { const was = whoRan(p.x); if (was) out.set(g, was); }
  }
  for (const g of work) {
    if (out.has(g)) continue;
    if (g.size && isSide({ n: 1, read: g.size - g.cached, cached: g.cached, gen: g.gen, t: now } as Row, work.filter((o) => o !== g).map((o) => o.ctx))) { out.set(g, { id: "new/" + g.task, boss: null, side: true }); continue; }
    const key = "new/" + g.task, v = g.size && g.open && g.run ? findTalk({ n: 1, read: Math.max(0, g.size - g.cached), cached: g.cached, gen: g.gen, t: g.to }, { run: g.run, r: g.open }, taken) : null;
    if (v) { out.set(g, { id: v.id, boss: v.boss ?? null }); taken.add(v.id); continue; }
    const twins = g.size ? work.filter((o) => o !== g && o.size && !out.has(o) && ownCache(o) <= 8 && Math.abs(o.from - g.from) < 3000 && Math.abs(o.size - g.size!) <= g.size! * 0.2) : [];
    if (crewmates.size > 2000) crewmates.clear();
    for (const o of twins) crewmates.add(run.id + "/" + o.task).add(run.id + "/" + g.task);
    const own = g.size ? summedUp({ prompt: g.size, cached: ownCache(g), gen: Math.max(1, g.gen), task: g.task }, run.id, g.from, taken) : null;
    if (own) { out.set(g, { id: key, key, sum: true, of: own.id, boss: rootOf(own).id }); continue; }
    /* it takes long to read: a conversation that goes on with its summary, or one that has to be read again */
    const long = !g.size && now - g.from > 1500, next = long ? packedFrom(null, run.id, g.from, true, new Set(stats.tasks.filter((p) => taken.has(p.id)))) : null;
    if (next) { out.set(g, { id: next.id, boss: next.boss ?? null }); taken.add(next.id); continue; }
    const root = g.size ? starterOf(g.size, run.id, g.from, null) : recentRoot(run.id, g.from);
    out.set(g, { id: key, key, start: g.from, boss: root?.id ?? null, batch: root ? Math.round(activeSince(g.from, work.map((o) => o.from))) : 0, fresh: long && stats.tasks.some((q) => q.log === run.id && g.from - q.last < CLIENT_GAP_MS) });
  }
  for (const [g, w] of out) { ranAs.delete(g.task); ranAs.set(g.task, w); if (ranAs.size > 60) ranAs.delete(ranAs.keys().next().value!); }
  return out;
}
