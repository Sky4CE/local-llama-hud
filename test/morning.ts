import { readFileSync } from "node:fs";
import { vi } from "vitest";

/* The bare numbers of a real day, and an engine that has read them as lines of the server's log. The morning: a chat of 9 requests; then one that starts
 * three agents, all of which are summed up on the way; hours later a chat of 22, the end of which goes on in another slot. And four small ones: titles.
 * The evening: a chat that goes on after hours and starts three agents; these are summed up twenty times while they are at work, and the chat waits for them for 27 minutes. */
export interface Job { slot: number; task: number; at: number; done: number; read: number; readMs: number; gen: number; genMs: number; ctx: number; sim: number; keep: number; /** Of the evening: whose it was. */ who: string }
const read = (name: string): Job[] => readFileSync(new URL("./data/" + name, import.meta.url), "utf8").trim().split("\n").slice(1).map((l) => { const p = l.split(" "), [slot, task, at, done, read, readMs, gen, genMs, ctx, sim, keep] = p.map(Number) as number[]; return { slot, task, at, done, read, readMs, gen, genMs, ctx, sim, keep, who: p[11] ?? "" } as Job; });
export const JOBS = read("requests.txt"), EVENING = read("evening.txt");
export const cached = (j: Job): number => Math.max(0, j.ctx - Math.max(0, j.gen - 1) - j.read); const stamp = (ms: number): string => `${Math.floor(ms / 60_000)}.${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}.000`;
const linesOf = (jobs: Job[]): [number, string][] => jobs.flatMap((j): [number, string][] => { const id = `id  ${j.slot} | task ${j.task} | `; return [
  [j.at, `I slot       select: id  ${j.slot} | task -1 | ` + (j.sim ? `selected slot by LCP similarity, f_sim_best = ${j.sim} (> 0.100 thold), f_keep = ${j.keep}` : `selected slot by LRU, n_tokens = ${j.keep}`)], [j.at, `I slot launch_slot_: ${id}processing task, is_child = 0`],
  [j.done, `I slot print_timing: ${id}prompt eval time = ${j.readMs} ms / ${j.read} tokens`], [j.done, `I slot print_timing: ${id}eval time = ${j.genMs} ms / ${j.gen} tokens`], [j.done, `I slot      release: ${id}stop processing: n_tokens = ${j.ctx}, truncated = 0`]]; }).map((l, i) => [l, i] as const).sort(([a, i], [b, k]) => a[0] - b[0] || i - k).map(([l]) => l);
/** An engine that knows nothing yet. */
export async function engine(live: boolean, jobs = JOBS) {
  vi.resetModules();
  const [{ env }, { archive }, file, { follow }, { takeLogged }, { rows }, { taskTable }, { buildFrame }] = await Promise.all([import("../src/engine/env.ts"), import("../src/engine/archive.ts"), import("../src/engine/logfile.ts"), import("../src/engine/logfollow.ts"), import("../src/engine/count.ts"), import("../src/engine/rows.ts"), import("../src/engine/tables.ts"), import("../src/engine/view.ts")]);
  env.writer = true;
  archive.near = archive.ready = true;
  const { log } = file, run = file.blankRun("a"), start = Date.now() - Math.max(...jobs.map((j) => j.done)) - 60_000;
  Object.assign(run, { unified: true, nCtx: 512_000, start, ready: true });
  Object.assign(log, { run, exact: true });
  log.runs.push(run);
  /* all at once, as when the page is opened, or one after the other, as while it is open */
  linesOf(jobs).forEach(([at, text], i) => { if (follow(run, file.parseLine(stamp(at) + " " + text, i + 1, run), log.queue) && live) takeLogged(); });
  takeLogged();
  return { rows, start, tasks: taskTable(Date.now()), buildFrame };
}

