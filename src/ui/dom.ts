/* As little as is needed to build and to update the page. */

export type Child = Node | string | number | null | undefined | false;
export type Children = Child | readonly Children[];
type Listener = { [K in keyof HTMLElementEventMap as `on${K}`]?: (e: HTMLElementEventMap[K]) => void };
type Props = Listener & { class?: string | null | false; style?: string | null | false; text?: string; [name: string]: unknown };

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

/** Rows by key: what is still there stays as it is, so nothing flickers and a selection survives. */
export function keyed<T>(box: HTMLElement, list: readonly T[], key: (x: T) => string, sign: (x: T) => string, make: (x: T, old: HTMLElement | null) => HTMLElement): void {
  const old = new Map<string, HTMLElement>();
  for (let n = box.firstElementChild as HTMLElement | null; n; n = n.nextElementSibling as HTMLElement | null) if (n.dataset.key !== undefined) old.set(n.dataset.key, n);
  let at = box.firstElementChild as HTMLElement | null;
  for (const x of list) {
    const k = key(x), s = sign(x), was = old.get(k) ?? null;
    let node = was;
    old.delete(k);
    if (!was || was.dataset.sign !== s) { node = make(x, was); node.dataset.key = k; node.dataset.sign = s; if (was && node !== was) { if (at === was) at = node; was.replaceWith(node); } }
    if (node === at) at = at!.nextElementSibling as HTMLElement | null; else box.insertBefore(node!, at);
  }
  for (const n of old.values()) n.remove();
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
  document.body.append(box);
  box.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* then not */ }
  box.remove();
  return ok;
}
