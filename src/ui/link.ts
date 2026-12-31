/* What belongs together is lit up together: the requests and the conversations behind the moment or the stretch that
 * the pointer is at, wherever they are shown. */
import type { Id } from "../shared/protocol.ts";
import { Signal } from "./dom.ts";
import { hover, on, state } from "./state.ts";

export const linked = { times: new Set<number>(), talks: new Set<Id>(), /** How many requests that are: two may have begun in the same moment. */ many: 0, changed: new Signal() };
let sign = "";
function look(): void {
  const s = hover.span, times: number[] = [], talks: Id[] = [], own = new Set<number>();
  if (s) { times.push(...s.rows); talks.push(...s.talks); }
  else if (hover.t !== null && state.frame) {
    /* the requests that were running at that moment */
    const { refs, lanes, from } = state.frame, t = hover.t;
    for (const l of lanes) for (let k = 0; k < l.kinds.length; k++) if (l.refs[k]! >= 0 && l.spans[k * 2]! + from <= t && l.spans[k * 2 + 1]! + from >= t) { own.add(l.refs[k]!); times.push(refs[l.refs[k]!]!.t); if (l.ids.length === 1) talks.push(l.ids[0]!); }
  }
  const now = times.join() + "/" + talks.join();
  linked.many = s ? s.rows.length : own.size;
  if (now === sign) return;
  sign = now;
  linked.times = new Set(times);
  linked.talks = new Set(talks);
  linked.changed.tell();
}
on.hover.on(look);
