import { afterEach, describe, expect, it, vi } from "vitest";
import { Chance } from "../tools/clock.ts";
import { Server } from "../tools/llama.ts";
import { KINDS } from "./clients.ts";
import { inWrongHands, mistakes, openNow } from "./story.ts";
import { World } from "./world.ts";

/* The same count as in who.test.ts for all other kinds of clients: one person who types, two people, a web chat, a script that works off a list, clients that sum up in their own way.
 * The rules were made with one client, so many of these are far from right, but none may become worse unnoticed. All of them, with the numbers of each:
 *   SEEDS=1-8 npx vitest run test/clients.test.ts --silent=false */

afterEach(() => { vi.unstubAllGlobals(); });
const [from, to] = (process.env["SEEDS"] ?? "1-2").split("-").map(Number) as [number, number];
/** The share of the requests that are given to somebody else, in percent: while the page is open, and when it is opened later. */
async function wrong(kind: string): Promise<number> {
  const [story, options] = KINDS[kind]!;
  let all = 0, bad = 0;
  for (let seed = from; seed <= to; seed++) {
    const world = new World(), server = new Server(world, options);
    world.server = server;
    const page = await world.open({ hidden: true });
    await world.pass(3);
    await world.play(() => story(server, new Chance(seed * 7919)));
    await world.pass(60);
    for (const tab of [page, await openNow(world)]) { bad += inWrongHands(mistakes(server, tab)); all += server.jobs.length; }
    vi.unstubAllGlobals();
  }
  return bad / all * 100;
}

describe("other clients", () => {
  /* one chat after the other, thoughts that are left out, answers that are asked for once more, a client for code with its small requests, agents one after the other */
  it.each(["long", "thoughts", "again", "edited", "coding", "agentsInTurn"])("%s: every request belongs to whom it belongs", async (kind) => { expect(await wrong(kind)).toBe(0); });
  it("in all at most a quarter of the requests is given to somebody else", async () => {
    const told: [string, number][] = [];
    for (const kind of Object.keys(KINDS)) told.push([kind, await wrong(kind)]);
    if (process.env["SEEDS"]) console.log(told.map(([kind, n]) => kind.padEnd(22) + n.toFixed(1).padStart(6) + "%").join("\n"));
    expect(told.reduce((sum, [, n]) => sum + n, 0) / told.length, told.map((t) => t.join(" ")).join(", ")).toBeLessThan(25);
  }, 300_000);
});
