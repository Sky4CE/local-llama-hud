/* Tables whose rows stay what they are when the figures change, with details that unfold below a row. */
import { h, keyed, setAttr, type Children } from "./dom.ts";

export interface Column { key?: string; name: string; hint?: string; class?: string }
export interface Line {
  key: string; cells: Children[]; class?: string; title?: string;
  /** What unfolds below it, or what a click does. */
  open?: () => { node: HTMLElement; gone?: () => void }; click?: () => void; pressed?: boolean;
  sign: string;
}
export class Grid {
  readonly node = h("div", { class: "table-box" });
  private readonly body = h("tbody");
  private readonly head = h("tr");
  private readonly unfolded = new Map<string, { row: HTMLElement; gone?: (() => void) | undefined }>();
  private lines: Line[] = [];
  onPoint: ((key: string | null) => void) | null = null;
  onSort: ((key: string) => void) | null = null;
  constructor(name: string, private readonly empty: string) {
    this.node.append(h("table", { "aria-label": name }, h("thead", null, this.head), this.body));
    let was: string | null = null;
    const point = (key: string | null) => { if (key !== was) { was = this.pointed = key; this.onPoint?.(key); } };
    this.body.addEventListener("pointerover", (e) => point((e.target as Element).closest<HTMLElement>("tr[data-key]")?.dataset.key ?? null));
    this.body.addEventListener("pointerleave", () => point(null));
    this.body.addEventListener("click", (e) => {
      const target = e.target as Element, row = target.closest<HTMLElement>("tr[data-key]");
      if (!row || target.closest("button, a, input") || String(getSelection())) return;
      this.act(row.dataset.key!);
    });
    this.body.addEventListener("keydown", (e) => {
      const row = e.target as HTMLElement;
      if (row.tagName !== "TR") return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); this.act(row.dataset.key!); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        let to = row as Element | null;
        do to = e.key === "ArrowDown" ? to!.nextElementSibling : to!.previousElementSibling; while (to && !(to as HTMLElement).dataset.key);
        if (to) { e.preventDefault(); e.stopPropagation(); (to as HTMLElement).focus(); }
      }
    });
  }
  private act(key: string): void {
    const line = this.lines.find((l) => l.key === key);
    if (line?.click) line.click(); else if (line?.open) this.toggle(key, line);
  }
  private toggle(key: string, line: Line): void {
    const row = this.row(key), old = this.unfolded.get(key);
    if (!row) return;
    if (old) { old.gone?.(); old.row.remove(); this.unfolded.delete(key); setAttr(row, "aria-expanded", "false"); return; }
    /* one at a time: the table stays short */
    for (const k of [...this.unfolded.keys()]) { const l = this.lines.find((q) => q.key === k); if (l) this.toggle(k, l); }
    const { node, gone } = line.open!(), detail = h("tr", { class: "detail" }, h("td", { colspan: this.head.children.length }, node));
    row.after(detail);
    this.unfolded.set(key, { row: detail, gone });
    setAttr(row, "aria-expanded", "true");
  }
  /** Rows that belong to what the pointer is at somewhere else. */
  mark(on: (key: string) => boolean): void { this.lit = on; for (const n of this.body.children) { const { key } = (n as HTMLElement).dataset; if (key !== undefined) n.classList.toggle("linked", key !== this.pointed && on(key)); } }
  private lit: (key: string) => boolean = () => false;
  private pointed: string | null = null;
  private row = (key: string): HTMLElement | null => { for (const n of this.body.children) if ((n as HTMLElement).dataset.key === key) return n as HTMLElement; return null; };
  columns(list: Column[], sort?: { key: string; down: boolean }): void {
    const sign = JSON.stringify([list, sort]);
    if (this.head.dataset.sign === sign) return;
    this.head.dataset.sign = sign;
    this.head.replaceChildren(...list.map((c) => {
      const on = !!c.key && sort?.key === c.key;
      return h("th", { class: c.class, title: c.hint, scope: "col", "aria-sort": on ? (sort!.down ? "descending" : "ascending") : null }, c.key && this.onSort ? h("button", { onclick: () => this.onSort!(c.key!) }, c.name) : c.name);
    }));
  }
  set(lines: Line[]): void {
    this.lines = lines;
    for (const [k, u] of this.unfolded) { u.row.remove(); if (!lines.some((l) => l.key === k)) { u.gone?.(); this.unfolded.delete(k); } }
    const rows = lines.length ? lines : [{ key: "none", sign: this.empty, cells: [], class: "none" }];
    keyed(this.body, rows, (l) => l.key, (l) => l.sign, (l) => {
      if (l.class === "none") return h("tr", { class: "none" }, h("td", { colspan: Math.max(1, this.head.children.length) }, this.empty));
      return h("tr", { class: l.class, title: l.title, tabindex: l.open || l.click ? "0" : null, "aria-expanded": l.open ? String(this.unfolded.has(l.key)) : l.pressed === undefined ? null : String(l.pressed) }, l.cells.map((c) => h("td", null, c)));
    });
    for (const [k, u] of this.unfolded) this.row(k)?.after(u.row);
    this.mark(this.lit);
  }
}
