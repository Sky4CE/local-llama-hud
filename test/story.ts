import type { Frame } from "../src/shared/protocol.ts";
import { type Options, Server } from "../tools/llama.ts";
import { type Opened, type Tab, World } from "./world.ts";

/* Stories of a made-up client with the server of tools/llama.ts, who sees them, and the judge: what a page says is held against what really was. */
export { Chat, Server, size, type Text, words } from "../tools/llama.ts";

/* ── the judge ── */
/** What a page says about whose requests they were, held against the truth. Empty = all is right. */
/** How many requests they are about: "main: given to guest, 51 times" is one mistake of the rules, but 51 requests. */
export const inWrongHands = (told: readonly string[]): number => told.reduce((n, text) => n + Number(/, (\d+) times/.exec(text)?.[1] ?? 1), 0);
export function mistakes(server: Server, { engine }: Tab): string[] {
  const tasks = engine.stats().tasks, home = new Map<string, number>(), owner = new Map<number, string>(), wrong = new Map<string, number>();
  const note = (what: string) => { wrong.set(what, (wrong.get(what) ?? 0) + 1); }, called = (id?: number) => (id ? owner.get(id) ?? "somebody" : "nobody");
  /* the numbers of requests begin anew with every start; and what was stopped before there was anything has left no trace */
  const rows = engine.rows.filter((x) => x.t > server.began), jobs = server.jobs.filter((j) => j.to < Infinity && (j.gen || j.read));
  for (const { who, task, gen, read } of jobs) {
    const x = rows.find((r) => r.task === task), name = who?.name ?? "a small request";
    if (x?.gen !== gen || x.read !== read) { note(`${name}: ${x ? "counted wrongly" : "missing"}`); continue; }
    if (!who !== !!x.side) { note(`${name}: taken for ${who ? "a small request" : "a chat"}`); continue; }
    if (!who) continue;
    if (!x.conv) { note(`${name}: given to nobody`); continue; }
    if (!home.has(name)) home.set(name, x.conv);
    if (!owner.has(x.conv)) owner.set(x.conv, name);
    if (called(x.conv) !== name) note(`${name}: given to ${called(x.conv)}`); else if (home.get(name) !== x.conv) note(`${name}: taken for another chat`);
    if (!!x.sum !== !!who.of) note(`${name}: ${x.sum ? "called a summary" : "not called a summary"}`);
  }
  for (const who of new Set(jobs.flatMap((j) => j.who ?? []))) {
    const v = tasks.find((t) => t.id === home.get(who.name));
    if (!v || called(v.id) !== who.name) continue;
    if (called(v.boss) !== (who.boss?.name ?? "nobody")) note(`${who.name}: started by ${called(v.boss)}`);
    if (called(v.of) !== (who.of?.name ?? "nobody")) note(`${who.name}: sums up ${called(v.of)}`);
  }
  if (rows.length > jobs.length) note("something was counted twice");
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
  const world = new World(), server = new Server(world, o);
  world.server = server;
  const tab = await world.open(page);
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
