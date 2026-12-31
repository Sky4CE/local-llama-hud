/* Conversations, agents and summaries. The server does not name them, but the log tells to the token which
 * earlier text a request goes on from. So conversations are told apart exactly, also when the server moves
 * them from one slot to another. One that begins right after a request of another one has ended was started
 * by it: that is how a main chat gets its agents. When a conversation has grown long, the client has it
 * summed up by a request of its own and goes on with the summary in place of the old text.
 * The rules stand in order of their certainty. */
import { best, DAY, HOUR, lowerBound, maxOf, median, MINUTE, minOf, SECOND, sumOf } from "../shared/base.ts";
import { bump, env } from "./env.ts";
import { HALF } from "./logfollow.ts";
import { activeSince, promptOf, rows, rowOfTask, rowsDuring, rowsIn, startOf, genSeconds } from "./rows.ts";
import { addTask, batch, stats, taskById } from "./stats.ts";
import type { LogRequest, LogRun, Row, Task } from "./types.ts";

const START_MS = 10 * SECOND;                /* an agent sends its first request within this time */
const SAVED_BEFORE = 4;                      /* a point is saved that many tokens before the end of a prompt */
const LONG_ANSWER = 2500;                    /* tokens; agents mostly answer with a few hundred, summaries with thousands */
const SUMMARY = 1500;                        /* tokens; no summary is shorter, unless it was stopped */
const MORE = 12_000;                         /* tokens; what a request adds to its conversation is mostly less */

export const isSummary = (v: Task | null | undefined): boolean => v?.kind === "summary";
export const isShortTask = (v: Task): boolean => v.n <= 2 && v.gen + v.read + v.cached < 6000;
export const rootOf = (v: Task): Task => taskById(v.boss) ?? v;
export const agentsOf = (v: Task): Task[] => stats.tasks.filter((q) => q.boss === v.id && !isSummary(q));
export const lastTask = (): Task | null => best(stats.tasks, (v) => -v.last);
export const rowsOfTask = (v: Task): Row[] => rowsIn(v.start, v.last + 1000).filter((x) => x.conv === v.id);
/** The conversation that matters: a small request beside it does not take its place. */
export function mainTask(): Task | null {
  const last = lastTask();
  if (!last || !isShortTask(last)) return last && rootOf(last);
  return rootOf(best(stats.tasks.filter((v) => !isShortTask(v) && last.last - v.last < 10 * MINUTE), (v) => -v.last) ?? last);
}

/* ── where texts end ── */
interface TextEnd { x: Row; whole: boolean }
/** By the start of the server: position -> requests whose text ends there. Only of those starts that somebody has asked for: a text of
 * the day before is in no slot any more, and the ends of two months take as much room as all the rest. */
const textEnds = new Map<string, Map<number, TextEnd[]>>();
export const forgetTextEnds = (): void => textEnds.clear();
export function noteEnds(x: Row): void {
  const ends = x.log && textEnds.get(x.log);
  if (!ends || x.n > 1 || !x.ctx) return;
  for (const [at, whole] of [[x.ctx, true], [promptOf(x) - SAVED_BEFORE, false]] as const) ends.set(at, [...(ends.get(at) ?? []), { x, whole }].slice(-6));
}
function endsOf(log: string): Map<number, TextEnd[]> {
  let ends = textEnds.get(log);
  if (!ends) { textEnds.set(log, ends = new Map()); for (const x of rows) if (x.log === log) noteEnds(x); }
  return ends;
}
/** The request this one goes on from: the server reuses the whole of its text, or all of it up to the point
 * that was saved right before the answer. `after` = the request its slot had served before. */
export function parentOf(x: Pick<Row, "cached" | "n">, log: string, began: number, after: number | null): TextEnd | null {
  const cached = x.cached || 0;
  if (!(cached > 0) || x.n > 1) return null;
  const ends = endsOf(log);
  let found: (TextEnd & { rank: number }) | null = null;
  for (const d of [0, 1, -1]) for (const p of ends.get(cached + d) ?? []) {
    if (p.x === x || p.x.t > began + 1000) continue;
    /* among hundreds of texts there is always one from hours ago that is just as long. What was in its slot comes first, then what is minutes old;
     * after a longer rest a conversation goes on from its last text only, or with a summary from its first prompt */
    const v = taskById(p.x.conv), own = p.x.task === after, fresh = began - p.x.t < 10 * MINUTE, last = v?.task === p.x.task || (!p.whole && !d && v?.first === promptOf(p.x));
    if (!own && !fresh && !last) continue;
    const rank = (own ? 16 : 0) + (fresh ? 8 : 0) + (last ? 4 : 0) + (d === 0 ? 2 : 0) + (p.whole ? 1 : 0);
    if (!found || rank > found.rank || (rank === found.rank && p.x.t > found.x.t)) found = { ...p, rank };
  }
  return found;
}
/** The main chat that started a new conversation, or null. A request of it (or of one of its agents, when a
 * slot had to become free) has just ended; agents get shorter instructions than the main chat. One that
 * starts with as much text is an agent only if the main chat has been silent since. */
export function starterOf(prompt: number, log: string, began: number, x: Row | null): Task | null {
  const near = rowsIn(began - START_MS, began + 300).filter((p) => p !== x && p.conv && p.log === log && !p.side).sort((a, b) => b.t - a.t);
  for (const root of new Set(near.map((p) => p.boss || p.conv!))) {
    const v = taskById(root), own = near.find((p) => p.conv === root);
    if (!v || !(v.first > 0) || prompt < Math.min(5000, v.first * 0.3)) continue;
    const spoke = rowsDuring(began + 300, x?.t ?? began + 301).some((p) => p !== x && p.conv === root);
    if (prompt < v.first * 0.95 || (own && began - own.t <= 3000 && !spoke)) return v;
  }
  return null;
}
export function recentRoot(log: string, began: number): Task | null {
  const p = rowsIn(began - START_MS, began + 300).findLast((x) => x.conv && x.log === log && !x.side);
  return p ? taskById(p.boss || p.conv) ?? null : null;
}

/* ── summaries ── */
export type Taken = ReadonlySet<number>;
/** What a request from scratch sums up, or null: the conversation that had just answered, or one that has been
 * standing still since. It is several times as long and has no other summary under way. After a rest only a long answer
 * is a summary: a short one is that of a new chat, in which somebody has asked something else. */
function ownerOf(prompt: number, gen: number, log: string, began: number, taken?: Taken): Task | null {
  const open = (v: Task) => stats.tasks.some((s) => isSummary(s) && s.of === v.id && s.start < began && s.last > began);
  const list = stats.tasks.filter((v) => v.log === log && !isSummary(v) && began - v.last < 10 * MINUTE && !open(v));
  /* With all slots busy it may have had to wait for a moment. Nobody asks for it before his own answer is there: only the start of the server, from which all is reckoned, is
   * corrected by some tenths of a second now and then */
  const after = (p: Row) => (p.t <= began + 20 ? began - p.t : START_MS + p.t - began), just = rowsIn(began - START_MS, began + 300).filter((p) => p.conv && p.log === log && !p.side && !p.sum && p.ctx! >= prompt * 2).sort((a, b) => after(a) - after(b));
  for (const p of just) { const v = list.find((q) => q.id === p.conv); if (v) return v; }
  if (gen < SUMMARY) return null;
  return best(list.filter((v) => v.last < began && v.n > 2 && v.ctx >= prompt * 2 && !taken?.has(v.id)), (v) => -v.last);
}
/** log/task of new requests that were seen to run side by side: the first agents. They share nothing with
 * anything either, but they come several at once and much alike. Summaries of two agents may do that too. */
export const crewmates = new Set<string>();
/** Whoever had answered right before a text from scratch began, if that was at least twice as long: this is its summary, or an agent
 * that it has started. Agents start nobody. */
const justBefore = (prompt: number, log: string, began: number): Row | null => best(rowsIn(began - 5 * SECOND, began + 300).filter((p) => p.conv && p.log === log && !p.side && !p.sum && p.ctx! >= prompt * 2), (p) => Math.abs(began - p.t));
export function summedUp(x: { prompt: number; cached: number; gen: number; task: number | null }, log: string, began: number, taken?: Taken): Task | null {
  if (x.cached > 8 || x.prompt < 1500) return null;
  const agent = !!justBefore(x.prompt, log, began)?.boss;
  if (!agent && crewmates.has(log + "/" + x.task)) return null;
  const first = stats.tasks.filter((v) => v.boss && !isSummary(v) && Math.abs(began - v.start) < DAY).map((v) => v.first), like = first.some((n) => Math.abs(x.prompt - n) <= n * 0.1) && !(taken && agent);
  /* as long as the first prompt of an agent: then only the answer tells. But an agent that has just ended starts nobody */
  if (x.gen < (like && !agent ? LONG_ANSWER : like || !first.length ? SUMMARY : 1)) return null;
  if (stats.tasks.some((v) => !isSummary(v) && Math.abs(v.start - began) < 3000 && Math.abs(v.first - x.prompt) <= v.first * 0.2)) return null;
  return ownerOf(x.prompt, x.gen, log, began, taken);
}
/** When its last request began: a summary may have been asked for twice. */
const lastBegan = (v: Task): number => { const x = v.log ? rowOfTask(v.log, v.task ?? null) : null; return x ? startOf(x) : v.start; };
/** One request that was taken for an agent of the chat, though it is the summary of it: about as long as the first prompts of its agents, and its answer too short to be sure.
 * It began right after the chat had answered, the chat has asked for nothing since, and is on its way again at the very moment in which it has ended. */
const inDisguise = (s: Task, v: Task | undefined, began: number): v is Task => !!v && !v.boss && s.boss === v.id && !isSummary(s) && s.n === 1 && s.log === v.log && s.gen >= SUMMARY && s.cached <= 8 && v.ctx >= s.first * 2 &&
  s.last <= began + 300 && began - s.last <= 3000 && lastBegan(s) > v.last && lastBegan(s) - v.last < 15 * SECOND;
/** The conversation that goes on with its summary: all at once much shorter than it was, but longer than at its
 * beginning. `soon`: only one that has just answered, or was waiting for it all the time. The size of a
 * prompt that is still being read is not known (null). */
const withSummary = (s: Task, v: Task): number => s.gen + Math.min(v.first, 15_000) * 0.6;
export function packedFrom(prompt: number | null, log: string, began: number, soon: boolean, busy: ReadonlySet<Task>, like?: Task): Task | null {
  const ready = stats.tasks.filter((s) => isSummary(s) && s.log === log && !s.used && s.last <= began + 300 && began - s.last < 10 * MINUTE);
  if (!ready.length) {
    const hidden = prompt === null ? undefined : stats.tasks.findLast((s) => s.log === log && !!s.boss && inDisguise(s, taskById(s.boss), began)), v = hidden && taskById(hidden.boss);
    return v && !busy.has(v) && v.ctx > prompt! && prompt! >= withSummary(hidden, v) && !like?.boss ? v : null;
  }
  const waited = (s: Task, v: Task) => began - s.last <= 3000 && lastBegan(s) > v.last && lastBegan(s) - v.last < 2 * MINUTE;
  /* right after its summary it may be not much shorter: the client keeps what was said last, and adds something */
  const shorter = (v: Task, now: number) => v.ctx >= now * 1.3 || (v.ctx > now && ready.some((s) => s.of === v.id && waited(s, v)));
  /* and it has all of its summary in it. Where that is not known to be its own it has to be a good deal longer than its first prompt: who begins may have as much text */
  const longer = (v: Task, now: number) => now >= Math.min(v.first, 15_000) * 1.8 || ready.some((s) => s.of === v.id && waited(s, v) && now >= withSummary(s, v) && (!!v.boss || !like?.boss));
  const list = stats.tasks.filter((v) => v.log === log && !isSummary(v) && v.n > 1 && !busy.has(v) && v.last <= began + 300 && began - v.last < 10 * MINUTE &&
    (prompt === null || (shorter(v, prompt) && longer(v, prompt)))).sort((a, b) => b.last - a.last);
  /* of two that were summed up at the same time each goes on right after the end of its own summary */
  const closest = (fits: (s: Task, v: Task) => boolean, far: (s: Task, v: Task) => number): Task | null => best(list.filter((v) => ready.some((s) => fits(s, v))), (v) => Math.min(...ready.filter((s) => fits(s, v)).map((s) => far(s, v))));
  const own = closest((s, v) => s.of === v.id && (!soon || waited(s, v) || (began - v.last <= 5000 && s.last >= v.last - MINUTE)), (s) => Math.abs(began - s.last));
  /* whose summary it was may have been unclear when it began: this one has done nothing since */
  return own ?? closest(waited, (s, v) => lastBegan(s) - v.last);
}
/** It goes on with a summary in place of its text: all at once it is much shorter, or little of it is in common while a summary of it is ready. */
const isPacked = (v: Task, x: Ask, began: number): boolean => x.prompt * 1.3 < v.ctx || (x.cached < v.prompt * 0.5 && stats.tasks.some((s) => (isSummary(s) && s.of === v.id && !s.used && s.last <= began + 300 && began - s.last < 10 * MINUTE) || (x.prompt < v.ctx && inDisguise(s, v, began))));
/** A chat that waits for its agents goes on right after the last of them has ended, with what they have found out. Its own text may be long gone from
 * the cache by then. Not if one of its agents is still at work, or was minutes ago and is just a little shorter: then this is one more request of that one. */
function backFrom(prompt: number, log: string, began: number, busy: ReadonlySet<Task>): Task | null {
  const x = rowsIn(began - START_MS, began + 300).findLast((p) => p.boss && p.log === log && !p.sum), v = x && taskById(x.boss);
  if (!x || !v || busy.has(v) || v.last > x.t - 1000 || prompt < v.ctx * 0.95 || prompt > v.ctx + 60_000) return null;
  return stats.tasks.some((q) => q.boss === v.id && !isSummary(q) && (busy.has(q) || (began - q.last < 5 * MINUTE && prompt >= q.ctx - 8 && prompt - q.ctx < Math.min(MORE, Math.abs(prompt - v.ctx))))) ? null : v;
}
/** Somebody goes on from it, so it was none. */
function noSummary(v: Task, write: (list: Row[]) => void): void {
  const root = v.log ? starterOf(v.first, v.log, v.start, null) : null, own = rowsOfTask(v);
  delete v.kind;
  delete v.of;
  if (root) v.boss = root.id; else delete v.boss;
  for (const x of own) { delete x.sum; if (root) x.boss = root.id; else delete x.boss; }
  write(own);
}
/** A conversation has gone on with its summary: that one is not waited for any more. */
export function usedUp(v: Task, start: number, write: (list: Row[]) => void): void {
  const ready = stats.tasks.filter((s) => isSummary(s) && s.log === v.log && !s.used && s.last <= start + 300), own = ready.filter((s) => s.of === v.id);
  const other = own.length ? null : ready.find((s) => start - s.last <= 3000 && lastBegan(s) > v.last && lastBegan(s) - v.last < 2 * MINUTE);
  if (other) other.of = v.id;
  for (const s of other ? [other] : own) s.used = 1;
  const hidden = own.length || other ? undefined : stats.tasks.findLast((s) => inDisguise(s, v, start));
  if (!hidden) return;
  Object.assign(hidden, { kind: "summary", of: v.id, used: 1 });
  const list = rowsOfTask(hidden);
  for (const x of list) x.sum = 1;
  write(list);
}

/* ── by size ──
 * Without the log, or where it says nothing, the sizes tell. A follow-up repeats the whole conversation, so
 * its match reaches at least to the end of that conversation's first prompt; a new one shares only the
 * instructions and stops earlier. */
interface Ask { prompt: number; cached: number; t: number; /** When it began, if the log has told it. */ began?: number }
/** Some models can only go back to a saved point a few hundred tokens earlier. Then the prompt must also be
 * longer than the whole conversation was. */
const promptMatch = (v: Task, x: Ask): boolean => x.cached <= v.ctx + 8 && (x.cached >= v.prompt - 4 || (x.cached >= v.prompt - Math.min(700, v.prompt * 0.05) && x.prompt > v.ctx));
/** Which of several conversations grew to this prompt: a little longer than before; else a little shorter (old
 * reasoning removed); else compacted, and that is the one that was active last. */
function bySize(x: Ask, list: Task[]): Task | null {
  /* who has answered a moment ago and is just a little shorter comes first; and one that was active minutes ago before one of the same size from the morning */
  const just = best(list.filter((v) => x.began !== undefined && x.began - v.last < 15 * SECOND && x.prompt >= v.ctx - 8 && x.prompt <= v.ctx + MORE), (v) => x.prompt - v.ctx);
  if (just) return just;
  const fresh = list.filter((v) => x.t - v.last < 10 * MINUTE);
  if (fresh.length && fresh.length < list.length) { const v = bySize(x, fresh); if (v) return v; }
  const longer = best(list.filter((v) => x.prompt >= v.ctx && x.prompt <= v.ctx + 40_000), (v) => x.prompt - v.ctx);
  const shorter = best(list.filter((v) => x.prompt < v.ctx && x.prompt >= v.ctx * 0.6), (v) => v.ctx - x.prompt);
  const main = mainTask();
  return longer ?? shorter ?? (main && list.includes(main) ? main : null);
}
export function findTask(x: Ask, not?: ReadonlySet<Task>, packed?: (soon: boolean) => Task | null, back?: () => Task | null, was?: Task | null): Task | null {
  const near = stats.tasks.filter((v) => x.t - v.last < 12 * HOUR && !isSummary(v) && !not?.has(v));
  /* its summary has only just been written, and it has waited for it: that says more than a size */
  const soon = packed?.(true);
  if (soon) return soon;
  if (x.cached > 0) {
    /* the match ends where the conversation ended the last time */
    const exact = near.filter((v) => promptMatch(v, x));
    if (exact.length) return best(exact, (v) => Math.abs(v.ctx - x.cached));
  }
  const waited = back?.();
  if (waited) return waited;
  /* it was found out when the log could still be asked */
  if (was && near.includes(was)) return was;
  if (x.cached > 0) {
    /* less matched: the cache had only an earlier state, or the client changed the middle */
    const inside = bySize(x, near.filter((v) => x.cached >= v.first - 4 && x.cached <= v.ctx + 8));
    if (inside) return inside;
  }
  /* Another conversation had taken the place in the cache, so hardly anything matched. A new conversation
   * begins with a short message; a long rest means an old one. */
  if (x.prompt - x.cached > 1500) {
    const old = bySize(x, near.filter((v) => x.t - v.last < 10 * MINUTE && !isShortTask(v) &&
      (x.prompt >= v.ctx ? x.prompt <= v.ctx + (x.prompt > 40_000 ? 30_000 : 12_000) : v.n > 2 && x.cached >= v.first * 0.95 - 100)));
    if (old) return old;
  }
  const late = packed?.(false);
  if (late) return late;
  /* second request of a task: its beginning was not in the cache yet, or a side request took the place */
  const second = near.filter((v) => v.n === 1 && !isShortTask(v) && x.t - v.last < 2 * MINUTE && x.prompt > v.ctx && x.prompt < v.ctx + 40_000);
  if (second.length) return best(second, (v) => -v.last);
  /* the cache was lost: only the size is left to go by */
  const starts = median(stats.tasks.filter((v) => v.n > 1).map((v) => v.first)) ?? 0;
  /* after a long rest it is rather a new chat of somebody whose chats begin with just as much, and those of this one do not */
  const begins = (v: Task): boolean => x.t - v.last > 10 * MINUTE && v.first < x.prompt * 0.75 && stats.tasks.some((q) => q !== v && !q.boss && !isSummary(q) && q.n > 1 && Math.abs(q.first - x.prompt) < x.prompt * 0.12);
  return best(near.filter((v) => v.n > 1 && !begins(v) && x.t - v.last < 3 * HOUR && v.prompt >= starts * 1.5 && x.prompt >= v.prompt * 0.95 && x.prompt <= v.ctx * 1.3 + 8000), (v) => Math.abs(v.ctx - x.prompt));
}

/* ── with the log ── */
/** What the log tells about a request, and what is found out about it on the way. */
export interface Found { run: Pick<LogRun, "id" | "start" | "args"> & Partial<Pick<LogRun, "lost" | "went">>; r: Pick<LogRequest, "at" | "after" | "held" | "pick" | "given">; parent?: TextEnd | null; packed?: boolean; talk?: Task | null; /** Of a stored one of which the log is gone: who had the request before it, that was his too. */ was?: Task | null }
/** Whether the last text of a conversation was still in a slot when a request began. */
export const heldBy = (v: Task, run: Found["run"], r: Found["r"]): boolean => v.log === run.id && r.held.some(([slot, task]) => slot === v.slot && task === v.task);

/** Whether agents go on after their first answer. Some clients have a new one for every question, and one that has answered never comes back. */
function agentsGoOn(): boolean {
  const list = stats.tasks.filter((a) => a.boss && !isSummary(a)).slice(-12);
  const once = list.filter((a) => a.n === 1 && list.some((b) => b.boss === a.boss && b.start > a.last)).length;
  return once < 3 || list.filter((a) => a.n > 1).length >= once;
}

/** Several have lost their texts, and nothing but the size is left of them. Of agents of one chat, which all begin alike, it is the one that would have grown by so much as clients have
 * added lately between two answers. */
function likeliest(x: Ask, list: Task[]): Task | null {
  const own = bySize(x, list), same = own?.boss ? list.filter((v) => v.boss === own.boss && x.prompt >= v.ctx) : [];
  if (same.length < 2) return own;
  const added = stats.tasks.slice(-20).flatMap((v) => v.grow.slice(-v.gens.length).map((d, i, all) => d - v.gens.at(i - all.length)!)).filter((d) => d > 0).map(Math.log);
  if (added.length < 4) return own;
  return best(same, (v) => { const d = Math.max(20, x.prompt - v.ctx), at = Math.log(d); return -sumOf(added, (a) => Math.exp(-(((at - a) / 0.5) ** 2) / 2)) / d; });
}

/** Some clients begin every prompt with something new, such as the time of day: then nothing of it is ever found in the cache, and only the size tells whose it is. One knows them by
 * a conversation that has never had anything from the cache, or by three requests of which each is a little longer than all of the one before. */
const anew = (p: Task, x: Ask): boolean => x.cached <= 64 && p.cached <= 64 * p.n && !isSummary(p) &&
  (p.n > 1 || stats.tasks.some((q) => q !== p && q.n === 1 && q.log === p.log && q.cached <= 64 && q.last <= p.start + 300 && p.start - q.last < 10 * MINUTE && p.first >= q.ctx && p.first <= q.ctx + MORE));

/** What a request has taken over from another one that was at work says nothing about whose it is: it is as if it had been read. */
const ownOf = <X extends Pick<Row, "read" | "cached">>(x: X, q: Found | null): X => (q?.r.given && (x.cached || 0) <= q.r.given + 8 ? { ...x, read: x.read + (x.cached || 0), cached: 0 } : x);

/** The conversation a request belongs to. The log says which request its slot served before and how much of
 * that text it repeats: if that goes beyond the first prompt there, it is the same one. The texts in the
 * other slots were less alike, so it is none of those, and none of the conversations that were being
 * answered while this one had already begun. */
export function findTalk(x: Pick<Row, "n" | "read" | "cached" | "gen" | "t">, q: Found | null, taken?: Taken): Task | null {
  x = ownOf(x, q);
  const ask: Ask = { prompt: x.read + (x.cached || 0), cached: x.cached || 0, t: x.t };
  if (x.n > 1 || !(ask.prompt > 0)) return q ? null : lastTask();
  if (!q) return findTask(ask);
  const { run, r } = q, began = ask.began = run.start! + r.at;
  /* to the token the text of an earlier request: no doubt whose it is */
  q.parent = parentOf(x, run.id, began, r.after);
  const own = q.parent && taskById(q.parent.x.conv);
  if (own) { if (isPacked(own, ask, began)) q.packed = true; return own; }
  const like = !!r.pick && r.pick.sim > 0, v = like ? taskById(rowOfTask(run.id, r.after)?.conv) ?? stats.tasks.find((p) => p.log === run.id && p.task === r.after) : undefined;
  /* what it has in common with the text in its slot: all of the first prompt there, if it is the same conversation */
  if (v && v.first > 0 && !isSummary(v) && !taken?.has(v.id) && r.pick!.sim * ask.prompt >= v.first - ask.prompt * 0.0006 - 6) {
    if (isPacked(v, ask, began)) q.packed = true;
    return v;
  }
  /* Whoever goes on begins with all of his first prompt. If the request has more than that in common with the text of somebody else, that one would have to begin with it too: so it is not his */
  const alien = v ? stats.tasks.filter((p) => p !== v && !p.packed && !isSummary(p) && r.pick!.sim * ask.prompt > p.first + ask.prompt * 0.0006 + 60) : [];
  /* the text of the last answer is taken up again: whose it is, he is at work, as long as that request runs. It may also be somebody new with nearly the same text */
  const went = (p: Task) => { const w = run.went?.get(p.task ?? -1); return !!w && w.at < r.at && !rowOfTask(run.id, w.by); };
  const busy = new Set([...stats.tasks.filter((p) => p.last > began + 250 || taken?.has(p.id) || went(p)), ...alien]), held = stats.tasks.filter((p) => p !== v && heldBy(p, run, r) && !anew(p, ask));
  /* The server looks into its cache in RAM only if the text in the slot would lose more than half of itself. Two agents that begin with the same instructions
   * are alike enough: who finds the text of the other one in the slot has to read its own again, though that lies in RAM. Unless a chat has just answered and nobody has begun
   * since: then it may be a new agent */
  const passed = like && r.pick!.keep >= HALF && !rowsIn(began - START_MS, began + 300).some((p) => p.conv && !p.boss && !p.side && !p.sum && p.log === run.id && !stats.tasks.some((a) => a.boss === p.conv && a.start > p.t));
  /* with a cache in RAM the text of any conversation of this start would have been found there; one that has
   * grown long may have been dropped from it, and nobody begins with so long a prompt */
  /* A text that was written over, or that the server does not look for: its owner has to read it again. But there has to be a sign that he is the one who comes back, for each of several
   * short chats writes over the one before it. An agent goes on more often than not, unless his chat has done so already; a chat had a good deal more text than this request has in common with the slot */
  const goOn = agentsGoOn(), again = (p: Task) => (!!v && p.last > v.start) || (p.boss ? p.n > 1 || (goOn && !((taskById(p.boss)?.last ?? 0) > p.last) && stats.tasks.filter((a) => a.log === run.id && a.start > p.last).length < 2)
    : p.ctx - (r.pick?.sim ?? 0) * ask.prompt >= 1800 && (began - p.last < 2 * MINUTE || (!!run.lost?.has(p.task ?? -1) && p.ctx - p.first >= 1500 && ask.prompt >= p.ctx - 8)));
  const kept = run.args?.["cache-ram"] === "0" ? [] : stats.tasks.filter((p) => p !== v && p.log === run.id && ask.prompt <= 40_000 && !anew(p, ask) && !(again(p) && (passed || run.lost?.has(p.task ?? -1))) && !(ask.prompt > p.first * 1.5 && p.ctx > p.first * 1.5));
  /* so long an answer to a text from scratch, right after a conversation of twice that size had answered: its summary, not a chat that only has a similar size */
  const before = ask.cached <= 8 ? justBefore(ask.prompt, run.id, began) : null;
  if (before && ((taken && before.boss) || x.gen >= LONG_ANSWER) && !packedFrom(ask.prompt, run.id, began, true, busy, v)) return null;
  /* an agent whose chat has gone on without it for a while does not come back by its size alone */
  const over = stats.tasks.filter((p) => { const own = p.boss && began - p.last > MINUTE ? taskById(p.boss) : undefined; return !!own && own.last > p.last + 1000; });
  /* and a chat that is hardly longer than its first prompt is another one when the log says that less than that is in common */
  const other = v && v.prompt - v.first < 700 ? [v] : [];
  /* whose text was written over has to read it again, and so has everybody while the server does not look into RAM: they come first, if the size fits */
  const gone = stats.tasks.filter((p) => p !== v && p.log === run.id && !isSummary(p) && again(p) && (passed || run.lost?.has(p.task ?? -1)) && !busy.has(p) && !held.includes(p) && !over.includes(p) && began - p.last < 2 * MINUTE && ask.prompt >= p.ctx - 8 && ask.prompt <= p.ctx + MORE);
  if (gone.length && ask.cached < gone[0]!.first) { const own = gone.length > 1 ? likeliest(ask, gone) : bySize(ask, gone); if (own) return own; }
  /* the last thing that has happened before was a summary of a chat, and nobody else is at work: it goes on with that now, however long the answer is. Of agents there are others who may come */
  const last = rowsIn(began - 10 * MINUTE, began + 300).findLast((p) => p.conv && p.log === run.id && !p.side && p.t < x.t), next = !busy.size && !!last?.sum && !taskById(taskById(last.conv)?.of ?? null)?.boss;
  const found = findTask(ask, new Set([...busy, ...[...held, ...kept, ...over, ...other].filter((p) => p !== q.was)]), (soon) => (!soon && !next && ask.cached <= 8 && x.gen >= LONG_ANSWER ? null : packedFrom(ask.prompt, run.id, began, soon, v ? new Set([...busy, v]) : busy, v)), () => (before ? null : backFrom(ask.prompt, run.id, began, busy)), q.was);
  if (found && isPacked(found, ask, began)) q.packed = true;
  if (found || like) return found;
  /* unless the client changed the very beginning of a longer conversation */
  const same = findTask(ask, new Set([...busy, ...kept, ...over]));
  if (!same || same.n <= 2) return null;
  if (isPacked(same, ask, began)) q.packed = true;
  return same;
}

/* ── a request joins its conversation ── */
export function newTask(x: Row, start: number): Task {
  return { id: x.t, name: "", start, last: x.t, n: 0, first: promptOf(x), prompt: 0, ctx: 0, nCtx: x.nCtx, gen: 0, read: 0, cached: 0,
    genSec: 0, readSec: 0, wh: 0, grow: [], gens: [], waits: [], packed: 0, refused: null };
}
/** boss = the main chat that started it, batch = since when the server had been at work then: agents are
 * counted anew in every run. */
export function startTask(v: Task, x: Row, log: string | null, start: number, others: readonly number[] = [], given = 0): void {
  const cached = (x.cached || 0) <= given + 8 ? 0 : x.cached || 0, own = log && !x.side ? summedUp({ prompt: v.first, cached, gen: x.gen, task: x.task }, log, start) : null, root = own ? rootOf(own) : log && !x.side ? starterOf(v.first, log, start, x) : null;
  if (own) { v.kind = "summary"; v.of = own.id; }
  if (root) { v.boss = root.id; v.batch = Math.round(activeSince(start, others)); }
  addTask(v);
}
export function joinTask(v: Task, x: Row, start: number, write: (list: Row[]) => void): void {
  const single = x.n === 1 && x.ctx;
  /* asked for once more it is a token longer or shorter; who goes on from it has at least part of its answer too */
  if (v.n && isSummary(v) && Math.abs(promptOf(x) - v.prompt) > 40) noSummary(v, write);
  if (v.n) {
    const wait = (start - v.last) / 1000;
    if (wait > 0 && wait < 600) v.waits = [...v.waits, +wait.toFixed(1)].slice(-20);
    if (single && v.ctx) {
      const d = x.ctx! - v.ctx;
      if (d > 0) v.grow = [...v.grow, d].slice(-10);
      else if (x.ctx! < v.ctx * 0.7) { v.packed++; v.grow = []; }
    }
  }
  v.n += x.n; v.last = Math.max(v.last, x.t); v.start = Math.min(v.start, start); v.gen += x.gen; v.read += x.read; v.cached += x.cached || 0;
  v.genSec += genSeconds(x); v.readSec += x.readSec;
  if (x.hw?.wh) v.wh += x.hw.wh;
  v.gens = [...v.gens, x.gen].slice(-8);
  if (single) { v.prompt = promptOf(x); v.ctx = x.ctx!; v.nCtx = x.nCtx || v.nCtx; }
  v.refused = null;
  x.conv = v.id;
  if (v.boss) x.boss = v.boss;
  if (isSummary(v)) {
    x.sum = 1;
    /* one that the client has stopped is of no use to anybody */
    if (x.stopped) v.used = 1; else delete v.used;
  }
  bump("tasks");
}

/* ── stored requests, once ──
 * Requests from the log were put into conversations by other rules until 30 December 2026. They are sorted
 * again by the rules of today. */
export const GROUPED = 5;
export function regroup(told: Map<string, Found & { run: LogRun; r: LogRequest }>, lostAfter: (x: Row, parent: TextEnd | null | undefined, seen: number) => Row["lost"], write: (list: Row[]) => void): void {
  if (stats.chained! >= GROUPED || !env.writer) return;
  stats.chained = GROUPED;
  const logged = rows.filter((x) => x.log && x.n === 1);
  if (!logged.length) return;
  const was = new Map(logged.map((x) => [x, x.conv ?? null])), touched = new Set(was.values()), old = stats.tasks.filter((v) => touched.has(v.id));
  stats.tasks = stats.tasks.filter((v) => !touched.has(v.id));
  batch.on = true;
  try {
    for (const v of old) {                                           /* what had begun before there was a log */
      const own = rows.filter((x) => x.conv === v.id && !x.log);
      if (!own.length) continue;
      const w = newTask(own[0]!, startOf(own[0]!));
      stats.tasks.push(w);
      for (const x of own) joinTask(w, x, startOf(x), () => {});
    }
    for (const x of logged) { x.conv = null; delete x.boss; delete x.sum; }
    forgetTextEnds();
    const slots = Map.groupBy(logged, (x) => x.log + "/" + x.slot), before = new Map<number | null, Row>();
    for (const x of logged) {
      const began = startOf(x), p = told.get(x.log + "/" + x.task), limit = Math.max(1000, promptOf(x) * 0.02);
      const q: Found = p ? { run: { id: x.log!, start: x.t - p.r.done!, args: p.run.args, lost: p.run.lost, went: p.run.went }, r: p.r } : { run: { id: x.log!, start: 0, args: null }, r: slotsAt(slots, x, began), was: taskById(before.get(was.get(x)!)?.conv) ?? null };
      before.set(was.get(x)!, x);
      let v = findTalk(x, q);
      /* what the log had said about the text in common is still in the old figure */
      const lost = x.lost, seen = !lost ? 0 : lost.why === "point" || lost.why === "answer" ? x.cached! + lost.tok : lost.why === "changed" ? lost.at || 0 : 0;
      const back = v?.prompt && !isShortTask(v) ? Math.min(v.prompt, promptOf(x), x.read + (x.cached || 0)) - (x.cached || 0) : 0;
      if (q.packed) x.lost = null;
      else if (lost && lost.why !== "full" && q.parent) x.lost = lostAfter(x, q.parent, seen) ?? null;
      else if (lost?.why === "changed" && !lost.at && !q.parent && v && !heldBy(v, q.run, q.r)) x.lost = { ...lost, why: "gone" };
      else if ((!lost || lost.why === "gone") && !q.parent) x.lost = back > limit ? { tok: Math.round(back), sec: +(x.readSec * back / x.read).toFixed(2), why: "gone" } : null;
      if (!v) { v = newTask(x, began); startTask(v, x, x.log!, began, [], q.r.given); }
      if (q.packed) usedUp(v, began, () => {});
      joinTask(v, x, began, () => {});
      Object.assign(v, { log: x.log, slot: x.slot, task: x.task });
    }
    for (const v of old) {
      if (!v.name) continue;
      const count = new Map<number, number>();
      for (const [x, id] of was) if (id === v.id && x.conv) count.set(x.conv, (count.get(x.conv) ?? 0) + 1);
      const w = taskById(best([...count], (c) => -c[1])?.[0]);
      if (w && !w.name) w.name = v.name;
    }
    stats.tasks.sort((a, b) => a.start - b.start);
  } finally { batch.on = false; }
  write(logged);
}
/** What the slots had when a stored request began, put together from the others. */
function slotsAt(slots: Map<string, Row[]>, x: Row, began: number): Found["r"] {
  const held: [number, number | null][] = [];
  let after: number | null = null;
  for (const [key, list] of slots) {
    if (!key.startsWith(x.log + "/")) continue;
    const slot = Number(key.slice(x.log!.length + 1)), i = lowerBound(list, began + 300) - 1, next = list[i + 1];
    if (slot === x.slot) after = i >= 0 ? list[i]!.task : null;
    else if (next && next !== x && startOf(next) < began) continue;                 /* it was at work */
    if (i >= 0) held.push([slot, list[i]!.task]);
  }
  /* so much read from scratch: the text it goes on from was in no slot any more, whichever that was */
  return { at: began, after, held: (x.cached || 0) <= 8 && promptOf(x) > 20_000 ? [] : held, pick: null };
}
/** Eight answers of the same length adding the same amount: the client may be going in circles. */
export function goesInCircles(v: Task): boolean {
  if (v.gens.length < 8 || v.grow.length < 8) return false;
  const even = (list: number[], k: number) => { const m = median(list)!; return m > 0 && maxOf(list, (n) => n) - minOf(list, (n) => n) <= m * k; };
  return even(v.gens, 0.06) && even(v.grow.slice(-7), 0.1);
}
export interface Room { used: number; share: number; left: number | null }
/** How full the context is and for how many more requests it lasts. */
export function roomOf(v: Pick<Task, "nCtx" | "ctx" | "grow"> | null | undefined, ctx = 0): Room | null {
  const used = ctx || v?.ctx;
  if (!v?.nCtx || !used) return null;
  const step = v.grow.length >= 2 ? v.grow.reduce((a, b) => a + b, 0) / v.grow.length : null;
  return { used, share: used / v.nCtx, left: step ? Math.max(0, Math.floor((v.nCtx - used) / step)) : null };
}
