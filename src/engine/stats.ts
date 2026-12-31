/* Totals by day, by hour and by server settings, and the conversations. Kept by the page in localStorage,
 * one text per server; with several tabs open only one of them counts. */
import { dayKey, hourKey } from "../shared/format.ts";
import { bump, env, keep, KEYS, recall } from "./env.ts";
import { isPrivate } from "./options.ts";
import type { DayTotals, SettingsRow, Stats, Task } from "./types.ts";

const DAYS = 90, HOURS = 24 * 8, SETTINGS = 30, TASKS = 160;
const blank = (): Stats => ({ days: {}, runs: [], tasks: [], hours: {}, away: [], all: { since: dayKey(Date.now()), n: 0, gen: 0, read: 0, cached: 0 } });
export let stats: Stats = blank();
/** Many requests at once: saved together at the end. */
export const batch = { on: false };
let changed = false;

export function loadStats(): void {
  const d = recall<Partial<Stats>>(KEYS.stats());
  changed = false;
  if (!d?.days || !Array.isArray(d.runs)) return;
  const keys = Object.keys(d.days).sort(), sum = (k: "n" | "gen" | "read" | "cached") => keys.reduce((a, q) => a + (d.days![q]![k] || 0), 0);
  stats = Object.assign<Stats, Partial<Stats>, Partial<Stats>>(blank(), d, d.all ? {} : { all: { since: keys[0] ?? dayKey(Date.now()), n: sum("n"), gen: sum("gen"), read: sum("read"), cached: sum("cached") } });
  /* a key that was written as --api_key was once taken for a setting like any other */
  for (const r of stats.runs) for (const k in r.cfg.args) if (isPrivate(k)) delete r.cfg.args[k];
  bump("stats");
  bump("tasks");
}
export function saveStats(): void { changed = true; bump("stats"); }
/** Names and notes can be given in any tab. The one that counts takes them over from there. */
export function takeNames(): void {
  const d = recall<Partial<Stats>>(KEYS.stats());
  let any = false;
  for (const v of d?.tasks ?? []) { const own = stats.tasks.find((q) => q.id === v.id); if (own && own.name !== v.name) { own.name = v.name; any = true; } }
  for (const r of d?.runs ?? []) { const own = stats.runs.find((q) => q.id === r.id); if (own && own.note !== r.note) { own.note = r.note; any = true; } }
  if (any) { bump("tasks"); saveStats(); }
}
/** `always` = also from a tab that does not count: the user has changed something there. */
export function flushStats(always = false): void {
  /* what a tab knows that does not count for a moment, as in a pause, is written down when it does again */
  if (!changed || batch.on || (!env.writer && !always)) return;
  changed = false;
  const days = Object.keys(stats.days).sort();
  while (days.length > DAYS) delete stats.days[days.shift()!];
  while (stats.runs.length > SETTINGS) stats.runs.shift();
  keep(KEYS.stats(), stats);
}
export const dayOf = (ms: number): DayTotals => (stats.days[dayKey(ms)] ??= { n: 0, gen: 0, genSec: 0, read: 0, readSec: 0, cached: 0, lostSec: 0, wh: 0 });
/** generated, read, cached, seconds of the model, seconds of the client in between */
export function addHour(ms: number, values: readonly number[]): void {
  const h = (stats.hours[hourKey(ms)] ??= [0, 0, 0, 0, 0]);
  values.forEach((v, i) => { h[i] = +(h[i]! + v).toFixed(1); });
  const keys = Object.keys(stats.hours);
  if (keys.length > HOURS) for (const k of keys.sort().slice(0, keys.length - HOURS)) delete stats.hours[k];
}
export function addTask(v: Task): void {
  stats.tasks.push(v);
  while (stats.tasks.length > TASKS) stats.tasks.shift();
}
export const taskById = (id: number | null | undefined): Task | undefined => (id ? stats.tasks.find((v) => v.id === id) : undefined);
export const currentSettings = (): SettingsRow | null => stats.runs[stats.runs.length - 1] ?? null;
export const currentRunId = (): number | null => currentSettings()?.id ?? null;
