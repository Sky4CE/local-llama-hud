/* More than the shared context can hold. Several conversations at once may need more room than there is. Then one
 * of them has to pause and is read again later, and so on in turns: the speed drops to a few tokens per
 * second. The page says so while it happens and for a few minutes after, with what helps. */
import { MINUTE } from "../shared/base.ts";
import { sharedContext } from "./context.ts";
import { slotsFresh, watch } from "./live.ts";
import { taskById } from "./stats.ts";
import { agentsOf, mainTask } from "./talks.ts";
import { nameOf, whoRuns } from "./who.ts";
import { runningWork } from "./work.ts";
import type { Id } from "./types.ts";

export const CROWD_STAYS = 3 * MINUTE;
export interface Member { id: Id; name: string; no: number; size: number }
export const crowd = { at: 0, hit: 0, over: 0, need: 0, ctx: 0, list: [] as Member[], agents: 0 };
export function noteCrowd(now: number): void {
  if (!slotsFresh(now)) return;
  const work = runningWork(now).filter((g) => watch.slots.get(g.slot)?.task === g.task), who = whoRuns(work, now), ctx = [...watch.slots.values()][0]?.nCtx ?? 0;
  const list: Member[] = work.map((g) => {
    const w = who.get(g), v = w && typeof w.id === "number" ? taskById(w.id) : undefined, name = w ? nameOf(w) : { name: "Slot " + g.slot, no: 0 };
    return { id: w?.id ?? "slot/" + g.slot, name: name.name, no: name.no, size: Math.max(g.most, g.ctx, g.size || v?.ctx || 0) };
  });
  const need = list.reduce((a, x) => a + x.size, 0), over = sharedContext() && list.length > 1 && need > ctx;
  crowd.over = over ? crowd.over + 1 : 0;                                        /* not when one just takes the place of another */
  if (!ctx || !(work.some((g) => g.held) || now - crowd.hit < 3000 || crowd.over > 2)) return;
  if (now - crowd.at > CROWD_STAYS) Object.assign(crowd, { need: 0, agents: 0 });
  crowd.at = now;
  if (need < crowd.need) return;
  const root = who.size ? mainTask() : null, crew = root ? new Set<Id>([...agentsOf(root).filter((v) => now - v.last < 5 * MINUTE).map((v) => v.id), ...list.filter((x) => x.no > 0).map((x) => x.id)]).size : 0;
  Object.assign(crowd, { need, ctx, list: list.sort((a, b) => a.no - b.no), agents: Math.max(crowd.agents, crew) });
}
/** Limits that fit together: what each agent may grow to before it is summed up, and what is left for the main
 * chat. An answer comes on top of every one of them. */
export function crowdLimits(): { each: number; main: number | null } {
  const { ctx, agents, list } = crowd, answer = Math.min(8000, ctx * 0.02), down = (v: number, step: number) => Math.floor(v / step) * step;
  /* in a small context 10,000 tokens are too much to be rounded away */
  const small = ctx < 100_000, round = (v: number) => (small ? down(v, 1000) : Math.max(10_000, down(v, 5000)));
  if (!agents) return { each: round(ctx * 0.92 / Math.max(2, list.length) - answer), main: null };
  const each = Math.min(80_000, down(ctx * 0.6 / agents, small ? 500 : 5000));
  return { each, main: round(ctx * 0.96 - agents * (each + answer) - answer) };
}
