/* Colours by what they mean. The groups that stand side by side were checked: apart for colour-blind eyes too. */
import type { Part } from "../shared/sensors.ts";

export const PANEL = "#111821", TEXT = "#e8edf4", DIM = "#a3b1c2", MUTE = "#738397", LINE = "#1f2a37";
export const GEN = "#58a6ff", READ = "#e06c9f", HOLD = "#e0a03a", TOOLS = "#5d6b7d", CACHED = "#3c6e71";
/** What the time was used for, in the order of the engine. */
export const USES = [{ name: "writing", color: GEN }, { name: "reading", color: READ }, { name: "paused", color: HOLD }, { name: "tools", color: TOOLS }] as const;
export const PARTS: Record<Part, string> = { gpu: "#76b900", cpu: "#e87ba4", memory: "#e8a33d", disk: "#2ec4b6", net: "#a98bf5" };
/** Dangerous, yellow, orange, red. */
export const HEAT = ["#f2cc2f", "#f2a53a", "#f0803c", "#f85149"] as const;
export const LEVEL = { bad: "#f85149", warn: "#e0a03a", info: "#8593a5", "": "#8593a5" } as const;
const AGENTS = ["#00a888", "#e76624", "#9887ef", "#0aac23"], MAIN = "#c9d1d9", SUMMARY = "#7d8795";
/** 0 = the main chat, 1… = its agents, -1 = some agent, -2 = a summary, -3 = new */
export const personColor = (no: number): string => (no > 0 ? AGENTS[(no - 1) % AGENTS.length]! : no === 0 ? MAIN : SUMMARY);
/** How warm a value is: 0 = fine … 4 = red. */
export const heatOf = (v: number | null, heat: readonly number[] | null | undefined): number => (v === null || !heat ? 0 : heat.reduce((n, limit) => n + (v >= limit ? 1 : 0), 0));
export const heatColor = (v: number | null, heat: readonly number[] | null | undefined, calm: string): string => { const n = heatOf(v, heat); return n ? HEAT[n - 1]! : calm; };
/** The font of the system: San Francisco on a Mac, Segoe on Windows. */
export const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
export function alpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${n >> 8 & 255},${n & 255},${a})`;
}
/** A colour between two others: 0 = the first, 1 = the second. */
export function mix(a: string, b: string, k: number): string {
  const p = parseInt(a.slice(1), 16), q = parseInt(b.slice(1), 16), at = (s: number) => Math.round((p >> s & 255) + ((q >> s & 255) - (p >> s & 255)) * k);
  return "#" + ((1 << 24) + (at(16) << 16) + (at(8) << 8) + at(0)).toString(16).slice(1);
}
