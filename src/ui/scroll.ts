/* Scrollbars that take no room. Where those of the system would push the tiles aside (Windows), they are hidden
 * and thin ones lie over the page, as on a Mac: while something moves, beside the list under the pointer, and at
 * the edge of the window. */
import { h } from "./dom.ts";

type Axis = "y" | "x";
interface Bars { y: HTMLElement; x: HTMLElement; per: { y: number; x: number }; until: number; held: boolean; at: string }
const root = document.documentElement, bars = new Map<HTMLElement, Bars>();
let under: HTMLElement[] = [], timer = 0;
const ours = (): boolean => root.classList.contains("own-bars");
/** How far it can be moved, 0 = not at all. */
function room(box: HTMLElement, axis: Axis): number {
  const more = axis === "y" ? box.scrollHeight - box.clientHeight : box.scrollWidth - box.clientWidth;
  if (more < 4) return 0;
  return box === root || /auto|scroll/.test(getComputedStyle(box)[axis === "y" ? "overflowY" : "overflowX"]) ? more : 0;
}
function make(box: HTMLElement, axis: Axis, b: { per: Bars["per"]; held: boolean; until: number }): HTMLElement {
  const bar = h("div", { class: `bar-thumb ${axis}${box === root ? " page" : ""}`, "aria-hidden": "true", hidden: true }), side = axis === "y" ? "scrollTop" : "scrollLeft", point = axis === "y" ? "clientY" : "clientX";
  bar.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const from = e[point], begin = box[side], move = (m: PointerEvent) => { box[side] = begin + (m[point] - from) * b.per[axis]; };
    b.held = true;
    bar.classList.add("held");
    bar.addEventListener("pointermove", move);
    bar.addEventListener("lostpointercapture", () => { bar.removeEventListener("pointermove", move); bar.classList.remove("held"); b.held = false; b.until = Date.now() + 700; }, { once: true });
  });
  if (box !== root) bar.addEventListener("wheel", (e) => { e.preventDefault(); const k = e.deltaMode === 1 ? 16 : 1; box.scrollBy(e.deltaX * k, e.deltaY * k); }, { passive: false });
  return bar;
}
/** In the empty edge of its card; without such an edge over the last pixels of the list. */
function place(box: HTMLElement, b: Bars): void {
  const home = box === root ? document.body : box.parentElement;
  if (!home) return;
  const r = box.getBoundingClientRect(), p = home.getBoundingClientRect();
  for (const axis of ["y", "x"] as const) {
    const bar = b[axis], more = room(box, axis), up = axis === "y";
    if (bar.hidden !== !more) bar.hidden = !more;
    if (!more) continue;
    if (bar.parentNode !== home) home.append(bar);
    let begin: number, long: number, across: number | null = null;
    if (box === root) { begin = 2; long = up ? (document.querySelector("footer.bar")?.getBoundingClientRect().top ?? innerHeight) - 4 : innerWidth - 4; }
    else {
      if (getComputedStyle(home).position === "static") home.style.position = "relative";
      const edge = up ? p.right - r.right - home.clientLeft : p.bottom - r.bottom - home.clientTop, middle = edge >= 4 && edge <= 20 ? edge / 2 : -4, left = r.left - p.left - home.clientLeft + home.scrollLeft, top = r.top - p.top - home.clientTop + home.scrollTop;
      begin = up ? top : left;
      long = up ? r.height : r.width;
      across = (up ? left + r.width : top + r.height) + middle - 8;
    }
    const seen = up ? box.clientHeight : box.clientWidth, size = Math.min(long, Math.max(24, long * seen / (seen + more))), at = Math.min(1, Math.max(0, (up ? box.scrollTop : box.scrollLeft) / more));
    b.per[axis] = more / Math.max(1, long - size);
    bar.style[up ? "top" : "left"] = (begin + (long - size) * at).toFixed(1) + "px";
    bar.style[up ? "height" : "width"] = size.toFixed(1) + "px";
    if (across !== null) bar.style[up ? "left" : "top"] = across.toFixed(1) + "px";
  }
}
function reveal(box: HTMLElement, ms: number): Bars {
  let b = bars.get(box);
  if (!b) { const own = { per: { y: 1, x: 1 }, until: 0, held: false, at: "" } as Bars; own.y = make(box, "y", own); own.x = make(box, "x", own); bars.set(box, b = own); }
  b.until = Math.max(b.until, Date.now() + ms);
  keep();
  timer ||= window.setInterval(keep, 200);
  return b;
}
function keep(): void {
  const now = Date.now();
  let any = false;
  for (const [box, b] of bars) {
    const here = box.isConnected && ours(), on = here && (b.held || b.until > now || under.includes(box) || b.y.matches(":hover") || b.x.matches(":hover"));
    if (on) { any = true; place(box, b); }
    b.y.classList.toggle("on", on);
    b.x.classList.toggle("on", on);
    if (!here) { b.y.remove(); b.x.remove(); bars.delete(box); }
  }
  if (!any && timer) { clearInterval(timer); timer = 0; }
}
export function ownScrollbars(): void {
  const probe = h("div", { class: "bar-probe" }), check = () => { document.body.append(probe); root.classList.toggle("own-bars", probe.offsetWidth > probe.clientWidth); probe.remove(); };
  check();
  /* macOS changes them when a mouse is connected */
  window.addEventListener("resize", check);
  window.addEventListener("focus", check);
  document.addEventListener("scroll", (e) => {
    if (!ours()) return;
    const box = e.target === document ? root : (e.target as HTMLElement), at = box.scrollTop + "|" + box.scrollLeft;
    if (bars.get(box)?.at === at) return;
    reveal(box, 900).at = at;
  }, { capture: true, passive: true });
  document.addEventListener("pointerover", (e) => {
    const from = e.target as Element;
    if (!ours() || from.closest?.(".bar-thumb")) return;
    const over: HTMLElement[] = [];
    for (let n = from as HTMLElement | null; n && n !== document.body && n !== root; n = n.parentElement) if (n instanceof HTMLElement && (n.scrollHeight - n.clientHeight >= 4 || n.scrollWidth - n.clientWidth >= 4) && (room(n, "y") || room(n, "x"))) over.push(n);
    for (const box of under) if (!over.includes(box)) { const b = bars.get(box); if (b) b.until = Date.now() + 500; }
    under = over;
    for (const box of over) reveal(box, 0);
  }, { passive: true });
  document.addEventListener("pointermove", (e) => { if (ours() && innerWidth - e.clientX <= 16) reveal(root, 700); }, { passive: true });
  root.addEventListener("pointerleave", () => { under = []; });
  setTimeout(() => { if (ours()) reveal(root, 1500); }, 1500);
}
