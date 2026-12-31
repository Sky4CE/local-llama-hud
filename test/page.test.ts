// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clock, short, whole } from "../src/shared/format.ts";
import { Chat, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { drawn, show } from "./page.ts";
import { World } from "./world.ts";

/* The page as a whole, with the real engine and a made-up server behind it: what stands on it is held against what really was. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/** Somebody opens the page, and then a chat of some requests goes by. */
async function open(times = 5) {
  const world = new World(), stage = new Stage(world);
  world.server = stage;
  const page = await show(world);
  await world.pass(3);
  await world.play(async () => { const chat = new Chat(stage.server, "one", words(9000)); for (let k = 0; k < times; k++) await chat.say(600, 900, 2); });
  await world.pass(5);
  const { jobs } = stage.server, sum = (f: (j: (typeof jobs)[number]) => number) => jobs.reduce((n, j) => n + f(j), 0);
  return { world, stage, page, truth: { gen: sum((j) => j.gen), read: sum((j) => j.read), cached: sum((j) => j.cached), n: jobs.length } };
}

describe("a chat of five requests", () => {
  it("stands in the tiles and in the tables as it was", async () => {
    const { page, truth: t } = await open(), all = t.gen + t.read + t.cached, tile = (name: string) => page.$$(".kpi").find((k) => k.querySelector("h3")!.textContent === name)!.querySelector(".value")!.textContent;
    expect(tile("Tokens")).toBe(short(all));
    expect(tile("All time")).toBe(whole(all));
    expect(tile("Cache")).toBe(Math.round(t.cached / (t.cached + t.read) * 100) + "%from cache");
    expect(page.$$(".requests tr.row").length).toBe(t.n);
    expect(page.text(".requests header")).toContain(`${t.n} in 5m`);
    expect(page.$$(".tasks tr.row").length).toBe(1);
  });
  it("is drawn, and its axis has the time of the clock", async () => {
    const { page } = await open(), stage = drawn(page.$(".stage-window canvas"));
    const { from, to } = page.hud.state.frame!, minute = Math.ceil(from / 60_000) * 60_000;
    expect(stage.texts.map((q) => q.text)).toEqual(expect.arrayContaining([minute, minute + 60_000, Math.floor((to - 20_000) / 60_000) * 60_000].map((t) => clock(t))));
    expect(stage.calls.get("lineTo")).toBeGreaterThan(20);
  });
});
