/* Markdown in two steps: `blocks` finds out what a text is made of, `markdown` makes nodes of the page out of that.
 * Never through HTML text, so nothing a model writes can run. */
import { h } from "./dom.ts";

export type Block =
  | { is: "text"; text: string } | { is: "title"; level: number; text: string } | { is: "code"; lang: string; text: string } | { is: "break" }
  | { is: "quote"; own: Block[] } | { is: "list"; /** Its first number; null = points. */ from: number | null; items: Block[][] } | { is: "table"; side: Side[]; rows: string[][] };
type Side = "" | "center" | "right";

/* ── one line ── */
const indent = (line: string): number => line.length - line.trimStart().length;
/** How often its first character stands at the beginning. */
function repeated(s: string): number { let n = 1; while (n < s.length && s[n] === s[0]) n++; return s ? n : 0; }
/** The signs that open a piece of code. The same or more of them close it. */
function fence(s: string): string { const n = s[0] === "`" || s[0] === "~" ? repeated(s) : 0; return n > 2 ? s.slice(0, n) : ""; }
function isBreak(s: string): boolean { const signs = s.replace(/\s/g, ""); return signs.length > 2 && "-*_".includes(signs[0]!) && repeated(signs) === signs.length; }
function title(s: string): { level: number; text: string } | null {
  const level = s[0] === "#" ? repeated(s) : 0;
  if (!level || level > 6 || !/\s/.test(s[level] ?? "")) return null;
  const words = s.slice(level).trim().split(/\s+(?=#+$)/);                         /* "Title ##" is closed, "C#" is a name */
  return { level, text: /^#+$/.test(words[words.length - 1]!) ? words.slice(0, -1).join("") : words.join("") };
}
/** What stands before an item, "- " or "12. ": how wide it is, and the number. */
function marker(s: string): { wide: number; no: number | null } | null {
  let n = 0;
  while (n < 3 && s[n]! >= "0" && s[n]! <= "9") n++;
  const no = n ? Number(s.slice(0, n)) : null;
  if (!(no === null ? "-*+" : ".)").includes(s[n] || " ") || !/\s/.test(s[n + 1] ?? "") || isBreak(s)) return null;
  return { wide: s.length - s.slice(n + 1).trimStart().length, no };
}
function cells(line: string): string[] {
  const out = [""], s = line.trim();
  for (let i = s[0] === "|" ? 1 : 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") out[out.length - 1]! += s[++i]!;
    else if (s[i] !== "|") out[out.length - 1]! += s[i]!;
    else if (i < s.length - 1) out.push("");
  }
  return out.map((c) => c.trim());
}
/** The line between the head of a table and its rows: where each column is aligned, or null if it is none. */
function sides(line: string | undefined, columns: number): Side[] | null {
  const own = line?.includes("-") ? cells(line) : [];
  return own.length === columns && own.every((c) => /^:?-+:?$/.test(c)) ? own.map((c) => (!c.endsWith(":") ? "" : c[0] === ":" ? "center" : "right")) : null;
}
const isTable = (lines: readonly string[], i: number): boolean => lines[i]!.includes("|") && !!sides(lines[i + 1], cells(lines[i]!).length);
/** Whether something other than more of the same sentence begins with this line. */
const begins = (lines: readonly string[], i: number): boolean => { const s = lines[i]!.trimStart(); return !!fence(s) || s[0] === ">" || !!title(s) || isBreak(s) || !!marker(s) || isTable(lines, i); };

/* ── the whole text ── */
/** Nobody puts so much into one another, but a model that writes one sign without end does. */
const DEEPEST = 30;
export function blocks(lines: readonly string[], depth = 0): Block[] {
  if (depth > DEEPEST) return [{ is: "text", text: lines.join("\n") }];
  const out: Block[] = [];
  let i = 0;
  const take = (fits: (k: number) => boolean): string[] => { const own: string[] = []; while (i < lines.length && fits(i)) own.push(lines[i++]!); return own; };
  while (i < lines.length) {
    const s = lines[i]!.trimStart(), sign = fence(s), head = title(s);
    if (!s) i++;
    else if (sign) {
      i++;
      const own = take((k) => !lines[k]!.trimStart().startsWith(sign));
      i++;
      out.push({ is: "code", lang: /^[^\s`]*/.exec(s.slice(sign.length).trimStart())![0], text: own.join("\n") });
    } else if (isBreak(s)) { i++; out.push({ is: "break" }); }
    else if (head) { i++; out.push({ is: "title", ...head }); }
    else if (s[0] === ">") out.push({ is: "quote", own: blocks(take((k) => lines[k]!.trimStart()[0] === ">").map((l) => l.trimStart().replace(/^> ?/, "")), depth + 1) });
    else if (marker(s)) { const [list, next] = listAt(lines, i, depth + 1); out.push(list); i = next; }
    else if (isTable(lines, i)) {
      const names = cells(lines[i]!), side = sides(lines[i + 1], names.length)!;
      i += 2;
      out.push({ is: "table", side, rows: [names, ...take((k) => lines[k]!.includes("|")).map(cells)] });
    } else { const first = i; out.push({ is: "text", text: take((k) => k === first || (!!lines[k]!.trim() && !begins(lines, k))).join("\n") }); }
  }
  return out;
}
/** An item has everything that stands further in than its sign: more text, code, a list of its own. */
function listAt(lines: readonly string[], i: number, depth: number): [Block, number] {
  const left = indent(lines[i]!), kind = marker(lines[i]!.trimStart())!.no, items: Block[][] = [];
  const filled = (k: number): number => { while (k < lines.length && !lines[k]!.trim()) k++; return k; };
  for (;;) {
    const s = lines[i]!.trimStart(), wide = marker(s)!.wide, own = [s.slice(wide)], text = indent(lines[i]!) + wide;
    for (i++; i < lines.length; i++) {
      const next = filled(i), deep = next < lines.length && indent(lines[next]!) >= left + 2;
      if (deep) own.push(lines[i]!.slice(Math.min(indent(lines[i]!), text)));
      /* a sentence goes on at the edge */
      else if (next === i && own[own.length - 1]!.trim() && !begins(lines, i)) own.push(lines[i]!.trim());
      else break;
    }
    items.push(blocks(own, depth));
    const next = filled(i), m = next < lines.length ? marker(lines[next]!.trimStart()) : null;
    if (!m || indent(lines[next]!) < left || (m.no === null) !== (kind === null)) return [{ is: "list", from: kind, items }, i];
    i = next;
  }
}

/* ── how it looks ── */
/** Text with code, bold, italic, struck out words and links. */
export function inline(text: string): (Node | string)[] {
  const out: (Node | string)[] = [], find = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*(\*[^*\n]+\*|[\s\S]+?)\*\*|~~([\s\S]+?)~~|(?<![\p{L}\p{N}*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\p{L}\p{N}])|(?<![\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])|\[([^\]\n]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)(?:\s[^)]*)?\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/gu;
  let at = 0;
  for (const m of text.matchAll(find)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[2] !== undefined) out.push(h("code", null, m[2]));
    else if (m[3] !== undefined) out.push(h("strong", null, inline(m[3])));
    else if (m[4] !== undefined) out.push(h("s", null, inline(m[4])));
    else if (m[5] ?? m[6]) out.push(h("em", null, inline((m[5] ?? m[6])!)));
    else out.push(h("a", { href: m[8] ?? m[9], target: "_blank", rel: "noopener noreferrer" }, m[7] ? inline(m[7]) : m[9]));
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const TITLES = ["h3", "h4", "h5", "h6"] as const;
function node(b: Block): Node {
  switch (b.is) {
    case "text": return h("p", null, inline(b.text));
    case "title": return h(TITLES[Math.min(b.level, 4) - 1]!, null, inline(b.text));
    case "code": return h("pre", { "data-lang": b.lang || null }, h("code", null, b.text));
    case "break": return h("hr");
    case "quote": return h("blockquote", null, b.own.map(node));
    /* the first words of an item are its own, not a paragraph */
    case "list": return h(b.from === null ? "ul" : "ol", b.from === null || b.from === 1 ? null : { start: b.from }, b.items.map((own) => h("li", null, own.map((q, i) => (!i && q.is === "text" ? inline(q.text) : node(q))))));
    case "table": {
      const row = (tag: "th" | "td", r: string[]) => h("tr", null, b.side.map((side, k) => h(tag, side ? { style: "text-align:" + side } : null, inline(r[k] ?? ""))));
      return h("div", { class: "scroll-x" }, h("table", null, h("thead", null, row("th", b.rows[0]!)), h("tbody", null, b.rows.slice(1).map((r) => row("td", r)))));
    }
  }
}
export const markdown = (source: string): Node[] => blocks(source.replace(/\r/g, "").split("\n")).map(node);

/** The end of the last block that will not change any more while the text is still growing. */
export function settledUntil(text: string, from: number): number {
  let sign = "", end = from;
  for (let at = from, stop = text.indexOf("\n", at); stop >= 0; at = stop + 1, stop = text.indexOf("\n", at)) {
    const s = text.slice(at, stop).trim();
    if (sign) { if (s.startsWith(sign)) sign = ""; } else if (fence(s)) sign = fence(s);
    else if (!s) {
      /* it may still belong to a list before it: another item, or a line further in */
      const rest = text.slice(stop + 1).replace(/^(\s*\n)+/, ""), next = rest.trimStart();
      if (next && indent(rest) < 2 && !/^([-*+]|\d{1,3}([.)]|$))/.test(next)) end = stop + 1;
    }
  }
  return end;
}
