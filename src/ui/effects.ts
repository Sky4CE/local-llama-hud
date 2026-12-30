/* What moves only to be looked at. Off where the graphics card belongs to the model, and for those who have
 * asked their system for less motion; the switch in the header decides otherwise. */
import { recall, remember, Signal } from "./dom.ts";
import { onServer } from "./state.ts";

const KEY = "local-llama-hud-effects", less = matchMedia("(prefers-reduced-motion: reduce)"), saved = recall(KEY);
export const effects = { on: saved ? saved === "on" : !onServer && !less.matches, changed: new Signal() };
const mark = () => document.documentElement.classList.toggle("still", !effects.on);
mark();
export function setEffects(on: boolean): void { effects.on = on; remember(KEY, on ? "on" : "off"); mark(); effects.changed.tell(); }

type Moving = Document & { startViewTransition?: (f: () => void) => { ready: Promise<void>; finished: Promise<void> } };
/** Something becomes something else: the browser moves the one into the other where it can. */
export async function morph(from: HTMLElement | null, change: () => HTMLElement | null): Promise<void> {
  const doc = document as Moving;
  if (!effects.on || !doc.startViewTransition || document.hidden) { change(); return; }
  let to: HTMLElement | null = null;
  if (from) from.style.viewTransitionName = "morph";
  try {
    const moving = doc.startViewTransition(() => { if (from) from.style.viewTransitionName = ""; to = change(); if (to) to.style.viewTransitionName = "morph"; });
    /* another one has begun before this one was over: the change is made all the same */
    moving.ready.catch(() => {});
    await moving.finished;
  } catch { /* the same */ }
  if (to) (to as HTMLElement).style.viewTransitionName = "";
}
