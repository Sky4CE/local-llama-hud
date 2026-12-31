/* When it was used: the last 24 hours one by one, the last 30 days, or both together as a map, which can also be
 * looked at as a town of bars. As tokens, or as time: that of the model and, on top of it, that in which only the client
 * was at work. The present hour grows with what is running. A colour of the map tells one amount, a bar two: what was
 * generated and, on top of it, what was read. */
import { DAY, HOUR } from "../shared/base.ts";
import { day, duration, short, stretchAround, weekday, whole } from "../shared/format.ts";
import { afterDraw, label, Sheet, type Ctx } from "./canvas.ts";
import { h, recall, remember, setAttr, setStyle, setText } from "./dom.ts";
import { effects } from "./effects.ts";
import { icon } from "./icons.ts";
import { apart, Camera, drawBars, drawGuides, drawRoom, drawScales, handle, onTop, outlineBar, pickBar, roomAround, shape, Texts, View, type Axes, type Exact } from "./space.ts";
import { hover, on, pointAt, setRange, state } from "./state.ts";
import { alpha, CACHED, DIM, FONT, GEN, LINE, mix, MUTE, PANEL, READ, TEXT, TOOLS } from "./theme.ts";
import { roundUp, valueTicks } from "./ticks.ts";
import { hideTip, showTip, tipLines, type TipLine } from "./tip.ts";

type Mode = "day" | "month" | "map";
const KEY = "local-llama-hud-activity", KEY_MODE = "local-llama-hud-hours", KEY_3D = "local-llama-hud-hours-3d", MODES: [Mode, string, string][] = [["day", "24", " hours"], ["month", "30", " days"], ["map", "Map", ""]];
const BLUE = ["#17304f", "#1f4f86", "#2f7fd0", "#6db3ff", "#cfe6ff"], FLOOR = "#151d28";
let what: "tokens" | "time" = recall(KEY) === "time" ? "time" : "tokens", mode: Mode = MODES.find(([m]) => m === recall(KEY_MODE))?.[0] ?? "map", three = recall(KEY_3D) !== "off";
/** As large as the window it can be brought nearer: only the last so many hours, or days. */
const ALL = { day: 24, month: 30, map: 30 }, LEAST = { day: 6, month: 7, map: 4 };
let near = 1;
const shownOf = (m: Mode): number => Math.max(LEAST[m], Math.round(ALL[m] * near));
const host = h("div", { class: "map-box" }), key = h("div", { class: "key sums" }), title = h("h2"), HOME = { yaw: -0.44, pitch: 0.43 }, cam = new Camera(() => redraw(), HOME, { yaw: 0, pitch: 1.5 });
const pad2 = (n: number): string => String(n).padStart(2, "0");

/* ── what is known ── */
interface Part { gen: number; read: number; cached: number; sec: number; tools: number; n: number }
/** The place of a moment in the table: day × 24 + hour; -1 if it is not in there. */
function cellOf(t: number): number {
  const days = state.activity?.days ?? [];
  let d = days.length - 1;
  if (d < 0 || t < days[0]! || t >= days[d]! + 25 * HOUR) return -1;
  while (days[d]! > t) d--;
  return new Date(t).getDate() === new Date(days[d]!).getDate() ? d * 24 + new Date(t).getHours() : -1;
}
/** Where the present hour and the one before it are in the table: asked for every hour of every picture, worked out once. */
let present = { from: 0, days: [] as number[], k: -1, before: -1 };
/** One hour. The present one the engine tells with everything that is running, and the time of the one before too, for what is running may have begun in it. The table has only what has ended. */
function hourAt(k: number): Part {
  const a = state.activity!, l = state.live?.hour;
  if (l && (present.from !== l.from || present.days !== a.days)) present = { from: l.from, days: a.days, k: cellOf(l.from), before: cellOf(l.before.from) };
  if (l && k === present.k) return l;
  const { sec, tools } = l && k === present.before ? l.before : { sec: a.sec[k]!, tools: a.tools[k]! };
  return { gen: a.gen[k]!, read: a.read[k]!, cached: a.cached[k]!, sec, tools, n: a.n[k]! };
}
function sumOf(cells: readonly number[]): Part {
  const s = { gen: 0, read: 0, cached: 0, sec: 0, tools: 0, n: 0 };
  for (const k of cells) if (k >= 0) { const p = hourAt(k); s.gen += p.gen; s.read += p.read; s.cached += p.cached; s.sec += p.sec; s.tools += p.tools; s.n += p.n; }
  return s;
}
/** A column stands on one part and has the other one on top. The map has only one colour: there the time is that of the model alone. */
const partsOf = (p: Part): [number, number] => (what === "tokens" ? [p.gen, p.read] : [p.sec, mode === "map" ? 0 : p.tools]);
const value = (p: Part): number => { const [low, high] = partsOf(p); return low + high; };
/** An hour or a day: what the pointer can be at. */
interface Spot { from: number; to: number; cells: number[] }
const dayCells = (i: number): number[] => Array.from({ length: 24 }, (_, q) => i * 24 + q);
/** Twice a year a day has 23 or 25 hours. */
const wholeDay = (i: number): Spot => { const { days } = state.activity!; return { from: days[i]!, to: stretchAround(days[i]!, DAY)[1], cells: dayCells(i) }; };
function columns(): Spot[] {
  const { days } = state.activity!;
  if (mode === "month") return days.map((_, i) => wholeDay(i)).slice(skip());
  const [now] = stretchAround(Date.now(), HOUR), many = shownOf("day"), list = Array.from({ length: many }, (_, i) => { const from = now - (many - 1 - i) * HOUR; return { from, to: from + HOUR, cells: [cellOf(from)] }; });
  /* in the night in which the clocks go back an hour comes twice, and the table has one place for both: the second one has it, and stands for both */
  return list.map((c, i) => (c.cells[0]! < 0 ? c : c.cells[0] === list[i + 1]?.cells[0] ? { ...c, cells: [] } : c.cells[0] === list[i - 1]?.cells[0] ? { ...c, from: list[i - 1]!.from } : c));
}
/** Of the days in the table the last `rows()` are shown; the ones before are left out. */
const rows = (): number => Math.min(shownOf("map"), state.activity!.days.length), skip = (): number => state.activity!.days.length - rows();
const spotAt = (i: number, j: number): Spot => { const at = new Date(state.activity!.days[i]!).setHours(Math.max(0, j)); return j < 0 ? wholeDay(i) : { from: at, to: new Date(state.activity!.days[i]!).setHours(j + 1), cells: [i * 24 + j] }; };

/* ── what belongs to the place the pointer is at on another chart ── */
let lit = new Set<number>(), litSign = "";
function light(): void {
  const s = hover.span, now = new Set<number>();
  if (s) for (let i = 0; i < s.spans.length; i += 2) for (let t = s.spans[i]!, b = s.spans[i + 1]!; ; t = Math.min(b, new Date(t).setMinutes(60, 0, 0))) { const k = cellOf(t); if (k >= 0 && (t < b || t === s.spans[i])) now.add(k); if (t >= b) break; }
  else if (hover.t !== null) { const k = cellOf(hover.t); if (k >= 0) now.add(k); }
  const sign = [...now].join();
  if (sign === litSign) return;
  litSign = sign;
  lit = now;
  redraw();
}

/* ── the scale ── */
interface Scale { top: number; ticks: { v: number; text: string }[] }
/** Tokens, or minutes, or hours where it comes to hours: of those other numbers are round. */
function scaleOf(most: number, count: number): Scale {
  if (what === "tokens") { const top = roundUp(Math.max(1000, most) * 1.02); return { top, ticks: valueTicks(0, top, count).map((v) => ({ v, text: short(v) })) }; }
  const [unit, name] = most > 5400 ? [3600, "h"] : [60, "m"], step = [1, 2, 3, 5, 10, 15, 20, 30].find((s) => most / unit / s <= count) ?? 60, top = Math.max(1, Math.ceil(most / unit * 1.02 / step * 2) / 2) * step;
  return { top: top * unit, ticks: Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => ({ v: i * step * unit, text: i ? i * step + name : "0" })) };
}
const crisp = (v: number): number => Math.round(v * data.dpr) / data.dpr;
/** What was drawn of the present hour and of the one before it, so that a new picture is made only when it can be seen. */
let drawn = { v: 0, px: 0, hour: 0 };
const lately = (): number => (mode === "month" ? value(sumOf(dayCells(state.activity!.days.length - 1))) : value(sumOf([present.k, present.before])));
const drew = (px: number): void => { hourAt(0); drawn = { v: lately(), px, hour: stretchAround(Date.now(), HOUR)[0] }; };
const amount = (v: number): string => (what === "tokens" || !v ? short(v) : duration(v).replace(/ 00s$/, ""));

/* ── columns ── */
const L = 36, R = 4, T = 16, B = 18;
let spot: Spot | null = null, /** `on` = the same place on the chart, `top` = the upper edge of the chart in the window. */ pointer: { x: number; y: number; on: [number, number]; top: number } | null = null;
function drawColumns(ctx: Ctx, w: number, height: number): void {
  const list = columns(), parts = list.map((c) => sumOf(c.cells)), v = parts.map(value), bottom = height - B, scale = scaleOf(Math.max(...v), Math.max(2, Math.round((bottom - T) / 50))), step = (w - L - R) / list.length, gap = Math.min(6, Math.max(2, step * 0.22)), y = (q: number) => bottom - q / scale.top * (bottom - T), x = (i: number) => L + i * step, round = Math.min(3, (step - gap) / 3), last = list.length - 1;
  drew((bottom - T) / scale.top);
  list.forEach((c, i) => { if (c.cells.some((k) => lit.has(k)) || spot?.from === c.from) { ctx.fillStyle = "rgba(201,214,232,.1)"; ctx.fillRect(x(i), 0, step, bottom); } });
  ctx.textAlign = "right";
  for (const q of scale.ticks) { ctx.fillStyle = q.v ? LINE : "#2c3a4a"; ctx.fillRect(L, Math.round(y(q.v)), w - L - R, 1); ctx.fillStyle = MUTE; label(ctx, q.text, L - 6, y(q.v)); }
  parts.forEach((p, i) => {
    /* on whole pixels of the screen, else their edges are blurred */
    const a = crisp(x(i) + gap / 2), wide = crisp(x(i) + step - gap / 2) - a, put = (low: number, high: number, color: string, end: boolean) => { const t = crisp(Math.min(bottom - 1, y(high))), b = crisp(y(low)); ctx.fillStyle = color; ctx.beginPath(); if (end) ctx.roundRect(a, t, wide, Math.max(1, b - t), [round, round, 0, 0]); else ctx.rect(a, t, wide, Math.max(1, b - t)); ctx.fill(); };
    const [low, high] = partsOf(p);
    if (low) put(0, low, GEN, !high);
    /* a hair of nothing keeps the two apart */
    if (high) put(low + (low ? 1 / drawn.px : 0), Math.max(low + high, low + 2 / drawn.px), what === "tokens" ? READ : TOOLS, true);
  });
  /* the figures of the highest ones, as far as they do not stand in each other's way */
  ctx.textAlign = "center";
  const taken: [number, number][] = [];
  ctx.strokeStyle = PANEL; ctx.lineWidth = 3; ctx.lineJoin = "round";
  for (const i of v.map((_, i) => i).filter((i) => v[i]! > 0).sort((a, b) => v[b]! - v[a]!).slice(0, 8)) {
    const text = amount(v[i]!), half = ctx.measureText(text).width / 2 + 3, at = Math.min(w - half, Math.max(L + half - 3, x(i + 0.5)));
    if (v[i]! < scale.top * 0.06 || taken.some(([a, b]) => at - half < b && at + half > a) || v.some((q, k) => k !== i && Math.abs(x(k + 0.5) - at) < half + step / 2 - gap && y(q) < y(v[i]!) - 2)) continue;
    taken.push([at - half, at + half]);
    /* with an edge: a line of the grid may run just there */
    ctx.strokeText(text, at, y(v[i]!) - 8 + 10.5 * 0.35);
    ctx.fillStyle = i === last ? TEXT : DIM;
    label(ctx, text, at, y(v[i]!) - 8, 10.5);
  }
  /* below them the hour, or the day. The new day and the present come first, the others where there is room beside them */
  const names = list.map((c, i) => {
    const d = new Date(c.from), hour = d.getHours(), first = mode === "day" && !hour;
    if (first && i) { ctx.fillStyle = "#2c3a4a"; ctx.fillRect(Math.round(x(i)), T, 1, bottom - T + 4); }
    return { i, first, text: mode === "month" ? (i === last ? "today" : d.getDay() === 1 || step >= 46 ? day(c.from) : "") : first ? day(c.from) : pad2(hour), order: i === last ? 0 : first ? 1 : hour % 6 === 0 ? 2 : hour % 2 === 0 ? 3 : 4 };
  }), under: [number, number][] = [], every = mode === "month" || step >= 17 ? 4 : step >= 9 ? 3 : 2;
  for (const { i, first, text } of names.filter((q) => q.text && q.order <= every).sort((a, b) => a.order - b.order || a.i - b.i)) {
    const half = ctx.measureText(text).width / 2, at = Math.min(w - half, Math.max(L + half - 4, x(i + 0.5)));
    if (under.some(([a, b]) => at - half - 5 < b && at + half + 5 > a)) continue;
    under.push([at - half, at + half]);
    ctx.fillStyle = i === last ? TEXT : first ? DIM : MUTE;
    label(ctx, text, at, height - 8);
  }
  if (v.some((q) => q > 0)) return;
  const text = `no requests in the last ${list.length} ${mode === "day" ? "hours" : "days"}`, at = (L + w) / 2;
  ctx.fillStyle = PANEL; ctx.fillRect(at - ctx.measureText(text).width / 2 - 4, height * 0.46 - 8, ctx.measureText(text).width + 8, 16);
  ctx.fillStyle = MUTE; label(ctx, text, at, height * 0.46, 10.5);
}

/* ── the map ── */
const ML = 26, MR = 36, MT = 2, MB = 46;
/** One hue from dark to light: more is brighter. */
function ramp(v: number, stops: readonly string[]): string { const p = Math.min(1, Math.max(0, v)) * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(p)); return mix(stops[i]!, stops[i + 1]!, p - i); }
function values(): { v: Float64Array; top: number; now: number } {
  const n = state.activity!.days.length * 24, v = new Float64Array(n);
  let top = 0;
  for (let k = skip() * 24; k < n; k++) { v[k] = value(hourAt(k)); if (v[k]! > top) top = v[k]!; }
  return { v, top, now: cellOf(Date.now()) };
}
function drawMap(ctx: Ctx, w: number, height: number): void {
  const before = skip(), days = state.activity!.days.slice(before), { v, top } = values(), cw = (w - ML - MR) / days.length, ch = (height - MT - MB) / 24, gap = Math.min(1.5, cw * 0.1, ch * 0.16), byDay = days.map((_, i) => dayCells(before + i).reduce((s, k) => s + v[k]!, 0)), byHour = Array.from({ length: 24 }, (_, j) => days.reduce((s, _d, i) => s + v[(before + i) * 24 + j]!, 0));
  drew(40 / Math.max(1, top));
  const box = (k: number): [number, number, number, number] => [ML + ((k / 24 | 0) - before) * cw + gap, MT + k % 24 * ch + gap, cw - gap * 2, ch - gap * 2];
  /* a few very busy hours would make all others look empty: the root spreads them */
  for (let k = before * 24; k < v.length; k++) { ctx.fillStyle = v[k] ? ramp(Math.sqrt(v[k]! / top), BLUE) : FLOOR; ctx.fillRect(...box(k)); }
  ctx.strokeStyle = TEXT; ctx.lineWidth = 1.25;
  for (const k of new Set([...lit, ...(spot?.cells.length === 1 ? spot.cells : [])])) if (k >= before * 24) { const [x, y, a, b] = box(k); ctx.strokeRect(x - 0.6, y - 0.6, a + 1.2, b + 1.2); }
  ctx.fillStyle = MUTE; ctx.textAlign = "right";
  for (const q of [0, 6, 12, 18]) label(ctx, pad2(q), ML - 6, MT + (q + 0.5) * ch);
  const y0 = height - 15, most = Math.max(1, ...byDay), wide = Math.max(1, ...byHour), inDay = (i: number) => (spot ? spot.cells : [...lit]).some((k) => k >= 0 && (k / 24 | 0) === before + i), inHour = (j: number) => (spot ? (spot.cells.length === 1 ? spot.cells : []) : [...lit]).some((k) => k % 24 === j);
  byDay.forEach((q, i) => { const up = Math.max(1, q / most * (MB - 21)); ctx.fillStyle = inDay(i) ? TEXT : GEN; if (q) ctx.fillRect(ML + i * cw + 1, y0 - up, cw - 2, up); });
  byHour.forEach((q, j) => { ctx.fillStyle = inHour(j) ? TEXT : "#3b6ea8"; if (q) ctx.fillRect(w - MR + 4, MT + j * ch + 1, Math.max(1, q / wide * (MR - 6)), Math.max(1, ch - 2)); });
  ctx.fillStyle = MUTE; ctx.textAlign = "center";
  days.forEach((d, i) => { if (new Date(d).getDay() === 1 || cw >= 46) label(ctx, day(d), Math.max(ML + 14, ML + (i + 0.5) * cw), height - 7); });
}

/* ── the same with bars: hours to the right, days towards the viewer, today in front ── */
interface Town { v: View; axes: Axes; high: Float64Array; top: number; now: number; /** Its first hour, and how many there are. */ first: number; cols: number }
let town: Town | null = null;
/** The hour in column i on day j, as its place in the table, and how high it is. */
const cellAt = (i: number, j: number): number => (skip() + j) * 24 + town!.first + i, high = (i: number, j: number): number => town!.high[cellAt(i, j)]!;
/** Hours at both ends that were empty on all days are left out: they would only make the bars thinner. */
function hoursIn(v: Float64Array): { first: number; cols: number } {
  let a = 24, b = -1;
  v.forEach((q, k) => { if (q) { a = Math.min(a, k % 24); b = Math.max(b, k % 24); } });
  if (b < 0) return { first: 0, cols: 24 };
  while (b - a < 7) { if (a > 0) a--; if (b < 23) b++; }
  return { first: a, cols: b - a + 1 };
}
function drawTown(ctx: Ctx, w: number, height: number): void {
  cam.fit(w, height);
  const days = state.activity!.days.slice(skip()), { v, top: most, now } = values(), n = days.length, box = new View(cam, cam.home, w, height, { left: 46, right: 24, top: 20, bottom: 32 }, 0.88, 1.8), scale = scaleOf(most, Math.min(8, Math.max(2, Math.round(box.H / 22)))), room = apart(box, "z", 40) * n, { first, cols } = hoursIn(v), step = [1, 2, 3, 6].find((q) => q >= apart(box, "x", 32) * cols) ?? 12;
  /* the Mondays, or every day where there is room for all of them */
  const mondays = days.flatMap((d, i) => ((room <= 1 || new Date(d).getDay() === 1) && n - 1 - i > room * 0.8 ? [room <= 1 ? { at: (i + 0.5) / n, text: day(d), bare: true } : { at: i / n, text: day(d) }] : [])), hours = Array.from({ length: 24 }, (_, q) => q).filter((q) => q % step === 0 && q >= first && q <= first + cols).map((q) => ({ at: (q - first) / cols, text: pad2(q) + ":00" }));
  town = { v: box, top: scale.top, now, first, cols, high: v.map((q) => q / scale.top), axes: { x: { title: "hour", ticks: hours }, y: { title: what === "time" ? "model at work" : "tokens", ticks: scale.ticks.map((q) => ({ at: q.v / scale.top, text: q.text })) }, z: { title: "day", ticks: [{ at: (n - 0.5) / n, text: "today", strong: true, bare: true }, ...mondays] } } };
  drew(box.H / scale.top);
  drawRoom(ctx, box, town.axes, data.dpr);
  shape(ctx, box, [[0, 0, (n - 1) / n], [1, 0, (n - 1) / n], [1, 0, 1], [0, 0, 1]]); ctx.fillStyle = alpha(GEN, 0.16); ctx.fill();
  /* the shadows: on the wall behind the busiest day of every hour, on the one beside it the busiest hour of every day */
  ctx.fillStyle = alpha(GEN, 0.13);
  for (let i = 0; i < cols; i++) { let q = 0; for (let j = 0; j < n; j++) q = Math.max(q, high(i, j)); if (q) { shape(ctx, box, [[i / cols, 0, box.bz], [(i + 1) / cols, 0, box.bz], [(i + 1) / cols, q, box.bz], [i / cols, q, box.bz]]); ctx.fill(); } }
  for (let j = 0; j < n; j++) { let q = 0; for (let i = 0; i < cols; i++) q = Math.max(q, high(i, j)); if (q) { shape(ctx, box, [[box.bx, 0, j / n], [box.bx, 0, (j + 1) / n], [box.bx, q, (j + 1) / n], [box.bx, q, j / n]]); ctx.fill(); } }
  ctx.fillStyle = "rgba(3,6,10,.34)";
  const [gx, gz] = roomAround(box, cols, n);
  for (let j = 0; j < n; j++) for (let i = 0; i < cols; i++) if (high(i, j) > 0) { const s = 1 + Math.min(0.5, 0.12 + high(i, j) * 2), x0 = i / cols + gx, z0 = j / n + gz, x1 = Math.min(1, x0 + (1 / cols - gx * 2) * s), z1 = Math.min(1, z0 + (1 / n - gz * 2) * s); shape(ctx, box, [[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1]]); ctx.fill(); }
  /* today in full colours, the days before it a little calmer. What is pointed at stands out because all others step back */
  const own = new Set([...lit, ...(spot?.cells ?? [])]), tone = (color: string, k: number) => (own.size && !own.has(k) ? mix(color, "#141c27", 0.68) : k >= v.length - 24 ? color : mix(color, "#141c27", 0.16));
  drawBars(ctx, box, cols, n, (i, j) => {
    const q = high(i, j), k = cellAt(i, j), [low, more] = partsOf(hourAt(k));
    return q > 0 ? { v: Math.max(q, 1 / box.H), ...(more ? { color: tone(READ, k), low: low / scale.top, under: tone(GEN, k) } : { color: tone(GEN, k) }) } : null;
  });
}
function overTown(ctx: Ctx, w: number, height: number): void {
  if (!town) return;
  const { v: box, axes, now, top, first, cols } = town, n = rows(), before = skip(), texts = new Texts(ctx, w, height), roof = (k: number): [number, number, number] => [(k % 24 - first + 0.5) / cols, town!.high[k]!, ((k / 24 | 0) - before + 0.5) / n], outline = (k: number) => outlineBar(ctx, box, cols, n, k % 24 - first, (k / 24 | 0) - before, town!.high[k]!), inside = (k: number) => k >= before * 24 && k % 24 >= first && k % 24 < first + cols;
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 1;
  for (const k of lit) if (spot?.cells[0] !== k && inside(k)) outline(k);
  let exact: Exact | null = null;
  const own = spot?.cells.length === 1 ? spot.cells[0]! : -1;
  if (inside(own)) {
    const [x, y, z] = roof(own);
    ctx.lineWidth = 1.5;
    outline(own);
    drawGuides(ctx, box, { x, y, z });
    exact = { x: [x, pad2(own % 24) + ":00"], z: [z, day(spot!.from)], y: [y, amount(y * top)] };
  }
  drawScales(texts, box, axes, exact);
  if (exact) return;
  /* the highest ones say how much it was, and the hour that is running; not those whose top is hidden by another one */
  const seen = (k: number): boolean => { const [x, y, z] = roof(k), p = pickBar(box, cols, n, high, box.x(x, z), box.y(x, y, z)); return !!p && cellAt(p.i, p.j) === k; };
  const order = Array.from(town.high, (q, k) => ({ q, k })).filter((e) => e.q > 0 && e.k !== now).sort((a, b) => b.q - a.q).slice(0, 8).filter((e) => seen(e.k)).slice(0, 5);
  if (now >= 0 && town.high[now]! > 0) { order.unshift({ q: town.high[now]!, k: now }); if (!lit.size) { ctx.strokeStyle = "rgba(255,255,255,.75)"; ctx.lineWidth = 1; outline(now); } }
  for (const { k } of order) { const [x, y, z] = roof(k); texts.above(amount(y * top), box.x(x, z), box.y(x, y, z), k === now ? "#fff" : k >= town.high.length - 24 ? "#d3e8ff" : DIM); }
}

/* ── the two surfaces ── */
const data: Sheet = new Sheet(host, (ctx, w, height) => {
  if (!state.activity) return;
  ctx.font = "10.5px " + FONT;
  if (mode !== "map") drawColumns(ctx, w, height); else if (cam.on) drawTown(ctx, w, height); else drawMap(ctx, w, height);
}), over: Sheet = new Sheet(host, (ctx, w, height) => { if (state.activity && cam.on) overTown(ctx, w, height); });
const above = onTop(() => over);
function redraw(): void { data.later(); above(); }
const HINTS: Record<string, string> = { "from cache": "Not drawn: they would hide everything else", model: "How long the model was at work. What ran side by side counts once", tools: "The time in between, in which only the client was at work: its tools, or you. Pauses over two minutes do not count", "generated and read": "The more, the brighter, so that a few very busy hours do not hide the others" };
/** All that is shown, as figures, each with what stands for it: a colour, or in the map all of them from dark to bright. */
function sums(): void {
  if (!state.activity) return;
  const s = sumOf([...new Set(mode === "day" ? columns().flatMap((c) => c.cells) : state.activity.days.flatMap((_, i) => (i < skip() ? [] : dayCells(i))))]), one = mode === "map" && !cam.on, time = (v: number) => (v ? duration(v) : "0");
  const parts: [name: string, mark: string, text: string][] = what === "tokens" ? [...(one ? [["generated and read", "ramp", short(s.gen + s.read)]] : [["generated", GEN, short(s.gen)], ["read", READ, short(s.read)]]) as [string, string, string][], ["from cache", one ? "" : "hollow", short(s.cached)]] : [["model", one ? "ramp" : GEN, time(s.sec)], mode === "map" ? ["requests", "", whole(s.n)] : ["tools", TOOLS, time(s.tools)]], sign = parts.map(([name, mark]) => name + mark).join();
  if (key.dataset["for"] !== sign) { key.dataset["for"] = sign; key.replaceChildren(...parts.map(([name, mark]) => h("span", { title: HINTS[name] }, mark && h("i", { class: mark.startsWith("#") ? null : mark, style: mark === "ramp" ? `background:linear-gradient(90deg,${BLUE.join()})` : `${mark === "hollow" ? "color" : "background"}:${mark === "hollow" ? CACHED : mark}` }), name + " ", h("b")))); }
  parts.forEach(([, , text], i) => setText(key.children[i]!.lastElementChild!, text));
}
function names(): void { const n = shownOf(mode); setText(title, (what === "tokens" ? "Tokens" : "Time") + (mode === "month" ? " by day" : " by hour") + (n < ALL[mode] ? `, last ${n} ${mode === "day" ? "hours" : "days"}` : "")); }
/** Nearer (below 1) or farther, always up to the present. */
export function zoomHours(factor: number): void {
  const was = shownOf(mode);
  near = Math.min(1, Math.max(LEAST[mode] / ALL[mode], near * factor));
  if (shownOf(mode) === was) return;
  names(); sums(); redraw();
  /* another hour lies under the pointer now */
  afterDraw(() => { if (pointer) { point(at(...pointer.on)); tell(); } });
}
export const allHours = (): boolean => { const was = near; zoomHours(1 / near); return was < 0.999; };

/* ── the pointer ── */
function at(x: number, y: number): Spot | null {
  const a = state.activity;
  if (!a) return null;
  if (mode !== "map") { const list = columns(), i = Math.floor((x - L) / (data.w - L - R) * list.length); return list[i] ?? null; }
  if (cam.on) { const p = town && pickBar(town.v, town.cols, rows(), high, x, y); return p && spotAt(skip() + p.j, p.i + town!.first); }
  if (x < ML || x > data.w - MR) return null;
  const i = Math.floor((x - ML) / (data.w - ML - MR) * rows()), j = Math.floor((y - MT) / (data.h - MT - MB) * 24);
  return i >= 0 && i < rows() ? spotAt(skip() + i, j >= 0 && j < 24 ? j : -1) : null;
}
/** Whether a click there goes anywhere: not into the future, and in the town only on a bar. */
/** The hour that is left out in spring has no length, and that of two in autumn that is shown beside the other one has no cell. */
const leads = (s: Spot | null): s is Spot => !!s && s.cells.length > 0 && s.to > s.from && s.from < Date.now() && (!cam.on || sumOf(s.cells).sec > 0);
function point(s: Spot | null): void {
  if (s?.from === spot?.from && s?.to === spot?.to) return;
  spot = s;
  host.style.cursor = leads(s) ? "pointer" : "";
  /* the same hour, or the whole day, on all charts */
  pointAt(s && sumOf(s.cells).sec ? { from: s.from, to: s.to } : null);
  redraw();
}
function tell(): void {
  if (!spot || !pointer) { hideTip(); return; }
  /* a field is named after its place: the hour that is left out in spring begins when the next one does */
  const s = sumOf(spot.cells), [cell = -1] = spot.cells, hour = cell < 0 ? new Date(spot.from).getHours() : cell % 24, tokens = what === "tokens", count = `${whole(s.n)} request${s.n === 1 ? "" : "s"}`, amounts = `generated ${short(s.gen)}, read ${short(s.read)}`;
  /* in three sides day, hour and height stand at the edges of the box: the note tells the rest, and stands above it instead of on it */
  if (cam.on) { showTip(pointer.x, pointer.top + 14, !s.sec ? tipLines("nothing", []) : tokens ? tipLines(amounts, [], `${count}, model ${duration(s.sec)}`) : tipLines(`${count}, tools ${duration(s.tools)}`, [], amounts), true); return; }
  /* what is drawn comes first and has its colour; one of the map stands for both together */
  const map = mode === "map", ink = (on: boolean, color: string) => (on && !map ? { color } : {}), told: TipLine[][] = [
    [...(map ? [{ name: "together", value: short(s.gen + s.read) }] : []), { ...ink(tokens, GEN), name: "generated", value: short(s.gen) }, { ...ink(tokens, READ), name: "read", value: short(s.read) }, { ...ink(tokens, CACHED), name: "from cache", value: short(s.cached) }],
    [{ ...ink(!tokens, GEN), name: "model", value: duration(s.sec) }, { ...ink(!tokens, TOOLS), name: "tools", value: duration(s.tools) }]];
  showTip(pointer.x, pointer.y, tipLines(`${weekday(spot.from)} ${day(spot.from)}${spot.cells.length < 2 ? `, ${pad2(hour)}:00–${pad2((hour + 1) % 24)}:00` : ""}`, s.n || s.sec ? [...(tokens ? told : told.reverse()).flat(), { name: "requests", value: whole(s.n) }] : [{ name: "nothing", value: "" }], s.sec ? "Click to look at it above" : ""));
}
handle(host, cam, () => !effects.on, {
  point: (x, y, e) => { pointer = { x: e.clientX, y: e.clientY, on: [x, y], top: e.clientY - y * data.zoom }; point(at(x, y)); tell(); },
  leave: () => { pointer = null; point(null); hideTip(); },
  /* of an hour or a day that is not over yet only what there is: the whole length would begin earlier */
  click: (x, y) => { const s = at(x, y); return leads(s) ? () => setRange(s.from, Math.min(s.to, Date.now())) : null; },
});

/* ── what is new ── */
let drawnAt = 0, wait = 0, today = 0;
/** The present hour grows with what is running: five times a second at most, and only if one sees it. */
function follow(): void {
  if (!data.near || !state.activity || wait) return;
  const now = performance.now();
  if (now - drawnAt < 195) { wait = window.setTimeout(() => { wait = 0; follow(); }, 200 - (now - drawnAt)); return; }
  drawnAt = now;
  hourAt(0);
  if (stretchAround(Date.now(), HOUR)[0] !== drawn.hour || Math.abs(lately() - drawn.v) * drawn.px * data.dpr >= 0.5) redraw();
  sums();
  if (spot && pointer && spot.to > Date.now()) tell();
}
export function buildActivity(): HTMLElement {
  const press = (list: HTMLElement[], i: number) => list.forEach((b, q) => setAttr(b, "aria-pressed", String(q === i)));
  const tilt = h("button", { class: "ghost", "aria-pressed": "false", title: "The same hours as bars: the busier, the higher. Drag to turn it, double-click to turn it back", onclick: () => { three = !three; remember(KEY_3D, three ? "on" : "off"); cam.toggle(!effects.on); turned(); sums(); redraw(); } }, icon("cube", 14), h("span", null, "3D"));
  const turned = () => { setAttr(tilt, "aria-pressed", String(three)); host.classList.toggle("turnable", cam.on); /* its place stays: else all other buttons would move away from under the pointer */ setStyle(tilt, "visibility", mode === "map" ? "" : "hidden"); point(null); hideTip(); };
  const which: HTMLElement[] = MODES.map(([m, name, more], i) => h("button", { "aria-pressed": String(mode === m), "aria-label": name + more, onclick: () => { mode = m; near = 1; remember(KEY_MODE, m); press(which, i); cam.on = three && m === "map"; turned(); names(); sums(); redraw(); } }, name, h("span", null, more), more && h("em", null, more[1])));
  const choose: HTMLElement[] = (["tokens", "time"] as const).map((k, i) => h("button", { "aria-pressed": String(what === k), title: k === "tokens" ? "Generated and read tokens. Those from the cache are not drawn: they would hide everything else" : "How long the model was at work and, on top of it, only the client: its tools. In the map the model alone", onclick: () => { what = k; remember(KEY, k); press(choose, i); names(); sums(); redraw(); } }, k === "tokens" ? "Tokens" : "Time"));
  on.table.on((name) => {
    if (name !== "activity") return;
    /* a new day: every place in the table is another one now */
    const last = state.activity!.days[state.activity!.days.length - 1]!;
    if (last !== today) { today = last; spot = null; lit = new Set(); litSign = ""; light(); }
    redraw();
    sums();
  });
  on.live.on(follow);
  /* the stage puts away every note that is not its own as soon as the engine has answered */
  on.hover.on(() => { light(); if (spot && pointer) tell(); });
  cam.on = three && mode === "map";
  names();
  turned();
  return h("section", { class: "card activity" }, h("header", null, title, h("div", { class: "segmented" }, which), h("div", { class: "segmented" }, choose), tilt), key, host);
}
