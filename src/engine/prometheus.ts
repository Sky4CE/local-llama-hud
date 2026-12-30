/* The text of /metrics as {name: value}. Only plain numbers are of interest; of the labels only the position of
 * a guessed token counts: "…_per_pos_total#3". */
export function parseMetrics(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (let a = 0; a < text.length;) {
    let b = text.indexOf("\n", a);
    if (b < 0) b = text.length;
    if (text.charCodeAt(a) !== 35 && b > a) {                                    /* not a comment */
      const space = text.lastIndexOf(" ", b - 1), brace = text.indexOf("{", a), labels = brace > 0 && brace < space, position = labels ? /position="(\d+)"/.exec(text.slice(brace, space)) : null;
      const v = Number(text.slice(space + 1, b));
      if (space > a && !Number.isNaN(v)) out[text.slice(a, labels ? brace : space).trimEnd() + (position ? "#" + position[1] : "")] = v;
    }
    a = b + 1;
  }
  return out;
}
