/* What the engine and the page tell each other. The page asks for a stretch of time and the widths of its
 * charts; the engine answers with exactly what is to be drawn there. Arrays go over without being copied. */
import { MINUTE } from "./base.ts";
import type { Reading } from "./sensors.ts";

export interface Params { server: string; key: string; monitor: string | null; log: string | null; poll: number; bases: string[] }
export type Id = number | string;
export type Floats = Float32Array<ArrayBuffer>;

/* ── page → engine ── */
/** Seconds, or from the first request after a longer pause up to now. */
export type Period = number | "run";
export interface View {
  period: Period;
  /** A stretch picked with the mouse; replaces the period. `live`: it ends at the present and moves on with it, only its length counts. */
  range: { from: number; to: number; live?: boolean } | null;
  /** Widths in device pixels. */
  stage: number; spark: number;
  /** The large chart, if it is open. */
  big: { id: string; width: number } | null;
  /** Only the requests of one conversation. */
  only: Id | null;
  sort: { key: string; down: boolean };
  log: boolean; sensors: boolean;
}
export type Question =
  | { about: "request"; t: number }
  | { about: "task"; id: number; width: number }
  /** The settings of the last request in a slot. */
  | { about: "slot"; id: number }
  /** The averages of all charts while these ran: a request, a task with its team, or a stretch of time. */
  | { about: "span"; t?: number; ids?: number[]; from?: number; to?: number };
export type Order =
  | { do: "rename"; id: number; name: string } | { do: "note"; id: number; note: string }
  | { do: "erase" } | { do: "clearEvents" } | { do: "seenEvents" } | { do: "hideAdvice"; id: string };
export type ToEngine =
  | { type: "start"; params: Params; store: [string, string][]; writer: boolean; hidden: boolean; view: View }
  | { type: "view"; view: View }
  | { type: "set"; poll?: number; paused?: boolean; hidden?: boolean; writer?: boolean }
  | { type: "store"; key: string; value: string | null }
  | { type: "ask"; id: number; question: Question }
  | { type: "order"; order: Order }
  | { type: "flush" };

/* ── engine → page ── */
/** no: 0 = a main chat, 1… = its agents, -1 = some agent, -2 = a summary, -3 = new, -4 = a small request beside a conversation */
export interface Person { id: Id | null; name: string; no: number }
export type SlotState = "read" | "gen" | "hold" | "free";
/** `steps` = a second, worked out from those of the request before it: the server tells them only at the end. */
export interface SlotNow { slot: number; task: number; state: SlotState; who: Person | null; gen: number; read: number; ctx: number; tps: number; steps: number | null; share: number | null; left: number | null }
export interface HealthNow { kind: string; level: "bad" | "warn" | "info" | ""; label: string; sub: string; more: string; soft: string }
export interface CrowdNow { need: number; ctx: number; list: Person[]; sizes: number[]; agents: number; each: number; main: number | null; at: number; now: boolean; free: number | null }
export interface Live {
  type: "live"; now: number;
  phase: "generating" | "reading" | "working" | "idle"; gen: number | null; read: number | null;
  slots: SlotNow[]; slotCount: number; nCtx: number; waiting: number;
  /** What lies in the context at this moment, how much there is room for in all, and how fast the last answer was: whatever stretch the page shows, and also while nobody looks at it. */
  held: number; room: number; last: number | null;
  health: HealthNow; activity: string;
  /** The answer of now, or the last one of the minute before, is much slower than usual: by how much, and why. */
  slow: string;
  /** Tokens that went through the model since it is counted, up to this moment. */
  total: number; connected: "starting" | "on" | "off"; wrongKey: boolean; noMetrics: boolean; log: boolean;
  crowd: CrowdNow | null;
  hour: HourNow;
}
export interface HardwareNow { type: "hardware"; reading: Reading | null; seenAt: number; failed: boolean; all: { device: string; name: string; type: string; text: string; silent: boolean }[] | null }

/** Moments in ms since the left edge; NaN in v ends a line. */
export interface Curve { t: Floats; v: Floats; hi?: Floats; lo?: Floats }
export interface Facts { avg: number; hi: number; lo: number; n: number }
export interface SpeedSide { curve: Curve; facts: (Facts & { per: number; many: number }) | null; last: { t: number; v: number; many: number } | null; /** In percent against the period before, and the speed it had. */ change: number | null; before: number | null }
/** Segments of a line: [from, to, …] with their kind and what they belong to (index into `refs`, or -1; of a pause how long it was as a whole, in ms and below zero: it may have begun before the picture).
 * `pace` tells how fast it was generating, piece by piece: [from, to, tokens per second, …]. */
export interface LaneData { who: Person; full: string; ids: Id[]; spans: Floats; kinds: Uint8Array<ArrayBuffer>; refs: Int32Array<ArrayBuffer>; pace: Floats; gen: number; ms: number; n: number;
  /** Over days, and where there are too many requests to tell each of them (only then `refs` is empty): what was written in every step of the curve: [from when, to when, tokens per second on average, the largest text, …]. */
  blocks?: Floats }
export const enum Seg { read = 0, gen = 1, hold = 2, agents = 3, summary = 4, tools = 5 }
export interface RequestRef { t: number; task: number | null; gen: number; read: number; cached: number; tps: number; readSec: number; ctx: number; sec: number; on: boolean;
  /** Of one that still runs, or of which the edges of the picture cut something off: for how many ms it has read and written in all, how much of both comes after the right edge, and
   * how many tokens it had written before anybody looked. */
  whole?: { read: number; gen: number; readLater: number; genLater: number; before: number };
  /** From where to where its pieces lie in the `pace` of its lane: two of one person may run side by side. */
  looks?: readonly [from: number, to: number];
  /** Several in one, where there is no log: about so many, and its tokens are those of all of them. */
  n?: number }
export interface ContextData { columns: number; slots: number; sizes: Floats; owners: Uint8Array<ArrayBuffer>; people: Person[]; limit: number; /** Column by column, where it was another one. */ limits?: Floats | undefined; most: number }
export interface Kpis {
  context: { used: number; nCtx: number; left: number | null; peak: number; agents: boolean; now: { who: Person; size: number }[] };
  cache: { cached: number; prompt: number; lostTok: number; lostSec: number; lostN: number; why: string; by: Record<string, number> };
  draft: { accepted: number | null; perStep: number | null; steps: number | null; pace: number | null; each: boolean;
    /** How often the 1st, 2nd, 3rd… guess was kept, in percent of the steps; `ever` = since the server was started, as nothing in this period could be watched. */
    kept: number[]; ever: boolean };
  time: { read: number; gen: number; hold: number; tools: number };
  tokens: { gen: number; read: number; cached: number; all: number; allGen: number; allRead: number; allCached: number; today: number; since: string; days: number[] };
  energy: { wh: number | null; per1k: number | null; whPeriod: number | null };
  requests: number;
}
export interface SensorData { curve: Curve; facts: Facts | null }
/** How fast it usually was, as lines of [context, speed, …]: `many` = of those that ran alone, of 2, 3, 4 and more at once, `past` = of
 * those that ran alone, one for every part of the time, with a moment from the middle of it. An empty line: too few to say. */
export interface Usual { many: number[][]; past: { t: number; line: number[] }[] }
/** The finished requests of the period as points, the newest 5,000 of `all`. `t` = when it ended, `sec` = how long it took, `par` = how many ran
 * at once, `talk` = whose it is: an index into `talks`, one for every conversation. Those that belong to none share one whose `id` is null. */
export interface MapPoint { all: number; usual: { tps: Usual; steps: Usual }; ctx: Floats; tps: Floats; steps: Floats; sec: Floats; par: Uint8Array<ArrayBuffer>; t: Float64Array<ArrayBuffer>; talk: Uint16Array<ArrayBuffer>; talks: Person[] }
/** The small charts in the tiles: one stem for every request, or columns that each stand for a stretch of time. */
export interface MiniChart { id: string; kind: "stems" | "columns" | "parts"; curve: Curve; step: number; parts?: Floats[]; end?: number }
/** `parts`: every column is made of several, one list for each of them; the curve is their sum. Of "split" they are writing, reading, paused and
 * the client's tools, each in percent of the stretch of time that the column stands for, see `wholeOf`. The last one ends at `end`, the present: a long
 * chart is up to half a minute ahead of it. */
export interface BigChart { id: string; kind: "line" | "stems" | "dots" | "columns" | "parts"; curve: Curve; facts: Facts | null; step: number; count?: Floats; parts?: Floats[]; end?: number }
/** What the percent of such a column are percent of. It stands for `step` ms, and `ms` of them are in the picture: the present cuts the last one, the left edge the first.
 * While a run goes on, columns of up to two minutes are full, the last one too: every pause in it counts. Of longer ones few are full. Measured by
 * its first minutes the last one would be at 100% and press all others flat, so it is measured by its whole length and grows until it is over. */
export const wholeOf = (step: number, ms: number): number => (step > 2 * MINUTE ? step : Math.max(1, ms));
export interface Frame {
  type: "frame"; from: number; to: number; live: boolean; long: boolean; label: string; run: boolean; first: number;
  /** Which choice of the page it answers: the period and the range. */
  view: string;
  gen: SpeedSide; read: SpeedSide;
  lanes: LaneData[]; refs: RequestRef[]; context: ContextData | null; waiting: Floats;
  busy: number;
  /** Seconds of this period in which the server is known to have been on. */
  known: number;
  kpis: Kpis; map: MapPoint; big: BigChart | null;
  /** null: the same as before. They change once a second at most, so they are not worked out and drawn with every picture. */
  sensors: (SensorData | null)[] | null;
  minis: MiniChart[] | null;
}

export interface TaskRow {
  id: number; name: string; who: Person; start: number; last: number; n: number; gen: number; read: number; cached: number; sec: number; wh: number;
  ctx: number; nCtx: number; packed: number; state: "running" | "full" | "refused" | "cut" | "circles" | "nearly" | "";
  team: TaskRow[]; ids: number[]; sums: number; agents: number;
  /** For the small picture: forty columns from its first request to its last, how many of them were at work there on average. */
  work: Floats;
}
export interface RequestRow {
  t: number; n: number; who: Person | null; tps: number; gen: number; prompt: number; cached: number | null; ctx: number; nCtx: number; draft: number | null; wait: number; sec: number; hold: number;
  stopped: string; side: boolean; slow: string; lost: string; paused: boolean;
}
export interface DayRow { key: string; from: number; to: number; n: number; gen: number; read: number; cached: number; tps: number; sec: number; wh: number; away: number }
export interface SettingRow { id: number; from: number; to: number; text: string; note: string; all: string; n: number; tps: number; mean: number; aloneN: number; change: number | null; steps: number | null; stepChange: number | null; prompt: number | null; draft: number | null; wh1k: number | null; first: boolean }
export interface EventRow { t: number; end: number; level: "bad" | "warn" | "info"; label: string; text: string; fresh: boolean }
export interface AdviceRow { id: string; level: "warn" | "info"; value: string; title: string; text: string; todo: string; tile: string }
/** The present hour up to this moment, together with what is running: the table of the hours counts a request only when it has
 * ended. `before` = the time of the hour before it, for what is running may have begun in there. */
export interface HourNow { from: number; gen: number; read: number; cached: number; sec: number; tools: number; n: number; before: { from: number; sec: number; tools: number } }
/** Days × hours, the newest day last: tokens, seconds of work, and seconds in which only the client was at work. */
export interface Activity { days: number[]; gen: Floats; read: Floats; cached: Floats; sec: Floats; tools: Floats; n: Floats }
export interface ServerInfo { model: string; build: string; ctx: number; slots: number; started: number | null; args: [string, string][]; lora: string; facts: [string, string][]; asleep: boolean }
/** What a slot does and what of the context it holds, also while it has nothing to do. */
export interface SlotRow { id: number; state: SlotState; who: Person | null; holds: number; nCtx: number; task: number | null; read: number; cached: number; gen: number; tps: number; last: number | null }
/** What the server has counted since it was started. */
export interface Counters { read: number; readSec: number; cached: number; gen: number; genSec: number; decodes: number; busy: number; most: number; waiting: number; paused: number }
export type Table =
  | { name: "tasks"; tasks: TaskRow[]; short: TaskRow | null }
  | { name: "requests"; rows: RequestRow[]; /** There are more than these. */ cut: boolean; count: number; all: number; people: number; only: Person | null; draft: boolean }
  | { name: "days"; days: DayRow[] } | { name: "settings"; rows: SettingRow[] } | { name: "events"; events: EventRow[]; fresh: number; worst: string }
  | { name: "advice"; list: AdviceRow[] } | { name: "activity"; activity: Activity } | { name: "server"; info: ServerInfo }
  | { name: "slots"; slots: SlotRow[]; /** The server was started without --slots. */ off: boolean; counters: Counters | null };
export interface LogLine { id: number; t: number | null; at: number | null; level: string; text: string; times: number; mark: boolean; early: boolean }
export interface RequestDetail { slow: string; items: [label: string, text: string, wide: boolean][]; from: number; to: number; curve: Curve | null }
export interface TaskDetail { items: [label: string, text: string, hint: string][]; jumps: { t: number; d: number }[]; from: number; to: number; parts: { kind: number; from: number; to: number; ctx0: number; ctx1: number; t: number; n: number; tps: number }[]; breaks: number; breakSec: number; sums: Record<string, number> }
/** `rows` = the requests in it by their moment, `talks` = whose they are; empty if there are too many to light up.
 * Of sensors that can get into the red (heat, memory) `sensors` has the highest value, of all others the average. */
export interface SpanFacts { from: number; to: number; spans: number[]; gen: number | null; read: number | null; busy: number; sensors: (number | null)[]; one: boolean; rows: number[]; talks: Id[];
  /** For the tiles, by the names of their small charts. */
  tiles: Record<string, number> }
export interface SlotDetail { params: [string, string][] }
export type Answer = RequestDetail | TaskDetail | SpanFacts | SlotDetail | null;
/** A run is over, or what happened while nobody was watching. */
export interface Note { kind: "run" | "away"; from: number; to: number; n: number; gen: number; read: number; cached: number; sec: number; tps: number; agents: number; lostSec: number; why: string }
export type FromEngine =
  | Live | HardwareNow | Frame
  | { type: "table"; table: Table }
  | { type: "save"; key: string; value: string | null }
  | { type: "answer"; id: number; answer: Answer }
  | { type: "log"; reset: boolean; lines: LogLine[]; dropped: number[]; last: LogLine | null }
  | { type: "note"; note: Note }
  | { type: "sound"; tune: "done" | "notice" | "alarm" }
  | { type: "failed"; text: string };
