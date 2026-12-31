/* Surfaces to draw on. All of them are drawn together, once per frame at most, only those that have something
 * new and only near the window. Sizes come from the browser: asking for them would lay out the page. */
import { h } from "./dom.ts";
import type { Trace } from "./values.ts";

export type Ctx = CanvasRenderingContext2D;
const due = new Set<Sheet>(), then = new Set<() => void>();
let asked = 0;
/** One that fails is told in the console, and all others are drawn all the same. */
const safely = (f: () => void): void => { try { f(); } catch (e) { reportError(e); } };
/** Draws what is due, inside the picture of the screen that is being made. */
export function drawAll(): void {
  if (asked) cancelAnimationFrame(asked);
  asked = 0;
  const list = [...due], after = [...then];
  due.clear();
  then.clear();
  for (const s of list) safely(() => s.now());
  for (const f of after) safely(f);
}
/** Something that has to wait until the sheets are drawn. Asked for twice it is done once. */
export function afterDraw(f: () => void): void { then.add(f); asked ||= requestAnimationFrame(drawAll); }
const byNode = new WeakMap<Element, Sheet>();
const sizes = new ResizeObserver((entries) => {
  for (const e of entries) {
    const s = byNode.get(e.target);
    if (!s) continue;
    const exact = e.devicePixelContentBoxSize?.[0], box = e.contentRect, dpr = window.devicePixelRatio || 1;
    /* the exact number is of the real screen: the device mode of the developer tools pretends another one */
    const w = box.width * dpr, height = box.height * dpr, right = exact && Math.abs(exact.inlineSize - w) < 2 && Math.abs(exact.blockSize - height) < 2;
    s.size(box.width, box.height, right ? exact.inlineSize : Math.round(w), right ? exact.blockSize : Math.round(height));
  }
});
const near = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const s = byNode.get(e.target);
    if (!s) continue;
    s.near = e.isIntersecting;
    if (s.near && s.missed) s.later();
  }
}, { rootMargin: "240px" });

export class Sheet {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: Ctx;
  /** In CSS pixels; `dpr` of them make a device pixel. Where it is drawn larger they are larger too, by `zoom`. */
  w = 0; h = 0; dpr = 1; zoom = 1;
  /** With much room letters, lines and points become larger as well, by half as much as the chart. */
  grows = false;
  near = true; missed = false;
  private readonly paint: (ctx: Ctx, w: number, h: number) => void;
  constructor(host: Element, paint: (ctx: Ctx, w: number, h: number) => void, name = "") {
    this.canvas = h("canvas", { class: name });
    this.ctx = this.canvas.getContext("2d")!;
    this.paint = paint;
    host.append(this.canvas);
    byNode.set(this.canvas, this);
    try { sizes.observe(this.canvas, { box: "device-pixel-content-box" }); } catch { sizes.observe(this.canvas); }
    near.observe(this.canvas);
  }
  size(w: number, height: number, dw: number, dh: number): void {
    if (!dw || !dh) { this.w = this.h = 0; return; }
    this.zoom = this.grows ? Math.min(1.4, Math.max(1, 0.5 + 0.5 * Math.min(w / 900, height / 520))) : 1;
    w /= this.zoom; height /= this.zoom;
    if (this.canvas.width === dw && this.canvas.height === dh && this.w === w && this.h === height) return;
    this.canvas.width = dw; this.canvas.height = dh;
    this.w = w; this.h = height; this.dpr = dw / w;
    /* its picture is gone with the old size: a new one before the browser shows it */
    this.now();
  }
  later(): void { due.add(this); asked ||= requestAnimationFrame(drawAll); }
  now(): void {
    due.delete(this);
    this.missed = !this.near;
    if (!this.near || !this.w || !this.h) return;
    const { ctx, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.paint(ctx, this.w, this.h);
  }
  remove(): void { sizes.unobserve(this.canvas); near.unobserve(this.canvas); due.delete(this); this.canvas.remove(); this.canvas.width = this.canvas.height = 0; }
}

/** The sheets in an element, for what covers the whole window. */
export function grow(host: Element, on: boolean): void { for (const c of host.querySelectorAll("canvas")) { const s = byNode.get(c); if (s) s.grows = on; } }
export const zoomOf = (host: Element): number => { const c = host.querySelector("canvas"); return (c && byNode.get(c)?.zoom) ?? 1; };

/** Text on whole device pixels, else it looks washed out. `y` is the middle of its capital letters. */
export function label(ctx: Ctx, text: string, x: number, y: number, size = 11): void {
  const k = ctx.getTransform().a || 1;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(text, Math.round(x * k) / k, Math.round((y + size * 0.35) * k) / k);
}

/* ── what a row of a table points at ── */
const DASH = [3, 3];
/** A stretch of time on a chart: lit up from edge to edge, brighter where something ran, with what the chart says of it. */
export function stretch(ctx: Ctx, o: { from: number; to: number; parts: readonly number[]; x: (t: number) => number; left: number; right: number; top: number; bottom: number; text?: string; size?: number; /** So far below the top the text begins. */ low?: number }): void {
  const { left, right, top, bottom, low = 0 } = o, a = o.x(o.from), b = o.x(o.to), p = Math.max(left, a), q = Math.min(right, Math.max(b, a + 1));
  if (q <= left || p >= right) return;
  ctx.fillStyle = "rgba(201,214,232,.08)";
  ctx.fillRect(p, top, q - p, bottom - top);
  ctx.fillStyle = "rgba(201,214,232,.1)";
  for (let i = 0; i < o.parts.length; i += 2) { const c = Math.max(left, o.x(o.parts[i]!)), d = Math.min(right, o.x(o.parts[i + 1]!)); if (d > c) ctx.fillRect(c, top, Math.max(1, d - c), bottom - top); }
  ctx.strokeStyle = "rgba(220,230,243,.75)";
  ctx.lineWidth = 1;
  ctx.setLineDash(DASH);
  ctx.beginPath();
  for (const [e, inside] of [[a, a >= left], [b, b <= right && (a < left || b - a > 3)]] as const) if (inside) { const e_ = Math.round(e) + 0.5; ctx.moveTo(e_, top); ctx.lineTo(e_, bottom); }
  ctx.stroke();
  ctx.setLineDash([]);
  if (!o.text) return;
  /* over the stretch if it fits in there, else beside it where there is more room */
  const size = o.size ?? 10.5, wide = ctx.measureText(o.text).width + 8, tall = size + 5, x = q - p >= wide ? (p + q - wide) / 2 : right - q > p - left ? Math.min(right - wide, q + 3) : Math.max(left, p - 3 - wide);
  ctx.fillStyle = "rgba(10,14,19,.86)";
  ctx.beginPath();
  ctx.roundRect(x, top + 1 + low, wide, tall, 3);
  ctx.fill();
  ctx.fillStyle = "#e8edf4";
  ctx.textAlign = "left";
  label(ctx, o.text, x + 4, top + 1 + low + tall / 2, size);
}

/* ── lines ──
 * What lies between two gaps is at least a pixel wide. A day with one hour of readings is a single value in a chart of two months: nobody would see it. */
/** A line with gaps where the value is NaN. Returns whether anything was drawn. */
export function trace(ctx: Ctx, c: Trace, x: (t: number) => number, y: (v: number) => number): boolean {
  const { t, v } = c, n = t.length;
  let on = false, any = false, left = 0, px = 0, py = 0;
  const close = () => { if (on && px < left + 1) ctx.lineTo(left + 1, py); on = false; };
  for (let i = 0; i < n; i++) {
    const q = v[i]!;
    if (q !== q) { close(); continue; }
    px = x(t[i]!); py = y(q);
    if (on) ctx.lineTo(px, py); else { ctx.moveTo(px, py); left = px; on = any = true; }
  }
  close();
  return any;
}
/** The area between a line and a base line, or between two lines. */
export function area(ctx: Ctx, c: Trace, x: (t: number) => number, y: (v: number) => number, base: number | Trace): void {
  const { t, v } = c, n = t.length;
  let from = -1;
  const close = (end: number) => {
    if (from < 0) return;
    const right = Math.max(x(t[end - 1]!), x(t[from]!) + 1);
    ctx.lineTo(right, y(v[end - 1]!));
    if (typeof base === "number") { ctx.lineTo(right, base); ctx.lineTo(x(t[from]!), base); } else { ctx.lineTo(right, y(base.v[end - 1]!)); for (let k = end - 1; k >= from; k--) ctx.lineTo(x(t[k]!), y(base.v[k]!)); }
    ctx.closePath();
    from = -1;
  };
  for (let i = 0; i < n; i++) {
    const q = v[i]!;
    if (q !== q) { close(i); continue; }
    if (from < 0) { ctx.moveTo(x(t[i]!), y(q)); from = i; } else ctx.lineTo(x(t[i]!), y(q));
  }
  close(n);
}
