/* What is known about one request, beside the place where it was clicked. */
import { duration, fmtRate, when } from "../shared/format.ts";
import type { RequestDetail } from "../shared/protocol.ts";
import { h } from "./dom.ts";
import { icon } from "./icons.ts";
import { Plot } from "./plot.ts";
import { pop } from "./pop.ts";
import { addPin, ask, pointAt, setRange } from "./state.ts";
import { GEN } from "./theme.ts";

export function detailItems(d: RequestDetail, without: readonly string[] = []): HTMLElement {
  return h("dl", { class: "items" }, d.items.filter(([k]) => !without.includes(k)).map(([label, text, wide]) => h("div", { class: wide ? "wide" : null }, h("dt", null, label), h("dd", null, text))));
}
/** The speed while it ran. Returns the chart, so that it can be put away. */
export function detailPlot(d: RequestDetail, host: HTMLElement): Plot | null {
  if (!d.curve) return null;
  const p = new Plot(host, { color: GEN, unit: "tok/s", what: "Speed", digits: 0 });
  p.set({ curve: d.curve, from: d.from, to: d.to, facts: null });
  const v = Array.from(d.curve.v).filter((q) => q === q);
  if (v.length > 2) host.append(h("span", { class: "plot-range" }, `${fmtRate(Math.min(...v))} to ${fmtRate(Math.max(...v))} tok/s`));
  return p;
}
export async function inspect(t: number, at: HTMLElement | { x: number; y: number }): Promise<void> {
  const d = await ask<RequestDetail>({ about: "request", t });
  if (!d) return;
  let plot: Plot | null = null;
  const host = h("div", { class: "inspect-plot" }), who = d.items.find(([k]) => k === "Sent by")?.[1] ?? "Main", p = pop(at, "inspect", "Request", [
    h("header", null, h("h3", null, who), h("span", { class: "sub" }, `${when(d.from)}, ${duration((d.to - d.from) / 1000)}`), h("button", { class: "plain", "aria-label": "Close", onclick: () => p.close() }, icon("close", 14))),
    d.slow && h("p", { class: "note warn" }, d.slow), host, detailItems(d, ["Started", "Sent by"]),
    h("div", { class: "row" }, h("button", { class: "ghost", onclick: () => { const pad = Math.max(500, (d.to - d.from) * 0.15); setRange(d.from - pad, d.to + pad); p.close(); } }, "Zoom to it"), h("button", { class: "ghost", onclick: () => { addPin(d.to, "Request", duration((d.to - d.from) / 1000)); p.close(); } }, "Pin its end")),
  ], () => { plot?.remove(); pointAt(null); });
  /* it was open there already, and is closed now */
  if (!p.box.isConnected) return;
  plot = detailPlot(d, host);
  if (!plot) host.remove();
  pointAt({ t });
}
