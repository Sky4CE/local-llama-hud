/* The server log over HTTP. llama-server writes it to a file and hands that file out itself:
 *   --path <folder> --log-file <folder>/server.log
 * The start file may leave two more files beside it: server-old.log, the log of the start before, and
 * start.txt, a copy of itself written right before the server starts (start-old.txt for the one before). */
import { env, KEYS, keep, recall, redirect } from "./env.ts";
import { hash } from "../shared/base.ts";
import { follow } from "./logfollow.ts";
import { readOptions } from "./options.ts";
import type { Entry, Line, LogRun } from "./types.ts";

const PART = 4 << 20, MOST = 64 << 20, RETRY = 60_000, LINES = 2000;
/** marked as a warning by the server, but part of its normal work */
const ROUTINE = /erasing old context checkpoint|making room for prompt cache entry|token pieces do not match|cancel task, id_task/;
const isBad = (level: string): boolean => level === "W" || level === "E";

export const log = {
  url: "",
  /** Not before this moment is a missing file looked for again. */
  next: 0,
  looked: 0,
  /** The last moment at which /metrics said that nothing had ended. */
  quiet: 0,
  /** The last one at which it said that something had: before the log was looked at after that, it has not told of it yet. */
  grew: 0,
  check: false,
  busy: null as Promise<void> | null,
  run: null as LogRun | null,
  runs: [] as LogRun[],
  queue: [] as Entry[],
  /** True: every finished request is in the log with its exact figures. */
  exact: false,
  due: false,
  ended: 0, seen: 0, silent: 0,
  lines: [] as Line[],
  last: null as Line | null,
};
/** What the rest of the engine does when something happens here. */
export const onLog = {
  lines: (_added: Line[], _dropped: Line[]): void => {},
  started: (_run: LogRun, _was: LogRun | null, _known: boolean): void => {},
  ended: (_run: LogRun): void => {},
  gone: (): void => {},
  read: (): void => {},
};

const headers = (url: string): Record<string, string> =>
  (env.params.key && new URL(url).origin === new URL(env.params.server).origin ? { "X-Api-Key": env.params.key } : {});
/** Only from the llama-server or from where the page is, never from a stranger. */
function urls(): string[] {
  const { log: name, bases } = env.params;
  if (name === "") return [];
  const allowed = new Set(bases.map((b) => new URL(b).origin)), out: string[] = [];
  for (const b of bases) {
    try { const u = new URL(name || "server.log", b); if (allowed.has(u.origin)) out.push(String(u)); } catch { /* no address */ }
  }
  return [...new Set(out)];
}
const request = (url: string, method: string, range = ""): Promise<Response> =>
  fetch(url, { method, cache: "no-store", headers: { ...headers(url), ...(range ? { Range: range } : {}) }, redirect: redirect(), signal: AbortSignal.timeout(30_000) });
const isPage = (res: Response): boolean => /html/.test(res.headers.get("Content-Type") ?? "");

/** One look at a time. */
export function readLog(): Promise<void> {
  log.busy ??= look().catch(() => { log.check = true; }).finally(() => { log.busy = null; });
  return log.busy;
}
/** What is asked for now must not be missed: after the look that is under way. */
export async function readLogNow(): Promise<void> {
  while (log.busy) await log.busy;
  return readLog();
}
async function find(): Promise<boolean> {
  if (Date.now() < log.next) return false;
  let wait = 0, whole = "";                                      /* no answer, or the model is still loading: again at once */
  try {
    const list = urls();
    for (const url of list) {
      const res = await request(url, "HEAD");
      if (res.ok && !isPage(res)) {
        /* some web servers know no parts and would send all of it at every look: such a one only if there is no other */
        const first = list.length > 1 ? await request(url, "GET", "bytes=0-0") : null;
        if (first?.status !== 200) { log.url = url; return true; }
        void first.body?.cancel();
        whole ||= url;
      }
      wait = res.status === 503 ? 0 : RETRY;
    }
  } finally { log.next = Date.now() + wait; }
  log.url = whole;
  return !!whole;
}
async function look(again = false): Promise<void> {
  if (!log.url && !(await find())) return;
  const sent = Date.now(), head = await request(log.url, "HEAD");
  if (!head.ok) {
    log.check = true;                                            /* another server may answer next */
    if (head.status === 404) { log.url = ""; leaveLog(); }
    return;
  }
  const size = Number(head.headers.get("Content-Length")) || 0;
  if (!log.run || log.check || size < log.run.pos) {
    const run = await newRun(log.url, size);
    if (!run) { log.check = true; return; }                      /* only just created: whose it is its first lines will tell */
    log.check = false;
    if (!log.run || run.id !== log.run.id) await startRun(run);
  }
  const run = log.run!, before = run.pos ? log.looked : 0, lines = await readRun(run, log.url, size);
  if (!lines) {
    /* started again since the last look, and its new log is longer already than the old one was */
    log.check = true;
    if (again) delete run.end; else await look(true);
    return;
  }
  if (lines.length) { setClock(run, lines, before, Date.now()); addLines(lines); }
  /* Nobody has written a start file, or it is that of an earlier start: the time of the log is the time of its last line */
  const guess = Date.parse(head.headers.get("Last-Modified") ?? "") + 500 - run.lastAt;
  if (run.from === -Infinity && run.lastAt && Number.isFinite(guess) && (run.guess === null || run.guess < guess - 3000)) {
    if (run.guess !== null && run.guess < guess - 60_000) run.args = null;
    run.guess = guess;
    setStart(run);
  }
  log.looked = sent;
  log.exact = run.detailed && log.silent < 3;
  onLog.read();
}
/** No log any more, or one that says too little. */
export function leaveLog(): void {
  log.exact = false;
  log.queue.length = 0;
  onLog.gone();
}

/** Complete lines from one byte of the file up to another. Some servers know no parts and send all of it. */
async function part(url: string, from: number, to: number): Promise<{ lines: { raw: string; pos: number }[]; pos: number } | null> {
  const res = await request(url, "GET", "bytes=" + from + "-" + (to - 1));
  if (res.status !== 206 && res.status !== 200) return null;
  const all = new Uint8Array(await res.arrayBuffer()), bytes = res.status === 200 ? all.subarray(from, to) : all, decoder = new TextDecoder(), lines: { raw: string; pos: number }[] = [];
  let a = 0;
  for (let b = bytes.indexOf(10); b >= 0; b = bytes.indexOf(10, a)) { lines.push({ raw: decoder.decode(bytes.subarray(a, b)), pos: from + b + 1 }); a = b + 1; }
  return { lines, pos: from + a };
}
/** Reads on to the end of the file; returns the last lines of it for the page, or null if this is not the file any more that was read before. */
async function readRun(run: LogRun, url: string, size: number): Promise<Line[] | null> {
  if (!run.pos && size > MOST) { run.pos = size - MOST; run.ready = true; }
  let kept: Line[] = [];
  while (run.pos < size) {
    const { end } = run, from = end?.from ?? run.pos, got = await part(url, from, Math.min(size, from + PART));
    if (!got) break;
    if (end && got.lines.shift()?.raw !== end.raw) return null;
    if (got.pos <= run.pos) {
      if (size - run.pos < PART) break;
      /* a line that is longer than a part: it is left out */
      run.pos += PART;
      delete run.end;
      continue;
    }
    const last = got.lines.at(-1)!;
    run.end = { raw: last.raw, from: got.lines.at(-2)?.pos ?? run.pos };
    run.pos = got.pos;
    for (const { raw, pos } of got.lines) {
      const x = parseLine(raw, pos, run);
      if (!x.text) continue;
      x.early = !run.ready;
      if (/listening on/.test(x.text)) run.ready = true;
      if (follow(run, x, log.queue)) log.ended++;
      kept.push(x);
    }
    if (kept.length > LINES) kept = kept.slice(-LINES);
  }
  return kept;
}
let lineId = 0;
/** "14.32.248.344 W slot release: ..." = 14 minutes 32.248 seconds after the start, a warning. */
export function parseLine(raw: string, pos: number, run: LogRun): Line {
  const text = raw.replace(/\x1b\[[\d;]*m/g, "").trimEnd(), m = /^(\d+)\.(\d\d)\.(\d{3})\.\d{3} ([A-Z]) ?(.*)$/.exec(text);
  const line: Line = m ? { id: ++lineId, at: (Number(m[1]) * 60 + Number(m[2])) * 1000 + Number(m[3]), level: m[4]!, text: m[5]!, run, pos } : { id: ++lineId, at: null, level: "", text, run, pos };
  line.text = line.text.replace(/\s+/g, " ").trim();
  if (ROUTINE.test(line.text)) line.level = "I";
  const job = /\bid (\d+) \| task (-?\d+) \|/.exec(line.text);
  if (job) line.job = job[1] + "|" + job[2];
  if (/\| (prompt processing, n_tokens|n_gen) =/.test(line.text)) line.progress = true;
  return line;
}

/* ── starts of the server ── */
export function blankRun(id: string): LogRun {
  return { id, pos: 0, lastAt: 0, tail: [], from: -Infinity, to: Infinity, guess: null, start: null, counted: null, plain: [],
    slots: Object.create(null), open: Object.create(null), detailed: false, clean: false, nSlots: null, nCtx: null, model: "", args: null, gone: new Map(), idle: new Map(), lost: new Set(), went: new Map(),
    sums: { gen: 0, genSec: 0, read: 0, readSec: 0, cached: 0, drafted: 0, acc: 0, most: 0 } };
}
/** Its first lines name it: their times go down to the microsecond. */
async function newRun(url: string, size: number): Promise<LogRun | null> {
  const first = size > 0 ? await part(url, 0, Math.min(size, 4096)) : null;
  return first && first.lines.length >= 3 ? blankRun(hash(first.lines.slice(0, 3).map((x) => x.raw).join("\n"))) : null;
}
/** The file of the start before, if there is one. Without an answer the whole look is made once more, for what is unread in it would be lost; but some never answer for a file that is not there. */
let unheard = 0;
async function oldRun(): Promise<{ run: LogRun; url: string; size: number; end: number | null } | null> {
  const url = log.url.replace(/(\.[^./?]*)?(\?.*)?$/, "-old$1$2"), head = await request(url, "HEAD").catch((e: unknown) => { if (++unheard < 4) throw e; return null; });
  if (!head) return null;
  unheard = 0;
  const size = Number(head.headers.get("Content-Length")) || 0, run = head.ok && !isPage(head) ? await newRun(url, size) : null, end = Date.parse(head.headers.get("Last-Modified") ?? "");
  return run && { run, url, size, end: Number.isFinite(end) ? end : null };
}
/** The server was started, or this page was opened: first what is left of the log before, then this one. */
async function startRun(run: LogRun): Promise<void> {
  const was = log.run, mark = readMark(), known = !was && mark?.id === run.id, old = known ? null : await oldRun();
  if (old) {
    const last = was && was.id === old.run.id ? was : old.run;
    if (last !== was) applyMark(last, mark);
    /* another tab was here already, and it has counted what was before */
    if (was && env.writer && mark?.id === run.id) last.counted = Infinity;
    const rest = await readRun(last, old.url, old.size) ?? [];
    if (last !== was && last.guess === null) await readStart(last, "start-old.txt");
    /* nothing is written to it any more, so the time of the file is the time of its last line */
    if (last.guess === null && old.end) last.guess = old.end - last.lastAt;
    setStart(last);
    if (was) addLines(rest); else log.runs.push(last);
    if (was || mark) onLog.ended(last);
  }
  applyMark(run, mark);
  await readStart(run, "start.txt");
  run.plain = plainly();                                         /* that may have taken a while, and meanwhile the counters had to do */
  /* a copy that is older than the end of the log before belongs to an earlier start */
  if (old?.end && run.guess !== null && run.guess < old.end - 3000) { run.guess = null; run.args = null; }
  if (was) {
    run.from = Math.max(run.from, log.looked);
    if (log.lines.length) addLines([{ id: ++lineId, at: null, level: "", text: "The server was started again", run: null, pos: 0, mark: true }]);
  }
  setStart(run);
  log.silent = 0;
  log.runs.push(run);
  if (log.runs.length > 4) log.runs.shift();
  log.run = run;
  onLog.started(run, was, known || !mark);
}
/** The start file as it was at that start: its options, and by the time of the copy the moment. */
async function readStart(run: LogRun, name: string): Promise<void> {
  try {
    const res = await request(new URL(name, log.url).href, "GET");
    if (!res.ok || isPage(res)) return;
    const time = Date.parse(res.headers.get("Last-Modified") ?? "");
    run.args = readOptions(await res.text());
    if (Number.isFinite(time) && run.guess === null) run.guess = time + 500;      /* whole seconds, cut off */
  } catch { /* no such file */ }
}

/* ── when it was ── */
/** The lines tell it themselves: a new one was written after the last look and before this one. */
function setClock(run: LogRun, lines: Line[], before: number, now: number): void {
  const at = lines.filter((x) => x.at !== null).map((x) => x.at!);
  if (!at.length) return;
  const to = now - at[at.length - 1]!;
  let from = before ? before - at[0]! : -Infinity;
  /* a request that has just ended was still running when /metrics was asked before */
  const end = log.quiet > before && before ? lines.find((x) => x.at !== null && /\| eval time =/.test(x.text)) : null;
  if (end && log.quiet - end.at! < to) from = Math.max(from, log.quiet - end.at!);
  run.to = Math.min(run.to, to);
  run.from = Math.max(run.from, from);
  if (run.from > run.to) { run.from = from; run.to = to; }                        /* a clock was set, or the computer slept */
  setStart(run);
}
export function setStart(run: LogRun): void {
  run.start = run.to - run.from <= 6000 ? (run.from + run.to) / 2 : run.guess === null ? null : Math.max(run.from, Math.min(run.to, run.guess));
}
export const momentOf = (x: Line): number | null => (x.at === null || !x.run || x.run.start === null ? null : x.run.start + x.at);

/* ── up to where its requests are in the totals already ── */
interface Mark { id: string; pos: number; from: number | null; to: number | null; guess: number | null }
export const readMark = (): Mark | null => recall<Mark>(KEYS.mark());
function applyMark(run: LogRun, mark: Mark | null): void {
  /* what was counted without the log is known by the moment */
  run.plain = plainly();
  if (mark?.id !== run.id) return;
  run.counted = mark.pos;
  run.from = mark.from ?? -Infinity;
  run.to = mark.to ?? Infinity;
  run.guess = mark.guess;
}
/** Between these moments something was counted without the log, and in the stretches before that. Before `from` was known everything up to `t` was meant. */
interface Counted { t: number; from?: number | null; before?: [number | null, number][] }
const plainly = (): [number, number][] => { const m = recall<Counted>(KEYS.counters()); return m ? [...(m.before ?? []), [m.from ?? null, m.t] as const].map(([a, b]) => [a ?? -Infinity, b]) : []; };
/** Should the log come, or come back, it must not count that once more. What has ended between two such stretches nobody has counted yet: then the page was closed. */
export function noteCounted(from: number, t: number): void {
  const list = plainly(), last = list.at(-1);
  if (last?.[0] === from) last[1] = t; else list.push([from, t]);
  if (log.run) log.run.plain = list;
  /* an Infinity is stored as null */
  if (env.writer) keep(KEYS.counters(), { t, from, before: list.slice(-20, -1) } satisfies Counted);
}
/** This tab counts from now on, and another one has done so meanwhile: up to its mark all is in the totals, also where this one has not read that far. */
export function takeMark(): void {
  const mark = readMark(), at = log.runs.findIndex((r) => r.id === mark?.id), began = mark?.guess ?? mark?.from ?? -Infinity;
  for (const r of log.runs) r.plain = plainly();
  if (mark) log.runs.forEach((r, i) => { if (i === at) r.counted = mark.pos; else if (at < 0 ? r.start !== null && began > r.start + 2000 : i < at) r.counted = Infinity; });
}
export function saveMark(): void {
  const run = log.run;
  if (!run || !log.exact || log.queue.length || !env.writer) return;
  const finite = (v: number) => (Number.isFinite(v) ? Math.round(v) : null);
  keep(KEYS.mark(), { id: run.id, pos: run.pos, from: finite(run.from), to: finite(run.to), guess: run.guess } satisfies Mark);
  /* the log has gone beyond all that was counted without it */
  keep(KEYS.counters(), null);
}

/* ── the lines the page shows ── */
const shape = (x: Line): string => x.level + x.text.replace(/\d+/g, "#");
function addLines(fresh: Line[]): void {
  const added: Line[] = [], dropped: Line[] = [];
  const drop = (x: Line) => {
    const i = log.lines.lastIndexOf(x), k = added.lastIndexOf(x);
    if (i >= 0) log.lines.splice(i, 1);
    if (k >= 0) added.splice(k, 1); else dropped.push(x);
  };
  for (const x of fresh) {
    /* of the progress of a request only the latest line stays, and none once it is done */
    if (x.progress || /\| stop processing/.test(x.text)) for (const o of log.lines.filter((q) => q.progress && q.job === x.job && q.run === x.run)) drop(o);
    /* the same warning again, only with other numbers: one line that counts */
    const twin = isBad(x.level) ? log.lines.slice(-12).find((o) => o.run === x.run && o.job === x.job && x.at! - o.at! < 10_000 && shape(o) === shape(x)) : undefined;
    if (twin) { x.times = (twin.times ?? 1) + 1; drop(twin); }
    log.lines.push(x);
    added.push(x);
    if (isBad(x.level)) log.last = x;
    if (/listening on/.test(x.text)) log.last = null;                             /* what the start had to say is over */
  }
  while (log.lines.length > LINES) drop(log.lines[0]!);
  onLog.lines(added, dropped);
}
