import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FromEngine, ToEngine } from "../src/shared/protocol.ts";
import { Chat, Server, words } from "../tools/llama.ts";
import { make, type Parts } from "../tools/build.ts";
import { World } from "./world.ts";

/* What is given away is not the code of the other tests but one file that was made out of it, with shorter names. */

let built: Parts;
beforeAll(async () => { built = await make(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the one file", () => {
  it("has everything in it, and nothing ends too early", () => {
    const { html, engine, page, css } = built;
    for (const part of [engine, page, css]) { expect(part.length).toBeGreaterThan(20_000); expect(html).toContain(part); }
    expect([engine, page].filter((js) => /<\/script|<!--/i.test(js))).toEqual([]);
    expect(html.match(/<script/g)!.length).toBe(2);
    expect(html).not.toMatch(/\{\{\w+\}\}|\/\*(CSS|ENGINE|PAGE)\*\//);
    expect(html).toMatch(/<meta name="version" content="[^"]+, built \d{4}-\d\d-\d\d">/);
  });
  it("loads nothing from anywhere", () => { expect(built.html.match(/(src|href)="(?!data:)[^"]*"|@import|url\((?!["']?data:)[^)]*\)|\bimport\(/g) ?? []).toEqual([]); });
  it("tells nobody where it was made", () => { expect(built.html).not.toMatch(/\/Users\/|\/home\/|C:\\\\Users/); });
});

describe("the engine in it", () => {
  /** A morning of one chat, seen by an engine that `start` has made. Afterwards the browser keeps this. */
  async function morning(start: (world: World, server: string) => Promise<void>): Promise<{ local: Record<string, unknown>; stores: Record<string, unknown> }> {
    const world = new World(), server = world.server = new Server(world);
    await start(world, "http://server");
    await world.pass(3);
    await world.play(async () => { const chat = new Chat(server, "one", words(9000)); for (let k = 0; k < 12; k++) await chat.say(300 + 50 * k, 1200, 3); });
    await world.pass(90);
    vi.unstubAllGlobals();
    const local = Object.fromEntries([...world.local].map(([k, v]) => [k, /^[{[]/.test(v) ? JSON.parse(v) as unknown : v])), stores = Object.fromEntries([...world.stores].map(([k, items]) => [k, [...items.values()]]));
    /* every start of a server has a name of its own */
    return JSON.parse(JSON.stringify({ local, stores }).replaceAll((local["local-llama-hud-log-mark|http://server"] as { id: string }).id, "this start")) as { local: typeof local; stores: typeof stores };
  }
  it("stores the same under the same names as the code it was made of: all that was ever counted is found by them", async () => {
    const source = await morning(async (world) => { await world.open(); }), small = await morning(async (world, server) => {
      const port: { send: (m: FromEngine) => void; receive?: (m: ToEngine) => void } = { send: (m) => { if (m.type !== "save") return; if (m.value === null) world.local.delete(m.key); else world.local.set(m.key, m.value); } };
      vi.stubGlobal("enginePort", port);
      // oxlint-disable-next-line eslint/no-eval -- this is the very text that the page starts as its worker
      (0, eval)(built.engine);
      port.receive!({
        type: "start", params: { server, key: "", monitor: null, log: null, poll: 1000, bases: [server + "/"] }, store: [], writer: true, hidden: false,
        view: { period: 300, range: null, stage: 600, spark: 100, big: null, only: null, sort: { key: "t", down: true }, log: false, sensors: false },
      });
    });
    expect(Object.keys(source.local).filter((k) => k.startsWith("local-llama-hud-")).length).toBeGreaterThan(2);
    expect((source.stores["requests"] as unknown[]).length).toBe(12);
    expect(small).toEqual(source);
  });
});
