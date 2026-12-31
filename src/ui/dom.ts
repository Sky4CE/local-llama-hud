/* As little as is needed to build and to update the page. */

export type Child = Node | string | number | null | undefined | false;
export type Children = Child | readonly Children[];
type Listener = { [K in keyof HTMLElementEventMap as `on${K}`]?: (e: HTMLElementEventMap[K]) => void };
type Props = Listener & { class?: string | null | false | undefined; style?: string | null | false | undefined; text?: string; [name: string]: unknown };

export const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T => root.querySelector<T>(selector)!;

function put<T extends Element>(node: T, props: Props | null | undefined, children: readonly Children[]): T {
  for (const k in props) {
    const v = props[k];
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v as EventListener);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(9) as Child[]) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : String(c));
  return node;
}
export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Children[]): HTMLElementTagNameMap[K] => put(document.createElement(tag), props, children);
export const svg = <K extends keyof SVGElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): SVGElementTagNameMap[K] => put(document.createElementNS("http://www.w3.org/2000/svg", tag), props, children);

/** Writes only what has changed: everything else would make the browser lay out the page again. */
export function setText(node: Node, value: string): void {
  const first = node.firstChild;
  if (first && first === node.lastChild && first.nodeType === 3) { if (first.nodeValue !== value) first.nodeValue = value; } else if (first || value) node.textContent = value;
}
export function setAttr(node: Element, name: string, value: string | null): void {
  if (value === null) { if (node.hasAttribute(name)) node.removeAttribute(name); } else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}
export function setTitle(node: Element, value: string): void { setAttr(node, "title", value || null); }
export function setStyle(node: HTMLElement, name: string, value: string): void { if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value); }
export function show(node: HTMLElement, on: boolean): void { if (node.hidden === on) node.hidden = !on; }

/** What somebody can be at with the keyboard. */
const reached = (node: HTMLElement): HTMLElement[] => [...node.querySelectorAll<HTMLElement>("button, a, input, select, summary")];
/** New children in place of the old ones. What had the focus is made anew too, and has it again. */
export function renew(box: HTMLElement, children: readonly HTMLElement[]): void {
  const at = document.activeElement, i = at?.matches(":focus-visible") ? reached(box).indexOf(at as HTMLElement) : -1, text = at?.textContent;
  box.replaceChildren(...children);
  if (i < 0) return;
  /* the one with the same name: others may have come before it */
  const now = reached(box), same = now[i]?.textContent === text ? now[i] : now.find((n) => n.textContent === text);
  (same ?? now[i] ?? now[0])?.focus({ preventScroll: true });
}
/** Rows by key: what is still there stays as it is, so nothing flickers and a selection survives. What has no key belongs to the row above it, and stays there. */
export function keyed<T>(box: HTMLElement, list: readonly T[], key: (x: T) => string, sign: (x: T) => string, make: (x: T, old: HTMLElement | null) => HTMLElement): void {
  const old = new Map<string, HTMLElement>();
  for (let n = box.firstElementChild as HTMLElement | null; n; n = n.nextElementSibling as HTMLElement | null) if (n.dataset["key"] !== undefined) old.set(n.dataset["key"], n);
  /* those that are over go first: else each of the others would be moved past them */
  const keys = new Set(list.map(key));
  for (const [k, n] of old) if (!keys.has(k)) { n.remove(); old.delete(k); }
  let at = box.firstElementChild as HTMLElement | null;
  for (const x of list) {
    while (at && at.dataset["key"] === undefined) at = at.nextElementSibling as HTMLElement | null;
    const k = key(x), s = sign(x), was = old.get(k) ?? null;
    let node = was;
    old.delete(k);
    if (!was || was.dataset["sign"] !== s) { node = make(x, was); node.dataset["key"] = k; node.dataset["sign"] = s; if (was && node !== was) { if (at === was) at = node; replace(was, node); } }
    if (node === at) at = at!.nextElementSibling as HTMLElement | null;
    else { const own = node!.contains(document.activeElement) ? document.activeElement as HTMLElement : null; box.insertBefore(node!, at); own?.focus({ preventScroll: true }); }
  }
  for (const n of old.values()) n.remove();
}

/** One in place of another. Who is at it with the keyboard stays there. */
function replace(was: HTMLElement, now: HTMLElement): void {
  /* what was clicked with the mouse does not keep the keys, see keys.ts */
  const at = document.activeElement, i = at?.matches(":focus-visible") ? [was, ...reached(was)].indexOf(at as HTMLElement) : -1;
  was.replaceWith(now);
  if (i >= 0) ([now, ...reached(now)][i] ?? now).focus({ preventScroll: true });
}

/* What is remembered in this browser. */
export function recall(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
export function remember(key: string, value: string | null): boolean {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); return true; } catch { return false; }
}

/** One thing tells, others listen. */
export class Signal<T = void> {
  private list: ((v: T) => void)[] = [];
  on(f: (v: T) => void): () => void { this.list.push(f); return () => { this.list = this.list.filter((g) => g !== f); }; }
  tell(v: T): void { for (const f of this.list) f(v); }
}
export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* only on a secure page: the old way */ }
  const box = h("textarea", { style: "position:fixed;top:-99px" });
  box.value = text;
  /* what is not in an open dialog cannot be selected */
  ([...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body).append(box);
  box.select();
  let ok = false;
  // oxlint-disable-next-line typescript/no-deprecated -- the only way there is on a page that is not secure
  try { ok = document.execCommand("copy"); } catch { /* then not */ }
  box.remove();
  return ok;
}
