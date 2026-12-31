/* The periods once more, for what lies over the page and its bar. */
import { h, renew } from "./dom.ts";
import { icon } from "./icons.ts";
import { clearRange, periodName, PERIODS, setPeriod, view } from "./state.ts";

export function periodRow(): { node: HTMLElement; mark: () => void } {
  const node = h("div", { class: "segmented periods-too", role: "group", "aria-label": "Period" });
  return { node, mark: () => renew(node, [...[["run", "Last run"] as const, ...PERIODS].map(([p, name]) => h("button", { type: "button", "aria-pressed": String(!view.range && view.period === p), onclick: () => setPeriod(p) }, name)),
    ...(view.range ? [h("button", { type: "button", class: "chip", title: "Back to the present (Esc)", onclick: clearRange }, icon("close", 12), view.range.live ? periodName() : "Selection")] : [])]) };
}
