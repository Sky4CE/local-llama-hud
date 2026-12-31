/* Follows the lines of the log: which request holds which slot, and what became of it. */
import { MINUTE } from "../shared/base.ts";
import type { Entry, Line, LogRequest, LogRun, LogSlot, Trouble } from "./types.ts";

const SLOT_LINE = /^slot [^:]+: id (\d+) \| task (-?\d+) \| (.*)$/;
/** With these the server gives up what the slot held, whatever the line about its end says. */
const LOST = /context size has been exceeded|compute error|invalid input batch/i;
/** Where a slot keeps at least so much of its text for the next request, the server neither saves that text nor looks for a better one in RAM. */
export const HALF = 0.5;
/** Nobody but the owner of a text goes on from almost all of it: only a little at its end may be other words. */
const WHOLE = 0.97;
export const FULL_ERROR = /exceeds the available context size|larger than the max context size/;
export const SERIOUS = /CUDA error|out of memory|compute error|decode\(\) failed|invalid input batch|context size has been exceeded|failed to (load|allocate|initialize)|exiting due to/i;
/** what the server writes as an error while it makes room in a full context */
export const MAKES_ROOM = /failed to (prepare attention|restore|find|save)|error loading state/;

/** True when a request has ended with this line. */
export function follow(run: LogRun, x: Line, queue: Entry[]): boolean {
  if (x.at === null) return false;
  if (x.level === "I") run.detailed = true;
  run.lastAt = x.at;
  run.tail.push(x);
  if (run.tail.length > 12) run.tail.shift();
  const line = SLOT_LINE.exec(x.text);
  if (!line) { followServer(run, x, queue); return false; }
  const slot = (run.slots[line[1]!] ??= { ctx: 0, task: null, pick: null }), id = Number(line[2]), say = line[3]!;
  let m: RegExpExecArray | null;
  if (id < 0) {
    /* f_sim: how much of the new prompt the slot has already; f_keep: how much of the slot that is */
    if ((m = /^selected slot by LCP similarity, f_sim_best = ([\d.]+) .*f_keep = ([\d.]+)/.exec(say))) { slot.pick = { sim: Number(m[1]), keep: Number(m[2]) }; if (slot.left) run.keeps = true; }
    else if ((m = /^selected slot by LRU, n_tokens = (\d+)/.exec(say))) {
      slot.pick = { sim: 0, keep: 0 };
      if (m[1] === "0") empty(run, line[1]!, x.at); else if (slot.left) run.keeps = true;            /* its text had to go, or it is still there */
    } else if (say.startsWith("selected slot by")) slot.pick = { sim: 0, keep: 0 };
    else if (say.startsWith("clearing prompt with")) empty(run, line[1]!, x.at);                          /* only older servers tell it, or with -lv 4 */
    return false;
  }
  if (say.startsWith("processing task")) {
    run.open[id] = { task: id, slot: Number(line[1]), at: x.at, pick: slot.pick, had: slot.ctx, after: slot.task,
      /* whose text the slots had then; an idle one has lost its text where the server moves them to RAM */
      held: Object.entries(run.slots).filter(([, q]) => q === slot || (!q.busy && !(q.left && run.unified && !run.keeps && run.args?.["cache-ram"] !== "0"))).map(([k, q]) => [Number(k), q.task]), holds: [], again: 0, marks: { gen: [], read: [] }, share: null };
    run.first ??= id;
    if (slot.task !== null && slot.pick && slot.pick.keep >= HALF) {
      run.lost.add(slot.task);
      if (slot.pick.keep >= WHOLE) run.went.set(slot.task, { at: x.at, by: id });
      for (const list of [run.lost, run.went]) if (list.size > 4000) list.delete(list.keys().next().value!);
    }
    slot.pick = null;
    slot.busy = true;
    slot.left = false;
    for (const q of Object.values(run.slots)) if (q !== slot && !q.busy && q.ctx && !q.left) { q.left = true; note(run.idle, q, x.at); }
    return false;
  }
  const r = run.open[id];
  if (!r) return false;                                                          /* it began before the part of the log that was read */
  if ((m = /^prompt eval time = ([\d.]+) ms \/ (\d+) tokens/.exec(say))) { r.readMs = Number(m[1]); r.read = Number(m[2]); }
  else if ((m = /^eval time = ([\d.]+) ms \/ (\d+) tokens/.exec(say))) { r.genMs = Number(m[1]); r.gen = Number(m[2]); }
  else if ((m = /^draft acceptance = [\d.]+ \( ?(\d+) accepted \/ (\d+) generated\)/.exec(say))) { r.acc = Number(m[1]); r.drafted = Number(m[2]); }
  else if ((m = /^n_gen = (\d+), tg = ([\d.]+)/.exec(say))) { r.said = { at: x.at, gen: Number(m[1]), tps: Number(m[2]) }; mark(r.marks.gen, x.at, r.said.gen); }
  else if ((m = /^prompt processing, n_tokens = (\d+), progress = ([\d.]+)/.exec(say))) { mark(r.marks.read, x.at, Number(m[1])); r.share = [Number(m[1]), Number(m[2])]; }
  else if ((m = /pausing the request to recompute it later, n_tokens = (\d+)/.exec(say))) {
    r.again += Number(m[1]);
    const last = r.holds[r.holds.length - 1];
    if (!last || last.to !== undefined) r.holds.push({ from: x.at });
  } else if ((m = /^copying the first (\d+) tokens of the prompt from slot/.exec(say))) r.given = Number(m[1]);
  else if (/resuming the request/.test(say)) { const last = r.holds[r.holds.length - 1]; if (last) last.to = x.at; }
  else if ((m = /^stop processing: n_tokens = (\d+), truncated = (\d)/.exec(say))) {
    delete run.open[id];
    slot.ctx = r.ctx = Number(m[1]);
    /* one that was refused has not touched the text in its slot */
    const refused = !!r.error && FULL_ERROR.test(r.error);
    slot.task = refused ? r.after : id;
    if (refused && r.after !== null) { run.went.delete(r.after); run.lost.delete(r.after); }
    slot.busy = false;
    slot.done = r.done = x.at;
    if (r.error && LOST.test(r.error)) empty(run, line[1]!, x.at);
    r.others = Object.values(run.open).map((o) => o.at);
    queue.push({ run, r, at: x.at, pos: x.pos });
    return true;
  }
  return false;
}
/** How far a request has come, now and then: [moment, tokens, …] */
function mark(list: number[], at: number, n: number): void {
  const k = list.length;
  if (!k || (at - list[k - 2]! >= 900 && n >= list[k - 1]!)) list.push(at, n);
}
/** The text of a slot is out of the context: from now on, or since the moment that was noted before. */
function note(list: Map<number, number>, slot: LogSlot, at: number): void {
  if (slot.task === null || slot.done === undefined || list.has(slot.task)) return;
  list.set(slot.task, at - slot.done);
  if (list.size > 4000) list.delete(list.keys().next().value!);
}
function empty(run: LogRun, id: string, at: number): void {
  const slot = run.slots[id];
  if (!slot) return;
  note(run.gone, slot, at);
  slot.ctx = 0;
  slot.task = null;
}
function followServer(run: LogRun, x: Line, queue: Entry[]): void {
  const s = x.text;
  let m: RegExpExecArray | null;
  if ((m = /^srv send_error: task id = (\d+), error: (.*)$/.exec(s))) {
    const r = run.open[m[1]!];
    if (r) r.error = m[2]!;
    trouble(run, x, queue, FULL_ERROR.test(m[2]!) ? "full" : "error", m[2]!, r);
  } else if ((m = /purging slot (\d+) with/.exec(s))) {
    /* the server needs the room at once: this text does not go to RAM */
    const task = run.slots[m[1]!]?.task ?? null;
    if (task !== null) run.lost.add(task);
    empty(run, m[1]!, x.at!);
  } else if ((m = /initializing, n_slots = (\d+), n_ctx_slot = (\d+)/.exec(s))) { run.nSlots = Number(m[1]); run.nCtx = Number(m[2]); run.unified = /kv_unified = 'true'/.test(s); }
  else if ((m = /loading model '(.*)'/.exec(s))) run.model = m[1]!.split(/[\\/]/).pop()!;
  else if (/entering sleeping state/.test(s)) {
    /* the model is unloaded, and all texts go with it: those in the slots and those in RAM */
    for (const q of Object.values(run.slots)) if (q.task !== null) run.lost.add(q.task);
    for (const task of run.idle.keys()) run.lost.add(task);
    for (const id in run.slots) empty(run, id, x.at!);
  } else if (/cleaning up before exit/.test(s)) run.clean = true;
  else if (/unauthorized: Invalid API Key/.test(s)) trouble(run, x, queue, "key", "");
  else if ((m = /got exception: (.*)$/.exec(s))) {
    const text = /"message":"((?:[^"\\]|\\.)*)"/.exec(m[1]!)?.[1];
    trouble(run, x, queue, FULL_ERROR.test(m[1]!) ? "full" : "error", text ? text.replace(/\\(.)/g, "$1") : m[1]!);
  } else if (x.level === "E" && SERIOUS.test(s) && !MAKES_ROOM.test(s)) trouble(run, x, queue, "error", s);
}
function trouble(run: LogRun, x: Line, queue: Entry[], kind: Trouble["kind"], text: string, r?: LogRequest): void {
  const last = queue[queue.length - 1];
  if (last?.e && last.run === run && last.e.kind === kind && x.at! - last.e.until < MINUTE) { last.e.until = x.at!; return; }
  queue.push({ run, e: { kind, text, ...(r ? { r } : {}), until: x.at! }, at: x.at!, pos: x.pos });
}
/** "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 1200.00 MiB ...": without the name of the function */
export const plainError = (s: string): string => s.replace(/^[\w-]*_[\w-]*: (?=.{10})/, "").slice(0, 200);
