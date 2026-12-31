/* The log of the server, line by line, and what is known about the server itself. */
import { age, clock, short, when, whole } from "../shared/format.ts";
import type { LogLine } from "../shared/protocol.ts";
import { h, keyed, recall, remember, setAttr, setStyle, setText, show } from "./dom.ts";
import { icon } from "./icons.ts";
import { dialog } from "./pop.ts";
import { on, order, setHover, setRange, setView, state } from "./state.ts";

const KEY = "local-llama-hud-log-open", MOST = 3000;
const list = h("div", { class: "log-lines", tabindex: "0", role: "log", "aria-label": "Server log" }), last = h("span", { class: "sub log-last" }), box = h("details", { class: "card log", hidden: true });
let lines: LogLine[] = [], warnings = false, find = "", raf = 0, stick = true;
const ROW = 17;
/** Only the lines that can be seen exist in the page, however long the log is. */
const inner = h("div", { class: "log-inner" });
let shown: LogLine[] = [], made = "";
const fits = (l: LogLine): boolean => (!warnings || l.level === "W" || l.level === "E" || l.mark) && (!find || l.text.toLowerCase().includes(find));
function draw(): void {
  raf = 0;
  if (!box.open) return;
  const top = list.scrollTop, high = list.clientHeight, a = Math.max(0, Math.floor(top / ROW) - 12), b = Math.min(shown.length, Math.ceil((top + high) / ROW) + 12), key = [a, b, shown.length, shown[a]?.id, shown[b - 1]?.id, shown[b - 1]?.times].join();
  if (key === made) return;
  made = key;
  inner.style.height = shown.length * ROW + "px";
  keyed(inner, shown.slice(a, b), (l) => String(l.id), (l) => l.times + "/" + l.t, (l) => h("div", { class: `log-line ${l.level}${l.mark ? " mark" : ""}`, onpointerenter: () => setHover(l.t), onpointerleave: () => setHover(null) },
    h("button", { class: "link log-time", disabled: l.t === null, title: l.t === null ? "Time since the server start" : "Show this time above", onclick: () => { if (l.t !== null) setRange(l.t - 30_000, l.t + 30_000); } }, l.t !== null ? clock(l.t) : l.at !== null ? "+" + age(l.at) : ""), h("span", null, l.mark ? "The server was started again" : l.text, l.times > 1 ? h("em", null, " ×" + l.times) : "")));
  for (let i = 0; i < inner.children.length; i++) setStyle(inner.children[i] as HTMLElement, "top", (a + i) * ROW + "px");
}
const later = () => { if (!raf) raf = requestAnimationFrame(draw); };
function sift(): void {
  /* who has scrolled up keeps the line he reads, also when older ones are dropped above it */
  const top = Math.floor(list.scrollTop / ROW), s = getSelection(), marked = !!s && !s.isCollapsed && list.contains(s.anchorNode), first = stick && !marked ? undefined : shown[top];
  shown = lines.filter(fits); made = ""; inner.style.height = shown.length * ROW + "px";
  if (stick && !marked) list.scrollTop = 1e9; else if (first) { const i = shown.indexOf(first); if (i >= 0 && i !== top) list.scrollTop += (i - top) * ROW; }
  later();
}
function take(m: { reset: boolean; lines: LogLine[]; dropped: number[]; last: LogLine | null }): void {
  show(box, true);
  setText(last, m.last ? (m.last.t !== null ? clock(m.last.t) + "  " : "") + m.last.text + (m.last.times > 1 ? " ×" + m.last.times : "") : "no warnings since the start");
  last.dataset["level"] = m.last?.level ?? "";
  if (!box.open) return;
  if (m.reset) lines = m.lines; else if (m.lines.length || m.dropped.length) { const gone = new Set(m.dropped); if (gone.size) lines = lines.filter((l) => !gone.has(l.id)); lines.push(...m.lines); } else return;
  if (lines.length > MOST) lines.splice(0, lines.length - MOST);
  sift();
}
export function buildLog(): HTMLElement {
  const search = h("input", { type: "search", placeholder: "Filter", "aria-label": "Filter the log", oninput: () => { find = search.value.trim().toLowerCase(); sift(); } });
  const choose = ["All", "Warnings"].map((name, i) => h("button", { "aria-pressed": String(!i), onclick: () => { warnings = i === 1; choose.forEach((b, k) => setAttr(b, "aria-pressed", String(k === i))); sift(); } }, name));
  list.append(inner);
  /* a line that scrolls away under the pointer does not say so */
  list.addEventListener("pointerleave", () => setHover(null));
  list.addEventListener("scroll", () => { stick = list.scrollTop + list.clientHeight >= inner.offsetHeight - ROW * 2; later(); }, { passive: true });
  box.append(h("summary", null, h("h2", null, "Server log"), last), h("div", { class: "log-tools" }, h("div", { class: "segmented" }, choose), search), list);
  box.addEventListener("toggle", () => { remember(KEY, box.open ? "1" : null); setView({ log: box.open }); if (box.open) { stick = true; later(); } });
  if (recall(KEY)) box.open = true;
  on.log.on(take);
  return box;
}

/* ── the server ── */
const about = h("details", { class: "card about" }), line = h("span", { class: "sub" }), body = h("div", { class: "about-body" });
function fill(): void {
  const s = state.server;
  if (!s) return;
  setText(line, [s.model, s.build, s.ctx ? short(s.ctx) + " context" : "", s.slots ? s.slots + " slots" : "", s.started ? "running since " + when(s.started, false) : "", s.lora ? "LoRA " + s.lora : ""].filter(Boolean).join(", "));
  const item = (k: string, v: string) => h("div", null, h("dt", null, k), h("dd", null, v));
  body.replaceChildren(h("dl", { class: "items" }, item("Model", s.model || "unknown"), s.build ? item("Build", s.build) : null, s.ctx ? item("Context", whole(s.ctx)) : null, s.facts.map(([k, v]) => item(k, v)), s.lora ? item("LoRA", s.lora) : null),
    s.args.length ? h("div", null, h("h4", null, "Started with"), h("dl", { class: "items args" }, s.args.map(([k, v]) => item(k, v || "on")))) : h("p", { class: "note" }, "llama-server does not tell its launch options. They are listed here when the start file puts a copy of itself, start.txt, beside the server log."),
    h("div", { class: "row" }, h("button", { class: "ghost", onclick: () => dialog("Delete the history?", [h("p", null, "Charts, sensors and requests of up to 60 days of this server are deleted in this browser. Tasks and the totals by day stay.")], "Delete", () => order({ do: "erase" }), true) }, icon("clear", 14), "Delete the history of this server")));
}
export function buildAbout(): HTMLElement {
  about.append(h("summary", null, h("h2", null, "Server"), line), body);
  on.table.on((name) => { if (name === "server") fill(); });
  return about;
}
