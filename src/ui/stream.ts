/* One dot is one token. They leave the model on the right and run into the timeline, in the colour of the
 * agent they belong to: how dense they are is how fast it writes. The dots of the next moment are drawn all at
 * once on a strip that the graphics card then moves by itself: between two looks at the server nothing is drawn. */
import type { SlotNow } from "../shared/protocol.ts";
import { h } from "./dom.ts";
import { effects } from "./effects.ts";

const WIDTH = 54, SPEED = 92, AHEAD = 1500, LENGTH = WIDTH + SPEED * AHEAD / 1000, SPARE = 130;
/** `until`: when the last token known so far leaves. A little later than needed, so that a late answer of the server tears no hole. */
interface Lane { y: number; color: string; gen: number; task: number; at: number; until: number; dots: { born: number; y: number }[] }
export class Stream {
  private readonly canvas = h("canvas", { "aria-hidden": "true" });
  private readonly box = h("div", { class: "stream", style: `width:${WIDTH}px` }, this.canvas);
  private readonly ctx = this.canvas.getContext("2d")!;
  private readonly lanes = new Map<number, Lane>();
  private anim: Animation | null = null;
  /** The last look at the server, and when the page has heard of it. */
  private look = 0;
  private told = 0;
  constructor(host: HTMLElement) { host.append(this.box); effects.changed.on(() => { if (!effects.on) this.clear(); }); }

  feed(list: { y: number; color: string; slot: SlotNow }[], now: number, height: number): void {
    if (!effects.on || document.hidden) { if (this.lanes.size) this.clear(); return; }
    for (const { y, color, slot } of list) {
      let l = this.lanes.get(slot.slot);
      if (!l || l.task !== slot.task || slot.gen < l.gen) this.lanes.set(slot.slot, l = { y, color, gen: slot.gen, task: slot.task, at: now, until: Math.max(now + SPARE, l?.until ?? 0), dots: l?.dots ?? [] });
      /* two looks are always a second and the time of an answer apart */
      const n = slot.gen - l.gen, ms = Math.min(AHEAD - 3 * SPARE, now - l.at);
      /* what has come since the last look leaves during the time until the next one */
      if (n > 0 && ms > 0) {
        /* without its reserve, as at the beginning, it gets a new one: else every look would leave a hole */
        const start = l.until < now ? now + SPARE : Math.min(l.until, now + 3 * SPARE);
        for (let i = 0, k = Math.min(400, n); i < k; i++) l.dots.push({ born: start + (i + Math.random()) / k * ms, y: (Math.random() - 0.5) * 13 });
        l.gen = slot.gen;
        l.at = now;
        l.until = start + ms;
      }
      l.y = y;
      l.color = color;
    }
    /* it is also drawn between two looks, while the bodies are turned or when another period is chosen: then they go on from where they are by now. At a pause the engine tells the same look once more */
    if (now > this.look || now < this.look - 1000) { this.look = now; this.told = performance.now(); }
    this.draw(this.look + performance.now() - this.told, height);
  }
  private draw(now: number, height: number): void {
    const { canvas, ctx } = this, dpr = devicePixelRatio || 1, w = Math.round(LENGTH * dpr), tall = Math.round(height * dpr);
    if (canvas.width !== w || canvas.height !== tall) { canvas.width = w; canvas.height = tall; canvas.style.width = LENGTH + "px"; canvas.style.height = height + "px"; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, LENGTH, height);
    let last = 0;
    for (const [slot, l] of this.lanes) {
      l.dots = l.dots.filter((d) => WIDTH - (now - d.born) / 1000 * SPEED > -2);
      /* by the looks and not by the clock: between two of them all that is known may have left, and he still writes */
      if (!l.dots.length && this.look - l.at > 1500) { this.lanes.delete(slot); continue; }
      ctx.fillStyle = l.color;
      ctx.beginPath();
      for (const d of l.dots) { const x = WIDTH - (now - d.born) / 1000 * SPEED; if (x < LENGTH) ctx.rect(x, l.y + d.y - 1, 2, 2); if (d.born > last) last = d.born; }
      ctx.fill();
    }
    this.anim?.cancel();
    this.anim = null;
    if (last && last - now > -WIDTH / SPEED * 1000) { const ms = AHEAD + WIDTH / SPEED * 1000; this.anim = canvas.animate([{ transform: "translate3d(0,0,0)" }, { transform: `translate3d(${-SPEED * ms / 1000}px,0,0)` }], { duration: ms, fill: "forwards" }); }
  }
  private clear(): void { this.lanes.clear(); this.anim?.cancel(); this.anim = null; this.ctx.clearRect(0, 0, 9999, 9999); }
}
