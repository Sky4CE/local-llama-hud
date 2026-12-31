/* The note beside the pointer. One for the whole page. */
import { h, type Child } from "./dom.ts";

const box = h("div", { class: "tip", role: "status", hidden: true });
let w = 0, height = 0, shown = "";
export interface TipLine { color?: string; name: string; value: string; more?: string; dash?: boolean }
export function tipLines(title: Child, lines: TipLine[], foot = ""): { key: string; make: () => Child[] } {
  return {
    key: JSON.stringify([typeof title === "string" ? title : "", lines, foot]),
    make: () => [h("div", { class: "tip-title" }, title), h("div", { class: "tip-grid" }, lines.map((l) => [h("i", { class: l.dash ? "dash" : null, style: l.color ? `background:${l.color}` : "background:none" }), h("span", null, l.name), h("b", null, l.value), h("em", null, l.more ?? "")])), foot ? h("div", { class: "tip-foot" }, foot) : null],
  };
}
/** Beside a point of the window, on the side where there is room; `over` = rather above it than below. Tells whether that is to the left. */
export function showTip(x: number, y: number, content: { key: string; make: () => Child[] }, over = false): boolean {
  /* an open dialog or card lies over everything that is not in it */
  const home = document.querySelector("dialog[open]") ?? document.querySelector(".pop:popover-open") ?? document.body;
  if (box.parentElement !== home) home.append(box);
  if (content.key !== shown || box.hidden) {
    shown = content.key;
    box.replaceChildren(...(content.make().filter((c) => c) as (Node | string)[]));
    box.hidden = false;
    w = box.offsetWidth;
    height = box.offsetHeight;
  }
  const up = over ? y - 14 - height >= 4 : y + 14 + height > innerHeight - 4, left = x + 16 + w > innerWidth - 4 ? Math.max(4, x - 16 - w) : x + 16, top = Math.max(4, Math.min(innerHeight - height - 4, up ? y - 14 - height : y + 14));
  box.style.transform = `translate(${Math.round(left)}px,${Math.round(top)}px)`;
  return left < x;
}
export function hideTip(): void { if (!box.hidden) { box.hidden = true; shown = ""; } }
