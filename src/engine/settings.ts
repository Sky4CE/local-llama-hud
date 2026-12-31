/* The settings the server was started with, compared by their speed: a new row after a restart or a change. */
import { HOUR } from "../shared/base.ts";
import { short } from "../shared/format.ts";
import { env } from "./env.ts";
import { lastEvent, saveEvents } from "./events.ts";
import { watch } from "./live.ts";
import { log } from "./logfile.ts";
import { fileName, optionLabel } from "./options.ts";
import { alone, genSeconds, stepsOf } from "./rows.ts";
import { stats } from "./stats.ts";
import type { LogRun, Row, Settings, SettingsRow } from "./types.ts";

export interface Props { model_alias?: string; model_path?: string; total_slots?: number; build_info?: string; is_sleeping?: boolean; default_generation_settings?: { n_ctx?: number }; chat_template?: string; modalities?: Record<string, boolean> }
export interface Model { id: string; meta?: { n_params?: number; size?: number; n_ctx_train?: number } }
export const server = { props: null as Props | null, models: [] as Model[], lora: [] as { id: number; path: string; scale: number }[] };

function settingsNow(x: Row | null): Settings {
  const p = server.props ?? {};
  return { model: fileName(server.models[0]?.id || p.model_alias || p.model_path || "") || null, ctx: x?.nCtx || watch.nCtx || null, slots: p.total_slots || watch.count || null,
    spec: (x?.params?.["speculative.types"] as string | undefined) || null, build: p.build_info || null };
}
const NAMES = { model: "model", ctx: "context", slots: "slots", spec: "draft", build: "build" } as const;
const optionText = (k: string, v: string): string => (k === "ctx-size" && Number(v) ? short(Number(v)) : fileName(v));
/** What is different, in words. With both start files at hand every option counts, else what the server tells. */
export function settingChanges(a: Settings, b: Settings): string[] {
  const x = a.args, y = b.args, out: string[] = [];
  if (x && y) for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (x[k] === y[k]) continue;
    const name = optionLabel(k), text = (v: string) => (v === "on" ? "" : " " + optionText(k, v));
    out.push(x[k] === undefined ? "+ " + name + text(y[k]!) : y[k] === undefined ? "− " + name + text(x[k]) : `${name} ${optionText(k, x[k])} → ${optionText(k, y[k])}`);
  }
  for (const k of x && y ? ["build"] as const : Object.keys(NAMES) as (keyof typeof NAMES)[]) {
    const text = (v: string | number) => (k === "ctx" ? short(Number(v)) : String(v));
    if (a[k] && b[k] && String(a[k]) !== String(b[k])) out.push(`${NAMES[k]} ${text(a[k])} → ${text(b[k])}`);
  }
  return out;
}
function newRow(id: number, cfg: Settings, more: Partial<SettingsRow>): SettingsRow {
  const last = stats.runs[stats.runs.length - 1], what = last ? settingChanges(last.cfg, cfg).join(", ") : "", back = lastEvent("restart");
  if (what && back && !back.text && id - back.end < 12 * HOUR) { back.text = what; saveEvents(); }
  const row: SettingsRow = { id, cfg, note: "", total: 0, n: 0, gen: 0, genSec: 0, read: 0, readSec: 0, draft: 0, draftGen: 0, wh: 0, whGen: 0, last: id, b: {}, ...more };
  stats.runs.push(row);
  return row;
}
/** The row this request belongs to. With a log every start of the server is one, with the options of its start file. */
export function settingsFor(x: Row, run: LogRun | null): number | null {
  const last = stats.runs[stats.runs.length - 1];
  if (!env.writer) return last?.id ?? null;
  if (!run) {
    const cfg = settingsNow(x);
    if (last && !settingChanges(last.cfg, cfg).length) { for (const k in cfg) if (cfg[k as keyof Settings]) (last.cfg as unknown as Record<string, unknown>)[k] = cfg[k as keyof Settings]; return last.id; }
    return newRow(x.t, cfg, {}).id;
  }
  const cfg: Settings = run === log.run ? settingsNow(x) : { model: null, ctx: run.nCtx, slots: run.nSlots, spec: null, build: null };
  if (run.args) { cfg.args = run.args; cfg.spec ||= run.args["spec-type"] ?? null; }
  let row = stats.runs.find((r) => r.log === run.id);
  /* until now it was counted without the log */
  if (!row && last && !last.log && last.last > run.start! - 1000) { row = last; row.log = run.id; row.from = Math.round(run.start!); }
  if (!row) return newRow(x.t, cfg, { log: run.id, from: Math.round(run.start!) }).id;
  for (const k in cfg) { const v = cfg[k as keyof Settings]; if (v) (row.cfg as unknown as Record<string, unknown>)[k] = v; }
  return row.id;
}
const BUCKETS = [16_000, 32_000, 64_000, 128_000, 256_000];
const bucketOf = (ctx: number): number => BUCKETS.filter((b) => ctx >= b).length;
/** Steps, their seconds and the number of requests, behind the three figures for tok/s. */
function addSteps(b: number[], x: Row): void {
  const steps = stepsOf(x);
  if (!steps) return;
  b[3] = (b[3] || 0) + steps;
  b[4] = +((b[4] || 0) + genSeconds(x)).toFixed(2);
  b[5] = (b[5] || 0) + 1;
}
export function countSettings(x: Row): void {
  const r = stats.runs.find((q) => q.id === x.run);
  if (!r) return;
  r.n += x.n; r.gen += x.gen; r.genSec += genSeconds(x); r.read += x.read; r.readSec += x.readSec; r.last = x.t;
  if (x.draft !== null && x.draft !== undefined) { r.draft += x.draft * x.gen; r.draftGen += x.gen; }
  if (x.hw && x.hw.wh !== null) { r.wh += x.hw.wh; r.whGen += x.gen; }
  if (x.ctx && alone(x) && x.gen > 1) {
    const b = (r.b[bucketOf(x.ctx)] ??= [0, 0, 0]);
    b[0]! += x.gen; b[1]! += genSeconds(x); b[2]!++;
    addSteps(b, x);
  }
}
/** Speed against the row before, compared only between requests with a similar context size; null while there
 * are too few. With `steps` it is steps per second. */
export function speedChange(run: SettingsRow, prev: SettingsRow, steps: boolean): number | null {
  const [what, sec, n] = steps ? [3, 4, 5] as const : [0, 1, 2] as const;
  let sum = 0, weight = 0;
  for (const k in run.b) {
    const a = run.b[k]!, b = prev.b[k];
    if (!b || !(a[n]! >= 3) || !(b[n]! >= 3)) continue;
    const w = Math.min(a[sec]!, b[sec]!);
    sum += w * Math.log((a[what]! / a[sec]!) / (b[what]! / b[sec]!));
    weight += w;
  }
  return weight > 0 ? (Math.exp(sum / weight) - 1) * 100 : null;
}
