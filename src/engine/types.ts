/* What the engine keeps. The stored shapes (Row, Bucket, Stats, LogEvent) stay as they are,
 * so the history goes on; every field that was ever written may be there or not. */
import type { Options } from "./options.ts";

export type Id = number | string;
/** Why text that had been processed before was processed again. */
export type LostWhy = "full" | "changed" | "gone" | "answer" | "point" | "";
export interface Lost { tok: number; sec: number; why?: LostWhy; at?: number }
export interface Slow { usual: number; why: string }
/** The speed piece by piece: [ms before the end, speed up to then, …]; seen = second by second, else from the log. */
export interface Pace { gen?: number[]; read?: number[]; seen?: 1 }
export interface Sensors { load: number | null; power: number | null; temp: number | null; vram: number | null; shared: number | null; clock: number | null; wh: number | null }

/** One finished request. */
export interface Row {
  t: number; n: number; gen: number; tps: number; read: number; readSec: number; cached: number | null;
  draft: number | null; ctx: number | null; nCtx: number | null; task: number | null; slot: number | null;
  log?: string; acc?: number; steps?: number; pos?: number[]; params?: Record<string, unknown> | null;
  hold?: number; holds?: [number, number][]; stopped?: "error" | "client"; pace?: Pace;
  par?: number; share?: number; hw?: Sensors | null; run?: number | null; side?: boolean;
  lost?: Lost | null; slow?: Slow | null; paused?: number;
  conv?: number | null; boss?: number; sum?: 1;
  /** Only where `ctx` is not known: the largest text that was seen in a slot in the minute before. */ most?: number;
}
/** A conversation: a main chat, an agent that it started (boss) or a summary (kind). */
export interface Task {
  id: number; name: string; start: number; last: number; n: number; first: number; prompt: number; ctx: number; nCtx: number | null;
  gen: number; read: number; cached: number; genSec: number; readSec: number; wh: number; grow: number[]; gens: number[]; waits: number[]; packed: number;
  refused: { t: number; n: number } | null; boss?: number; batch?: number; kind?: "summary"; of?: number; used?: 1;
  log?: string; slot?: number | null; task?: number | null;
}
export interface DayTotals { n: number; gen: number; genSec: number; read: number; readSec: number; cached: number; lostSec: number; wh: number; away?: number; agentSec?: number }
export interface Settings { model: string | null; ctx: number | null; slots: number | null; spec: string | null; build: string | null; args?: Options }
/** One start of the server, or one set of settings. b = by context size: [tokens, seconds, requests, steps, seconds, requests] */
export interface SettingsRow {
  id: number; cfg: Settings; note: string; total: number; n: number; gen: number; genSec: number; read: number; readSec: number;
  draft: number; draftGen: number; wh: number; whGen: number; last: number; b: Record<string, number[]>; log?: string; from?: number;
}
export interface Away { from: number; to: number; gen: number; genSec: number; read: number; readSec: number; cached: number }
export interface Stats {
  days: Record<string, DayTotals>; runs: SettingsRow[]; tasks: Task[]; hours: Record<string, number[]>; away: Away[];
  all: { since: string; n: number; gen: number; read: number; cached: number }; chained?: number; paced?: number;
}
export type Level = "bad" | "warn" | "info";
export interface LogEvent { t: number; end: number; kind: string; level: Level; label: string; text: string; hw?: boolean; peak?: number }

/** A minute (later five) of the long history: values by series, see archive.ts. */
export interface Bucket { t: number; w: number; s: Record<string, number[]> }

/* ── the log ── */
export interface Line { id: number; at: number | null; level: string; text: string; run: LogRun | null; pos: number; job?: string; progress?: boolean; early?: boolean; times?: number; mark?: boolean }
export interface Hold { from: number; to?: number }
/** A request as the log tells it, moments in ms since the start of the server. */
export interface LogRequest {
  task: number; slot: number; at: number; pick: { sim: number; keep: number } | null; /** So much of its prompt was taken over from another request that was at work. */ given?: number; had: number; after: number | null; held: [number, number | null][];
  holds: Hold[]; again: number; marks: { gen: number[]; read: number[] }; share: [number, number] | null;
  readMs?: number; read?: number; genMs?: number; gen?: number; acc?: number; drafted?: number; said?: { at: number; gen: number; tps: number };
  ctx?: number; done?: number; others?: number[]; error?: string;
}
export interface LogSlot { ctx: number; task: number | null; pick: { sim: number; keep: number } | null; busy?: boolean; /** When its last request ended, and that its text left the context when another one began. */ done?: number; left?: boolean }
export interface Sums { gen: number; genSec: number; read: number; readSec: number; cached: number; drafted: number; acc: number; most: number }
/** One start of the server, as its log tells it. */
export interface LogRun {
  id: string; pos: number; lastAt: number; tail: Line[]; ready?: boolean;
  /** The last line that was read and where it begins: the next look asks for it once more, for in the log of another start another one stands there. */
  end?: { raw: string; from: number };
  from: number; to: number; guess: number | null; start: number | null; counted: number | null;
  /** Stretches of time in which was counted without the log. */
  plain: [from: number, to: number][];
  slots: Record<string, LogSlot>; open: Record<string, LogRequest>; detailed: boolean; clean: boolean;
  nSlots: number | null; nCtx: number | null; unified?: boolean; model: string; args: Options | null; sums: Sums;
  /** Texts that had to leave the context: request -> how long after its end, in ms. Told that way and not as a time,
   * because `start` is corrected now and then and the requests keep the time they were given first. */
  gone: Map<number, number>;
  /** The same for slots that had nothing to do when another request began. With one context for all of them the server
   * moves their texts out of it then, unless `keeps`: one of them was found with its text later. */
  idle: Map<number, number>; keeps?: boolean;
  /** Texts that another request has written over in their slot. The server saves one in RAM only if it would lose more than half of it. */
  lost: Set<number>;
  /** Texts with which another request has gone on, and when: whose they are, he is at work again. */
  went: Map<number, { at: number; by: number }>;
  /** The first request of which the log told the beginning: of a very long log only the end is read. */
  first?: number;
}
export interface Trouble { kind: "full" | "error" | "key"; text: string; r?: LogRequest; until: number }
/** Something the log tells that is still to be worked in, in the order in which it happened. */
export interface Entry {
  run: LogRun; at: number; pos: number; r?: LogRequest; e?: Trouble; x?: Row; before?: Sums; sums?: Sums;
  /* found out on the way, see talks.ts */
  parent?: { x: Row; whole: boolean } | null; packed?: boolean; talk?: Task | null;
}
