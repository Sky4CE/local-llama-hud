/* The engine: asks the server and the sensors, keeps everything there is to know about them, and tells the page
 * what to draw. It runs in a worker, so neither its sums nor a tab in the background hold anything up. */
import { DAY, HOUR, lowerBound, median, MINUTE, minOf, sumOf } from "../shared/base.ts";
import { dayKey, short } from "../shared/format.ts";
import type { FromEngine, HardwareNow, Id, Live, LogLine, Note, Order, SlotNow, ToEngine, View } from "../shared/protocol.ts";
import { SENSORS } from "../shared/sensors.ts";
import { advice, hideAdvice, refreshAdvice } from "./advice.ts";
import { adoptRows, archive, copyOfTotals, erase, forgetHistory, foundRows, loadArchive, loadRecent, records, restoreTotals, roll, saveRecent, touch, writeRows } from "./archive.ts";
import { countPlain, countersOf, forgetCounters, forgetNotes, noteEnd, takeLogged } from "./count.ts";
import { crowd, crowdLimits, CROWD_STAYS, noteCrowd } from "./crowd.ts";
import { contexts, heldNow } from "./context.ts";
import { bump, env, hasMonitor, keep, KEYS, pollEvery, recall, redirect, versions } from "./env.ts";
import { clearEvents, events, goesOn, lastEvent, loadEvents, logEvent, noteRestart, trackEvent } from "./events.ts";
import { column, hardwareDuring, hw, hwTable, noteSpacing, pollHardware, valuesIn } from "./hardware.ts";
import { activityText, currentTask, healthNow, leftText, noteHealth, readingLeft } from "./health.ts";
import { lastRun } from "./lanes.ts";
import { isAlive, knownUntil, liveTable, noteAnswer, noteFailure, phaseNow, slotSpeed, slotsFresh, speedNow, takeSlots, watch, watched } from "./live.ts";
import { leaveLog, log, momentOf, onLog, readLog, readLogNow, takeMark } from "./logfile.ts";
import { parseMetrics } from "./prometheus.ts";
import { CLIENT_GAP_MS, forgetOldRows, genSeconds, lastRow, newest, news, rows, rowsIn, spansOf, SPEAKS, speedParts, startOf, stepsPerToken, workIn } from "./rows.ts";
import { server, type Model, type Props } from "./settings.ts";
import { slowText, whySlow } from "./slow.ts";
import { fillAnew, speedBetween, speedOf } from "./speed.ts";
import { currentRunId, dayOf, flushStats, loadStats, saveStats, stats, takeNames, taskById } from "./stats.ts";
import { activityTable, adviceTable, atWork, dayTable, eventTable, hourNow, requestDetail, requestTable, serverInfo, settingTable, slotDetail, slotTable, spanFacts, taskDetail, taskTable } from "./tables.ts";
import { agentsOf, forgetTextEnds, isSummary, mainTask, roomOf, rootOf } from "./talks.ts";
import type { Line, LogRun, Row } from "./types.ts";
import { arraysOf, buildFrame, queueTable, rangeOf } from "./view.ts";
import { nameOf, whoRuns } from "./who.ts";
import { runningWork, type Running } from "./work.ts";

let view: View = { period: 300, range: null, stage: 1200, spark: 300, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false };
let connected: Live["connected"] = "starting", wrongKey = false, noMetrics = false;
/** Paused: everything stays at the moment of the last picture, whatever period is chosen, also if the server has said nothing for long before that. An answer that was on its way when it
 * was paused still belongs to it. */
let ticked = 0;
const present = (): number => (env.paused && ticked ? Math.max(ticked, watch.slotsAt) : Date.now());
const send = (m: FromEngine, arrays?: Transferable[]): void => env.send(m, arrays);

/* ── asking ── */
async function ask(path: string, timeout: number): Promise<Response> {
  const res = await fetch(env.params.server + path, { cache: "no-store", headers: env.params.key ? { "X-Api-Key": env.params.key } : {}, redirect: redirect(), signal: AbortSignal.timeout(timeout) });
  if (res.status === 401) wrongKey = true; else if (res.ok) wrongKey = false;
  return res;
}
/** A chain of timers instead of an interval: a slow server is never asked twice at once. */
function loop(every: () => number, work: () => Promise<boolean | void>): void {
  let rest = 0, tries = 0;
  const turn = async () => {
    /* a server that is started again is back within seconds; after a while it is asked less often */
    if (!env.paused) try { rest = (await work()) !== false ? tries = 0 : ++tries <= 20 ? 1000 : Math.min(10_000, rest * 1.5); } catch (e) { rest = 2000; console.error(e); }
    setTimeout(turn, every() + rest);
  };
  void turn();
}

/* ── the counters ── */
let last: { gen: number; genSec: number; read: number } | null = null, steps: number[] | null = null, stepsAt = 0, counted: { since: number; gen: number; steps: number; pos: number[] } | null = null;
let awayWhy = "closed", wasPaused = false, brokeAt = 0;
const UNWATCHED = MINUTE;
/** `look` = to be called as soon as it is known whether anything is at work, or has been since the last look: it brings what the slots hold. */
async function askMetrics(look: (busy: boolean) => Promise<void>): Promise<boolean> {
  const began = Date.now();
  let text: string;
  try {
    const res = await ask("/metrics", 6000);
    noteAnswer();
    if (res.status === 404 || res.status === 501) { noMetrics = true; watch.loading = 0; return true; }
    /* the model is still loading: what the slots held is gone, and nothing runs */
    if (res.status === 503 && !watch.loading) { lastSlots = null; watch.slots.clear(); for (const id of watch.holds.keys()) watch.holds.set(id, 0); }
    watch.loading = res.status === 503 ? watch.loading || began : 0;
    if (!res.ok) return res.status === 503;
    text = await res.text();
  } catch (e) {
    if (!watch.failSince) brokeAt = began;
    noteFailure(began, (e as Error).name === "TimeoutError");
    if (!watch.refused) void ask("/health", 3000).then((res) => { if (res.ok) watch.aliveAt = Date.now(); }).catch(() => { /* it is not */ });
    return false;
  }
  const now = Date.now(), m = parseMetrics(text), c = countersOf(m), was = watch.metrics;
  /* somebody else has answered, such as a proxy that asks to wait: counters at zero would be a restart */
  if (!Object.keys(m).some((name) => name.startsWith("llamacpp:"))) { noMetrics = !was; return false; }
  noMetrics = false;
  if (watch.metricsAt && now - watch.metricsAt > Math.max(UNWATCHED, pollEvery() * 2.5)) {                     /* whatever ran then is over */
    awayWhy = wasPaused ? "paused" : brokeAt > watch.metricsAt ? "offline" : "asleep";
    forgetCounters();
    watch.slots.clear();
    log.due = true;
  }
  wasPaused = env.paused;                                                        /* an answer that was on its way when it was paused */
  /* started again: its counters begin at zero */
  if (last && (c.gen < last.gen || c.genSec < last.genSec - 0.5 || c.read < last.read)) {
    watch.freshAt = now;
    watch.apart = false;
    lastSlots = null;
    watch.seen.clear();
    steps = [0];
    forgetCounters();
    noteRestart(now);
    void askInfo();
    log.due = true;
  }
  /* any total that has moved: also of a request that has come and was given up since the last look */
  const grew = !!last && c.gen > last.gen, first = !last, moved = !!was && Object.keys(m).some((k) => k.endsWith("_total") && m[k] !== was[k]), slots = look(moved || (m["llamacpp:requests_processing"] ?? 0) + (m["llamacpp:requests_deferred"] ?? 0) > 0);
  if (was && (m["llamacpp:kv_preemptions_total"] ?? 0) > (was["llamacpp:kv_preemptions_total"] ?? 0)) {
    crowd.hit = now;
    logEvent({ kind: "room", t: now, level: "warn", label: "Request paused", text: `the shared context was full, ${short((m["llamacpp:kv_preempted_tokens_total"] ?? 0) - (was["llamacpp:kv_preempted_tokens_total"] ?? 0))} tokens have to be read again` });
  }
  if (grew) noteSteps(m); else if (!steps) { steps = stepCounts(m); stepsAt = now; }
  const waiting = m["llamacpp:requests_deferred"] ?? 0;
  if (waiting !== watch.waiting || !queueTable.size) queueTable.push(now, [waiting]);
  if ((m["llamacpp:requests_processing"] ?? 0) > 0 && !watch.slotsAt) { if (now - watch.workedAt > 5000) watch.workedFrom = now; watch.workedAt = now; }
  Object.assign(watch, { metrics: m, metricsAt: now, waiting });
  last = { gen: c.gen, genSec: c.genSec, read: c.read };
  connected = "on";
  /* should the log be gone one day: what it has told must not be counted once more */
  if (log.exact) forgetCounters();
  if (grew) {
    log.grew = began;
    /* one look that gets no answer holds nothing up: what it brings comes in as soon as it is there */
    const { looked } = log, read = (): Promise<unknown> => Promise.race([readLogNow(), new Promise((ok) => { setTimeout(ok, 1500); })]);
    if (log.exact) {
      await read();
      /* and one that has failed says nothing about the log */
      if (log.looked > looked) {
        log.silent = log.ended > log.seen ? 0 : log.silent + 1;
        log.seen = log.ended;
        if (log.silent >= 3) leaveLog();
      } else if (now - log.looked > MINUTE) log.exact = false;                    /* but after a minute it goes on without the log, until that can be read again */
    } else {
      /* the last look has failed, or there was none yet: first the log is asked once more, for what is counted without it it may not tell any more */
      if (log.url ? log.check : now >= log.next) await read();
      if (!log.exact && !log.busy) { await slots; countPlain(m, now); }
    }
  } else {
    if (!log.exact) { await slots; countPlain(m, now); }
    if (!first && was && log.grew <= log.looked) log.quiet = began;               /* nothing has ended up to here of which the log has not told */
    if (log.due) { log.due = false; void readLogNow(); }
  }
  return true;
}
/** How many verification steps there were and how often each draft position was kept. */
function stepCounts(m: Record<string, number>): number[] {
  const out = [m["llamacpp:spec_decode_num_drafts_total"] ?? 0];
  for (let i = 0; m["llamacpp:spec_decode_num_accepted_tokens_per_pos_total#" + i] !== undefined; i++) out.push(m["llamacpp:spec_decode_num_accepted_tokens_per_pos_total#" + i]!);
  return out;
}
/** They belong to answers that have ended since they were counted before, mostly to a single one. The log may have told of it already, or tells of it only now. Which one it is the tokens say that
 * were counted together with them: some builds count an answer that was stopped, and others do not. */
function handSteps(): void {
  if (!counted) return;
  const { since, gen, steps: n, pos } = counted, list = rows.slice(-50).filter((r) => r.t > since && !r.steps), one = list.find((r) => r.gen === gen);
  const own = one ? [one] : [list.filter((r) => !r.stopped), list].find((l) => l.length && sumOf(l, (r) => r.gen) === gen);
  if (!own) return;
  counted = null;
  for (const r of own) if (!r.stopped) { const part = r.gen / gen; r.steps = Math.round(n * part); r.pos = pos.map((v) => Math.round(v * part)); }
  writeRows(own);
}
function noteSteps(m: Record<string, number>): void {
  const now = stepCounts(m);
  if (steps && now[0]! > steps[0]!) { const d = now.map((v, i) => Math.max(0, v - (steps![i] ?? 0))); counted = { since: stepsAt, gen: countersOf(m).gen - (last?.gen ?? 0), steps: d[0]!, pos: d.slice(1, 13) }; handSteps(); }
  steps = now;
  stepsAt = Date.now();
}
/* A server with --sleep-idle-seconds unloads its model after a rest. Whoever asks for the slots, or for the adapters, wakes it, and as long as somebody asks every second it never
 * goes to sleep at all. /metrics, /props and /health do neither. So where the model may be unloaded, or nobody knows whether it may, the slots are asked for only while something
 * is at work: else they are what they were. */
let slept = false, lastSlots: unknown = null, adapters = false;
const maySleep = (): boolean => slept || !log.run?.args || Number(log.run.args["sleep-idle-seconds"] ?? -1) > 0;
/** Nobody has to ask for them: /metrics has answered, and nothing was at work. One that is reading a prompt answers only now and then, and then both at once; but a call that got lost is no reason
 * to wake it. */
const resting = (): boolean => !noMetrics && !(watch.failSince && isAlive(Date.now()) && !server.props?.is_sleeping) && !watch.slots.size && !((watch.metrics?.["llamacpp:requests_processing"] ?? 0) > 0) && maySleep() && (lastSlots !== null || watch.noSlots || !!server.props?.is_sleeping);
/** /metrics has answered: they are asked for if there is something to be told, or if they are those of another start of the server. */
const slotsAfter = (busy: boolean): Promise<void> => {
  if (busy || (lastSlots === null && !watch.noSlots && !server.props?.is_sleeping)) return askSlots();
  if (lastSlots !== null) noteSlots(lastSlots);
  return Promise.resolve();
};
function noteSlots(data: unknown): void {
  lastSlots = data;
  takeSlots(data, Date.now());
  /* its settings are asked for only now and then, and who works is awake */
  if (watch.slots.size && server.props) server.props.is_sleeping = false;
  if (connected === "starting") connected = "on";
  noteCrowd(Date.now());
}
/** Never twice at the same time: whoever comes while an answer is on its way waits for that one. */
let asking: Promise<void> | null = null;
const askSlots = (): Promise<void> => asking ??= fetchSlots().finally(() => { asking = null; });
async function fetchSlots(): Promise<void> {
  /* in a tab nobody looks at only while it works and a while after */
  if (env.hidden && !watch.slots.size && !((watch.metrics?.["llamacpp:requests_processing"] ?? 0) > 0) && Date.now() - (lastRow()?.t ?? 0) > 10 * MINUTE) return;
  try {
    const res = await ask("/slots", 6000);
    watch.noSlots = res.status === 404 || res.status === 501;
    if (res.ok) noteSlots(await res.json());
  } catch { /* /metrics tells whether the server is there */ }
}
async function askAdapters(): Promise<void> {
  adapters = true;
  try { const res = await ask("/lora-adapters", 6000), l: unknown = res.ok ? await res.json() : []; server.lora = Array.isArray(l) ? l as typeof server.lora : []; } catch { adapters = false; }
}
async function askInfo(): Promise<void> {
  try {
    const [props, models] = await Promise.all([ask("/props", 6000), ask("/v1/models", 6000)]);
    if (props.ok) server.props = await props.json() as Props;
    if (models.ok) server.models = ((await models.json()) as { data?: Model[] }).data ?? [];
    /* it was unloaded with everything that the slots held */
    if (server.props?.is_sleeping) { slept = true; if (Array.isArray(lastSlots)) lastSlots = lastSlots.map((s: object) => ({ ...s, n_prompt_tokens: 0 })); }
  } catch { /* asked again soon */ }
  /* asked for again with the next look, if that wakes nobody */
  adapters = false;
}

/* ── what the log brings ── */
onLog.read = () => {
  const made = takeLogged(), now = Date.now();
  if (!made.length) return;
  if (!env.writer) for (const ms of [0, 300, 1500]) setTimeout(() => void adoptRows(made[0]!.t), ms);      /* the tab that counts may be a moment behind */
  handSteps();
  void touch(made.filter((x) => x.t < archive.lastT + MINUTE), now);
  /* after a longer time without the page all of it, the last minute too */
  const missed = made.filter((x) => !watchedAt(x.t));
  if (missed.some((x) => now - x.t > UNWATCHED)) tellMissed(missed);
};
onLog.ended = noteEnd;
onLog.started = (run: LogRun, was: LogRun | null, known: boolean) => {
  if (!was && !known && run.guess !== null && env.writer) logEvent({ kind: "restart", single: true, t: run.guess, level: "info", label: "Server restarted" });
  if (run.guess !== null) watch.freshAt = Math.max(watch.freshAt, run.guess);
};
const lineOut = (x: Line): LogLine => ({ id: x.id, t: momentOf(x), at: x.at, level: x.level, text: x.text, times: x.times ?? 0, mark: !!x.mark, early: !!x.early });
/** The start that was not known yet when its lines were shown: as soon as it is, all of them get their time. */
let undated: LogRun | null = null;
function sendLog(): void {
  undated = log.run?.start === null ? log.run : null;
  send({ type: "log", reset: true, lines: log.lines.map(lineOut), dropped: [], last: log.last && lineOut(log.last) });
}
onLog.lines = (added, dropped) => {
  if (!view.log) { due.logLast = true; return; }
  if (undated && undated.start !== null) { sendLog(); return; }
  if (log.run?.start === null) undated = log.run;
  send({ type: "log", reset: false, lines: added.map(lineOut), dropped: dropped.map((x) => x.id), last: log.last && lineOut(log.last) });
};
/** Whether this page took readings at a moment. */
const startedAt = Date.now();
function watchedAt(time: number): boolean {
  if (time < startedAt) return false;
  const i = liveTable.at(time - 5000);
  return i < liveTable.end && liveTable.t[i]! < time + 5000;
}
function noteOf(kind: Note["kind"], from: number, to: number, list: Row[], why = ""): Note {
  const main = list.findLast((x) => x.conv), root = main ? rootOf(taskById(main.conv) ?? mainTask()!) : null;
  return { kind, from, to, why, n: sumOf(list, (x) => x.n), gen: sumOf(list, (x) => x.gen), read: sumOf(list, (x) => x.read), cached: sumOf(list, (x) => x.cached || 0), sec: workIn(spansOf(list), from, to).model, tps: speedBetween(speedOf("gen", from, to), from, to) ?? 0,
    agents: root ? agentsOf(root).filter((v) => v.last > from).length : 0, lostSec: sumOf(list, (x) => x.lost?.sec ?? 0) };
}
/** What the server did while nobody was watching. */
/** The tab that counts says it. One that is about to do so, as after a pause, keeps it for that moment. */
let untold: Row[] = [], untoldAt = 0;
function tellMissed(list: Row[]): void {
  if (!env.writer) { untold = list; untoldAt = Date.now(); return; }
  const from = minOf(list, startOf), to = list[list.length - 1]!.t, why = from <= startedAt ? "closed" : awayWhy !== "closed" ? awayWhy : wasPaused ? "paused" : watch.failSince ? "offline" : "asleep", n = noteOf("away", from, to, list, why);
  logEvent({ kind: "away", single: true, t: from, end: to, level: "info", label: { closed: "Page was closed", asleep: "Page was asleep", paused: "Page was paused", offline: "No connection" }[why] ?? "Page was closed",
    text: `+${short(n.gen + n.read + n.cached)} tokens · in ${n.n} request${n.n === 1 ? "" : "s"}` });
  send({ type: "note", note: n });
  awayWhy = "closed";
}

/* ── sensors ── */
let watts = 0, wattsAt = 0, flushedAt = 0;
function afterReading(now: number): void {
  const { t } = hwTable, i = hwTable.end - 1, c = hwTable.cols[column("hw_gpu_power")]!;
  /* GPU energy of the whole time the page is open, idle time included */
  if (i > hwTable.head && t[i]! > wattsAt) { const ms = t[i]! - t[i - 1]!; if (ms < 75_000 && c[i - 1]! > 0) watts += c[i - 1]! * ms / HOUR; wattsAt = t[i]!; }
  if (now - flushedAt > 20_000) { flushedAt = now; if (watts > 0 && env.writer) { dayOf(now).wh += watts; saveStats(); } watts = 0; }
  noteHot(now);
}
/** Readings that stay in the red for ten seconds, with their peak. */
const HOT_MS = 10_000;
function noteHot(now: number): void {
  if (!hw.now || !hw.last) return;
  for (const s of SENSORS) {
    const red = s.heat?.(hw.last)?.[3], v = hw.now[s.key] as number | null, kind = "hot:" + s.id, cur = goesOn(kind);
    if (red === undefined) continue;
    if (v === null || v < (cur ? red * 0.985 : red)) { trackEvent(kind, null, now); continue; }
    const near = valuesIn(s.id, now - HOT_MS - 1000, now);
    if (!cur && !(near.length >= 2 && now - hwTable.t[hwTable.at(now - HOT_MS - 1000)]! >= HOT_MS - 1500 && near.every((x) => x >= red))) continue;
    const peak = Math.max(v, cur?.peak ?? Math.max(...near, v)), e = trackEvent(kind, { t: now - (cur ? 0 : HOT_MS), hw: true, level: s.unit === "°C" ? "bad" : "warn", label: s.title, text: `up to ${peak.toFixed(s.digits ?? 0)} ${s.unit}` }, now);
    if (e) e.peak = peak;
  }
}
function sendHardware(): void {
  const all = view.sensors ? hw.all.map((s) => ({ device: s.device || s.hw, name: s.name, type: s.type, text: s.text,
    /* no processor runs at 0 MHz, 0 W or 0 °C: the program could not read it */
    silent: /^\/\w*cpu\//.test(s.hw) && /^(Clock|Power|Temperature|Voltage)$/.test(s.type) && !(s.value > 0) })) : null;
  send({ type: "hardware", reading: hw.now, seenAt: hw.seenAt, failed: hw.failed, all } satisfies HardwareNow);
}

/* ── an answer that is slow ── */
const dull = { at: 0, text: "" };
/** Said while it runs and for a minute after it. Looks at the requests of a day, so only every other second. */
function slowNow(work: Running[], now: number): string {
  if (Math.abs(now - dull.at) < 2000) return dull.text;
  dull.at = now;
  dull.text = "";
  const [g, ...more] = work, list = g && watched.get(g.task)?.list, last = lastRow();
  if (more.length) return "";                                                    /* they share the GPU: every one of them is slower */
  if (g) {
    const near = g.gen && list ? list.filter((q) => q.t > now - 8000) : [], a = near[0], b = near[near.length - 1];
    if (!a || !b || near.length < 6 || b.t - a.t < 3000) return "";
    /* how many guesses fit is told only at its end: gen 0 = nothing is known about its steps */
    const tps = (b.n - a.n) / (b.t - a.t) * 1000, s = whySlow({ gen: 0, draft: null, ctx: g.ctx, run: currentRunId(), tps, t: now, from: g.from, hw: hardwareDuring(a.t, now), many: 1 });
    return dull.text = s ? slowText(tps, s) : "";
  }
  return dull.text = last?.slow && Math.abs(now - last.t) < MINUTE ? "Last request: " + slowText(last.tps, last.slow) : "";
}

/* ── what happens right now ── */
const ratios = new Map<string, number | null>();
/** Steps for each token of a running request: it stays the same while it runs, and to look for it takes a moment. */
function stepsOfNow(task: number, conv: Id | null): number | null {
  const key = task + "/" + conv;
  if (!ratios.has(key)) { if (ratios.size > 60) ratios.clear(); ratios.set(key, stepsPerToken(conv)); }
  return ratios.get(key)!;
}
function sendLive(now: number): void {
  const work = runningWork(now), who = whoRuns(work, now), h = healthNow(now), left = readingLeft(now), fresh = slotsFresh(now), reading = work.filter((g) => !g.gen && !g.held).length, seen = knownUntil(now);
  noteHealth(h, now);
  /* the hours first: once a new one has begun, the page takes the one before the last from there */
  if (!env.hidden && archive.near) sendHours(now);
  if (h.kind === "off") connected = "off"; else if (watch.metricsAt && !watch.failSince) connected = "on";
  const slots = work.filter((g) => watch.slots.has(g.slot)).map((g): SlotNow => {
    const w = who.get(g), p = w ? nameOf(w) : null, own = g.size && !g.gen ? Math.min(1, (g.cached + g.read) / g.size) : reading === 1 && left ? left.share : null, tps = slotSpeed(g.slot), perToken = g.gen ? stepsOfNow(g.task, p?.id ?? null) : null;
    return { slot: g.slot, task: g.task, state: g.held ? "hold" : g.gen ? "gen" : "read", who: p, gen: g.gen, read: g.read, ctx: Math.max(g.ctx, g.held ? g.most : 0), tps, steps: perToken && tps * perToken, share: g.gen ? null : own, left: g.gen || own === null ? null : g.size && tps > 0 ? (g.size - g.cached - g.read) / tps : left?.left ?? null };
  }).sort((a, b) => a.slot - b.slot);
  const a = stats.all, limits = crowdLimits(), age = now - crowd.at, lying = heldNow(seen), cur = currentTask(seen), before = newest(200, SPEAKS.gen), [tokens, sec] = before ? speedParts(before, "gen") : [0, 0];
  const live: Live = {
    type: "live", now, phase: fresh || !watch.slotsAt || isAlive(now) ? phaseNow() : "idle", gen: fresh ? speedNow[0]?.v ?? null : null, read: fresh ? speedNow[1]?.v ?? null : null,
    slots, slotCount: watch.count, nCtx: watch.nCtx, held: lying && !lying.length && !work.length ? 0 : Math.max(cur.ctx || (cur.task?.ctx ?? 0), sumOf(lying ?? [], (q) => q.size)), room: watch.nCtx * contexts(), last: sec > 0 ? tokens / sec : null, waiting: watch.failSince || watch.loading ? 0 : watch.waiting,
    health: { kind: h.kind, level: h.level, label: h.label ?? "", sub: h.sub ?? "", more: h.more ?? "", soft: h.soft ?? "" },
    activity: left && watch.slots.size > 1 ? leftText(left) + " · " + activityText(now) : activityText(now), slow: slowNow(work, now),
    total: a.gen + a.read + a.cached + sumOf(work, (g) => g.gen + g.read + g.cached), connected, wrongKey, noMetrics, log: log.exact,
    crowd: crowd.at && age < CROWD_STAYS ? { need: crowd.need, ctx: crowd.ctx, list: crowd.list.map(({ id, name, no }) => ({ id, name, no })), sizes: crowd.list.map((x) => x.size), agents: crowd.agents, each: limits.each, main: limits.main, at: crowd.at, now: age < 10_000,
      free: hw.now && hw.last?.vramTotal && hw.now.vram !== null ? Math.max(0, hw.last.vramTotal - hw.now.vram) : null } : null,
    hour: hourNow(seen, runningWork(seen)),
  };
  send(live);
  listen(h.kind, h.level, now);
}
/* ── when a run is over ── */
const ear = { since: 0, last: 0, alarm: "", full: null as number | null };
/** The client pauses between requests, so the work counts as finished after a while: at least 15 seconds, more if
 * this client usually takes longer to come back. */
function listen(kind: string, level: string, now: number): void {
  if (env.paused || !env.writer) return;
  const busy = phaseNow() !== "idle", trouble = level === "bad" && !(kind === "off" && now - ear.last > 2 * MINUTE) ? kind : "";
  if (trouble && trouble !== ear.alarm) { send({ type: "sound", tune: "alarm" }); ear.since = 0; }
  if (trouble || !level) ear.alarm = trouble;
  const c = currentTask(now), room = roomOf(c.task, c.ctx);
  if (busy && room && c.task) {
    if (room.share >= 0.9 && ear.full !== c.task.id) { ear.full = c.task.id; send({ type: "sound", tune: "notice" }); }
    if (room.share < 0.75 && ear.full === c.task.id) ear.full = null;              /* compacted */
  }
  if (busy) { ear.since ||= now; ear.last = now; return; }
  if (!ear.since) return;
  const v = mainTask(), usual = v && v.waits.length >= 4 ? median(v.waits)! * 5000 : 0;
  if (now - ear.last < Math.max(15_000, Math.min(90_000, usual))) return;
  if (ear.last - ear.since >= MINUTE && !trouble) {
    const r = lastRun(now), list = r ? rowsIn(r.from, r.to + 500) : [];
    if (list.length) send({ type: "note", note: noteOf("run", r!.from, r!.to, list) });
    send({ type: "sound", tune: "done" });
  }
  ear.since = 0;
}

/* ── what to draw, and when ── */
const due = { frame: 0, /** Not before this moment, only because a request has ended. */ calm: 0, logLast: false };
const sent = { rows: -1, tasks: "", circles: false, requests: "", stats: -1, statsAt: 0, all: -1, events: -1, advice: -1, activity: -1, activityAt: 0, size: 0, hour: 0, day: "", server: "", slots: "", slotsAt: 0 };
/** Nothing is drawn more often than it can be seen: the picture has to move by about a pixel. */
function frameEvery(): number {
  const r = rangeOf(view, Date.now()), calm = phaseNow() === "idle" ? 1000 : 200;
  return !r.live ? 10_000 : Math.max(calm, Math.min(pollEvery(), 1000) - 40, r.to - r.from > 2 * MINUTE ? 480 : 0, Math.min(30_000, (r.to - r.from) / Math.max(200, view.stage) * 1.2));
}
function sendFrame(now: number): void {
  const began = performance.now(), f = buildFrame(view, now);
  send(f, arraysOf(f));
  due.frame = now + frameEvery();
  /* 60 days with 30,000 requests take a tenth of a second and more, and with agents a request ends every other second: at most a fortieth of the time */
  due.calm = now + Math.min(10_000, (performance.now() - began) * 40);
  sent.rows = versions.rows;
}
function sendTables(now: number): void {
  /* a new day: also after a night in which the computer slept */
  const day = dayKey(now);
  if (day !== sent.day) { sent.day = day; sent.stats = sent.activity = -1; sent.statsAt = sent.activityAt = 0; sent.requests = sent.server = ""; }
  const r = rangeOf(view, now), busy = atWork(now), tasks = [versions.tasks, versions.rows, ...busy.own, ...busy.boss, /* what is said of one that repeats itself is over after a while, though nothing happens */ sent.circles && Math.floor(now / MINUTE)].join();
  if (tasks !== sent.tasks) { const table = taskTable(now); sent.tasks = tasks; sent.circles = table.tasks.some((v) => v.state === "circles"); send({ type: "table", table: { name: "tasks", ...table } }); }
  const a = lowerBound(rows, r.from), b = lowerBound(rows, r.to + 1), key = [b - a, a < b && rows[a]!.t, a < b && rows[b - 1]!.t, view.sort.key, view.sort.down, view.only, versions.tasks].join();
  if (key !== sent.requests) { sent.requests = key; send({ type: "table", table: { name: "requests", ...requestTable(view, r) } }); }
  /* how long the days before were at work is known only when all requests are there: first come those of the last day */
  if ((versions.stats !== sent.stats || news.all !== sent.all) && now - sent.statsAt > 3000) { sent.stats = versions.stats; sent.all = news.all; sent.statsAt = now; send({ type: "table", table: { name: "days", days: dayTable() } }); send({ type: "table", table: { name: "settings", rows: settingTable() } }); }
  if (versions.events !== sent.events) { sent.events = versions.events; send({ type: "table", table: { name: "events", ...eventTable(Number(env.store.get(KEYS.seen())) || 0) } }); }
  if (versions.advice !== sent.advice) { sent.advice = versions.advice; send({ type: "table", table: { name: "advice", list: adviceTable() } }); }
  sendHours(now);
  if (now - sent.slotsAt >= 900) { const slots = slotTable(knownUntil(now)), text = JSON.stringify(slots); sent.slotsAt = now; if (text !== sent.slots) { sent.slots = text; send({ type: "table", table: { name: "slots", ...slots } }); } }
  const info = serverInfo(), text = JSON.stringify(info);
  if (text !== sent.server) { sent.server = text; send({ type: "table", table: { name: "server", info } }); }
}
/** The hour that is running, and how long the one before was used, come with every look at the server: there is news in the table only if it is about the time before that, or if an hour has just ended. */
function sendHours(now: number): void {
  const hour = new Date(now).setMinutes(0, 0, 0), over = hour !== sent.hour || sent.activity < 0, past = news.t < hour || news.from - CLIENT_GAP_MS < hour - HOUR;
  sent.hour = hour;
  if (versions.rows === sent.activity || !(over || (past && (now - sent.activityAt > 5000 || Math.abs(rows.length - sent.size) > Math.min(20, sent.size / 10))))) return;
  Object.assign(sent, { activity: versions.rows, activityAt: now, size: rows.length });
  news.t = news.from = Infinity;
  send({ type: "table", table: { name: "activity", activity: activityTable(now) } });
}
/** Four times a second at most: what is due? */
function tick(): void {
  const now = present();
  /* the clock was set back: all that waits for a moment would wait for hours */
  if (now < ticked - 1000) { due.frame = due.calm = slowAt = 0; Object.assign(sent, { statsAt: 0, activityAt: 0, slotsAt: 0 }); hwTable.turnBack(now); liveTable.turnBack(now); }
  ticked = now;
  if (!env.hidden && archive.near && (now >= due.frame || (versions.rows !== sent.rows && now >= due.calm))) sendFrame(now);
  if (!env.hidden && archive.near) sendTables(now);
  if (due.logLast) { due.logLast = false; send({ type: "log", reset: false, lines: [], dropped: [], last: log.last && lineOut(log.last) }); }
  flushStats();
}
let slowAt = 0;
function slowly(now: number): void {
  if (now - slowAt < 5000) return;
  slowAt = now;
  roll(now);
  refreshAdvice(now);
  forgetOldRows(now);
  void saveRecent(now);
}

/* ── the page speaks ── */
function answer(id: number, q: Extract<ToEngine, { type: "ask" }>["question"]): void {
  send({ type: "answer", id, answer: q.about === "request" ? requestDetail(q.t) : q.about === "task" ? taskDetail(q.id, q.width) : q.about === "slot" ? slotDetail(q.id) : spanFacts(q) });
}
/** Everything that is known only from what was deleted. */
function startOver(): void { hwTable.clear(); liveTable.clear(); queueTable.clear(); fillAnew(); forgetTextEnds(); due.frame = 0; }
async function order(o: Order): Promise<void> {
  if (!env.writer && (o.do === "rename" || o.do === "note")) loadStats();
  if (o.do === "rename") { const v = taskById(o.id); if (v) { v.name = o.name; versions.tasks++; saveStats(); } }
  else if (o.do === "note") { const r = stats.runs.find((x) => x.id === o.id); if (r) { r.note = o.note; saveStats(); sent.statsAt = 0; } }
  else if (o.do === "hideAdvice") hideAdvice(o.id);
  else if (o.do === "clearEvents") { clearEvents(); forgetNotes(); }
  else if (o.do === "seenEvents") { keep(KEYS.seen(), String(Date.now())); versions.events++; }
  else if (o.do === "erase") { await erase(); startOver(); keep(KEYS.erased(), String(Date.now())); }
  flushStats(true);
  tick();
}
/** Whether the page wants this tab to count, and whether another one has done so since this one did. */
let counts = false, others = true;
/** Another tab has counted up to now. What has ended until then is read first, while this one only shows it: then the mark of the other one tells what of it is in the totals already. */
async function takeOver(): Promise<void> {
  /* up to its mark they are taken from what it has stored: read from the log they might get another moment, and would be stored a second time */
  const seen = watch.metricsAt;
  takeMark();
  await Promise.race([readLogNow(), new Promise((ok) => { setTimeout(ok, 3000); })]);
  await adoptRows();
  await foundRows(seen);
  const totals = await copyOfTotals();
  if (!counts || env.writer) return;
  env.writer = true;
  loadStats();
  restoreTotals(totals);
  loadEvents();
  takeMark();
  goOn();
}
/** This tab counts, from now on or again: with what it has only shown so far. */
function goOn(): void {
  others = false;
  onLog.read();
  if (Date.now() - untoldAt < 10_000) tellMissed(untold);
  untold = [];
}
export function receive(m: ToEngine): void {
  if (m.type === "start") { start(m).catch((e: unknown) => { console.error(e); send({ type: "failed", text: "The page could not start: " + String(e) }); }); return; }
  if (m.type === "view") {
    if (m.view.log && !view.log) sendLog();
    const sensors = m.view.sensors && !view.sensors;
    view = m.view;
    due.frame = 0;
    if (sensors) sendHardware();
    if (archive.near) tick();
  } else if (m.type === "set") {
    if (m.poll) { noteSpacing(Date.now()); env.params.poll = m.poll; }
    if (m.paused !== undefined) {
      if (m.paused) wasPaused = true;
      env.paused = m.paused;
      noteAnswer();
      sendLive(present());
      /* without a log: what another tab has counted meanwhile is not counted once more */
      if ((recall<{ t: number }>(KEYS.counters())?.t ?? 0) > watch.metricsAt) forgetCounters();
    }
    if (m.hidden !== undefined) { env.hidden = m.hidden; if (!m.hidden) { due.frame = 0; tick(); } }
    if (m.writer !== undefined) {
      counts = m.writer;
      if (!counts) env.writer = false; else if (!env.writer) { if (others) void takeOver(); else { env.writer = true; goOn(); } }
    }
  } else if (m.type === "store") {
    if (m.value === null) env.store.delete(m.key); else env.store.set(m.key, m.value);
    if (m.key === KEYS.mark() || m.key === KEYS.counters()) others = true;
    if (m.key === KEYS.stats()) { if (env.writer) takeNames(); else { others = true; loadStats(); void adoptRows(); } }
    if (m.key === KEYS.erased()) { forgetHistory(); startOver(); tick(); }
    if (m.key === KEYS.events()) { loadEvents(); if (!events.length) forgetNotes(); }
    if (m.key === KEYS.seen()) versions.events++;
  } else if (m.type === "ask") answer(m.id, m.question);
  else if (m.type === "order") void order(m.order);
  else if (m.type === "flush") { flushStats(); void saveRecent(Date.now(), true); }
}
async function start(m: Extract<ToEngine, { type: "start" }>): Promise<void> {
  Object.assign(env, { params: m.params, writer: m.writer, hidden: m.hidden, store: new Map(m.store) });
  others = !m.writer;
  view = m.view;
  loadStats();
  loadEvents();
  await loadRecent(Date.now());
  noteSpacing(Date.now());
  const history = loadArchive(tick), first = readLog(), info = askInfo();
  /* what the server does is shown at once; what has ended is counted as soon as all that is stored is known */
  void info.then(() => (resting() ? undefined : askSlots())).then(() => { if (!watch.metricsAt) sendLive(Date.now()); });
  loop(pollEvery, async () => {
    /* the first look at the log decides how requests are counted, and only its settings tell whether the model is asleep */
    if (!watch.metricsAt) await Promise.race([Promise.all([history, first, Promise.race([info, new Promise((ok) => setTimeout(ok, 2500))])]), new Promise((ok) => setTimeout(ok, 15_000))]);
    let slots = resting() ? null : askSlots();
    const [ok] = await Promise.all([askMetrics((busy) => (slots ??= slotsAfter(busy))), slots]);
    /* those that were asked for only after /metrics had answered */
    await slots;
    const now = Date.now();
    if (ok && !adapters && (watch.slots.size || !maySleep())) void askAdapters();
    slowly(now);
    /* right after the picture, so that the page shows both at once. Whatever goes wrong with it, what happens now is told */
    try { tick(); } catch (e) { console.error(e); }
    sendLive(present());
    return ok;
  });
  if (hasMonitor()) loop(pollEvery, async () => { if (await pollHardware()) afterReading(Date.now()); sendHardware(); });
  loop(() => 5000, readLog);
  setTimeout(() => { loop(() => 20_000, askInfo); }, 20_000);
  await history;
  onLog.read();
  tick();
}
/** For tests and for a look with the developer tools: the state of the engine. */
export const inside = { bump, env, watch, log, rows, stats: () => stats, events: () => events, hw, hwTable, liveTable, records, archive, crowd, advice, speedOf, speedBetween, genSeconds, isSummary, lastEvent, recall, DAY, buildFrame: () => buildFrame(view, Date.now()), taskTable: () => taskTable(Date.now()), view: () => view };
