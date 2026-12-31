/* A card as large as the window. It is the card itself that goes over the page and comes back to its place, with everything it is and does. */
import { grow } from "./canvas.ts";
import { h, setAttr, setTitle } from "./dom.ts";
import { morph } from "./effects.ts";
import { icon } from "./icons.ts";
import { periodRow } from "./periods.ts";
import { enter, leave, on, view, zoomedOver } from "./state.ts";

export interface Growing {
  /** It shows the chosen period: then the periods stand beside it. */
  periods?: boolean;
  /** The wheel over it. The page behind it cannot be scrolled, so it needs no Ctrl. */
  wheel: (e: WheelEvent, width: number) => void;
  /** What + and − do, if it does not show the chosen period: nearer (below 1) or farther. */
  zoom?: (factor: number) => void;
  /** Esc takes back what the wheel has done, if there is something, and closes only then. */
  back?: () => boolean;
}
let up: Growing | null = null;
/** The one that is as large as the window, for the keys. */
export const grown = (): Growing | null => up;
export function growing(card: HTMLElement, name: string, o: Growing): HTMLElement {
  const header = card.querySelector("header")!, chart = card.querySelector<HTMLElement>(".map-box")!, button = h("button", { class: "plain", onclick: () => (box ? close() : open()) }), periods = o.periods ? periodRow() : null;
  let box: HTMLDialogElement | null = null, place: HTMLElement | null = null;
  const mark = () => { const text = box ? "Back to its place (Esc)" : "As large as the window"; button.replaceChildren(icon(box ? "close" : "large", box ? 16 : 13)); setTitle(button, text); setAttr(button, "aria-label", `${name}: ${text.toLowerCase()}`); };
  /* what is moved to another place in the page never hears that the pointer has left it: its note and all that it has lit up would stay */
  const forget = () => chart.dispatchEvent(new PointerEvent("pointerleave"));
  /* with effects both wait for the browser: a second click or key may have been faster */
  let keys = false;
  const open = () => void morph(card, () => {
    if (box) return box;
    keys = button.matches(":focus-visible");
    forget();
    up = o;
    place = h("div", { class: card.className, style: `height:${card.offsetHeight}px` });
    box = h("dialog", { class: "large full", "aria-label": name, tabindex: "-1" });
    /* the browser lets a page refuse only once in a row */
    box.addEventListener("cancel", (e) => { const stays = e.cancelable && !!o.back?.(); e.preventDefault(); if (!stays) close(); });
    box.addEventListener("pointerdown", (e) => { if (e.target === box) close(); });
    card.replaceWith(place);
    grow(card, true);
    if (periods) { periods.mark(); button.before(periods.node); }
    box.append(card);
    document.body.append(box);
    box.showModal();
    box.focus();
    enter();
    mark();
    return box;
  });
  const close = () => {
    const old = box;
    if (!old) return;
    void morph(old, () => {
      if (box !== old) return card;
      forget();
      up = null;
      o.back?.();
      periods?.node.remove();
      grow(card, false);
      place!.replaceWith(card);
      old.remove();
      box = place = null;
      leave();
      mark();
      if (keys) button.focus({ preventScroll: true });
      return card;
    });
  };
  header.append(button);
  /* a stretch that was clicked is shown by the charts of the page: back to them, if this one does not show it itself */
  on.view.on(() => { if (!box) return; if (periods) periods.mark(); else if (view.range && zoomedOver()) close(); });
  chart.addEventListener("wheel", (e) => { if (box) o.wheel(e, chart.clientWidth); }, { passive: false });
  mark();
  return card;
}
