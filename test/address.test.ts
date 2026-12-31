// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, show } from "./page.ts";
import { World } from "./world.ts";

/* The address of the page is all that somebody has to write. What stands in it is used as it was meant, or the page says what is wrong with it. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/** Everybody that was asked, how, and what the page says in its banners after some seconds. */
async function open(address: Address, server: ConstructorParameters<typeof Stage>[1] = {}) {
  const world = new World(), stage = new Stage(world, server), asked: { host: string; path: string; key: string | undefined; redirect: string | undefined }[] = [];
  world.server = stage;
  world.onAsk = (url, o) => { const { host, pathname } = new URL(url); asked.push({ host, path: pathname, key: o.headers?.["X-Api-Key"], redirect: o.redirect }); };
  const page = await show(world, address);
  await world.pass(4);
  return { world, stage, page, asked, says: () => page.$$(".banner").map((b) => b.firstElementChild!.textContent) };
}

describe("the key", () => {
  it.each([["with the signs of base64", "kX9+vb2/Qw==", "#key=kX9+vb2/Qw=="], ["written as the browser does", "a+b c&d", "#key=" + encodeURIComponent("a+b c&d")], ["in other letters", "мой-ключ-ü", "#key=мой-ключ-ü"]])("reaches the server as it is: %s", async (_how, key, hash) => {
    const { page, says } = await open({ hash }, { key });
    expect([says(), page.hud.state.live!.connected]).toEqual([[], "on"]);
  });
  it("is asked for if there is none, and said to be wrong if it is", async () => {
    expect((await open({}, { key: "right" })).says()).toEqual(["llama-server asks for an API key."]);
    expect((await open({ hash: "#key=wrong" }, { key: "right" })).says()).toEqual(["llama-server does not accept the API key in the address of this page."]);
  });
  it("is taken as soon as it stands in the address of the open page", async () => {
    await open({}, { key: "right" });
    window.dispatchEvent(new Event("hashchange"));
    expect(location.reload).toHaveBeenCalled();
  });
  it("goes to llama-server and to nobody else, not even where that would send it", async () => {
    const { asked } = await open({ hash: "#key=right" }, { key: "right" }), of = (host: string) => asked.filter((a) => a.host === host);
    expect(of("server").length).toBeGreaterThan(10);
    expect(of("server").filter((a) => a.key !== "right" || a.redirect !== "error")).toEqual([]);
    expect(of("monitor").length).toBeGreaterThan(2);
    expect(of("monitor").filter((a) => a.key)).toEqual([]);
    expect(asked.length).toBe(of("server").length + of("monitor").length);
  });
});

describe("addresses", () => {
  it("work as other programs have them", async () => {
    const { asked, says } = await open({ search: "?server=http://server/v1/&monitor=monitor:8085/index.html" });
    expect(says()).toEqual([]);
    expect([...new Set(asked.filter((a) => a.host === "server").map((a) => a.path))].sort()).toEqual(["/lora-adapters", "/metrics", "/props", "/server-old.log", "/server.log", "/slots", "/start.txt", "/v1/models"]);
    expect([...new Set(asked.filter((a) => a.host !== "server").map((a) => a.host + a.path))]).toEqual(["monitor:8085/data.json"]);
  });
  it("may have a path of their own", async () => {
    const { asked } = await open({ search: "?server=http://home/llama/&monitor=http://home/sensors/" });
    expect([...new Set(asked.map((a) => a.path.split("/")[1]!))].sort()).toEqual(["llama", "sensors"]);
  });
  it("are said to be wrong if they cannot be read", async () => {
    expect((await open({ search: "?server=my server&monitor=ftp://monitor" })).says().sort()).toEqual([
      "Add the address of llama-server to the address of this page: ?server=http://192.168.1.10:8080",
      "The address after &monitor= cannot be read. It should look like http://192.168.1.10:8085",
      "The address after ?server= cannot be read. It should look like http://192.168.1.10:8080",
    ]);
    expect((await open({ search: "" })).says()).toEqual(["Add the address of llama-server to the address of this page: ?server=http://192.168.1.10:8080"]);
  });
  it("of a log elsewhere is not used, and the page says so", async () => {
    const { asked, says } = await open({ search: "?server=http://server&log=http://elsewhere/server.log" });
    expect(says()).toEqual(["The log after &log= is not read: it has to be on llama-server itself, for example &log=/logs/server.log"]);
    expect(asked.filter((a) => a.host !== "server" || a.path.includes("log"))).toEqual([]);
  });
  it.each([["http://server/server.log", "/server.log"], ["/logs/server.log", "/logs/server.log"], ["", null]])("of a log on the server: '%s'", async (log, path) => {
    const { asked, says } = await open({ search: `?server=http://server&log=${log}` });
    expect([says(), [...new Set(asked.map((a) => a.path).filter((p) => p.endsWith("server.log")))]]).toEqual([[], path ? [path] : []]);
  });
});

it("shows the same where no worker is allowed, and the whole log when that is opened", async () => {
  const { world, stage, page } = await open({ worker: false });
  await world.play(() => new Chat(stage.server, "one", words(3000)).work(3, 200, 300));
  await world.pass(6);
  expect(page.$$(".requests tr.row").length).toBe(3);
  expect(page.$$(".log-line").length).toBe(0);
  (page.$("details.log") as HTMLDetailsElement).open = true;
  await world.pass(1);
  expect(page.$$(".log-line").length).toBeGreaterThan(20);
});
