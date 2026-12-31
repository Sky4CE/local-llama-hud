/* Why a request was slow, and how fast the machine usually is. */
import { DAY, median, MINUTE, sumOf } from "../shared/base.ts";
import { digits, fmtRate, whole } from "../shared/format.ts";
import { hasMonitor } from "./env.ts";
import { valuesIn } from "./hardware.ts";
import { watch } from "./live.ts";
import { alone, rowsDuring, rowsIn, startOf, stepRate, stepsOf } from "./rows.ts";
import { currentRunId } from "./stats.ts";
import type { Row, Sensors, Slow } from "./types.ts";

/* ── the usual pace ──
 * The time of one step grows with the context along a straight line. Fitted to requests of the same settings it
 * tells how long a step usually takes at a given context size. */
export interface Fit { at: (ctx: number) => number; noise: number }
export function fitSteps(list: Row[]): Fit | null {
  const p = list.filter((x) => alone(x) && x.ctx && x.gen >= 50 && stepRate(x)).map((x) => ({ c: x.ctx!, s: 1 / stepRate(x)! }));
  if (p.length < 40) return null;
  const n = p.length, mc = sumOf(p, (x) => x.c) / n, ms = sumOf(p, (x) => x.s) / n, spread = sumOf(p, (x) => (x.c - mc) ** 2), slope = spread > 0 ? sumOf(p, (x) => (x.c - mc) * (x.s - ms)) / spread : 0;
  const line = (ctx: number) => Math.max(ms * 0.2, ms + slope * (ctx - mc));
  /* outliers (another program, parallel requests) pull the line, so it is set by the middle */
  const usual = median(p.map((x) => x.s / line(x.c)))!, noise = median(p.map((x) => Math.abs(x.s / line(x.c) / usual - 1)))!;
  return { at: (ctx) => line(ctx) * usual, noise };
}
let pace: { t: number; run: number | null; fit: Fit | null } = { t: 0, run: null, fit: null };
/** 1 = as fast as usual with these settings, 0.9 = a tenth slower; null = not known yet */
export function paceOf(list: Row[]): number | null {
  const now = Date.now(), run = currentRunId();
  if (now - pace.t > MINUTE || pace.run !== run) pace = { t: now, run, fit: fitSteps(rowsIn(now - 14 * DAY, now).filter((x) => x.run === run)) };
  if (!pace.fit || pace.fit.noise > 0.08) return null;
  let usual = 0, real = 0;
  for (const x of list) if (x.run === run && alone(x) && x.ctx && x.gen >= 50 && stepsOf(x)) { usual += stepsOf(x)! * pace.fit.at(x.ctx); real += x.gen / x.tps; }
  return real > 0 ? usual / real : null;
}

/* ── one that was slow ── */
/** GPU load at times when the model had nothing to do: somebody else's. */
export function otherLoad(until: number): number | null {
  const near = rowsDuring(until - 70_000, until), quiet = (t: number) => !(t > watch.workedFrom - 1500 && t < watch.workedAt + 5000) && !near.some((x) => t > startOf(x) - 1500 && t < x.t + 5000), v: number[] = [];
  /* sensors lag behind, so the seconds after a request do not count */
  for (let t = until - 60_000; t < until; t += 1000) if (quiet(t)) v.push(...valuesIn("hw_gpu_load", t, t + 999));
  return v.length < 3 ? null : sumOf(v, (x) => x) / v.length;
}
const BELOW = 0.7;
export interface Candidate extends Pick<Row, "gen" | "draft" | "acc" | "steps"> { ctx: number | null; run: number | null; tps: number; t: number; from: number; hw: Sensors | null; many: number }
/** What it usually is and why it was less, or null if the speed is normal. */
export function whySlow(x: Candidate): Slow | null {
  /* earlier requests with the same settings and a similar context size */
  const far = (p: Row) => Math.abs(Math.log(p.ctx! / x.ctx!)), before = rowsIn(x.t - DAY, x.t - 1);
  const peers = x.ctx ? before.filter((p) => p.run === x.run && alone(p) && p.ctx && p.gen >= 50 && far(p) < 0.47).sort((a, b) => far(a) - far(b)).slice(0, 20) : [];
  const usual = peers.length >= 5 ? median(peers.map((p) => p.tps)) : null;
  if (!usual || x.tps >= usual * BELOW) return null;
  /* fewer guessed tokens per step, but as many steps as ever: the text, not the machine */
  const steps = x.gen ? stepsOf(x) : null, rate = median(peers.map(stepRate)), per = median(peers.map((p) => { const n = stepsOf(p); return n && p.gen / n; }));
  if (steps && rate && per && x.gen / steps < per * 0.85 && steps / (x.gen / x.tps) > rate * 0.9) {
    return { usual: Math.round(usual), why: `the text is harder to guess (${(x.gen / steps).toFixed(1)} instead of ${per.toFixed(1)} tokens per step)` };
  }
  /* what the sensors show when all is well: requests that were not slow themselves */
  const well = before.filter((p) => p.hw && !p.slow), same = well.filter((p) => p.run === x.run), h = x.hw;
  const was = (k: "shared" | "clock") => median((same.length ? same : well).slice(-50).map((p) => p.hw![k]));
  const why: string[] = [], shared = was("shared"), clock = was("clock");
  if (h && h.shared !== null && shared !== null && h.shared - shared > 0.5) why.push(`${(h.shared - shared).toFixed(1)} GB of GPU memory spilled into RAM`);
  if (x.many > 1) why.push(x.many + " requests at the same time");
  const other = otherLoad(x.from);
  if (other !== null && other >= 25) why.push(`another program uses the GPU (${Math.round(other)}%)`);
  if (h?.clock && clock && h.clock < clock * 0.9) why.push(h.temp !== null && h.temp >= 80 ? `GPU slowed down by heat (${h.temp} °C, ${whole(h.clock)} instead of ${whole(clock)} MHz)` : `GPU clock is lower (${whole(h.clock)} instead of ${whole(clock)} MHz)`);
  const draft = median(peers.map((p) => p.draft));
  if (x.draft !== null && x.draft !== undefined && draft !== null && x.draft < draft - 15) why.push(`fewer guessed tokens fit (${Math.round(x.draft)}% instead of ${Math.round(draft)}%)`);
  return { usual: Math.round(usual), why: why.slice(0, 2).join("; ") };
}
export function slowText(tps: number, s: Slow): string {
  /* reasons that were read from the sensors all name the GPU */
  const why = hasMonitor() ? s.why : s.why.split("; ").filter((x) => !x.includes("GPU")).join("; ");
  return `${fmtRate(tps)} instead of ~${digits(s.usual)} tok/s` + (why ? ": " + why : ", cause not visible here");
}
