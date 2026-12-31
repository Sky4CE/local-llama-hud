/* Round numbers for axes. */
import { DAY, HOUR, MINUTE, SECOND } from "../shared/base.ts";
import { clock, day, digits, short, stretchAround, weekday } from "../shared/format.ts";

/** The next round number above, so that the scale does not follow every small change. */
export function roundUp(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return (n <= 1 ? 1 : n <= 1.25 ? 1.25 : n <= 1.5 ? 1.5 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 3 ? 3 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 6 ? 6 : n <= 8 ? 8 : 10) * p;
}
/** Round values between two limits, about `count` of them. */
export function valueTicks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / Math.max(1, count), p = 10 ** Math.floor(Math.log10(raw || 1)), n = raw / p, step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p, out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-6) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toPrecision(12));
  return out;
}
/** With every decimal it has: a step of 2.5 goes from 10 to 12.5, not to 13. */
export const axisText = (v: number): string => (Math.abs(v) >= 10_000 ? short(v) : digits(v, 3));

const STEPS = [1, 2, 5, 10, 15, 30].map((s) => s * SECOND).concat([1, 2, 5, 10, 15, 30].map((m) => m * MINUTE), [1, 2, 3, 6, 12].map((x) => x * HOUR), [1, 2, 7, 14].map((d) => d * DAY));
export interface TimeTick { t: number; text: string; strong: boolean }
/** Round moments of the local time, not more than fit. */
export function timeTicks(from: number, to: number, most: number): TimeTick[] {
  const step = STEPS.find((s) => (to - from) / s <= most) ?? STEPS[STEPS.length - 1]!, out: TimeTick[] = [];
  for (let t = stretchAround(from - 1, step)[1]; t < to; t = stretchAround(t, step)[1]) {
    const midnight = step >= MINUTE * 30 && step < DAY && clock(t, false) === "00:00";
    out.push({ t, text: step < DAY && !midnight ? clock(t, step < MINUTE) : step >= DAY && to - from <= 8 * DAY ? weekday(t) + " " + new Date(t).getDate() : day(t), strong: midnight });
  }
  return out;
}
