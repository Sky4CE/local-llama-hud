import { setImmediate as settled } from "node:timers/promises";

/* A clock that goes on only when it is told to. What was to happen meanwhile happens one after the other and as fast as it can be worked out:
 * so an hour of a story takes some milliseconds, and it is the same story every time. */
export interface Timer { at: number; id: number; run: () => void }
const AN_HOUR = 3_600_000;
export class Clock {
  now: number;
  protected timers: Timer[] = [];
  private ids = 0;
  constructor(now: number) { this.now = now; }

  later(ms: number, run: () => void): number {
    const timer = { at: this.now + Math.max(0, ms), id: ++this.ids, run };
    let i = this.timers.length;
    while (i && this.timers[i - 1]!.at > timer.at) i--;
    this.timers.splice(i, 0, timer);
    return timer.id;
  }
  cancel(id: number): void { const i = this.timers.findIndex((t) => t.id === id); if (i >= 0) this.timers.splice(i, 1); }
  sleep(seconds: number): Promise<void> { return new Promise((ok) => this.later(seconds * 1000, ok)); }

  /** The next timer, and all that follows from it before the one after. */
  private async step(): Promise<void> {
    const t = this.timers.shift();
    if (!t) throw new Error("nothing is left to happen");
    this.now = t.at;
    t.run();
    await settled();
  }
  /** Up to a moment. */
  async until(time: number): Promise<void> {
    while (this.timers[0] && this.timers[0].at <= time) await this.step();
    this.now = Math.max(this.now, time);
  }
  /** Time passes. */
  pass(seconds: number): Promise<void> { return this.until(this.now + seconds * 1000); }
  /** Time passes until a story has come to its end. Whoever acts in it does not let time pass but sleeps. */
  async play(story: () => Promise<unknown>, longest = AN_HOUR): Promise<void> {
    const began = this.now;
    let over = false, wrong: unknown;
    void story().catch((e: unknown) => { wrong = e; }).finally(() => { over = true; });
    await settled();
    while (!over && this.now - began < longest) await this.step();
    if (wrong || !over) throw wrong ?? new Error("this story has no end");
  }
}

/** Chance that is the same every time: numbers from 0 to 1, and what can be made of them. */
export class Chance {
  private seed: number;
  constructor(seed: number) { this.seed = seed; }
  next(): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }
  between(a: number, b: number): number { return a + (b - a) * this.next(); }
  whole(a: number, b: number): number { return Math.floor(this.between(a, b + 1)); }
  /** Mostly close to the middle, now and then further away. */
  around(middle: number, spread: number): number { return middle + spread * Math.sqrt(-2 * Math.log(1 - this.next())) * Math.cos(2 * Math.PI * this.next()); }
  one<T>(list: readonly T[]): T { return list[Math.floor(this.next() * list.length)]!; }
}
