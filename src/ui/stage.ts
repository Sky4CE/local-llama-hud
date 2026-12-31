/* The stage: how fast it was, who was at work and how full the context was, one below the other on one axis of
 * time. The past is in the middle, the present on the right, where every line ends. */
import { clamp } from "../shared/base.ts";
import { age, digits, duration, fmtRate, fromTo, share, short, when, whole } from "../shared/format.ts";
import type { Frame, LaneData, Person, SlotNow, SpanFacts } from "../shared/protocol.ts";
import { Seg } from "../shared/protocol.ts";
import { afterDraw, area, drawAll, label, Sheet, stretch, trace, type Ctx } from "./canvas.ts";
import { h, keyed, recall, remember, setAttr, setStyle, setText, setTitle, show } from "./dom.ts";
import { effects } from "./effects.ts";
import { icon } from "./icons.ts";
import { inspect } from "./inspect.ts";
import { openLarge, type LargeId } from "./large.ts";
import { linked } from "./link.ts";
import { bodiesOf, bodyAt, drawBodies, drawCarpet, heightAt, heightOf, layersOf, topAt, traceFront, usualWidth, type Body, type Ground, type Lines } from "./relief.ts";
import { clearRange, eventAt, hover, LEAST_SPAN, on, only, periodName, periodText, pins, pointAt, setHover, setRange, setView, state, togglePin, turned, view } from "./state.ts";
import { Stream } from "./stream.ts";
import { alpha, DIM, FONT, GEN, HEAT, heatOf, HOLD, LEVEL, LINE, MUTE, PANEL, personColor, READ, TEXT, TOOLS } from "./theme.ts";
import { axisText, roundUp, timeTicks, valueTicks } from "./ticks.ts";
import { hideTip, showTip, tipLines, type TipLine } from "./tip.ts";
import { valueAt } from "./values.ts";

const AXIS = 19, MARGIN = 28;
/** The bar at the bottom of the window. */
const BAR = (): number => document.querySelector<HTMLElement>("footer.bar")?.offsetHeight ?? 0;
const CONTEXT_HEAT = [0.75, 0.85, 0.92, 0.98];
/** The top of the strip: all of the context only when much of it is in use, else a small conversation would be a flat line. */
const ctxCap = (c: NonNullable<Frame["context"]>): number => { const top = roundUp(Math.max(8000, c.most * 1.12)); return c.limit && top > c.limit * 0.62 && c.most <= c.limit ? c.limit : top; };
/** `block` = in three sides: a body that several requests share. */
interface Hit { lane: number; k: number; ref: number; block?: Body }
/** `zero` = where nothing is written, `foot` to `speed` = what was read, `front` = the edge at which those stand who wait for a slot, `tops` and `highs` = where every lane lies:
 * those of the summaries are only half as high. */
interface Rows { zero: number; foot: number; speed: number; front: number; tops: number[]; highs: number[]; end: number; ctx: number; height: number }

const node = h("section", { class: "card stage", "aria-label": "Speed, timeline and context" }), strip = h("div", { class: "figures" }), body = h("div", { class: "stage-body" });
const names = h("div", { class: "lane-names" }), win = h("div", { class: "stage-window", tabindex: "0", role: "application", "aria-label": "Chart. Arrow keys step through time, Enter pins a moment, plus and minus zoom" }), nowBox = h("div", { class: "stage-now" });
const head = h("i", { class: "head", hidden: true });
let frame: Frame | null = null, rows: Rows = { zero: 137, foot: 137, speed: 178, front: 179, tops: [184], highs: [22], end: 206, ctx: 56, height: 0 }, genTop = 100, readTop = 1000, plotW = 0;
let hit: Hit | null = null, drag: { x: number; from: number; id: number } | null = null, sweep: [number, number] | null = null, pointer: { x: number; y: number; cx: number; cy: number } | null = null;
let shrinkAt = 0, lanesHigh = 22;
/** The moment was chosen with the keys: it stays the same while the picture moves on. */
let byKeys = false;

/* ── where things are ── */
const GEN_PART = 0.76, TOP = 9;
const zero = (): number => rows.zero;
const yGen = (v: number): number => zero() - v / genTop * (zero() - TOP);
const yRead = (v: number): number => rows.foot + Math.min(1.04, v / readTop) * (rows.speed - 4 - rows.foot);
const laneY = (i: number): number => rows.tops[i] ?? rows.end;
/** During the change-over what was read passes all lanes: halfway it is not seen. */
const passing = (): number => Math.abs(2 * solid.part - 1);
const ctxTop = (): number => rows.end + 7;
function arrange(): void {
  if (!frame) return;
  const { lanes } = frame, now = performance.now(), focus = document.body.classList.contains("focus"), row = lanes.length > 7 ? 18 : focus ? 28 : 22, highs = lanes.length ? lanes.map((l) => (l.who.no === -2 ? Math.round(row * SUMMARY) : row)) : [row], sum = highs.reduce((a, q) => a + q, 0);
  /* agents come and go: the page below should not jump each time. Only another period is a new picture, see take() */
  if (sum >= lanesHigh) { lanesHigh = sum; shrinkAt = now + 15_000; } else if (now > shrinkAt) lanesHigh = sum;
  const ctx = frame.context ? (focus ? 124 : 56) : 0, rest = 6 + lanesHigh + (ctx ? 7 + ctx : 0) + AXIS, speed = focus ? Math.max(178, Math.round(innerHeight - BAR() - body.getBoundingClientRect().top - scrollY - 6 - rest)) : 178, height = speed + rest;
  let at = speed + 6;
  const ground = TOP + (speed - TOP) * GEN_PART, flat: Rows = { zero: ground, foot: ground, speed, front: speed + 1, highs, tops: highs.map((q) => { const y = at; at += q; return y; }), end: speed + 6 + lanesHigh, ctx, height };
  rows = solid.part ? between(flat, standing(flat, focus, lanesHigh / row), solid.part) : flat;
  setStyle(body, "height", height + "px");
}

/* ── in three sides ──
 * The same picture in the same room, and time is where it was. Only the lanes become strips of the ground, on which everybody stands: see relief.ts. */
const KEY_3D = "local-llama-hud-stage-3d", SUMMARY = 0.55;
/** `part` = how far it has come out of the flat stage. `turn` = it was turned by hand: how much more of the height the ground takes than it does by itself, 1 = all of the wall,
 * and how far the bodies lean to the side. */
const solid = { on: recall(KEY_3D) !== "off", part: recall(KEY_3D) !== "off" ? 1 : 0, turn: null as { tilt: number; slant: number } | null };
/** What stands there, and for which picture of which width it was made. `side` = how many pixels the deepest body may lean to the side: less than half of
 * what most fronts are wide, for a side that is wider looks as if it had taken time, but so far that one sees it. `peak` = how high the highest stands, 1 = the top of the scale. */
let bodies: { rows: Body[][]; carpets: Float32Array[]; scale: number; peak: number; side: number; of: Frame | null; wide: number } = { rows: [], carpets: [], scale: 0, peak: 1, side: 11, of: null, wide: 0 };
/** From the wall to the front: the strips in the order of the lanes, but those of the summaries first. They run for minutes beside the agents, and before them they would hide whose
 * work it is. */
const order = (): number[] => { const all = frame!.lanes.map((_l, i) => i), side = (i: number) => frame!.lanes[i]!.who.no === -2; return [...all.filter(side), ...all.filter((i) => !side(i))]; };
/** The wall stays where it is, so nothing about the speed of all moves. Before it lie the strips, then what was read, where nobody stands in its way, and right below that
 * the cut through the ground: the context, which is what it goes into. `kept` = how many lanes there is room for. */
function standing(flat: Rows, focus: boolean, kept: number): Rows {
  const parts = flat.tops.map((_y, i) => (frame!.lanes[i]?.who.no === -2 ? SUMMARY : 1)), n = Math.max(1, parts.reduce((a, q) => a + q, 0)), cut = Math.round(flat.ctx * 0.86), base = flat.height - AXIS - cut, end = cut ? base - 7 : base;
  const foot = end - 4 - (focus ? 46 : 20), front = foot - 6, room = front - TOP, deepest = focus ? 74 : 52;
  /* a strip is no deeper than it has to be, and the figures of now need their room beside the wall */
  const least = 4 + n * 16, most = Math.max(least, room - (focus ? 210 : 100)), usual = focus ? Math.min(front - flat.zero, 4 + kept * deepest) : front - flat.zero, tall = flat.zero - TOP, ground = clamp(usual + (solid.turn?.tilt ?? 0) * tall, least, most);
  /* a drag that has come to an end turns back at once. Afterwards it stays as it was left, as a difference to where it would be: so the wall stands still on the page, whoever comes and goes */
  if (solid.turn && grip) solid.turn.tilt = (ground - usual) / tall;
  /* whole pixels: names and edges stay sharp */
  const wall = Math.round(front - ground), high = Math.min(solid.turn ? Infinity : deepest, (ground - 4) / n), tops = flat.tops.map(() => wall + 4), highs = [...flat.highs];
  let at = wall + 4;
  for (const i of frame!.lanes.length ? order() : [0]) { const from = tops[i] = Math.round(at); highs[i] = Math.round(at += (parts[i] ?? 1) * high) - from; }
  return { zero: wall, foot, speed: end, front, tops, highs, end, ctx: cut, height: flat.height };
}
function between(a: Rows, b: Rows, k: number): Rows {
  const mid = (p: number, q: number) => p + (q - p) * k;
  return { zero: mid(a.zero, b.zero), foot: mid(a.foot, b.foot), speed: mid(a.speed, b.speed), front: mid(a.front, b.front), tops: a.tops.map((y, i) => mid(y, b.tops[i]!)), highs: a.highs.map((y, i) => mid(y, b.highs[i]!)), end: mid(a.end, b.end), ctx: mid(a.ctx, b.ctx), height: b.height };
}
/** Where the name of a lane and its figures stand: in three sides level with the feet of those who stand there, not with the middle of the strip. */
function labelOf(i: number): { y: number; high: number } { const all = rows.highs[i] ?? 0, high = Math.min(all, 24); return solid.part ? { y: laneY(i) + (all - high) * solid.part, high } : { y: laneY(i), high: all }; }
/** The strip of a lane. What is as fast as the top of the scale is as high on it as on the wall, and in the flat stage as high as the lane. How deep the largest text is, is the same
 * for all, also where the strip is smaller. */
function groundOf(i: number, x = (t: number): number => xAt(t + frame!.from)): Ground {
  const own = (rows.highs[i] ?? 0) - 3, all = Math.max(4, ...rows.highs) - 3;
  return { base: laneY(i) + own + 1, deep: all, high: own + (zero() - TOP - own) * solid.part, low: 3.5 * solid.part, slant: (solid.turn?.slant ?? bodies.side / all) * solid.part, x };
}

/* ── time and the edge ──
 * Over short periods the picture glides: it is drawn once for every reading and then moved by the graphics
 * card alone. The right edge follows the present a moment behind, so there is always something to come. */
const glide = { at: 0, edge: 0, rate: 1, on: false, anim: null as Animation | null, last: 0, every: 260 };
/** The bright point on its way along the line. */
let ride: Animation | null = null;
const span = (): number => (frame ? frame.to - frame.from : 1);
const edge = (): number => (!frame ? 0 : glide.on ? Math.min(frame.to, glide.edge + (performance.now() - glide.at) * glide.rate) : frame.to);
const timeAt = (x: number): number => edge() - span() + x / Math.max(1, plotW) * span();
const xAt = (t: number): number => (t - edge() + span()) / span() * plotW;
function move(f: Frame): void {
  const k = plotW / (f.to - f.from), was = glide.on && glide.edge ? Math.min(f.to, glide.edge + (performance.now() - glide.at) * glide.rate) : 0, wanted = f.live && !f.long && k > 0.0016 && effects.on && state.live?.phase !== "idle" && !document.hidden;
  glide.anim?.cancel();
  glide.anim = null;
  ride?.cancel();
  ride = null;
  if (!wanted) { glide.on = false; return; }
  /* it should arrive at the end of what is known a moment before there is more */
  const gap = f.to - glide.last, rest = Math.max(70, glide.every * 0.12);
  if (gap > 100 && gap < 2500) glide.every += (gap - glide.every) * 0.25;
  glide.last = f.to;
  const start = was && f.to >= was && f.to - was < glide.every * 2.5 ? was : f.to - glide.every - rest, lag = f.to - start;
  glide.rate = clamp((lag - rest) / glide.every, 0.7, 1.4);
  Object.assign(glide, { on: true, edge: start, at: performance.now() });
  /* in steps of half a pixel of the screen: finer nobody can see it, and every step makes the graphics card put the whole chart together anew */
  if (lag > 1) glide.anim = data.canvas.animate([{ transform: `translate3d(${lag * k}px,0,0)` }, { transform: "translate3d(0,0,0)" }], { duration: lag / glide.rate, easing: `steps(${Math.max(1, Math.round(lag * k * (devicePixelRatio || 1) * 2))})`, fill: "both" });
}

/* ── the picture of the past ── */
const line = (ctx: Ctx, color: string, width: number) => { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.stroke(); };
const scale = h("div", { class: "scale", "aria-hidden": "true" });
/** The numbers on the left. They stand still while the picture glides. */
function showScale(): void {
  const list: { y: number; text: string; color?: string; seen?: number }[] = valueTicks(0, genTop, 3).map((v) => ({ y: yGen(v), text: axisText(v) })).filter((q) => q.y > 5);
  if (frame?.read.facts) list.push({ y: yRead(readTop) - 4, text: axisText(readTop), color: "#c4648f", seen: passing() });
  if (rows.ctx && frame?.context?.limit) list.push({ y: ctxTop() + 4, text: short(ctxCap(frame.context)) });
  keyed(scale, list, (q) => list.indexOf(q) + "", (q) => q.text + q.y + ((q.seen ?? 1) < 1 ? q.seen : ""), (q) => h("span", { style: `top:${Math.round(q.y) - 8}px${q.color ? ";color:" + q.color : ""}${(q.seen ?? 1) < 1 ? ";opacity:" + q.seen!.toFixed(2) : ""}` }, q.text));
}
const data = new Sheet(win, (ctx, w, height) => {
  if (!frame) return;
  const f = frame, W = w - MARGIN, x = (t: number) => t / (f.to - f.from) * W;
  plotW = W;
  ctx.font = "10.5px " + FONT;
  const bottom = height - AXIS, R = W + MARGIN;
  for (const v of valueTicks(0, genTop, 3)) { ctx.fillStyle = v ? LINE : "#2c3a4a"; ctx.fillRect(0, Math.round(yGen(v)), R, 1); }
  /* the ground is a little lighter towards us: it lies there, and the wall stands */
  if (solid.part) { const lie = ctx.createLinearGradient(0, zero(), 0, rows.front); lie.addColorStop(0, "rgba(38,52,70,0)"); lie.addColorStop(1, alpha("#26344a", 0.3 * solid.part)); ctx.fillStyle = lie; ctx.fillRect(0, zero(), R, rows.front - zero()); ctx.fillStyle = "#2c3a4a"; ctx.fillRect(0, Math.round(rows.foot), R, 1); }
  rows.tops.forEach((y, i) => { ctx.fillStyle = solid.part ? alpha("#2a3a50", 0.16 + 0.1 * solid.part) : "#141c27"; ctx.fillRect(0, y + 1, R, rows.highs[i]! - 3); });
  if (rows.ctx && f.context) { ctx.fillStyle = LINE; ctx.fillRect(0, ctxTop() + rows.ctx, R, 1); ctx.fillRect(0, Math.round(ctxTop() + rows.ctx / 2), R, 1); }
  /* the grid of time */
  ctx.textAlign = "center";
  const ticks = timeTicks(f.from, f.to, Math.max(2, W / 92));
  for (const t of ticks) { const px = Math.round(x(t.t - f.from)); ctx.fillStyle = t.strong ? "#2c3a4a" : "#18212d"; ctx.fillRect(px, TOP, 1, bottom - TOP + 3); ctx.fillStyle = t.strong ? DIM : MUTE; const half = ctx.measureText(t.text).width / 2; if (px > half && px < W - half + 2) label(ctx, t.text, px, height - 9); }
  drawSpeed(ctx, f, x);
  if (solid.part < 1) f.lanes.forEach((l, i) => drawLane(ctx, l, laneY(i), rows.highs[i]! - 3, x));
  if (solid.part) {
    drawSolid(ctx, f, x, W);
    /* whoever is as fast as all together must not hide the line */
    ctx.beginPath();
    if (trace(ctx, f.gen.curve, x, yGen)) line(ctx, alpha(GEN, 0.6 * solid.part), 1.2);
  }
  drawWaiting(ctx, f, x);
  drawContext(ctx, f, W);
  shadeSpan(ctx, x);
  drawMarks(ctx, x, bottom);
}, "data");
function shadeSpan(ctx: Ctx, x: (t: number) => number): void {
  const s = hover.span, { from, to } = frame!, low = pins.some((p) => p.t >= from && p.t <= to) ? 13 : 0, at = (t: number) => x(t - from);
  /* the small key lies in the same corner: it stands below the numbers of the pins, and is away as long as something is said there of a stretch */
  setStyle(smallKey, "top", low + "px");
  show(smallKey, !s || hover.by === win);
  /* what is pointed at here has a frame of its own */
  if (!s || hover.by === win) return;
  stretch(ctx, { from: s.from, to: s.to, parts: s.spans, x: at, left: 0, right: plotW, top: 0, bottom: ctxTop() + rows.ctx, low, text: s.gen === null ? "" : `${s.one ? "" : "avg "}${fmtRate(s.gen)} tok/s` });
  if (s.read !== null) stretch(ctx, { from: s.from, to: s.to, parts: [], x: at, left: 0, right: plotW, top: rows.speed - 18, bottom: rows.speed - 18, text: `${s.one ? "" : "avg "}${fmtRate(s.read)} tok/s read` });
  const full = highest(frame!, s);
  if (rows.ctx && full) stretch(ctx, { from: s.from, to: s.to, parts: [], x: at, left: 0, right: plotW, top: ctxTop(), bottom: ctxTop(), text: `${s.one ? "" : "max "}${short(full)} context` });
}
/** What the strip of the context comes up to in a stretch: that of all slots together, as it is drawn. */
function highest(f: Frame, s: SpanFacts): number {
  const c = f.context, own = s.tiles["context"] ?? 0;
  if (!c || s.one) return own;
  /* a column of hours is as high as it was at most, wherever in it that was */
  const step = (f.to - f.from) / c.columns, beside = f.long ? step / 2 : 0;
  let most = own;
  for (let k = 0; k < c.columns; k++) { const t = f.from + (k + 0.5) * step; if (t >= s.from - beside && t <= s.to + beside) most = Math.max(most, sumAt(c, k)); }
  return most;
}
function drawSpeed(ctx: Ctx, f: Frame, x: (t: number) => number): void {
  const g = f.gen.curve, r = f.read.curve, y0 = zero();
  if (g.hi && g.lo && g.t.length) {
    ctx.beginPath();
    area(ctx, { t: g.t, v: g.hi }, x, yGen, { t: g.t, v: g.lo });
    ctx.fillStyle = alpha(GEN, 0.24);
    ctx.fill();
  }
  const fade = ctx.createLinearGradient(0, TOP, 0, y0);
  fade.addColorStop(0, alpha(GEN, 0.42));
  fade.addColorStop(1, alpha(GEN, 0.05));
  ctx.beginPath();
  area(ctx, g, x, yGen, y0);
  ctx.fillStyle = fade;
  ctx.fill();
  ctx.beginPath();
  if (trace(ctx, g, x, yGen)) line(ctx, GEN, 1.6);
  ctx.globalAlpha = passing();
  ctx.beginPath();
  area(ctx, r, x, yRead, rows.foot + 1);
  ctx.fillStyle = alpha(READ, 0.55);
  ctx.fill();
  ctx.beginPath();
  if (trace(ctx, r, x, yRead)) line(ctx, READ, 1);
  ctx.globalAlpha = 1;
  /* the averages, as the figures above tell them */
  ctx.setLineDash([2, 4]);
  for (const [v, y, color] of [[f.gen.facts?.avg, yGen, GEN], [f.read.facts?.avg, yRead, READ]] as const) if (v) { ctx.beginPath(); ctx.moveTo(0, Math.round(y(v)) + 0.5); ctx.lineTo(x(f.to - f.from), Math.round(y(v)) + 0.5); line(ctx, alpha(color, 0.5 * (y === yRead ? passing() : 1)), 1); }
  ctx.setLineDash([]);
  /* every request at its end, as fast as it was by itself: as long as they can be told apart. In three sides it stands there itself */
  if (solid.part === 1) return;
  ctx.globalAlpha = 1 - solid.part;
  const own = f.refs.filter((q) => !q.on && q.gen >= 30 && q.tps > 0 && q.t >= f.from);
  if (own.length <= plotW / 12) for (const q of own) { const lit = linked.times.has(q.t); ctx.beginPath(); ctx.arc(x(q.t - f.from), Math.max(4, yGen(q.tps)), lit ? 3.5 : 2.2, 0, 7); ctx.fillStyle = PANEL; ctx.fill(); ctx.beginPath(); ctx.arc(x(q.t - f.from), Math.max(4, yGen(q.tps)), lit ? 2.7 : 1.5, 0, 7); ctx.fillStyle = lit ? TEXT : "#b9c6d6"; ctx.fill(); }
  ctx.globalAlpha = 1;
}
/** Somebody else is chosen, or pointed at somewhere else. */
const faint = (l: LaneData): boolean => (view.only !== null ? !l.ids.includes(view.only) : !!hover.span?.talks.length && hover.by !== win && !l.ids.some((id) => hover.span!.talks.includes(id)));
/** Thin lines from one request to the next. */
function drawPauses(ctx: Ctx, { spans, kinds }: LaneData, y: number, height: number, x: (t: number) => number): void {
  const mid = Math.round(y + height / 2);
  for (const [kind, dash, stroke] of [[Seg.tools, [], TOOLS], [Seg.agents, [4, 4], "#7f8ea1"], [Seg.summary, [1.5, 3], "#7f8ea1"]] as const) {
    ctx.beginPath();
    for (let k = 0; k < kinds.length; k++) if (kinds[k] === kind) { ctx.moveTo(x(spans[k * 2]!), mid); ctx.lineTo(x(spans[k * 2 + 1]!), mid); }
    ctx.setLineDash(dash as unknown as number[]);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
/** Requests that are pointed at elsewhere have a frame in the picture. */
let framed = false;
/** Whoever is nearer hides what is behind him, so it goes from the back to the front. */
function drawSolid(ctx: Ctx, f: Frame, x: (t: number) => number, W: number): void {
  const px = (f.to - f.from) / Math.max(1, W);
  if (bodies.of !== f || bodies.wide !== W) { const made = bodiesOf(f, genTop, px); bodies = { ...made, peak: Math.max(0.02, ...made.rows.flatMap((row) => row.map((q) => Math.max(...q.h)))), side: clamp(usualWidth(made.rows) / px * 0.45, 2.5, 11), of: f, wide: W }; showKeys(f); }
  const { speed, size } = linesOf(), lines: Lines = { speeds: multiples(speed, genTop), sizes: multiples(size, bodies.scale) }, far = framed = hover.by !== win && linked.times.size > 0;
  f.lanes.forEach((l, i) => {
    const g = groundOf(i, x), away = faint(l);
    const carpet = bodies.carpets[i];
    if (carpet) { ctx.fillStyle = alpha(personColor(l.who.no), (away ? 0.05 : 0.13) * solid.part); drawCarpet(ctx, carpet, (f.to - f.from) / carpet.length, g); }
    ctx.globalAlpha = (away ? 0.3 : 1) * solid.part;
    drawPauses(ctx, l, laneY(i) + 1, rows.highs[i]! - 3, x);
    ctx.globalAlpha = 1;
  });
  for (const i of order()) {
    const l = f.lanes[i]!, g = groundOf(i, x), own = bodies.rows[i]!, away = faint(l);
    /* what is over is a little darker: bright is only what runs. A summary is nobody's own work */
    drawBodies(ctx, own, l.who.no, g, lines, ({ on: runs }) => (away ? 0.74 : (f.live && !runs ? 0.2 : 0) + (l.who.no === -2 ? 0.25 : 0)));
    /* a request that is pointed at on another chart */
    if (far) for (const q of own) if (q.ref >= 0 && q.kind === Seg.gen && linked.times.has(f.refs[q.ref]!.t)) { traceFront(ctx, q, g); line(ctx, TEXT, 1.4); }
  }
}
/** A line on the fronts for every so many tok/s, and one on the tops for every so many tokens of context, as long as they are not too close to each other: 0 = none. The highest
 * body has some, however low it is beside the wall. */
function linesOf(): { speed: number; size: number } {
  const step = (most: number, room: number) => [5, 4, 3, 2].map((n) => valueTicks(0, most, n)[1] ?? 0).find((v) => v > 0 && v / most * room >= 6) ?? 0;
  return { speed: step(genTop * bodies.peak, (zero() - TOP) * bodies.peak), size: step(bodies.scale, Math.max(1, ...rows.highs) - 3) };
}
const multiples = (step: number, most: number): number[] => (step > 0 ? Array.from({ length: Math.ceil(most / step) - 1 }, (_, i) => (i + 1) * step / most) : []);
function drawLane(ctx: Ctx, l: LaneData, top: number, height: number, x: (t: number) => number): void {
  const color = personColor(l.who.no), { spans, kinds } = l, y = top + 1;
  ctx.globalAlpha = (faint(l) ? 0.3 : 1) * (1 - solid.part);
  drawPauses(ctx, l, y, height, x);
  for (const [kind, fill] of [[Seg.gen, alpha(color, 0.27)], [Seg.read, alpha(READ, 0.6)], [Seg.hold, alpha(HOLD, 0.6)]] as const) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    /* no request may vanish, but what is mostly writing must not look like reading: over a day each part is a fraction of a pixel */
    const least = kind === Seg.gen ? 0.75 : 0.15;
    for (let k = 0; k < kinds.length; k++) if (kinds[k] === kind) { const a = x(spans[k * 2]!), b = x(spans[k * 2 + 1]!), wide = Math.max(least, b - a); if (wide > 5) ctx.roundRect(a, y, wide, height, 2); else ctx.rect(a, y, wide, height); }
    ctx.fill();
  }
  /* inside a request: how fast it was, all on the same scale, so what one gives up another gets */
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < l.pace.length; i += 3) { const a = x(l.pace[i]!), b = x(l.pace[i + 1]!), up = Math.max(1.5, Math.min(1, l.pace[i + 2]! / genTop) * height); ctx.rect(a, y + height - up, Math.max(0.75, b - a), up); }
  if (!l.pace.length) for (let k = 0; k < kinds.length; k++) if (kinds[k] === Seg.gen) ctx.rect(x(spans[k * 2]!), y + height * 0.35, Math.max(0.75, x(spans[k * 2 + 1]!) - x(spans[k * 2]!)), height * 0.65);
  ctx.fill();
  ctx.globalAlpha = 1;
}
/** Requests that had to wait for a free slot. */
function drawWaiting(ctx: Ctx, f: Frame, x: (t: number) => number): void {
  ctx.fillStyle = HOLD;
  for (let i = 0; i < f.waiting.length; i += 3) ctx.fillRect(x(f.waiting[i]!), rows.front + 1, Math.max(1.5, x(f.waiting[i + 1]!) - x(f.waiting[i]!)), 3);
}
function drawContext(ctx: Ctx, f: Frame, W: number): void {
  const c = f.context;
  if (!c || !rows.ctx) return;
  const top = ctxTop(), height = rows.ctx, cap = ctxCap(c), step = W / c.columns, y = (v: number) => top + height - Math.min(1.02, v / cap) * height;
  let sum = new Float32Array(c.columns);
  /** The text of somebody in some columns, on top of what lies there already. */
  const lay = (who: number, from: number, to: number, own: (k: number) => number, under: Float32Array) => {
    ctx.beginPath();
    for (let q = from; q < to; q++) { const px = q * step, py = y(under[q]! + own(q)); if (q === from) ctx.moveTo(px, py); else ctx.lineTo(px, py); ctx.lineTo(px + step, py); }
    for (let q = to - 1; q >= from; q--) { const py = y(under[q]!); ctx.lineTo((q + 1) * step, py); ctx.lineTo(q * step, py); }
    const p = c.people[who];
    ctx.fillStyle = alpha(p?.name ? (p.no ? personColor(p.no) : "#94a3b5") : "#5d6b7d", view.only !== null && p?.id !== view.only ? 0.15 : 0.55);
    ctx.fill();
  };
  if (solid.part > 0.5) {
    const all = layersOf(c, f.lanes);
    sum = all.sum;
    for (const { who, own, under } of all.layers) for (let k = 0; k < c.columns; k++) { const from = k; while (k < c.columns && own[k]! > 0) k++; if (k > from) lay(who, from, k, (q) => own[q]!, under); }
  } else for (let s = 0; s < c.slots; s++) for (let k = 0; k < c.columns;) {
    const size = (q: number) => c.sizes[s * c.columns + q]!;
    if (!(size(k) > 0)) { k++; continue; }
    const who = c.owners[s * c.columns + k]!, from = k;
    while (k < c.columns && size(k) > 0 && c.owners[s * c.columns + k] === who) k++;
    lay(who, from, k, size, sum);
    for (let q = from; q < k; q++) sum[q]! += size(q);
  }
  /* the upper edge warms up as the room runs out */
  if (!c.limit) return;
  for (let k = 0; k < c.columns; k++) { const n = heatOf(sum[k]! / (c.limits?.[k] ?? c.limit), CONTEXT_HEAT); if (n) { ctx.fillStyle = HEAT[n - 1]!; ctx.fillRect(k * step, y(sum[k]!) - 1, step + 0.5, 2); } }
}
function drawMarks(ctx: Ctx, x: (t: number) => number, bottom: number): void {
  if (!frame) return;
  for (const e of state.events?.events ?? []) if (e.t < frame.to && e.end >= frame.from) {
    const a = x(Math.max(frame.from, e.t) - frame.from), b = x(Math.min(frame.to, Math.max(e.end, e.t)) - frame.from);
    ctx.fillStyle = LEVEL[e.level];
    ctx.fillRect(a, bottom, Math.max(3, b - a), 3);
  }
  for (const p of pins) if (p.t >= frame.from && p.t <= frame.to) {
    const px = Math.round(x(p.t - frame.from)) + 0.5;
    ctx.fillStyle = alpha(TEXT, 0.5);
    ctx.fillRect(px - 0.5, 0, 1, bottom);
    ctx.fillStyle = TEXT;
    ctx.beginPath();
    ctx.roundRect(px - 7, 0, 14, 12, 3);
    ctx.fill();
    ctx.fillStyle = PANEL;
    ctx.textAlign = "center";
    label(ctx, String(p.n), px, 6);
  }
}

/* ── what follows the pointer ──
 * Elements that are only moved: the picture below them is not drawn again. */
const cross = h("i", { class: "cross", hidden: true }), dots = [GEN, READ].map((c) => h("i", { class: "spot", style: `background:${c}`, hidden: true })), sweepBox = h("i", { class: "sweep", hidden: true }), outline = h("i", { class: "outline", hidden: true });
const put = (node: HTMLElement, x: number, y: number) => { node.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; };
/** In three sides: how fast everybody was at that moment, on top of him. These figures stand on the side of the line where the note is not, as long as there is room. */
const tops: HTMLElement[] = [];
let noteLeft = false;
function trackTops(t: number | null): void {
  const n = solid.on && frame ? frame.lanes.length : 0;
  while (tops.length < n) { const q = h("i", { class: "spot top" }, h("b")); tops.push(q); win.append(q); }
  tops.forEach((node_, i) => {
    const g = i < n ? groundOf(i) : null, q = g && t !== null ? topAt(bodies.rows[i] ?? [], g, t - frame!.from) : null;
    show(node_, !!q);
    if (!q || !g) return;
    put(node_, xAt(t!), g.base - q.y);
    node_.classList.toggle("left", xAt(t!) > (noteLeft ? plotW - 36 : 36));
    setStyle(node_, "background", q.body.kind === Seg.read ? READ : q.body.kind === Seg.hold ? HOLD : personColor(frame!.lanes[i]!.who.no));
    setText(node_.firstElementChild!, q.body.kind === Seg.gen ? fmtRate(q.tps) : "");
  });
}
function trackPointer(): void {
  show(sweepBox, !!sweep);
  const t = hover.t, on_ = !!frame && !sweep && t !== null && t >= timeAt(0) - 1 && t <= edge() + 1;
  show(cross, on_);
  if (sweep) { const a = xAt(Math.min(...sweep)), b = xAt(Math.max(...sweep)); put(sweepBox, a, 0); setStyle(sweepBox, "width", Math.max(1, b - a).toFixed(1) + "px"); }
  let a = Infinity, b = -Infinity;
  if (frame && hit?.block && hover.by === win && !sweep) [a, b] = [hit.block.t[0]!, hit.block.t.at(-1)!];
  else if (frame && hit && hit.ref >= 0 && hover.by === win && !sweep) { const l = frame.lanes[hit.lane]; if (l) for (let k = 0; k < l.kinds.length; k++) if (l.refs[k] === hit.ref) { a = Math.min(a, l.spans[k * 2]!); b = Math.max(b, l.spans[k * 2 + 1]!); } }
  show(outline, b > a);
  if (b > a) {
    /* in three sides around all of its front */
    const g = solid.on ? groundOf(hit!.lane) : null, own = hit!.block ? [hit!.block] : (bodies.rows[hit!.lane] ?? []).filter((q) => q.ref === hit!.ref), high = g ? Math.max(4, ...own.map((q) => heightOf(q, g))) + 3 : rows.highs[hit!.lane]! - 1;
    put(outline, xAt(a + frame!.from) - 1, g ? g.base - high + 1 : laneY(hit!.lane)); setStyle(outline, "width", Math.max(4, (b - a) / span() * plotW + 2).toFixed(1) + "px"); setStyle(outline, "height", high.toFixed(1) + "px");
  }
  trackTops(on_ ? t : null);
  if (on_) put(cross, Math.round(xAt(t)), 0);
  [[frame?.gen.curve, yGen], [frame?.read.curve, yRead]].forEach((q, i) => {
    const [c, y] = q as [Frame["gen"]["curve"] | undefined, (v: number) => number], v = on_ && c ? valueAt(c, t - frame!.from) : null;
    show(dots[i]!, v !== null);
    if (v !== null) put(dots[i]!, xAt(t!), y(v));
  });
}

/* ── what is under the pointer ── */
const hitAt = (px: number, y: number): Hit | null => {
  if (!frame) return null;
  const t = timeAt(px) - frame.from, slack = span() / Math.max(1, plotW) * 3;
  let i = rows.tops.findIndex((top, k) => y >= top && y < top + rows.highs[k]!), block: Body | undefined;
  /* the nearest body that is seen there. Several short requests may share it: then it is the one of that moment */
  if (solid.on) for (const q of order().reverse()) {
    const own = bodyAt(bodies.rows[q] ?? [], groundOf(q), px, y, t);
    if (!own) continue;
    if (own.ref >= 0) return { lane: q, k: frame.lanes[q]!.refs.indexOf(own.ref), ref: own.ref };
    i = q; block = own;
    break;
  }
  const l = frame.lanes[i];
  if (!l) return null;
  /* over days a pixel is minutes, so which request is there would be chance */
  if (block && l.blocks) return { lane: i, k: -1, ref: -1, block };
  /* its top and its side lie a little to the side of its own time */
  const at = block ? clamp(t, block.t[0]!, block.t.at(-1)!) : t;
  let best: Hit | null = null, near = slack;
  for (let k = 0; k < l.kinds.length; k++) { const a = l.spans[k * 2]!, b = l.spans[k * 2 + 1]!, d = at < a ? a - at : at > b ? at - b : 0; if (block && l.refs[k]! < 0) continue; if (d < near || (d === 0 && near === 0 && l.refs[k]! >= 0)) { near = d; best = { lane: i, k, ref: l.refs[k]! }; } }
  return block ? { ...(best ?? { lane: i, k: -1, ref: -1 }), block } : best;
};
/* a request that the pointer rests on is lit up on all the other charts too */
let lit = "", litSoon = 0;
function light(key: string, q: Parameters<typeof pointAt>[0]): void {
  if (key === lit) return;
  lit = key;
  clearTimeout(litSoon);
  if (q) litSoon = window.setTimeout(() => pointAt(q), 80); else pointAt(null);
}
/** In three sides: the text that lies at a point of the ground while nobody works at it. */
function idleAt(px: number, y: number): { who: Person; size: number } | null {
  const i = solid.on && frame ? rows.tops.findIndex((top, k) => y >= top && y < top + rows.highs[k]!) : -1, carpet = bodies.carpets[i], l = frame?.lanes[i];
  if (!carpet?.length || !l) return null;
  const g = groundOf(i), deep = carpet[clamp(Math.floor((timeAt(px) - frame!.from) / span() * carpet.length), 0, carpet.length - 1)]!;
  return deep > 0 && g.base - y <= Math.max(3, deep * g.deep) ? { who: l.who, size: deep * bodies.scale } : null;
}
function note(content: Parameters<typeof showTip>[2]): void {
  if (!pointer) return;
  const left = showTip(pointer.cx, pointer.cy, content);
  if (left !== noteLeft) { noteLeft = left; trackPointer(); }
}
const GAP_NAMES: Record<number, string> = { [Seg.agents]: "waiting for its agents", [Seg.summary]: "waiting for its summary", [Seg.tools]: "tools at work" };
function tell(): void {
  if (frame && pointer && sweep) { const [a, b] = [Math.min(...sweep), Math.max(...sweep)]; note(tipLines(`${fromTo(a, b)}, ${duration((b - a) / 1000)}`, [], "Let go to look at this time")); return; }
  if (!frame || !pointer || hover.t === null) { if (hover.by === win) hideTip(); return; }
  const t = hover.t - frame.from, lines: TipLine[] = [], g = valueAt(frame.gen.curve, t), r = valueAt(frame.read.curve, t), c = frame.context;
  if (hit && hit.ref >= 0 && !hit.block) {
    const q = frame.refs[hit.ref]!, l = frame.lanes[hit.lane]!, color = personColor(l.who.no);
    if (q.gen) lines.push({ color, name: "generated", value: short(q.gen), more: q.tps ? "at " + fmtRate(q.tps) + " tok/s" : "so far" });
    lines.push({ color: READ, name: "read", value: short(q.read), more: q.readSec ? "in " + duration(q.readSec) : "" });
    if (q.cached) lines.push({ name: "from cache", value: short(q.cached) });
    if (q.ctx) lines.push({ name: "context", value: short(q.ctx) });
    note(tipLines(`${l.who.name}, ${duration(q.sec)}${q.on ? ", running" : ""}`, lines, q.on ? "" : "Click for details"));
    return;
  }
  const many = hover.span ? 0 : linked.many, up = frame.gen.curve.hi ? valueAt({ t: frame.gen.curve.t, v: frame.gen.curve.hi }, t) : null;
  lines.push({ color: GEN, name: "generating", value: g === null ? "—" : fmtRate(g), more: g === null ? "" : "tok/s" + (up !== null && up > g * 1.08 ? ", up to " + fmtRate(up) : "") });
  if (r !== null) lines.push({ color: READ, name: "reading", value: fmtRate(r), more: "tok/s" });
  if (many > 1) lines.push({ name: "at the same time", value: whole(many), more: "requests" });
  const one = hit?.block && hit.ref >= 0 && !frame.refs[hit.ref]!.on ? frame.refs[hit.ref]! : null;
  if (hit?.block) {
    /* what stands there: how fast all of them were on average, and the largest text. Then the one that a click opens */
    const { who } = frame.lanes[hit.lane]!, { pace, d } = hit.block;
    lines.push({ color: personColor(who.no), name: who.name, value: fmtRate(pace[2]!), more: "tok/s" }, { name: "its context", value: short(Math.max(...d) * bodies.scale), more: "at most" });
    if (one) lines.push({ name: "one of them", value: duration(one.sec), more: one.tps ? `at ${fmtRate(one.tps)} tok/s` : "" });
  } else if (hit) { const l = frame.lanes[hit.lane]!; lines.push({ color: personColor(l.who.no), name: l.who.name, value: GAP_NAMES[l.kinds[hit.k]!] ?? "", more: duration((l.refs[hit.k]! < -1 ? -l.refs[hit.k]! : l.spans[hit.k * 2 + 1]! - l.spans[hit.k * 2]!) / 1000) }); }
  const idle = hit?.block ? null : idleAt(pointer.x, pointer.y);
  if (idle) lines.push(hit ? { name: "idle text", value: short(idle.size) } : { color: personColor(idle.who.no), name: idle.who.name, value: short(idle.size), more: "idle text" });
  /* that of all at this one moment would not go with the largest one of a block */
  if (c && !hit?.block) {
    const k = clamp(Math.floor(t / span() * c.columns), 0, c.columns - 1);
    let sum = 0;
    const own: TipLine[] = [];
    for (let s = 0; s < c.slots; s++) { const v = c.sizes[s * c.columns + k]!, p = c.people[c.owners[s * c.columns + k]!]; if (v > 0) { sum += v; own.push({ color: p?.name ? personColor(p.no) : "#5d6b7d", name: p?.name || "other", value: short(v) }); } }
    if (sum) { lines.push({ name: "context", value: short(sum), more: c.limit ? share(sum / (c.limits?.[k] ?? c.limit) * 100) : "" }); if (own.length > 1) lines.push(...own); }
  }
  for (let i = 0; i < frame.waiting.length; i += 3) if (t >= frame.waiting[i]! && t <= frame.waiting[i + 1]!) lines.push({ color: HOLD, name: "waiting for a slot", value: String(frame.waiting[i + 2]) });
  note(tipLines(when(hover.t), lines, one ? "Click for details" : eventAt(hover.t, span() / Math.max(1, plotW) * 4)));
}
function follow(e: PointerEvent | MouseEvent): void {
  const box = win.getBoundingClientRect();
  pointer = { x: e.clientX - box.left, y: e.clientY - box.top, cx: e.clientX, cy: e.clientY };
  byKeys = false;
  point();
}
function point(): void {
  if (!pointer) return;
  const was = hit;
  hit = drag ? null : hitAt(pointer.x, pointer.y);
  /* straight up or down the moment stays the same, what is under the pointer does not */
  if (was?.ref !== hit?.ref || was?.lane !== hit?.lane || was?.block !== hit?.block) queueMicrotask(trackPointer);
  win.style.cursor = hit && hit.ref >= 0 ? "pointer" : "crosshair";
  setHover(clamp(timeAt(pointer.x), timeAt(0), edge()), win);
  const q = hit && hit.ref >= 0 ? frame?.refs[hit.ref] : null;
  light(q && !q.on ? "r" + q.t : "", q && !q.on ? { t: q.t } : null);
  tell();
}
/** With Alt (on a Mac: Option) a drag turns the bodies, or looks at them more from above: nothing changes its time by that. */
let grip: { x: number; y: number } | null = null;
win.addEventListener("pointermove", (e) => {
  if (grip && !e.buttons) grip = null;
  if (grip) {
    const { tilt, slant } = solid.turn ?? { tilt: 0, slant: groundOf(0).slant };
    solid.turn = { tilt: tilt + (e.clientY - grip.y) * 0.005, slant: clamp(slant + (e.clientX - grip.x) * 0.008, -1.2, 1.2) };
    grip = { x: e.clientX, y: e.clientY };
    relay();
    return;
  }
  if (drag && !e.buttons) { drag = null; sweep = null; win.classList.remove("sweeping"); trackPointer(); }
  if (drag && e.pointerId === drag.id) { const box = win.getBoundingClientRect(), x = clamp(e.clientX - box.left, 0, plotW); if (sweep || Math.abs(x - drag.x) > 4) { sweep = [drag.from, timeAt(x)]; win.classList.add("sweeping"); } }
  follow(e);
  if (sweep) trackPointer();
});
win.addEventListener("pointerleave", () => { if (drag) return; pointer = null; hit = null; hideTip(); setHover(null); light("", null); });
win.addEventListener("pointerdown", (e) => {
  if (!e.isPrimary) { drag = null; sweep = null; win.classList.remove("sweeping"); trackPointer(); return; }
  if (e.button || e.ctrlKey || !frame) return;
  if (solid.on && e.altKey) { grip = { x: e.clientX, y: e.clientY }; hit = null; hideTip(); setHover(null); light("", null); win.setPointerCapture(e.pointerId); return; }
  const x = clamp(e.clientX - win.getBoundingClientRect().left, 0, plotW);
  drag = { x, from: timeAt(x), id: e.pointerId };
  if (e.pointerType === "mouse") win.setPointerCapture(e.pointerId);
});
win.addEventListener("pointerup", (e) => {
  if (grip) { grip = null; return; }
  const was = drag, range = sweep;
  drag = null; sweep = null;
  win.classList.remove("sweeping");
  if (!was || !frame) return;
  if (range) { const [a, b] = [Math.min(...range), Math.max(...range)]; if (b - a >= LEAST_SPAN) setRange(a, b); hideTip(); trackPointer(); return; }
  follow(e);
  if (hit && hit.ref >= 0) { const q = frame.refs[hit.ref]!; if (!q.on) { hideTip(); void inspect(q.t, { x: e.clientX, y: e.clientY }); } return; }
  const g = valueAt(frame.gen.curve, timeAt(was.x) - frame.from);
  togglePin(timeAt(was.x), span() / Math.max(1, plotW) * 6, "Speed", g === null ? "" : fmtRate(g) + " tok/s");
});
win.addEventListener("pointercancel", () => { grip = null; drag = null; sweep = null; win.classList.remove("sweeping"); trackPointer(); });
win.addEventListener("dblclick", () => { if (solid.on && solid.turn) { solid.turn = null; relay(); } else clearRange(); });
/** Alone it zooms only where the page has nothing else to scroll. */
win.addEventListener("wheel", (e) => { if (frame) turned(e, (e.clientX - win.getBoundingClientRect().left) / Math.max(1, plotW), plotW, document.body.classList.contains("focus"), frame.to - edge()); }, { passive: false });
/** With the keys: from one moment to the next. 0 = the picture has moved on below it. */
export function step(by: number): void {
  if (!frame) return;
  const t = clamp((hover.t ?? edge()) + by * span() / Math.max(60, plotW) * 6, timeAt(0), edge()), box = win.getBoundingClientRect();
  pointer = { x: xAt(t), y: zero() - 20, cx: box.left + xAt(t), cy: box.top + zero() - 20 };
  byKeys = true;
  hit = null;
  light("", null);
  setHover(t, win);
  trackPointer();
  tell();
}
export function pinHere(): void { if (frame && hover.t !== null) { const g = valueAt(frame.gen.curve, hover.t - frame.from); togglePin(hover.t, span() / Math.max(1, plotW) * 6, "Speed", g === null ? "" : fmtRate(g) + " tok/s"); } }

/* ── the figures of the period ── */
interface Figure { box: HTMLElement; value: HTMLElement; unit: HTMLElement; label: HTMLElement; sub: HTMLElement }
/** A click opens the large chart that belongs to it. */
const figure = (label: string, id: LargeId, unit = "", more = ""): Figure => {
  const f: Figure = { box: h("div"), value: h("b"), unit: h("span", { class: "unit" }, unit), label: h("span", { class: "label" }, label), sub: h("span", { class: "sub" }) };
  f.box = h("div", { class: "figure " + more, onclick: () => openLarge(id, node) }, f.label, h("div", { class: "value" }, f.value, f.unit), f.sub);
  return f;
};
const figs = { avg: figure("Average", "gen", "tok/s", "gen"), hi: figure("Highest", "gen", "tok/s"), lo: figure("Lowest", "gen", "tok/s"), last: figure("Last request", "gen", "tok/s"), read: figure("Reading", "read", "tok/s", "read"), busy: figure("At work", "atonce") };
/** What the colours and lines of the timeline mean, as far as they occur. */
const KEYS: [kind: number, look: string, name: string, more?: string][] = [[Seg.read, "read", "reading"], [Seg.gen, "gen", "writing, height = speed"], [Seg.hold, "hold", "paused"], [Seg.agents, "agents", "waits for agents"], [Seg.tools, "tools", "tools"], [-1, "queue", "waits for a slot"]];
const legend = h("div", { class: "lane-key", "aria-hidden": "true" });
/** In three sides, for windows in which that one has no room: only what a body is measured by, in the corner of the chart. */
const smallKey = h("div", { class: "lane-key small", "aria-hidden": "true" });
function showKeys(f: Frame): void {
  const found = KEYS.filter(([kind]) => (kind < 0 ? f.waiting.length > 0 : f.lanes.some((l) => l.kinds.includes(kind))));
  if (solid.on) {
    /* a body has two measures more: what a line on its front stands for, and one on its top. And there are texts that lie on the ground while nobody works at them */
    const { speed, size } = linesOf(), i = found.findIndex(([kind]) => kind === Seg.gen);
    if (i >= 0) found.splice(i, 1, [Seg.gen, "gen", "height = ", "speed" + (speed ? `, ${axisText(speed)} a line` : "")], [Seg.gen, "deep", "depth = ", "context" + (size ? `, ${short(size)} a line` : "")]);
    if (bodies.carpets.some((q) => q.some((v) => v > 0))) found.splice(i + 2, 0, [Seg.gen, "rest", "idle text"]);
  }
  legend.classList.toggle("solid", solid.on);
  const entry = ([, look, name, more]: typeof found[number]) => h("span", null, h("i", { class: look }), more ? h("em", null, name) : name, more ?? null);
  keyed(legend, found, (q) => q[1], (q) => q[2] + (q[3] ?? ""), entry);
  if (!solid.on) smallKey.remove(); else if (smallKey.parentNode !== win) win.append(smallKey);
  keyed(smallKey, found.filter((q) => q[3]), (q) => q[1], (q) => q[2] + q[3]!, entry);
}
const change = h("span", { class: "change" });
figs.avg.value.after(figs.avg.unit, change);
const large = h("button", { class: "plain", title: "Open as a large chart", "aria-label": "Open as a large chart", onclick: (e) => openLarge("gen", e.currentTarget as HTMLElement) }, icon("large"));
const back_ = h("button", { class: "chip live-chip", hidden: true, title: "Back to the present (Esc)", onclick: clearRange }, icon("live", 14), "Back to live");
const cube = h("button", { class: "ghost cube", title: "Everybody stands on a strip of his own, as high as he writes fast and as deep as his text is long. Drag with Alt to turn it, double-click to turn it back", "aria-label": "3D", "aria-pressed": String(solid.on), onclick: () => rise(cube.getAttribute("aria-pressed") !== "true") }, icon("cube", 14), h("span", null, "3D"));
strip.append(...Object.values(figs).map((f) => f.box), h("div", { class: "strip-end" }, legend, back_, cube, large));
/** Out of the flat stage and back into it: the lanes make room, and what is on them rises or sinks. */
let rising = 0;
function rise(on_: boolean): void {
  cancelAnimationFrame(rising);
  remember(KEY_3D, on_ ? "on" : "off");
  setAttr(cube, "aria-pressed", String(on_));
  hit = null; hideTip(); setHover(null); light("", null);
  const from = solid.part, start = performance.now(), step = () => {
    const p = effects.on ? clamp((performance.now() - start) / 600, 0, 1) : 1, e = 1 - (1 - p) ** 3;
    solid.part = p < 1 ? from + ((on_ ? 1 : 0) - from) * e : on_ ? 1 : 0;
    if (p < 1) rising = requestAnimationFrame(step); else if (!on_) { solid.on = false; solid.turn = null; }
    relay();
    /* in this very picture of the screen: else the names, which are only moved, would be one ahead of the lanes every other time */
    drawAll();
  };
  solid.on = true;
  step();
}
/** Everything has its place anew, though the picture of the engine is the same. */
function relay(): void {
  if (!frame) return;
  arrange();
  data.later();
  showScale();
  placeContext();
  showNames();
  /* what a line stands for is known when the bodies are there */
  afterDraw(() => { if (frame) showKeys(frame); showNow(); trackPointer(); });
}
/** Grows older with every look at the server, not only with every picture: over long periods that is half a minute. */
function showAge(): void { const last = frame?.gen.last; setText(figs.last.sub, last ? age(Date.now() - last.t) + " ago" + (last.many > 1.2 ? `, one of ${Math.round(last.many)}` : "") : ""); }
function fill(f: Frame): void {
  const g = f.gen.facts, r = f.read.facts, k = f.kpis, len = Math.max(1, f.known), here = Math.max(1, (f.to - f.from) / 1000), more = "\nClick for the large chart";
  setText(figs.avg.label, "Average, " + periodName());
  setText(figs.avg.value, g ? fmtRate(g.avg) : "—");
  setText(figs.avg.sub, g && g.many >= 1.15 ? `${fmtRate(g.per)} each, ${digits(g.many, 1)} at once` : g ? "one request at a time" : "nothing generated");
  setTitle(figs.avg.box, "What all requests generated together, while any of them was generating. Those that run side by side share the GPU, so each of them is slower." + more);
  const p = f.gen.change;
  show(change, p !== null && Math.abs(p) >= 0.5);
  if (p !== null) { setText(change, (p > 0 ? "▲" : "▼") + digits(Math.abs(p), Math.abs(p) < 10 ? 1 : 0) + "%"); change.className = "change " + (p > 0 ? "up" : "down"); setTitle(change, g && f.gen.before ? `${fmtRate(g.avg)} against ${fmtRate(f.gen.before)} tok/s in the time of the same length before` : ""); }
  setText(figs.hi.value, g ? fmtRate(g.hi) : "—"); setText(figs.hi.sub, "in one second");
  setText(figs.lo.value, g ? fmtRate(g.lo) : "—"); setText(figs.lo.sub, "in one second");
  const last = f.gen.last;
  setText(figs.last.value, last ? fmtRate(last.v) : "—");
  showAge();
  setTitle(figs.last.box, last ? `Finished at ${when(last.t)}` + (last.many > 1 ? `, with up to ${last.many - 1} other${last.many === 2 ? "" : "s"} at the same time` : ", while no other was running") : "");
  setText(figs.read.value, r ? whole(r.avg) : "—"); setText(figs.read.sub, r ? [f.read.last ? "last " + whole(f.read.last.v) : "", "up to " + whole(r.hi)].filter(Boolean).join(", ") : "nothing read");
  setTitle(figs.read.box, r ? [`How fast prompts were read: ${whole(r.avg)} tokens per second on average, ${whole(r.lo)} to ${whole(r.hi)} in single seconds`, r.many >= 1.15 ? `${whole(r.per)} each, ${digits(r.many, 1)} at once` : "", f.read.before ? `${whole(f.read.before)} in the time of the same length before` : "", f.read.last ? `Last request: ${whole(f.read.last.v)}, at ${when(f.read.last.t)}` : ""].filter(Boolean).join("\n") + more : "");
  setText(figs.busy.value, share(Math.min(100, f.busy / len * 100)));
  let queue = 0;
  for (let i = 2; i < f.waiting.length; i += 3) queue = Math.max(queue, f.waiting[i]!);
  figs.busy.sub.replaceChildren(...[k.requests ? `${whole(k.requests)} request${k.requests === 1 ? "" : "s"}, ${duration(f.busy)}` : f.busy >= 1 ? `none ended, ${duration(f.busy)}` : "no requests", queue ? h("span", { class: "warn" }, `, up to ${queue} waited`) : ""].filter(Boolean));
  setTitle(figs.busy.box, "Share of the time in which the model was reading or generating" + (len < here * 0.97 ? `: of the ${duration(len)} in which the server was on, as far as that is known` : "") + "\nClick to see how many requests ran at once");
  show(back_, !!view.range);
  setText(back_.lastChild!, view.range?.live ? "Back to " + periodText() : "Back to live");
}

/* ── the present ── */
/** Both speeds have a place of their own: writing at the top, reading beside its part of the chart. */
const speedNow = (kind: "gen" | "read") => { const value = h("b", null, "—"); return { value, box: h("div", { class: "now-speed " + kind }, h("div", { class: "value" }, value, h("span", { class: "unit" }, "tok/s")), kind === "read" ? h("span", { class: "label" }, "reading") : null) }; };
const now = { gen: speedNow("gen"), read: speedNow("read"), state: h("div", { class: "now-state" }, h("i", { class: "led" }), h("span")), sub: h("div", { class: "now-sub" }, h("span"), h("b")), box: h("div", { class: "now" }) }, live = h("div", { class: "lane-live" }), ctxNow = h("div", { class: "ctx-now" }, h("b"), h("span"), h("span"));
/** A box for every slot, filled as far as its text fills the context, in the colour of whose it is. */
const cells = h("button", { class: "slot-cells", hidden: true, "aria-label": "Slots", onclick: () => document.querySelector(".card.slots")?.scrollIntoView({ block: "center", behavior: "smooth" }) });
const DOING = { gen: "generating", read: "reading", hold: "paused", free: "idle" } as const;
function showCells(): void {
  const list = state.slots?.slots ?? [], l = state.live;
  show(cells, list.length > 1 && !!l && l.connected !== "off");
  while (cells.children.length > list.length) cells.lastElementChild!.remove();
  while (cells.children.length < list.length) cells.append(h("i", null, h("b")));
  list.forEach((s, i) => {
    const n = cells.children[i] as HTMLElement, q = l?.slots.find((x) => x.slot === s.id), who = q ? q.who : s.who, holds = q ? q.ctx : s.state === "free" ? s.holds : 0, doing = q?.state ?? "free";
    n.dataset["state"] = doing;
    setStyle(n.firstElementChild as HTMLElement, "transform", `scaleX(${s.nCtx && holds ? Math.max(0.07, Math.min(1, holds / s.nCtx)).toFixed(3) : 0})`);
    setStyle(n.firstElementChild as HTMLElement, "background", who ? personColor(who.no) : TOOLS);
    setTitle(n, `Slot ${s.id}: ${DOING[doing]}${who && (q || holds) ? ", " + who.name : ""}, ${holds ? `${whole(holds)} of ${whole(s.nCtx)} tokens` : "empty"}\nClick for the table of slots`);
  });
}
now.box.append(now.gen.box, now.state, now.sub, cells);
nowBox.append(now.box, now.read.box, live, ctxNow);
const stream = new Stream(nowBox);
const STATES = { generating: "Generating", reading: "Reading a prompt", working: "At work", idle: "Idle" } as const;
function showNow(): void {
  showAge();
  const l = state.live;
  if (!l) return;
  const bad = l.health.level, off = l.connected !== "on", reads = l.slots.some((s) => s.state === "read"), writes = l.slots.some((s) => s.state === "gen");
  /* "…": it has begun, but how fast it is shows only after a moment */
  for (const [side, v, on_] of [[now.gen, l.gen, writes], [now.read, l.read, reads]] as const) { setText(side.value, state.paused || off ? "—" : v !== null ? fmtRate(v) : on_ ? "…" : "0"); side.box.classList.toggle("on", !state.paused && !off && (v !== null || on_)); }
  setStyle(now.read.box, "top", Math.round(rows.foot + 3 - solid.part * (document.body.classList.contains("focus") ? 6 : 4)) + "px");
  setStyle(now.read.box, "opacity", passing() < 1 ? passing().toFixed(2) : "");
  now.box.dataset["phase"] = state.paused ? "paused" : off ? "off" : l.gen === null && l.phase === "reading" ? "reading" : l.phase;
  now.box.dataset["level"] = bad;
  setText(now.state.lastElementChild!, state.paused ? "Paused" : l.health.label || (l.connected === "starting" ? "Connecting…" : STATES[l.phase]));
  const slow = !l.health.label && l.slow, asleep = l.phase === "idle" && !l.health.label && !!state.server?.asleep;
  if (asleep && !state.paused) setText(now.state.lastElementChild!, "Asleep");
  setText(now.sub.firstElementChild!, slow || (l.health.label ? l.health.sub : asleep ? "the next request loads the model again" : l.activity));
  now.sub.firstElementChild!.classList.toggle("warn", !!slow);
  setText(now.sub.lastElementChild!, l.waiting ? `${l.waiting} waiting for a slot` : "");
  setTitle(now.box, l.health.more || slow || l.health.soft);
  showCells();
  /* one line for each lane: what it is doing at this moment */
  const lanes = frame?.lanes ?? [];
  keyed(live, lanes, (_x) => String(lanes.indexOf(_x)), () => "", () => h("div", { class: "lane-row" }, h("span", { class: "lane-bar" }, h("i")), h("b"), h("span")));
  const free = new Set(l.slots), streams: { y: number; color: string; slot: SlotNow }[] = [];
  lanes.forEach((lane, i) => {
    const row = live.children[i] as HTMLElement, s = frame!.live ? [...free].find((q) => sameLane(lane, q)) : undefined, [bar, value, text] = row.children as unknown as [HTMLElement, HTMLElement, HTMLElement];
    if (s) free.delete(s);
    const at = labelOf(i);
    setStyle(row, "top", at.y + "px");
    setStyle(row, "height", at.high + "px");
    row.dataset["state"] = s?.state ?? "";
    row.classList.toggle("low", lane.who.no === -2);
    setStyle(bar.firstElementChild as HTMLElement, "transform", `scaleX(${s?.state === "read" && s.share !== null ? s.share.toFixed(3) : 0})`);
    const all = `In this period: ${whole(lane.gen)} tokens generated in ${lane.n} request${lane.n === 1 ? "" : "s"}, at work for ${duration(lane.ms / 1000)}`;
    if (!s) { setText(value, lane.gen ? short(lane.gen) : ""); setText(text, lane.gen ? "tok, " + duration(lane.ms / 1000) : ""); setTitle(row, all); return; }
    setText(value, s.state === "gen" ? (s.tps ? fmtRate(s.tps) + "/s" : "…") : s.state === "read" ? (s.share !== null ? Math.round(s.share * 100) + "%" : "reading") : "paused");
    setText(text, s.state === "gen" ? short(s.gen) + " tok" : s.state === "read" ? (s.left !== null && s.left > 1 ? duration(Math.round(s.left)) + " left" : s.tps ? short(s.tps) + "/s" : "") : "context full");
    setTitle(row, `Slot ${s.slot}: ${s.state === "gen" ? `generating, ${whole(s.gen)} tokens so far` : s.state === "read" ? `reading its prompt, ${whole(s.read)} tokens so far` : "paused until there is room in the shared context"}, ${whole(s.ctx)} tokens of context\n${all}`);
    if (s.state === "gen") streams.push({ y: at.y + at.high / 2 - 0.5, color: personColor(lane.who.no), slot: s });
  });
  stream.feed(streams, l.now, rows.height);
  const c = frame?.context;
  show(ctxNow, !!c && rows.ctx > 0);
  if (c && rows.ctx) {
    /* what is in it now comes with every look, a picture of a long period only twice a minute. A stretch in the past tells of its end, and there the context may have had another size */
    const k = frame!.live ? -1 : lastFull(c), sum = frame!.live ? l.held : k < 0 ? 0 : sumAt(c, k), limit = c.limits?.[k] ?? c.limit;
    setStyle(ctxNow, "top", ctxTop() + "px");
    setText(ctxNow.firstElementChild!, sum ? short(sum) : "—");
    setText(ctxNow.children[1]!, sum && limit ? share(sum / limit * 100) + " of the context" : "context");
    setText(ctxNow.lastElementChild!, c.most > sum * 1.03 ? "largest " + short(c.most) : "");
    const n = heatOf(limit ? sum / limit : 0, CONTEXT_HEAT);
    setStyle(ctxNow, "--heat", n ? HEAT[n - 1]! : TEXT);
  }
  showHead();
}
const sameLane = (l: LaneData, s: SlotNow): boolean => (l.ids.length ? !!s.who && (l.ids.includes(s.who.id!) || (s.who.no === -3 && l.who.no === -3) || (s.who.no === -2 && l.who.no === -2 && !l.ids.some((id) => state.live!.slots.some((q) => q !== s && q.who?.id === id)))) : l.who.name === "Slot " + s.slot);
const sumAt = (c: NonNullable<Frame["context"]>, k: number): number => { let sum = 0; for (let s = 0; s < c.slots; s++) sum += c.sizes[s * c.columns + k]!; return sum; };
/** The last column in which there is anything, or -1. */
const lastFull = (c: NonNullable<Frame["context"]>): number => { for (let k = c.columns - 1; k >= 0; k--) if (sumAt(c, k)) return k; return -1; };
/** In three sides everybody who is at work has a bright point at his end too. */
const heads: { node: HTMLElement; ride: Animation | null }[] = [];
function showHeads(): void {
  const f = frame, l = state.live, n = solid.on && f && l && f.live && !f.long && !state.paused ? f.lanes.length : 0;
  while (heads.length < n) { const node_ = h("i", { class: "head own" }); heads.push({ node: node_, ride: null }); win.append(node_); }
  heads.forEach((q, i) => {
    const lane = i < n ? f!.lanes[i] : undefined, s = lane && l!.slots.find((p) => sameLane(lane, p)), last = bodies.rows[i]?.at(-1);
    q.ride?.cancel();
    q.ride = null;
    /* one that has just begun may have no body yet */
    if (!lane || !s || !last || last.t.at(-1)! < span() - Math.max(1500, span() * 0.012)) { show(q.node, false); return; }
    show(q.node, true);
    const g = groundOf(i), half = g.base - last.d.at(-1)! * g.deep / 2, end = last.t.at(-1)!;
    setStyle(q.node, "--own", s.state === "read" ? READ : s.state === "hold" ? HOLD : personColor(lane.who.no));
    q.ride = rideOn(q.node, last.t, (k) => half - heightAt(g, last, k), half - topAt([last], g, clamp(edge() - f!.from, last.t[0]!, end))!.y);
  });
}
/** A point rides on its line: where that will be at the edge is known already. `y` = the height of a point of the line, `start` = where it is now. */
function rideOn(node_: HTMLElement, t: ArrayLike<number>, y: (i: number) => number, start: number): Animation | null {
  const at = edge() - frame!.from, left = frame!.to - edge(), place = (v: number) => `translate(${plotW}px,${v}px)`, n = t.length;
  setStyle(node_, "transform", place(start));
  if (!glide.on || !glide.anim || left <= 1) return null;
  const frames: Keyframe[] = [{ transform: place(start), offset: 0 }];
  let far = 0;
  for (let i = Math.max(0, n - 40); i < n; i++) { const v = t[i]! > at ? y(i) : NaN; if (v === v) { far = Math.max(far, Math.abs(v - start)); frames.push({ transform: place(v), offset: Math.min(1, (t[i]! - at) / left) }); } }
  /* one that stays where it is would keep the page at work sixty times a second for nothing */
  if (far < 0.4) return null;
  frames.push({ ...frames[frames.length - 1], offset: 1 });
  return node_.animate(frames, { duration: Math.max(1, left / glide.rate), fill: "forwards" });
}
/** The bright point where the line ends. */
function showHead(): void {
  showHeads();
  const f = frame, c = f?.gen.curve, on_ = !!f && f.live && !f.long && typeof state.live?.gen === "number" && !!c?.t.length && !state.paused;
  show(head, on_);
  if (!on_ || !f || !c) return;
  ride?.cancel();
  ride = rideOn(head, c.t, (i) => yGen(c.v[i]!), yGen(valueAt(c, edge() - f.from) ?? lastValue(c.v) ?? 0));
}
const lastValue = (v: ArrayLike<number>): number | null => { for (let i = v.length - 1; i >= 0; i--) if (v[i] === v[i]) return v[i]!; return null; };

/* ── the names ── */
let named: HTMLElement | null = null;
function showNames(): void {
  const lanes = frame?.lanes ?? [];
  keyed(names, lanes, (l) => String(lanes.indexOf(l)), (l) => [l.who.name, l.who.no, l.full, l.ids.join(), view.only !== null && l.ids.includes(view.only), labelOf(lanes.indexOf(l)).high].join("|"), (l) => {
    /* one that has not finished a request yet has no requests to be listed */
    const on_ = view.only !== null && l.ids.includes(view.only), id = l.ids.findLast((q) => typeof q === "number");
    return h("button", { class: "lane-name" + (l.who.no === -2 ? " low" : ""), style: `top:${labelOf(lanes.indexOf(l)).y}px;height:${labelOf(lanes.indexOf(l)).high}px`, title: l.full + (id !== undefined ? (on_ ? "\nClick to show all requests again" : "\nClick to list only its requests") : ""), "aria-pressed": String(on_),
      onclick: () => { if (id !== undefined) only(on_ ? view.only : id); }, onpointerenter: (e) => { named = e.currentTarget as HTMLElement; const ids = l.ids.filter((id): id is number => typeof id === "number"); light("n" + ids.join(), ids.length ? { ids } : null); }, onpointerleave: () => { named = null; light("", null); } },
      h("i", { class: "dot", style: `background:${personColor(l.who.no)}` }), h("span", null, l.who.name));
  });
  lanes.forEach((_l, i) => setStyle(names.children[i] as HTMLElement, "top", labelOf(i).y + "px"));
  /* one that is gone never hears that the pointer has left it */
  if (named && !named.isConnected) { named = null; light("", null); }
}
const ctxName = h("span", { class: "ctx-name" }, "Context"), placeContext = (): void => setStyle(ctxName, "top", ctxTop() + rows.ctx / 2 - 8 + "px");

/* ── put together ── */
/** One prompt that was read in no time would make all others invisible: it runs out of the picture instead. */
function readScale(f: Frame): number {
  const v = Array.from(f.read.curve.v).filter((q) => q === q).sort((a, b) => a - b), most = v[v.length - 1] ?? 0, usual = v[Math.floor(v.length * 0.9)] ?? 0;
  return roundUp(Math.max(100, Math.min(most, usual * 1.9) * 1.02));
}
function take(f: Frame): void {
  /* the room that lanes of the period before needed is not kept */
  if (frame && frame.view !== f.view && Math.abs(f.to - f.from - (frame.to - frame.from)) > 1) lanesHigh = 0;
  frame = f;
  const g = f.gen.facts;
  genTop = roundUp(Math.max(10, g ? g.hi * 1.04 : 10));
  readTop = readScale(f);
  arrange();
  data.later();
  showScale();
  placeContext();
  show(ctxName, rows.ctx > 0);
  fill(f);
  showNames();
  afterDraw(() => { if (frame === f) { move(f); showKeys(f); showNow(); if (pointer) { if (byKeys) step(0); else point(); } else if (hover.t !== null || sweep) trackPointer(); } });
}
export function buildStage(): HTMLElement {
  win.append(sweepBox, cross, outline, ...dots, head);
  body.append(scale, names, win, nowBox, ctxName);
  body.style.setProperty("--margin", MARGIN + "px");
  node.append(strip, body);
  on.frame.on(take);
  on.live.on(showNow);
  on.pause.on(showNow);
  on.hover.on(() => {
    /* after Esc, or when something else is pointed at: the next picture must not bring this crosshair back */
    if (pointer && !drag && (hover.by !== win || (byKeys && hover.span))) { pointer = hit = null; light("", null); if (hover.by === win) setHover(null); }
    trackPointer(); if (hover.span || spanned) { spanned = !!hover.span; data.later(); } if (hover.by !== win && hover.t === null) hideTip();
  });
  on.pins.on(() => data.later());
  on.table.on((name) => { if (name === "events") data.later(); });
  linked.changed.on(() => { if (frame && (frame.refs.length <= plotW / 12 || (solid.on && (hover.by !== win || framed)))) data.later(); });
  /* in the mode with only the large chart it is as high as the window, and the next picture may be half a minute away */
  window.addEventListener("resize", () => { if (document.body.classList.contains("focus")) refreshStage(); });
  let first = true, wait = 0;
  new ResizeObserver(() => {
    const wide = Math.round(win.clientWidth * (devicePixelRatio || 1));
    if (!wide || Math.abs(view.stage - wide) <= 8) return;
    clearTimeout(wait);
    /* asked for anew when the width has settled */
    if (first) setView({ stage: wide }); else wait = window.setTimeout(() => setView({ stage: wide }), 120);
    first = false;
  }).observe(win);
  return node;
}
let spanned = false;
/** After its size has changed all at once. */
export const refreshStage = (): void => { lanesHigh = 0; if (frame) take(frame); };
