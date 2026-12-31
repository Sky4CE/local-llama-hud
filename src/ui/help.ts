/* The keys, and what can be done with the mouse. */
import { h } from "./dom.ts";
import { icon } from "./icons.ts";

const LIST: [string, [string, string][]][] = [
  ["Time", [["R", "the last run"], ["1 … 9, 0", "one minute up to two days"], ["← →", "step through the chart"], ["Shift ← →", "move through time"], ["+ −", "zoom"], ["Enter", "pin the moment"], ["Esc", "back to the present"]]],
  ["Page", [["Space", "pause"], ["F", "only the large chart"], ["[ ]", "the next large chart"], ["?", "this card"]]],
  ["Mouse", [["Click", "pin a moment, or open a request"], ["Drag", "zoom into a stretch of time"], ["Alt + drag", "turn the large chart in 3D"], ["Double-click", "back to the present"], ["Wheel", "zoom, in a large chart"], ["Pinch, Ctrl + wheel", "zoom, on the page"], ["Sideways", "move through time"]]],
];
export function help(): void {
  const old = document.querySelector<HTMLDialogElement>("dialog.help");
  if (old) { old.close(); return; }
  const box = h("dialog", { class: "ask help", "aria-label": "Keys and hints" }, h("header", null, h("h3", null, "Keys and hints"), h("button", { class: "plain", "aria-label": "Close", onclick: () => box.close() }, icon("close"))),
    h("div", { class: "help-lists" }, LIST.map(([title, rows]) => h("section", null, h("h4", null, title), h("dl", null, rows.map(([k, v]) => h("div", null, h("dt", null, k), h("dd", null, v))))))),
    h("p", { class: "note" }, "In the timeline the height of a bar is the speed of that request, all on the same scale. In 3D its depth is the context of whoever wrote it. One moving dot is one token."),
    h("p", { class: "note" }, "Version " + (document.querySelector<HTMLMetaElement>("meta[name=version]")?.content ?? "unknown")));
  box.addEventListener("close", () => box.remove());
  box.addEventListener("pointerdown", (e) => { if (e.target === box) box.close(); });
  document.body.append(box);
  box.showModal();
}
