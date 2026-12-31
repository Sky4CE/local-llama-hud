/* How fast it is with small and with large conversations. Flat: every request by its context and its speed, and rings for
 * what runs now. In three sides time comes in: every conversation is a line that comes nearer as it goes on, and what runs
 * glows at its end. The wall behind is the flat chart without its colours, the one beside it shows the speed over time and the
 * floor how the contexts grew. Of very many requests only the newest conversations are shown that way: before them stand
 * ridges, one for every part of the time, that tell how fast it usually was with which context, and whether that has changed. */
import { clamp } from "../shared/base.ts";
import { fmtRate, short, when, whole } from "../shared/format.ts";
import type { Id, MapPoint, SlotNow } from "../shared/protocol.ts";
import { afterDraw, label, Sheet, type Ctx } from "./canvas.ts";
import { h, recall, remember, setAttr, setText, setTitle } from "./dom.ts";
import { effects } from "./effects.ts";
import { icon } from "./icons.ts";
import { inspect } from "./inspect.ts";
import { linked } from "./link.ts";
import { apart, Camera, dot, drawGuides, drawRoom, drawScales, handle, onTop, putDot, shape, Texts, View, type Axes, type Exact, type Pad } from "./space.ts";
import { hover, on, only, pointAt, state, view } from "./state.ts";
import { alpha, DIM, FONT, HOLD, LINE, mix, MUTE, PANEL, personColor, READ } from "./theme.ts";
import { axisText, roundUp, valueTicks } from "./ticks.ts";
import { hideTip, showTip, tipLines, type TipLine } from "./tip.ts";
import { fullFrom, stretchesOf, workTicks, workTime, type WorkTime } from "./worktime.ts";

const KEY = "local-llama-hud-ctx-mode", KEY_3D = "local-llama-hud-ctx-3d", MANY = ["#d3e8ff", "#7cb8ff", "#4a8be0", "#4467a8"], AT_ONCE = ["alone", "2", "3", "4+"];
const FLAT: Pad = { left: 42, right: 8, top: 6, bottom: 22 }, PAD: Pad = { left: 48, right: 30, top: 18, bottom: 32 };
/** Seen from the front and only a little from above: what gets slower has to fall in the picture too. */
const HOME = { yaw: -0.3, pitch: 0.23 }, TALL = 1, DEEP = 1.8, /** Of all shadows on the walls: colours belong to what stands in the box. */ SHADE = "#50627a";
let mode: "tps" | "steps" = recall(KEY) === "steps" ? "steps" : "tps";
const host = h("div", { class: "map-box" }), key = h("div", { class: "key" }), title = h("h2", null, "Speed by context"), cam = new Camera(() => redraw(), HOME, { yaw: 0, pitch: 0 });
/** What the pointer is at: a finished request by its moment, or a running one by its slot. `on` = the same place on the chart, `top` = its upper edge in the window. */
let near: number | null = null, slotNear: number | null = null, faint = false, pointer: { x: number; y: number; on: [number, number]; top: number } | null = null;
const level = (n: number): number => Math.min(4, Math.max(1, n)) - 1;
const speeds = (m: MapPoint): Float32Array => (mode === "steps" ? m.steps : m.tps);
const unit = (): string => (mode === "steps" ? "steps/s" : "tok/s");
/** The first place in a sorted list that is not below `v`. */
function place(list: ArrayLike<number>, v: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const k = (lo + hi) >> 1; if (list[k]! < v) lo = k + 1; else hi = k; }
  return lo;
}
const indexOf = (m: MapPoint, t: number): number => { const i = place(m.t, t); return m.t[i] === t ? i : -1; };
/** All requests of one conversation. */
const talkOf = (m: MapPoint, id: Id | null | undefined): number[] => { const k = id === null || id === undefined ? -1 : m.talks.findIndex((p) => p.id === id), v = speeds(m), out: number[] = []; if (k >= 0) for (let i = 0; i < v.length; i++) if (m.talk[i] === k && v[i] === v[i]) out.push(i); return out; };
/** The requests that belong to what the pointer is at, here or anywhere on the page. */
function lit(m: MapPoint): number[] {
  if (slotNear !== null) return talkOf(m, state.live?.slots.find((s) => s.slot === slotNear)?.who?.id);
  const v = speeds(m);
  return (near !== null ? [near] : [...linked.times]).map((t) => indexOf(m, t)).filter((i) => i >= 0 && v[i] === v[i]);
}
/** Instead of a chart without anything in it. */
function nothing(ctx: Ctx, w: number, height: number, m: MapPoint): void { ctx.fillStyle = MUTE; ctx.textAlign = "center"; label(ctx, m.t.length ? "the answers were too short to tell the steps" : view.only === null ? "no requests in this period" : "no requests of this conversation in this period", w / 2, height * 0.46); }
/** Along the usual speeds: [context, speed, …]. */
function along(ctx: Ctx, line: readonly number[], to: (ctx: number, v: number) => readonly [number, number]): void { ctx.beginPath(); for (let i = 0; i < line.length; i += 2) { const [x, y] = to(line[i]!, line[i + 1]!); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } }

/* ── what runs now ── */
/** `last` = the request before it in the same conversation, -1 = none. `v` is NaN while it reads: it writes nothing yet. */
interface Run { slot: SlotNow; last: number; v: number; from: number }
function running(m: MapPoint): Run[] {
  const f = state.frame!, l = state.live, known = speeds(m);
  if (!f.live || !l || state.paused) return [];
  return l.slots.filter((s) => view.only === null || s.who?.id === view.only).map((slot) => {
    const talk = slot.who ? m.talks.findIndex((p) => p.id !== null && p.id === slot.who!.id) : -1, ref = f.refs.find((q) => q.on && q.task === slot.task), v = mode === "tps" ? slot.tps : slot.steps ?? 0;
    let last = talk < 0 ? -1 : m.t.length - 1;
    while (last >= 0 && (m.talk[last] !== talk || known[last] !== known[last])) last--;
    return { slot, last, v: slot.state === "gen" && v > 0 ? v : NaN, from: ref ? ref.t : l.now };
  });
}
/** On the screen, and in the box from 0 to 1. */
interface Now extends Run { sx: number; sy: number; x: number; y: number; z: number; color: string; lit: boolean }
let nows: Now[] = [];
/** What runs may be faster than all that has ended. The scale follows it only when it stays that fast for a moment, and goes back when nothing has been as fast for a while. */
const peak = { v: 0, since: 0, at: 0 };
/** What the chart was drawn for: 0 = nothing runs, 1 = it reads, 2 = it writes. */
let stirs = 0;
const stirring = (live: readonly Run[]): number => (live.some((r) => r.v === r.v) ? 2 : live.length ? 1 : 0);
/** How large a context is once its prompt has been read, as far as that is known: the scale shall not follow it batch by batch. */
const goal = ({ ctx, share }: SlotNow): number => (share && share > 0.05 ? ctx / share : ctx);
/** The largest context and the highest speed in the picture. */
function limits(m: MapPoint, live: readonly Run[]): { ctx: number; v: number; any: boolean } {
  const v = speeds(m), out = { ctx: 0, v: peak.v, any: false };
  for (let i = 0; i < v.length; i++) if (v[i] === v[i]) { out.any = true; if (m.ctx[i]! > out.ctx) out.ctx = m.ctx[i]!; if (v[i]! > out.v) out.v = v[i]!; }
  for (const r of live) { out.ctx = Math.max(out.ctx, goal(r.slot)); if (!out.any && r.v > out.v) out.v = r.v; }
  return out;
}
/** The next half step of an axis: a round number, but not much too large. */
const stepUp = (v: number): number => { const s = (valueTicks(0, v, 5)[1] ?? v) / 2; return Math.ceil(v * 1.01 / s) * s; };

/* ── flat ── */
let xTop = 1, yTop = 1;
const px = (v: number): number => FLAT.left + v / xTop * (data.w - FLAT.left - FLAT.right), py = (v: number): number => data.h - FLAT.bottom - v / yTop * (data.h - FLAT.bottom - FLAT.top);
function flat(ctx: Ctx, w: number, height: number, m: MapPoint): void {
  const v = speeds(m), n = v.length, many = n > 400, live = running(m), most = limits(m, live), { left, right } = FLAT;
  stirs = stirring(live);
  if (!most.any && stirs < 2) { nothing(ctx, w, height, m); return; }
  xTop = stepUp(Math.max(1000, most.ctx)); yTop = stepUp(Math.max(10, most.v));
  ctx.textAlign = "right";
  for (const q of valueTicks(0, yTop, 4)) { ctx.fillStyle = LINE; ctx.fillRect(left, Math.round(py(q)), w - left - right, 1); ctx.fillStyle = MUTE; label(ctx, axisText(q), left - 6, py(q)); }
  ctx.textAlign = "center";
  const ticks = valueTicks(0, xTop, Math.max(3, w / 90)).filter((q) => q > 0);
  ticks.forEach((q, i) => { const text = short(q) + (i === ticks.length - 1 ? " tokens" : ""); label(ctx, text, Math.min(px(q), w - ctx.measureText(text).width / 2), height - 9); });
  /* the fewer at once, the later: they are drawn on top of the others */
  const dots = () => {
    ctx.globalAlpha = faint ? 0.2 : many ? 0.5 : 0.8;
    for (const k of [3, 2, 1, 0]) { const c = dot(MANY[k]!, many ? 1.7 : 2.5, data.dpr, "disc"); for (let i = 0; i < n; i++) if (v[i] === v[i] && level(m.par[i]!) === k) putDot(ctx, c, px(m.ctx[i]!), py(v[i]!), data.dpr); }
    ctx.globalAlpha = 1;
  };
  /* the usual speed of each group, where there are enough of them. It lies over thousands of dots, but hides none of a few */
  const lines = () => {
    ctx.globalAlpha = faint ? 0.3 : 1;
    ctx.lineJoin = "round";
    for (const k of [3, 2, 1, 0]) { const line = m.usual[mode].many[k]!; if (line.length) for (const [width, color] of [[5, PANEL], [2, MANY[k]!]] as const) { along(ctx, line, (a, b) => [px(a), py(b)]); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); } }
    ctx.globalAlpha = 1;
  };
  if (many) { dots(); lines(); } else { lines(); dots(); }
}
/** Rings: they are still on their way. One sees whether what runs now is as fast as usual for its context and its company. */
function flatOver(ctx: Ctx, w: number, height: number, m: MapPoint): void {
  const v = speeds(m), list = lit(m), dpr = data.dpr, r = list.length > 300 ? 2.4 : 3.6, edge = dot(PANEL, r + 1.2, dpr, "disc"), white = dot("#ffffff", r, dpr, "disc"), live = running(m), texts = new Texts(ctx, w, height);
  for (const i of list) { const x = px(m.ctx[i]!), y = py(v[i]!); putDot(ctx, edge, x, y, dpr); putDot(ctx, white, x, y, dpr); }
  remarks(texts, w, m);
  nows = stirs < 2 ? [] : live.filter((q) => q.v === q.v).map((q) => ({ ...q, sx: Math.min(w - FLAT.right, px(q.slot.ctx)), sy: Math.max(FLAT.top, py(q.v)), x: 0, y: 0, z: 0, color: MANY[level(state.live!.slots.length)]!, lit: linked.times.has(q.from) }));
  const quiet = list.length > 0 || nows.some((q) => q.lit);
  for (const q of nows) {
    const own = q.slot.slot === slotNear || q.lit;
    ctx.globalAlpha = quiet && !own ? 0.35 : 1;
    putDot(ctx, dot(q.color, 9, dpr, "glow"), q.sx, q.sy, dpr);
    ctx.beginPath(); ctx.arc(q.sx, q.sy, 4.2, 0, 7); ctx.fillStyle = own ? "#fff" : PANEL; ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.6; ctx.stroke();
    texts.keep(q.sx - 5, q.sy - 5, 10, 10);
  }
  for (const q of nows) if (q.slot.who) { ctx.globalAlpha = quiet && q.slot.slot !== slotNear && !q.lit ? 0.35 : 1; nameNow(texts, q, fmtRate(q.v)); }
  ctx.globalAlpha = 1;
}
/** What has to be said about the picture, in its upper right corner: with very many requests in the period only the newest are sent. */
function remarks(texts: Texts, w: number, m: MapPoint, ...more: string[]): void {
  for (const text of [...more, m.all > m.t.length ? `newest ${whole(m.t.length)} of ${whole(m.all)} requests` : ""]) if (text) for (const y of [8, 23, 37]) if (texts.put(text, w - 2, y, MUTE, -1, 0, 0, { edge: true })) break;
}

/* ── three sides ── */
interface Scene {
  v: View; axes: Axes; time: WorkTime; x: number; y: number; grain: number;
  /** Where every request is: on the axis of time, and on the screen. */
  z: Float32Array; sx: Float32Array; sy: Float32Array;
  /** Those that are drawn in full, by conversation, how many there are, and how many of them belong to the run after the last break. */
  full: number[][]; count: number; late: number; since: number;
  /** What it was made for: the places below belong to the requests in there, not to those of a newer map. */
  m: MapPoint;
  /** All others by their colour, their number, and for every request the one before it in the same conversation, or -1. */
  dust: Map<string, number[]>; old: number; before: Int32Array;
}
let scene: Scene | null = null;
/** Ends of the axis of the context, far from each other: while a chat grows the whole box shall not jump every few seconds. */
const SIZES = [5, 10, 20, 30, 50, 100, 150, 200, 300, 400, 512, 800, 1050].map((k) => k * 1000), sizeUp = (v: number): number => SIZES.find((s) => v <= s) ?? roundUp(v);
/** The client has made a summary of it: it goes on much smaller, and there never was anything in between. */
const torn = (m: MapPoint, a: number, b: number): boolean => m.ctx[b]! < m.ctx[a]! * 0.6;
function* times(m: MapPoint, live: readonly Run[], to: number): Generator<readonly [number, number]> {
  for (let i = 0; i < m.t.length; i++) yield [m.t[i]! - m.sec[i]! * 1000, m.t[i]!];
  for (const r of live) yield [Math.min(r.from, to), to];
}
/** Where everything has its place, for one look at it. */
function arrange(w: number, height: number, m: MapPoint, live: readonly Run[]): Scene {
  cam.fit(w, height);
  const f = state.frame!, v = speeds(m), n = v.length, box = new View(cam, cam.home, w, height, PAD, TALL, DEEP, FLAT), time = workTime(stretchesOf(times(m, live, f.to)), f.from, f.to), most = limits(m, live), out = (from: number, to: number) => from + (to - from) * cam.part;
  const x = out(xTop, sizeUp(Math.max(1000, most.ctx))), y = out(yTop, stepUp(Math.max(10, most.v))), z = Float32Array.from(m.t, time.at), sx = new Float32Array(n), sy = new Float32Array(n), gap = (side: "x" | "y" | "z", wide: number) => apart(box, side, wide);
  for (let i = 0; i < n; i++) { const a = m.ctx[i]! / x; sx[i] = box.x(a, z[i]!); sy[i] = box.y(a, v[i]! / y, z[i]!); }
  const since = time.list[time.list.length - 1]!.from, first = fullFrom(m.talk, m.talks.length, place(m.t, since)), full: number[][] = m.talks.map(() => []), dust = new Map<string, number[]>(), before = new Int32Array(n).fill(-1), last = new Int32Array(m.talks.length).fill(-1), inks = m.talks.map((p) => personColor(p.no));
  const sum = (lists: number[][]) => lists.reduce((a, l) => a + l.length, 0);
  let old = 0;
  for (let i = 0; i < n; i++) if (v[i] === v[i]) {
    const k = m.talk[i]!;
    if (m.talks[k]!.id !== null) { before[i] = last[k]!; last[k] = i; }
    if (i >= first[k]!) { full[k]!.push(i); continue; }
    old++;
    const ink = inks[k]!, own = dust.get(ink);
    if (own) own.push(i); else dust.set(ink, [i]);
  }
  const axes: Axes = {
    x: { title: "context, tokens", ticks: valueTicks(0, x, Math.min(6, 1 / gap("x", 30))).filter((q) => q > 0).map((q) => ({ at: q / x, text: short(q) })) },
    y: { title: "speed, " + unit(), ticks: valueTicks(0, y, Math.min(6, box.H / 28)).map((q) => ({ at: q / y, text: axisText(q) })) },
    z: { title: "time", ticks: workTicks(time, gap("z", 46), f.live && (live.length > 0 || time.whole)), cuts: time.cuts.length > 14 ? [] : time.cuts },
  };
  return { v: box, axes, time, x, y, z, sx, sy, full, count: sum(full), late: sum(full.filter((l) => l.length && m.t[l[l.length - 1]!]! >= since)), since, m, dust, old, before, grain: (time.list[time.list.length - 1]!.to - time.list[0]!.from) / Math.max(1, box.D * data.dpr * 2) };
}
/** As thin and as small as they have to be to stay apart. */
interface Size { r: number; line: number; air: number; stem: number }
const LARGE: Size = { r: 3.4, line: 1.9, air: 0.9, stem: 0.4 }, USUAL: Size = { r: 2.7, line: 1.5, air: 0.8, stem: 0.26 }, SMALL: Size = { r: 1.7, line: 1, air: 0.55, stem: 0.12 };
/** Where there are many, those before the last break are smaller: the run of now shall not drown in them. */
const sizeOf = (n: number): Size => (n <= 70 ? LARGE : n <= 300 ? USUAL : SMALL), sizeIn = (s: Scene, m: MapPoint, list: readonly number[]): Size => (s.count <= 150 ? sizeOf(s.count) : list.length && m.t[list[list.length - 1]!]! >= s.since ? sizeOf(Math.max(150, s.late)) : SMALL);
function deep(ctx: Ctx, w: number, height: number, m: MapPoint): void {
  const live = running(m), s = scene = arrange(w, height, m, live), { v: box } = s, dim = faint ? 0.2 : 1;
  stirs = stirring(live);
  /* before anything is written: the texts keep clear of it */
  legend();
  if (!s.count && !s.old && !live.length) { nothing(ctx, w, height, m); scene = null; return; }
  drawRoom(ctx, box, s.axes, data.dpr);
  /* the edge of the floor that is now */
  if (state.frame!.live) { ctx.beginPath(); ctx.moveTo(box.x(0, 1), box.y(0, 0, 1)); ctx.lineTo(box.x(1, 1), box.y(1, 0, 1)); ctx.strokeStyle = "#5d7492"; ctx.lineWidth = 1.25; ctx.stroke(); }
  shadows(ctx, s, m, dim);
  /* what was before is behind the newest, unless one looks from the other side */
  if (s.old && !box.bz) history(ctx, s, m, dim);
  solid(ctx, s, m, s.full, dim);
  if (s.old && box.bz) history(ctx, s, m, dim);
  ctx.globalAlpha = 1;
}
/** They lie on the floor and on the walls. Nothing is behind them, so they need no order. */
function shadows(ctx: Ctx, s: Scene, m: MapPoint, dim: number): void {
  const { v: box, z } = s, v = speeds(m), dpr = data.dpr, X = (i: number) => m.ctx[i]! / s.x * box.W, Y = (i: number) => v[i]! / s.y * box.H, Z = (i: number) => z[i]! * box.D, sizes = s.full.map((list) => sizeIn(s, m, list)), at = (q: number) => Math.round(q * dpr) / dpr;
  /* thousands of them: whole pixels, one colour after the other, for everything else would take too long */
  const specks = (lists: Iterable<readonly [ink: string, list: readonly number[]]>, wide: number, floor: number, wall: number) => {
    const d = Math.max(1, Math.round(dpr * wide)) / dpr;
    for (const [ink, list] of lists) {
      ctx.fillStyle = ink; ctx.globalAlpha = floor * dim;
      for (const i of list) ctx.fillRect(at(box.x(m.ctx[i]! / s.x, z[i]!) - d / 2), at(box.y(m.ctx[i]! / s.x, 0, z[i]!) - d / 2), d, d);
      ctx.fillStyle = SHADE; ctx.globalAlpha = wall * dim;
      for (const i of list) { const a = m.ctx[i]! / s.x, b = v[i]! / s.y; ctx.fillRect(at(box.x(a, box.bz) - d / 2), at(box.y(a, b, box.bz) - d / 2), d, d); ctx.fillRect(at(box.x(box.bx, z[i]!) - d / 2), at(box.y(box.bx, b, z[i]!) - d / 2), d, d); }
    }
  };
  /* of very many every second one: they are only the ground on which the newest stand */
  const thin = Math.ceil(s.old / 2500);
  specks([...s.dust].map(([ink, list]) => [ink, thin > 1 ? list.filter((i) => i % thin === 0) : list] as const), 1, 0.2, 0.4);
  specks(s.full.flatMap((list, k) => (sizes[k] === SMALL && list.length ? [[personColor(m.talks[k]!.no), list] as const] : [])), 1.5, 0.4, 0.5);
  for (const on_ of ["floor", "back", "side"] as const) {
    const a = on_ === "side" ? Z : X, b = on_ === "floor" ? Z : Y, floor = on_ === "floor";
    box.lie(ctx, on_, dpr);
    s.full.forEach((list, k) => {
      if (!list.length) return;
      const p = m.talks[k]!, size = sizes[k]!, color = floor ? personColor(p.no) : SHADE;
      if (p.id !== null && list.length > 1 && (floor || (on_ === "side" && s.count <= 40))) {
        const line = (on: (q: number) => boolean) => { ctx.beginPath(); list.forEach((i, q) => { if (q && on(q)) ctx.lineTo(a(i), b(i)); else ctx.moveTo(a(i), b(i)); }); ctx.stroke(); }, breaks = (q: number) => torn(m, list[q - 1]!, list[q]!);
        ctx.strokeStyle = color; ctx.lineWidth = size.line * 0.8; ctx.lineJoin = "round";
        ctx.globalAlpha = dim * (floor ? 0.42 : 0.6);
        line((q) => !breaks(q));
        /* only here one still sees that it is the same conversation that goes on smaller */
        if (floor && list.some((_i, q) => q > 0 && breaks(q))) { ctx.globalAlpha = dim * 0.3; ctx.lineWidth = 0.8; ctx.setLineDash([2, 4]); line(breaks); ctx.setLineDash([]); }
      }
      if (size === SMALL) return;
      const c = dot(color, floor ? size.r * 1.4 : size.r * 0.7, dpr, floor ? "glow" : "disc");
      ctx.globalAlpha = dim * (floor ? 0.5 : 0.6);
      for (const i of list) putDot(ctx, c, a(i), b(i), dpr);
    });
    /* the usual speeds of the flat chart: whether something is slow, or only has much company */
    if (on_ === "back") for (const k of [3, 2, 1, 0]) { const line = m.usual[mode].many[k]!; if (line.length) { along(ctx, line, (q, u) => [q / s.x * box.W, u / s.y * box.H]); ctx.globalAlpha = dim * 0.9; ctx.strokeStyle = MANY[k]!; ctx.lineWidth = 1.6; ctx.lineJoin = "round"; ctx.stroke(); } }
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
/** What is nearer hides what is behind it. A line has a dark edge, so that one sees which of two that cross is in front, and a long one
 * is sorted in piece by piece, for it may begin behind another one and end before it. */
function solid(ctx: Ctx, s: Scene, m: MapPoint, lists: readonly number[][], dim: number): void {
  const { v: box, z, sx, sy } = s, v = speeds(m), dpr = data.dpr, n = lists.reduce((a, l) => a + l.length, 0), far = box.near(box.bx, 0, box.bz), deepest = Math.max(1, box.near(1 - box.bx, 1, 1 - box.bz) - far), near_ = (i: number) => box.near(m.ctx[i]! / s.x, v[i]! / s.y, z[i]!), hair = 1 / dpr * Math.ceil(dpr / 2);
  /* out of the flat chart, where the colours tell how many ran at once */
  const tint = Math.round(clamp(cam.part * 2, 0, 1) * 5) / 5, ink = (i: number, color: string) => (tint < 1 ? mix(MANY[level(m.par[i]!)]!, color, tint) : color);
  const all: { d: number; i: number; from: number; a: number; b: number; color: string; size: Size }[] = [], notches = n <= 70 ? s.axes.y.ticks.filter((q) => q.at > 0) : [];
  lists.forEach((list, k) => { const p = m.talks[k]!, color = personColor(p.no), size = lists === s.full ? sizeIn(s, m, list) : sizeOf(n); list.forEach((i, q) => {
    const d = near_(i), from = q ? list[q - 1]! : -1;
    all.push({ d, i, from: -1, a: 0, b: 0, color, size });
    if (from < 0 || p.id === null || torn(m, from, i)) return;
    const e = near_(from), parts = n <= 300 ? clamp(Math.ceil(Math.hypot(sx[i]! - sx[from]!, sy[i]! - sy[from]!) / 24), 1, 12) : 1;
    for (let c = 0; c < parts; c++) all.push({ d: e + (d - e) * (c + 0.5) / parts, i, from, a: c / parts, b: (c + 1) / parts, color, size });
  }); });
  all.sort((a, b) => a.d - b.d);
  for (const { d, i, from, a, b, color, size } of all) {
    const x = sx[i]!, y = sy[i]!, clear = 0.85 + 0.15 * (d - far) / deepest;
    if (from >= 0) {
      const x0 = sx[from]!, y0 = sy[from]!, dx = x - x0, dy = y - y0, l = Math.max(1e-6, Math.hypot(dx, dy)), k = (size.r + 0.6) / l, p = Math.max(a, k), q = Math.min(b + (b < 1 ? 0.5 / l : 0), 1 - k);
      if (q <= p) continue;
      ctx.beginPath(); ctx.moveTo(x0 + dx * p, y0 + dy * p); ctx.lineTo(x0 + dx * q, y0 + dy * q);
      if (dim === 1 && n <= 400) { ctx.globalAlpha = 0.75; ctx.strokeStyle = PANEL; ctx.lineWidth = size.line + 2.2; ctx.stroke(); }
      ctx.globalAlpha = clear * dim * size.air; ctx.strokeStyle = ink(i, color); ctx.lineWidth = size.line; ctx.stroke();
      continue;
    }
    const foot = box.y(m.ctx[i]! / s.x, 0, z[i]!), up = Math.round(x * dpr) / dpr;
    ctx.fillStyle = color;
    ctx.globalAlpha = size.stem * dim * clear;
    ctx.fillRect(up, y, hair, foot - y);
    /* at every round speed: so one can read how high it is without pointing at it */
    ctx.globalAlpha = Math.min(1, size.stem * 1.9) * dim * clear;
    for (const q of notches) if (q.at < v[i]! / s.y) ctx.fillRect(up - 1.5, Math.round((foot + box.yy * q.at) * dpr) / dpr, 3 + hair, hair);
    ctx.globalAlpha = clear * dim;
    putDot(ctx, dot(ink(i, color), size.r, dpr), x, y, dpr);
  }
}
/** What was before the newest. Hundreds of lines in each other's way tell nothing: the more there are, the quieter they get, and what
 * they have in common stands out. From the back to the front: a ridge hides what is behind it. */
function history(ctx: Ctx, s: Scene, m: MapPoint, dim: number): void {
  const { v: box, z, sx, sy, dust, before, old } = s, dpr = data.dpr, d = Math.max(2, Math.round(dpr * (old > 900 ? 1.5 : 2))) / dpr, at = (q: number) => Math.round(q * dpr) / dpr, newest = Math.max(...[...dust.values()].map((l) => l[l.length - 1]!));
  const ridges = m.usual[mode].past.map((r) => ({ ...r, i: place(m.t, r.t) })).filter((r) => r.line.length && r.i <= newest);
  /* of thousands the lines would only be a haze */
  const lines = (own: readonly number[], ink: string) => {
    if (old > 3000) return;
    ctx.globalAlpha = clamp(260 / old, 0.07, 0.5) * dim; ctx.lineWidth = old > 900 ? 1 / dpr : 1; ctx.strokeStyle = ink;
    ctx.beginPath();
    for (const i of own) { const p = before[i]!; if (p >= 0 && !torn(m, p, i)) { ctx.moveTo(sx[p]!, sy[p]!); ctx.lineTo(sx[i]!, sy[i]!); } }
    ctx.stroke();
  };
  /* where a very long conversation goes on in full */
  s.full.forEach((list, k) => { if (list.length && before[list[0]!]! >= 0) lines(list.slice(0, 1), personColor(m.talks[k]!.no)); });
  /* those from a up to b */
  const some = (a: number, b: number) => { for (const [ink, all] of dust) {
    const own = all.slice(place(all, a), place(all, b));
    lines(own, ink);
    ctx.fillStyle = ink;
    ctx.globalAlpha = clamp(700 / old, 0.3, 0.7) * dim;
    for (const i of own) ctx.fillRect(at(sx[i]! - d / 2), at(sy[i]! - d / 2), d, d);
  } };
  const ridge = ({ i, line }: typeof ridges[number], k: number) => {
    const c = z[i]!, top = () => along(ctx, line, (a, b) => [box.x(a / s.x, c), box.y(a / s.x, b / s.y, c)]), foot = (a: number) => ctx.lineTo(box.x(a / s.x, c), box.y(a / s.x, 0, c));
    top(); foot(line[line.length - 2]!); foot(line[0]!); ctx.closePath();
    ctx.globalAlpha = 0.88 * dim; ctx.fillStyle = "#14243a"; ctx.fill();
    top();
    ctx.lineJoin = "round";
    ctx.globalAlpha = 0.8 * dim; ctx.strokeStyle = PANEL; ctx.lineWidth = 4.4; ctx.stroke();
    /* the older, the darker */
    ctx.globalAlpha = (0.5 + 0.5 * (k + 1) / ridges.length) * dim; ctx.strokeStyle = MANY[0]!; ctx.lineWidth = 2; ctx.stroke();
  };
  if (!box.bz) { let a = 0; ridges.forEach((r, k) => { some(a, a = r.i + 1); ridge(r, k); }); some(a, m.t.length); return; }
  let b = m.t.length;
  for (let k = ridges.length - 1; k >= 0; k--) { some(ridges[k]!.i, b); ridge(ridges[k]!, k); b = ridges[k]!.i; }
  some(0, b);
}

/* ── over it: what is pointed at, what runs now, and all that is written ── */
/** The conversation of a single request, else all that is pointed at: in their colours, while the others step back. */
function broughtOut(m: MapPoint, list: number[]): number[][] {
  const out: number[][] = m.talks.map(() => []), k = list.length === 1 ? m.talk[list[0]!]! : -1;
  for (const i of k >= 0 && m.talks[k]!.id !== null ? talkOf(m, m.talks[k]!.id) : [...list].sort((a, b) => a - b)) out[m.talk[i]!]!.push(i);
  return out;
}
/** How a running answer has come to where it is, as [context, speed, moment, …]: the way it takes on the stage, in pieces of three seconds
 * and more, and not more than `most` of them: shorter ones only tremble. */
function wayOf({ slot, from }: Run, most: number): number[] {
  const f = state.frame!, now = state.live!.now, ref = f.refs.findIndex((q) => q.on && q.task === slot.task), pace = ref < 0 || slot.state === "read" ? undefined : f.lanes.find((l) => l.refs.includes(ref))?.pace, k = mode === "tps" ? 1 : (slot.steps ?? NaN) / slot.tps, out: number[] = [];
  if (!pace?.length || k !== k) return out;
  /* it grows in steps, so that the pieces do not become others with every picture */
  const long = 3000 * 2 ** Math.max(0, Math.ceil(Math.log2(Math.max(1, now - from) / 3000 / most))), begin = from - f.from;
  let part = -1, a = 0, ms = 0, n = 0, all = 0, end = 0;
  for (let i = 0; i < pace.length; i += 3) if (pace[i]! >= begin - 50) {
    const d = pace[i + 1]! - pace[i]!, own = Math.floor((pace[i]! - begin + d / 2) / long);
    if (own !== part && ms) { out.push(all + n / 2, n / ms * k * 1000, f.from + a + ms / 2); all += n; ms = n = 0; }
    if (own !== part) { part = own; a = pace[i]!; }
    ms += d; n += pace[i + 2]! * d / 1000; end = pace[i + 1]!;
  }
  /* counted back from what it has now: its beginning may lie before the period */
  const before = slot.ctx - all - n - Math.max(0, now - f.from - end) / 1000 * slot.tps;
  for (let i = 0; i < out.length; i += 3) out[i]! += before;
  return out;
}
function deepOver(ctx: Ctx, w: number, height: number, m: MapPoint): void {
  const s = scene;
  /* or there is a new map, and its scene comes in a moment, still in this picture */
  if (!s || s.full.length !== m.talks.length || s.z.length !== m.t.length || s.m.t[0] !== m.t[0] || s.m.t[m.t.length - 1] !== m.t[m.t.length - 1]) { nows = []; return; }
  measure();
  const { v: box, time } = s, v = speeds(m), dpr = data.dpr, texts = new Texts(ctx, w, height), list = lit(m), l = state.live, own = list.length || slotNear !== null ? broughtOut(m, list) : [];
  texts.keep(0, 0, keyWide, 16);
  remarks(texts, w, m, s.old && m.usual[mode].past.length ? "white lines: usual speed when alone" : "");
  if (near === null && slotNear === null) mark(ctx, s);
  if (list.length) solid(ctx, s, m, own, 1);
  /* white is only the one that the pointer is at */
  const i = list[0] ?? -1, one = list.length === 1 && slotNear === null ? { x: m.ctx[i]! / s.x, y: v[i]! / s.y, z: s.z[i]!, ctx: m.ctx[i]!, v: v[i]!, t: m.t[i]! } : null;
  if (one) { spot(ctx, box, one, "#ffffff", 4); stem(ctx, box, one, "rgba(255,255,255,.45)"); putDot(ctx, dot("#ffffff", 4.2, dpr), s.sx[i]!, s.sy[i]!, dpr); }
  nows = running(m).map((q) => { const x = q.slot.ctx / s.x, y = Math.min(1, q.v / s.y), z = time.at(l!.now), id = q.slot.who?.id; return { ...q, x, y, z, sx: box.x(x, z), sy: box.y(x, y === y ? y : 0, z), color: q.slot.state === "gen" ? personColor(q.slot.who?.no ?? 0) : q.slot.state === "hold" ? HOLD : READ, lit: q.slot.slot === slotNear || linked.times.has(q.from) || (id !== undefined && own.some((o, k) => o.length > 0 && m.talks[k]!.id === id)) }; });
  const quiet = list.length > 0 || nows.some((q) => q.lit);
  for (const q of nows) goes(ctx, s, m, q, quiet && !q.lit ? 0.35 : 1);
  /* one alone: from it to the floor, to the wall and on to the numbers */
  const runs = nows.filter((q) => q.lit), slot = nows.find((q) => q.slot.slot === slotNear) ?? (list.length || runs.length !== 1 ? undefined : runs[0]), at = slot ? { x: slot.x, y: slot.y, z: slot.z, ctx: slot.slot.ctx, v: slot.v, t: l!.now } : one;
  let exact: Exact | null = null;
  if (at) { drawGuides(ctx, box, { ...at, y: at.y === at.y ? at.y : null }); exact = { x: [at.x, whole(at.ctx) + " tokens"], z: [at.z, when(at.t)], ...(at.y === at.y ? { y: [at.y, fmtRate(at.v) + " " + unit()] as const } : {}) }; }
  drawScales(texts, box, s.axes, exact);
  names(ctx, texts, s, m, quiet, new Set(own.flatMap((o, k) => (o.length ? [k] : []))));
}
/** The moment or the stretch that the pointer is at on another chart. */
function mark(ctx: Ctx, { v: box, time }: Scene): void {
  if (hover.t !== null && !hover.span && hover.t >= time.from && hover.t <= time.to) {
    const a = time.at(hover.t), fx = 1 - box.bx;
    ctx.strokeStyle = "rgba(220,230,243,.6)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(box.x(fx, a), box.y(fx, 0, a)); ctx.lineTo(box.x(box.bx, a), box.y(box.bx, 0, a)); ctx.lineTo(box.x(box.bx, a), box.y(box.bx, 1, a)); ctx.stroke();
  }
  /* hundreds of requests in a row are one stretch, as far as one can see */
  const joined: [number, number][] = [], hair = 1 / (box.D * data.dpr), spans = hover.span?.spans ?? [];
  for (let i = 0; i < spans.length; i += 2) if (spans[i + 1]! >= time.from && spans[i]! <= time.to) { const a = time.at(spans[i]!), b = time.at(spans[i + 1]!), z = joined[joined.length - 1]; if (z && a - z[1] < hair) z[1] = Math.max(z[1], b); else joined.push([a, b]); }
  ctx.fillStyle = "rgba(201,214,232,.09)";
  for (const [a, b] of joined) for (const c of [[[0, 0, a], [1, 0, a], [1, 0, b], [0, 0, b]], [[box.bx, 0, a], [box.bx, 1, a], [box.bx, 1, b], [box.bx, 0, b]]] as const) { shape(ctx, box, c); ctx.fill(); }
}
interface Place { x: number; y: number; z: number }
/** The shadows of one that stands out: they glow. */
function spot(ctx: Ctx, box: View, { x, y, z }: Place, color: string, r: number): void {
  const dpr = data.dpr, c = dot(color, r, dpr, "glow");
  for (const on_ of y === y ? (["floor", "back", "side"] as const) : (["floor"] as const)) { box.lie(ctx, on_, dpr); putDot(ctx, c, on_ === "side" ? z * box.D : x * box.W, on_ === "floor" ? z * box.D : y * box.H, dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function stem(ctx: Ctx, box: View, { x, y, z }: Place, color: string): void { const dpr = data.dpr, top = box.y(x, y, z); ctx.fillStyle = color; ctx.fillRect(Math.round(box.x(x, z) * dpr) / dpr, top, 1 / dpr * Math.ceil(dpr / 2), box.y(x, 0, z) - top); }
/** What runs: from the request before it along its way to where it is now. */
function goes(ctx: Ctx, { v: box, time, x: X, y: Y, z: Z }: Scene, m: MapPoint, q: Now, clear: number): void {
  const dpr = data.dpr, { slot, last } = q, writes = q.y === q.y, begun = { x: Math.max(0, slot.ctx - slot.gen) / X, z: time.at(q.from) }, long = Math.hypot(q.sx - box.x(begun.x, begun.z), box.y(q.x, 0, q.z) - box.y(begun.x, 0, begun.z)), way = writes ? wayOf(q, Math.max(2, long / 7)) : [], path: Place[] = [];
  if (last >= 0) path.push({ x: m.ctx[last]! / X, y: speeds(m)[last]! / Y, z: Z[last]! });
  for (let i = 0; i < way.length; i += 3) path.push({ x: way[i]! / X, y: Math.min(1, way[i + 1]! / Y), z: time.at(way[i + 2]!) });
  path.push(q);
  const line = (list: Place[], up: boolean) => { ctx.beginPath(); list.forEach(({ x, y, z }, i) => { if (i) ctx.lineTo(box.x(x, z), box.y(x, up ? y : 0, z)); else ctx.moveTo(box.x(x, z), box.y(x, up ? y : 0, z)); }); ctx.stroke(); }, smaller = last >= 0 && slot.ctx < m.ctx[last]! * 0.6;
  ctx.strokeStyle = personColor(slot.who?.no ?? 0); ctx.lineJoin = "round";
  /* on the floor it goes on at once, in the air as soon as it writes. After a summary only the floor tells that it is the same conversation */
  ctx.globalAlpha = 0.5 * clear; ctx.lineWidth = 1.4;
  if (smaller) ctx.setLineDash([2, 4]);
  line(path, false);
  ctx.setLineDash([]);
  ctx.globalAlpha = 0.95 * clear; ctx.lineWidth = 1.7;
  if (writes) line(smaller ? path.slice(1) : path, true);
  ctx.globalAlpha = clear;
  spot(ctx, box, q, q.color, 7);
  if (writes) stem(ctx, box, q, alpha(q.color, 0.6));
  putDot(ctx, dot(q.color, 10, dpr, "glow"), q.sx, q.sy, dpr);
  putDot(ctx, dot("#ffffff", 4.6, dpr, "disc"), q.sx, q.sy, dpr);
  if (slot.slot !== slotNear) putDot(ctx, dot(q.color, 3.1, dpr, "disc"), q.sx, q.sy, dpr);
  ctx.globalAlpha = 1;
}
/** On which side of its point the name of somebody stands. It stays there until there has been no room for a second: a name that jumps to and fro cannot be read. */
const sides = new Map<Id, { k: number; since: number }>();
function nameNow(texts: Texts, { slot, sx, sy }: Now, more = ""): void {
  const who = slot.who!, id = who.id ?? slot.slot, now = performance.now(), was = sides.get(id), free = !was || (was.since > 0 && now - was.since > 1000), k = texts.name(who.name, sx, sy, personColor(who.no), 8, free ? [0, 2, 1, 3] : [was.k], more);
  if (sides.size > 60) sides.clear();
  if (k >= 0) sides.set(id, { k, since: 0 }); else if (was) was.since ||= now;
}
/** Who is who: what runs, and of what is drawn in full everyone where he was largest. A name that several have, such as that of the first agent of every chat, tells nothing. */
function names(ctx: Ctx, texts: Texts, s: Scene, m: MapPoint, quiet: boolean, own: Set<number>): void {
  /* no name lies on the point of somebody else */
  for (const q of nows) texts.keep(q.sx - 5, q.sy - 5, 10, 10);
  for (const q of nows) if (q.slot.who) { ctx.globalAlpha = quiet && !q.lit ? 0.35 : 1; nameNow(texts, q); }
  const ends = s.full.map((list, k) => ({ k, p: m.talks[k]!, n: list.length, i: list.reduce((a, i) => (a < 0 || m.ctx[i]! >= m.ctx[a]! ? i : a), -1) })).filter((e) => e.p.id !== null && e.p.name && e.n > 1), alike = (name: string) => ends.filter((e) => e.p.name === name).length > 1;
  for (const { k, p, i } of ends.filter((e) => !alike(e.p.name) && !nows.some((q) => q.slot.who?.id === e.p.id)).sort((a, b) => b.n - a.n).slice(0, 7)) { ctx.globalAlpha = quiet && !own.has(k) ? 0.35 : 1; texts.name(p.name, s.sx[i]!, s.sy[i]!, personColor(p.no), 6); }
  /* what the lines on the wall behind stand for, at the end that no ridge hides */
  ctx.globalAlpha = quiet ? 0.35 : 1;
  const { v: box } = s, usual = m.usual[mode], start = s.old > 0 && usual.past.length > 0;
  if (Math.abs(box.xx) > 90) usual.many.forEach((line, k) => { if (line.length) { const [a, b] = (start ? line : line.slice(-2)) as [number, number]; texts.name(AT_ONCE[k]!, box.x(a / s.x, box.bz), box.y(a / s.x, b / s.y, box.bz), k ? MANY[k]! : DIM, 3, start ? [box.xx > 0 ? 1 : 0] : [0, 2, 3, 1]); } });
  ctx.globalAlpha = 1;
}

/* ── the two surfaces ── */
const data: Sheet = new Sheet(host, (ctx, w, height) => {
  const m = state.frame?.map;
  if (!m) return;
  ctx.font = "10.5px " + FONT;
  if (cam.on) deep(ctx, w, height, m); else flat(ctx, w, height, m);
}), over: Sheet = new Sheet(host, (ctx, w, height) => {
  const m = state.frame?.map;
  if (!m) return;
  if (cam.on) deepOver(ctx, w, height, m); else flatOver(ctx, w, height, m);
});
const above = onTop(() => over);
function redraw(): void { data.later(); above(); }
/** Somebody points at something, here or elsewhere: the rest steps back. */
function light(): void {
  const m = state.frame?.map, dark = !!m && (slotNear !== null || lit(m).length > 0 || (linked.times.size > 0 && running(m).some((r) => linked.times.has(r.from))));
  if (dark !== faint) { faint = dark; redraw(); } else above();
}

/* ── who is who ── */
/** In three sides the colours are those of the persons, and the key says how fast each of them is right now: there it stands still and can be read. */
interface Member { no: number; name: string; ids: Id[]; now: string }
function members(m: MapPoint): Member[] {
  const all = new Map<number, Member & { names: Set<string> }>(), add = (id: Id | null, name: string, no: number) => { let p = all.get(no); if (!p) all.set(no, p = { no, name: "", ids: [], now: "", names: new Set() }); p.names.add(name); if (id !== null && !p.ids.includes(id)) p.ids.push(id); return p; };
  for (const p of m.talks) if (p.name) add(p.id, p.name, p.no);
  for (const { slot, v } of running(m)) if (slot.who) { const p = add(slot.who.id, slot.who.name, slot.who.no), text = slot.state === "gen" ? (v === v ? fmtRate(v) : "…") : slot.state === "hold" ? "paused" : slot.share === null ? "reads" : Math.round(slot.share * 100) + "%"; p.now += (p.now && ", ") + text; }
  /* first the chat, then its agents, then all others. Who has got a name of his own keeps it, if it is the only one with this colour */
  const order = (no: number) => (no >= 0 ? no : 1000 - no);
  return [...all.values()].sort((a, b) => order(a.no) - order(b.no)).map(({ no, names, ids, now }) => ({ no, ids, now, name: names.size === 1 ? [...names][0]! : no > 0 ? "Agent " + no : no ? "Agents" : "Main chats" }));
}
/** Those in the key, in their order there, and which of them the pointer is at. */
let shownThere: Member[] = [], named: number | null = null, keyWide = 0;
const swatch = (color: string): HTMLElement => h("i", { style: `background:${color}` });
/** Flat the colours tell how many ran at once. In three sides it stands in the corner of the picture, which is always free. */
function legend(): void {
  const m = state.frame?.map, list = cam.on && m ? members(m) : [], sign = cam.on ? JSON.stringify([list.map((p) => [p.no, p.name, p.ids]), view.only]) : "flat";
  if (key.dataset["for"] !== sign) {
    key.dataset["for"] = sign;
    key.dataset["fits"] = "";
    key.classList.remove("tight");
    if (cam.on) host.append(key); else title.after(key);
    setTitle(key, cam.on ? "" : "How many requests ran at once, and the usual speed of each group");
    key.replaceChildren(...(cam.on ? list.map(nameTag) : [...MANY.map((c, i) => h("span", null, swatch(c), AT_ONCE[i])), "at once"]));
  }
  shownThere = list;
  list.forEach((p, i) => setText(key.children[i]!.lastElementChild!, p.now));
}
/** How wide it is, and whether its names have to be shorter. Asked right before something is drawn: by then everything on the page has been written, and the browser lays it out once. */
function measure(): void {
  /* who has just begun or ended has a figure more or less: only then the browser has to measure it */
  const fits = cam.on + shownThere.map((p) => (p.now ? 1 : 0)).join(""), room = String(Math.round(data.w * data.zoom));
  if (key.dataset["fits"] === fits && key.dataset["room"] === room) return;
  key.dataset["fits"] = fits;
  /* once short it stays short, until there is another width for it: the names shall not come and go with the figures */
  if (key.dataset["room"] !== room) { key.dataset["room"] = room; key.classList.remove("tight"); }
  if (cam.on && key.scrollHeight > 24) key.classList.add("tight");
  keyWide = cam.on ? key.offsetWidth / data.zoom : 0;
}
const known = (p: Member): number[] => p.ids.filter((id): id is number => typeof id === "number");
/** A click lists only his requests: of those that run the one, else the newest. */
function nameTag(p: Member, i: number, list: Member[]): HTMLElement {
  const ids = known(p), one = view.only !== null;
  /* small requests, and one that is new, belong to no conversation: there is nothing to list */
  return h("button", { class: "link", "aria-pressed": String(one), disabled: !ids.length, title: ids.length ? (one ? "Click to show all requests again" : "Click to list only its requests") : null,
    onclick: () => { const run = state.live?.slots.find((s) => s.who && ids.includes(s.who.id as number))?.who?.id, id = view.only ?? run ?? ids[ids.length - 1]; if (id !== undefined) only(id); } },
    swatch(personColor(p.no)), p.no > 1 && (list[i - 1]?.no ?? 0) > 0 && p.name === "Agent " + p.no ? [h("span", { class: "again" }, "Agent "), String(p.no)] : p.name, h("b"));
}

/* ── the pointer ── */
function at(x: number, y: number): void {
  /* what is seen: a new map may have come that is not drawn yet */
  const m = cam.on && scene ? scene.m : state.frame?.map;
  if (!m) return;
  const v = speeds(m), n = v.length;
  let best = -1, d = cam.on ? 16 * 16 : 14 * 14, slot: number | null = null;
  const look = (i: number, a: number, b: number) => { const q = (a - x) ** 2 + (b - y) ** 2; if (q < d) { d = q; best = i; slot = null; } };
  if (!cam.on) for (let i = 0; i < n; i++) { if (v[i] === v[i]) look(i, px(m.ctx[i]!), py(v[i]!)); }
  else if (scene) for (let i = 0; i < n; i++) if (v[i] === v[i]) look(i, scene.sx[i]!, scene.sy[i]!);
  /* what runs is larger, and drawn on top of the others */
  for (const q of nows) { const dist = (q.sx - x) ** 2 + (q.sy - y) ** 2 - 25; if (dist < d) { d = dist; best = -1; slot = q.slot.slot; } }
  /* its shadows are it too, if nothing stands before them */
  if (cam.on && scene && best < 0 && slot === null) { const s = scene, { v: box } = s; d = 9 * 9; for (let i = 0; i < n; i++) if (v[i] === v[i]) { const a = m.ctx[i]! / s.x, b = v[i]! / s.y, c = s.z[i]!; look(i, box.x(a, box.bz), box.y(a, b, box.bz)); look(i, box.x(box.bx, c), box.y(box.bx, b, c)); look(i, box.x(a, c), box.y(a, 0, c)); } }
  point(best < 0 ? null : m.t[best]!, slot);
}
function point(t: number | null, slot: number | null): void {
  if (t === near && slot === slotNear) return;
  const id = slot === null ? null : state.live?.slots.find((s) => s.slot === slot)?.who?.id;
  /* of one that runs all that its conversation has done so far: nothing else is known of it yet */
  pointAt(t !== null ? { t } : typeof id === "number" ? { ids: [id] } : null);
  near = t; slotNear = slot;
  host.style.cursor = t !== null ? "pointer" : "";
  light();
}
const beside = (n: number): string => (n > 1 ? n + " at once" : "alone");
function tell(): void {
  const m = state.frame?.map, i = m && near !== null ? indexOf(m, near) : -1, q = slotNear !== null ? nows.find((n) => n.slot.slot === slotNear) : undefined;
  if (!pointer || !m || (i < 0 && !q)) { hideTip(); return; }
  const p = q ? null : m.talks[m.talk[i]!], s = q?.slot, all = state.live?.slots.length ?? 1, name = p ? p.name : s!.who?.name ?? "Slot " + s!.slot;
  /* in three sides speed, context and moment stand at the edges of the box: the note tells the rest, and stands above it instead of on it */
  if (cam.on) { showTip(pointer.x, pointer.top + 14, s ? tipLines(name + ", running now", [], `${s.state === "gen" ? short(s.gen) + " tokens written" : s.state === "hold" ? "paused, the context is full" : s.share === null ? "reads its prompt" : `has read ${Math.round(s.share * 100)}% of its prompt`}, ${beside(all)}`) : tipLines(`${name || "Request"}, ${beside(m.par[i]!)}`, [], "Click for details"), true); return; }
  const lines: TipLine[] = s ? [{ color: q.color, name: "writes", value: fmtRate(q.v), more: unit() }, { name: "context", value: short(s.ctx) }, { name: "written", value: short(s.gen) }, { name: "at once", value: all > 1 ? String(all) : "alone" }]
    : [{ color: MANY[level(m.par[i]!)]!, name: mode === "steps" ? "steps" : "speed", value: fmtRate(speeds(m)[i]!), more: mode === "steps" ? "per second" : "tok/s" }, { name: "context", value: short(m.ctx[i]!) }, { name: "at once", value: m.par[i]! > 1 ? String(m.par[i]) : "alone" }];
  showTip(pointer.x, pointer.y, tipLines(s ? name + ", running now" : name ? `${name}, ${when(m.t[i]!)}` : when(m.t[i]!), lines, s ? "" : "Click for details"));
}
const leave = (): void => { pointer = null; point(null, null); hideTip(); };
handle(host, cam, () => !effects.on, {
  point: (x, y, e) => { pointer = { x: e.clientX, y: e.clientY, on: [x, y], top: e.clientY - y * data.zoom }; at(x, y); tell(); },
  leave,
  click: (x, y, e) => { at(x, y); const t = near; return t === null ? null : () => { pointer = null; hideTip(); void inspect(t, { x: e.clientX, y: e.clientY }); }; },
});
/* The names in the key lie over the chart, but are none of its points: pointed at they bring out all that this one did. The chart
 * listens and not every name: they are made anew when somebody comes or goes, and one that is gone never hears that the pointer has left */
host.addEventListener("pointerover", (e) => {
  const p = cam.on ? shownThere[[...key.children].indexOf((e.target as Element).closest(".key > button")!)] : undefined;
  if ((p?.no ?? null) === named) return;
  named = p?.no ?? null;
  if (!p) { pointAt(null); return; }
  pointer = null; near = slotNear = null;
  hideTip();
  const ids = known(p);
  pointAt(ids.length ? { ids } : null);
});
host.addEventListener("pointerleave", () => { if (named !== null) { named = null; pointAt(null); } });
for (const type of ["pointermove", "pointerdown", "pointerup", "dblclick"] as const) key.addEventListener(type, (e) => { if (cam.on) e.stopPropagation(); });

/* ── what is new ── */
let shown = "", chosen = "", drawnAt = 0, wait = 0;
/** Which requests there are and whose, and by how much time has moved on: less than half a pixel is not worth a picture. */
function sign(): string {
  const f = state.frame!, { t, talks } = f.map;
  return [f.view, view.only, t.length, t[0], t[t.length - 1], ...(cam.on ? [talks.map((p) => p.name + p.no).join(), f.live && (stirs || scene?.time.whole) ? Math.floor(f.to / Math.max(1, scene?.grain ?? 1)) : 0] : [])].join();
}
/** What runs moves on with every look at the server, five times a second at most and only if one sees it. */
function follow(): void {
  const now = performance.now(), l = state.live, m = state.frame?.map;
  if (!data.near || wait || !l || !m) return;
  if (now - drawnAt < 195) { wait = window.setTimeout(() => { wait = 0; follow(); }, 200 - (now - drawnAt)); return; }
  drawnAt = now;
  const all = running(m), top = Math.max(0, ...all.map((r) => r.v || 0)), [x, y] = cam.on ? [scene?.x ?? 0, scene?.y ?? 0] : [xTop, yTop], was = peak.v;
  if (cam.on) legend();
  if (top > y) { peak.since ||= now; if (now - peak.since > 1500) peak.v = top; } else peak.since = 0;
  if (top > peak.v * 0.9) peak.at = now; else if (now - peak.at > 15_000) peak.v = 0;
  /* it has begun or is over, or the scale fits no longer */
  if (stirring(all) !== stirs || all.some((r) => goal(r.slot) > x) || peak.v !== was) redraw(); else if (all.length || nows.length) above();
  /* its figures go on while one looks at them */
  if (slotNear !== null) tell();
}
export function buildLandscape(): HTMLElement {
  const turned = () => { setAttr(tilt, "aria-pressed", String(cam.on)); host.classList.toggle("turnable", cam.on); }, tilt = h("button", { class: "ghost", title: "With time as the third side: every conversation is a line that comes nearer as it goes on, and what runs moves at its end. Drag to turn it, double-click to turn it back", onclick: () => { cam.toggle(!effects.on); remember(KEY_3D, cam.on ? "on" : "off"); turned(); leave(); legend(); redraw(); } }, icon("cube", 14), "3D");
  const choose = (["tps", "steps"] as const).map((k) => h("button", { "aria-pressed": String(mode === k), title: "tok/s jumps around with the text; steps per second show the speed of the machine alone", onclick: () => { mode = k; peak.v = 0; remember(KEY, k); choose.forEach((b, i) => setAttr(b, "aria-pressed", String(i === (k === "steps" ? 1 : 0)))); light(); redraw(); } }, k === "tps" ? "tok/s" : "Steps/s"));
  cam.on = recall(KEY_3D) !== "off";
  on.frame.on(() => {
    legend();
    const now = sign(), { view: choice } = state.frame!;
    if (now !== shown) { shown = now; redraw(); }
    /* in another stretch of time something else lies under the pointer */
    if (choice !== chosen) { chosen = choice; afterDraw(() => { if (pointer) { at(...pointer.on); tell(); } }); }
  });
  on.live.on(follow);
  linked.changed.on(light);
  /* the stage puts away every note that is not its own as soon as the engine has answered */
  on.hover.on(() => { if (cam.on) above(); if (pointer && (near !== null || slotNear !== null)) tell(); });
  turned();
  legend();
  return h("section", { class: "card landscape" }, h("header", null, title, key, h("div", { class: "segmented" }, choose), tilt), host);
}
