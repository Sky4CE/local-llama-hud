/* The requests that are running now: what the slots show, put together with what the log knows about them. */
import { num } from "../shared/base.ts";
import { phaseNow, slotsFresh, watch } from "./live.ts";
import { log } from "./logfile.ts";
import { partsBetween, rowOfTask, type Part } from "./rows.ts";
import type { LogRequest, LogRun } from "./types.ts";

export interface Running {
  slot: number; task: number; from: number; to: number; parts: Part[]; gen: number; read: number; gen0: number; read0: number; cached: number; ctx: number;
  after: number | null; again: boolean; open: LogRequest | null; run: LogRun | null; size: number | null; most: number; held: boolean;
}
/** What was seen of them the last time: one may have left its slot before the log has been read that far. */
const seen = new Map<number, Running>();
let memo: { key: string; list: Running[] } = { key: "", list: [] };

export function runningWork(now: number): Running[] {
  const key = watch.slotsAt + "/" + now + "/" + log.looked;
  if (memo.key === key) return memo.list;
  /* the slots and the log are asked one after the other: the log may already know that one has ended */
  const run = log.exact ? log.run : null, ended = (task: number) => !!run && !!rowOfTask(run.id, task), out: Running[] = [];
  if (slotsFresh(now) && phaseNow() !== "idle") for (const [slot, s] of watch.slots) {
    if (ended(s.task)) continue;
    const r = run && run.start !== null ? run.open[s.task] ?? null : null, from = r ? Math.min(now, run!.start! + r.at) : s.since;
    const holds = r ? r.holds.map((h) => [run!.start! + h.from, h.to === undefined ? now : run!.start! + h.to] as const) : [];
    /* its line "n_gen = 1546, tg = 53.65 t/s" counts from the first token */
    const told = r?.said && r.said.tps > 0 ? Math.max(from, run!.start! + r.said.at - r.said.gen / r.said.tps * 1000) : Infinity, early = told < (s.genAt ?? now) - 1500, turn = early ? told : s.genAt ?? now, held = holds.reduce((a, [p, q]) => a + Math.max(0, Math.min(q, turn) - p), 0);
    out.push({ slot, task: s.task, from, to: now, parts: partsBetween(from, now, turn - from - held, holds), gen: s.gen, read: s.read, gen0: early ? 0 : s.gen0, /* where the log tells the beginning, all that was read belongs to the time since then */ read0: r ? 0 : s.read0, cached: s.cached, ctx: s.ctx,
      after: r?.after ?? null, again: num(r?.pick?.keep, 0) > 0.5, open: r, run,
      /* of a prompt that is still being read the log tells the share: its size, rather too big than too small */
      size: s.size || (s.gen > 0 ? null : r?.share && r.share[1] >= 0.15 ? Math.round((s.cached + r.share[0]) / (r.share[1] - 0.005)) : null), most: s.most, held: s.held });
  }
  if (run) {
    for (const g of out) seen.set(g.task, g);
    for (const [task, g] of seen) {
      if (out.includes(g)) continue;
      if (now - g.to > 3000 || ended(task) || out.some((q) => q.task === task)) seen.delete(task); else out.push(g);
    }
  }
  memo = { key, list: out };
  return out;
}
/** What it has done per second so far, since it was first seen: [[from, to, speed]]. The first look comes a moment
 * after the start, so all of its tokens by the time since then would be too much. */
export function speedSoFar(g: Running, kind: "gen" | "read"): [number, number, number][] {
  const own = g.parts.filter((p) => p.kind === kind), ms = own.reduce((a, p) => a + Math.max(0, Math.min(p.to, watch.slotsAt) - p.from), 0), done = kind === "gen" ? g.gen - g.gen0 : g.read - g.read0;
  return ms >= 500 && done > 0 ? own.map((p) => [p.from, p.to, done / ms * 1000]) : [];
}
