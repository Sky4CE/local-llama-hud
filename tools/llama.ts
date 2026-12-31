import type { Chance, Clock } from "./clock.ts";

/* A made-up llama-server. It follows the rules of the real one: which slot takes a request, what of its text can be used again, when a text leaves
 * the context, what is counted when, and what stands in its log. And it knows whose every request was, so what a page says can be held against
 * the truth. The tests play whole days to the engine with it, and the demo shows it to a real page. */

/* ── texts ── */
/** Only how much of what: [name, tokens]. Two texts are the same for as long as their pieces are. */
export type Text = readonly (readonly [name: string, tokens: number])[];
let names = 0;
/** Something that was never said before. */
export const words = (tokens: number): Text => [["words " + ++names, tokens]];
export const size = (text: Text): number => text.reduce((n, [, tokens]) => n + tokens, 0);
/** What two texts have in common from their beginning. */
function common(a: Text, b: Text): number {
  let n = 0;
  for (const [i, [name, tokens]] of a.entries()) {
    const other = b[i];
    if (other?.[0] !== name) break;
    n += Math.min(tokens, other[1]);
    if (tokens !== other[1]) break;
  }
  return n;
}

/* ── the server ── */
/** Tokens per millisecond. */
const READS = 7, WRITES = 0.2, BATCH = 2048;
/** Whose a request is, in truth: a chat, an agent that a chat has started (boss), or a summary of one of them. */
export interface Who { readonly name: string; readonly boss?: Who | undefined; readonly of?: Who | undefined }
export interface Job {
  who: Who | null; slot: Slot; task: number; text: Text; from: number; /** Its end; Infinity while it runs. */ to: number; cached: number; read: number; gen: number;
  /** How long it takes with the graphics card for itself, and how much of that it has behind it: beside others it goes on more slowly. */
  readMs: number; genMs: number; own: number; at: number; speed: number;
  /** The moment of its first token. */
  turn: number;
  /** How long it had to wait so far, and the pause that is going on: since when, with how many tokens, and since when they are read again. */
  waited: number; pause: { from: number; size: number; again?: number } | null;
  /** How often the model ran for the answer, if tokens are guessed ahead. */
  steps: number;
  /** How well it goes at the moment, 1 = as usual, and when the log says something of it again. */
  luck: number; sign: number;
  /** After so much of its own time nothing moves any more; Infinity = it is a good one. */
  hangs: number;
  /** How much of its prompt the counters have told already. */
  told: number;
  timer: number; done: (answer: Text | null) => void;
}
/** A text that can be used again: all of it, or up to a point that was saved. */
interface Kept { text: Text; points: number[] }
export interface Slot extends Kept { id: number; task: number; used: number; job: Job | null; read: number; cached: number; gen: number }
interface Waiting { who: Who | null; text: Text; gen: number; o: Asked; done: (answer: Text | null) => void }
export interface Asked { /** What the answer is called when it is sent back as a part of the next text. */ name?: string; /** It gets stuck in the middle of the answer. */ hangs?: boolean; /** Tokens per step, where some are guessed ahead. */ perStep?: number }
export interface Reply { status: number; body: string; headers: Record<string, string> }
export const reply = (body: string, status = 200, headers: Record<string, string> = {}): Reply => ({ status, body, headers });
const json = (value: unknown, status = 200): Reply => reply(JSON.stringify(value), status, { "Content-Type": "application/json" });

export interface Options {
  slots?: number; context?: number;
  /** It hands out no log. */
  silent?: boolean;
  /** It is of an older build, which does not count what was in the cache. */
  older?: boolean;
  /** It leaves the texts of idle slots where they are. */
  keeps?: boolean;
  /** It is of the newest build, in which a request takes over the beginning of its prompt from another one that is at work. The real one waits until that has read so far. */
  shares?: boolean;
  /** After so many seconds without work the model is unloaded, and comes back with the next request. */
  sleeps?: number;
  /** So many tokens fit into its cache in RAM. When it is full the oldest text is thrown out: the log tells that, but not whose it was. */
  ram?: number;
  /** It was started without --kv-unified: every slot has a context of its own, and `context` is that of one of them. */
  apart?: boolean;
  /** The start before this one: its log is still there under another name. */
  before?: Server;
  /** Real life: an answer is slower in a large context and beside others and never quite even, and a full context makes somebody wait. Without it every token takes as long as the one before. */
  lively?: Chance;
  /** So many tokens are guessed ahead with every step. */
  draft?: number;
  /** ms until the model is loaded: before that it answers nothing. */
  loads?: number;
  key?: string; model?: string; build?: string; /** More for the start file. */ args?: string;
  /** It was started without --metrics, or without --slots. */
  noMetrics?: boolean; noSlots?: boolean;
}
export class Server {
  readonly jobs: Job[] = [];
  readonly slots: Slot[];
  readonly clock: Clock;
  readonly began: number;
  readonly context: number;
  /** How fast the graphics card is, 1 = as usual: something else may use it too, or it is too hot. */
  drag = 1;
  private unloaded = false;
  /** When it was used the last time: by a request, or by somebody who has asked for its slots. */
  private used = 0;
  private readonly o: Options;
  private log: string;
  private written = 0;
  private ram: Kept[] = [];
  private waiting: Waiting[] = [];
  private task = 100;
  private gone = false;
  /** What has been counted of all that is over. */
  private readonly sums = { gen: 0, genMs: 0, read: 0, readMs: 0, cached: 0, steps: 0, runs: 0, most: 0, paused: 0, again: 0 };
  private static starts = 0;

  constructor(clock: Clock, o: Options = {}) {
    this.clock = clock;
    this.o = o;
    this.began = clock.now;
    this.context = o.context ?? 200_000;
    this.slots = Array.from({ length: o.slots ?? 4 }, (_, id) => ({ id, text: [], points: [], task: -1, used: -1, job: null, read: 0, cached: 0, gen: 0 }));
    /* a start is known by its first lines: no two of them are at the same microsecond */
    this.log = `0.00.000.${String(++Server.starts % 1000).padStart(3, "0")} I srv  llama_server: initializing ...\r\n`;
    this.say("I cmn  common_param: common_params_print_info: verbosity = 3");
    this.say(`I srv    load_model: loading model '${this.model}'`);
    const ready = () => {
      this.say(`I srv    load_model: initializing, n_slots = ${this.slots.length}, n_ctx_slot = ${this.context}, kv_unified = '${!this.o.apart}'`);
      this.say("I srv  server_on_li: listening on http://0.0.0.0:8080");
    };
    if (o.loads) clock.later(o.loads, () => { if (!this.gone) ready(); }); else ready();
  }
  get model(): string { return this.o.model ?? "made-up.gguf"; }
  get ready(): boolean { return this.now >= (this.o.loads ?? 0); }
  /** How much of the model lies on the graphics card, 0 to 1. */
  get loaded(): number { return this.gone || this.asleep ? 0 : this.ready ? 1 : this.now / this.o.loads!; }
  /** Its model may be unloaded after a rest. */
  get sleeps(): boolean { return !!this.o.sleeps; }
  /** Its model is unloaded, with all that lay in the context and in RAM. */
  get asleep(): boolean {
    if (this.o.sleeps && !this.unloaded && this.ready && !this.running.length && this.now - this.used >= this.o.sleeps * 1000) this.asleep = true;
    return this.unloaded;
  }
  set asleep(so: boolean) {
    if (so && !this.unloaded) { this.say("I srv  handle_sleep: server is entering sleeping state"); this.ram = []; for (const s of this.slots) { s.text = []; s.points = []; } }
    this.unloaded = so;
  }
  /** Whoever wants something of the model wakes it, and its rest begins anew. */
  private wake(): void { this.used = this.now; if (this.unloaded) { this.say("I srv  handle_sleep: server is exiting sleeping state"); this.unloaded = false; } }
  /** ms since its start, as its log counts them. */
  private get now(): number { return this.clock.now - this.began; }
  say(text: string): void {
    const us = Math.round(this.now * 1000), part = (v: number, width: number) => String(Math.floor(v)).padStart(width, "0");
    this.log += `${Math.floor(us / 6e7)}.${part(us / 1e6 % 60, 2)}.${part(us / 1000 % 1000, 3)}.${part(us % 1000, 3)} ${text}\r\n`;
    this.written = this.clock.now;
  }
  private tell(j: Job, text: string): void { this.say(`I slot print_timing: id  ${j.slot.id} | task ${j.task} | ${text}`); }
  private get running(): Job[] { return this.slots.flatMap((s) => s.job ?? []); }
  /** How many prompts are being read and how many answers written at this moment. */
  get busy(): { reads: number; writes: number } {
    const on = this.running.filter((j) => !j.pause && this.worked(j) < j.hangs).map((j) => this.worked(j) >= j.readMs - 0.01), writes = on.filter(Boolean).length;
    return { reads: on.length - writes, writes };
  }

  /* ── a request begins ── */
  /** Gives the answer to a text, or null if there was none. `who` = null: a small request beside a chat, such as giving it a name. */
  ask(who: Who | null, text: Text, gen: number, o: Asked = {}): Promise<Text | null> {
    return new Promise((done) => {
      if (this.gone || !this.ready) { done(null); return; }
      this.waiting.push({ who, text, gen, o, done });
      this.serve();
    });
  }
  /** Who waits gets a slot as soon as one is free; but while somebody is paused nobody new begins. */
  private serve(): void { while (this.waiting.length && this.slots.some((s) => !s.job) && !this.running.some((j) => j.pause)) this.begin(this.waiting.shift()!); }
  private begin({ who, text, gen, o, done }: Waiting): void {
    const slot = this.choose(text), own = this.usable(slot, text), prompt = size(text), donor = this.donor(slot, text, own), cached = donor?.n ?? own, read = prompt - cached, { task } = this, { lively } = this.o;
    this.task += 2 + Math.round(gen / 3);
    this.say(`I slot launch_slot_: id  ${slot.id} | task ${task} | processing task, is_child = 0`);
    if (donor && prompt < this.context) this.say(`I slot start_waitin: id  ${slot.id} | task ${task} | copying the first ${donor.n} tokens of the prompt from slot ${donor.id} (n_have = ${own}, n_wait = ${donor.n})`);
    if (prompt >= this.context) {
      this.say(`E srv    send_error: task id = ${task}, error: request (${prompt} tokens) exceeds the available context size (${this.context} tokens), try increasing it`);
      this.say(`I slot      release: id  ${slot.id} | task ${task} | stop processing: n_tokens = ${size(slot.text)}, truncated = 0`);
      this.say(`W srv          stop: cancel task, id_task = ${task}`);
      done(null);
      return;
    }
    /* at the end of the context every answer is cut off */
    gen = Math.max(1, Math.min(gen, this.context - prompt));
    const slower = lively ? 1 + (prompt + gen / 2) / 260_000 : 1, perStep = o.perStep ?? (lively && this.o.draft ? Math.min(1 + this.o.draft * 0.9, Math.max(1.2, lively.around(2.3, 0.18))) : 1);
    const j: Job = { who, slot, task, text, from: this.now, to: Infinity, cached, read, gen, readMs: 50 + read / READS, genMs: gen / (WRITES * (lively ? 1.25 * perStep / 2.3 : 1)) * slower, own: 0, at: this.now, speed: 1, turn: 0,
      waited: 0, pause: null, steps: Math.max(1, Math.round(gen / perStep)), luck: 1, sign: this.now + 3000, hangs: Infinity, told: 0, timer: 0, done };
    if (o.hangs) j.hangs = j.readMs + j.genMs / 2;
    this.jobs.push(j);
    Object.assign(slot, { job: j, task, points: slot.points.filter((p) => p <= cached) });
    this.wake();
    /* one context for all: the texts of slots that have nothing to do go to RAM */
    if (!this.o.keeps && !this.o.apart) for (const s of this.slots) if (!s.job) this.empty(s);
    if (lively) this.settle(); else this.goOn(j);
    j.done = (answer) => done(answer && o.name ? [[o.name, answer[0]![1]]] : answer);
  }
  /** Who is at work with the most of this text at his beginning, if that is worth it. */
  private donor(slot: Slot, text: Text, own: number): { id: number; n: number } | null {
    if (!this.o.shares || this.o.apart) return null;
    const [best] = this.slots.filter((s) => s !== slot && s.job && !s.job.pause).map((s) => ({ id: s.id, n: Math.min(common(s.job!.text, text), size(text) - 1) })).sort((a, b) => b.n - a.n);
    return best && best.n >= own + 256 ? best : null;
  }
  /** The slot with the most of this text, if that is worth it, else the one that was used the longest ago. */
  private choose(text: Text): Slot {
    const free = this.slots.filter((s) => !s.job), like = (s: Slot) => common(s.text, text) / size(text);
    const near = free.filter((s) => like(s) > 0.1).sort((a, b) => like(b) - like(a))[0], slot = near ?? free.sort((a, b) => a.used - b.used)[0]!;
    const keep = near ? common(near.text, text) / size(near.text) : 0;
    const alike = near && `LCP similarity, f_sim_best = ${like(near).toFixed(3)} (> 0.100 thold), f_keep = ${keep.toFixed(3)}`;
    this.say(`I slot       select: id  ${slot.id} | task -1 | selected slot by ${alike ?? `LRU, n_tokens = ${size(slot.text)}, t_last = -1`}`);
    if (keep < 0.5) this.swap(slot, text);
    return slot;
  }
  /** The text in a slot is needed no more: it goes to RAM, and the best one there takes its place. */
  private swap(slot: Slot, text: Text): void {
    this.save(slot);
    const [best] = this.ram.map((k) => ({ k, n: this.usable(k, text) })).sort((a, b) => b.n - a.n);
    if (best && best.n > this.usable(slot, text)) { this.ram = this.ram.filter((k) => k !== best.k); Object.assign(slot, best.k); }
  }
  private save({ text, points }: Kept): void {
    if (!size(text) || this.ram.some((k) => common(k.text, text) === size(text))) return;
    this.ram = [...this.ram.filter((k) => common(k.text, text) < size(k.text)), { text, points }].slice(-40);
    for (let all = this.ram.reduce((n, k) => n + size(k.text), 0); this.ram.length > 1 && all > (this.o.ram ?? Infinity);) {
      const n = size(this.ram.shift()!.text);
      all -= n;
      this.say(`W srv         alloc:  - making room for prompt cache entry, removing oldest entry (size = ${(n * 0.0021).toFixed(3)} MiB)`);
    }
  }
  private empty(slot: Slot): void { this.save(slot); slot.text = []; slot.points = []; }
  /** RAM was needed for something else: what lay there has to be read again. */
  forget(): void { this.ram = []; }
  /** How much of a text can be used again for another one: all of it, if that goes on from there, else up to the last point that was saved. */
  private usable(k: Kept, text: Text): number {
    const n = common(k.text, text), all = size(text);
    return n && n === size(k.text) && n < all ? n : Math.max(0, ...k.points.filter((p) => p <= n && p < all));
  }

  /* ── it works ── */
  private worked(j: Job): number { return j.own + (j.pause ? 0 : (this.now - j.at) * j.speed); }
  /** How far it has come. Prompts are read in batches of 2048 tokens. */
  private far(j: Job, ms = this.worked(j)): { read: number; gen: number } {
    if (ms < j.readMs) return { read: Math.min(j.read, Math.floor(j.read * ms / j.readMs / BATCH) * BATCH), gen: 0 };
    /* no two seconds are quite the same */
    const own = ms - j.readMs, wave = this.o.lively ? 45 * Math.sin(own / 210 + j.task) + 60 * Math.sin(own / 530 + j.task * 2) : 0;
    return { read: j.read, gen: Math.max(1, Math.min(j.gen, Math.round((own + Math.min(own * 0.3, Math.max(-own * 0.3, wave))) * j.gen / j.genMs))) };
  }
  /** Up to the next moment at which something happens: a sign of life in the log every three seconds, the first token, the end. */
  private goOn(j: Job): void {
    const own = this.worked(j), left = j.speed ? (j.readMs + j.genMs - own) / j.speed : Infinity, turn = j.turn || !j.speed ? Infinity : (j.readMs - own) / j.speed, sign = Math.max(0, j.sign - this.now), next = Math.min(left, turn, sign, this.o.lively ? 1300 : Infinity);
    this.clock.cancel(j.timer);
    j.timer = this.clock.later(next, () => {
      if (next === turn) j.turn = this.now;
      if (next === left) { this.end(j); return; }
      if (next === sign) { this.sign(j); j.sign = this.now + 3000; }
      if (this.o.lively) j.luck = Math.max(0.6, this.o.lively.around(1, 0.09));
      if (this.o.lively) this.settle(); else this.goOn(j);
    });
  }
  /** Somebody has come or gone or goes on in another way: how fast is everybody now? */
  settle(): void {
    const on = this.running.filter((j) => !j.pause);
    for (const j of on) { j.own = this.worked(j); j.at = this.now; }
    const { reads, writes } = this.busy;
    for (const j of on) {
      /* together they write more than one alone, but each of them less; and while a prompt is read all others wait for its batches */
      j.speed = j.own >= j.hangs ? 0 : Math.max(0.01, this.drag * (j.own >= j.readMs - 0.01 ? j.luck / (1 + 0.47 * (writes - 1)) * (reads ? 0.45 : 1) : 1 / reads * (writes ? 0.9 : 1)));
    }
    if (this.o.lively && !this.o.apart && this.held() > this.context) this.makeRoom();
    for (const j of on) if (!j.pause && j.slot.job === j) this.goOn(j);
  }
  /** The context is full: first the texts go that nobody needs now, then the youngest request has to wait. */
  private makeRoom(): void {
    for (const s of this.slots) if (!s.job && size(s.text) && this.held() > this.context) this.purge(s);
    const on = this.running.filter((j) => !j.pause).sort((a, b) => b.from - a.from);
    if (this.held() > this.context && on.length > 1) this.pause(on[0]!);
  }
  /** Its text does not go to RAM then: it is gone. */
  private purge(s: Slot): void { this.say(`W srv  try_clear_id: purging slot ${s.id} with ${size(s.text)} tokens`); s.text = []; s.points = []; }
  private sign(j: Job): void {
    const { read, gen } = this.far(j), ms = this.now - j.from - j.waited, wrote = this.now - j.turn;
    if (gen) { if (gen >= 100 || !this.o.lively) this.tell(j, `n_gen = ${gen}, tg = ${(gen / Math.max(1, this.o.lively ? wrote : ms - j.readMs) * 1000).toFixed(2)} t/s, tg_3s = ${(j.gen / j.genMs * j.speed * 1000).toFixed(2)} t/s`); }
    else this.tell(j, `prompt processing, n_tokens = ${read}, progress = ${((j.cached + read) / size(j.text)).toFixed(2)}, t = ${(ms / 1000).toFixed(2)} s / ${(read / ms * 1000).toFixed(2)} tokens per second`);
  }
  private end(j: Job): void {
    const { slot, gen, read } = j, { lively, draft } = this.o, prompt = size(j.text), answer = `answer ${j.task} since ${this.began}`, readMs = lively ? j.turn - j.from : j.readMs, genMs = lively ? this.now - j.turn : j.genMs + j.waited, per = (ms: number, n: number) => `(${(ms / Math.max(1, n)).toFixed(2)} ms per token, ${(n / Math.max(0.001, ms) * 1000).toFixed(2)} tokens per second)`;
    this.tell(j, `prompt eval time = ${readMs.toFixed(2)} ms / ${read} tokens ${per(readMs, read)}`);
    this.tell(j, `       eval time = ${genMs.toFixed(2)} ms / ${gen} tokens ${per(genMs, gen)}`);
    this.tell(j, `      total time = ${(readMs + genMs).toFixed(2)} ms / ${read + gen} tokens`);
    if (draft) this.tell(j, `draft acceptance = ${((gen - j.steps) / (j.steps * draft)).toFixed(5)} ( ${gen - j.steps} accepted / ${j.steps * draft} generated), mean len = ${(gen / j.steps).toFixed(2)}`);
    this.count(j, genMs);
    /* the last token of an answer is not in the context any more */
    slot.text = [...j.text, [answer, gen - 1]];
    slot.points = [...slot.points, ...(read > 516 ? [prompt - 516] : []), prompt - 4].slice(-32);
    this.leave(j, size(slot.text));
    this.used = this.now;
    j.done([[answer, gen]]);
    this.after();
  }
  /** How often the model was run for it so far: for every batch of the prompt, and for every step of the answer. */
  private runs(j: Job): number { const { read, gen } = this.far(j); return Math.ceil(read / BATCH) + Math.round(j.steps * gen / Math.max(1, j.gen)); }
  private count(j: Job, genMs: number): void {
    const s = this.sums;
    s.runs += Math.ceil(j.read / BATCH) + j.steps;
    s.gen += j.gen; s.genMs += genMs; s.steps += j.steps; s.most = Math.max(s.most, size(j.text) + j.gen);
    s.read += j.read; s.readMs += this.o.lively ? j.turn - j.from : j.readMs; s.cached += j.cached;
  }
  /** Its slot is free again. */
  private leave(j: Job, tokens: number): void {
    const { slot } = j;
    this.clock.cancel(j.timer);
    slot.used = j.to = this.now;
    slot.job = null;
    Object.assign(slot, { read: j.read, cached: j.cached, gen: j.gen });
    this.say(`I slot      release: id  ${slot.id} | task ${j.task} | stop processing: n_tokens = ${tokens}, truncated = 0`);
  }
  /** Who is paused goes on, if there is room for him without the texts that nobody needs now, and the next one begins. */
  private after(): void {
    const next = this.running.filter((j) => j.pause && j.pause.again === undefined).sort((a, b) => a.from - b.from)[0], busy = this.slots.reduce((n, s) => n + (s.job ? this.holds(s) : 0), 0);
    if (this.o.lively && next && (!busy || busy + next.pause!.size < this.context * 0.97)) this.resume(next);
    if (this.o.lively) this.settle();
    this.serve();
  }
  /** The client goes away before there is a whole answer, or the server gives it up: then there are no figures. While the prompt is still being read there is not even a text. */
  stop(j: Job, error = ""): void {
    const { read, gen } = this.far(j), { slot } = j, s = this.sums;
    s.runs += this.runs(j);
    /* its prompt has been counted as far as it was read, and what is counted once stays so */
    s.read += this.counted(j); s.cached += j.cached; s.readMs += j.readMs * this.counted(j) / Math.max(1, j.read);
    /* and so is what it has written, but not by an older build */
    if (gen && !this.o.older) { s.gen += gen; s.genMs += this.o.lively ? this.now - j.turn : this.worked(j) - j.readMs; s.steps += Math.max(1, Math.round(j.steps * gen / j.gen)); }
    j.read = gen ? read : 0;
    j.gen = gen;
    const cancel = `W srv          stop: cancel task, id_task = ${j.task}`;
    this.say(error ? `E srv    send_error: task id = ${j.task}, error: ${error}` : cancel);
    if (gen) slot.text = [...j.text, [`half an answer ${j.task}`, gen - 1]]; else this.empty(slot);
    this.leave(j, size(slot.text));
    /* after a mistake nobody knows what is in there */
    if (error) { this.say(cancel); slot.text = []; slot.points = []; }
    this.used = this.now;
    j.done(null);
    this.after();
  }
  /** The context is full: this one has to wait, and its text goes. */
  pause(j: Job): void {
    this.clock.cancel(j.timer);
    const held = this.holds(j.slot);
    j.own = this.worked(j);
    j.at = this.now;
    j.pause = { from: this.now, size: held };
    this.sums.paused++;
    this.sums.again += held;
    this.say(`W slot         slot: id  ${j.slot.id} | task ${j.task} | KV cache is full, pausing the request to recompute it later, n_tokens = ${held}, n_slots_busy = ${this.running.length}`);
  }
  /** There is room again, once the idle slots are empty: its text is read once more, and then it goes on. */
  resume(j: Job): void {
    const p = j.pause!;
    for (const s of this.slots) if (!s.job && size(s.text) && this.held() + p.size > this.context) this.purge(s);
    p.again = this.now;
    j.timer = this.clock.later(p.size / READS, () => {
      j.waited += this.now - p.from;
      j.pause = null;
      j.at = this.now;
      j.sign = this.now + 3000;
      this.say(`I slot  pre_decode: id  ${j.slot.id} | task ${j.task} | recomputed ${p.size} tokens, resuming the request`);
      if (this.o.lively) this.settle(); else this.goOn(j);
      this.serve();
    });
  }
  /** It is closed, or it goes down with an error. Nobody gets an answer any more. */
  close(error = ""): void {
    this.gone = true;
    if (error) this.say("E " + error); else this.say("I srv    operator(): operator(): cleaning up before exit...");
    for (const j of this.running) { this.clock.cancel(j.timer); j.to = this.now; j.gen = j.read = 0; j.slot.job = null; j.done(null); }
    for (const w of this.waiting.splice(0)) w.done(null);
  }

  /* ── what it tells ── */
  /** How much of the context a slot takes at this moment. */
  private holds({ text, job: j }: Slot): number {
    if (!j) return size(text);
    if (j.pause) return j.pause.again === undefined ? 0 : Math.round((this.now - j.pause.again) * READS);
    const { read, gen } = this.far(j);
    return j.cached + read + gen;
  }
  /** The truth about the shared context. */
  held(): number { return this.slots.reduce((n, s) => n + this.holds(s), 0); }
  /** How far the answer to somebody has come: a share of it, 1 = it is complete. */
  shareOf(who: Who): number { const j = this.jobs.findLast((q) => q.who === who); return !j ? 0 : j.to < Infinity ? 1 : this.far(j).gen / j.gen; }
  /** ms until a batch of a prompt is over: before that a real one answers nothing about its slots and counters. */
  untilBatch(): number {
    return Math.max(0, ...this.running.filter((j) => !j.pause && this.worked(j) < j.readMs).map((j) => { const own = this.worked(j), each = j.readMs / Math.max(1, j.read) * BATCH; return (Math.min(j.readMs, (Math.floor(own / each) + 1) * each) - own) / j.speed; }));
  }
  /** How much of a prompt is counted: all of it with the first token of the answer. A server of today counts every batch before that too, if another slot
   * writes in it. */
  private counted(j: Job): number { return j.told = Math.max(j.told, this.counting(j)); }
  private counting(j: Job): number {
    if (this.far(j).gen) return j.read;
    const wrote = Math.max(...this.jobs.slice(-200).filter((k) => k !== j && k.gen && (this.o.lively ? k.turn > 0 : k.from + k.readMs <= this.now)).map((k) => Math.min(k.to, this.now)));
    return this.o.older || wrote <= j.from ? 0 : this.far(j, (wrote - j.from) * (this.o.lively ? j.speed : 1)).read;
  }
  /** What was in the cache is counted when a request begins, its prompt while it is read, and the answer only when it has ended. */
  private metrics(): string {
    const on = this.running, s = this.sums, sum = (f: (j: Job) => number) => on.reduce((n, j) => n + f(j), 0), { draft = 0 } = this.o, fit = s.steps ? (s.gen - s.steps) / s.steps : 0;
    return Object.entries({
      ...(this.o.older ? {} : { prompt_tokens_cached_total: s.cached + sum((j) => j.cached) }),
      prompt_tokens_total: s.read + sum((j) => this.counted(j)), prompt_seconds_total: (s.readMs + sum((j) => j.readMs * this.counted(j) / Math.max(1, j.read))) / 1000,
      tokens_predicted_total: s.gen, tokens_predicted_seconds_total: s.genMs / 1000,
      n_decode_total: s.runs + this.running.reduce((n, j) => n + this.runs(j), 0), n_tokens_max: s.most, n_busy_slots_per_decode: 1, requests_processing: on.length, requests_deferred: this.waiting.length, kv_preemptions_total: s.paused, kv_preempted_tokens_total: s.again,
      /* the second guess fits less often than the first */
      ...(draft ? { spec_decode_num_drafts_total: s.steps, spec_decode_num_draft_tokens_total: s.steps * draft, spec_decode_num_accepted_tokens_total: s.gen - s.steps } : {}),
      ...Object.fromEntries(Array.from({ length: draft }, (_, i) => [`spec_decode_num_accepted_tokens_per_pos_total{position="${i}"}`, Math.round(s.steps * fit * 0.73 ** i / Array.from({ length: draft }, (_q, k) => 0.73 ** k).reduce((a, b) => a + b, 0))])),
    }).map(([name, v]) => `llamacpp:${name} ${+v.toFixed(4)}\n`).join("");
  }
  private slotList(): unknown {
    const { lively, draft } = this.o;
    return this.slots.map((s) => {
      const j = s.job, { read, gen } = j ? this.far(j) : lively ? s : { read: 0, gen: 0 };
      return { id: s.id, n_ctx: this.context, ...(lively ? { speculative: !!draft } : {}), is_processing: !!j, id_task: s.task, n_prompt_tokens: this.holds(s), n_prompt_tokens_processed: read, n_prompt_tokens_cache: j?.cached ?? (lively ? s.cached : 0),
        ...(lively && s.task >= 0 ? { params: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, max_tokens: -1, n_predict: -1, ...(draft ? { "speculative.types": "draft-mtp" } : {}) } } : {}), next_token: [{ has_next_token: !!j, n_decoded: gen }] };
    });
  }
  private get startFile(): string {
    const { o } = this, whole = this.context * (o.apart ? this.slots.length : 1), shared = o.apart ? "" : " --kv-unified";
    return o.lively ? ["@echo off", `set "CTX=${whole}"`, "llama-server.exe ^", `  -m "models\\${this.model}" ^`, `  -c %CTX% -np ${this.slots.length}${shared} --cache-ram 16384 ^`, `  -b 2048 -ub 512 -fa on ${o.args ?? ""} ^`, ...(o.draft ? [`  --spec-type draft-mtp --spec-draft-n-max ${o.draft} ^`] : []), ...(o.key ? [`  --api-key "${o.key}" ^`] : []), ...(o.sleeps ? [`  --sleep-idle-seconds ${o.sleeps} ^`] : []), '  --metrics --path "log" --log-file "log\\server.log"', ""].join("\r\n")
      : `llama-server -c ${whole} -np ${this.slots.length}${shared} --cache-ram 16384 --metrics${o.sleeps ? ` --sleep-idle-seconds ${o.sleeps}` : ""}`;
  }
  /** `key` = what the page has sent along. */
  answer(path: string, method: string, range?: string, key = ""): Reply {
    const { before, silent, older, noMetrics, noSlots } = this.o, error = (code: number, message: string, type: string) => json({ error: { code, message, type } }, code);
    if (!this.ready) return error(503, "Loading model", "unavailable_error");
    if (this.o.key && key !== this.o.key && path !== "/health" && path !== "/v1/models") { this.say("W srv  middleware_va: unauthorized: Invalid API Key"); return error(401, "Invalid API Key", "authentication_error"); }
    /* whoever has no key wakes nobody; and where there are no slots it is woken all the same, but its rest does not begin anew */
    if (path === "/lora-adapters" || (path === "/slots" && (!noSlots || this.asleep))) this.wake();
    switch (path) {
      case "/health": return json({ status: "ok" });
      case "/slots": return noSlots ? error(501, "This server does not support slots endpoint. Start it with `--slots`", "not_supported_error") : json(this.slotList());
      case "/metrics": return noMetrics ? error(501, "This server does not support metrics endpoint. Start it with `--metrics`", "not_supported_error") : reply(this.metrics(), 200, { "Content-Type": "text/plain; version=0.0.4" });
      case "/props": if (this.o.lively) return json({ total_slots: this.slots.length, model_path: "models\\" + this.model, build_info: this.o.build ?? (older ? "b9945-made-up" : "b13809-made-up"), is_sleeping: this.asleep, default_generation_settings: { n_ctx: this.context, params: {} }, chat_template: "", modalities: { vision: false } }); break;
      case "/v1/models": if (this.o.lively) return json({ data: [{ id: this.model, meta: { n_ctx_train: 1_048_576, n_params: 35e9, size: 2.1e10 } }] }); break;
      case "/lora-adapters": if (this.o.lively) return json([]); break;
      case "/server.log": if (!silent) return file(this.log, this.written, method, range); break;
      case "/server-old.log": if (before && !silent) return file(before.log, before.written, method, range); break;
      case "/start.txt": if (!silent) return file(this.startFile, this.began - 500, method); break;
      case "/start-old.txt": if (before && this.o.lively && !silent) return file(before.startFile, before.began - 500, method); break;
    }
    return error(404, "File Not Found", "not_found_error");
  }
}
function file(text: string, changed: number, method: string, range = ""): Reply {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [], headers = { "Content-Type": "text/plain", "Last-Modified": new Date(changed).toUTCString() };
  return from ? reply(text.slice(Number(from), Number(to) + 1), 206, headers) : reply(method === "HEAD" ? "" : text, 200, { ...headers, "Content-Length": String(text.length) });
}

/* ── the client ── */
/** A conversation as the client keeps it: its instructions, then all that was said. */
export class Chat implements Who {
  readonly server: Server;
  readonly name: string;
  readonly rules: Text;
  readonly boss: Chat | undefined;
  text: Text;
  private summaries = 0;
  /** `hello` = tokens of the first message. */
  constructor(server: Server, name: string, rules: Text, hello = 500, boss?: Chat) { this.server = server; this.name = name; this.rules = rules; this.boss = boss; this.text = [...rules, ...words(hello)]; }
  /** The next request: something is added to the chat and the model answers. Then the client's tools are at work for a moment. False = there was no answer. */
  async say(gen: number, more = 0, tools = 0.5, o: Asked = {}): Promise<boolean> {
    if (more) this.text = [...this.text, ...words(more)];
    const answer = await this.server.ask(this, this.text, gen, o);
    if (answer) this.text = [...this.text, ...answer];
    await this.server.clock.sleep(tools);
    return !!answer;
  }
  async work(times: number, gen: number, more: number, tools = 0.5): Promise<void> { for (let i = 0; i < times; i++) await this.say(gen, more, tools); }
  /** It has grown long: a request of its own sums it up, with `rest` tokens to be read. Then the chat goes on with the summary in place of the
   * old text, after the `start` of that, and with `more` that is added at once. */
  async compact(rest: number, gen: number, more: number, start = this.rules): Promise<void> {
    const who = { name: `summary ${++this.summaries} of ${this.name}`, of: this, boss: this.boss ?? this }, summary = await this.server.ask(who, [["sum this up", 400], ...words(rest)], gen);
    this.text = [...start, ...summary ?? [], ...words(more)];
    await this.server.clock.sleep(0.5);
  }
}
