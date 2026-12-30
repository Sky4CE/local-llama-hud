/* Everything that can be done with the keyboard. */
import { toggleFocus } from "./bar.ts";
import { grown } from "./full.ts";
import { help } from "./help.ts";
import { largeOpen, nextLarge, pinLarge, stepLarge } from "./large.ts";
import { pinHere, step } from "./stage.ts";
import { clearRange, hover, panTime, PERIODS, setHover, setPaused, setPeriod, setView, state, view, zoomBack, zoomedOver, zoomTime } from "./state.ts";

export function listenKeys(): void {
  /* what was clicked with the mouse does not keep the keys: Space is the pause again, Enter pins */
  document.addEventListener("click", (e) => { const n = e.detail ? (e.target as Element).closest<HTMLElement>("button, summary, tr") : null; if (n && n === document.activeElement) n.blur(); });
  document.addEventListener("keydown", (e) => {
    const at = e.target as HTMLElement;
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName) || at.isContentEditable) return;
    if (document.querySelector("dialog[open].ask")) { if (e.key === "?") help(); return; }
    /* a card that is as large as the window has no crosshair of its own, and the one behind it is not meant */
    const card = grown(), press = /^(BUTTON|SUMMARY|A)$/.test(at.tagName) || at.getAttribute("role") === "separator", on = (f: () => void) => { e.preventDefault(); f(); }, zoom = (by: number) => on(() => (card?.zoom ? card.zoom(by) : zoomTime(by, 1)));
    if (e.key === " " && !press) on(() => setPaused(!state.paused));
    else if (e.key === "Escape") {
      /* a dialog or a card closes by itself, and what is behind it stays. One step after the other: first back to the time, or to all the hours, it was opened with */
      if (document.querySelector("dialog[open], .pop:popover-open")) { if (document.querySelector(".pop:popover-open")) return; if (zoomedOver()) on(zoomBack); else if (card?.back?.()) e.preventDefault(); return; }
      const over = hover.t !== null;
      if (over) setHover(null);
      if (view.range) clearRange(); else if (over) return; else if (view.only !== null) setView({ only: null }); else if (document.body.classList.contains("focus")) toggleFocus();
    }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") on(() => { const by = e.key === "ArrowLeft" ? -1 : 1; if (e.shiftKey) { if (!card || card.periods) panTime(by * 0.25); } else if (card) return; else if (largeOpen()) stepLarge(by); else step(by); });
    else if (e.key === "+" || e.key === "=") zoom(0.7);
    else if (e.key === "-" || e.key === "_") zoom(1 / 0.7);
    else if (e.key === "Enter" && !press && !card) on(largeOpen() ? pinLarge : pinHere);
    else if (e.key === "[" || e.key === "]") { if (largeOpen()) on(() => nextLarge(e.key === "[" ? -1 : 1)); }
    else if (e.key === "?") on(help);
    else if (/^[rR]$/.test(e.key)) on(() => setPeriod("run"));
    else if (/^[fF]$/.test(e.key) && !document.querySelector("dialog[open]")) on(toggleFocus);
    else if (/^\d$/.test(e.key)) on(() => setPeriod(PERIODS[(Number(e.key) + 9) % 10][0]));
  });
}
