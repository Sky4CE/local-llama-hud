/* What went wrong and when: hangs, lost connections, restarts, refused requests and every reading that stayed
 * red. One tab writes them down while the page is open; kept in localStorage per server. */
import { DAY, MINUTE } from "../shared/base.ts";
import { bump, env, hasMonitor, keep, KEYS, recall } from "./env.ts";
import type { LogEvent } from "./types.ts";

const MOST = 300;
export let events: LogEvent[] = [];
/** kind -> the event that is not over yet */
const ongoing = new Map<string, LogEvent>();
let savedAt = 0;
export type NewEvent = Pick<LogEvent, "t" | "kind" | "level" | "label"> & Partial<LogEvent> & { single?: boolean; near?: number };

export function loadEvents(): void {
  const list = recall<LogEvent[]>(KEYS.events());
  events = Array.isArray(list) ? list.filter((e) => e && e.t > Date.now() - 60 * DAY && /^(bad|warn|info)$/.test(e.level)) : [];
  ongoing.clear();
  bump("events");
}
export function saveEvents(): void {
  savedAt = Date.now();
  if (env.writer) keep(KEYS.events(), events);
  bump("events");
}
/** Readings of the sensors are only shown when the address names a monitor. */
export const shownEvents = (): LogEvent[] => (hasMonitor() ? events : events.filter((e) => !e.hw));
export const lastEvent = (kind: string): LogEvent | null => events.findLast((e) => e.kind === kind) ?? null;
/** The same trouble within a minute is one event. */
export function logEvent(e: NewEvent): LogEvent | null {
  if (!env.writer) return null;
  const last = lastEvent(e.kind), end = Math.round(e.end ?? e.t);
  if (last && !e.single && e.t - last.end < (e.near ?? MINUTE)) {
    last.end = Math.max(last.end, end);
    if (e.text) last.text = e.text;
    saveEvents();
    return last;
  }
  const x: LogEvent = { t: Math.round(e.t), end, kind: e.kind, level: e.level, label: e.label, text: e.text ?? "", ...(e.hw ? { hw: true } : {}) };
  events = [...events, x].sort((a, b) => a.t - b.t).slice(-MOST);
  saveEvents();
  return x;
}
/** Something that lasts: call it all the time, with the event while it goes on and null after. */
export function trackEvent(kind: string, e: Omit<NewEvent, "kind"> | null, now: number): LogEvent | null {
  const cur = ongoing.get(kind);
  if (!e) { if (cur) { ongoing.delete(kind); saveEvents(); } return null; }
  if (!cur) { const x = logEvent({ end: now, ...e, kind }); if (x) ongoing.set(kind, x); return x; }
  cur.end = now;
  if (e.text) cur.text = e.text;
  if (now - savedAt > 5000) saveEvents();
  return cur;
}
export const goesOn = (kind: string): LogEvent | undefined => ongoing.get(kind);
/** A server that comes back with its counters at zero. */
export function noteRestart(now: number): void {
  const off = lastEvent("off");
  ongoing.delete("off");
  if (off && env.writer && now - off.end < 3 * MINUTE) { Object.assign(off, { kind: "restart", level: "info", label: "Server restarted", end: now }); saveEvents(); }
  else logEvent({ kind: "restart", single: true, t: now, level: "info", label: "Server restarted" });
}
/** For all tabs, also from one that does not count: the others hear of it from what is stored. */
export function clearEvents(): void { events = []; ongoing.clear(); keep(KEYS.events(), events); bump("events"); }
