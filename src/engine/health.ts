/* Tells real work from a request that hangs, and says why nothing is happening or what is about to go wrong.
 * Three signs are combined: does the server answer, do the token counts in /slots grow, and is the GPU busy
 * (hardware sensors, if there are any). */
import { HOUR, median, MINUTE, SECOND } from "../shared/base.ts";
import { age, clock, duration, share, whole } from "../shared/format.ts";
import { usualLength } from "./count.ts";
import { crowd } from "./crowd.ts";
import { env } from "./env.ts";
import { trackEvent } from "./events.ts";
import { recentAverage } from "./hardware.ts";
import { isAlive, phaseNow, slotsFresh, speedNow, watch } from "./live.ts";
import { stats, taskById } from "./stats.ts";
import { isShortTask, lastTask, mainTask, roomOf, type Room } from "./talks.ts";
import { otherLoad } from "./slow.ts";
import type { Level, Task } from "./types.ts";
import { whoRuns } from "./who.ts";
import { runningWork } from "./work.ts";

const STUCK_IDLE = 20 * SECOND, STUCK_NO_SENSOR = 60 * SECOND, STUCK_BUSY = 180 * SECOND, QUIET = 30 * SECOND, NO_ANSWER = 8 * SECOND, REFUSED = 4 * SECOND;
export interface Health {
  kind: string; level: Level | "";
  /** Shown instead of what the server does. */
  label?: string; sub?: string;
  /** A sentence for the banner. */
  more?: string;
  /** Something to look at while the work goes on. */
  soft?: string;
  at?: number;
}
const FINE: Health = { kind: "ok", level: "" };

export function healthNow(now: number): Health {
  if (env.paused) return FINE;
  const gpu = recentAverage("hw_gpu_load", 10_000, now);
  /* a model being loaded keeps the disk or the PCIe bus busy, not the GPU */
  const loading = (recentAverage("hw_disk_read", 10_000, now) ?? 0) > 50 || (recentAverage("hw_pcie", 10_000, now) ?? 0) > 1000;
  const gpuText = gpu === null ? "" : ", GPU " + (gpu < 10 ? "idle" : Math.round(gpu) + "%"), running = [...watch.slots.values()];
  if (watch.fails >= 2 && now - watch.failSince >= (watch.refused ? REFUSED : NO_ANSWER)) {
    const quiet = "no answer for " + age(now - watch.failSince), since = clock(watch.failSince), sub = "no answer since " + since;
    if (!watch.refused && gpu !== null && (gpu >= 10 || loading)) return { kind: "silent", level: "warn", label: loading && gpu < 10 ? "Loading model" : "Busy", sub: quiet + gpuText };
    /* so long a batch of a prompt may take: longer than that it is no answer either that it is there */
    const reads = running.some((s) => !s.gen);
    if (isAlive(now) && now - watch.failSince < 3 * MINUTE && (gpu === null || reads)) return { kind: "silent", level: "", label: "Busy", sub: (reads ? "reads a long prompt, " : "") + quiet };
    if (!watch.refused && (gpu !== null || isAlive(now))) {
      if (running.length) return { kind: "stuck", at: watch.failSince, level: "bad", label: "Looks stuck", sub: quiet + gpuText, more: stuck(quiet) };
      return { kind: "off", level: "bad", label: "Not answering", sub, more: `llama-server has accepted connections but not answered since ${since}, ${gpu === null ? "though it is there" : "and the GPU is idle"}: it probably hangs. Restart it if this does not pass.` };
    }
    return gpu !== null ? { kind: "off", level: "bad", label: "Server is off", sub, more: `llama-server has not answered since ${since}, but the computer is on: the server was closed, crashed or is restarting.` }
      : { kind: "off", level: "bad", label: "No connection", sub, more: `No answer since ${since}: the computer is off, asleep or not reachable over the network.` };
  }
  if (watch.loading) return { kind: "loading", level: "warn", label: "Loading model", sub: "for " + age(now - watch.loading) };
  const busy = running.length > 0 || (watch.metrics?.["llamacpp:requests_processing"] ?? 0) > 0;
  if (!running.length) return taskState(now, busy) ?? FINE;
  if (now - watch.slotsAt > 15_000) return FINE;
  const still = watch.slotsAt - Math.max(...running.map((s) => s.movedAt)), quiet = "no new tokens for " + age(still);
  if (still >= (gpu === null ? STUCK_NO_SENSOR : gpu < 10 && !loading ? STUCK_IDLE : STUCK_BUSY)) return { kind: "stuck", at: watch.slotsAt - still, level: "bad", label: "Looks stuck", sub: quiet + gpuText, more: stuck(quiet + gpuText) };
  if (still >= QUIET) return { kind: "quiet", level: "warn", label: "No new tokens", sub: quiet + gpuText };
  const longest = Math.max(...running.map((s) => s.gen)), usual = usualLength();
  if (longest > (usual ? Math.max(6000, usual * 3) : 20_000)) {
    return { kind: "long", level: "warn", label: "Long answer", sub: whole(longest) + " tokens" + (usual ? ", usually up to " + whole(usual) : "") };
  }
  return taskState(now, true) ?? FINE;
}
const stuck = (what: string): string => `The model looks stuck: ${what}. Cancel the request in the client; if that does not help, restart llama-server.`;

const filling = (room: Room): Health => ({ kind: "filling", level: "", soft: "ctx " + share(room.share * 100), more: `The context of the current task is ${share(room.share * 100)} full${room.left === null ? "" : ", " + requestsLeft(room.left)}. Compact the conversation or start a new session before it stops.` });
/** Why nothing is happening, or what is about to go wrong. Null = nothing to say. */
function taskState(now: number, running: boolean): Health | null {
  /* a chat that was begun after a refusal is what the user has made of it */
  const v = mainTask(), refused = stats.tasks.filter((q) => q.refused && now - q.refused.t < HOUR && (!v || v === q || v.start < q.refused.t) && !((taskById(q.boss)?.last ?? 0) > q.refused.t)).sort((a, b) => b.refused!.t - a.refused!.t)[0], stopped = refused && roomOf(refused), full = !!stopped && stopped.share >= 0.6;
  const fullText = full ? `The server refused a request at ${clock(refused.refused!.t)}: the conversation no longer fits into the context (it had ${whole(stopped.used)} of ${whole(refused.nCtx)} tokens before). The client has probably stopped. Compact the conversation or start a new session.` : "";
  if (running) {
    if (now - crowd.at < 10_000) return { kind: "crowd", level: "", soft: "context full" };
    /* another client goes on working, but one has stopped */
    if (full) return { kind: "other", level: "", soft: "context full", more: fullText };
    const c = currentTask(now), room = roomOf(c.task, c.ctx);
    return room && room.share >= 0.9 ? filling(room) : null;
  }
  if (refused) {
    const ago = age(now - refused.refused!.t);
    /* the pause of another client is no reason for an alarm either */
    if (full) return stats.tasks.some((q) => !isShortTask(q) && q.last > refused.refused!.t) ? { kind: "other", level: "", soft: "context full", more: fullText } : { kind: "full", level: "bad", label: "Context full", sub: `request refused ${ago} ago`, more: fullText };
    if (v && refused.refused!.t > v.last) return { kind: "refused", level: "warn", label: "Request refused", sub: ago + " ago", more: `A request at ${clock(refused.refused!.t)} ended without an answer: it was refused by the server or cancelled before it started.` };
  }
  const room = roomOf(v), quiet = v ? now - lastTask()!.last : 0;
  if (!v || !room || quiet > HOUR) return null;
  if (room.used >= v.nCtx! - 8) return { kind: "full", level: "bad", label: "Context full", sub: `answer cut off ${age(quiet)} ago`, more: `The answer at ${clock(v.last)} was cut off: it reached the end of the context (${whole(v.nCtx)} tokens). Compact the conversation or start a new session.` };
  /* between two requests it stays as it is: a banner that comes and goes moves the whole page */
  if (room.share >= 0.9 && quiet <= MINUTE) return filling(room);
  if (room.share >= 0.9) {
    const p = share(room.share * 100);
    return { kind: "nearly", level: "warn", label: `Idle, context ${p} full`, sub: "no requests for " + age(quiet), more: `No requests for ${age(quiet)}, and the last conversation filled ${p} of the context. If the client is not done, its next request may not fit: compact the conversation or start a new session.` };
  }
  return null;
}
export const requestsLeft = (n: number | null): string => (n === null ? "" : n < 1 ? "no room for another request" : `~${n} request${n === 1 ? "" : "s"} left`);

/** The task a running request belongs to, or the last one. */
export function currentTask(now: number): { task: Task | null; ctx: number; nCtx: number; running: boolean } {
  const run = [...watch.slots.values()].sort((a, b) => b.ctx - a.ctx)[0], main = mainTask();
  if (!run || !slotsFresh(now) || (run.ctx < 4000 && main && main.ctx > run.ctx * 4 && now - main.last < 10 * MINUTE)) return { task: main, ctx: 0, nCtx: main?.nCtx ?? watch.nCtx, running: false };
  const work = runningWork(now), g = work.find((q) => q.task === run.task), who = g && whoRuns(work, now).get(g), task = who && typeof who.id === "number" ? taskById(who.id) ?? null : null;
  return { task, ctx: task ? Math.max(run.ctx, task.prompt) : run.ctx, nCtx: run.nCtx, running: true };
}

/** How much of a long prompt is still to be read. The server tells only what it has read, not how long the
 * prompt is; the log tells the share now and then. Else: a conversation that is read again was at least as
 * long before. */
export function readingLeft(now: number): { share: number; left: number } | null {
  const work = runningWork(now).filter((g) => !g.gen && !g.held && g.read > 0), g = work.sort((a, b) => b.read - a.read)[0];
  if (!g || work.length > 1 || !slotsFresh(now)) return null;
  const done = g.cached + g.read, rate = speedNow[1]?.v ?? g.read / Math.max(1, (now - g.from) / 1000);
  let total = g.size ?? 0;
  if (!total) {
    /* it goes on from a text that is known: then it is no other conversation */
    const own = whoRuns(runningWork(now), now).get(g);
    if (own && (typeof own.id === "number" || own.sum)) return null;
    const near = stats.tasks.filter((v) => now - v.last < 6 * HOUR && !isShortTask(v) && v.ctx > done).sort((a, b) => b.last - a.last);
    /* a new conversation also starts with reading: wait until this one is longer than those are at first */
    const first = median(stats.tasks.filter((v) => v.n > 1).map((v) => v.first)) ?? 0;
    if (!near.length || done < Math.max(8000, first * 1.3)) return null;
    /* The last conversation would have been found in the cache, so it is rather the one before it, unless that
     * was long ago or the server has been restarted since. */
    const last = mainTask(), other = near.find((v) => v !== last && now - v.last < 30 * MINUTE), v = other && last && near[0] === last && watch.freshAt < last.last ? other : near[0]!;
    /* it has grown by what the client usually adds */
    total = v.ctx + Math.max(0, (median(v.grow) ?? 0) - (median(v.gens) ?? 0));
  }
  if (total <= done || (total - g.cached) / Math.max(1, rate) < 6) return null;     /* over in a moment */
  return { share: done / total, left: rate > 0 ? (total - done) / rate : 0 };
}
export const leftText = (l: { share: number; left: number }): string => `~${Math.min(99, Math.round(l.share * 100))}%, ${l.left < 1.5 ? "a moment" : "~" + (l.left < 60 ? Math.round(l.left) + "s" : age(l.left * 1000))} left`;

/** A line about what the server does. */
export function activityText(now: number): string {
  /* without an answer, such as without the key, nobody knows whose the load is */
  if ((!watch.metricsAt && !watch.slotsAt) || watch.failSince) return "";
  const run = [...watch.slots.values()], phase = phaseNow();
  if (run.length && slotsFresh(now) && phase !== "idle") {
    if (run.length > 1) return `${run.length} of ${watch.count || run.length} slots`;
    const x = run[0]!, left = readingLeft(now), n = x.gen > 0 ? whole(x.gen) + " tokens" : whole(x.read) + " tokens read";
    return (left ? leftText(left) + " · " : "") + n + " in " + age(now - (runningWork(now).find((g) => g.task === x.task)?.from ?? x.since));
  }
  const other = otherLoad(now);
  if (other !== null && other >= 25) return `GPU ${Math.round(other)}% busy with something else`;
  /* "last request 4m ago, client usually returns in 2s" */
  const v = mainTask(), last = v ? lastTask()!.last : 0, usual = v && v.waits.length >= 4 ? median(v.waits)! : null, quiet = (now - last) / 1000;
  if (!v || quiet < 15) return "";
  return `last request ${age(now - last)} ago` + (usual !== null && quiet > Math.max(20, usual * 5) && quiet < 3600 ? `, client usually returns in ${duration(usual)}` : "");
}
/** What the engine noticed about the server itself. */
export function noteHealth(h: Health, now: number): void {
  trackEvent("stuck", h.kind === "stuck" ? { t: h.at ?? now, level: "bad", label: h.label! } : null, now);
  /* a short break, such as after waking up the computer, is not worth a line */
  trackEvent("off", h.kind === "off" && now - watch.failSince >= 20_000 ? { t: watch.failSince, level: h.label === "Not answering" ? "bad" : "warn", label: h.label! } : null, now);
}
