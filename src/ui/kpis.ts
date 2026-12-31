/* Eight tiles about the period: what the context, the tokens, model and tools, the guesses, the cache and the energy came to.
 * Beside each figure a small chart, mostly with a stem for every request: the same moments as on all other charts. */
import { sumOf } from "../shared/base.ts";
import { day, daysAgo, digits, duration, energy, exact, fmtRate, percent, share, short, whole } from "../shared/format.ts";
import type { Frame, SpanFacts } from "../shared/protocol.ts";
import { tipDot } from "./advice.ts";
import { h, setStyle, setText, setTitle } from "./dom.ts";
import { icon } from "./icons.ts";
import { openLarge, type LargeId } from "./large.ts";
import { Board, Plot } from "./plot.ts";
import { askPrices, cloudCost, powerCost, prices } from "./prices.ts";
import { hasMonitor, hover, on, state } from "./state.ts";
import { CACHED, GEN, HEAT, heatOf, HOLD, PARTS, personColor, READ, TOOLS, USES } from "./theme.ts";

interface Tile { box: HTMLElement; value: HTMLElement; unit: HTMLElement; aside: HTMLElement; /** What stands in the corner while the pointer is nowhere. */ corner: string; bar: HTMLElement; sub: HTMLElement; chart: HTMLElement }
type Part = { v: number; color: string; name: string };
const box = h("div", { class: "kpis" }), board = new Board(box), minis = new Map<string, Plot>();
/** `mini` = the series of the engine that is drawn beside the figure, and its colour. */
function tile(title: string, note: string, large: LargeId | null, mini: { id: string; color: string; unit?: string; digits?: number; domain?: readonly [number, number]; /** Of several requests together. */ many?: string; /** What stands in the corner, if it is not simply the value. */ says?: (p: Plot, t: number | null, s: SpanFacts | null) => string } | null, bar = true, tip = ""): Tile {
  const t: Tile = { box: h("div"), value: h("b", null, "—"), unit: h("span", { class: "unit" }), aside: h("span", { class: "aside" }), corner: "", bar: h("div", { class: "stack" }), sub: h("div", { class: "sub" }), chart: h("div", { class: "kpi-chart" }) };
  t.box = h("div", { class: "card kpi" }, h("div", { class: "kpi-title" }, h("h3", { title: note }, title), tip && tipDot(tip), t.aside, large && h("button", { class: "plain", title: "Open as a large chart", "aria-label": "Open as a large chart: " + title, onclick: () => openLarge(large, t.box) }, icon("large", 13))),
    h("div", { class: "value" }, t.value, t.unit), t.sub, t.chart, bar && t.bar);
  if (mini) {
    const p = new Plot(t.chart, { color: mini.color, unit: mini.unit ?? "", what: title, digits: mini.digits ?? 0, domain: mini.domain ?? null }, false, board);
    /* the corner tells the request at the crosshair, or what the row that is pointed at came to. One that is pointed at
     * in the timeline is told as a whole, wherever in it the pointer is */
    p.onHover = (v, at) => {
      const own = hover.span, s = hover.t === null || (own?.one && hover.by !== p && hover.t >= own.from && hover.t <= own.to) ? own : null, q = s ? s.tiles[mini.id] ?? null : v, unit = mini.unit === "tokens" ? "" : mini.unit === "s" || mini.unit === "%" ? "" : " " + (mini.unit ?? "");
      const text = mini.says ? (s || v !== null ? mini.says(p, at, s) : "") : q === null ? "" : (s && !s.one ? (mini.many ?? "") + " " : "") + (mini.unit === "tokens" ? short(q) : mini.unit === "s" ? duration(q) : mini.unit === "%" ? share(q) : digits(q, mini.digits ?? 0)) + unit;
      t.aside.classList.toggle("at", !!text);
      setText(t.aside, text.trim() || t.corner);
    };
    minis.set(mini.id, p);
  }
  return t;
}
/** What stands in the corner, unless the pointer is somewhere. */
function corner(t: Tile, text: string): void { t.corner = text; if (!t.aside.classList.contains("at")) setText(t.aside, text); }
/** Parts of a whole side by side; what is too small to see gets a pixel and a half all the same. */
function stack(bar: HTMLElement, parts: Part[], whole_: number): void {
  const list = parts.filter((p) => p.v > 0);
  while (bar.children.length > list.length) bar.lastElementChild!.remove();
  while (bar.children.length < list.length) bar.append(h("i"));
  list.forEach((p, i) => { const n = bar.children[i] as HTMLElement; setStyle(n, "width", Math.max(0.6, p.v / Math.max(1e-9, whole_) * 100).toFixed(2) + "%"); setStyle(n, "background", p.color); setTitle(n, p.name); });
}
/** Columns that are not moments of the period: positions of a guess, days. */
function columns(host: HTMLElement, list: { v: number; title: string; text?: string }[], top: number): void {
  host.classList.add("columns");
  while (host.children.length > list.length) host.lastElementChild!.remove();
  while (host.children.length < list.length) host.append(h("div", null, h("i"), h("span")));
  list.forEach((q, i) => { const n = host.children[i] as HTMLElement; setTitle(n, q.title); setStyle(n.firstElementChild as HTMLElement, "height", q.v > 0 ? Math.max(4, q.v / Math.max(1e-9, top) * 100).toFixed(1) + "%" : "0"); setText(n.lastElementChild!, q.text ?? ""); });
}
const t = {
  context: tile("Context", "What lies in the context now, which all slots share: the current conversation and, while they are at work, its agents. And for how many more requests the current one has room if it grows as before. The stems: how large the conversation was after every request", "context", { id: "context", color: "#c9d1d9", unit: "tokens", many: "max" }, true, "context"),
  tokens: tile("Tokens", "Everything that went through the model. An agent sends the whole conversation with every request, so most of it comes from the cache. The stems: tokens of every request", "tokens", { id: "tokens", color: GEN, unit: "tokens" }),
  split: tile("Model / tools", "Share of the time in which the model was at work, in however many slots. The rest are pauses in which only the client worked: tools, files, the network. Pauses over two minutes do not count. The columns show when it was which: writing, reading (while no slot writes), tools", "split", { id: "split", color: GEN, says: (p, at, s) => {
    if (s) return s.one ? (s.tiles["time"] ? "took " + duration(s.tiles["time"]) : "") : s.tiles["split"] !== undefined ? share(s.tiles["split"]) + " model" : "";
    const q = at === null ? null : p.partsNear(at);
    return q ? percent(q[0]! + q[1]! + q[2]!, q[0]! + q[1]! + q[2]! + q[3]!) + " model" : "";
  } }),
  draft: tile("Guessed tokens", "Every step of the model gives one token plus the guessed ones that fit, so tok/s = steps per second × tokens per step. Steps show the speed of the machine, tokens per step depend on the text. The columns: how often the 1st, 2nd, 3rd… guess was kept", "draft", null, false, "draft"),
  cache: tile("Cache", "Share of the prompts that did not have to be read again. The stems: the share of every request", "cache", { id: "cache", color: "#4f9a9e", unit: "%", domain: [0, 100] }, true, "cache"),
  lost: tile("Read again", "Time for text that had been in the cache before and had to be read once more, and why. Every stem is a request that lost time", "lost", { id: "lost", color: HOLD, unit: "s", digits: 1 }, false),
  all: tile("All time", "All tokens since they are counted in this browser. The columns: the last 14 days", null, null, false),
  energy: tile("Energy", "What the GPU used while it answered, for every 1,000 generated tokens, reading included. The rest of the computer is not counted. The stems: every request that was long enough to be measured", "energy", { id: "energy", color: PARTS.gpu, unit: "Wh", digits: 2 }, false),
};
const money = h("button", { class: "link", onclick: askPrices }), cloud = h("button", { class: "link", onclick: askPrices }), steps = h("button", { class: "link", title: "Open steps per second as a large chart", onclick: () => openLarge("steps", t.draft.box) });
t.energy.sub.append(h("span"), " ", money);
t.all.sub.append(cloud, " ", h("span"));
t.draft.sub.append(steps, h("span"));
const model = h("button", { class: "link", title: "Open the duration of every request as a large chart", onclick: () => openLarge("time", t.split.box) }), tools = h("button", { class: "link", title: "Open the pauses of the client as a large chart", onclick: () => openLarge("pauses", t.split.box) });
t.split.sub.append(model, h("span"), tools);

const WHY: Record<string, string> = { full: "context full", changed: "text changed", gone: "pushed out", answer: "answer changed", point: "no saved point" };
const WARM = [0.75, 0.85, 0.92, 0.98];
/** One that runs all the time has figures only when it has ended. */
const noneIn = (f: Frame): string => (f.busy >= 1 ? "none ended in this period" : "no requests in this period");
let shownHeld = 0;
function showContext(f: Frame): void {
  const none = noneIn(f);
  /* a small request may have taken the place of the conversation for a moment. Over a long period the picture is old, but what is in it now comes with every look */
  const c = f.kpis.context, now = c.now.filter((p) => p.size > 0), sum = shownHeld = f.live && state.live ? state.live.held : Math.max(sumOf(now, (p) => p.size), c.used), room = c.nCtx ? sum / c.nCtx : 0, n = heatOf(room, WARM), many = now.filter((p) => p.size > 2000).length;
  setText(t.context.value, sum ? short(sum) : "—");
  setText(t.context.unit, c.nCtx ? "of " + short(c.nCtx) : "");
  corner(t.context, sum && c.nCtx ? share(room * 100) + (c.peak > sum * 1.03 ? ", peak " + share(c.peak / c.nCtx * 100) : "") : "");
  setStyle(t.context.value, "color", n ? HEAT[n - 1]! : "");
  stack(t.context.bar, now.length ? now.map((p) => ({ v: p.size, color: p.who.name ? personColor(p.who.no) : TOOLS, name: `${p.who.name || "other"}: ${whole(p.size)} tokens` })) : [{ v: c.used, color: personColor(0), name: whole(c.used) + " tokens" }], Math.max(c.nCtx, sum, 1));
  const left = c.left === null ? "" : c.left < 1 ? "no room for another request" : `~${whole(c.left)} request${Math.round(c.left) === 1 ? "" : "s"} left`;
  setText(t.context.sub, [many > 1 ? many + " chats" : "", left].filter(Boolean).join(", ") || (sum ? "" : none));
  setTitle(t.context.sub, many > 1 && left ? `The largest one has room for ${left.replace(" left", "")} more if it grows as before` : "");
}
function fill(f: Frame): void {
  const k = f.kpis, none = noneIn(f);
  for (const m of f.minis ?? []) minis.get(m.id)?.set(m.curve.t.length ? { curve: m.curve, from: f.from, to: f.to, facts: null, kind: m.kind, step: m.step, ...(m.parts ? { parts: m.parts, end: m.end } : {}) } : null);
  showContext(f);
  {
    const n = k.tokens, all = n.gen + n.read + n.cached, cost = cloudCost(n);
    setText(t.tokens.value, short(all));
    corner(t.tokens, all && cost ? cost + " in the cloud" : "");
    stack(t.tokens.bar, [{ v: n.gen, color: GEN, name: whole(n.gen) + " generated" }, { v: n.read, color: READ, name: whole(n.read) + " read" }, { v: n.cached, color: CACHED, name: whole(n.cached) + " from the cache" }], all);
    setText(t.tokens.sub, all ? `${short(n.gen)} written, ${short(n.read)} read` : none);
    setTitle(t.tokens.sub, all ? `${whole(n.gen)} written\n${whole(n.read)} read\n${whole(n.cached)} from the cache` : "");
  }
  {
    const m = k.time, work = m.gen + m.read + m.hold, all = work + m.tools;
    setText(t.split.value, all ? share(work / all * 100) : "—");
    setText(t.split.unit, all ? "model" : "");
    stack(t.split.bar, [m.gen, m.read, m.hold, m.tools].map((v, i) => ({ v, color: USES[i]!.color, name: USES[i]!.name + " " + duration(v) })), all);
    setText(model, all ? "model " + duration(work) : "");
    setText(t.split.sub.children[1]!, all ? ", " : none);
    setText(tools, all ? "tools " + (m.tools ? duration(m.tools) : "0") : "");
    setTitle(t.split.sub, all ? [m.gen, m.read, m.hold, m.tools].flatMap((v, i) => (v > 0 ? [USES[i]!.name + " " + duration(v)] : [])).join("\n") : "");
  }
  {
    const d = k.draft, off = d.pace === null ? 0 : Math.round((d.pace - 1) * 100), known = !!d.steps && !!d.perStep;
    setText(t.draft.value, d.perStep ? digits(d.perStep, 2) : "—");
    setText(t.draft.unit, d.perStep ? "per step" : "");
    corner(t.draft, d.accepted !== null ? share(d.accepted) + " accepted" : "");
    setText(steps, known ? fmtRate(d.steps!) + " steps/s" : "");
    const said = t.draft.sub.lastElementChild!;
    setText(said, !known ? none : off <= -4 ? `, ${-off}% below usual` : d.pace !== null ? `, ${share(d.pace * 100)} of usual` : "");
    setTitle(said, d.pace !== null && known ? "Against the usual pace with these settings and contexts of this size: the machine, not the text" : "");
    said.classList.toggle("warn", off <= -4);
    columns(t.draft.chart, d.kept.map((v, i) => ({ v, title: `guess ${i + 1} kept in ${share(v)} of the steps${d.ever ? " since the server was started" : ""}`, text: d.kept.length <= 6 ? String(Math.round(v)) : "" })), Math.max(1, ...d.kept));
  }
  {
    const c = k.cache;
    setText(t.cache.value, c.prompt ? share(c.cached / c.prompt * 100) : "—");
    setText(t.cache.unit, c.prompt ? "from cache" : "");
    const lost = Math.min(c.lostTok, c.prompt - c.cached);
    stack(t.cache.bar, [{ v: c.cached, color: CACHED, name: whole(c.cached) + " tokens from the cache" }, { v: c.prompt - c.cached - lost, color: READ, name: whole(c.prompt - c.cached - lost) + " new tokens read" }, { v: lost, color: HOLD, name: whole(lost) + " tokens read again" }], c.prompt);
    setText(t.cache.sub, c.prompt ? `${short(c.cached)} of ${short(c.prompt)} tokens` : none);
    setText(t.lost.value, c.lostN ? duration(c.lostSec) : c.prompt ? "0" : "—");
    corner(t.lost, c.lostN ? WHY[c.why] ?? "" : "");
    setText(t.lost.sub, c.lostN ? `${short(c.lostTok)} tokens in ${c.lostN} request${c.lostN === 1 ? "" : "s"}` : c.prompt ? "nothing was read twice" : none);
    setTitle(t.lost.sub, Object.entries(c.by).map(([why, tok]) => `${WHY[why] ?? why}: ${whole(tok)} tokens`).join("\n"));
    t.lost.value.classList.toggle("warn", c.lostN > 0);
  }
  {
    const n = k.tokens, cost = cloudCost({ gen: n.allGen, read: n.allRead, cached: n.allCached }), since = day(new Date(n.since + "T12:00").getTime()), last = n.days.length - 1;
    setText(cloud, cost ? cost + " in the cloud" : "");
    setText(t.all.sub.lastElementChild!, cost ? "" : `today ${short(n.today)}`);
    corner(t.all, "since " + since);
    setTitle(t.all.sub, `Today ${whole(n.today)}\nWritten ${whole(n.allGen)}, read ${whole(n.allRead)}, from the cache ${whole(n.allCached)}`);
    columns(t.all.chart, n.days.map((v, i) => ({ v, title: `${i === last ? "Today" : day(daysAgo(last - i))}: ${short(v)} tokens` })), Math.max(1, ...n.days));
  }
  if (hasMonitor) {
    const e = k.energy, cost = e.per1k !== null ? powerCost(e.per1k * 1000) : null;
    setText(t.energy.value, e.per1k !== null ? exact(e.per1k) : "—");
    setText(t.energy.unit, e.per1k !== null ? "Wh per 1k" : "");
    setText(t.energy.sub.firstElementChild!, e.whPeriod ? energy(e.whPeriod) + (cost ? "," : " in all") : "not measured yet");
    setText(money, cost ? cost + " per 1M" : "set price");
    corner(t.energy, e.whPeriod && prices.power ? powerCost(e.whPeriod)! : "");
  }
}
/* the counter runs on between two pictures: the tokens that are being written count at once */
let shown = 0;
function count(): void {
  const v = state.live?.total ?? 0;
  /* a tab that does not count hears of a finished request a moment later: meanwhile the sum would fall */
  if (v <= shown) return;
  shown = v;
  setText(t.all.value, whole(v));
  t.all.value.classList.toggle("long", v >= 1e9);
}
export function buildKpis(): HTMLElement {
  box.prepend(t.context.box, t.tokens.box, t.split.box, t.draft.box, t.cache.box, t.lost.box, t.all.box, ...(hasMonitor ? [t.energy.box] : []));
  on.frame.on(fill);
  on.live.on(count);
  on.live.on((l) => { const f = state.frame; if (f?.live && l.held !== shownHeld) showContext(f); });
  prices.changed.on(() => { if (state.frame) fill(state.frame); });
  return box;
}
