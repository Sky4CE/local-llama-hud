import { vi } from "vitest";
import type { FromEngine, ToEngine } from "../src/shared/protocol.ts";
import type { Tab, World } from "./world.ts";

/* The whole page in a made-up browser (happy-dom), with the real engine behind it and the clock of a World: what one tells the other goes over as always.
 * A canvas notes what is drawn on it instead of drawing it, and everything that asks for its size is told one. A test file that uses it begins with
 * "@vitest-environment happy-dom". */

/** What is drawn: every text with its place, and how often each command was given. */
export class Drawn {
  readonly texts: { text: string; x: number; y: number }[] = [];
  readonly calls = new Map<string, number>();
  readonly context: CanvasRenderingContext2D;
  constructor(canvas: HTMLCanvasElement) {
    const known: Record<string, unknown> = {
      canvas, measureText: (s: string) => ({ width: s.length * 5.6 }), getTransform: () => ({ a: 1 }),
      createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }),
      fillText: (text: string, x: number, y: number) => { this.texts.push({ text, x, y }); },
      clearRect: () => { this.texts.length = 0; },
    }, set: Record<string, unknown> = {};
    this.context = new Proxy({}, {
      get: (_t, name: string) => {
        const f = known[name] ?? set[name] ?? (() => {});
        if (typeof f !== "function") return f;
        return (...x: unknown[]): unknown => {
          this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
          /* a canvas of the browser silently draws nothing then, and nobody would know why */
          for (const v of x) if (typeof v === "number" && Number.isNaN(v)) throw new Error(`${name}(${x.join(", ")}): not a number`);
          return (f as (...x: unknown[]) => unknown)(...x);
        };
      },
      set: (_t, name: string, value) => { set[name] = value; return true; },
    }) as unknown as CanvasRenderingContext2D;
  }
}
const drawings = new WeakMap<HTMLCanvasElement, Drawn>();
/** What the pages before this one have asked document and window to tell them: they are closed. */
const heard: (() => void)[] = [], hearing = new Map<EventTarget, EventTarget["addEventListener"]>();
function hearAnew(): void {
  for (const off of heard.splice(0)) off();
  for (const target of [document, window, document.documentElement] as EventTarget[]) {
    const add = hearing.get(target) ?? target.addEventListener.bind(target);
    hearing.set(target, add);
    target.addEventListener = (type: string, f: EventListenerOrEventListenerObject | null, o?: AddEventListenerOptions | boolean) => { add(type, f, o); heard.push(() => target.removeEventListener(type, f, o)); };
  }
}
/** What was there before this file has put something in its place. */
const own: Record<string, (this: unknown, s: string) => unknown> = {};
/** The browser closes a card by itself when something beside it is clicked, or another one is opened. */
function shut(but: Element | null = null): void { for (const card of document.querySelectorAll<HTMLElement>("[data-open]")) if (!but || !card.contains(but)) card.hidePopover(); }
/** And at Esc the uppermost card or dialog, unless the page says no. */
function escape(): void {
  if (document.querySelector("[data-open]")) { shut(); return; }
  const top = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
  if (top?.dispatchEvent(new Event("cancel", { cancelable: true }))) top.close();
}
export const drawn = (canvas: Element | null): Drawn => { const d = canvas && drawings.get(canvas as HTMLCanvasElement); if (!d) throw new Error("nothing was ever drawn there"); return d; };

/** How large the parts of the page are: happy-dom lays nothing out. */
const SIZES: [selector: string, w: number, h: number][] = [[".stage-window", 1000, 380], [".map-box", 480, 250], [".large-plot", 1500, 700], [".kpi-chart", 110, 40], [".sensor-tile", 230, 46], [".strips", 460, 600], [".kpis", 1240, 140], [".sensor-tiles", 460, 190], [".task-plot", 700, 132], [".inspect-plot", 380, 54]];
export function sizeOf(node: Element): [w: number, h: number] {
  for (let n: Element | null = node; n; n = n.parentElement) for (const [selector, w, h] of SIZES) if (n.matches(selector)) return [w, h];
  return [600, 300];
}

export interface Shown {
  tab: Tab["engine"]; $: (selector: string) => HTMLElement; $$: (selector: string) => HTMLElement[]; text: (selector: string) => string;
  /** As somebody would do it. `at` = from the left and from the top of the element. */
  press: (key: string, more?: KeyboardEventInit) => void; click: (node: Element | string) => void; /** With the keyboard: it is reached with Tab, then Enter. */ enter: (node: Element | string) => void; point: (node: Element | string, type: string, x: number, y: number, more?: PointerEventInit) => void;
  /** It is scrolled far out of the window, or back into it. */
  near: (node: Element | string, isIntersecting: boolean) => void;
  hud: { state: typeof import("../src/ui/state.ts").state; view: typeof import("../src/ui/state.ts").view; hover: typeof import("../src/ui/state.ts").hover };
  /** What the page has told the engine. */
  told: ToEngine[];
}
export interface Address { search?: string; hash?: string; store?: Record<string, string>; /** false = a browser that allows none: the page runs the engine itself. */ worker?: boolean }
/** `search` = what stands behind the address of the page; by default a server and its sensors. */
export async function show(world: World, { search = "?server=http://server&monitor=http://monitor", hash = "", store = {}, worker = true }: Address = {}): Promise<Shown> {
  vi.resetModules();
  hearAnew();
  document.head.replaceChildren(Object.assign(document.createElement("title"), { textContent: "Local Llama HUD" }), Object.assign(document.createElement("link"), { rel: "icon", href: "data:," }));
  document.body.replaceChildren();
  document.body.className = document.documentElement.className = "";
  for (const [k, v] of Object.entries(store)) world.local.set(k, v);
  const began = world.now, source = Object.assign(document.createElement("script"), { id: "engine", type: "text/plain", textContent: "/* the engine */" }), told: ToEngine[] = [];
  document.body.append(source);
  const list = () => [...world.local.keys()];
  vi.stubGlobal("localStorage", { getItem: (k: string) => world.local.get(k) ?? null, setItem: (k: string, v: string) => { world.local.set(k, String(v)); }, removeItem: (k: string) => { world.local.delete(k); }, key: (i: number) => list()[i] ?? null, get length() { return world.local.size; } });
  vi.stubGlobal("location", { search, hash, protocol: "file:", href: "file:///index.html" + search, reload: vi.fn() });
  vi.stubGlobal("performance", { now: () => world.now - began });
  vi.stubGlobal("requestAnimationFrame", (f: (t: number) => void) => setTimeout(() => f(world.now - began), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => world.cancel(id));
  vi.stubGlobal("reportError", (e: unknown) => { console.error(e); });
  vi.stubGlobal("Path2D", class { moveTo() {} lineTo() {} closePath() {} });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:engine" }));
  vi.stubGlobal("ResizeObserver", class {
    readonly tell: (entries: object[]) => void;
    constructor(tell: (entries: object[]) => void) { this.tell = tell; }
    observe(target: Element) { const [width, height] = sizeOf(target); world.later(1, () => { if (target.isConnected) this.tell([{ target, contentRect: { width, height } }]); }); }
    unobserve() {}
    disconnect() {}
  });
  const watching: ((entries: object[]) => void)[] = [];
  vi.stubGlobal("IntersectionObserver", class { constructor(tell: (entries: object[]) => void) { watching.push(tell); } observe() {} unobserve() {} });
  /* what happy-dom does not know */
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) { let d = drawings.get(this); if (!d) drawings.set(this, d = new Drawn(this)); return d.context; } as unknown as HTMLCanvasElement["getContext"];
  Object.assign(Element.prototype, { animate: () => ({ cancel() {} }), setPointerCapture() {}, scrollIntoView: vi.fn() });
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) { shut(); this.setAttribute("data-open", ""); },
    hidePopover(this: HTMLElement) { if (!this.hasAttribute("data-open")) return; this.removeAttribute("data-open"); this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" })); },
  });
  /* the document itself: here it is none of the kind that is called Document */
  for (const [owner, name] of [[document, "querySelector"], [Element.prototype, "matches"]] as const) {
    const f = own[name] ??= (owner as unknown as Record<string, (s: string) => unknown>)[name]!;
    Object.assign(owner, { [name]: function (this: unknown, selector: string) { return f.call(this, selector.replaceAll(":popover-open", "[data-open]")); } });
  }
  for (const name of ["offsetWidth", "clientWidth", "offsetHeight", "clientHeight"] as const) Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: HTMLElement) { return (name === "offsetHeight" && parseFloat(this.style.height)) || sizeOf(this)[name.endsWith("Width") ? 0 : 1]; } });
  /* a list is as long as what is in it says, and nobody scrolls beyond its end */
  const scrolled = new WeakMap<Element, number>(), longest = (n: Element): number => Math.max(n.clientHeight, [...n.children].reduce((sum, c) => sum + (parseFloat((c as HTMLElement).style.height) || 0), 0));
  Object.defineProperties(HTMLElement.prototype, {
    scrollHeight: { configurable: true, get(this: HTMLElement) { return longest(this); } },
    scrollTop: { configurable: true, get(this: HTMLElement) { return scrolled.get(this) ?? 0; }, set(this: HTMLElement, y: number) { scrolled.set(this, Math.max(0, Math.min(y, longest(this) - this.clientHeight))); } },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) { const [w, h] = sizeOf(this); return new DOMRect(0, 0, w, h); };

  const { inside, receive } = await import("../src/engine/main.ts");
  vi.stubGlobal("Worker", class {
    onmessage: ((e: { data: FromEngine }) => void) | null = null;
    constructor() { inside.env.send = (m) => { world.later(1, () => this.onmessage?.({ data: m })); }; }
    postMessage(m: ToEngine) { const own = structuredClone(m); told.push(own); world.later(1, () => receive(own)); }
    terminate() {}
  });
  if (!worker) {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("no worker here"); } });
    vi.stubGlobal("enginePort", undefined);
    /* what the text of the engine would do as soon as it stands in the page, see worker.ts */
    const { head } = document, append = head.append.bind(head);
    head.append = (...nodes) => {
      append(...nodes);
      const { enginePort: port } = globalThis as unknown as { enginePort?: { send: (m: FromEngine) => void; receive?: (m: ToEngine) => void } };
      if (port && !port.receive) { inside.env.send = (m) => { world.later(0, () => port.send(m)); }; port.receive = receive; }
    };
  }
  await import("../src/ui/app.ts");
  const find = (n: Element | string): HTMLElement => { const node = typeof n === "string" ? document.querySelector<HTMLElement>(n) : n as HTMLElement; if (!node) throw new Error("there is no " + String(n)); return node; };
  const seen = (n: Element | string): HTMLElement => { const node = find(n); if (!node.isConnected || node.closest("[hidden]")) throw new Error("nobody can click what is not to be seen: " + (typeof n === "string" ? n : node.outerHTML.slice(0, 80))); return node; };
  /** The button of the mouse is held down. */
  let held = false;
  return {
    tab: inside, told, hud: (globalThis as unknown as { hud: Shown["hud"] }).hud,
    $: find, $$: (selector) => [...document.querySelectorAll<HTMLElement>(selector)], text: (selector) => find(selector).textContent ?? "",
    press: (key, more) => { if ((document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more })) && key === "Escape") escape(); },
    click: (n) => { const node = seen(n); shut(node); node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); },
    enter: (n) => { const node = seen(n); node.focus(); node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 })); },
    near: (n, isIntersecting) => { for (const tell of watching) tell([{ target: find(n), isIntersecting }]); },
    point: (n, type, x, y, more) => {
      const node = find(n);
      if (type === "pointerdown") { held = true; shut(node); } else if (type === "pointerup" || type === "pointercancel") held = false;
      node.dispatchEvent(new PointerEvent(type, { bubbles: !/enter|leave/.test(type), cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: held ? 1 : 0, ...more }));
    },
  };
}
