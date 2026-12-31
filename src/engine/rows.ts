/* The finished requests of 60 days, in the order in which they ended, and what follows from one of them. */
import { DAY, lowerBound, median, MINUTE, together, type Span } from "../shared/base.ts";
import { bump } from "./env.ts";
import { log } from "./logfile.ts";
import type { Row } from "./types.ts";

export const ROWS_DAYS = 60;
export const rows: Row[] = [];
const byTask = new Map<string, Map<number | null, Row>>();
/** What has come in since somebody has looked: the earliest end and the earliest beginning. All of it is new = -Infinity. */
export const news = { t: -Infinity, from: -Infinity, /** How often everything was replaced: first there is only the last day, then all of it. */ all: 0 };
export function allIsNew(): void { news.t = news.from = -Infinity; news.all++; }
/** The longest request so far, ms: how far beyond a window one may have to look for those that ran in it. */
let longest = 0;

export const promptOf = (x: Row): number => x.read + (x.cached || 0);
export const genSeconds = (x: Row): number => (x.gen > 0 ? x.gen / x.tps : 0);
export const secondsOf = (x: Row): number => x.readSec + genSeconds(x) + (x.hold || 0);
export const startOf = (x: Row): number => x.t - secondsOf(x) * 1000;
/** It had the GPU for itself. Only such requests tell how fast the server is. */
export const alone = (x: Row): boolean => x.n === 1 && !x.par;
export const rowKey = (x: Row): string => (x.log ? x.log + "/" + x.task : String(x.t));
export const lastRow = (): Row | null => rows[rows.length - 1] ?? null;

/** Those that ended between two moments, both included. */
export const rowsIn = (from: number, to: number): Row[] => rows.slice(lowerBound(rows, from), lowerBound(rows, to + 1));
/** Those that ran between two moments. */
export function rowsDuring(from: number, to: number): Row[] {
  const out: Row[] = [];
  for (let i = lowerBound(rows, from); i < rows.length && rows[i]!.t < to + longest; i++) if (startOf(rows[i]!) < to) out.push(rows[i]!);
  return out;
}
/** A request of a certain start of the server, by its number there. */
export const rowOfTask = (log: string, task: number | null): Row | null => byTask.get(log)?.get(task) ?? null;
/** The last of the newest `many` that fits. The search ends there: what is not among them would be looked for in the history of two months. */
export function newest(many: number, fits: (x: Row) => boolean): Row | undefined {
  for (let i = rows.length - 1; i >= 0 && i > rows.length - many; i--) if (fits(rows[i]!)) return rows[i];
  return undefined;
}

/** Almost all of them were sent with the same settings and to the same start of the server, but from the database each of them brings a copy of its own. */
const settings: NonNullable<Row["params"]>[] = [];
let start = "";
const alike = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => { let n = 0; for (const k in a) { if (a[k] !== b[k]) return false; n++; } for (const _k in b) n--; return n === 0; };
function share(x: Row): void {
  if (x.log) { if (x.log === start) x.log = start; else start = x.log; }
  if (!x.params) return;
  const own = settings.find((p) => alike(p, x.params!));
  if (own) x.params = own; else { settings.unshift(x.params); if (settings.length > 12) settings.pop(); }
}
function note(x: Row): void {
  share(x);
  if (x.log) { const own = byTask.get(x.log); if (own) own.set(x.task, x); else byTask.set(x.log, new Map([[x.task, x]])); }
  longest = Math.max(longest, x.t - startOf(x));
}
export function addRow(x: Row): void {
  while (rows[lowerBound(rows, x.t)]?.t === x.t) x.t++;                          /* two at the same moment */
  const i = lowerBound(rows, x.t);
  if (i === rows.length) rows.push(x); else rows.splice(i, 0, x);
  note(x);
  news.t = Math.min(news.t, x.t);
  news.from = Math.min(news.from, startOf(x));
  bump("rows");
}
export function setRows(list: Row[]): void {
  rows.length = 0;
  byTask.clear();
  longest = 0;
  for (const x of list.sort((a, b) => a.t - b.t)) { rows.push(x); note(x); }
  allIsNew();
  bump("rows");
}
/** Called now and then, so a page that stays open for weeks does not grow. */
export function forgetOldRows(now: number): void {
  const n = lowerBound(rows, now - ROWS_DAYS * DAY);
  if (n < 200) return;
  for (const x of rows.splice(0, n)) if (x.log) byTask.get(x.log)?.delete(x.task);
  allIsNew();
  bump("rows");
}

/* ── how a request spent its time ── */
export type PartKind = "read" | "gen" | "hold";
export interface Part { kind: PartKind; from: number; to: number }
/** Reading first, then generating; pauses lie where they were. */
export function partsBetween(start: number, end: number, readingMs: number, holds: readonly (readonly [number, number])[]): Part[] {
  const out: Part[] = [];
  let at = start, left = readingMs;
  const put = (kind: PartKind, to: number) => { if (to > at) { out.push({ kind, from: at, to }); at = to; } };
  const work = (to: number) => {
    if (left > 0 && to > at) { const stop = Math.min(to, at + left); left -= stop - at; put("read", stop); }
    put("gen", to);
  };
  for (const [a, b] of holds) { work(Math.min(a, end)); put("hold", Math.min(b, end)); }
  work(end);
  return out;
}
export const partsOf = (x: Row): Part[] => partsBetween(startOf(x), x.t, x.readSec * 1000, x.holds ?? []);

/** A longer pause is a break, not the work of the client. */
export const CLIENT_GAP_MS = 2 * MINUTE;
export interface Work {
  model: number; client: number;
  /** When the model worked, and the pauses: each by the moment at which it was over, and how many seconds it took. */
  busy: [number, number][]; gaps: { t: number; v: number }[];
}
/** They belong to two starts of the server: in between it was off, whatever the client did. */
export const otherStart = (p: Row, x: Row): boolean => !!p.log && !!x.log && p.log !== x.log;
/** The moments at which the server was started again, as far as they lie between some requests: in such a pause the client was not at work. */
export function startsIn(list: readonly Row[]): number[] {
  const out = log.runs.flatMap((r) => r.start ?? []);
  for (let i = 1; i < list.length; i++) if (otherStart(list[i - 1]!, list[i]!)) out.push(list[i - 1]!.t);
  return out;
}
/** Seconds in which the model worked, in however many slots, and the pauses in which only the client did. `restarts` = moments in which the server was off. */
export function workIn(spans: readonly Span[], from: number, to: number, restarts: readonly number[] = []): Work {
  let end: number | null = null, model = 0;
  const gaps: Work["gaps"] = [], busy: Work["busy"] = [];
  for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) {
    if (end !== null && a > end && a - end <= CLIENT_GAP_MS && !restarts.some((t) => t >= end! && t <= a)) { const p = Math.max(from, end), q = Math.min(a, to); if (q > p) gaps.push({ t: q, v: (q - p) / 1000 }); }
    const start = Math.max(from, end === null ? a : Math.max(a, end)), stop = Math.min(b, to);
    if (stop > start) { model += (stop - start) / 1000; busy.push([start, stop]); }
    end = Math.max(end ?? b, b);
  }
  return { model, gaps, busy, client: gaps.reduce((s, g) => s + g.v, 0) };
}
/** The same between two moments, out of all that is known: every card that tells how long the client was at work asks here, else
 * one page says two things about one hour. A pause that goes on over one of the two moments counts up to it, so what
 * ended right before and what begins right after have a say. `running` = what has not ended yet. */
export function workBetween(from: number, to: number, running: readonly Span[] = []): Work {
  const before = rows[lowerBound(rows, from) - 1];
  const list = [...(before ? [before] : []), ...rowsDuring(from, to + CLIENT_GAP_MS)];
  return workIn([...spansOf(list), ...running], from, to, startsIn(list));
}
export const spansOf = (list: readonly Row[]): Span[] => list.map((x) => [startOf(x), x.t] as const);

/* ── steps ──
 * How often the model ran for an answer: every step gives one token plus the guessed ones that fit.
 * tok/s = steps per second × tokens per step; the first depends on the machine, the settings and the size
 * of the context, the second on the text. */
export function stepsOf(x: Pick<Row, "gen" | "acc" | "steps" | "draft" | "stopped">): number | null {
  if (!(x.gen > 0)) return null;
  if (x.acc !== undefined && x.acc !== null) return Math.max(1, x.gen - x.acc);
  if (x.steps) return x.steps;
  /* of one that was stopped the server does not say how many guesses fit */
  return (x.draft === null || x.draft === undefined) && !x.stopped ? x.gen : null;
}
export const stepRate = (x: Row): number | null => { const n = stepsOf(x); return n ? n / (x.gen / x.tps) : null; };
/** An answer of fewer tokens says nothing about its steps. */
export const STEPS_FROM = 50;
/** How many steps a token takes: the server tells it only when a request has ended. So as many as in the last one of this
 * conversation that says it, else as many as usual. */
export function stepsPerToken(conv: number | string | null): number | null {
  const known: number[] = [];
  let own: number | null = null;
  for (let i = rows.length - 1; i >= 0 && i > rows.length - 2000 && own === null; i--) {
    const x = rows[i]!, n = x.gen >= STEPS_FROM ? stepsOf(x) : null;
    if (!n) continue;
    if (conv && x.conv === conv) own = n / x.gen; else if (known.length < 99) known.push(n / x.gen);
  }
  return own ?? median(known);
}

/* ── what counts ──
 * Speeds of very few tokens say little: 21 tokens in a tenth of a second. */
export const SPEAKS = { gen: (x: Row) => x.gen >= 30, read: (x: Row) => x.read >= 500 };
export type SpeedKind = keyof typeof SPEAKS;
export const speedParts = (x: Row, kind: SpeedKind): [number, number] => (kind === "gen" ? [x.gen, genSeconds(x)] : [x.read, x.readSec]);

/** A small request beside a much larger conversation, such as giving the chat a name. */
export const smallRow = (x: Row): boolean => x.n <= 1 && promptOf(x) < 4000 && x.gen < 400;
export function isSide(x: Row, busySizes: readonly number[]): boolean {
  if (!smallRow(x)) return false;
  const big = Math.max(2000, promptOf(x) * 4);
  return rowsIn(x.t - 2 * MINUTE, x.t).some((p) => p !== x && promptOf(p) >= big) || (Date.now() - x.t < MINUTE && busySizes.some((n) => n >= big));
}
/** Small ones that were over before the large one beside them had ended, such as the name of a chat whose first answer was still being written. Only that one
 * tells whose they were. */
export const sidesOf = (x: Row): Row[] => (x.side ? [] : rowsIn(startOf(x), x.t).filter((p) => p !== x && !p.side && smallRow(p) && promptOf(x) >= Math.max(2000, promptOf(p) * 4)));
/** The same for requests that were stored before there was this distinction. */
export function markSides(): void {
  rows.forEach((x, i) => {
    if (x.side || !smallRow(x)) return;
    const big = Math.max(2000, promptOf(x) * 4);
    for (let k = i - 1; k >= 0 && x.t - rows[k]!.t <= 2 * MINUTE; k--) if (promptOf(rows[k]!) >= big) { x.side = true; return; }
    for (let k = i + 1; k < rows.length && rows[k]!.t < x.t + longest; k++) if (startOf(rows[k]!) <= x.t && promptOf(rows[k]!) >= big) { x.side = true; return; }
  });
}
/** Since when the server has been at work without a longer pause. What ran at that moment and ended only later belongs to it, and `others`: when what still runs has begun. */
export function activeSince(time: number, others: readonly number[] = []): number {
  let from = Math.min(time, ...others);
  for (let i = lowerBound(rows, time + longest + 1) - 1; i >= 0; i--) {
    if (rows[i]!.t < from - CLIENT_GAP_MS) return from;
    from = Math.min(from, startOf(rows[i]!));
  }
  return from;
}
/** How many requests ran beside this one: on average and at most, itself included. */
export function companyOf(x: Row, others: readonly Span[]): { avg: number; most: number } {
  const from = startOf(x), spans = rowsIn(from, x.t).filter((p) => p !== x).map((p) => [Math.max(from, startOf(p)), p.t] as const).concat(others);
  const { sum, most } = together(spans);
  return { avg: 1 + sum / Math.max(1, x.t - from), most: 1 + most };
}
