/* Day by day, and one server setting against another. */
import { clock, day, dayKey, daysAgo, duration, energy, exact, fmtRate, percent, short, weekday, whole } from "../shared/format.ts";
import type { DayRow, SettingRow } from "../shared/protocol.ts";
import { h, setTitle } from "./dom.ts";
import { Grid, type Line } from "./grid.ts";
import { dialog } from "./pop.ts";
import { askPrices, cloudCost, powerCost, prices } from "./prices.ts";
import { hasMonitor, on, order, pointAt, setRange, state } from "./state.ts";

const days = new Grid("By day", "Nothing counted yet"), settings = new Grid("Server settings compared", "Nothing counted yet");
/** The parts of a day that this page watched and those that only the counters of the server tell. */
function dayLine(d: DayRow, name: string, total = false): Line {
  const cost = powerCost(d.wh), cloud = cloudCost(d), all = d.gen + d.read + d.cached;
  return { key: total ? "sum" : d.key, class: total ? "sum" : "row", sign: [name, d.n, d.gen, d.read, d.cached, Math.round(d.wh), d.sec | 0, cost, cloud].join("|"), ...(total ? {} : { click: () => setRange(d.from, Math.min(d.to, Date.now())), title: "Click to look at this day above" }),
    cells: () => [name, h("span", { title: d.away ? `Plus requests while nobody was watching: ${short(d.away)} tokens, already in this row` : null }, whole(d.n) + (d.away ? "+" : "")), h("b", null, short(all)), short(d.gen), short(d.read), percent(d.cached, d.cached + d.read), d.tps ? fmtRate(d.tps) : "—", duration(d.sec),
      ...(hasMonitor ? [d.wh > 0.5 ? energy(d.wh) + (cost ? ", " + cost : "") : "—"] : []), ...(cloud ? [cloud] : [])] };
}
function fillDays(): void {
  const list = state.days, today = dayKey(Date.now());
  days.columns([{ name: "Day" }, { name: "Requests" }, { name: "Tokens" }, { name: "Written" }, { name: "Read", hint: "Prompt tokens that were not in the cache" }, { name: "Cache" }, { name: "tok/s each", hint: "Average of a single request. Those that run side by side share the GPU, so together they are faster" }, { name: "Time", hint: "Time in which the model was reading or generating" }, ...(hasMonitor ? [{ name: "Energy", hint: "Everything the GPU used while this page was open, idle time and games included" }] : []), ...(prices.cloud ? [{ name: "Cloud", hint: "What the same tokens would cost at a cloud provider" }] : [])]);
  /* today and the 29 days before it */
  const since = daysAgo(29), month = list.filter((d) => d.to > since), sum = (f: (d: DayRow) => number) => month.reduce((a, d) => a + f(d), 0), lines = list.map((d) => dayLine(d, d.key === today ? "Today" : weekday(d.from) + " " + day(d.from)));
  if (month.length > 1) { const gen = sum((d) => d.gen); lines.unshift(dayLine({ key: "sum", from: 0, to: 0, n: sum((d) => d.n), gen, read: sum((d) => d.read), cached: sum((d) => d.cached), tps: gen / Math.max(0.001, sum((d) => (d.tps ? d.gen / d.tps : 0))), sec: sum((d) => d.sec), wh: sum((d) => d.wh), away: 0 }, "30 days", true)); }
  days.set(lines);
}
const signed = (v: number, least: number) => h("span", { class: Math.abs(v) < least ? "dim" : v > 0 ? "good" : "bad" }, (v > 0 ? "+" : "") + Math.round(v) + "%");
function note(r: SettingRow): void {
  const input = h("input", { type: "text", maxlength: "80", value: r.note, placeholder: "e.g. ubatch 1024", "aria-label": "Note" });
  dialog("Note for this row", [input], "Save", () => order({ do: "note", id: r.id, note: input.value.trim() }));
}
function fillSettings(): void {
  settings.columns([{ name: "Since" }, { name: "What changed", class: "wide" }, { name: "Requests" }, { name: "tok/s alone", hint: "Average speed of the requests that had the GPU for themselves. Grey: there were too few of them, so it is the average of all" }, { name: "Change", hint: "Against the row below, only between requests with a similar context size" }, { name: "Steps/s", hint: "The speed without the influence of the text. After a change of the draft settings compare tok/s instead" }, { name: "Reading", hint: "tok/s" }, { name: "Guessed", hint: "Share of the guessed tokens that were kept" }, ...(hasMonitor ? [{ name: "Wh / 1k" }] : [])]);
  settings.set(state.settings.map((r): Line => ({
    key: String(r.id), class: "row", sign: [r.n, r.note, r.text, r.tps | 0, r.change, dayKey(r.from) === dayKey(Date.now())].join("|"), click: () => setRange(r.from, r.to), title: "Click to look at this time above",
    cells: () => [h("span", { title: day(r.from) + ", " + clock(r.from) }, dayKey(r.from) === dayKey(Date.now()) ? clock(r.from + 1000, false) : day(r.from)), h("button", { class: "link", title: r.text + "\n\n" + r.all + "\n\nClick to add a note", onclick: () => note(r) }, r.note ? [h("b", null, r.note), " " + r.text] : r.text), whole(r.n),
      h("span", { class: r.aloneN ? null : "dim", title: r.aloneN ? `${fmtRate(r.tps)} tok/s in ${whole(r.aloneN)} requests that ran alone, ${fmtRate(r.mean)} on average with those that shared the GPU` : "Fewer than three requests ran alone: the average of all" }, r.tps ? fmtRate(r.tps) : "—"), r.change === null ? h("span", { class: "dim", title: r.first ? null : "Not enough requests with a similar context size yet" }, "—") : signed(r.change, 5),
      r.steps ? [fmtRate(r.steps), r.stepChange === null ? "" : [" ", signed(r.stepChange, 3)]] : "—", r.prompt ? whole(r.prompt) : "—", r.draft === null ? "—" : Math.round(r.draft) + "%", ...(hasMonitor ? [r.wh1k ? exact(r.wh1k) : "—"] : [])],
  })));
}
days.onPoint = (key) => { const d = state.days.find((q) => q.key === key); pointAt(d ? { from: d.from, to: d.to } : null); };
settings.onPoint = (key) => { const r = state.settings.find((q) => String(q.id) === key); pointAt(r ? { from: r.from, to: r.to } : null); };
export function buildDays(): HTMLElement {
  on.table.on((name) => { if (name === "days") fillDays(); });
  const ask = h("button", { class: "link", onclick: askPrices }, "Prices"), tell = () => { const { power: p, cloud: c } = prices; setTitle(ask, [p ? `${p.v} ${p.cur} per kWh` : "", c ? `Cloud, per million tokens: ${c.in} ${c.cur} in, ${c.cache ?? c.in} ${c.cur} cached, ${c.out} ${c.cur} out` : ""].filter(Boolean).join("\n") || "What electricity costs here, and what a cloud provider would take"); };
  prices.changed.on(() => { fillDays(); tell(); });
  tell();
  return h("section", { class: "card days" }, h("header", null, h("h2", null, "By day"), ask), days.node);
}
export function buildSettings(): HTMLElement {
  on.table.on((name) => { if (name === "settings") fillSettings(); });
  return h("section", { class: "card settings" }, h("header", null, h("h2", { title: "A new row begins when the server is started again or its settings have changed" }, "Server settings compared")), settings.node);
}
