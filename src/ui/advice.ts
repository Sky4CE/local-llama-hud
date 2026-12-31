/* Suggestions made from the collected figures, and the dots that lead to them from the figures they are about. */
import type { AdviceRow } from "../shared/protocol.ts";
import { h, keyed, setTitle, show } from "./dom.ts";
import { on, order, state } from "./state.ts";
import { LEVEL } from "./theme.ts";

const list = h("div", { class: "advice-list" });
/** A dot in the title of a tile, as long as there is a suggestion about it. */
export function tipDot(tile: string): HTMLElement {
  const dot = h("button", { class: "tip-dot", hidden: true, "aria-label": "Show the suggestion", onclick: (e) => { e.stopPropagation(); const a = find(); if (a) lead(a.id); } }), find = () => state.advice.find((a) => a.tile === tile);
  on.table.on((name) => {
    if (name !== "advice") return;
    const a = find();
    show(dot, !!a);
    if (a) { dot.style.background = LEVEL[a.level]; setTitle(dot, `${a.title} (${a.value})\nClick for the suggestion`); }
  });
  return dot;
}
function lead(id: string): void {
  const box = [...list.children].find((n) => (n as HTMLElement).dataset["key"] === id) as HTMLDetailsElement | undefined;
  if (!box) return;
  box.open = true;
  box.scrollIntoView({ block: "center", behavior: "smooth" });
  box.animate([{ background: "#24405f" }, { background: "transparent" }], { duration: 1600, easing: "ease-out" });
}
export function buildAdvice(): HTMLElement {
  const node = h("section", { class: "card advice", hidden: true }, h("header", null, h("h2", null, "Suggestions")), list);
  const fill = () => {
    show(node, state.advice.length > 0);
    keyed(list, state.advice, (a) => a.id, (a) => a.value + a.text, (a: AdviceRow, old) => {
      const box = h("details", null, h("summary", null, h("i", { class: "dot", style: `background:${LEVEL[a.level]}` }), h("span", null, a.title), h("em", null, a.value)), h("p", null, a.text), h("p", { class: "todo" }, a.todo), h("button", { class: "link", onclick: () => order({ do: "hideAdvice", id: a.id }) }, "Hide for 30 days"));
      /* a single one is open at once */
      box.open = old instanceof HTMLDetailsElement ? old.open : state.advice.length === 1;
      return box;
    });
  };
  on.table.on((name) => { if (name === "advice") fill(); });
  return node;
}
