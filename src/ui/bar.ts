/* The bar at the bottom of the window, always there: which server, what has happened, which stretch of time, and the
 * switches. */
import { MINUTE } from "../shared/base.ts";
import { age, dayKey, duration, fromTo, short, when } from "../shared/format.ts";
import { copy, h, keyed, setAttr, setText, setTitle, show } from "./dom.ts";
import { effects, setEffects } from "./effects.ts";
import { help } from "./help.ts";
import { icon, type IconName } from "./icons.ts";
import { logo } from "./logo.ts";
import { pop, type Pop } from "./pop.ts";
import { canFloat, small, toggleSmall } from "./small.ts";
import { sound, toggleSound } from "./sound.ts";
import { clearRange, hasMonitor, on, order, params, periodName, PERIODS, pins, pointAt, POLLS, setHover, setPaused, setPeriod, setPins, setPoll, setRange, state, view } from "./state.ts";
import { refreshStage } from "./stage.ts";
import { LEVEL, personColor } from "./theme.ts";

/* ── what has happened ── */
let events: Pop | null = null, pinList: Pop | null = null;
const eventRows = h("div", { class: "pop-list" }), pinRows = h("div", { class: "pop-list" });
function fillEvents(): void {
  const list = state.events?.events ?? [];
  keyed(eventRows, list, (e) => e.t + e.label, (e) => [e.end, e.text, e.fresh, dayKey(e.t) === dayKey(Date.now())].join("|"), (e) => h("div", { class: "entry" + (e.fresh ? " fresh" : ""), onpointerenter: () => (e.end - e.t > 2000 ? pointAt({ from: e.t, to: e.end }) : setHover(e.t)), onpointerleave: () => { pointAt(null); setHover(null); } }, h("i", { class: "dot", style: `background:${LEVEL[e.level]}` }),
    h("button", { class: "link", title: "Show this time above", onclick: () => { const pad = Math.max(MINUTE, (e.end - e.t) * 0.2); setRange(e.t - pad, Math.max(e.end, e.t) + pad); events?.close(); } }, h("span", null, h("b", null, e.label), e.end - e.t > 1500 ? " " + duration((e.end - e.t) / 1000) : ""), h("span", { class: "dim" }, e.text)), h("time", null, when(e.t))));
}
const eventChip = h("button", { class: "chip", hidden: true, onclick: () => {
  fillEvents();
  events = pop(eventChip, "events", "Events", [h("header", null, h("h3", null, "Events"), h("button", { class: "link", onclick: () => { order({ do: "clearEvents" }); events?.close(); } }, "Clear all")), eventRows], () => { order({ do: "seenEvents" }); pointAt(null); setHover(null); });
} }, icon("bell", 14), h("span"));
function markEvents(): void {
  const e = state.events, n = e?.fresh ?? 0;
  show(eventChip, !!e?.events.length);
  setText(eventChip.lastElementChild!, n ? `${n} new` : "Events");
  eventChip.lastElementChild!.classList.toggle("many", n > 0);
  setTitle(eventChip, "What has happened: pauses of this page, errors, heat, a full context");
  eventChip.dataset["level"] = e?.worst ?? "";
  fillEvents();
}
function fillPins(): void {
  keyed(pinRows, pins, (p) => String(p.n), (p) => [p.t, p.text, pins[pins.indexOf(p) - 1]?.t, dayKey(p.t) === dayKey(Date.now())].join(), (p) => {
    const before = pins[pins.indexOf(p) - 1];
    return h("div", { class: "entry", onpointerenter: () => setHover(p.t), onpointerleave: () => setHover(null) }, h("span", { class: "flag" }, String(p.n)), h("button", { class: "link", title: "Show ten minutes around this moment", onclick: () => setRange(p.t - 5 * MINUTE, p.t + 5 * MINUTE) }, h("b", null, when(p.t)), h("span", { class: "dim" }, [p.what, p.text].filter(Boolean).join(" "))),
      before ? h("button", { class: "link dim", title: `Show the time between pins ${before.n} and ${p.n}`, onclick: () => setRange(before.t, p.t) }, "+" + age(p.t - before.t)) : h("span"), h("button", { class: "plain", title: "Remove pin", "aria-label": `Remove pin ${p.n}`, onclick: () => setPins(pins.filter((q) => q !== p)) }, icon("close", 12)));
  });
}
const pinChip = h("button", { class: "chip", hidden: true, onclick: () => {
  fillPins();
  pinList = pop(pinChip, "pins", "Pins", [h("header", null, h("h3", null, "Pins"), h("button", { class: "link", onclick: () => { setPins([]); pinList?.close(); } }, "Remove all")), pinRows, h("p", { class: "note" }, "Point at a pin to see its values on all charts")], () => setHover(null));
} }, icon("pin", 14), h("span", { class: "many" }));
function markPins(): void { show(pinChip, !!pins.length); setText(pinChip.lastElementChild!, String(pins.length)); setAttr(pinChip, "aria-label", `${pins.length} pin${pins.length === 1 ? "" : "s"}`); fillPins(); if (!pins.length) pinList?.close(); }

/* ── all slots together need more than the context has ── */
const crowdChip = h("button", { class: "chip warn", hidden: true, onclick: () => crowdCard() }, icon("warn", 14), h("span"));
let crowdOpen = false;
function crowdCard(): void {
  const c = state.live?.crowd;
  if (!c) return;
  const a = short(c.need), b = short(c.ctx), all = Math.max(c.need, c.ctx), big = c.sizes.indexOf(Math.max(...c.sizes)), lines = (c.main ? [`compression.threshold_tokens ${c.main}`, `delegation.compression_threshold_tokens ${c.each}`] : [`compression.threshold_tokens ${c.each}`]).concat("compression.prepare_ahead false").map((x) => "hermes config set " + x).join("\n");
  const next = c.main ? `${c.agents === 1 ? "an agent fits" : `${c.agents} agents fit`} in beside the main chat if the client sums ${c.agents === 1 ? "it" : "an agent"} up at ${short(c.each)} and the main chat at ${short(c.main)}. In Hermes:` : `${c.list.length} chats fit in together if the client sums each of them up at ${short(c.each)}. In Hermes:`;
  const button = h("button", { class: "ghost", onclick: () => void copy(lines).then((ok) => { setText(button, ok ? "Copied" : "Not copied"); setTimeout(() => setText(button, "Copy"), 1500); }) }, "Copy");
  crowdOpen = true;
  pop(crowdChip, "crowd", "Context full", [h("header", null, h("h3", null, "The context is full")),
    h("div", { class: "crowd-bar" }, c.list.map((p, i) => h("i", { style: `width:${(c.sizes[i]! / all * 100).toFixed(1)}%;background:${personColor(p.no)}`, title: `${p.name} ${short(c.sizes[i]!)}` })), c.need > c.ctx ? h("b", { style: `left:${(c.ctx / all * 100).toFixed(1)}%`, title: `All slots share ${b} tokens` }) : null),
    h("div", { class: "key" }, c.list.map((p, i) => h("span", null, h("i", { style: `background:${personColor(p.no)}` }), `${p.name} ${short(c.sizes[i]!)}`))),
    h("p", null, `Running at the same time they need ${a} tokens, but all slots share ${b}. One of them has to pause and is read again later, then the next one, so all of them slow down.`),
    h("p", null, h("b", null, "Now:"), ` let one of them finish or stop one. The largest is ${c.list[big]?.name ?? ""} with ${short(c.sizes[big] ?? 0)}.`),
    h("p", null, h("b", null, "Next time:"), " " + next), h("div", { class: "code" }, h("pre", null, lines), button),
    h("p", null, h("b", null, "More room:"), " a larger context (-c) if the GPU has memory for it." + (c.free !== null ? ` ${c.free.toFixed(1)} GB are free now.` : ""))], () => { crowdOpen = false; markCrowd(); });
}
function markCrowd(): void {
  const c = state.live?.crowd;
  show(crowdChip, !!c || crowdOpen);
  if (!c) return;
  setText(crowdChip.lastElementChild!, `Context full, ${short(c.need)} of ${short(c.ctx)}`);
  setAttr(crowdChip, "aria-label", crowdChip.lastElementChild!.textContent);
  crowdChip.classList.toggle("quiet", !c.now);
}

/* ── the stretch of time ── */
const rangeChip = h("button", { class: "chip on range-chip", hidden: true, title: "Back to the present (Esc)", onclick: clearRange }, h("span"), icon("close", 12)), periods = h("div", { class: "segmented periods", role: "group", "aria-label": "Period" });
const ALL = [["run", "Last run"], ...PERIODS] as ["run" | number, string][], RUN = "From the first request to the last answer, or up to now while it goes on. A pause of more than two minutes begins a new run (key R)";
periods.append(...ALL.map(([p, name]) => h("button", { "data-period": p, onclick: () => setPeriod(p) }, name)));
/** The same in a narrow window. */
const pick = h("select", { class: "period-pick", "aria-label": "Period", onchange: () => { setPeriod(pick.value === "run" ? "run" : Number(pick.value)); pick.blur(); } }, h("option", { value: "", hidden: true }, "Period"), ALL.map(([p, name]) => h("option", { value: p }, name)));
function markPeriod(): void {
  const r = view.range, first = state.frame?.first ?? 0;
  show(rangeChip, !!r);
  /* of an hour and more the seconds say nothing */
  const fine = !!r && r.to - r.from < 60 * MINUTE;
  if (r) setText(rangeChip.firstElementChild!, r.live ? periodName() : `${fromTo(r.from, r.to, fine)}, ${duration((r.to - r.from) / 1000)}`);
  /* none while a stretch is shown: so each of them can be chosen, also the one from before */
  pick.value = r ? "" : String(view.period);
  /* grey: it would show no more than the shorter one beside it, because nothing older is stored */
  const old = first ? Date.now() - first : Infinity;
  [...periods.children].forEach((b, i) => {
    const p = ALL[i]![0], beyond = i > 1 && old < (ALL[i - 1]![0] as number) * 1000;
    setAttr(b, "aria-pressed", String(!r && view.period === p));
    b.classList.toggle("beyond", beyond);
    setTitle(b, p === "run" ? RUN : `The last ${ALL[i]![1]}` + (i <= 10 ? ` (key ${i % 10})` : "") + (beyond ? `\nThe history begins ${when(first)}` : ""));
  });
}

/* ── the server and the switches ── */
const led = h("i", { class: "led" }), place = h("span", { class: "place" }), late = h("span", { class: "late", hidden: true }), poll = h("select", { title: "How often the server and the sensors are asked", "aria-label": "How often the server and the sensors are asked", onchange: () => { setPoll(Number(poll.value)); poll.blur(); } });
function markServer(): void {
  /* the engine speaks several times a second; when it does not, the figures are old */
  const quiet = state.live && !state.paused ? Date.now() - state.live.now : 0, old = quiet > Math.max(4000, params.poll * 1.5);
  show(late, old);
  if (old) setText(late, age(quiet) + " old");
  const l = state.live, s = state.paused ? "warn" : !l || l.connected === "starting" ? "" : l.connected === "off" ? "bad" : "on";
  led.className = "led " + s;
  setTitle(led.parentElement!, `llama-server: ${params.server}\n${state.paused ? "The page is paused" : s === "on" ? "Connected" + (l!.log ? ", reads the server log" : ", without the server log") : s === "bad" ? "No connection" : "Connecting"}${hasMonitor ? "\nSensors: " + params.monitor : ""}`);
}
interface Switch { name: IconName; label: () => string; on: () => boolean; act: () => void; shown?: boolean; wait?: () => boolean }
const focus = () => { document.body.classList.toggle("focus"); refreshStage(); mark(); };
export const toggleFocus = focus;
const switches: Switch[] = [
  { name: "pause", label: () => (state.paused ? "Go on (Space)" : "Pause: nothing is asked and nothing moves (Space)"), on: () => state.paused, act: () => setPaused(!state.paused) },
  { name: "focus", label: () => "Only the large chart, as large as the window (F)", on: () => document.body.classList.contains("focus"), act: focus },
  { name: "small", label: () => (small.win ? "Close the small window" : "Small window on top of all other programs"), on: () => !!small.win, act: () => void toggleSmall(), shown: canFloat },
  { name: "sound", label: () => (!sound.on ? "Sound is off. Turn it on to hear when work of more than a minute is finished, the model is stuck or the context is almost full" : sound.ready ? "Sound is on: work of more than a minute is finished, the model is stuck, the context is almost full" : "Sound is on, but the browser allows it only after a click somewhere on this page"), on: () => sound.on, act: toggleSound, shown: "AudioContext" in window, wait: () => sound.on && !sound.ready },
  { name: "spark", label: () => (effects.on ? "Effects are on: moving tokens, gliding charts. They cost a little of the graphics card of this computer" : "Effects are off"), on: () => effects.on, act: () => setEffects(!effects.on) },
  { name: "help", label: () => "Keys and hints (?)", on: () => false, act: help },
];
const tools = switches.filter((s) => s.shown !== false).map((s) => ({ s, node: h("button", { class: "tool", onclick: s.act }, icon(s.name)) }));
function mark(): void { for (const { s, node } of tools) { const is = s.on(); setAttr(node, "aria-pressed", String(is)); setTitle(node, s.label()); setAttr(node, "aria-label", s.label()); node.classList.toggle("wait", !!s.wait?.()); if (s.name === "sound" || s.name === "pause") node.replaceChildren(icon(s.name === "pause" ? (is ? "play" : "pause") : is ? "sound" : "mute")); } }

export function buildBar(): HTMLElement {
  const steps = [...new Set([...POLLS, params.poll])].sort((a, b) => a - b);
  poll.append(...steps.map((ms) => h("option", { value: ms, selected: ms === params.poll }, ms / 1000 + "s")));
  setText(place, params.server.replace(/^https?:\/\//, "") || "no server");
  const node = h("footer", { class: "bar" }, h("div", { class: "brand" }, logo(), h("h1", null, "Local Llama HUD")), h("div", { class: "server" }, led, place, late, h("span", { class: "dim every" }, "every"), poll), h("div", { class: "chips" }, crowdChip, eventChip, pinChip, rangeChip), h("span", { class: "grow" }), periods, pick, h("div", { class: "tools" }, tools.map((t) => t.node)));
  on.live.on(() => { markServer(); markCrowd(); });
  on.table.on((name) => { if (name === "events") markEvents(); });
  on.pins.on(markPins);
  on.view.on(markPeriod);
  on.frame.on(markPeriod);
  on.pause.on(() => { markServer(); mark(); });
  sound.changed.on(mark); small.changed.on(mark); effects.changed.on(mark);
  setInterval(markServer, 2000);
  markPins(); markPeriod(); markServer(); mark();
  return node;
}
