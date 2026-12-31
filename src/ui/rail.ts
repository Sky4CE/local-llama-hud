/* The column of the hardware: the four readings that matter most as tiles, all others as strips, so that all of
 * them can be seen without scrolling. */
import { clock, digits } from "../shared/format.ts";
import { SENSORS, type Reading, type SensorDef } from "../shared/sensors.ts";
import { h, recall, remember, setStyle, setText, setTitle, show } from "./dom.ts";
import { icon } from "./icons.ts";
import { openLarge } from "./large.ts";
import { Board, Plot } from "./plot.ts";
import { hasMonitor, hover, on, params, setView, state, view } from "./state.ts";
import { heatColor, PARTS } from "./theme.ts";

interface Row { def: SensorDef; index: number; box: HTMLElement; value: HTMLElement; unit: HTMLElement; more: HTMLElement; range: HTMLElement; plot: Plot; tile: boolean }
const SHORT: Record<string, string> = { hw_pcie: "PCIe", hw_gpu_mtemp: "GPU memory temp.", hw_gpu_shared: "GPU shared mem.", hw_commit: "Virtual mem." };
let boards: Board[] = [];
/** Of these the engine tells the highest value of a stretch, not the average: that is what counts of heat and memory. */
const PEAK = new Set(SENSORS.filter((s) => s.heat).map((s) => s.id));
const BESIDE = new Set<string>(["pcie", "net", "ram", "commit", "rpm"]);
const TILES = ["hw_gpu_load", "hw_gpu_power", "hw_vram", "hw_gpu_temp"], rows: Row[] = [];
const text = (s: SensorDef, v: number | null | undefined): string => (v === null || v === undefined ? "—" : digits(v, s.digits ?? 0));
/** What stands beside a value: the whole of it, or its two halves. After a | what is left out where there is little room. */
function beside(s: SensorDef, r: Reading): string {
  const d = (v: number | null, n = 0) => (v === null ? "" : digits(v, n));
  switch (s.key) {
    case "vram": return r.vramTotal ? "of " + d(r.vramTotal) + (r.vram !== null ? `|, ${d(r.vram / r.vramTotal * 100)}%` : "") : "";
    case "ram": return r.ramTotal ? "of " + d(r.ramTotal) : "";
    case "commit": return r.commitTotal ? "of " + d(r.commitTotal) : "";
    case "gpuTemp": return r.gpuHot !== null ? "hot spot " + d(r.gpuHot) + "°" : "";
    case "rpm": return r.gpuFan !== null ? d(r.gpuFan) + "%" : "";
    case "cpuLoad": return r.cpuClock !== null ? digits(r.cpuClock / 1000, 1) + " GHz" : "";
    case "pcie": return r.rx !== null && r.tx !== null ? "↓" + d(r.rx) + " ↑" + d(r.tx) : "";
    case "net": return r.netDown !== null && r.netUp !== null ? "↓" + d(r.netDown, 1) + " ↑" + d(r.netUp, 1) : "";
    case "diskBusy": return r.diskName ?? "";
    case "ssdTemp": return r.ssdLife !== null ? d(r.ssdLife) + "% life" : "";
    default: return "";
  }
}
function make(def: SensorDef, index: number, tile: boolean, board: Board): Row {
  const value = h("b", null, "—"), unit = h("span", { class: "unit" }, def.unit), more = h("span", { class: "more" }, h("span"), h("span", { class: "pct" })), range = h("span", { class: "range" }), host = h("div"), open = h("button", { class: "plain", title: "Open as a large chart", "aria-label": "Open as a large chart: " + def.title, onclick: () => openLarge(def.id, box) }, icon("large", 13));
  const box = tile ? h("div", { class: "card sensor-tile" }, h("div", { class: "kpi-title" }, h("h3", { title: def.hint }, def.title), more, open), h("div", { class: "line" }, h("div", { class: "value" }, value, unit), range), host)
    : h("div", { class: "strip" }, h("span", { class: "strip-name", title: def.hint }, SHORT[def.id] ?? def.title, more), host, h("span", { class: "strip-value" }, h("span", null, value, unit), range), open);
  const row: Row = { def, index, box, value, unit, more, range, tile, plot: new Plot(host, { color: PARTS[def.part], unit: def.unit, what: def.title, digits: def.digits ?? 0 }, false, board) };
  row.plot.onHover = () => fill(row);
  row.plot.over = (s) => { const v = s.sensors[index]; return v === null || v === undefined ? "" : `${PEAK.has(def.id) ? "max " : "avg "}${text(def, v)}${def.unit === "%" || def.unit === "°C" ? "" : " "}${def.unit}`; };
  return row;
}
function fill(row: Row): void {
  const { def, value, more } = row, r = state.hardware?.reading ?? null, old = hover.t !== null ? row.plot.valueNear(hover.t) : undefined, v = old === undefined ? (r ? (r[def.key] as number | null) : null) : old, heat = r ? def.heat?.(r) : null;
  setText(value, text(def, v));
  setStyle(value, "color", heat && v !== null ? heatColor(v, heat, "") : "");
  /* what has room beside the name; the rest is in the hint of the name */
  const text_ = r && old === undefined ? beside(def, r) : "";
  if (row.tile || BESIDE.has(def.key)) { const [a = "", b = ""] = text_.split("|"); setText(more.firstElementChild!, a); setText(more.lastElementChild!, b); } else if (text_) setTitle(more.parentElement!, [def.hint, `${def.title}: ${text_}`].filter(Boolean).join("\n"));
}
/** What the limits and the scales go by: the past keeps its colours when the sensors have gone. */
let last: Reading | null = null;
function draw(): void {
  const f = state.frame, r = last = state.hardware?.reading ?? last;
  if (!f?.sensors) return;
  for (const row of rows) {
    const s = f.sensors[row.index];
    row.plot.look.heat = r ? row.def.heat?.(r) ?? null : null;
    row.plot.look.domain = r ? row.def.domain?.(r) ?? null : null;
    row.plot.set(s ? { curve: s.curve, from: f.from, to: f.to, facts: s.facts } : null);
    /* a sensor that this computer does not have takes no room */
    const known = !!s?.facts || (!!r && r[row.def.key] !== null) || row.tile;
    if (row.box.hidden === known) { row.box.hidden = !known; boards[1]!.moved(); }
    const spare = row.def.key === "vram" && r?.vramTotal && s?.facts ? Math.max(0, r.vramTotal - s.facts.hi) : null;
    if (spare !== null) {
      if (!row.range.firstElementChild) row.range.replaceChildren(h("span", { class: "most" }), h("span"));
      setText(row.range.firstElementChild!, `max ${text(row.def, s!.facts!.hi)}, `); setText(row.range.lastElementChild!, digits(spare, 1) + " free");
    } else setText(row.range, !s?.facts ? "" : row.tile ? `avg ${text(row.def, s.facts.avg)}, max ${text(row.def, s.facts.hi)}` : `${text(row.def, s.facts.avg)} · ${text(row.def, s.facts.hi)}`);
    setTitle(row.range, !s?.facts ? "" : spare !== null ? "Highest of the period, and how much was still free then" : row.tile ? "" : "Average and highest of the period");
  }
}
const offline = h("div", { class: "card notice", hidden: true }), all = h("details", { class: "card all-sensors" }, h("summary", null, "All sensors"), h("div", { class: "all-list" }));
all.addEventListener("toggle", () => setView({ sensors: all.open }));
let allSign = "", texts: HTMLElement[] = [];
function lists(): void {
  const list = state.hardware?.all;
  if (!all.open || !list) return;
  const own = list.filter((s) => !s.silent), sign = list.map((s) => [s.device, s.name, s.type, s.silent].join()).join("|");
  /* there are hundreds of them, and every second most have another value: their rows stay what they are */
  if (sign !== allSign) {
    allSign = sign;
    texts = own.map(() => h("b"));
    const by = Map.groupBy(own.map((s, i) => ({ s, i })), (q) => q.s.device), silent = list.length - own.length;
    setText(all.firstElementChild!, `All sensors (${own.length})`);
    all.lastElementChild!.replaceChildren(...[...by].map(([device, part]) => h("section", null, h("h4", null, device), part.map(({ s, i }) => h("div", { class: "s" }, h("span", null, s.name, h("em", null, " " + s.type)), texts[i])))),
      ...(silent ? [h("p", { class: "note", title: "LibreHardwareMonitor cannot read them. Most often it has to be started as administrator for that." }, `${silent} sensors of the processor give no data`)] : []));
  }
  own.forEach((s, i) => setText(texts[i]!, s.text));
}
function take(): void {
  const d = state.hardware;
  if (!d) return;
  if (hover.t === null) for (const row of rows) fill(row);
  const gone = !d.reading;
  rail.classList.toggle("offline", gone);
  show(offline, gone && d.failed);
  if (gone && d.failed) setText(offline, d.seenAt ? `No sensor data since ${clock(d.seenAt)}: LibreHardwareMonitor does not answer at ${params.monitor}.` : `No answer from ${params.monitor}. Run LibreHardwareMonitor on the server and turn on Options → Remote Web Server → Run.`);
  lists();
}
const rail = h("aside", { class: "rail", "aria-label": "Hardware" });

/* ── the line between the columns ── */
const KEY = "local-llama-hud-hw-width", LEAST = 250, MAIN = 560;
function divider(main: HTMLElement): HTMLElement {
  let part = Number(recall(KEY)) || 0;
  const line = h("div", { class: "divider", role: "separator", tabindex: "0", "aria-orientation": "vertical", title: "Drag to change the width, double-click to reset", "aria-label": "Width of the hardware column" });
  const apply = () => (part > 0 && part < 1 ? main.style.setProperty("--rail", `clamp(${LEAST}px, ${(part * 100).toFixed(2)}%, calc(100% - ${MAIN}px))`) : main.style.removeProperty("--rail"));
  const set = (px: number) => { const w = main.clientWidth; part = Math.max(LEAST, Math.min(w - MAIN, px)) / w; apply(); };
  let grip: number | null = null;
  line.addEventListener("pointerdown", (e) => { if (e.button) return; e.preventDefault(); grip = e.clientX + rail.offsetWidth; line.setPointerCapture(e.pointerId); line.classList.add("held"); });
  line.addEventListener("pointermove", (e) => { if (grip !== null) set(grip - e.clientX); });
  const stop = () => { if (grip === null) return; grip = null; line.classList.remove("held"); remember(KEY, part ? part.toFixed(4) : null); };
  line.addEventListener("pointerup", stop);
  line.addEventListener("pointercancel", stop);
  line.addEventListener("dblclick", () => { part = 0; apply(); remember(KEY, null); });
  line.addEventListener("keydown", (e) => { const d = e.key === "ArrowLeft" ? 16 : e.key === "ArrowRight" ? -16 : 0; if (d) { e.preventDefault(); e.stopPropagation(); set(rail.offsetWidth + d); remember(KEY, part.toFixed(4)); } });
  apply();
  return line;
}

export function buildRail(main: HTMLElement): HTMLElement | null {
  if (!hasMonitor) return null;
  const tiles = h("div", { class: "sensor-tiles" }), strips = h("div", { class: "card strips" });
  boards = [new Board(tiles), new Board(strips)];
  SENSORS.forEach((s, i) => { const tile = TILES.includes(s.id); rows.push(make(s, i, tile, boards[tile ? 0 : 1]!)); });
  tiles.append(...TILES.map((id) => rows.find((r) => r.def.id === id)!.box));
  strips.append(h("div", { class: "strips-head", "aria-hidden": "true" }, "average · highest"), ...rows.filter((r) => !r.tile).map((r) => r.box));
  rail.append(offline, tiles, strips, all);
  on.hardware.on(take);
  on.frame.on(draw);
  /* a row of a table leaves the readings of now where they are: the labels on the charts tell those of its time */
  on.hover.on(() => { if (hover.t === null) take(); });
  new ResizeObserver(() => { const w = Math.round(rail.clientWidth * (devicePixelRatio || 1)); if (w && Math.abs(view.spark - w) > 60) setView({ spark: w }); }).observe(rail);
  main.append(divider(main));
  return rail;
}
