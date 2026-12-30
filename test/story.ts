import type { Frame } from "../src/shared/protocol.ts";
import { type Opened, reply, type Reply, type Tab, World } from "./world.ts";

/* A made-up client, and a server that follows the rules of llama-server: which slot takes a request, what of its text can be used again, when a
 * text leaves the context, what is counted when. It writes the same lines into its log as the real one, and it knows whose every request was. */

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
const READS = 7, WRITES = 0.2;
/** Whose a request is, in truth: a chat, an agent that a chat has started (boss), or a summary of one of them. */
export interface Who { readonly name: string; readonly boss?: Who; readonly of?: Who }
export interface Job {
  who: Who | null; slot: Slot; task: number; text: Text; from: number; /** Its end; Infinity while it runs. */ to: number; cached: number; read: number; gen: number; readMs: number; genMs: number;
  /** How long it had to wait so far, and the pause that is going on: since when, with how many tokens, and since when they are read again. */
  waited: number; pause: { from: number; size: number; again?: number } | null;
  timer: number; done: (answer: Text) => void;
}
/** A text that can be used again: all of it, or up to a point that was saved. */
interface Kept { text: Text; points: number[] }
interface Slot extends Kept { id: number; task: number; used: number; job: Job | null }

export interface Options {
  slots?: number; context?: number;
  /** It hands out no log. */
  silent?: boolean;
  /** It is of an older build, which does not count what was in the cache. */
  older?: boolean;
  /** It leaves the texts of idle slots where they are. */
  keeps?: boolean;
  /** The start before this one: its log is still there under another name. */
  before?: Server;
}
export class Server {
  readonly jobs: Job[] = [];
  readonly slots: Slot[];
  readonly began: number;
  readonly context: number;
  private log: string;
  private written = 0;
  private ram: Kept[] = [];
  private task = 100;
  private static starts = 0;

  constructor(readonly world: World, private readonly o: Options = {}) {
    this.began = world.now;
    this.context = o.context ?? 200_000;
    this.slots = Array.from({ length: o.slots ?? 4 }, (_, id) => ({ id, text: [], points: [], task: -1, used: -1, job: null }));
    /* a start is known by its first lines: no two of them are at the same microsecond */
    this.log = `0.00.000.${String(++Server.starts).padStart(3, "0")} I srv  llama_server: initializing ...\r\n`;
    this.say("I cmn  common_param: common_params_print_info: verbosity = 3");
    this.say("I srv    load_model: loading model 'made-up.gguf'");
    this.say(`I srv    load_model: initializing, n_slots = ${this.slots.length}, n_ctx_slot = ${this.context}, kv_unified = 'true'`);
    this.say("I srv  server_on_li: listening on http://server");
    world.server = this;
  }
  /** ms since its start, as its log counts them. */
  private get now(): number { return this.world.now - this.began; }
  private say(text: string): void {
    const us = Math.round(this.now * 1000), part = (v: number, width: number) => String(Math.floor(v)).padStart(width, "0");
    this.log += `${Math.floor(us / 6e7)}.${part(us / 1e6 % 60, 2)}.${part(us / 1000 % 1000, 3)}.${part(us % 1000, 3)} ${text}\r\n`;
    this.written = this.world.now;
  }
  private tell(j: Job, text: string): void { this.say(`I slot print_timing: id  ${j.slot.id} | task ${j.task} | ${text}`); }

  /* ── a request begins ── */
  /** Gives the answer to a text. `who` = null: a small request beside a chat, such as giving it a name. */
  ask(who: Who | null, text: Text, gen: number): Promise<Text> {
    return new Promise((done) => {
      const slot = this.choose(text), cached = this.usable(slot, text), read = size(text) - cached, task = this.task;
      const j: Job = { who, slot, task, text, from: this.now, to: Infinity, cached, read, gen, readMs: 50 + read / READS, genMs: gen / WRITES, waited: 0, pause: null, timer: 0, done };
      this.task += 2 + Math.round(gen / 3);
      this.jobs.push(j);
      Object.assign(slot, { job: j, task, points: slot.points.filter((p) => p <= cached) });
      this.say(`I slot launch_slot_: id  ${slot.id} | task ${task} | processing task, is_child = 0`);
      /* one context for all: the texts of slots that have nothing to do go to RAM */
      if (!this.o.keeps) for (const s of this.slots) if (!s.job) this.empty(s);
      this.goOn(j);
    });
  }
  /** The slot with the most of this text, if that is worth it, else the one that was used the longest ago. */
  private choose(text: Text): Slot {
    const free = this.slots.filter((s) => !s.job), like = (s: Slot) => common(s.text, text) / size(text);
    if (!free.length) throw new Error("all slots are busy");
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
    this.ram = [...this.ram.filter((k) => common(k.text, text) < size(k.text)), { text, points }];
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
  private worked(j: Job): number { return (j.pause?.from ?? this.now) - j.from - j.waited; }
  /** How far it has come. Prompts are read in batches of 2048 tokens. */
  private far(j: Job, ms = this.worked(j)): { read: number; gen: number } {
    if (ms < j.readMs) return { read: Math.min(j.read, Math.floor(j.read * ms / j.readMs / 2048) * 2048), gen: 0 };
    return { read: j.read, gen: Math.max(1, Math.round((ms - j.readMs) * WRITES)) };
  }
  /** Up to the next sign of life in the log: there is one every three seconds, then the end. */
  private goOn(j: Job): void {
    const left = j.readMs + j.genMs - this.worked(j);
    j.timer = this.world.later(Math.min(left, 3000), () => { if (left <= 3000) this.end(j); else { this.sign(j); this.goOn(j); } });
  }
  private sign(j: Job): void {
    const { read, gen } = this.far(j), ms = this.worked(j);
    if (gen) this.tell(j, `n_gen = ${gen}, tg = ${(gen / (ms - j.readMs) * 1000).toFixed(2)} t/s, tg_3s = 200.00 t/s`);
    else this.tell(j, `prompt processing, n_tokens = ${read}, progress = ${((j.cached + read) / size(j.text)).toFixed(2)}, t = ${(ms / 1000).toFixed(2)} s / 7000.00 tokens per second`);
  }
  private end(j: Job): void {
    const { slot } = j, prompt = size(j.text), answer = `answer ${j.task} since ${this.began}`;
    this.tell(j, `prompt eval time = ${j.readMs.toFixed(2)} ms / ${j.read} tokens`);
    this.tell(j, `       eval time = ${(j.genMs + j.waited).toFixed(2)} ms / ${j.gen} tokens`);
    /* the last token of an answer is not in the context any more */
    slot.text = [...j.text, [answer, j.gen - 1]];
    slot.points = [...slot.points, ...(j.read > 516 ? [prompt - 516] : []), prompt - 4];
    slot.used = j.to = this.now;
    slot.job = null;
    this.say(`I slot      release: id  ${slot.id} | task ${j.task} | stop processing: n_tokens = ${size(slot.text)}, truncated = 0`);
    j.done([[answer, j.gen]]);
  }
  /** The client goes away while its prompt is still being read: there is no answer, and there are no figures. */
  stop(j: Job): void {
    this.world.cancel(j.timer);
    j.read = j.gen = 0;
    this.empty(j.slot);
    j.slot.job = null;
    j.to = this.now;
    this.say(`I slot      release: id  ${j.slot.id} | task ${j.task} | stop processing: n_tokens = 0, truncated = 0`);
  }
  /** The context is full: this one has to wait, and its text goes. */
  pause(j: Job): void {
    this.world.cancel(j.timer);
    const held = this.holds(j.slot);
    j.pause = { from: this.now, size: held };
    this.say(`W slot         slot: id  ${j.slot.id} | task ${j.task} | KV cache is full, pausing the request to recompute it later, n_tokens = ${held}, n_slots_busy = 2`);
  }
  /** There is room again, once the idle slots are empty: its text is read once more, and then it goes on. */
  resume(j: Job): void {
    for (const s of this.slots) if (!s.job && size(s.text)) { this.say(`W srv  try_clear_id: purging slot ${s.id} with ${size(s.text)} tokens`); this.empty(s); }
    const p = j.pause!;
    p.again = this.now;
    this.world.later(p.size / READS, () => {
      j.waited += this.now - p.from;
      j.pause = null;
      this.say(`I slot  pre_decode: id  ${j.slot.id} | task ${j.task} | recomputed ${p.size} tokens, resuming the request`);
      this.goOn(j);
    });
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
  /** How much of a prompt is counted: all of it with the first token of the answer. A server of today counts every batch before that too, if another slot
   * writes in it. */
  private counted(j: Job): number {
    if (j.to < Infinity || this.far(j).gen) return j.read;
    const wrote = Math.max(...this.jobs.filter((k) => k !== j && k.gen && k.from + k.readMs <= this.now).map((k) => Math.min(k.to, this.now)));
    return this.o.older || wrote <= j.from ? 0 : this.far(j, wrote - j.from).read;
  }
  /** What was in the cache is counted when a request begins, its prompt while it is read, and the answer only when it has ended. */
  private metrics(): string {
    const over = this.jobs.filter((j) => j.to < Infinity), sum = (list: Job[], f: (j: Job) => number) => list.reduce((n, j) => n + f(j), 0);
    return Object.entries({
      ...(this.o.older ? {} : { prompt_tokens_cached_total: sum(this.jobs, (j) => j.cached) }),
      prompt_tokens_total: sum(this.jobs, (j) => this.counted(j)), prompt_seconds_total: sum(this.jobs, (j) => j.readMs * this.counted(j) / Math.max(1, j.read)) / 1000,
      tokens_predicted_total: sum(over, (j) => j.gen), tokens_predicted_seconds_total: sum(over, (j) => j.genMs) / 1000,
      requests_processing: this.jobs.length - over.length, requests_deferred: 0,
    }).map(([name, v]) => `llamacpp:${name} ${v}\n`).join("");
  }
  private slotList(): string {
    return JSON.stringify(this.slots.map((s) => {
      const { read, gen } = s.job ? this.far(s.job) : { read: 0, gen: 0 };
      return { id: s.id, n_ctx: this.context, is_processing: !!s.job, id_task: s.task, n_prompt_tokens: this.holds(s), n_prompt_tokens_processed: read,
        n_prompt_tokens_cache: s.job?.cached ?? 0, next_token: [{ n_decoded: gen }] };
    }));
  }
  answer(path: string, method: string, range?: string): Reply {
    const { before, silent } = this.o, start = `llama-server -c ${this.context} -np ${this.slots.length} --kv-unified --cache-ram 16384 --metrics`;
    if (path === "/slots") return reply(this.slotList());
    if (path === "/metrics") return reply(this.metrics());
    if (path === "/server.log" && !silent) return file(this.log, this.written, method, range);
    if (path === "/server-old.log" && before) return file(before.log, before.written, method, range);
    if (path === "/start.txt" && !silent) return file(start, this.began - 500, method);
    return reply("{}", 404);
  }
}
function file(text: string, changed: number, method: string, range = ""): Reply {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [], time = { "Last-Modified": new Date(changed).toUTCString() };
  return from ? reply(text.slice(Number(from), Number(to) + 1), 206, time) : reply(method === "HEAD" ? "" : text, 200, { ...time, "Content-Length": String(text.length) });
}

/* ── the client ── */
/** A conversation as the client keeps it: its instructions, then all that was said. */
export class Chat implements Who {
  text: Text;
  private summaries = 0;
  /** `hello` = tokens of the first message. */
  constructor(readonly server: Server, readonly name: string, readonly rules: Text, hello = 500, readonly boss?: Chat) { this.text = [...rules, ...words(hello)]; }
  /** The next request: something is added to the chat and the model answers. Then the client's tools are at work for a moment. */
  async say(gen: number, more = 0, tools = 0.5): Promise<void> {
    if (more) this.text = [...this.text, ...words(more)];
    this.text = [...this.text, ...await this.server.ask(this, this.text, gen)];
    await this.server.world.sleep(tools);
  }
  async work(times: number, gen: number, more: number, tools = 0.5): Promise<void> { for (let i = 0; i < times; i++) await this.say(gen, more, tools); }
  /** It has grown long: a request of its own sums it up, with `rest` tokens to be read. Then the chat goes on with the summary in place of the
   * old text, after the `start` of that, and with `more` that is added at once. */
  async compact(rest: number, gen: number, more: number, start = this.rules): Promise<void> {
    const who = { name: `summary ${++this.summaries} of ${this.name}`, of: this, boss: this.boss ?? this }, summary = await this.server.ask(who, [["sum this up", 400], ...words(rest)], gen);
    this.text = [...start, ...summary, ...words(more)];
    await this.server.world.sleep(0.5);
  }
}

/* ── the judge ── */
/** What a page says about whose requests they were, held against the truth. Empty = all is right. */
export function mistakes(server: Server, { engine }: Tab): string[] {
  const tasks = engine.stats().tasks, home = new Map<string, number>(), owner = new Map<number, string>(), wrong = new Map<string, number>();
  const note = (what: string) => { wrong.set(what, (wrong.get(what) ?? 0) + 1); }, called = (id?: number) => (id ? owner.get(id) ?? "somebody" : "nobody");
  for (const { who, task, gen, read } of server.jobs) {
    const x = engine.rows.find((r) => r.task === task), name = who?.name ?? "a small request";
    if (x?.gen !== gen || x.read !== read) { note(`${name}: ${x ? "counted wrongly" : "missing"}`); continue; }
    if (!who !== !!x.side) { note(`${name}: taken for ${who ? "a small request" : "a chat"}`); continue; }
    if (!who) continue;
    if (!x.conv) { note(`${name}: given to nobody`); continue; }
    if (!home.has(name)) home.set(name, x.conv);
    if (!owner.has(x.conv)) owner.set(x.conv, name);
    if (called(x.conv) !== name) note(`${name}: given to ${called(x.conv)}`); else if (home.get(name) !== x.conv) note(`${name}: taken for another chat`);
    if (!!x.sum !== !!who.of) note(`${name}: ${x.sum ? "called a summary" : "not called a summary"}`);
  }
  for (const who of new Set(server.jobs.flatMap((j) => j.who ?? []))) {
    const v = tasks.find((t) => t.id === home.get(who.name));
    if (!v || called(v.id) !== who.name) continue;
    if (called(v.boss) !== (who.boss?.name ?? "nobody")) note(`${who.name}: started by ${called(v.boss)}`);
    if (called(v.of) !== (who.of?.name ?? "nobody")) note(`${who.name}: sums up ${called(v.of)}`);
  }
  if (engine.rows.length > server.jobs.length) note("something was counted twice");
  return [...wrong].map(([what, n]) => (n > 1 ? `${what}, ${n} times` : what));
}
/** The tasks as the page lists them: "Main 12 [Main 3, Agent 1 7, Summary 2]". */
export function tasksOf({ engine }: Tab): string {
  const { tasks, short } = engine.taskTable(), team = (t: { who: { name: string }; n: number }) => `${t.who.name} ${t.n}`;
  return [...tasks.toReversed().map((t) => team(t) + (t.team.length ? ` [${t.team.map(team).join(", ")}]` : "")), ...(short ? ["short " + short.n] : [])].join("; ");
}

/** What was in the context: [moment, tokens]. */
export type Course = [at: number, tokens: number][];
/** Writes down four times a second what the slots hold. */
export function watchSlots(world: World): Course {
  const truth: Course = [], look = () => { truth.push([world.now, world.server instanceof Server ? world.server.held() : 0]); world.later(250, look); };
  look();
  return truth;
}
/** What the strip of the shared context says at the end of each of its columns. */
export function stripOf({ from, to, context: c }: Frame): Course {
  const all = (k: number) => Array.from({ length: c!.slots }, (_, s) => c!.sizes[s * c!.columns + k]!).reduce((a, b) => a + b, 0);
  return Array.from({ length: c?.columns ?? 0 }, (_, k) => [from + (k + 1) * (to - from) / c!.columns, all(k)]);
}
/** Where it says something else than what was held within a second or so of that moment. Empty = it is right wherever the truth is known. */
export function wrongIn(strip: Course, truth: Course, seconds = 1.3): string[] {
  return strip.flatMap(([at, says]) => {
    const near = truth.filter(([t]) => Math.abs(t - at) < seconds * 1000).map(([, n]) => n), low = Math.min(...near), high = Math.max(...near);
    return near.length && (says < low * 0.97 - 3000 || says > high * 1.03 + 3000) ? [`${new Date(at).toISOString().slice(11, 19)}: ${Math.round(says)} instead of ${low} to ${high}`] : [];
  });
}

/* ── a story and who sees it ── */
/** A server that has just been started, and a page that watches it from now on. */
export async function begin(o: Options = {}, page: Opened = {}): Promise<{ world: World; server: Server; page: Tab }> {
  const world = new World(), server = new Server(world, o), tab = await world.open(page);
  await world.pass(3);
  return { world, server, page: tab };
}
/** A page that is opened only now and knows nothing yet: the history belongs to an address, and this is another one of the same server. */
export async function openNow(world: World): Promise<Tab> {
  const tab = await world.open({ host: "same-server" });
  await world.pass(3);
  return tab;
}
/** One page is open all the time, the other is opened a minute after the end. */
export async function bothWays(story: (s: Server) => Promise<void>, o: Options = {}): Promise<{ server: Server; watched: Tab; later: Tab }> {
  const { world, server, page: watched } = await begin(o, { hidden: true });
  await world.play(() => story(server));
  await world.pass(60);
  return { server, watched, later: await openNow(world) };
}
