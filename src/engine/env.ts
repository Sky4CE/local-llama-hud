/* What the engine knows about its surroundings, and its only way to talk to the page. A worker has no
 * localStorage, so the page hands over a copy at the start and writes down what the engine wants to keep. */
import type { FromEngine, Params } from "../shared/protocol.ts";

export const env = {
  params: { server: "", key: "", monitor: null, log: null, poll: 1000, bases: [] } as Params,
  store: new Map<string, string>(),
  /** With several tabs open one of them counts and writes. */
  writer: false,
  hidden: false,
  paused: false,
  send: (_message: FromEngine, _transfer?: Transferable[]): void => {},
};
/** The names under which things are stored. They stay as they are: the whole history is under them. */
export const KEYS = {
  stats: () => "local-llama-hud-stats|" + env.params.server,
  events: () => "local-llama-hud-events|" + env.params.server,
  seen: () => "local-llama-hud-events-seen|" + env.params.server,
  mark: () => "local-llama-hud-log-mark|" + env.params.server,
  counters: () => "local-llama-hud-mark|" + env.params.server,
  erased: () => "local-llama-hud-erased|" + env.params.server,
  compacted: () => "local-llama-hud-compacted|" + owner(),
  price: "local-llama-hud-price", cloud: "local-llama-hud-cloud", tips: "local-llama-hud-tips-hidden",
};
/** Whose history it is: one server, one model of its own. */
export const owner = (): string => env.params.server + "||";

export function recall<T>(key: string): T | null {
  try { return JSON.parse(env.store.get(key) ?? "null") as T | null; } catch { return null; }
}
export function keep(key: string, value: unknown): void {
  const text = value === null ? null : typeof value === "string" ? value : JSON.stringify(value);
  if (text === null ? !env.store.has(key) : env.store.get(key) === text) return;
  if (text === null) env.store.delete(key); else env.store.set(key, text);
  env.send({ type: "save", key, value: text });
}
export const hasMonitor = (): boolean => env.params.monitor !== null;
/** A browser takes X-Api-Key along to wherever it is sent on to: with a key it goes nowhere else. */
export const redirect = (): RequestRedirect => (env.params.key ? "error" : "follow");
/** Asked for less often in a tab that nobody looks at. */
export const pollEvery = (): number => (env.hidden ? Math.max(1000, env.params.poll) : env.params.poll);

/** A state that others look at: `bump` when it has changed. */
export const versions = { rows: 0, tasks: 0, stats: 0, events: 0, archive: 0, advice: 0 };
export const bump = (what: keyof typeof versions): void => { versions[what]++; };
