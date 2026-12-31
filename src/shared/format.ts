/* Numbers and moments as text. One place, so the same figure looks the same everywhere. */
import { DAY, HOUR, MINUTE } from "./base.ts";

const formatters: Intl.NumberFormat[] = [];
/** 12,345.6 with at most that many decimals. A formatter is slow to make, so each is made once. */
export const digits = (v: number, n = 0): string => (formatters[n] ??= new Intl.NumberFormat("en-US", { maximumFractionDigits: n })).format(v);
export const whole = (v: number | null | undefined): string => (v === null || v === undefined ? "—" : digits(Math.round(v)));
export const fmtRate = (v: number): string => digits(v, v < 10 ? 1 : 0);
/** Keeps every digit that matters: 12,345.6 */
export const exact = (v: number): string => digits(v, Math.abs(v) < 10 ? 2 : 1);
/** 12.3k, 4.56M */
export function short(v: number, n = 3): string {
  let unit = 0, x = v;
  while (x >= 1000 && unit < 3) { x /= 1000; unit++; }
  x = unit ? +x.toPrecision(n) : Math.round(x);
  if (x >= 1000 && unit < 3) { x /= 1000; unit++; }                              /* 999,700 is 1M, not 1000k */
  return x + ["", "k", "M", "G"][unit]!;
}
/** 99.8%, not a rounded-up 100% */
export const share = (p: number): string => (p > 99 && p < 100 ? Math.floor(p * 10) / 10 : Math.round(p)) + "%";
/** A value with its unit: 230 tok/s, 41%, 99.5% */
export const withUnit = (v: number, unit: string, n: number): string => (unit === "%" ? (v > 99 ? share(v) : digits(v, n) + "%") : digits(v, n) + (unit ? " " + unit : ""));
export const percent = (part: number, all: number): string => (all > 0 ? share(part / all * 100) : "—");

const pad = (n: number): string => (n < 10 ? "0" + n : "" + n);
export function clock(ms: number, seconds = true): string {
  const d = new Date(ms);
  return pad(d.getHours()) + ":" + pad(d.getMinutes()) + (seconds ? ":" + pad(d.getSeconds()) : "");
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const day = (ms: number): string => { const d = new Date(ms); return d.getDate() + " " + MONTHS[d.getMonth()]; };
export const weekday = (ms: number): string => WEEKDAYS[new Date(ms).getDay()]!;
/** 2026-12-30 in local time: the key of a day in the totals. */
export const dayKey = (ms: number): string => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
export const hourKey = (ms: number): string => dayKey(ms) + "T" + pad(new Date(ms).getHours());
export const keyToTime = (key: string): number => { const [y, m, d] = key.split("-").map(Number); return new Date(y!, m! - 1, d).getTime(); };
/** Noon of the day that was so many days before: twice a year a day has 23 or 25 hours. */
export const daysAgo = (n: number, now = Date.now()): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, 12).getTime(); };
/** The stretch of so many ms that a moment lies in, by the clock on the wall: a day begins at midnight, six hours begin at 0, 6, 12 or 18, also before a change of the clocks. */
export function stretchAround(t: number, size: number): [from: number, to: number] {
  const zone = new Date(t).getTimezoneOffset() * MINUTE, k = Math.floor((t - zone) / size);
  /* the minutes of an hour stay what they are */
  if (size <= HOUR) return [k * size + zone, (k + 1) * size + zone];
  const cut = (n: number): number => { const d = new Date(n * size); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()).getTime(); };
  return [cut(k), cut(k + 1)];
}
/** With the date, unless it is today: "24 Dec 13:05". */
export const when = (ms: number, seconds = true, now = Date.now()): string => (dayKey(ms) === dayKey(now) ? clock(ms, seconds) : day(ms) + " " + clock(ms, false));
/** From one moment to another: "13:05:10 – 13:06:02", "24 Dec 13:05 – 14:00". With both days if it ends on another one. */
export const fromTo = (a: number, b: number, seconds = true, now = Date.now()): string => (dayKey(a) !== dayKey(b) ? `${day(a)} ${clock(a, false)} – ${day(b)} ${clock(b, false)}` : `${dayKey(a) === dayKey(now) ? "" : day(a) + " "}${clock(a, seconds)} – ${clock(b, seconds)}`);
/** What a column stands for: a day or several by their names, all else from when to when, with seconds only where it is short. */
export function between(a: number, b: number): string {
  const fine = b - a < 5 * MINUTE && (a % MINUTE !== 0 || b % MINUTE !== 0);
  if (b - a > DAY / 2 && clock(a, false) === "00:00" && clock(b, false) === "00:00") return b - a < DAY * 1.5 ? weekday(a) + " " + day(a) : day(a) + " – " + day(b - 1);
  return `${dayKey(a) === dayKey(Date.now()) ? "" : day(a) + " "}${clock(a, fine)} – ${b - a > DAY ? day(b) + " " : ""}${clock(b, fine)}`;
}
export function age(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 2 * DAY / 1000) return Math.floor(s / 86_400) + "d " + Math.floor(s / 3600) % 24 + "h";
  if (s < 60) return s + "s";
  if (s < 3600) return Math.floor(s / 60) + "m " + pad(s % 60) + "s";
  return Math.floor(s / 3600) + "h " + pad(Math.floor(s / 60) % 60) + "m";
}
export const duration = (sec: number): string => (sec < 59.5 ? sec.toFixed(sec < 10 ? 1 : 0) + "s" : age(sec * 1000));
export const money = (v: number, currency: string): string => currency + (v >= 1000 ? whole(v) : v >= 1 ? v.toFixed(2) : v > 0 ? String(+v.toPrecision(2)) : "0");
export const energy = (wh: number): string => (wh >= 1000 ? digits(wh / 1000, 2) + " kWh" : digits(wh, wh < 100 ? 1 : 0) + " Wh");
