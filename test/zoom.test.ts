import { beforeEach, describe, expect, it, vi } from "vitest";

/* Zooming and moving through time: the wheel, a pinch and the keys all end here. Of the page only as much as the module asks for. */
const NOW = new Date(2026, 11, 30, 12).getTime(), MINUTE = 60_000, DAY = 1440 * MINUTE;
class Watcher { observe() {} unobserve() {} }
async function page() {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("location", { search: "", hash: "", protocol: "file:", href: "file:///page.html" });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {}, length: 0, key: () => null });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("ResizeObserver", Watcher);
  vi.stubGlobal("IntersectionObserver", Watcher);
  const s = await import("../src/ui/state.ts");
  Object.assign(s.view, { period: 300, range: null });
  return s;
}
/** One notch of a mouse is 100 pixels, away from the user is nearer. */
const wheel = (deltaY: number, more: object = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, preventDefault: vi.fn(), ...more }) as unknown as WheelEvent;

describe("the wheel over a chart", () => {
  let s: Awaited<ReturnType<typeof page>>;
  beforeEach(async () => { s = await page(); });
  const minutes = () => (s.view.range ? (s.view.range.to - s.view.range.from) / MINUTE : null);
  /** The picture of what is chosen has come from the engine. */
  const picture = (from: number, to: number) => { s.state.frame = { view: [s.view.period, s.view.range?.from, s.view.range?.to].join(), from, to, live: true } as unknown as typeof s.state.frame; };

  it("keeps the place under the pointer where it is", () => {
    const at = NOW - 5 * MINUTE + 5 * MINUTE * 0.25;
    s.zoomTime(0.5, 0.25);
    expect(minutes()).toBeCloseTo(2.5, 3);
    expect(s.view.range!.from + (s.view.range!.to - s.view.range!.from) * 0.25).toBeCloseTo(at, -1);
    expect(s.view.range!.live).toBeUndefined();
  });
  it("goes on with the present if it is turned at the right edge", () => {
    s.zoomTime(0.5, 0.995);
    expect(minutes()).toBeCloseTo(2.5, 3);
    expect(s.view.range).toMatchObject({ to: NOW, live: true });
    /* two seconds later the end is two seconds later too */
    vi.setSystemTime(NOW + 2000);
    s.zoomTime(0.5, 1);
    expect(s.view.range).toMatchObject({ to: NOW + 2000, live: true });
  });
  it("comes back to the period itself, and goes beyond it only with the next turn", () => {
    s.zoomTime(0.6, 1);
    s.zoomTime(2, 1);
    expect(s.view.range).toBe(null);
    s.zoomTime(2, 1);
    expect(minutes()).toBeCloseTo(10, 3);
    s.zoomTime(0.3, 1);
    expect(s.view.range).toBe(null);
  });
  it("ends at the present and at the narrowest stretch", () => {
    for (let i = 0; i < 40; i++) s.zoomTime(0.5, 0.5);
    expect(s.view.range!.to - s.view.range!.from).toBe(s.LEAST_SPAN);
    for (let i = 0; i < 60; i++) s.zoomTime(2, 0);
    expect(s.view.range!.to).toBeLessThanOrEqual(NOW);
    expect(s.view.range!.to - s.view.range!.from).toBeLessThanOrEqual(60 * 1440 * MINUTE);
  });
  it("moves back in time, but not into the future", () => {
    s.panTime(0.5);
    expect(s.view.range).toBe(null);
    s.panTime(-0.5);
    expect(s.view.range).toEqual({ from: NOW - 7.5 * MINUTE, to: NOW - 2.5 * MINUTE });
    s.panTime(3);
    expect(s.view.range).toBe(null);
  });
  it("is left to the page unless Ctrl is held or nothing else can be scrolled", () => {
    const alone = wheel(-100), pinch = wheel(-10, { ctrlKey: true });
    s.turned(alone, 0.5, 1000, false);
    expect(s.view.range).toBe(null);
    expect(alone.preventDefault).not.toHaveBeenCalled();
    s.turned(pinch, 0.5, 1000, false);
    expect(minutes()).toBeLessThan(5);
    expect(pinch.preventDefault).toHaveBeenCalled();
  });
  it("zooms by itself in a large chart, by a quarter with every notch, and sideways it moves", () => {
    s.turned(wheel(-100), 0.5, 1000, true);
    expect(minutes()).toBeCloseTo(5 * Math.exp(-0.22), 3);
    const { from } = s.view.range!;
    vi.advanceTimersByTime(500);
    s.turned(wheel(3, { deltaX: -100 }), 0.5, 1000, true);
    expect(from - s.view.range!.from).toBeCloseTo((s.view.range!.to - s.view.range!.from) * 0.1, -2);
  });
  it("goes by the picture that is seen, which is always a moment behind", () => {
    picture(NOW - 1200 - 5 * MINUTE, NOW - 1200);
    /* and it still glides: it will be at its end in 400 ms */
    s.zoomTime(0.5, 0.5, 400);
    const { from, to } = s.view.range!;
    expect((from + to) / 2).toBeCloseTo(NOW - 1600 - 2.5 * MINUTE, -1);
  });
  it("stays in the time that is shown while the page is paused", () => {
    picture(NOW - 5 * MINUTE, NOW);
    s.setPaused(true);
    vi.setSystemTime(NOW + 10 * MINUTE);
    s.zoomTime(0.5, 0.5);
    expect(s.view.range).toEqual({ from: NOW - 3.75 * MINUTE, to: NOW - 1.25 * MINUTE });
    s.zoomTime(2, 0.5);
    expect(s.view.range).toBe(null);
    s.zoomTime(0.5, 1);
    expect(s.view.range).toMatchObject({ to: NOW, live: true });
    s.panTime(-0.5);
    expect(s.view.range).toEqual({ from: NOW - 3.75 * MINUTE, to: NOW - 1.25 * MINUTE });
  });
  it("goes back and on again within the picture of a paused page, that has stopped at the last look at the server", () => {
    const last = NOW - 900;
    picture(last - 5 * MINUTE, last);
    s.setPaused(true);
    vi.setSystemTime(NOW + 90_000);
    s.zoomTime(0.5, 1);
    expect(s.view.range).toMatchObject({ to: last, live: true });
    s.clearRange();
    /* back is back, and after the last look there is nothing */
    s.panTime(-0.1);
    expect(s.view.range).toEqual({ from: last - 5.5 * MINUTE, to: last - 0.5 * MINUTE });
    s.panTime(1);
    expect(s.view.range).toBe(null);
  });
  it("is the period again after as many steps back as there were", () => {
    for (const period of [60, 300, 10_800, 86_400, 7 * 86_400]) for (const n of [1, 2, 5]) {
      Object.assign(s.view, { period, range: null });
      for (let i = 0; i < n; i++) s.zoomTime(Math.exp(-0.22), 1);
      expect(s.view.range).not.toBe(null);
      for (let i = 0; i < n; i++) s.zoomTime(Math.exp(0.22), 1);
      expect(s.view.range).toBe(null);
    }
  });
  it("is the period again too if one has looked at something in the middle for a moment", () => {
    s.view.period = 900;
    s.zoomTime(0.8, 0.4);
    vi.setSystemTime(NOW + 3000);
    s.zoomTime(1 / 0.8, 0.4);
    expect(s.view.range).toBe(null);
    s.view.period = 60;
    s.zoomTime(0.8, 0.4);
    vi.setSystemTime(NOW + 4000);
    s.zoomTime(1 / 0.8, 0.4);
    expect(s.view.range).toBe(null);
    s.view.period = 900;
    vi.setSystemTime(NOW + 3000);
    /* but not after a minute: then it stays where it is */
    s.zoomTime(0.8, 0.4);
    vi.setSystemTime(NOW + 63_000);
    s.zoomTime(1 / 0.8, 0.4);
    expect(s.view.range).toEqual({ from: NOW + 3000 - 15 * MINUTE, to: NOW + 3000 });
  });
  it("stops where the 60 days begin, as long as it was", () => {
    s.view.period = 30 * 86_400;
    for (let i = 0; i < 8; i++) s.panTime(-1.1);
    expect(s.view.range).toEqual({ from: NOW - 60 * DAY, to: NOW - 30 * DAY });
    Object.assign(s.view, { period: 60 * 86_400, range: null });
    s.panTime(-1.1);
    expect(s.view.range).toBe(null);
    for (let i = 0; i < 3; i++) { s.zoomTime(1.25, 0.5); expect(s.view.range).toBe(null); }
  });
  it("does not bring back a stretch that was taken away in an open chart", () => {
    s.setRange(NOW - 40 * MINUTE, NOW - 20 * MINUTE);
    s.enter();
    s.clearRange();
    expect(s.view.range).toBe(null);
    expect(s.zoomedOver()).toBe(false);
  });
  it("takes back what was zoomed over an open chart, but not what was chosen before", () => {
    s.setRange(NOW - 40 * MINUTE, NOW - 20 * MINUTE);
    const before = s.view.range;
    s.enter();
    expect(s.zoomedOver()).toBe(false);
    s.zoomTime(0.5, 0.5);
    expect(s.zoomedOver()).toBe(true);
    s.zoomBack();
    expect(s.view.range).toBe(before);
    expect(s.zoomedOver()).toBe(false);
  });
});
