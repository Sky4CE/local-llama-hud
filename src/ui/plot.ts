/* One line, or dots, or columns over time: the small charts beside the sensors and the large one. */
import { clamp } from "../shared/base.ts";
import { between, duration, fromTo, percent, stretchAround, when, whole, withUnit } from "../shared/format.ts";
import { wholeOf, type Curve, type Facts, type SpanFacts } from "../shared/protocol.ts";
import { area, label, Sheet, stretch, trace } from "./canvas.ts";
import { linked } from "./link.ts";
import { clearRange, eventAt, hover, LEAST_SPAN, on, pins, setHover, setRange, state, togglePin, turned } from "./state.ts";
import { alpha, FONT, HEAT, heatColor, LEVEL, LINE, MUTE, PANEL, TEXT, USES } from "./theme.ts";
import { axisText, roundUp, timeTicks, valueTicks } from "./ticks.ts";
import { hideTip, showTip, tipLines, type TipLine } from "./tip.ts";
import { valueAt } from "./values.ts";

export interface PlotData { curve: Curve; from: number; to: number; facts: Facts | null; kind?: "line" | "dots" | "columns" | "stems" | "parts"; step?: number; /** Of columns: how many requests each stands for. */ count?: ArrayLike<number>; /** What a column is made of, from the bottom up: writing, reading, paused, tools. The last one goes up to `end`. */ parts?: readonly ArrayLike<number>[]; end?: number }
export interface Look { color: string; heat?: readonly number[] | null; domain?: readonly [number, number] | null; unit?: string; digits?: number; what: string; /** It counts something: no halves on its scale. */ count?: boolean; /** What a column of it is made of, if not of requests. */ each?: string; /** Where its line is torn there was nothing. */ gaps?: boolean }
const live = new Set<Plot>();
const boards = new Set<Board>();
let shaded = false;
on.hover.on(() => { const shade = !!hover.span || shaded; shaded = !!hover.span; for (const p of live) p.touch(shade); for (const b of boards) b.track(shade); });
on.pins.on(() => { for (const p of live) p.sheet.later(); });

/** Several charts on one surface: every canvas of its own costs the browser something with every picture. */
export class Board {
  readonly sheet: Sheet;
  private readonly plots: Plot[] = [];
  /** A line for every chart; the many rows of the strips share one from top to bottom. */
  private lines = new Map<string, HTMLElement>();
  private placed = "";
  private readonly key = (p: Plot): string => p.box.x + "/" + p.box.w + (this.plots.length > 8 ? "" : "/" + p.box.y);
  constructor(private readonly host: HTMLElement) {
    host.classList.add("board");
    boards.add(this);
    this.sheet = new Sheet(host, (ctx, w, h) => {
      this.place(w + "/" + h);
      for (const p of this.plots) if (p.box.w > 0) { ctx.save(); ctx.translate(p.box.x, p.box.y); p.draw(); ctx.restore(); }
      /* the same moment lies elsewhere in every new picture */
      this.track(false);
    }, "shared");
  }
  add(p: Plot): void { this.plots.push(p); }
  track(shade: boolean): void {
    if (shade) this.sheet.later();
    for (const [key, line] of this.lines) { const p = this.plots.find((q) => q.box.w > 0 && this.key(q) === key), x = hover.t === null || !p ? null : p.xOf(hover.t); line.hidden = x === null; if (x !== null) line.style.transform = `translateX(${Math.round(p!.box.x + x)}px)`; }
  }
  /** Rows have come or gone. */
  moved(): void { this.placed = ""; this.sheet.later(); }
  private place(size: string): void {
    if (this.placed === size) return;
    this.placed = size;
    const home = this.host.getBoundingClientRect();
    for (const p of this.plots) { const r = p.host.getBoundingClientRect(); p.box = { x: r.left - home.left, y: r.top - home.top, w: r.width, h: r.height }; }
    const keys = new Map(this.plots.filter((p) => p.box.w > 0).map((p) => [this.key(p), p] as const));
    for (const [k, n] of this.lines) if (!keys.has(k)) { n.remove(); this.lines.delete(k); }
    for (const [k, p] of keys) if (!this.lines.has(k)) { const n = document.createElement("i"); n.className = "cross"; n.hidden = true; if (this.plots.length <= 8) Object.assign(n.style, { top: p.box.y + "px", bottom: "auto", height: p.box.h + "px" }); this.host.append(n); this.lines.set(k, n); }
  }
}
export class Plot {
  readonly sheet: Sheet;
  /** Where it lies on its surface. */
  box = { x: 0, y: 0, w: 0, h: 0 };
  private data: PlotData | null = null;
  private fill: Path2D | null = null;
  private stroke: Path2D | null = null;
  private band: Path2D | null = null;
  private made = "";
  private lo = 0;
  private hi = 1;
  private sweep: [number, number] | null = null;
  private drag: { x: number; from: number } | null = null;
  /** Where the pointer rests on it, and the moment that was there last: with the next picture it is another one. */
  private rest: { x: number; t: number; clientX: number; clientY: number } | null = null;
  private marked = false;
  /** Its place may outlive it: what it listens to there ends with it. */
  private readonly gone = new AbortController();
  /** The value under the crosshair, for the text beside the chart. */
  onHover: ((v: number | null, t: number | null) => void) | null = null;
  /** What it says of a stretch that a row of a table points at. */
  over: ((s: SpanFacts) => string) | null = null;
  constructor(readonly host: HTMLElement, public look: Look, private readonly axes = false, private readonly board: Board | null = null) {
    this.sheet = board?.sheet ?? new Sheet(host, (_ctx, w, h) => { this.box = { x: 0, y: 0, w, h }; this.draw(); });
    board?.add(this);
    host.classList.add("plot");
    this.listen();
    live.add(this);
  }
  remove(): void { this.gone.abort(); live.delete(this); this.sheet.remove(); if (hover.by === this) { setHover(null); hideTip(); } }
  set(data: PlotData | null): void {
    if (!data && !this.data) return;
    this.data = data;
    this.made = "";
    this.sheet.later();
    if (data && this.rest) this.point();
    if (this.onHover && (hover.t !== null || hover.span)) this.tellHover();
  }
  /** The pointer has moved, here or on another chart. */
  touch(shade: boolean): void {
    /* another moment was chosen, with the keys or somewhere else, or none after Esc: the pointer has to move before it counts again */
    if (this.rest && (hover.by !== this || hover.t !== this.rest.t)) this.rest = null;
    const mark = hover.t !== null || !!hover.span;
    if (!mark && !this.marked) return;
    this.marked = mark;
    if (!this.board || shade) this.sheet.later();
    this.tellHover();
  }
  /** Where a moment lies on it, or null if it does not. */
  xOf(t: number): number | null { const d = this.data; return d && t >= d.from && t <= d.to ? this.x(t - d.from) : null; }
  private tellHover(): void { this.onHover?.(hover.t !== null ? this.valueNear(hover.t, hover.by instanceof Plot && (hover.by === this || (!!this.board && hover.by.board === this.board))) : null, hover.t); }
  /** `here` = the pointer is on this chart or on one beside it: what is a few pixels beside it counts too. */
  valueNear(t: number, here = true): number | null {
    const d = this.data;
    if (!d) return null;
    const px = (d.to - d.from) / Math.max(1, this.right - this.left), at = t - d.from;
    if (at < -px || at > d.to - d.from + px * 2) return null;
    if (d.kind && d.kind !== "line") { const i = this.nearest(t, here); return i < 0 ? null : d.curve.v[i]!; }
    /* a reading of a sensor counts until the next one comes; where nothing was written there is no speed */
    return valueAt(d.curve, at, this.look.gaps ? px : px * 6 + 1500);
  }
  /** Of a column that is made of several: each of them, or null. */
  partsNear(t: number): number[] | null { const d = this.data, i = d?.parts && t >= d.from && t <= d.to ? this.nearest(t) : -1; return i < 0 ? null : d!.parts!.map((p) => p[i]!); }
  /** Whether a value belongs to a request that is lit up. Over many hours the moments in a curve are only good to some ms. */
  private lights(): (t: number) => boolean {
    /* the moments of a curve were rounded in the same way: over days a Float32 is off by a tenth of a second */
    const { from } = this.data!, own = new Set([...linked.times].map((q) => Math.fround(q - from)));
    return (t) => own.has(t);
  }
  /** Of single values: the one closest to a moment, or -1. For the pointer on another chart it is the request that ran at that
   * moment, wherever it ended, or the column that the moment lies in: twelve pixels of a small chart can be hours. */
  private nearest(t: number, here = true): number {
    const d = this.data!, at = t - d.from, px = (d.to - d.from) / Math.max(1, this.right - this.left), lit = !here && !d.step && linked.times.size ? this.lights() : null;
    let best = -1, near = lit ? Infinity : Math.max(px * (here ? 12 : 2), (d.step ?? 0) / 2);
    for (let i = 0; i < d.curve.t.length; i++) {
      const q = Math.abs(d.curve.t[i]! - at);
      if (q >= near || (lit && !lit(d.curve.t[i]!))) continue;
      if (!here && d.step) { const [a, b] = this.stretchOf(i); if (t < a || t > b) continue; }
      near = q; best = i;
    }
    return best;
  }
  /** What a column stands for: from full hours of the local time, as the engine cuts them, but no further than the chart goes, or than there is anything. */
  private stretchOf(i: number): [number, number] {
    const d = this.data!, [a, b] = stretchAround(d.from + d.curve.t[i]!, d.step!);
    return [Math.max(d.from, a), Math.min(d.end === undefined ? d.to : d.from + d.end, b)];
  }
  /** Its left edge and its width: in the middle of what it stands for and a hair apart from the next one, narrower at the ends of the chart. */
  private barOf(i: number, most: number): [number, number] {
    const d = this.data!, [a, b] = d.step ? this.stretchOf(i) : [d.from + d.curve.t[i]!, d.from + d.curve.t[i]!], p = this.x(a - d.from), full = this.x(b - d.from) - p, wide = Math.max(1.25, Math.min(most, full - (full > 7 ? 2 : full > 3 ? 1 : 0.5)));
    return [p + (full - wide) / 2, wide];
  }
  /** The moment of the next single value; on a line a few pixels further. */
  next(t: number | null, by: number): number | null {
    const d = this.data;
    if (!d || !d.curve.t.length) return null;
    if (!d.kind || d.kind === "line") return clamp((t ?? d.to) + by * (d.to - d.from) / Math.max(60, this.right - this.left) * 6, d.from, d.to);
    const own = d.curve.t, n = own.length, i = t === null ? (by < 0 ? n : -1) : this.nearest(t);
    /* between two of them, far from both: the one on that side */
    if (i < 0 && t !== null) { const at = t - d.from, k = by > 0 ? own.findIndex((q) => q > at) : own.findLastIndex((q) => q < at); return k < 0 ? t : d.from + own[k]!; }
    return d.from + own[clamp(i + by, 0, n - 1)]!;
  }
  private get left(): number { return this.axes ? 48 : 0; }
  private get right(): number { return this.box.w - (this.axes ? 10 : 0); }
  private get top(): number { return this.axes ? 10 : 3; }
  private get bottom(): number { return this.box.h - (this.axes ? 22 : 1); }
  private x(t: number): number { const d = this.data!; return this.left + t / Math.max(1, d.to - d.from) * (this.right - this.left); }
  private y(v: number): number { return this.bottom - (clamp(v, this.lo, this.hi) - this.lo) / (this.hi - this.lo) * (this.bottom - this.top); }
  private timeAt(px: number): number { const d = this.data!; return d.from + (px - this.left) / Math.max(1, this.right - this.left) * (d.to - d.from); }

  /** Paths are made once for every picture; what only the pointer changes is drawn over them. */
  private make(): void {
    const d = this.data!, { w, h } = this.box, key = w + "/" + h;
    if (this.made === key) return;
    this.made = key;
    const { v, hi: up = v, lo: down = v } = d.curve;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < v.length; i++) { if (up[i]! > hi) hi = up[i]!; if (down[i]! < lo) lo = down[i]!; }
    const dom = this.look.domain;
    if (dom) { this.lo = Math.min(dom[0], lo); this.hi = Math.max(dom[1], hi); }
    else if (hi <= 0) { this.lo = 0; this.hi = 1; }
    else {
      /* values far above zero that hardly change: their changes would be a flat line */
      const flat = !this.axes || d.kind === "columns" || d.kind === "parts" ? false : lo > hi * 0.75;
      this.lo = flat ? Math.max(0, lo - (hi - lo) * 0.4 - hi * 0.01) : 0;
      this.hi = this.axes ? roundUp(hi * 1.02) : hi * 1.06;
      if (flat) this.hi = hi + (hi - this.lo) * 0.12;
      if (d.kind === "parts") this.hi = Math.min(100, this.hi);
    }
    if (!(this.hi > this.lo)) this.hi = this.lo + 1;
    const x = (t: number) => this.x(t), y = (q: number) => this.y(q);
    this.stroke = new Path2D(); this.fill = new Path2D(); this.band = null;
    if (d.kind && d.kind !== "line") return;
    trace(this.stroke as unknown as CanvasRenderingContext2D, d.curve, x, y);
    area(this.fill as unknown as CanvasRenderingContext2D, d.curve, x, y, this.bottom);
    if (d.curve.hi && d.curve.lo) { this.band = new Path2D(); area(this.band as unknown as CanvasRenderingContext2D, { t: d.curve.t, v: d.curve.hi }, x, y, { t: d.curve.t, v: d.curve.lo }); }
  }
  /** Yellow, orange and red where a reading is too high: the colour belongs to the height, not to the line. */
  private ink(a: number): string | CanvasGradient {
    const { heat, color } = this.look, c = (hex: string) => (a < 1 ? alpha(hex, a) : hex);
    if (!heat || this.hi <= heat[0]!) return c(color);
    const g = this.sheet.ctx.createLinearGradient(0, this.bottom, 0, this.top), at = (v: number) => clamp((v - this.lo) / (this.hi - this.lo), 0, 1);
    let was = color;
    g.addColorStop(0, c(color));
    heat.forEach((v, i) => { const p = at(v); g.addColorStop(p, c(was)); g.addColorStop(p, c(HEAT[i]!)); was = HEAT[i]!; });
    g.addColorStop(1, c(was));
    return g;
  }
  draw(): void {
    const d = this.data, { ctx } = this.sheet, { h } = this.box;
    if (!d) return;
    this.make();
    const { left, right, top, bottom } = this, none = !d.curve.t.length;
    if (this.axes) {
      ctx.font = "11px " + FONT;
      ctx.textAlign = "right";
      if (!none) for (const v of valueTicks(this.lo, this.hi, Math.max(3, Math.round((bottom - top) / 60)))) if (!this.look.count || Number.isInteger(v)) { const y = Math.round(this.y(v)); ctx.fillStyle = LINE; ctx.fillRect(left, y, right - left, 1); ctx.fillStyle = MUTE; label(ctx, axisText(v) + (this.look.unit === "%" ? "%" : ""), left - 8, y, 11.5); }
      ctx.textAlign = "center";
      for (const t of timeTicks(d.from, d.to, Math.max(2, (right - left) / 100))) { const x = this.x(t.t - d.from); ctx.fillStyle = MUTE; const half = ctx.measureText(t.text).width / 2; if (x > left + half - 30 && x < right - half + 8) label(ctx, t.text, x, h - 9, 11.5); }
      if (none) { ctx.fillStyle = MUTE; label(ctx, "nothing in this period", (left + right) / 2, h * 0.46); }
    }
    if (d.kind === "stems") {
      const { t, v } = d.curve, r = this.axes ? 3 : t.length > 24 ? 1.6 : 2, lights = this.lights();
      for (let i = 0; i < t.length; i++) {
        const x = this.x(t[i]!), y = Math.max(top + r, this.y(v[i]!)), lit = lights(t[i]!);
        ctx.fillStyle = lit ? TEXT : alpha(this.look.color, 0.55);
        ctx.fillRect(x - 0.5, y, 1, bottom - y);
        ctx.fillStyle = lit ? TEXT : this.look.color;
        ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      }
    } else if (d.kind === "dots") {
      const { t, v } = d.curve, r = t.length > 200 ? 2 : 3, lights = this.lights();
      for (let i = 0; i < t.length; i++) { const lit = lights(t[i]!); ctx.fillStyle = lit ? TEXT : this.look.color; ctx.beginPath(); ctx.arc(this.x(t[i]!), this.y(v[i]!), lit ? r + 1 : r, 0, 7); ctx.fill(); }
    } else if (d.kind === "parts") {
      for (let i = 0; i < d.curve.t.length; i++) {
        const [x, wide] = this.barOf(i, this.axes ? 40 : 26);
        for (let k = 0, sum = 0; k < d.parts!.length; k++) { const v = d.parts![k]![i]!; if (!(v > 0)) continue; const y = this.y(sum + v), base = this.y(sum); sum += v; ctx.fillStyle = alpha(USES[k]!.color, this.axes ? 0.78 : 0.95); ctx.fillRect(x, y, wide, Math.max(0.5, base - y)); }
      }
    } else if (d.kind === "columns") {
      const { v, hi, lo } = d.curve;
      for (let i = 0; i < v.length; i++) {
        const [x, wide] = this.barOf(i, 26), y = this.y(v[i]!);
        if (hi && lo) { ctx.fillStyle = alpha(this.look.color, 0.3); ctx.fillRect(x, this.y(hi[i]!), wide, Math.max(1, this.y(lo[i]!) - this.y(hi[i]!))); ctx.fillStyle = this.look.color; ctx.fillRect(x, y - 1, wide, 2); }
        else { ctx.fillStyle = this.look.color; ctx.beginPath(); ctx.roundRect(x, y, wide, Math.max(1, bottom - y), [Math.min(3, wide / 3), Math.min(3, wide / 3), 0, 0]); ctx.fill(); }
      }
    } else {
      /* it begins with the reading before and ends with the one after: in a narrow stretch both are far outside, on the scale or on the chart beside it */
      ctx.save();
      ctx.beginPath(); ctx.rect(left, 0, right - left, h); ctx.clip();
      if (this.band) { ctx.fillStyle = this.ink(0.26); ctx.fill(this.band); }
      ctx.fillStyle = this.ink(0.16);
      ctx.fill(this.fill!);
      ctx.strokeStyle = this.ink(1);
      ctx.lineWidth = this.axes ? 1.8 : 1.35;
      ctx.lineJoin = "round";
      ctx.stroke(this.stroke!);
      ctx.restore();
    }
    if (this.axes) {
      /* the average, as the figure above tells it; of sums it would say nothing */
      if (d.facts && !(d.kind === "columns" && !d.curve.hi)) { const y = Math.round(this.y(d.facts.avg)) + 0.5; ctx.strokeStyle = alpha(TEXT, 0.45); ctx.lineWidth = 1; ctx.setLineDash([4, 5]); ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke(); ctx.setLineDash([]); }
      for (const e of state.events?.events ?? []) if (e.t < d.to && e.end >= d.from) { const a = this.x(Math.max(d.from, e.t) - d.from), b = this.x(Math.min(d.to, Math.max(e.end, e.t)) - d.from); ctx.fillStyle = LEVEL[e.level]; ctx.fillRect(a, bottom, Math.max(3, b - a), 3); }
    }
    if (hover.span) { const s = hover.span, v = this.over?.(s) ?? null; ctx.font = (this.axes ? "11px " : "10px ") + FONT; stretch(ctx, { from: s.from, to: s.to, parts: s.spans, x: (t) => this.x(t - d.from), left, right, top: this.axes ? 0 : this.top - 2, bottom, text: v ?? "", size: this.axes ? 11 : 10 }); }
    for (const p of pins) if (p.t >= d.from && p.t <= d.to) {
      const x = Math.round(this.x(p.t - d.from));
      ctx.fillStyle = alpha(TEXT, 0.42);
      ctx.fillRect(x, 0, 1, bottom);
      if (this.axes) { ctx.fillStyle = TEXT; ctx.beginPath(); ctx.roundRect(x - 7, 0, 14, 13, 3); ctx.fill(); ctx.fillStyle = PANEL; ctx.textAlign = "center"; label(ctx, String(p.n), x, 6.5);
        const v = this.valueNear(p.t), s = v === null || d.parts ? "" : this.text(v), wide = ctx.measureText(s).width + 14, room = right - x > wide, free = (d_: number) => !pins.some((q) => q !== p && (q.t - p.t) * d_ > 0 && Math.abs(this.x(q.t - d.from) - x) < wide + 8);
        /* one beside the other they would cover each other: then it is told when the pointer is there */
        if (s && free(room ? 1 : -1)) { ctx.fillStyle = TEXT; ctx.textAlign = room ? "left" : "right"; label(ctx, s, x + (room ? 10 : -10), 6.5); } }
    }
    if (this.sweep) { const a = this.x(Math.min(...this.sweep) - d.from), b = this.x(Math.max(...this.sweep) - d.from); ctx.fillStyle = "rgba(120,170,255,.18)"; ctx.fillRect(a, 0, b - a, bottom); return; }
    if (this.board || hover.t === null || hover.t < d.from || hover.t > d.to) return;
    const x = this.x(hover.t - d.from), v = this.valueNear(hover.t);
    ctx.fillStyle = "rgba(200,215,235,.5)";
    ctx.fillRect(Math.round(x), 0, 1, bottom);
    if (v === null || d.parts) return;
    ctx.beginPath();
    ctx.arc(x, this.y(v), this.axes ? 4 : 2.5, 0, 7);
    ctx.fillStyle = heatColor(v, this.look.heat, this.look.color);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = PANEL;
    ctx.stroke();
  }
  /** What it says of a moment. Of a column that is made of parts the height says little: there it is the share of the model. */
  told(t: number): string {
    const parts = this.partsNear(t), v = parts ? null : this.valueNear(t);
    return parts ? percent(parts[0]! + parts[1]! + parts[2]!, parts[0]! + parts[1]! + parts[2]! + parts[3]!) + " model" : v === null || this.data?.parts ? "" : this.text(v);
  }
  pin(t: number): void { const d = this.data; if (d) togglePin(t, (d.to - d.from) / Math.max(1, this.right - this.left) * 6, this.look.what, this.told(t)); }
  /** What a column was used for, each with its share and how long that was. One of which only `ms` are in the picture tells no share: its height is that of the whole. */
  private uses(i: number, ms: number): TipLine[] {
    const d = this.data!, all = wholeOf(d.step!, ms), cut = all - ms > 1000;
    return USES.flatMap((u, k) => { const v = d.parts![k]![i]!, long = duration(v / 100 * all / 1000); return v > 0 ? [{ color: u.color, name: u.name, ...(cut ? { value: long } : { value: v < 0.05 ? "<0.1%" : withUnit(v, "%", v < 10 ? 1 : 0), more: long }) }] : []; });
  }
  text(v: number): string { return withUnit(v, this.look.unit ?? "", this.look.digits ?? (Math.abs(v) < 10 ? 1 : 0)); }

  /** What lies at the pointer, which may have moved or only the picture below it. */
  private point(): void {
    const p = this.rest!, t = p.t = this.timeAt(p.x);
    if (this.drag && (this.sweep || Math.abs(p.x - this.drag.x) > 4)) { this.sweep = [this.drag.from, t]; this.sheet.later(); }
    setHover(t, this);
    this.tell(p, t);
  }
  /** The moment and the value, beside the pointer. */
  private tell(e: { clientX: number; clientY: number }, t: number): void {
    const d = this.data!, c = d.curve;
    if (this.sweep) { const [a, b] = [Math.min(...this.sweep), Math.max(...this.sweep)]; showTip(e.clientX, e.clientY, tipLines(`${fromTo(a, b)}, ${duration((b - a) / 1000)}`, [], "Let go to look at this time")); return; }
    const v = this.valueNear(t), i = d.kind && d.kind !== "line" ? this.nearest(t) : -1, n = i >= 0 ? d.count?.[i] ?? 0 : 0, event = this.axes ? eventAt(t, (d.to - d.from) / Math.max(1, this.right - this.left) * 4) : "";
    if (v === null) { if (event) showTip(e.clientX, e.clientY, tipLines(when(t), [], event)); else hideTip(); return; }
    const [a, b] = i >= 0 && d.step ? this.stretchOf(i) : [0, 0];
    const hi = !c.hi ? null : i >= 0 ? c.hi[i]! : valueAt({ t: c.t, v: c.hi }, t - d.from), lo = !c.lo ? null : i >= 0 ? c.lo[i]! : valueAt({ t: c.t, v: c.lo }, t - d.from), wide = hi !== null && lo !== null && this.text(hi) !== this.text(lo);
    showTip(e.clientX, e.clientY, tipLines(b ? between(a, b) : when(i >= 0 ? d.from + c.t[i]! : t), d.parts ? this.uses(i, b - a) : [{ color: heatColor(v, this.look.heat, this.look.color), name: this.look.what, value: this.text(v) }, ...(wide ? [{ name: "from – to", value: `${this.text(lo)} – ${this.text(hi)}` }] : []), ...(n ? [{ name: this.look.each ?? "requests", value: whole(n) }] : [])], event));
  }

  /* A click pins a moment, or takes away the pin that is there; a drag zooms: the same on every chart. */
  private listen(): void {
    const { host } = this, { signal } = this.gone, at = (e: PointerEvent) => clamp(e.clientX - host.getBoundingClientRect().left, this.left, this.right);
    host.addEventListener("pointermove", (e) => {
      if (!this.data) return;
      if (this.drag && !e.buttons) { this.drag = null; this.sweep = null; this.sheet.later(); }
      this.rest = { x: at(e), t: 0, clientX: e.clientX, clientY: e.clientY };
      this.point();
    }, { signal });
    host.addEventListener("pointerleave", () => { if (!this.drag) { this.rest = null; setHover(null); hideTip(); } }, { signal });
    host.addEventListener("pointerdown", (e) => { if (!e.isPrimary) { this.drag = null; this.sweep = null; this.sheet.later(); return; } if (e.button || e.ctrlKey || !this.data) return; const x = at(e); this.drag = { x, from: this.timeAt(x) }; if (e.pointerType === "mouse") host.setPointerCapture(e.pointerId); }, { signal });
    const done = (e: PointerEvent, keep: boolean) => {
      const { drag, sweep } = this;
      this.drag = null; this.sweep = null;
      if (!drag || !this.data) return;
      if (!keep) { this.sheet.later(); return; }
      if (sweep) { const [a, b] = [Math.min(...sweep), Math.max(...sweep)]; if (b - a >= LEAST_SPAN) setRange(a, b); hideTip(); this.sheet.later(); return; }
      this.pin(this.timeAt(at(e)));
    };
    host.addEventListener("pointerup", (e) => done(e, true), { signal });
    host.addEventListener("pointercancel", (e) => done(e, false), { signal });
    host.addEventListener("dblclick", clearRange, { signal });
    /* over the small ones the wheel moves the page */
    if (this.axes) host.addEventListener("wheel", (e) => { if (this.data) turned(e, (e.clientX - host.getBoundingClientRect().left - this.left) / Math.max(1, this.right - this.left), this.right - this.left, true); }, { signal, passive: false });
  }
}
