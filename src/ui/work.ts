/* What was done: the tasks, each with its agents, and the single requests. */
import { clamp, DAY } from "../shared/base.ts";
import { age, clock, day, dayKey, duration, exact, fmtRate, fromTo, percent, share, short, when, whole } from "../shared/format.ts";
import type { Person, RequestDetail, RequestRow, TaskDetail, TaskRow } from "../shared/protocol.ts";
import { Seg } from "../shared/protocol.ts";
import { label, Sheet } from "./canvas.ts";
import { h, renew, setText, show, svg, type Children } from "./dom.ts";
import { Grid, type Line } from "./grid.ts";
import { icon } from "./icons.ts";
import { detailItems, detailPlot, inspect } from "./inspect.ts";
import { linked } from "./link.ts";
import { dialog } from "./pop.ts";
import { cloudCost, powerCost, prices } from "./prices.ts";
import { ask, hasMonitor, hover, on, only, order, periodName, pointAt, setHover, setRange, setView, state, view } from "./state.ts";
import { alpha, FONT, GEN, HEAT, heatOf, HOLD, LINE, MUTE, personColor, READ, TEXT, TOOLS } from "./theme.ts";
import { hideTip, showTip, tipLines, type TipLine } from "./tip.ts";

const dot = (who: Person): HTMLElement => h("i", { class: "dot", style: `background:${personColor(who.no)}` });
const WARM = [0.75, 0.85, 0.92, 0.98];
export const roomText = (ctx: number, nCtx: number, packed = 0): Children => { const p = nCtx ? ctx / nCtx : 0, n = heatOf(p, WARM); return ctx && nCtx ? h("span", { style: n ? `color:${HEAT[n - 1]}` : null, title: `${whole(ctx)} of ${whole(nCtx)}${packed ? `, compacted ${packed}×` : ""}` }, share(p * 100)) : ""; };

/* ── tasks ── */
const tasks = new Grid("Tasks", "No requests yet"), unfolded = new Set<number>();
const STATE: Record<TaskRow["state"], [string, string, string]> = {
  running: ["running", "good", ""], full: ["context full", "bad", "The server refused the last request: it did not fit into the context"], refused: ["refused", "warn", "The last request ended without an answer"],
  cut: ["cut off", "bad", "The last answer reached the end of the context"], circles: ["repeating?", "warn", "The last eight answers were almost equally long and added the same amount: the client may be going in circles"], nearly: ["nearly full", "warn", "The context is more than 90% full"], "": ["", "", ""],
};
const total = (v: TaskRow): number => v.gen + v.read + v.cached;
const ago = (t: number): string => { const ms = Date.now() - t; return ms < 60_000 ? "just now" : age(ms).replace(/ .*/, "") + " ago"; };
/** When it was at work: from its first request to its last, the higher the more of them at once. */
function workPicture(v: TaskRow, from: number, to: number, color: string): SVGSVGElement {
  const len = Math.max(1, to - from), a = (v.start - from) / len * 100, k = Math.max(0.8, (v.last - v.start) / len * 100), step = k / v.work.length, top = v.work.reduce((m, q) => Math.max(m, q), 1);
  let path = "";
  v.work.forEach((q, i) => { const up = Math.min(1, q / top) * 9; if (up > 0.3) path += `M${(a + i * step).toFixed(2)} ${(10 - up).toFixed(1)}h${(step * 1.02).toFixed(2)}V10h${(-step * 1.02).toFixed(2)}z`; });
  return svg("svg", { class: "work", viewBox: "0 0 100 10", preserveAspectRatio: "none", "aria-hidden": "true" }, svg("path", { d: `M${a.toFixed(1)} 9.2h${k.toFixed(1)}v.8h${(-k).toFixed(1)}z`, fill: "#3b4a5c" }), svg("path", { d: path, fill: color }));
}
function rename(v: TaskRow): void {
  const input = h("input", { type: "text", maxlength: "60", value: v.name, placeholder: "e.g. dashboard redesign", "aria-label": "Name of the task" });
  dialog("Name of the task", [input], "Save", () => order({ do: "rename", id: v.id, name: input.value.trim() }));
}
function taskLine(v: TaskRow, part: boolean, from: number, to: number): Line {
  const today = dayKey(Date.now()), date = dayKey(v.start) === today ? "" : day(v.start) + " ", /* over one midnight it is clear without the second day, and there is little room */ time = v.last - v.start < DAY ? date + clock(v.start, false) + "–" + clock(v.last, false) : fromTo(v.start, v.last, false), summary = v.who.no === -2, crew = !part && v.agents, [text, tone, hint] = STATE[v.state], every = { gen: v.gen, read: v.read, cached: v.cached };
  const name = () => part ? [dot(v.who), v.who.name + (v.sums > 1 ? " ×" + v.sums : ""), h("span", { class: "dim" }, " " + clock(v.start, false) + "–" + clock(v.last, false))] : v.name ? [h("b", null, v.name), h("span", { class: "dim" }, " " + time)] : [time], team = !part && v.team.length > 0, on_ = team && unfolded.has(v.id);
  const details = () => [whole(v.gen) + " generated", whole(v.read) + " read", whole(v.cached) + " from the cache", hasMonitor && v.wh ? exact(v.wh) + " Wh" + (prices.power ? ", " + powerCost(v.wh) : "") : "", cloudCost(every) ? cloudCost(every) + " in the cloud" : ""].filter(Boolean).join("\n");
  return {
    key: (part ? "p" : "t") + v.id, class: "row" + (part ? " part" : "") + (team ? " team" : "") + (team || !summary ? " opens" : "") + (summary ? " quiet" : ""),
    sign: [v.id, v.name, dayKey(v.start) === today, v.who.name, v.n, v.gen, v.last, v.state, on_, from, to, Math.round(v.sec), v.work.reduce((a, q) => a + q, 0).toFixed(1), text || ago(v.last), prices.version, v.ctx].join("|"),
    title: summary ? "Requests in which the client had a long conversation summed up, to go on with the summary" : team ? "Click to list the chat and its agents" : "Click for details",
    cells: () => [
      h("span", { class: "name" }, summary ? name() : h("button", { class: "link", title: v.name ? v.name + "\nClick for another name" : "Give it a name", onclick: () => rename(v) }, name()), crew ? h("span", { class: "dim" }, ` ${v.agents} agent${v.agents === 1 ? "" : "s"}`) : ""),
      h("span", { class: tone || "dim", title: hint || null }, v.state === "nearly" ? share(v.ctx / v.nCtx * 100) + " full" : text || ago(v.last)), workPicture(v, from, to, part ? personColor(v.who.no) : GEN), whole(v.n),
      h("b", { title: details() }, short(total(v))), short(v.gen), short(v.read), percent(v.cached, v.cached + v.read), roomText(v.ctx, v.nCtx, v.packed), duration(v.sec),
    ],
    ...(team ? { click: () => { if (on_) unfolded.delete(v.id); else unfolded.add(v.id); fillTasks(); }, pressed: on_ } : summary ? {} : { open: () => taskDetail(v.id, personColor(v.who.no)) }),
  };
}
function fillTasks(): void {
  const t = state.tasks;
  if (!t) return;
  tasks.columns([{ name: "Task" }, { name: "Status" }, { name: "At work", class: "wide" }, { name: "Requests" }, { name: "Tokens", hint: "Generated, read and cached together. Point at a number for the parts" }, { name: "Written" }, { name: "Read", hint: "Prompt tokens that were not in the cache" }, { name: "Cache", hint: "Share of the prompts taken from the cache" }, { name: "Context", hint: "How full the context is now" }, { name: "Time", hint: "Time in which the model was reading or generating" }]);
  const lines: Line[] = [];
  for (const v of t.tasks) {
    const team = v.team, from = Math.min(v.start, ...team.map((q) => q.start)), to = Math.max(v.last, ...team.map((q) => q.last));
    lines.push(taskLine(v, false, from, to));
    if (team.length && unfolded.has(v.id)) for (const q of team) lines.push(taskLine(q, true, from, to));
  }
  const s = t.short;
  if (s) lines.push({ key: "short", class: "quiet", sign: [s.n, s.ids.length, s.gen].join(), title: "One or two small requests each, such as titles and quick questions", cells: () => [`${s.ids.length} short one${s.ids.length === 1 ? "" : "s"}`, "", "", whole(s.n), short(total(s)), short(s.gen), short(s.read), percent(s.cached, s.cached + s.read), "", duration(s.sec)] });
  tasks.set(lines);
}
const talksOf = (key: string): number[] => { const id = Number(key.slice(1)), list = state.tasks?.tasks ?? [], v = key[0] === "t" ? list.find((q) => q.id === id) : key[0] === "p" ? list.flatMap((q) => q.team).find((q) => q.id === id) : undefined; return v ? [...v.ids, ...(key[0] === "t" ? v.team.flatMap((q) => q.ids) : [])] : []; };
linked.changed.on(() => { requests.mark((key) => linked.times.has(Number(key))); tasks.mark((key) => talksOf(key).some((id) => linked.talks.has(id))); });
tasks.onPoint = (key) => {
  if (key === "short") { pointAt({ ids: state.tasks?.short?.ids ?? [] }); return; }
  const id = key && /^[tp]\d+$/.test(key) ? Number(key.slice(1)) : 0, list = state.tasks?.tasks ?? [], v = key?.startsWith("t") ? list.find((q) => q.id === id) : list.flatMap((q) => q.team).find((q) => q.id === id);
  pointAt(v ? { ids: key!.startsWith("t") ? [...new Set([...v.ids, ...v.team.flatMap((q) => q.ids)])] : v.ids } : null);
};

const KIND: Record<number, [string, string]> = { [Seg.gen]: ["writes", GEN], [Seg.read]: ["reads", READ], [Seg.hold]: ["paused", HOLD], [Seg.agents]: ["waits for agents", "#3b4657"], [Seg.summary]: ["waits for its summary", "#2a323d"], [Seg.tools]: ["tools", TOOLS] };
/** How the context grew while it was at work. Longer breaks are left out and marked. */
function taskDetail(id: number, tint: string): { node: HTMLElement; gone: () => void } {
  const plot = h("div", { class: "task-plot" }), info = h("div", { class: "task-info" }), node = h("div", { class: "unfold" }, plot, info);
  let d: TaskDetail | null = null, near: TaskDetail["parts"][number] | null = null;
  /** Where every piece lies: longer breaks take no room, so a moment cannot be told from its place alone. */
  let pieces: { a: number; b: number; p: TaskDetail["parts"][number] }[] = [];
  const sheet = new Sheet(plot, (ctx, w, height) => {
    if (!d) return;
    pieces = [];
    const L = 40, bottom = height - 26, active = d.parts.reduce((a, p) => a + (p.kind === -1 ? 0 : p.to - p.from), 0), breaks = d.breaks, k = (w - L - breaks * 5) / Math.max(1, active), top = Math.max(1, ...d.parts.map((p) => Math.max(p.ctx0, p.ctx1))) * 1.08, y = (v: number) => bottom - v / top * (bottom - 8);
    ctx.font = "10.5px " + FONT;
    ctx.textAlign = "right";
    for (const q of [0, 0.5, 1]) { const v = top / 1.08 * q; ctx.fillStyle = LINE; ctx.fillRect(L, Math.round(y(v)), w - L, 1); ctx.fillStyle = MUTE; label(ctx, short(v, 2), L - 6, y(v)); }
    let x = L;
    const places = new Map<number, number>();
    for (const p of d.parts) {
      if (p.kind === -1) { pieces.push({ a: x, b: x + 5, p }); ctx.fillStyle = "#2c3a4a"; for (let q = 0; q < bottom + 12; q += 6) ctx.fillRect(x + 2, q, 1, 3); x += 5; continue; }
      const wide = (p.to - p.from) * k, color = KIND[p.kind]?.[1] ?? MUTE;
      ctx.beginPath(); ctx.moveTo(x, y(p.ctx0)); ctx.lineTo(x + wide, y(p.ctx1)); ctx.lineTo(x + wide, bottom); ctx.lineTo(x, bottom); ctx.closePath();
      ctx.fillStyle = alpha(tint, p.kind === Seg.gen ? 0.32 : 0.16);
      ctx.fill();
      ctx.beginPath(); ctx.moveTo(x, y(p.ctx0)); ctx.lineTo(x + wide, y(p.ctx1)); ctx.strokeStyle = tint; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.fillStyle = color;
      ctx.fillRect(x, bottom + 3, Math.max(0.6, wide), 7);
      if (p.t && p.kind === Seg.read && !places.has(p.t)) places.set(p.t, x);
      pieces.push({ a: x, b: x + wide, p });
      x += wide;
    }
    /* the request under the pointer, or the one that is pointed at elsewhere */
    const lit = pieces.filter((q) => q.p.t && (near ? near.t === q.p.t : linked.times.has(q.p.t)));
    if (lit.length && (near || linked.times.size < 40)) for (const q of lit) { ctx.fillStyle = "rgba(201,214,232,.2)"; ctx.fillRect(q.a, 0, Math.max(1, q.b - q.a), bottom + 11); }
    if (hover.t !== null) { const q = pieces.find((z) => z.p.from <= hover.t! && z.p.to >= hover.t!); if (q) { ctx.fillStyle = alpha(TEXT, 0.55); ctx.fillRect(Math.round(q.a + (hover.t - q.p.from) / Math.max(1, q.p.to - q.p.from) * (q.b - q.a)), 0, 1, bottom + 11); } }
    ctx.textAlign = "center";
    const taken: number[] = [];
    for (const j of d.jumps) { const px = places.get(j.t); if (px === undefined || taken.some((q) => Math.abs(q - px) < 40)) continue; taken.push(px); ctx.fillStyle = "#e8edf4"; label(ctx, "+" + short(j.d, 2), clamp(px, L + 16, w - 18), 6); ctx.fillRect(px, 13, 1, bottom - 13); }
    ctx.fillStyle = MUTE;
    ctx.textAlign = "left";
    label(ctx, when(d.from, false), L, height - 7);
    ctx.textAlign = "right";
    label(ctx, when(d.to, false), w, height - 7);
  });
  const find = (e: PointerEvent | MouseEvent) => { const x = e.clientX - plot.getBoundingClientRect().left; let best: (typeof pieces)[number] | null = null, far = 4; for (const q of pieces) { const off = x < q.a ? q.a - x : x > q.b ? x - q.b : 0; if (off < far) { far = off; best = q; } } return best && { ...best, x }; };
  const forget = () => { near = null; hideTip(); setHover(null); sheet.later(); };
  plot.addEventListener("pointermove", (e) => {
    const q = find(e);
    if (!q) { if (near) forget(); return; }
    const { p } = q, t = p.from + clamp((q.x - q.a) / Math.max(0.5, q.b - q.a), 0, 1) * (p.to - p.from), ctx = p.ctx0 + (p.ctx1 - p.ctx0) * (t - p.from) / Math.max(1, p.to - p.from), lines: TipLine[] = [];
    near = p;
    if (p.n) lines.push({ color: KIND[p.kind]?.[1] ?? MUTE, name: p.kind === Seg.read ? "read" : "written", value: whole(p.n), more: p.tps ? `at ${fmtRate(p.tps)} tok/s` : "" });
    lines.push({ name: "context", value: whole(ctx) });
    plot.style.cursor = p.t ? "pointer" : "default";
    showTip(e.clientX, e.clientY, tipLines(`${when(t)}, ${p.kind === -1 ? "break" : KIND[p.kind]?.[0] ?? ""} ${duration((p.to - p.from) / 1000)}`, lines, p.t ? "Click for this request" : ""));
    setHover(t, plot);
    sheet.later();
  });
  plot.addEventListener("pointerleave", forget);
  plot.addEventListener("click", (e) => { const q = find(e); if (q?.p.t) { hideTip(); void inspect(q.p.t, { x: e.clientX, y: e.clientY }); } });
  const again = [linked.changed.on(() => sheet.later()), on.hover.on(() => sheet.later())];
  const load = () => void ask<TaskDetail>({ about: "task", id, width: 900 }).then((a) => {
    d = a;
    if (!a) { info.replaceChildren(h("p", { class: "note" }, "The requests of this task are no longer stored")); plot.remove(); return; }
    sheet.later();
    renew(info, [h("div", { class: "key" }, Object.entries(KIND).filter(([k]) => a.sums[k]! > 0.05).map(([k, [name, color]]) => h("span", null, h("i", { style: `background:${color}` }), `${name} ${duration(a.sums[k]!)}`)), a.breaks ? h("span", null, `${a.breaks} break${a.breaks === 1 ? "" : "s"}, ${duration(a.breakSec)}`) : null),
      h("dl", { class: "items" }, a.items.map(([label, text, hint]) => h("div", { title: hint || null }, h("dt", null, label), h("dd", null, text))),
        a.jumps.length ? h("div", { title: "The requests that added most to the context: files, results of tools, long messages" }, h("dt", null, "Largest additions"), h("dd", null, a.jumps.map((j, i) => [i ? ", " : "", h("button", { class: "link more", onclick: (e) => void inspect(j.t, e.currentTarget as HTMLElement), onpointerenter: () => pointAt({ t: j.t }), onpointerleave: () => pointAt(null) }, `+${short(j.d)} at ${when(j.t, false)}`)]))) : null), h("div", { class: "row" }, h("button", { class: "ghost", onclick: () => setRange(a.from - 1000, a.to + 1000) }, "Show this time above"), h("button", { class: "ghost", onclick: () => only(id) }, "List its requests"))]);
  });
  load();
  /* as long as it goes on there is more to tell after every request */
  const many = () => state.tasks?.tasks.flatMap((v) => (v.team.length ? v.team : [v])).find((v) => v.id === id)?.n;
  let n = many();
  again.push(on.table.on((name) => { if (name === "tasks" && n !== (n = many())) load(); }));
  return { node, gone: () => { again.forEach((off) => off()); sheet.remove(); } };
}

/* ── requests ── */
const requests = new Grid("Requests", "No finished requests in this period"), count = h("span", { class: "sub" }), chip = h("button", { class: "chip", hidden: true, onclick: () => setView({ only: null }) });
requests.onSort = (key) => setView({ sort: { key, down: view.sort.key === key ? !view.sort.down : true } });
requests.onPoint = (key) => pointAt(key && key !== "none" ? { t: Number(key) } : null);
/** Another period may hold the same requests: then there is no new table, but another name for the time. */
function tellCount(): void { const t = state.requests; if (t) setText(count, t.count ? `${whole(t.count)} in ${periodName()}${t.cut ? `, first ${t.rows.length} shown` : ""}` : ""); }
function fillRequests(): void {
  const t = state.requests;
  if (!t) return;
  /* with a single chat nobody has to be named */
  const top = Math.max(1, ...t.rows.map((x) => x.tps)), who = t.people > 1 || !!t.only || t.rows.some((x) => x.n > 1);
  requests.node.classList.toggle("named", who);
  requests.columns([{ key: "t", name: "Time" }, ...(who ? [{ key: "who", name: "Sent by", hint: "The main chat or one of the agents it started. Click a name to list only its requests" }] : []), { key: "tps", name: "tok/s", class: "wide" }, { key: "gen", name: "Written" }, { key: "prompt", name: "Prompt" }, { key: "cached", name: "Cache", hint: "Share of the prompt taken from the cache" }, { key: "ctx", name: "Context", hint: "Size of the conversation after the answer" },
    ...(t.draft ? [{ key: "draft", name: "Guessed", hint: "Share of the tokens guessed ahead that were kept" }] : []), { key: "wait", name: "Reading", hint: "Until the first token" }, { key: "time", name: "Total" }], view.sort);
  requests.set(t.rows.map((x): Line => ({
    key: String(x.t), class: "row" + (x.side ? " quiet" : ""), sign: [who, x.who?.name, x.who?.no, x.tps, x.slow, x.lost, x.draft, view.only, t.draft, Math.round(top), dayKey(x.t) === dayKey(Date.now())].join("|"), title: x.side ? "A small request beside a larger conversation, such as giving the chat a name" : "Click for details", open: () => requestDetail(x),
    cells: () => [when(x.t), ...(who ? [x.n > 1 ? h("span", { class: "dim" }, x.n + " together") : x.who ? h("button", { class: "link who" + (view.only === x.who.id ? " on" : ""), onclick: () => only(x.who!.id) }, dot(x.who), x.who.name) : h("span", { class: "dim" }, x.side ? "small" : "")] : []),
      h("span", { class: "speed" + (x.slow ? " warn" : ""), style: `--part:${(x.tps / top).toFixed(3)}`, title: x.slow || null }, x.tps ? fmtRate(x.tps) : "—"), whole(x.gen), whole(x.prompt),
      h("span", { class: x.lost ? "warn" : null, title: x.lost || null }, x.cached === null ? "" : percent(x.cached, x.prompt)), x.ctx ? [short(x.ctx), " ", h("span", { class: "dim" }, roomText(x.ctx, x.nCtx))] : "", ...(t.draft ? [x.draft === null ? "" : Math.round(x.draft) + "%"] : []), duration(x.wait),
      h("span", { class: x.stopped || x.hold > 0.5 ? "warn" : null, title: x.stopped ? (x.stopped === "client" ? "Stopped by the client before the answer was complete" : "Stopped by an error of the server") : x.hold > 0.5 ? `Includes a pause of ${duration(x.hold)}: the shared context was full` : null }, duration(x.sec) + (x.stopped ? " stopped" : ""))],
  })));
  tellCount();
  show(chip, !!t.only);
  if (t.only) chip.replaceChildren(dot(t.only), `${t.only.name}: ${whole(t.count)} of ${whole(t.all)}`, icon("close", 11));
}
function requestDetail(x: RequestRow): { node: HTMLElement; gone: () => void } {
  const host = h("div", { class: "inspect-plot" }), node = h("div", { class: "unfold" }, host);
  let plot: ReturnType<typeof detailPlot> = null, over = false;
  void ask<RequestDetail>({ about: "request", t: x.t }).then((d) => {
    if (!d || over) return;
    plot = detailPlot(d, host);
    if (!plot) host.remove();
    node.append(h("div", null, ...[d.slow, x.lost].filter(Boolean).map((s) => h("p", { class: "note warn" }, s)), detailItems(d), h("div", { class: "row" }, h("button", { class: "ghost", onclick: () => { const pad = Math.max(500, (d.to - d.from) * 0.15); setRange(d.from - pad, d.to + pad); } }, "Show this time above"))));
  });
  return { node, gone: () => { over = true; plot?.remove(); } };
}

export function buildTasks(): HTMLElement {
  on.table.on((name) => { if (name === "tasks") fillTasks(); });
  prices.changed.on(fillTasks);
  /* "3m ago" grows older */
  setInterval(() => { if (!document.hidden) fillTasks(); }, 30_000);
  return h("section", { class: "card tasks" }, h("header", null, h("h2", { title: "The server does not know the client's sessions. Requests belong to one task when they continue the same conversation; the agents that a chat has started are listed under it." }, "Tasks")), tasks.node);
}
export function buildRequests(): HTMLElement {
  on.table.on((name) => { if (name === "requests") fillRequests(); });
  on.frame.on(tellCount);
  return h("section", { class: "card requests" }, h("header", null, h("h2", null, "Requests"), count, chip), requests.node);
}
