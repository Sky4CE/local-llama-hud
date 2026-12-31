import { Chance, type Clock } from "./clock.ts";
import { Computer } from "./computer.ts";
import { Chat, type Job, type Options, type Reply, reply, Server, words } from "./llama.ts";

/* What a client can do with a server, and what can go wrong with both: scenes for the demo ("npm run demo -- <scene>") and for the tests. Each of them
 * shows a part of the page that is seen only then. They are the same every time, and nobody in them knows that time does not really pass. */

/** The instructions that every chat of the client begins with, the shorter ones of its agents, and those of somebody else's client. */
const MAIN = words(26_000), AGENT = words(8200), OTHER = words(11_000);

export class Stage {
  readonly clock: Clock;
  readonly chance: Chance;
  readonly computer = new Computer();
  server: Server;
  /** Nobody is there, or somebody takes the call and says nothing. */
  line: "open" | "refused" | "silent" = "open";
  /** Told what is going on now. */
  onTell: (text: string) => void = () => {};
  private readonly o: Options;
  private chat: Chat | null = null;
  constructor(clock: Clock, o: Options = {}, seed = 7) {
    this.clock = clock;
    this.chance = new Chance(seed);
    this.o = { context: 409_600, draft: 2, lively: this.chance, ...o };
    this.server = new Server(clock, this.o);
    this.computer.old = !!o.older;
  }
  /** Everything that the page can ask for; null = there is no answer at all, "silent" = it never comes. */
  answer(path: string, method: string, range?: string, key?: string): Reply | "silent" | null {
    if (path === "/data.json") return this.computer.on ? reply(JSON.stringify(this.computer.look(this.clock.now, { ...this.server.busy, loaded: this.server.loaded })), 200, { "Content-Type": "application/json" }) : null;
    this.feel();
    return this.line === "open" ? this.server.answer(path, method, range, key) : this.line === "silent" ? "silent" : null;
  }
  /** What the computer is like the server feels. */
  private feel(): void { const { drag } = this.computer; if (this.server.drag !== drag) { this.server.drag = drag; this.server.settle(); } }
  tell(text: string): void { this.onTell(text); }
  sleep(seconds: number): Promise<void> { return this.clock.sleep(seconds); }
  /** The chat that goes on from one run to the next, until it has become too long. */
  get main(): Chat {
    if (!this.chat || this.chat.server !== this.server || this.chat.text.reduce((n, [, t]) => n + t, 0) > this.server.context * 0.4) this.chat = new Chat(this.server, "main " + this.clock.now, MAIN, this.chance.whole(2000, 5000));
    return this.chat;
  }
  /** The server is closed, or goes down with an error, and is started again with these settings. */
  async restart(away: number, o: Options = {}, error = ""): Promise<void> {
    const before = this.server;
    before.close(error);
    this.line = "refused";
    await this.sleep(away);
    this.server = new Server(this.clock, { ...this.o, loads: 7000, ...o, before });
    this.line = "open";
    await this.sleep((o.loads ?? 7000) / 1000 + 1);
  }
}

/* ── what happens on a good day ── */
type Act = (s: Stage) => Promise<void>;
/** The chat thinks, some agents work side by side, the chat reads what they have found out and answers. */
const team = (many: number): Act => async (s) => {
  const { chance: c, main } = s;
  await main.say(c.whole(1000, 1500), c.whole(300, 900), 1.5);
  await main.say(c.whole(900, 1300), 900, 1);
  await Promise.all(Array.from({ length: many }, async (_, i) => {
    await s.sleep(i * 0.4);
    const a = new Chat(s.server, `agent ${i + 1} at ${s.clock.now}`, AGENT, c.whole(800, 2300), main);
    await a.say(c.whole(500, 1200), 0, c.between(0.6, 2.1));
    for (let k = c.whole(7, 12); k; k--) await a.say(c.whole(350, 1300), c.whole(600, 3100), c.between(0.6, 2.1));
  }));
  await main.say(c.whole(1400, 2300), c.whole(2500, 6000), 0);
};
/** One chat with its tools: files, commands, the network. */
const tools: Act = async (s) => { const { chance: c, main } = s; for (let k = c.whole(9, 15); k; k--) await main.say(c.whole(150, 1100), c.whole(200, 4200), k > 1 ? c.between(0.4, 9) : 0); };
/** Quick questions, each a chat of its own that gets a name from a small request beside it. */
const questions: Act = async (s) => {
  const { chance: c } = s;
  for (let k = 0; k < 3; k++) {
    const q = new Chat(s.server, `question ${k} at ${s.clock.now}`, OTHER, c.whole(600, 1600)), first = q.say(c.whole(500, 1400), 0, 0);
    await s.sleep(2.5);
    await s.server.ask(null, [["name this chat", 260], ...words(c.whole(80, 700))], c.whole(6, 24));
    await first;
    await s.sleep(c.between(6, 20));
    if (k) await q.say(c.whole(200, 900), c.whole(30, 300), c.between(4, 12));
  }
};
/** Two people at the same time, and neither has started the other. */
const pair: Act = async (s) => {
  const { chance: c, main } = s, guest = new Chat(s.server, "guest " + s.clock.now, OTHER, 900);
  const talk = async (who: Chat, times: number) => { for (let k = times; k; k--) await who.say(c.whole(300, 1500), c.whole(200, 2500), c.between(1, 6)); };
  await Promise.all([talk(main, 8), s.sleep(3).then(() => talk(guest, 7))]);
};
/** An agent reads so much that the client has its text summed up by a request of its own and goes on with the summary. */
const summary: Act = async (s) => {
  const { chance: c, main } = s, a = new Chat(s.server, "reader " + s.clock.now, AGENT, 1500, main);
  await main.say(900, 700, 1);
  for (let round = 0; round < 2; round++) {
    for (let k = 0; k < 7; k++) await a.say(c.whole(250, 700), k || round ? c.whole(6000, 13_000) : 0, c.between(0.5, 1.5));
    /* the client keeps what was said last as it was */
    await a.compact(c.whole(17_000, 24_000), c.whole(2600, 3400), c.whole(16_000, 22_000));
  }
  await a.say(700, 1500, 0.5);
  await main.say(1500, 3000, 0);
};
const DAY: readonly Act[] = [team(3), tools, team(2), questions, team(3), pair, summary];
/** One after the other, with a pause of more than two minutes: what comes after it is a new run. */
let turn = 0;
const work: Act = async (s) => { await DAY[turn++ % DAY.length]!(s); await s.sleep(s.chance.between(130, 150)); };

/* ── what goes wrong ── */
const last = (s: Stage): Job => s.server.jobs.at(-1)!;
/** Requests one after the other, that have the graphics card for themselves: how fast it is when all is well. */
const alone = async (s: Stage, times: number, chat = new Chat(s.server, "alone " + s.clock.now, OTHER, 700)): Promise<Chat> => { const { chance: c } = s; for (let k = 0; k < times; k++) await chat.say(c.whole(700, 1500), c.whole(150, 600), 0.7); return chat; };
/** More than the slots and the context can take: some wait for a slot, others are paused and read again. */
const crowd: Act = async (s) => {
  const { chance: c, main, server } = s, part = server.context / server.slots.length;
  await main.say(700, 600, 0.5);
  await Promise.all(Array.from({ length: server.slots.length + 2 }, async (_, i) => {
    await s.sleep(i * 0.7);
    const a = new Chat(server, `large ${i} at ${s.clock.now}`, AGENT, Math.round(part * c.between(0.55, 0.75)), main);
    for (let k = 0; k < 4; k++) await a.say(c.whole(1200, 2600), k ? Math.round(part * c.between(0.08, 0.16)) : 0, 0.5);
  }));
  await main.say(900, 3000, 0);
};
/** A chat that does not fit any more: first an answer is cut off, then a request is refused. */
const full: Act = async (s) => {
  const { server } = s, chat = new Chat(server, "endless " + s.clock.now, OTHER, Math.round(server.context * 0.5));
  await chat.say(900, 0, 1);
  await chat.say(900, Math.round(server.context * 0.36), 1);
  /* whatever it is asked to write: there is no room for more */
  await chat.say(server.context, 500, 4);
  await chat.say(800, 3000, 25);
};
/** The model gets stuck in the middle of an answer, until the client gives up. */
const stuck: Act = async (s) => {
  const chat = await alone(s, 2), answer = chat.say(3000, 400, 0, { hangs: true });
  await s.sleep(75);
  s.server.stop(last(s));
  await answer;
  await s.sleep(5);
};
/** Eight equal answers in a row, and one that does not want to end. */
const circles: Act = async (s) => {
  const chat = await alone(s, 1);
  for (let k = 0; k < 9; k++) await chat.say(240, 310, 0.6);
  await chat.say(9000, 500, 3);
};
/** The client changes its mind, a stranger tries a wrong key, and the server makes a mistake. */
const errors: Act = async (s) => {
  const chat = await alone(s, 3), half = chat.say(3000, 2000, 1);
  await s.sleep(6);
  s.server.stop(last(s));
  await half;
  for (let k = 0; k < 3; k++) { s.server.say("W srv  middleware_va: unauthorized: Invalid API Key"); await s.sleep(1); }
  const broken = chat.say(2000, 500, 1);
  await s.sleep(3);
  s.server.stop(last(s), "failed to process image: invalid input batch");
  await broken;
  await chat.say(500, 300, 5);
};
/** Texts that were in the cache have to be read again: the client has changed them, or they were pushed out. */
const again: Act = async (s) => {
  const { chance: c } = s, one = new Chat(s.server, "one " + s.clock.now, OTHER, 17_000), two = new Chat(s.server, "two " + s.clock.now, MAIN, 9000);
  for (let k = 0; k < 6; k++) {
    await one.say(c.whole(400, 700), c.whole(900, 2500), 1);
    /* the first answer is sent back with other words, such as a list of files that has changed */
    if (k % 3 === 2) one.text = [...one.text.slice(0, 2), ...words(900), ...one.text.slice(3)];
  }
  await s.sleep(12);
  for (let k = 0; k < 3; k++) {
    await two.say(c.whole(400, 700), 1200, 2);
    s.server.forget();
    await one.say(c.whole(400, 700), 1200, 2);
  }
  await s.sleep(4);
};
/** Something else uses the graphics card, then it gets too hot, then the model has no room on it any more. */
const slow: Act = async (s) => {
  const { computer: pc } = s, chat = await alone(s, 8), more = (times: number) => alone(s, times, chat);
  s.tell("another program uses the graphics card");
  pc.other = 55;
  await s.sleep(25);
  await more(2);
  pc.other = 0;
  s.tell("the graphics card gets too hot");
  pc.hot = true;
  await more(8);
  pc.hot = false;
  await s.sleep(30);
  s.tell("a part of the model lies in ordinary memory");
  pc.spill = 5.5;
  await more(3);
  pc.spill = 0;
  await s.sleep(5);
};
/** Closed and started again, each time with other settings: the page compares them. */
const SETTINGS: readonly Options[] = [{ draft: 3 }, { draft: 2, args: "-ctk q8_0 -ctv q8_0" }, { draft: 2, context: 262_144 }, {}];
let start = 0;
const restart: Act = async (s) => { await alone(s, 6); await s.restart(5, SETTINGS[start++ % SETTINGS.length]); await alone(s, 6); await s.sleep(5); };
/** It goes down with an error while three requests run, and is away for most of a minute. */
const crash: Act = async (s) => {
  const chats = [1, 2, 3].map((k) => new Chat(s.server, `lost ${k} at ${s.clock.now}`, OTHER, 3000 * k).say(6000));
  await s.sleep(9);
  await s.restart(40, {}, "ggml_backend_cuda_buffer_type_alloc_buffer: allocating 1240.00 MiB on device 0: cudaMalloc failed: out of memory");
  await Promise.all(chats);
  await alone(s, 3);
};
/** It takes every call and answers none of them. */
const silence: Act = async (s) => { const chat = await alone(s, 2); await s.sleep(3); s.line = "silent"; await s.sleep(35); s.line = "open"; await alone(s, 2, chat); await s.sleep(5); };
/** The sensors are away for a while, and come back without the rights to look at the processor. */
const blind: Act = async (s) => { const { computer: pc } = s; pc.on = false; const chat = await alone(s, 5); pc.on = pc.guest = true; await alone(s, 6, chat); pc.guest = false; await s.sleep(5); };
/** Nobody has asked for anything for a long time: the model is unloaded, and the next request loads it again. */
const sleep: Act = async (s) => { if (!s.server.sleeps) await s.restart(4, { sleeps: 20 }); await alone(s, 2); await s.sleep(50); await alone(s, 3); };

export interface Scene { about: string; play: Act; server?: Options; /** What has happened before somebody looks at it, if it is more than `some`, and how far into the scene that is. */ before?: Act; lead?: number }
/** Something has happened already, whatever comes then. */
export const some: Act = async (s) => { await tools(s); await s.sleep(20); };
const TROUBLES: readonly [string, Act][] = [["slow", slow], ["again", again], ["crowd", crowd], ["errors", errors], ["circles", circles], ["stuck", stuck], ["restart", restart], ["full", full], ["crash", crash], ["silence", silence], ["blind", blind], ["sleep", sleep]];
const SMALLER: Options = { context: 131_072 };
export const SCENES: Record<string, Scene> = {
  work: { about: "a good day without end: a chat with agents, with tools, two people at once, summaries (this one is played if none is named)", play: work, before: async (s) => { turn = 0; for (let k = 0; k < 4; k++) await work(s); }, lead: 15 },
  all: { about: "everything below that goes wrong, one after the other: about 25 minutes", play: async (s) => { for (const [name, act] of TROUBLES) { s.tell(name + ": " + SCENES[name]!.about); await act(s); await s.sleep(12); } } },
  crowd: { about: "more requests than slots and more text than the context holds: some wait, others are paused", play: crowd, server: SMALLER },
  full: { about: "an answer is cut off at the end of the context, then a request is refused", play: full, server: SMALLER },
  again: { about: "texts are read again: pushed out of the cache, or changed by the client", play: again },
  slow: { about: "another program on the graphics card, then heat, then too little memory", play: slow },
  stuck: { about: "the model hangs in the middle of an answer", play: stuck },
  circles: { about: "eight equal answers in a row, then a very long one", play: circles },
  errors: { about: "a request is stopped, a wrong key, a mistake of the server", play: errors },
  restart: { about: "closed and started again with other settings", play: restart },
  crash: { about: "the server goes down with an error and is away for a while", play: crash },
  silence: { about: "the server takes every call and does not answer", play: silence },
  blind: { about: "the sensors go away, and come back without those of the processor", play: blind },
  sleep: { about: "the model is unloaded after twenty seconds of rest, and comes back with the next request", play: sleep, server: { sleeps: 20 } },
  many: { about: "16 slots and ten agents at once", play: async (s) => { await team(10)(s); await s.sleep(10); }, server: { slots: 16 } },
  one: { about: "a single slot, and nothing is guessed ahead", play: async (s) => { await tools(s); await s.sleep(20); await questions(s); await s.sleep(20); }, server: { slots: 1, draft: 0, context: 65_536 } },
  apart: { about: "every slot has a context of its own: started without --kv-unified", play: async (s) => { await pair(s); await team(3)(s); await s.sleep(20); }, server: { apart: true, context: 65_536 } },
  plain: { about: "a server that hands out no log: only its counters are left", play: work, server: { silent: true } },
  older: { about: "the same with an old build that says nothing about its cache, and with an old LibreHardwareMonitor", play: work, server: { silent: true, older: true, draft: 0 } },
  bare: { about: "started without --metrics", play: work, server: { noMetrics: true } },
  key: { about: 'it asks for an API key: "demo"', play: work, server: { key: "demo" } },
};

/** So many days before now, with nights and with days on which not much happens: for the long periods. Up to a few minutes before `until`. */
export async function days(s: Stage, until: number): Promise<void> {
  const { chance: c } = s, hour = () => new Date(s.clock.now).getHours();
  let rest = 0;
  while (s.clock.now < until - 45 * 60_000) {
    const h = hour(), early = h < 8 || h >= 23;
    if (early || rest > 0) { rest = Math.max(0, rest - 1); await s.sleep(Math.min(3600, Math.max(60, (until - 45 * 60_000 - s.clock.now) / 1000))); continue; }
    for (let k = c.whole(1, 5); k && s.clock.now < until - 45 * 60_000; k--) { await c.one(DAY)(s); await s.sleep(c.between(130, 600)); }
    rest = c.next() < 0.12 ? c.whole(8, 20) : c.whole(0, 2);
  }
}
