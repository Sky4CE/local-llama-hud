import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat, size, type Text, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { inWrongHands, mistakes, openNow } from "./story.ts";
import { World } from "./world.ts";

/* Whose requests they are, counted. The server does not say it, so the rules in talks.ts guess, and a rule that looks right may do more harm than good. Here are made-up days
 * of which everybody's name is known: a chat, which may begin with a long document, its agents, and all of them are summed up when they get too long. No two days are alike.
 * Before and after a change of the rules:   DAYS=1-24 npx vitest run test/who.test.ts --silent=false */

afterEach(() => { vi.unstubAllGlobals(); });
const [from, to] = (process.env["DAYS"] ?? "1-2").split("-").map(Number) as [number, number], asked = !!process.env["DAYS"];

async function day(s: Stage, many: number, main: Text, agent: Text, limit: number): Promise<void> {
  const c = s.chance, chat = new Chat(s.server, "main", main, c.next() < 0.5 ? c.whole(300, 5000) : c.whole(8000, 40_000));
  /** One more request, and what the client does then: its tools, or, when the text is too long, a summary of it, mostly at once. */
  const turn = async (who: Chat, gen: number, more: number, rest: number): Promise<void> => {
    await who.say(gen, more);
    const long = size(who.text) > limit;
    await s.sleep(!long ? rest : c.next() < 0.88 ? c.between(0.02, 0.4) : c.between(8, 11.5));
    if (long) await who.compact(c.whole(3000, 28_000), c.whole(1900, 9000), c.whole(2000, 24_000));
  };
  const goOn = async (times: number): Promise<void> => { for (let k = times; k; k--) await turn(chat, c.whole(100, 2500), Math.round(200 + 16_000 * c.next() ** 1.4), c.between(0.2, 6)); };
  await chat.say(c.whole(300, 1500), 0, c.between(0.3, 3));
  for (let round = 0; round < 2; round++) {
    await goOn(c.whole(2, 7));
    await chat.say(600, 700, 0.3);
    await Promise.all(Array.from({ length: many }, async (_, i) => {
      const a = new Chat(s.server, `agent ${round * many + i + 1}`, agent, c.next() < 0.75 ? c.whole(200, 2500) : c.whole(5000, 22_000), chat);
      await a.say(c.whole(200, 1500), 0, c.between(0.2, 3));
      for (let k = c.whole(5, 14); k; k--) await turn(a, c.whole(80, 1500), Math.round(200 + 11_000 * c.next() ** 1.6), c.next() < 0.1 ? c.between(3, 14) : c.between(0.2, 1.5));
    }));
    await turn(chat, 1500, 5000, 0.5);
  }
  await goOn(3);
}

/* a cache in RAM that holds everything, and one that is full again and again: the log does not say whose text was thrown out */
describe.each([["everything", Infinity, false], ["300,000 tokens", 300_000, false], ["everything, and a server that shares beginnings", Infinity, true]])("with a cache in RAM for %s", (_name, ram, shares) => {
  it.each([[1, 3], [2, 3], [3, 7]])("of the requests of a chat with %i agents at most %i in a hundred are given to the wrong one", async (many, most) => {
    const wrong = { watched: 0, later: 0 }, told: string[] = [];
    let all = 0;
    for (let seed = from; seed <= to; seed++) {
      const world = new World(), stage = new Stage(world, { slots: 4, ram, shares }, seed);
      world.server = stage;
      const page = await world.open();
      await world.pass(2);
      await world.play(() => day(stage, many, words(12_000 + 1700 * (seed % 9)), words(8000 + 500 * (seed % 11)), 60_000 + 7000 * (seed % 5)));
      await world.pass(30);
      all += stage.server.jobs.length;
      /* the page that was open all the time, and one that is opened only now and reads everything in the log */
      for (const [how, tab] of [["watched", page], ["later", await openNow(world)]] as const) {
        const own = mistakes(stage.server, tab);
        wrong[how] += inWrongHands(own);
        if (own.length) told.push(`day ${seed}, ${how}: ${own.slice(0, 5).join("; ")}`);
      }
      vi.unstubAllGlobals();
    }
    if (asked) console.log(`${many} agents, ${ram} tokens in RAM${shares ? " and shared" : ""}: ${(wrong.watched / all * 100).toFixed(1)}% of ${all} wrong while it was open, ${(wrong.later / all * 100).toFixed(1)}% when opened later\n  ${told.join("\n  ")}`);
    /* two days are few: with a server that shares beginnings one agent that is taken for another one is 5 in a hundred on them, over many days it is half of that */
    expect(Math.max(wrong.watched, wrong.later) / all * 100, told.join("\n")).toBeLessThan(shares ? most + 3 : most);
  }, 300_000);
});
