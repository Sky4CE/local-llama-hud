/* What the electricity costs, and what the same tokens would cost at a cloud provider. */
import { money } from "../shared/format.ts";
import { h, recall, remember, Signal } from "./dom.ts";
import { dialog } from "./pop.ts";
import { hasMonitor } from "./state.ts";

interface Cloud { in: number; out: number; cache: number | null; cur: string }
const read = <T>(key: string, good: (v: T) => boolean): T | null => { try { const v = JSON.parse(recall(key) ?? "null") as T | null; return v && good(v) ? v : null; } catch { return null; } };
export const prices = {
  power: read<{ v: number; cur: string }>("local-llama-hud-price", (p) => p.v > 0), cloud: read<Cloud>("local-llama-hud-cloud", (c) => c.in > 0 || c.out > 0), changed: new Signal(), /** How often they were changed. */ version: 0,
};
export const powerCost = (wh: number): string | null => (prices.power ? money(wh / 1000 * prices.power.v, prices.power.cur) : null);
export const cloudCost = (x: { gen: number; read: number; cached: number }): string | null => {
  const c = prices.cloud;
  return c && money((x.gen * c.out + x.read * c.in + x.cached * (c.cache ?? c.in)) / 1e6, c.cur);
};
export function askPrices(): void {
  const field = (label: string, value: number | null | undefined, example: string) => { const input = h("input", { type: "text", inputmode: "decimal", size: "8", value: value ?? "", placeholder: example }); return { input, row: h("label", { class: "field" }, h("span", null, label), input) }; };
  const money_ = (label: string, value: string) => { const input = h("input", { type: "text", size: "4", maxlength: "4", value }); return { input, row: h("label", { class: "field" }, h("span", null, label), input) }; };
  const { power: p, cloud: c } = prices, power = field("Price per kWh", p?.v, "e.g. 0.15"), cur = money_("Currency", p?.cur ?? "€"), inp = field("Input", c?.in, "e.g. 1.00"), cache = field("Cached input", c?.cache, "as input"), out = field("Output", c?.out, "e.g. 5.00"), cur2 = money_("Currency", c?.cur ?? "$");
  const num = (i: HTMLInputElement): number | null => { const n = parseFloat(i.value.replace(",", ".")); return n >= 0 ? n : null; };
  dialog("Prices", [
    hasMonitor ? h("fieldset", null, h("legend", null, "Electricity"), power.row, cur.row, h("p", { class: "note" }, "For the cost of what the GPU uses. Leave empty to hide it.")) : null,
    h("fieldset", null, h("legend", null, "Cloud, per million tokens"), inp.row, cache.row, out.row, cur2.row, h("p", { class: "note" }, "What the same tokens would cost at a cloud provider. An agent takes most of its tokens from the cache, so the price of cached input matters most.")),
  ], "Save", () => {
    const v = num(power.input), a = num(inp.input), b = num(out.input);
    if (hasMonitor) prices.power = v ? { v, cur: cur.input.value.trim() } : null;
    prices.cloud = a || b ? { in: a ?? 0, out: b ?? 0, cache: num(cache.input), cur: cur2.input.value.trim() } : null;
    remember("local-llama-hud-price", prices.power && JSON.stringify(prices.power));
    remember("local-llama-hud-cloud", prices.cloud && JSON.stringify(prices.cloud));
    prices.version++;
    prices.changed.tell();
  });
}
