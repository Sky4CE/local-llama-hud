/* A box seen from where one likes: a floor, the two walls that happen to stand at the back, and in it whatever takes
 * three sides to tell. Plain canvas, and without perspective: what is equally fast is equally high everywhere in the
 * picture, so a value can be carried along a wall by eye, and what stands upright stays sharp. */
import { clamp } from "../shared/base.ts";
import { afterDraw, label, zoomOf, type Ctx, type Sheet } from "./canvas.ts";
import { alpha, DIM, FONT, mix, MUTE, PANEL, TEXT } from "./theme.ts";

/* ── where one stands ── */
export interface Angle { yaw: number; pitch: number }
export class Camera {
  yaw: number;
  pitch: number;
  /** Without it the chart is flat. */
  on = false;
  home: Angle;
  /** How far the box has come out of the flat chart: 0 = it is still as large as that, 1 = it stands. */
  part = 1;
  private turning = 0;
  constructor(private readonly draw: () => void, private readonly usual: Angle, private readonly flat: Angle) { this.home = usual; this.yaw = usual.yaw; this.pitch = usual.pitch; }
  /** The wider the picture, the more one stands in front of it: else much of the width stays empty. Who has turned it keeps his view. */
  fit(w: number, h: number): void {
    const { yaw, pitch } = this.usual, now = yaw * clamp(1.72 - w / h * 0.36, 0.5, 1);
    if (this.yaw === this.home.yaw) this.yaw = now;
    this.home = { yaw: now, pitch };
  }
  /** Switched on it turns out of the flat picture, so that one sees what has become what. */
  toggle(quick: boolean): void {
    this.on = !this.on;
    quick ||= !this.on;
    Object.assign(this, quick ? this.home : this.flat, { part: quick ? 1 : 0 });
    this.back(quick);
  }
  back(quick: boolean): void {
    cancelAnimationFrame(this.turning);
    const { yaw, pitch, part } = this, start = performance.now();
    if (quick) { Object.assign(this, this.home, { part: 1 }); this.draw(); return; }
    const turn = (now: number) => {
      /* where it goes to is asked every time: only the first picture tells how wide the chart is */
      const p = clamp((now - start) / 650, 0, 1), e = 1 - (1 - p) ** 3, { home } = this;
      if (p < 1) { this.yaw = yaw + Math.atan2(Math.sin(home.yaw - yaw), Math.cos(home.yaw - yaw)) * e; this.pitch = pitch + (home.pitch - pitch) * e; this.part = part + (1 - part) * e; } else Object.assign(this, home, { part: 1 });
      this.draw();
      /* only now: the next turn has to come after this picture, else every second one would be lost */
      if (p < 1) this.turning = requestAnimationFrame(turn);
    };
    this.turning = requestAnimationFrame(turn);
  }
  turn(dx: number, dy: number): void { cancelAnimationFrame(this.turning); this.part = 1; this.yaw += dx * 0.008; this.pitch = clamp(this.pitch + dy * 0.006, 0.05, 1.5); this.draw(); }
}

/* ── how the box looks from there ── */
export interface Pad { left: number; right: number; top: number; bottom: number }
/** x to the right, y up, z towards the viewer as long as nobody has turned it; each side runs from 0 to 1. */
export class View {
  /** Which end of x and of z is at the back: there the walls stand. */
  readonly bx: number; readonly bz: number;
  /** The sides in pixels. */
  readonly W: number; readonly H: number; readonly D: number;
  /** Everything follows from these: across = ox + xx·x + xz·z, down = oy + yx·x + yy·y + yz·z, near = nx·x + ny·y + nz·z. */
  readonly ox: number; readonly xx: number; readonly xz: number;
  readonly oy: number; readonly yx: number; readonly yy: number; readonly yz: number;
  readonly nx: number; readonly ny: number; readonly nz: number;
  /** The parts of a pixel of the floor and of the walls that lie across and down on the screen. */
  private readonly s: number; private readonly c: number; private readonly sp: number; private readonly cp: number;
  /** `tall` and `deep` = the sides y and z; how wide it is follows from the room there is, seen from `home`. `flat` = where the
   * flat chart has its plot: from there it grows into its own size. */
  constructor(cam: Angle & { part?: number }, home: Angle, w: number, h: number, pad: Pad, tall: number, deep: number, flat: Pad = pad) {
    const s = this.s = Math.sin(cam.yaw), c = this.c = Math.cos(cam.yaw), sp = this.sp = Math.sin(cam.pitch), cp = this.cp = Math.cos(cam.pitch), roomX = Math.max(40, w - pad.left - pad.right), roomY = Math.max(40, h - pad.top - pad.bottom);
    const hs = Math.abs(Math.sin(home.yaw)), hc = Math.cos(home.yaw), hp = Math.sin(home.pitch), r = roomX / roomY, below = hc - r * hs * hp, most = 3 + clamp(r - 2, 0, 1.5), wide = below > 0.08 ? clamp((r * (tall * Math.cos(home.pitch) + deep * hc * hp) - deep * hs) / below, 0.8, most) : most;
    const k = Math.min(roomX / (wide * Math.abs(c) + deep * Math.abs(s)), roomY / (tall * cp + (wide * Math.abs(s) + deep * Math.abs(c)) * sp)), { part = 1 } = cam, grown = (from: number, to: number) => from + (to - from) * part;
    const W = this.W = grown(w - flat.left - flat.right, wide * k), H = this.H = grown(h - flat.top - flat.bottom, tall * k), D = this.D = deep * k;
    this.bx = s < 0 ? 1 : 0;
    this.bz = c < 0 ? 1 : 0;
    this.xx = W * c; this.xz = -D * s; this.yx = W * s * sp; this.yz = D * c * sp; this.yy = -H * cp;
    this.ox = grown((flat.left + w - flat.right) / 2, pad.left + roomX / 2) - (this.xx + this.xz) / 2;
    this.oy = grown((flat.top + h - flat.bottom) / 2, pad.top + roomY / 2) - (this.yx + this.yz + this.yy) / 2;
    this.nx = W * s * cp; this.nz = D * c * cp; this.ny = H * sp;
  }
  x(x: number, z: number): number { return this.ox + this.xx * x + this.xz * z; }
  y(x: number, y: number, z: number): number { return this.oy + this.yx * x + this.yy * y + this.yz * z; }
  near(x: number, y: number, z: number): number { return this.nx * x + this.ny * y + this.nz * z; }
  /** Which place on the floor is seen at a point of the screen. */
  floorAt(px: number, py: number): { x: number; z: number } | null {
    const det = this.xx * this.yz - this.xz * this.yx, a = px - this.ox, b = py - this.oy;
    return Math.abs(det) < 1 ? null : { x: (a * this.yz - b * this.xz) / det, z: (b * this.xx - a * this.yx) / det };
  }
  /** From here on the canvas measures in pixels of the floor (x, z) or of a wall (x or z, y): what is round there looks as if it lay on it. */
  lie(ctx: Ctx, on: "floor" | "back" | "side", dpr: number): void {
    const { s, c, sp, cp } = this, [a, b] = on === "side" ? [-s, c * sp] : [c, s * sp], [d, e] = on === "floor" ? [-s, c * sp] : [0, -cp], x = on === "side" ? this.bx : 0, z = on === "back" ? this.bz : 0;
    ctx.setTransform(a * dpr, b * dpr, d * dpr, e * dpr, this.x(x, z) * dpr, this.y(x, 0, z) * dpr);
  }
}

/* ── the room ── */
/** `bare` = a name without a line in the grid. */
export interface Tick { at: number; text: string; strong?: boolean; bare?: boolean }
/** `cuts` = where a stretch is left out. */
export interface Axis { title: string; ticks: readonly Tick[]; cuts?: readonly number[] }
export interface Axes { x: Axis; y: Axis; z: Axis }
const FLOOR = "#17202c", WALL = "#141c27", GRID = "#222e3d", EDGE = "#334357";
type Corner = readonly [x: number, y: number, z: number];
export function shape(ctx: Ctx, v: View, corners: readonly Corner[]): void {
  ctx.beginPath();
  corners.forEach(([x, y, z], i) => { if (i) ctx.lineTo(v.x(x, z), v.y(x, y, z)); else ctx.moveTo(v.x(x, z), v.y(x, y, z)); });
  ctx.closePath();
}
/** The floor, the walls and their grid. */
export function drawRoom(ctx: Ctx, v: View, a: Axes, dpr: number): void {
  const { bx, bz } = v, line = (p: Corner, q: Corner) => {
    let x0 = v.x(p[0], p[2]), x1 = v.x(q[0], q[2]);
    /* upright: on whole pixels of the screen */
    if (Math.abs(x1 - x0) < 0.01) x0 = x1 = (Math.floor(x0 * dpr) + 0.5) / dpr;
    ctx.moveTo(x0, v.y(...p)); ctx.lineTo(x1, v.y(...q));
  };
  shape(ctx, v, [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]]); ctx.fillStyle = FLOOR; ctx.fill();
  /* the walls fade towards the top: what counts there are the points, not the wall */
  for (const wall of [[[0, 0, bz], [1, 0, bz], [1, 1, bz], [0, 1, bz]], [[bx, 0, 0], [bx, 0, 1], [bx, 1, 1], [bx, 1, 0]]] as const) { shape(ctx, v, wall); ctx.fillStyle = WALL; ctx.fill(); }
  ctx.lineWidth = 1 / dpr * Math.max(1, Math.round(dpr * 0.75));
  ctx.strokeStyle = GRID;
  ctx.beginPath();
  for (const { at } of a.x.ticks) { line([at, 0, 0], [at, 0, 1]); line([at, 0, bz], [at, 1, bz]); }
  for (const { at } of a.y.ticks) { line([0, at, bz], [1, at, bz]); line([bx, at, 0], [bx, at, 1]); }
  for (const { at, bare } of a.z.ticks) if (!bare) { line([0, 0, at], [1, 0, at]); line([bx, 0, at], [bx, 1, at]); }
  ctx.stroke();
  ctx.strokeStyle = EDGE;
  if (a.z.cuts?.length) {
    ctx.beginPath();
    for (const at of a.z.cuts) { line([0, 0, at], [1, 0, at]); line([bx, 0, at], [bx, 1, at]); }
    ctx.setLineDash([2, 3]); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.beginPath();
  line([0, 0, bz], [1, 0, bz]); line([bx, 0, 0], [bx, 0, 1]); line([bx, 0, bz], [bx, 1, bz]);
  ctx.stroke();
}

/* ── words ── */
/** `exact`: a value that stands out and looks for another place where there is none. `edge`: a dark one, for it stands over lines. `more`: a figure behind the text. */
interface Look { exact?: boolean; edge?: boolean; more?: string }
/** Beside a point: to the right, to the left, above or below. */
const SIDES = [[1, 0], [-1, 0], [0, -1], [0, 1]] as const;
/** No text ever lies over other text: what is written first has the place. */
export class Texts {
  private readonly taken: (readonly [number, number, number, number])[] = [];
  constructor(readonly ctx: Ctx, private readonly w: number, private readonly h: number) { ctx.font = "10.5px " + FONT; ctx.textAlign = "left"; }
  /** A name beside a point, on the first of these sides that has room for it, a little higher or lower if need be. Returns which one it was, -1 = none. */
  name(text: string, x: number, y: number, color: string, r: number, sides: readonly number[] = [0, 1, 2, 3], more = ""): number {
    for (const k of sides) { const [dx, dy] = SIDES[k]!; for (const off of [0, -5, 5, -9, 9]) if (this.put(text, x + (dx ? 0 : off * 2), y + (dx ? off : 0), color, dx, dy, r, { edge: true, more })) return k; }
    return -1;
  }
  /** A figure on top of something. */
  above(text: string, x: number, y: number, color: string): boolean { return this.put(text, x, y, color, 0, -1, 4, { edge: true }); }
  /** Beside `x`, `y` in the direction `dx`, `dy`, `gap` pixels away from it. */
  put(text: string, x: number, y: number, color: string, dx = 0, dy = 0, gap = 5, { exact, edge, more }: Look = {}): boolean {
    const { ctx } = this, own = ctx.measureText(text).width, all = own + (more ? ctx.measureText(more).width + 5 : 0), wide = all / 2 + (exact ? 4 : 2), tall = exact ? 7.5 : edge ? 5.5 : 6;
    for (let k = 0; k < (exact ? 4 : 1); k++) {
      const far = gap + Math.abs(dx) * wide + Math.abs(dy) * tall + k * 14, cx = clamp(x + dx * far, wide, this.w - wide), cy = clamp(y + dy * far, tall, this.h - tall), box = [cx - wide, cy - tall, cx + wide, cy + tall] as const;
      /* pushed back from the border it would lie on what it belongs to */
      if ((edge && dx && Math.abs(cx - x - dx * far) > 2) || this.taken.some(([a, b, c, d]) => box[0] < c && box[2] > a && box[1] < d && box[3] > b)) continue;
      this.taken.push(box);
      const left = cx - all / 2;
      if (exact) { ctx.fillStyle = TEXT; ctx.beginPath(); ctx.roundRect(box[0], box[1], wide * 2, tall * 2, 3); ctx.fill(); }
      if (edge) { ctx.strokeStyle = alpha(PANEL, 0.85); ctx.lineWidth = 3; ctx.lineJoin = "round"; ctx.strokeText(more ? text + " " + more : text, left, cy + 10.5 * 0.35); }
      ctx.fillStyle = exact ? PANEL : color;
      label(ctx, text, left, cy, 10.5);
      if (more) { ctx.fillStyle = TEXT; label(ctx, more, left + own + 5, cy, 10.5); }
      return true;
    }
    return false;
  }
  wide(text: string): number { return this.ctx.measureText(text).width; }
  /** Something else is written there. */
  keep(x: number, y: number, w: number, h: number): void { this.taken.push([x, y, x + w, y + h]); }
}
export type Side = "x" | "y" | "z";
/** The edges that carry the numbers: the two of the floor that are nearest, and of the upright ones the one furthest to the left. From there the text goes outwards. */
export function edgeOf(v: View, side: Side): { at: (p: number) => [number, number]; dx: number; dy: number; long: [number, number] } {
  /* a little further down than straight away from the edge: there is nothing below the box */
  const fx = 1 - v.bx, fz = 1 - v.bz, away = (x: number, y: number) => { const l = Math.hypot(x, y) || 1, a = x / l, b = y / l + 0.6, k = Math.hypot(a, b); return { dx: a / k, dy: b / k }; };
  if (side === "x") { const k = (fz ? 1 : -1) / v.D; return { at: (p) => [v.x(p, fz), v.y(p, 0, fz)], ...away(v.xz * k, v.yz * k), long: [v.xx, v.yx] }; }
  if (side === "z") { const k = (fx ? 1 : -1) / v.W; return { at: (p) => [v.x(fx, p), v.y(fx, 0, p)], ...away(v.xx * k, v.yx * k), long: [v.xz, v.yz] }; }
  const [x, z] = v.x(fx, v.bz) <= v.x(v.bx, fz) ? [fx, v.bz] : [v.bx, fz];
  return { at: (p) => [v.x(x, z), v.y(x, p, z)], dx: -1, dy: 0, long: [0, v.yy] };
}
/** How far apart two numbers of about this width have to be on a side, as a part of it. */
export function apart(v: View, side: Side, wide: number): number {
  const { long: [x, y] } = edgeOf(v, side);
  return Math.min(1, 13.5 / Math.max(1e-6, Math.abs(y)), (wide + 10) / Math.max(1e-6, Math.abs(x)));
}
export type Exact = Partial<Record<Side, readonly [at: number, text: string]>>;
/** The numbers of all three sides: first the exact ones of what is pointed at, then the round ones that still have a place, then what is measured there. */
export function drawScales(t: Texts, v: View, a: Axes, exact: Exact | null = null): void {
  for (const s of ["y", "x", "z"] as const) { const e = exact?.[s], { at, dx, dy } = edgeOf(v, s); if (e) t.put(e[1], ...at(e[0]), TEXT, dx, dy, 5, { exact: true }); }
  for (const s of ["z", "y", "x"] as const) { const { at, dx, dy } = edgeOf(v, s); for (const q of a[s].ticks) t.put(q.text, ...at(q.at), q.strong ? DIM : MUTE, dx, dy); }
  /* over the upright edge. Where something else stands above it: lower, but still over the wall and not on what stands before it; in the picture only if there is no other place */
  { const [x, y] = edgeOf(v, "y").at(1); if (!t.put(a.y.title, x, y, DIM, 0, -1, 8) && !t.put(a.y.title, x, y - 7, DIM, 1, 0, 3, { edge: true })) t.put(a.y.title, x, y + 8, DIM, 1, 0, 5, { edge: true }); }
  /* beyond the numbers, as near as there is room, in the middle or where else */
  title: for (const s of ["x", "z"] as const) {
    const { at, dx, dy } = edgeOf(v, s), wide = Math.max(0, ...a[s].ticks.map((q) => t.wide(q.text)));
    for (let far = 6 + Math.abs(dx) * wide * 0.8 + Math.abs(dy) * 7; far < 90; far += 4) for (const p of [0.5, 0.38, 0.62, 0.25, 0.75]) if (t.put(a[s].title, ...at(p), DIM, dx, dy, far)) continue title;
  }
}

/** From one point down to the floor and to the wall that carries the scale, and on along both to the three numbers. Without a height it is only on the floor. */
export function drawGuides(ctx: Ctx, v: View, p: { x: number; y: number | null; z: number }): void {
  const { bx, bz } = v, { x, y, z } = p, fx = 1 - bx, fz = 1 - bz, go = (...c: Corner[]) => { ctx.beginPath(); c.forEach(([a, b, d], i) => { if (i) ctx.lineTo(v.x(a, d), v.y(a, b, d)); else ctx.moveTo(v.x(a, d), v.y(a, b, d)); }); ctx.stroke(); };
  ctx.lineWidth = 1; ctx.strokeStyle = alpha(TEXT, 0.7); ctx.setLineDash([3, 3]);
  go([x, 0, z], [x, 0, fz]);
  go([x, 0, z], [fx, 0, z]);
  if (y !== null) {
    /* the scale stands at the outer end of the wall behind, or of the one beside it */
    const behind = v.x(fx, bz) <= v.x(bx, fz), [a, c] = behind ? [x, bz] : [bx, z];
    go([x, 0, z], [a, 0, c], [a, y, c], behind ? [fx, y, bz] : [bx, y, fz]);
    go([x, y, z], [a, y, c]);
  }
  ctx.setLineDash([]);
}

/* ── what stands in it ── */
const pictures = new Map<string, HTMLCanvasElement>();
/** Dots are put down as small pictures: that is much faster than to draw every one of them. A ball stands in the box, a disc lies on a wall, what glows has no edge. */
export function dot(color: string, r: number, dpr: number, kind: "ball" | "disc" | "glow" = "ball"): HTMLCanvasElement {
  const key = color + r + "/" + dpr + kind;
  let c = pictures.get(key);
  if (!c) {
    if (pictures.size > 400) pictures.clear();
    pictures.set(key, c = document.createElement("canvas"));
    const half = Math.ceil((r + 1) * dpr), ctx = c.getContext("2d")!;
    c.width = c.height = half * 2;
    ctx.translate(half, half);
    ctx.scale(dpr, dpr);
    if (kind === "disc") { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill(); }
    else if (kind === "glow") { const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, color); g.addColorStop(0.35, alpha(color, 0.6)); g.addColorStop(1, alpha(color, 0)); ctx.fillStyle = g; ctx.fillRect(-r, -r, r * 2, r * 2); }
    else {
      ctx.fillStyle = PANEL; ctx.beginPath(); ctx.arc(0, 0, r + 0.8, 0, 7); ctx.fill();
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
      /* light from above makes a ball of it */
      const g = ctx.createRadialGradient(-r * 0.35, -r * 0.45, 0, 0, 0, r * 1.1); g.addColorStop(0, "rgba(255,255,255,.55)"); g.addColorStop(0.5, "rgba(255,255,255,0)"); g.addColorStop(1, "rgba(0,0,0,.3)"); ctx.fillStyle = g; ctx.fill();
    }
  }
  return c;
}
/** Puts it down with its middle at `x`, `y`; the canvas may measure in anything, the picture keeps its size there. */
export function putDot(ctx: Ctx, c: HTMLCanvasElement, x: number, y: number, dpr: number): void { const d = c.width / dpr; ctx.drawImage(c, x - d / 2, y - d / 2, d, d); }

/* ── bars ── */
const darker = new Map<string, [string, string]>();
/** The two sides that can be seen are darker than the top, but still far from the floor. */
function sidesOf(color: string): [string, string] {
  let s = darker.get(color);
  if (!s) { if (darker.size > 600) darker.clear(); darker.set(color, s = [mix(color, "#000000", 0.2), mix(color, "#000000", 0.4)]); }
  return s;
}
/** 0…1. Up to `low` it has another colour: two amounts, one on top of the other. */
export interface Bar { v: number; color: string; low?: number; under?: string }
/** The room around a bar, as parts of a side: a hair where they stand close, more where there is place. Between them one sees what is behind. */
export function roomAround(v: View, cols: number, rows: number): [x: number, z: number] {
  const most = Math.max(17, v.W / 26), of = (long: number) => Math.max(Math.min(0.14, 1 / long), (1 - most / long) / 2);
  return [of(v.W / cols) / cols, of(v.D / rows) / rows];
}
/** Columns and rows of bars, `at(i, j)` with i along x and j along z. Drawn from the back to the front, so that what is nearer hides what is behind it. */
export function drawBars(ctx: Ctx, v: View, cols: number, rows: number, at: (i: number, j: number) => Bar | null): void {
  const [gx, gz] = roomAround(v, cols, rows), fx = 1 - v.bx, fz = 1 - v.bz;
  /* bars of one colour before each other are told apart by their edges */
  ctx.strokeStyle = alpha(PANEL, 0.6); ctx.lineWidth = 1; ctx.lineJoin = "round";
  for (let q = 0; q < rows; q++) for (let p = 0; p < cols; p++) {
    const i = v.bx ? cols - 1 - p : p, j = v.bz ? rows - 1 - q : q, b = at(i, j);
    if (!b) continue;
    const x0 = i / cols + gx, x1 = (i + 1) / cols - gx, z0 = j / rows + gz, z1 = (j + 1) / rows - gz, xf = fx ? x1 : x0, zf = fz ? z1 : z0;
    const face = (corners: readonly Corner[], color: string, edge = true) => { shape(ctx, v, corners); ctx.fillStyle = color; ctx.fill(); if (edge) ctx.stroke(); };
    const sides = (h: number, color: string, edge: boolean) => { const [light, dark] = sidesOf(color); face([[x0, h, zf], [x1, h, zf], [x1, 0, zf], [x0, 0, zf]], light, edge); face([[xf, h, z0], [xf, h, z1], [xf, 0, z1], [xf, 0, z0]], dark, edge); };
    if (b.v > 0) sides(b.v, b.color, true);
    if (b.low) sides(Math.min(b.v, b.low), b.under!, false);
    face([[x0, b.v, z0], [x1, b.v, z0], [x1, b.v, z1], [x0, b.v, z1]], b.color);
  }
}
/** The edges of one of them, also where others stand before it. */
export function outlineBar(ctx: Ctx, v: View, cols: number, rows: number, i: number, j: number, h: number): void {
  const [gx, gz] = roomAround(v, cols, rows), x0 = i / cols + gx, x1 = (i + 1) / cols - gx, z0 = j / rows + gz, z1 = (j + 1) / rows - gz, xf = v.bx ? x0 : x1, xb = v.bx ? x1 : x0, zf = v.bz ? z0 : z1, zb = v.bz ? z1 : z0;
  shape(ctx, v, [[x0, h, z0], [x1, h, z0], [x1, h, z1], [x0, h, z1]]); ctx.stroke();
  if (h > 0) { shape(ctx, v, [[xb, h, zf], [xb, 0, zf], [xf, 0, zf], [xf, h, zf]]); ctx.stroke(); shape(ctx, v, [[xf, h, zf], [xf, 0, zf], [xf, 0, zb], [xf, h, zb]]); ctx.stroke(); }
}
/** The bar that is seen at a point of the screen, else the place on the floor. */
export function pickBar(v: View, cols: number, rows: number, high: (i: number, j: number) => number, px: number, py: number): { i: number; j: number } | null {
  let best: { i: number; j: number } | null = null, near = -Infinity;
  const [gx, gz] = roomAround(v, cols, rows), inX = (q: number, i: number) => q >= i / cols + gx && q <= (i + 1) / cols - gx, inZ = (q: number, j: number) => q >= j / rows + gz && q <= (j + 1) / rows - gz;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const h = high(i, j), xf = v.bx ? i / cols + gx : (i + 1) / cols - gx, zf = v.bz ? j / rows + gz : (j + 1) / rows - gz, n = v.near(xf, 0, zf);
    if (!(h > 0) || n <= near) continue;
    /* one of its three faces lies there: the top, the one to the front, the one to the side */
    const top = v.floorAt(px, py - v.yy * h), x = (px - v.ox - v.xz * zf) / v.xx, y = (py - v.oy - v.yx * x - v.yz * zf) / v.yy, z = (px - v.ox - v.xx * xf) / v.xz, u = (py - v.oy - v.yx * xf - v.yz * z) / v.yy;
    if ((top && inX(top.x, i) && inZ(top.z, j)) || (inX(x, i) && y >= 0 && y <= h) || (inZ(z, j) && u >= 0 && u <= h)) { near = n; best = { i, j }; }
  }
  if (best) return best;
  const f = v.floorAt(px, py);
  return f && f.x >= 0 && f.x < 1 && f.z >= 0 && f.z < 1 ? { i: Math.floor(f.x * cols), j: Math.floor(f.z * rows) } : null;
}

/* ── two surfaces, one over the other ── */
/** What lies over a chart goes by what was worked out for the chart. So it is drawn after it, whichever of the two was asked for first. */
export function onTop(over: () => Sheet): () => void { const draw = () => over().now(); return () => afterDraw(draw); }

/* ── the pointer ── */
/** A drag turns the box, a double-click puts it back; everything else belongs to the chart. `click` tells what a click there does. In
 * three sides that waits a moment, for a second one may follow: who turns the box back does not want to go anywhere. */
export function handle(node: HTMLElement, cam: Camera, quick: () => boolean, on: { point: (x: number, y: number, e: PointerEvent) => void; leave: () => void; click: (x: number, y: number, e: PointerEvent) => (() => void) | null }): void {
  let last: { x: number; y: number; moved: number } | null = null, late = 0;
  const at = (e: PointerEvent): [number, number] => { const box = node.getBoundingClientRect(), k = zoomOf(node); return [(e.clientX - box.left) / k, (e.clientY - box.top) / k]; };
  /* with Ctrl it is a right click on a Mac */
  node.addEventListener("pointerdown", (e) => { if (!e.isPrimary) { last = null; return; } if (!e.button && !e.ctrlKey) { last = { x: e.clientX, y: e.clientY, moved: 0 }; if (cam.on) node.setPointerCapture(e.pointerId); } });
  node.addEventListener("pointermove", (e) => {
    /* let go where the page could not hear it, such as in a menu of the system */
    if (last && !e.buttons) last = null;
    if (last && cam.on) {
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      Object.assign(last, { x: e.clientX, y: e.clientY, moved: last.moved + Math.abs(dx) + Math.abs(dy) });
      if (last.moved > 4) { cam.turn(dx, dy); on.leave(); return; }
    }
    on.point(...at(e), e);
  });
  node.addEventListener("pointerup", (e) => {
    const was = last, act = was && was.moved <= 4 ? on.click(...at(e), e) : null;
    last = null;
    clearTimeout(late);
    if (act) { if (cam.on) late = window.setTimeout(act, 280); else act(); }
  });
  node.addEventListener("pointercancel", () => { last = null; on.leave(); });
  /* while it is being turned the pointer is held, and may be anywhere */
  node.addEventListener("pointerleave", () => { if (last && cam.on) return; last = null; on.leave(); });
  node.addEventListener("dblclick", () => { if (!cam.on) return; clearTimeout(late); cam.back(quick()); });
}
