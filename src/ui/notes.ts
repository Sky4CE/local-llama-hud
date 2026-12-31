/* Cards that come by themselves: a run is over, or what happened while nobody was watching. */
import { duration, fmtRate, share, short, when, whole } from "../shared/format.ts";
import type { Note } from "../shared/protocol.ts";
import { h, type Children } from "./dom.ts";
import { icon } from "./icons.ts";
import { on, setPeriod, setRange, state } from "./state.ts";

const box = h("div", { class: "notes", role: "status" });
const AWAY: Record<string, string> = { closed: "While you were away", asleep: "While you were away", offline: "While there was no connection", paused: "While the page was paused" };
function card(n: Note): void {
  const run = n.kind === "run", figure = (v: string, name: string, more: Children = null) => h("div", { class: "figure" }, h("div", { class: "value" }, h("b", null, v)), h("span", { class: "sub" }, name, more));
  const node = h("section", { class: "note-card " + n.kind }, h("header", null, h("h3", null, run ? "Run finished" : AWAY[n.why] ?? AWAY["closed"]), h("button", { class: "plain", "aria-label": "Close", onclick: () => away() }, icon("close", 14))),
    h("div", { class: "figures" }, run ? figure(duration((n.to - n.from) / 1000), "from start to end") : figure("+" + short(n.gen + n.read + n.cached), "tokens"), figure(fmtRate(n.tps), "tok/s"), figure(short(n.gen), "written"), figure(whole(n.n), n.n === 1 ? "request" : "requests"), n.agents ? figure(String(n.agents), n.agents === 1 ? "agent" : "agents") : null),
    h("p", { class: "note" }, [`The model was at work for ${duration(n.sec)}`, run ? `, ${share(Math.min(100, n.sec / Math.max(1, (n.to - n.from) / 1000) * 100))} of the time` : "", n.lostSec > 5 ? `. ${duration(n.lostSec)} went into reading text again` : "", ". ", `${short(n.read)} read, ${short(n.cached)} from the cache`, run ? "" : `, ${when(n.from, false)} – ${when(n.to, false)}`, "."].join("")),
    h("button", { class: "ghost", onclick: () => { /* the last run is another one by now if somebody has begun since */ if (run && state.frame && !state.live?.slots.length && (state.frame.gen.last?.t ?? 0) <= n.to + 1000) setPeriod("run"); else setRange(n.from - 2000, n.to + 2000); away(); } }, "Show it"));
  const away = () => { node.classList.add("gone"); setTimeout(() => node.remove(), 250); };
  box.querySelectorAll("." + n.kind).forEach((old) => old.remove());
  box.append(node);
  /* a finished run speaks for itself after a while; what was missed stays until it has been seen */
  if (run) { let left = 20; const wait = setInterval(() => { if (!node.isConnected) clearInterval(wait); else if (!document.hidden && !node.matches(":hover") && --left <= 0) { clearInterval(wait); away(); } }, 1000); }
}
export function buildNotes(): HTMLElement { on.note.on(card); return box; }
