/* The tab of the browser tells how it goes, also while another one is in front. */
import { fmtRate } from "../shared/format.ts";
import { tabIcon } from "./logo.ts";
import { on, state } from "./state.ts";
import { GEN, LEVEL } from "./theme.ts";

const NAME = document.title, NAMES = { generating: "Generating…", reading: "Reading…", working: "At work…", idle: NAME };
let shown = "";
function mark(): void {
  const l = state.live;
  if (!l) return;
  const { health: h } = l, share = l.slots.find((s) => s.state === "read" && s.share !== null)?.share, title = state.paused ? "Paused" : h.label ? "⚠ " + h.label + (h.kind === "stuck" ? ", " + h.sub.split(",")[0] : "") : (h.soft ? "⚠ " + h.soft + ", " : "") + (l.gen !== null ? fmtRate(l.gen) + " tok/s" : l.phase === "reading" && share ? `Reading ${Math.min(99, Math.round(share * 100))}%` : NAMES[l.phase]);
  if (document.title !== title) document.title = title;
  const color = h.level === "bad" ? LEVEL.bad : h.level === "warn" || h.soft ? LEVEL.warn : l.phase === "idle" ? "#738397" : GEN;
  if (color === shown) return;
  shown = color;
  const link = document.querySelector<HTMLLinkElement>("link[rel=icon]");
  if (link) link.href = tabIcon(color);
}
export function watchTab(): void { on.live.on(mark); on.pause.on(mark); }
