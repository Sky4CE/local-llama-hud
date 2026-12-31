/* The large chart: any of the small ones over the whole window. */
import { clock, day, digits, duration, exact, fmtRate, percent, short, when, whole, withUnit } from "../shared/format.ts";
import { SENSORS } from "../shared/sensors.ts";
import { copy, h, setText, show } from "./dom.ts";
import { morph } from "./effects.ts";
import { icon } from "./icons.ts";
import { periodRow } from "./periods.ts";
import { Plot, type Look } from "./plot.ts";
import { enter, hasMonitor, hover, leave, on, setHover, setView, state, view } from "./state.ts";
import { CACHED, GEN, HOLD, PARTS, READ, TOOLS, USES } from "./theme.ts";
import { hideTip } from "./tip.ts";

export type LargeId = "gen" | "read" | "context" | "tokens" | "cache" | "lost" | "draft" | "steps" | "energy" | "split" | "time" | "pauses" | "atonce" | (string & {});
interface Def { title: string; unit: string; color: string; note: string; digits?: number; sum?: boolean }
const SPEED = "The speed of all requests together, second by second. Highest and lowest are single seconds; over longer periods the line is the average and the area around it shows how far it went up and down.";
const DEFS: Record<string, Def> = {
  gen: { title: "Generation speed", unit: "tok/s", color: GEN, note: SPEED }, read: { title: "Reading speed", unit: "tok/s", color: READ, note: SPEED },
  context: { title: "Context after every request", unit: "tokens", color: "#c9d1d9", note: "How large the conversation was when the answer was complete." }, tokens: { title: "Tokens per request", unit: "tokens", color: GEN, note: "Generated, read and cached tokens together.", sum: true },
  cache: { title: "Prompt taken from the cache", unit: "%", color: CACHED, note: "The rest of the prompt had to be read." }, lost: { title: "Time lost by reading again", unit: "s", color: HOLD, note: "Text that had been in the cache before and was read once more.", digits: 1, sum: true },
  draft: { title: "Guessed tokens accepted", unit: "%", color: GEN, note: "Share of the tokens guessed ahead that the model kept." }, steps: { title: "Steps per second", unit: "steps/s", color: GEN, note: "How often the model runs per second, only for requests that had the GPU for themselves. The text has no influence on it, so it shows the speed of the machine." },
  energy: { title: "Energy per 1,000 tokens", unit: "Wh", color: PARTS.gpu, note: "GPU energy per 1,000 generated tokens, reading the prompt included.", digits: 2 }, time: { title: "Duration of every request", unit: "s", color: TOOLS, note: "From its start to the last token.", digits: 1 },
  split: { title: "Model / tools", unit: "%", color: GEN, note: "What the time was used for. The model: writing, reading and paused, in however many slots. Every moment counts once: what is read while another slot writes counts as writing. Tools: only the client was at work, with files, commands or the network. Pauses over two minutes do not count." },
  pauses: { title: "Pauses of the client", unit: "s", color: "#8fa2b8", note: "How long the model had nothing to do before each request: tools at work, files being read, or you. Pauses over two minutes do not count.", digits: 1, sum: true },
  atonce: { title: "Requests at once", unit: "", color: GEN, note: "How many requests the model worked on at the same time, in all slots together. They share the GPU: the more there are, the slower each of them is.", digits: 1 },
};
const sensor = (id: string) => SENSORS.find((s) => s.id === id);
function defOf(id: string): Def { const s = sensor(id); return s ? { title: s.title, unit: s.unit, color: PARTS[s.part], note: s.hint ?? "", ...(s.digits ? { digits: s.digits } : {}) } : DEFS[id]!; }
function lookOf(id: string): Look {
  const d = defOf(id), s = sensor(id), r = state.hardware?.reading;
  return { color: d.color, unit: d.unit, what: d.title, digits: d.digits ?? 0, heat: s && r ? s.heat?.(r) ?? null : null, domain: s && r ? s.domain?.(r) ?? null : id === "cache" || id === "draft" ? [0, 100] : id === "atonce" ? [0, Math.max(1, state.live?.slotCount ?? 1)] : null, count: id === "atonce", gaps: id === "gen" || id === "read", ...(id === "pauses" ? { each: "pauses" } : {}) };
}
let opener: HTMLElement | null = null, box: HTMLDialogElement | null = null, plot: Plot | null = null, width = 1000;

const fact = (label: string, color = "") => { const v = h("b", null, "—"); return { v, node: h("div", { class: "figure" }, h("span", { class: "label" }, color && h("i", { class: "dot", style: "background:" + color }), h("span", null, label)), h("div", { class: "value" }, v)) }; };
const facts = { at: fact("Under the pointer"), now: fact("Now"), avg: fact("Average"), each: fact("Each request"), many: fact("At once"), hi: fact("Highest"), lo: fact("Lowest"), n: fact("Values") };
/** What the time was used for: these figures stand in place of the average, the highest and the lowest value. */
const used = [fact("Model"), ...USES.map((u) => fact(u.name[0]!.toUpperCase() + u.name.slice(1), u.color))];
const note = h("p", { class: "note" }), pick = h("select", { class: "title", "aria-label": "Chart", onchange: () => { change(pick.value); host.focus(); } }), host = h("div", { class: "large-plot", tabindex: "-1" }), periods = periodRow();
function list(): void {
  const option = (id: string) => h("option", { value: id }, defOf(id).title);
  pick.replaceChildren(h("optgroup", { label: "Model" }, ["gen", "read", "split", "atonce", "context", "tokens", "time", "pauses", "steps", "draft", "cache", "lost", ...(hasMonitor ? ["energy"] : [])].map(option)), ...(hasMonitor ? [h("optgroup", { label: "Sensors" }, SENSORS.map((s) => option(s.id)))] : []));
}
function change(id: string): void {
  setView({ big: { id, width } });
  hideTip();
  pick.value = id;
  setText(note, defOf(id).note + (note.dataset["more"] ?? ""));
  if (plot) { plot.look = lookOf(id); plot.set(null); }
  /* until there is something to show, and for a sensor without any readings */
  for (const f of [facts.at, facts.avg, facts.hi, facts.lo]) setText(f.v, "—");
  for (const f of [facts.now, facts.each, facts.many]) show(f.node, false);
  for (const f of used) { setText(f.v, "—"); show(f.node, id === "split" && f !== used[3]); }
  for (const f of [facts.avg, facts.hi, facts.lo, facts.n]) show(f.node, id !== "split");
  setText(facts.n.v, "0");
  setText(facts.n.node.firstElementChild!.lastElementChild!, sensor(id) ? "Values" : id === "pauses" ? "Pauses" : "Requests");
}
/** From chart to chart with the keys. */
export function nextLarge(by: number): void { if (!box) return; const all = [...pick.options].map((o) => o.value); change(all[(all.indexOf(view.big?.id ?? "gen") + by + all.length) % all.length]!); }
export const largeOpen = (): boolean => !!box;
/** With the keys: from value to value, on a line from moment to moment. The value stands above the chart. */
export function stepLarge(by: number): void { const t = plot?.next(hover.t, by) ?? null; if (t === null) return; hideTip(); setHover(t, plot); }
export function pinLarge(): void { if (plot && hover.t !== null) plot.pin(hover.t); }
function fill(): void {
  const b = state.frame?.big, f = state.frame;
  if (!box || !plot || !b || !f || b.id !== view.big?.id) return;
  const d = defOf(b.id);
  plot.look = lookOf(b.id);
  plot.set({ curve: b.curve, from: f.from, to: f.to, facts: b.facts, kind: b.kind, step: b.step, ...(b.count ? { count: b.count } : {}), ...(b.parts ? { parts: b.parts, end: b.end } : {}) });
  note.dataset["more"] = b.parts ? ` Every column stands for ${stepText(b.step)}, its height is the share of that time.` : b.step >= 60_000 && b.kind !== "dots" ? (d.sum ? ` Every column adds up ${stepText(b.step)}.` : ` One step is the average of ${stepText(b.step)}.`) : "";
  setText(note, d.note + note.dataset["more"]);
  tell();
}
/** The figures above it: those of the period and the one under the pointer. */
function tell(): void {
  const b = state.frame?.big;
  if (!plot || !b || b.id !== view.big?.id) return;
  const d = defOf(b.id), many = d.unit === "tokens", text = (v: number | null | undefined) => (v === null || v === undefined ? "—" : many ? (v >= 100_000 ? short(v) : whole(v)) : withUnit(v, d.unit, d.digits ?? (Math.abs(v) < 10 ? 1 : 0)));
  setText(facts.avg.v, text(b.facts?.avg)); setText(facts.hi.v, text(b.facts?.hi)); setText(facts.lo.v, text(b.facts?.lo)); setText(facts.n.v, whole(b.facts?.n ?? 0));
  /* what the speeds are made of, and the value of this moment */
  const f = state.frame!, side = b.id === "gen" ? f.gen : b.id === "read" ? f.read : null, l = state.live, now = !f.live || !l ? null : b.id === "gen" ? l.gen : b.id === "read" ? l.read : b.id === "atonce" ? l.slots.length : sensor(b.id) ? (state.hardware?.reading?.[sensor(b.id)!.key] as number | null | undefined) ?? null : null;
  show(facts.now.node, now !== null); setText(facts.now.v, text(now));
  show(facts.each.node, !!side?.facts && side.facts.many >= 1.15); show(facts.many.node, !!side?.facts && side.facts.many >= 1.15);
  if (side?.facts) { setText(facts.each.v, fmtRate(side.facts.per) + " tok/s"); setText(facts.many.v, digits(side.facts.many, 1)); }
  setText(facts.at.v, b.id === "split" ? (hover.t !== null && plot.told(hover.t)) || "—" : text(hover.t === null ? null : plot.valueNear(hover.t)));
  setText(facts.at.node.firstElementChild!.lastElementChild!, hover.t === null ? "Under the pointer" : when(hover.t));
  if (b.id !== "split") return;
  const m = f.kpis.time, times = [m.gen, m.read, m.hold, m.tools], work = m.gen + m.read + m.hold;
  setText(used[0]!.v, work + m.tools ? `${percent(work, work + m.tools)}, ${duration(work)}` : "—");
  times.forEach((v, i) => setText(used[i + 1]!.v, v ? duration(v) : "0"));
  show(used[3]!.node, m.hold > 0);
}
const stepText = (ms: number): string => (ms >= 86_400_000 ? ms / 86_400_000 + " days" : ms >= 3_600_000 ? ms / 3_600_000 + " h" : ms >= 60_000 ? ms / 60_000 + " min" : ms / 1000 + " s").replace(/^1 days$/, "a day");
async function copyValues(b: HTMLElement): Promise<void> {
  const f = state.frame, c = f?.big?.curve;
  if (!f || !c) return;
  const parts = f.big!.parts, rows = parts ? Array.from(c.t, (t, i) => day(f.from + t) + " " + clock(f.from + t) + parts.map((p) => "\t" + exact(p[i]!)).join("")) : Array.from(c.t, (t, i) => (c.v[i] === c.v[i] ? day(f.from + t) + " " + clock(f.from + t) + "\t" + exact(c.v[i]!) + (c.lo && c.hi ? "\t" + exact(c.lo[i]!) + "\t" + exact(c.hi[i]!) : "") : "")).filter(Boolean);
  const ok = await copy(["time\t" + (parts ? USES.map((u) => u.name + " %").join("\t") : defOf(f.big!.id).unit) + (c.lo ? "\tlowest\thighest" : ""), ...rows].join("\n"));
  setText(b.lastChild!, ok ? "Copied" : "Not copied");
  setTimeout(() => setText(b.lastChild!, "Copy values"), 1500);
}
export function openLarge(id: LargeId, from: HTMLElement | null = null): void {
  if (box) { change(id); return; }
  const by = document.activeElement?.matches(":focus-visible") ? document.activeElement as HTMLElement : null;
  void morph(from?.closest<HTMLElement>(".card, .strip") ?? null, () => {
    if (box) { change(id); return box; }
    opener = by;
    list();
    box = h("dialog", { class: "large", "aria-label": "Large chart" },
      h("header", null, pick, periods.node, h("button", { class: "ghost", onclick: (e) => void copyValues(e.currentTarget as HTMLElement) }, icon("copy", 14), h("span", null, "Copy values")), h("button", { class: "plain", "aria-label": "Close", title: "Close (Esc)", onclick: close }, icon("close"))),
      h("div", { class: "figures" }, [facts.at, ...used, ...Object.values(facts).slice(1)].map((f) => f.node)), host, note);
    document.body.append(box);
    box.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    box.addEventListener("pointerdown", (e) => { if (e.target === box) close(); });
    box.showModal();
    width = Math.round(host.clientWidth * (devicePixelRatio || 1));
    plot = new Plot(host, lookOf(id), true);
    plot.onHover = tell;
    periods.mark();
    enter();
    change(id);
    host.focus();
    return box;
  });
}
function close(): void {
  const old = box;
  if (!old) return;
  setHover(null);
  void morph(old, () => { plot?.remove(); plot = null; old.remove(); box = null; leave(); setView({ big: null }); opener?.focus({ preventScroll: true }); opener = null; return null; });
}
on.frame.on(fill);
/* what it says of now: over long periods a new picture comes only twice a minute */
on.live.on(() => { if (box) tell(); });
on.hardware.on(() => { if (box) tell(); });
on.view.on(() => { if (box) periods.mark(); });
show(note, true);
