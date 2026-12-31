/* A small window on top of all other programs: speed, context and the state of the graphics card.
 * (Document Picture-in-Picture: Chrome and Edge, only on secure pages and files.) */
import { fmtRate, share, short } from "../shared/format.ts";
import { SENSORS } from "../shared/sensors.ts";
import { area, trace } from "./canvas.ts";
import { h, setText, Signal } from "./dom.ts";
import { on, state } from "./state.ts";
import { alpha, GEN, heatColor, HEAT, heatOf, READ } from "./theme.ts";

type Pip = { requestWindow: (o: { width: number; height: number }) => Promise<Window> };
const pip = (window as unknown as { documentPictureInPicture?: Pip }).documentPictureInPicture;
export const canFloat = !!pip;
export const small = { win: null as Window | null, changed: new Signal() };
const CSS = `[hidden]{display:none!important}html,body{margin:0;height:100%;background:#111821;color:#a3b1c2;overflow:hidden;cursor:default;user-select:none;font:12px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
#s{box-sizing:border-box;height:100%;padding:6px 10px 7px;display:flex;flex-direction:column;gap:3px}#s.warn{background:#2b230f}#s.bad{background:#3a1418}
.r{display:flex;align-items:center;gap:7px;white-space:nowrap;min-width:0}.r b{color:#e8edf4;font-weight:600}.r .rd{color:#f09cc0}.r .end{margin-left:auto;overflow:hidden;text-overflow:ellipsis}
.led{flex:none;width:8px;height:8px;border-radius:50%;background:#5d6b7d}.led.on{background:#3fb950}.warn .led{background:#e0a03a}.bad .led{background:#f85149}
.m{flex:1;min-height:0;display:flex;align-items:flex-end;gap:12px;container-type:size}.n{font-size:clamp(16px,88cqh,76px);font-weight:600;line-height:.92;color:#e8edf4;white-space:nowrap}.n small{font-size:12px;font-weight:500;color:#738397;margin-left:4px}
canvas{flex:1;min-width:0;width:50px;height:100%}.bar{flex:1;height:5px;border-radius:3px;background:#1f2a37;overflow:hidden}.bar i{display:block;height:100%;background:#c9d1d9}.g{gap:14px}
@media(max-height:104px){.g{display:none}}@media(max-height:78px){.c{display:none}}`;
/** The last two minutes, kept here: the page itself may show another period. */
const past: { t: number; g: number; r: number }[] = [];
const p = { box: h("div", { id: "s" }), led: h("i", { class: "led" }), state: h("b"), read: h("b", { class: "rd" }), what: h("span", { class: "end" }), speed: h("span"), chart: h("canvas"), room: h("span"), bar: h("i"), left: h("span"), gpu: h("div", { class: "r g" }) };
p.box.append(h("div", { class: "r" }, p.led, p.state, p.read, p.what), h("div", { class: "m" }, h("div", { class: "n" }, p.speed, h("small", null, "tok/s")), p.chart), h("div", { class: "r c" }, p.room, h("div", { class: "bar" }, p.bar), p.left), p.gpu);
const NAMES = { idle: "Idle", generating: "Generating", reading: "Reading", working: "At work" };
function draw(): void {
  const l = state.live;
  if (l) { past.push({ t: l.now, g: l.gen ?? NaN, r: l.read ?? NaN }); while (past.length && past[0]!.t < l.now - 120_000) past.shift(); }
  if (!small.win || !l) return;
  /* the large figure is always that of writing; reading has a place of its own beside the state */
  const off = state.paused, v = off ? null : l.gen, writes = !off && l.slots.some((s) => s.state === "gen");
  p.box.className = l.health.level;
  p.led.className = "led" + (off || l.phase === "idle" ? "" : " on");
  setText(p.state, off ? "Paused" : l.health.label || NAMES[l.phase]);
  setText(p.what, off ? "" : l.health.label ? l.health.sub : l.activity);
  setText(p.read, off || l.read === null ? "" : (l.phase === "reading" ? "" : "reading ") + fmtRate(l.read) + " tok/s");
  /* while nothing is written the speed of the last request, in grey */
  setText(p.speed, v !== null ? fmtRate(v) : writes ? "…" : l.last ? fmtRate(l.last) : "0");
  p.speed.style.color = v === null ? "#5d6b7d" : "";
  const dpr = small.win.devicePixelRatio || 1, w = p.chart.clientWidth, height = p.chart.clientHeight, ctx = p.chart.getContext("2d")!;
  if (w && height) {
    if (p.chart.width !== Math.round(w * dpr) || p.chart.height !== Math.round(height * dpr)) { p.chart.width = Math.round(w * dpr); p.chart.height = Math.round(height * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    for (const [key, color] of [["r", READ], ["g", GEN]] as const) {
      const c = { t: past.map((q) => q.t), v: past.map((q) => q[key]) }, top = c.v.reduce((a, q) => (q > a ? q : a), 1) * 1.06, x = (t: number) => w - (l.now - t) / 120_000 * w, y = (q: number) => height - 1 - q / top * (height - 3);
      ctx.beginPath(); area(ctx, c, x, y, height); ctx.fillStyle = alpha(color, 0.2); ctx.fill();
      ctx.beginPath(); trace(ctx, c, x, y); ctx.strokeStyle = color; ctx.lineWidth = key === "g" ? 1.5 : 1; ctx.stroke();
    }
  }
  /* not from the picture of the page: that stands still while nobody looks at it, or is one of the past */
  const part = l.room ? l.held / l.room : 0, n = heatOf(part, [0.75, 0.85, 0.92, 0.98]);
  setText(p.room, "Context " + (part ? share(part * 100) : "—"));
  setText(p.left, l.room ? `${short(l.held)} of ${short(l.room)}` : "");
  p.bar.style.width = part * 100 + "%";
  p.bar.style.background = n ? HEAT[n - 1]! : "";
  const r = state.hardware?.reading;
  p.gpu.hidden = !r;
  if (r) p.gpu.replaceChildren(h("span", null, "GPU"), ...([["hw_gpu_load", "%"], ["hw_gpu_temp", " °C"], ["hw_gpu_power", " W"], ["hw_vram", " GB"]] as const).map(([id, unit]) => { const s = SENSORS.find((q) => q.id === id)!, q = r[s.key] as number | null; return h("span", { style: `color:${heatColor(q, s.heat?.(r), "#e8edf4")}` }, q === null ? "" : q.toFixed(s.digits ?? 0) + unit); }));
}
export async function toggleSmall(): Promise<void> {
  if (small.win) { small.win.close(); return; }
  if (!pip) return;
  try {
    const w = await pip.requestWindow({ width: 300, height: 136 }), style = w.document.createElement("style");
    style.textContent = CSS;
    w.document.head.append(style);
    w.document.title = document.title;
    w.document.body.append(p.box);
    small.win = w;
    w.addEventListener("pagehide", () => { small.win = null; small.changed.tell(); });
    w.addEventListener("resize", draw);
    draw();
  } catch { /* not allowed right now */ }
  small.changed.tell();
}
if (canFloat) { on.live.on(draw); on.pause.on(draw); }
