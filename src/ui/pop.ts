/* Small cards over the page. The browser closes them by itself at Esc or a click beside them. */
import { h, type Child } from "./dom.ts";

export interface Pop { box: HTMLElement; close: () => void }
let open: HTMLElement | null = null, opener: unknown = null;
/** Under an element, or at a point of the window. */
export function pop(at: Element | { x: number; y: number }, name: string, label: string, content: readonly Child[], closed?: () => void): Pop {
  /* the button itself: what is written on it may have changed meanwhile */
  const again = open?.dataset["pop"] === name && (opener === at || (!(opener instanceof Element && opener.isConnected) && open.dataset["at"] === place(at)));
  open?.hidePopover();
  if (again) return { box: h("div"), close: () => {} };
  const box = h("div", { class: "pop " + name, popover: "auto", role: "dialog", "aria-label": label, "data-pop": name, "data-at": place(at) }, content);
  const gone = new AbortController();
  /* what lies outside an open dialog cannot be used */
  (document.querySelector("dialog[open]") ?? document.body).append(box);
  box.addEventListener("toggle", (e) => { if (e.newState === "closed") { box.remove(); gone.abort(); if (open === box) open = null; closed?.(); } });
  /* with its button named the next Tab goes into it, wherever it stands in the page */
  if (at instanceof HTMLElement) box.showPopover({ source: at }); else box.showPopover();
  open = box;
  opener = at;
  fit(box, at);
  /* what comes in later makes it larger */
  const watch = new ResizeObserver(() => (box.isConnected ? fit(box, at) : watch.disconnect()));
  watch.observe(box);
  window.addEventListener("resize", () => fit(box, at), { signal: gone.signal });
  return { box, close: () => { if (box.isConnected) box.hidePopover(); } };
}
const place = (at: Element | { x: number; y: number }): string => (at instanceof Element ? at.className + at.id + at.textContent?.slice(0, 20) : Math.round(at.x) + "," + Math.round(at.y));
/** Where its button was seen last: it may have been made anew meanwhile. */
let seen = new DOMRect();
function fit(box: HTMLElement, at: Element | { x: number; y: number }): void {
  if (!(at instanceof Element)) seen = new DOMRect(at.x, at.y, 0, 0); else if (at.isConnected) seen = at.getBoundingClientRect();
  const r = seen, w = box.offsetWidth, height = box.offsetHeight, below = r.bottom + 6 + height <= innerHeight - 4;
  box.style.left = Math.max(4, Math.min(innerWidth - w - 4, at instanceof Element ? r.right - w > 8 && r.left + w > innerWidth - 8 ? r.right - w : r.left : r.left + 10)) + "px";
  box.style.top = Math.max(4, below ? r.bottom + 6 : Math.min(innerHeight - height - 4, r.top - height - 6 > 4 ? r.top - height - 6 : innerHeight - height - 4)) + "px";
}

/** A question in the middle of the window. Resolves with whether it was confirmed. */
export function dialog(title: string, body: readonly Child[], ok: string, act: () => void, danger = false): void {
  const box = h("dialog", { class: "ask", "aria-label": title }), form = h("form", { method: "dialog", onsubmit: () => act() }, h("h3", null, title), body, h("div", { class: "row end" }, h("button", { type: "button", onclick: () => box.close() }, "Cancel"), h("button", { type: "submit", class: danger ? "danger" : "main" }, ok)));
  box.append(form);
  box.addEventListener("close", () => box.remove());
  box.addEventListener("pointerdown", (e) => { if (e.target === box) box.close(); });
  document.body.append(box);
  box.showModal();
  box.querySelector<HTMLInputElement>("input")?.focus();
}
