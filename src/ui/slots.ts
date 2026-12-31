/* What the server itself tells: every slot with what it does and holds, and its counters since it was started. */
import { age, duration, fmtRate, share, short, whole } from "../shared/format.ts";
import type { SlotDetail, SlotRow } from "../shared/protocol.ts";
import { h, keyed } from "./dom.ts";
import { Grid, type Line } from "./grid.ts";
import { ask, on, pointAt, state } from "./state.ts";
import { personColor } from "./theme.ts";
import { roomText } from "./work.ts";

/** A small request beside a conversation, see Person. */
const SMALL = -4;
const slots = new Grid("Slots", "");
const STATE: Record<SlotRow["state"], [string, string]> = { read: ["reading", "read"], gen: ["generating", "good"], hold: ["paused", "warn"], free: ["idle", "dim"] };
function fillSlots(): void {
  const t = state.slots;
  if (!t) return;
  slots.columns([{ name: "Slot" }, { name: "Used by" }, { name: "State" }, { name: "Holds", hint: "Tokens of the context that lie in this slot now. The text of an idle slot moves to the cache in RAM when another request begins" }, { name: "Read", hint: "Of the running request, or of the last one" }, { name: "Cached" }, { name: "Written" }, { name: "tok/s" }, { name: "Last" }]);
  /* it may as well be off, load its model or ask for a key */
  slots.empty = t.off ? "The server gives no slots. Start it with --slots" : "Nothing known yet";
  slots.set(t.slots.map((s): Line => {
    const off = state.live?.connected === "off" && s.state !== "free", [name, tone] = off ? ["no answer", "dim"] : STATE[s.state], last = s.last ? age(Date.now() - s.last).replace(/ .*/, "") + " ago" : "";
    return { key: "s" + s.id, class: "row", sign: [s.state, s.who?.name, s.who?.no, s.holds, s.read, s.cached, s.gen, s.tps, last, off].join("|"), title: "Click for the settings of its last request", open: () => slotDetail(s.id),
      cells: () => [String(s.id), s.who && s.who.no !== SMALL ? [h("i", { class: "dot", style: `background:${personColor(s.who.no)}` }), s.who.name] : s.last || s.who ? h("span", { class: "dim" }, "small") : "", h("span", { class: tone }, name), s.holds ? [short(s.holds), " ", h("span", { class: "dim" }, roomText(s.holds, s.nCtx))] : h("span", { class: "dim" }, "empty"), s.read ? short(s.read) : "", s.cached ? short(s.cached) : "", s.gen ? whole(s.gen) : "", s.tps && !off ? fmtRate(s.tps) : "", h("span", { class: "dim" }, last)] };
  }));
}
/** The last request of a slot, on all charts; while it is at work the conversation it works for. */
slots.onPoint = (key) => { const s = state.slots?.slots.find((q) => "s" + q.id === key); pointAt(s?.last ? { t: s.last } : typeof s?.who?.id === "number" ? { ids: [s.who.id] } : null); };
function slotDetail(id: number): { node: HTMLElement } {
  const list = h("dl", { class: "items args" });
  void ask<SlotDetail>({ about: "slot", id }).then((a) => list.replaceChildren(...(a ? a.params.map(([k, v]) => h("div", { class: v.length > 40 ? "wide" : null }, h("dt", null, k), h("dd", null, v))) : [h("p", { class: "note" }, "The server tells no settings for this slot")])));
  return { node: list };
}

const list = h("dl", { class: "counters" });
function fillCounters(): void {
  const c = state.slots?.counters, all = state.slots?.slots ?? [];
  if (!c) return;
  const busy = all.filter((s) => s.state !== "free").length, nCtx = all[0]?.nCtx ?? 0, rate = (n: number, sec: number) => (sec > 0 ? `${whole(n / sec)} tok/s` : "");
  const rows: [string, string, string][] = [
    ["Slots in use", state.live?.connected === "off" ? "—" : `${busy} of ${all.length}`, c.decodes ? c.busy.toFixed(2) + " per decode" : ""], ["Largest context", short(c.most), nCtx ? share(c.most / nCtx * 100) + " of " + short(nCtx) : ""], ["Prompts read", short(c.read), rate(c.read, c.readSec)], ["From the cache", short(c.cached), c.cached + c.read ? share(c.cached / (c.cached + c.read) * 100) + " of all prompts" : ""],
    ["Written", short(c.gen), rate(c.gen, c.genSec)], ["Decode calls", short(c.decodes), c.decodes ? (c.gen / c.decodes).toFixed(1) + " tokens each" : ""], ["Time reading", duration(c.readSec), ""], ["Time writing", duration(c.genSec), "all slots added up"], ["Waiting", whole(c.waiting), "for a free slot"], ["Paused", whole(c.paused), "context was full"],
  ];
  keyed(list, rows, (r) => r[0], (r) => r[1] + r[2], ([name, value, more]) => h("div", null, h("dt", null, name), h("dd", null, h("b", null, value), h("span", null, more))));
}
export function buildSlots(): HTMLElement[] {
  on.table.on((name) => { if (name === "slots") { fillSlots(); fillCounters(); } });
  /* at rest no new table comes, but "7s ago" grows older */
  setInterval(() => { if (!document.hidden) { fillSlots(); fillCounters(); } }, 5000);
  return [h("section", { class: "card slots" }, h("header", null, h("h2", null, "Slots")), slots.node), h("section", { class: "card" }, h("header", null, h("h2", { title: "Counted by the server itself (/metrics). They begin at zero when it is started again" }, "Since the server was started")), list)];
}
