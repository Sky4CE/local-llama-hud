// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clock, dayKey, energy, exact, fmtRate, hourKey, keyToTime, money, when, whole, withUnit } from "../src/shared/format.ts";
import { type Reading, SENSORS } from "../src/shared/sensors.ts";
import { markdown } from "../src/ui/markdown.ts";
import { alpha, GEN, HEAT, heatColor, mix, personColor } from "../src/ui/theme.ts";
import { hideTip, showTip, tipLines } from "../src/ui/tip.ts";
import { Chat, type Options, Server, words } from "../tools/llama.ts";
import { Stage } from "../tools/scenes.ts";
import { type Address, drawn, show, type Shown, sizeOf } from "./page.ts";
import { World } from "./world.ts";

/* The rest of the page: the chat, the column of the sensors, the small window, sounds, scrollbars, notes. What stands there is held against what a made-up
 * server, its computer and a made-up model really did. */

const trouble = vi.spyOn(console, "error"), leaving: (() => void)[] = [];
afterEach(() => {
  for (const leave of leaving.splice(0)) leave();
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});
/** Time passes. What a click or a key has set going gets its turn before that: `world.pass` looks at the clock first. */
const passing = (world: World) => (seconds: number): Promise<void> => world.play(() => world.sleep(seconds));
/** Where something lies and how large it is, in place of what a browser would lay out. `tall` and `wide` = all that is in it: nobody scrolls beyond its end. */
function lay(node: HTMLElement, x: number, y: number, w: number, h: number, tall = h, wide = w): void {
  let top = 0, left = 0;
  const own: PropertyDescriptorMap = {
    clientWidth: { value: w }, clientHeight: { value: h }, scrollWidth: { value: wide }, scrollHeight: { value: tall }, getBoundingClientRect: { value: () => new DOMRect(x, y, w, h) },
    scrollTop: { get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, tall - h)); } }, scrollLeft: { get: () => left, set: (v: number) => { left = Math.max(0, Math.min(v, wide - w)); } },
  };
  for (const name in own) { Object.defineProperty(node, name, { configurable: true, ...own[name] }); leaving.push(() => { Reflect.deleteProperty(node, name); }); }
}
/** What is written on the page, as a number again. */
const number = (text: string): number => Number(text.replaceAll(",", ""));

/* ── the chat ── */
interface Sent { messages: { role: string; content: string }[]; temperature?: number; max_tokens?: number }
interface Asked { sent: Sent; signal: AbortSignal }
type Write = (piece: string | Uint8Array<ArrayBuffer>) => void;
/** What becomes of the n-th question: the model writes, the server refuses it, or nobody is there. */
type Answers = (n: number) => ((write: Write) => Promise<void>) | { status: number; reason: string } | null;
const utf8 = new TextEncoder(), event = (x: object): string => `data: ${JSON.stringify(x)}\n\n`, piece = (delta: object): string => event({ choices: [{ index: 0, delta }] });
/** What llama-server says at the end of an answer. */
const measured = (read: number, wrote: number, perSecond: number): string => event({ choices: [], usage: { prompt_tokens: read, completion_tokens: wrote }, timings: { predicted_n: wrote, predicted_per_second: perSecond } }) + "data: [DONE]\n\n";

/** Somebody opens the page and its chat. `asked` = what the model was asked, `calls` = everything that went over the network. */
async function talk(world: World, answers: Answers, address: Address = {}, server: Options = {}) {
  const asked: Asked[] = [], calls: { url: string; more: string }[] = [], others = fetch;
  world.server = new Stage(world, server);
  vi.stubGlobal("fetch", (url: string, o: RequestInit = {}) => {
    calls.push({ url, more: JSON.stringify([o.headers, o.body]) });
    if (!url.endsWith("/chat/completions")) return others(url, o);
    const signal = o.signal!, how = answers(asked.length);
    asked.push({ sent: JSON.parse(String(o.body)) as Sent, signal });
    return new Promise((ok, fail) => {
      signal.addEventListener("abort", () => fail(signal.reason as Error));
      world.later(20, () => {
        if (!how) fail(new TypeError("Failed to fetch"));
        else if (typeof how !== "function") ok({ ok: false, status: how.status, body: null, text: async () => how.reason });
        else ok({ ok: true, status: 200, body: new ReadableStream<Uint8Array>({ start(c) {
          let open = true;
          signal.addEventListener("abort", () => { if (open) c.error(signal.reason); open = false; });
          void how((x) => { if (open) c.enqueue(typeof x === "string" ? utf8.encode(x) : x); }).then(() => { if (open) c.close(); open = false; });
        } }) });
      });
    });
  });
  const page = await show(world, address), pass = passing(world);
  await pass(1);
  if (!(page.$(".chat") as HTMLDetailsElement).open) page.click(".chat summary h2");
  const input = page.$(".chat-input textarea") as HTMLTextAreaElement, type = (text: string) => { input.focus(); input.value = text; input.dispatchEvent(new Event("input", { bubbles: true })); };
  return {
    page, pass, asked, calls, input, type,
    say: async (text: string, seconds = 3) => { type(text); page.press("Enter"); await pass(seconds); },
    /** One of the settings, by what is written beside it. */
    set: (name: string, value: string) => { const node = page.$$(".chat-settings .field").find((f) => f.firstElementChild!.textContent === name)!.lastElementChild as HTMLInputElement; node.value = value; for (const e of ["input", "change"]) node.dispatchEvent(new Event(e, { bubbles: true })); },
    /** Of every answer what the model has said, and what stands below it. */
    said: () => page.$$(".msg.assistant .text").map((n) => n.textContent), foot: () => page.$$(".msg.assistant .foot span").map((n) => n.textContent),
  };
}
const nodes = (text: string): HTMLElement => { const box = document.createElement("div"); box.append(...markdown(text)); return box; };
const LETTER = ["## Ответ 🦙", "", "Это **важно**: файл `log_file_name`, а также мой_новый_файл.", "", "1. один", "", "2. два", "", "   и ещё", "   - глубже", "", "```sh", "ls *.txt  # **all** _of_ them", "", "echo \"<b>x</b>\"", "```", "", "| имя | байт |", "|:--|--:|", "| a_b_c | 1 |", "", "Конец: https://example.com/a_b."].join("\n");

describe("the chat", () => {
  it("shows an answer as it was written, wherever the network has cut it, and never a broken letter on the way", async () => {
    const world = new World(), SIZES = [1, 5, 1e6], letters = Array.from(LETTER), right = new Set(["", ...letters.map((_, i) => nodes(letters.slice(0, i + 1).join("")).innerHTML)]);
    /* the server sends some letters at a time, and a sign of life in between */
    const wire = utf8.encode(piece({ role: "assistant", content: null }) + letters.map((_, i) => (i % 3 ? "" : piece({ content: letters.slice(i, i + 3).join("") }) + (i % 60 ? "" : ":\n\n"))).join("") + piece({}) + measured(40, 90, 50));
    const seen: string[] = [], firsts: (Element | null)[] = [], last = () => chat.page.$$(".msg.assistant .text").at(-1)!, chat = await talk(world, (n) => async (write) => {
      firsts.length = 0;
      for (let at = 0, size = SIZES[n]!; at < wire.length; at += size) {
        write(wire.slice(at, at + size));
        if (at % 150 >= size) continue;
        await world.sleep(0.05);
        seen.push(last().innerHTML);
        if (last().children.length > 2) firsts.push(last().firstElementChild);
      }
    });
    for (const size of SIZES) {
      await chat.say("?", 6);
      expect([...last().children].map((n) => [n.localName, n.textContent]), `in pieces of ${size}`).toEqual([
        ["h4", "Ответ 🦙"], ["p", "Это важно: файл log_file_name, а также мой_новый_файл."], ["ol", "одиндваи ещёглубже"], ["pre", "ls *.txt  # **all** _of_ them\n\necho \"<b>x</b>\""], ["div", "имябайтa_b_c1"], ["p", "Конец: https://example.com/a_b."],
      ]);
      /* what is finished stays what it is: somebody may have selected it */
      expect(firsts.every((n) => n === last().firstElementChild)).toBe(true);
    }
    expect([...last().querySelectorAll("strong, code, li li, th, td, a")].map((n) => n.textContent)).toEqual(["важно", "log_file_name", "глубже", "ls *.txt  # **all** _of_ them\n\necho \"<b>x</b>\"", "имя", "байт", "a_b_c", "1", "https://example.com/a_b"]);
    /* at every moment there stood what the text up to there looks like */
    expect(seen.filter((is) => !right.has(is))).toEqual([]);
    expect(new Set(seen).size).toBeGreaterThan(10);
  });

  it("sends the whole conversation, but no thoughts, and no settings that nobody has made", async () => {
    const world = new World(), { page, asked, say, set, said } = await talk(world, (n) => async (write) => {
      write(piece({ reasoning_content: "The user " }) + piece({ reasoning_content: "says <hello>." }));
      await world.sleep(0.2);
      write(piece({ content: "Answer " }) + piece({ content: `number ${n + 1}` }) + measured(10, 5, 50));
    });
    await say("hello");
    const { messages, temperature, max_tokens } = asked[0]!.sent, thoughts = page.$(".thoughts") as HTMLDetailsElement;
    expect([messages, temperature, max_tokens]).toEqual([[{ role: "user", content: "hello" }], undefined, undefined]);
    expect([said(), thoughts.hidden, thoughts.open, thoughts.lastElementChild!.textContent]).toEqual([["Answer number 1"], false, false, "The user says <hello>."]);

    expect(page.$(".chat-settings").hidden).toBe(true);
    page.click("[aria-label='Settings of the chat']");
    expect(page.$(".chat-settings").hidden).toBe(false);
    set("System prompt", " Be brief. ");
    /* many a keyboard has a comma there */
    set("Temperature", "0,7");
    set("Longest answer", "200");
    await say("and now?");
    expect(asked[1]!.sent).toMatchObject({ temperature: 0.7, max_tokens: 200, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hello" }, { role: "assistant", content: "Answer number 1" }, { role: "user", content: "and now?" }] });

    page.click("[aria-label='Clear the conversation']");
    expect([page.$(".chat-log").hidden, said()]).toEqual([true, []]);
    await say("again");
    expect(asked[2]!.sent.messages).toEqual([{ role: "system", content: "Be brief." }, { role: "user", content: "again" }]);
  });

  it("gives the key to the server, and to nobody else", async () => {
    const world = new World(), { calls, asked, say } = await talk(world, () => async (write) => { write(piece({ content: "ok" })); }, { search: "?server=http://server&monitor=http://monitor&log=http://elsewhere/server.log", hash: "#key=very-secret" }, { key: "very-secret" });
    await say("hello");
    const told = (has: boolean) => [...new Set(calls.filter(({ more }) => more.includes("very-secret") === has).map(({ url }) => new URL(url).host))];
    expect([told(true), told(false)]).toEqual([["server"], ["monitor"]]);
    expect(calls.filter(({ url }) => url.includes("very-secret"))).toEqual([]);
    /* the chat and what is asked again and again */
    expect([asked.length, calls.length > 10]).toEqual([1, true]);
  });

  it("tells below an answer what the server has measured, and without that what has come and how long it took", async () => {
    const world = new World(), { pass, say, foot } = await talk(world, (n) => async (write) => {
      await world.sleep(0.48);
      for (let k = 0; k < 40; k++) { write(piece({ content: "word " })); await world.sleep(0.05); }
      if (n) write(measured(1234, 56, 41.4));
    });
    await say("how fast?", 1.55);
    /* 21 words after a second and a half; what stands there is a fifth of a second old at most */
    const [, seconds = NaN, count = NaN] = /^([\d.]+)s, (\d+) so far$/.exec(foot()[0]!)!.map(Number);
    expect(Math.abs(seconds - 1.45)).toBeLessThan(0.2);
    expect(Math.abs(count - 19)).toBeLessThan(4);
    await pass(3);
    await say("and with figures?");
    expect(foot()).toEqual(["40 out, first word after 0.5s, 20 tok/s", "1,234 in, 56 out, first word after 0.5s, 41 tok/s"]);
  });

  it("asks several times at once, and goes on with the first of the answers that are any good", async () => {
    const world = new World(), { page, asked, say, set, said, foot } = await talk(world, (n) => (n ? async (write) => { write(piece({ content: `answer ${n}` })); await world.sleep(0.5); } : { status: 503, reason: "Loading model" }));
    set("Same request at once", "3");
    await say("one of three");
    expect(asked.map((a) => a.sent.messages)).toEqual(Array(3).fill([{ role: "user", content: "one of three" }]));
    expect(said()).toEqual(["", "answer 1", "answer 2"]);
    expect(foot()).toEqual(["Error 503: Loading model", expect.stringMatching(/^#2: 1 out/), expect.stringMatching(/^#3: 1 out/)]);
    expect(page.$$(".msg.assistant .foot").map((f) => f.classList.contains("bad"))).toEqual([true, false, false]);
    set("Same request at once", "1");
    await say("next");
    expect(asked.length).toBe(4);
    expect(asked[3]!.sent.messages).toEqual([{ role: "user", content: "one of three" }, { role: "assistant", content: "answer 1" }, { role: "user", content: "next" }]);
  });

  it("stops at once, keeps what was written, and does not send a question again that got no answer", async () => {
    const world = new World(), { page, pass, asked, input, say, set, said, foot } = await talk(world, (n) => async (write) => {
      await world.sleep(n === 2 ? 60 : 0.1);
      for (let k = 0; k < 1000; k++) { write(piece({ content: `${k} ` })); await world.sleep(0.1); }
    }), buttons = () => [page.$("[aria-label='Send']"), page.$("[aria-label='Stop']")].map((b) => !b.hidden);
    set("Same request at once", "2");
    await say("count", 1);
    expect(buttons()).toEqual([false, true]);
    /* a second question has to wait, and is not lost; and nothing is cleared away under an answer */
    await say("faster", 0.5);
    page.click("[aria-label='Clear the conversation']");
    expect([asked.length, input.value, said().length]).toEqual([2, "faster", 2]);
    page.click("[aria-label='Stop']");
    await pass(0.3);
    const half = said();
    expect(half[0]).toMatch(/^0 1 2 [\d ]+$/);
    expect([foot(), asked.map((a) => a.signal.aborted), buttons()]).toEqual([["Stopped", "Stopped"], [true, true], [true, false]]);
    await pass(5);
    expect(said()).toEqual(half);

    set("Same request at once", "1");
    await say("nothing comes", 5);
    page.click("[aria-label='Stop']");
    await pass(0.3);
    await say("last", 1);
    expect(asked.at(-1)!.sent.messages).toEqual([{ role: "user", content: "count" }, { role: "assistant", content: expect.stringMatching(/^0 1 2 /) }, { role: "user", content: "last" }]);
  });

  it("says why there is no answer, and can be asked again", async () => {
    const world = new World(), { page, asked, say, said, foot } = await talk(world, (n) => (n === 0 ? null : n === 1 ? { status: 400, reason: "the request exceeds the available context size" } : async (write) => { write(piece({ content: "here" })); }));
    await say("anybody?");
    await say("too long");
    await say("short");
    expect(foot().slice(0, 2)).toEqual(["Error: Failed to fetch", "Error 400: the request exceeds the available context size"]);
    expect([said().at(-1), page.$("[aria-label='Stop']").hidden]).toEqual(["here", true]);
    expect(asked[2]!.sent.messages).toEqual([{ role: "user", content: "short" }]);
  });

  it("sends with Enter, but not in the middle of a new line or of a letter, and nothing that is empty", async () => {
    const world = new World(), { page, pass, asked, input, type } = await talk(world, () => async (write) => { write(piece({ content: "ok" })); });
    type("first line");
    page.press("Enter", { shiftKey: true });
    /* somebody chooses a Chinese letter with it */
    page.press("Enter", { isComposing: true });
    type("   ");
    page.press("Enter");
    await pass(1);
    expect(asked).toEqual([]);
    type(" first line\nsecond line ");
    page.click("[aria-label='Send']");
    await pass(1);
    expect(asked[0]!.sent.messages).toEqual([{ role: "user", content: "first line\nsecond line" }]);
    expect([page.text(".msg.user"), input.value]).toEqual(["first line\nsecond line", ""]);
  });

  it("goes down with the answer, unless somebody reads further up", async () => {
    const world = new World(), { page, pass, say } = await talk(world, () => async (write) => { for (let k = 0; k < 20; k++) { write(piece({ content: "word " })); await world.sleep(0.1); } }), log = page.$(".chat-log");
    /* one sees 300 of its 5000 pixels */
    lay(log, 0, 0, 600, 300, 5000);
    await say("tell me a lot", 1);
    expect(log.scrollTop).toBe(4700);
    log.scrollTop = 4680;
    await pass(0.2);
    expect(log.scrollTop).toBe(4700);
    log.scrollTop = 1200;
    await pass(1);
    expect(log.scrollTop).toBe(1200);
  });

  it("begins with what the address of the page says, stays open once it was, and gives an answer as it was written", async () => {
    const world = new World(), copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(), first = await talk(world, () => async (write) => { write(piece({ content: "**bold**" })); }, { search: "?server=http://server&prompt=What%20are%20you%3F" });
    leaving.push(() => copied.mockRestore());
    expect(first.input.value).toBe("What are you?");
    await first.say(first.input.value);
    expect(first.said()).toEqual(["bold"]);
    first.page.click("[aria-label='Copy the answer']");
    expect(copied.mock.calls).toEqual([["**bold**"]]);
    /* opened anew: all that is left is what the browser has kept */
    const again = await show(world), open = (page: Shown) => (page.$(".chat") as HTMLDetailsElement).open;
    expect(open(again)).toBe(false);
    again.click(".chat summary h2");
    expect(open(await show(world))).toBe(true);
  });
});

/* ── the sensors ── */
/** What the computer has said at a moment, by device, kind and name of the sensor: as a number, in bytes and not in GB, and in its own words. */
interface Said { t: number; is: Map<string, number>; says: Map<string, string> }
function listenTo({ computer }: Stage): Said[] {
  const all: Said[] = [], look = computer.look.bind(computer);
  computer.look = (now, busy) => {
    const root = look(now, busy), is = new Map<string, number>(), says = new Map<string, string>(), walk = (n: typeof root, device: string): void => {
      const name = [device, n["Type"], n.Text].join(" / ");
      if (n["SensorId"]) { is.set(name, Number(n["RawValue"])); says.set(name, n.Value); }
      for (const c of n.Children) walk(c, n["HardwareId"] ? n.Text : device);
    };
    walk(root, "");
    all.push({ t: now, is, says });
    return root;
  };
  return all;
}
const MB = 2 ** 20, GB = 2 ** 30, CARD = "NVIDIA GeForce RTX 5090 / ", CPU = "AMD Ryzen 7 9800X3D / ", DISK = "Samsung SSD 990 PRO 2TB / ";
const LOAD = CARD + "Load / GPU Core", HOT = CARD + "Temperature / GPU Core";
/** Every name on the page, the sensor that it stands for, how much of its unit is one on the page, and with how many decimals. */
const NAMES: readonly [name: string, sensor: string, unit: number, decimals: number][] = [
  ["GPU load", LOAD, 1, 0], ["GPU power", CARD + "Power / GPU Package", 1, 0], ["GPU memory", CARD + "Data / GPU Memory Used", GB, 1], ["GPU temperature", HOT, 1, 0], ["GPU shared mem.", CARD + "Data / D3D Shared Memory Used", GB, 1],
  ["GPU memory temp.", CARD + "Temperature / GPU Memory Junction", 1, 0], ["GPU clock", CARD + "Clock / GPU Core", 1, 0], ["GPU memory clock", CARD + "Clock / GPU Memory", 1, 0], ["GPU memory bus", CARD + "Load / GPU Memory Controller", 1, 0], ["GPU fan", CARD + "Fan / GPU Fan 1", 1, 0],
  ["GPU voltage", CARD + "Voltage / GPU Core Voltage", 1, 2], ["CPU load", CPU + "Load / CPU Total", 1, 0], ["CPU busiest core", CPU + "Load / CPU Core Max", 1, 0], ["CPU temperature", CPU + "Temperature / Core (Tctl/Tdie)", 1, 0], ["CPU power", CPU + "Power / Package", 1, 0],
  ["RAM", "Total Memory / Data / Memory Used", GB, 1], ["Disk read", DISK + "Throughput / Read Rate", MB, 1], ["Disk write", DISK + "Throughput / Write Rate", MB, 1], ["Disk activity", DISK + "Load / Total Activity", 1, 0], ["SSD temperature", DISK + "Temperature / Composite Temperature", 1, 0],
];

/** The address of a page that asks less often: a long story costs less then. */
const every = (ms: number): Address => ({ search: "?server=http://server&monitor=http://monitor&poll=" + ms });
/** Somebody opens the page with a server and its sensors behind it. `before` = what is done before that. */
async function open(address: Address = {}, before: (stage: Stage) => void = () => {}) {
  const world = new World(), stage = new Stage(world), said = listenTo(stage);
  world.server = stage;
  before(stage);
  const page = await show(world, address), pass = passing(world);
  await pass(3);
  const row = (name: string): HTMLElement => page.$$(".sensor-tile, .strip").find((n) => n.querySelector("h3, .strip-name")!.firstChild!.textContent === name)!, within = (name: string, selector: string) => row(name).querySelector<HTMLElement>(selector)!;
  return {
    world, pass, stage, said, page, row, value: (name: string) => within(name, "b"), range: (name: string) => within(name, ".range").textContent, beside: (name: string) => within(name, ".more").textContent, hint: (name: string) => within(name, "h3, .strip-name").title, plot: (name: string) => within(name, ".plot"),
    /** The last reading, once it stands on the page. */
    now: async (): Promise<Said> => { while (world.now - said.at(-1)!.t < 500) await pass(0.1); return said.at(-1)!; },
    chat: () => new Chat(stage.server, "one", words(9000)),
  };
}

describe("the sensors", () => {
  it("stand there as the computer has told them last, at rest and at work", async () => {
    const { pass, page, value, beside, hint, now, chat } = await open(), check = async () => {
      const { is } = await now(), whole = (sensor: string, unit = 1) => Math.round(is.get(sensor)! / unit), [rx, tx] = [whole(CARD + "Throughput / GPU PCIe Rx", MB), whole(CARD + "Throughput / GPU PCIe Tx", MB)];
      for (const [name, sensor, unit, decimals] of NAMES) expect(number(value(name).textContent), name).toBe(Number((is.get(sensor)! / unit).toFixed(decimals)));
      /* the whole of it, or its two halves */
      expect([beside("GPU memory"), beside("RAM"), beside("GPU fan"), beside("PCIe")]).toEqual(["of 32, 90%", "of 63", whole(CARD + "Control / GPU Fan 1") + "%", `↓${rx} ↑${tx}`]);
      expect(Math.abs(number(value("PCIe").textContent) - rx - tx)).toBeLessThanOrEqual(1);
      return is.get(LOAD)!;
    };
    expect(await check()).toBeLessThan(10);
    void chat().say(4000);
    await pass(8);
    expect(await check()).toBeGreaterThan(80);
    expect([value("Network").textContent, beside("Network")]).toEqual(["0.1", "↓0 ↑0.1"]);
    /* what has no room beside a name stands in its hint */
    expect([hint("CPU load"), hint("Disk activity"), hint("SSD temperature")]).toEqual([expect.stringContaining("5.2 GHz"), expect.stringContaining("Samsung SSD 990 PRO 2TB"), expect.stringContaining("98% life")]);
    /* each of them once */
    const all = page.$$(".sensor-tile, .strip:not([hidden])").map((n) => n.querySelector("h3, .strip-name")!.firstChild!.textContent);
    expect([new Set(all).size, NAMES.filter(([name]) => !all.includes(name))]).toEqual([all.length, []]);
  });

  it("have the average and the highest value of the period that is chosen", async () => {
    const { world, pass, stage, page, said, range, chat } = await open(every(2000)), one = chat();
    await world.play(async () => { for (let k = 0; k < 3; k++) await one.say(1500, 900, 1); });
    /* for a moment there is hardly any room left on the graphics card */
    stage.computer.spill = 2;
    await pass(3);
    stage.computer.spill = 0;
    await pass(68);
    const most: number[] = [], free: string[] = [], mean = (q: { t: number; v: number }[]) => q.slice(1).reduce((n, b, i) => n + (b.v + q[i]!.v) / 2 * (b.t - q[i]!.t), 0) / (q.at(-1)!.t - q[0]!.t);
    for (const key of ["2", "1"]) {
      page.press(key);
      await pass(2.5);
      const { from, to } = page.hud.state.frame!, inside = said.filter((s) => s.t >= from && s.t <= to);
      for (const [name, sensor, unit, decimals] of NAMES.filter(([n]) => n !== "GPU memory")) {
        const v = inside.map((s) => ({ t: s.t, v: s.is.get(sensor)! / unit })), [avg = NaN, hi = NaN] = range(name).match(/[\d,.]*\d/g)!.map(number);
        /* they are drawn once a second: what stands there may be two readings old */
        const means = [0, 1, 2].map((k) => mean(v.slice(0, v.length - k))), half = 0.51 * 10 ** -decimals;
        expect(hi, `${name}, highest`).toBe(Number(Math.max(...v.map((q) => q.v)).toFixed(decimals)));
        expect(avg, `${name}, average`).toBeGreaterThan(Math.min(...means) - half);
        expect(avg, `${name}, average`).toBeLessThan(Math.max(...means) + half);
        if (name === "GPU load") most.push(hi);
      }
      free.push(range("GPU memory"));
    }
    /* the minute has not seen what the five minutes have */
    expect([most[0]! > 90, most[1]! < 10, free]).toEqual([true, true, ["max 31.5, 0.3 free", "max 28.7, 3.1 free"]]);
  });

  it("turn yellow, orange and red where they get dangerous: the graphics card from 65 to 80 degrees, its memory where little is left", async () => {
    const { pass, stage, page, value, now, chat } = await open({}, (s) => { s.computer.hot = true; }), seen = new Set<number>(), level = (v: number, from: readonly number[]) => from.filter((limit) => v >= limit).length, color = (name: string) => value(name).style.color, colors = ["", ...HEAT];
    void chat().say(9000);
    for (let k = 0; k < 14; k++) {
      const t = (await now()).is.get(HOT)!;
      expect([color("GPU temperature"), color("GPU memory temp.")], `${t} °C`).toEqual([colors[level(t, [65, 70, 75, 80])], colors[level(t + 8, [80, 87, 93, 100])]]);
      seen.add(level(t, [65, 70, 75, 80]));
      await pass(1.5);
    }
    expect([...seen]).toEqual([0, 1, 2, 3, 4]);
    /* a line in a chart goes from one of them to the next, too */
    expect([drawn(page.$(".sensor-tiles canvas")).calls.has("createLinearGradient"), color("GPU memory")]).toEqual([true, ""]);
    /* 31.5 of 31.8 GB */
    stage.computer.spill = 2;
    await pass(1);
    await now();
    expect([value("GPU memory").textContent, color("GPU memory")]).toEqual(["31.5", HEAT[2]]);
  });

  it("take no room where a computer does not have them, and come as soon as it has", async () => {
    const { pass, stage, row, value } = await open({}, ({ computer }) => {
      const look = computer.look.bind(computer), cut = (n: ReturnType<typeof look>): typeof n => ({ ...n, Children: n.Children.filter((c) => !/^(Voltages|Fans|Controls)$/.test(c.Text)).map(cut) });
      /* the monitor was not started as administrator: temperature and power of the processor are 0, which means unknown */
      computer.guest = true;
      computer.look = (now, busy) => cut(look(now, busy));
    }), there = (...names: string[]) => names.map((name) => !row(name).hidden);
    expect(there("GPU voltage", "GPU fan", "CPU temperature", "CPU power")).toEqual([false, false, false, false]);
    expect(there("GPU clock", "CPU load", "RAM")).toEqual([true, true, true]);
    stage.computer.guest = false;
    await pass(2.5);
    expect([...there("CPU temperature", "CPU power", "GPU voltage"), value("CPU temperature").textContent]).toEqual([true, true, false, "52"]);
  });

  it("say so when nobody answers: what is to be done if there never was an answer, else since when", async () => {
    const { pass, stage, said, page, value } = await open({}, (s) => { s.computer.on = false; }), notice = () => (page.$(".rail .notice").hidden ? "" : page.text(".rail .notice")), values = () => NAMES.map(([name]) => value(name).textContent).join("");
    expect(notice()).toMatch(/^No answer from http:\/\/monitor\. .*LibreHardwareMonitor/);
    expect(values()).toMatch(/^—+$/);
    stage.computer.on = true;
    await pass(3);
    expect([notice(), page.$(".rail").classList.contains("offline"), values()]).toEqual(["", false, expect.not.stringContaining("—")]);
    stage.computer.on = false;
    const last = said.at(-1)!.t;
    /* one answer that got lost is no news */
    await pass(4);
    expect([notice(), values()]).toEqual(["", expect.not.stringContaining("—")]);
    await pass(8);
    expect(notice()).toContain(`since ${clock(last)}`);
    expect([page.$(".rail").classList.contains("offline"), values()]).toEqual([true, expect.stringMatching(/^—+$/)]);
  });

  it("are all in one list, by device, and those that say nothing are only counted", async () => {
    const { pass, stage, said, page, now } = await open(), list = () => page.$$(".all-list section").flatMap((s) => [...s.querySelectorAll(".s")].map((n): [name: string, value: string] => [[s.querySelector("h4"), n.querySelector("em"), n.querySelector("span")!.firstChild].map((q) => q!.textContent!.trim()).join(" / "), n.querySelector("b")!.textContent]));
    /* while nobody looks at it the engine does not even send it */
    expect(page.hud.state.hardware!.all).toBe(null);
    page.click(".all-sensors summary");
    await pass(2);
    const { says } = await now();
    expect(page.text(".all-sensors summary")).toBe(`All sensors (${says.size})`);
    expect(list()).toEqual([...says]);
    stage.computer.guest = true;
    await pass(2);
    await now();
    const quiet = [...said.at(-1)!.is].flatMap(([name, v]) => (name.startsWith(CPU) && v === 0 ? [name] : []));
    expect([page.text(".all-sensors summary"), parseInt(page.text(".all-list .note")), quiet.length]).toEqual([`All sensors (${says.size - 3})`, 3, 3]);
    expect(list().filter(([name]) => quiet.includes(name))).toEqual([]);
  });

  it("tell of a moment that is pointed at, all at once, and are back in the present afterwards", async () => {
    const { world, pass, page, said, value, beside, plot, now, chat } = await open(), one = chat();
    await world.play(async () => { for (let k = 0; k < 2; k++) await one.say(1500, 900, 1); });
    await pass(6);
    expect(number(value("GPU load").textContent)).toBeLessThan(10);
    const { from, to } = page.hud.state.frame!, busy = said.findLast((s) => s.is.get(LOAD)! > 80)!, [wide] = sizeOf(plot("GPU load"));
    page.point(plot("GPU load"), "pointermove", (busy.t - from) / (to - from) * wide, 20);
    await pass(0.1);
    /* the chart may have moved on by a moment: so it lies between the readings around it */
    const t = page.hud.hover.t!, near = said.filter((s) => Math.abs(s.t - t) < 2500);
    expect(Math.abs(t - busy.t)).toBeLessThan(2000);
    for (const [name, sensor, unit, decimals] of NAMES) {
      const v = near.map((s) => s.is.get(sensor)! / unit), step = 10 ** -decimals;
      expect(number(value(name).textContent), name).toBeGreaterThanOrEqual(Math.min(...v) - step);
      expect(number(value(name).textContent), name).toBeLessThanOrEqual(Math.max(...v) + step);
    }
    expect([page.text(".tip-title"), page.text(".tip-grid span"), page.text(".tip-grid b")]).toEqual([clock(t), "GPU load", value("GPU load").textContent + "%"]);
    /* the halves are known only of now */
    expect(beside("PCIe")).toBe("");
    page.point(plot("GPU load"), "pointermove", wide - 2, 20);
    await pass(0.1);
    expect([page.hud.hover.t! > t + 3000, page.text(".tip-title"), page.text(".tip-grid b")]).toEqual([true, clock(page.hud.hover.t!), value("GPU load").textContent + "%"]);
    page.point(plot("GPU load"), "pointerleave", 0, 0);
    expect([page.$(".tip").hidden, value("GPU load").textContent, beside("PCIe")]).toEqual([true, String(Math.round((await now()).is.get(LOAD)!)), expect.stringMatching(/^↓\d+ ↑\d+$/)]);
  });

  it("tell of a request that is pointed at: its average, of heat and memory the highest", async () => {
    const { world, pass, stage, page, said, value, chat } = await open(), one = chat(), written = () => drawn(page.$(".sensor-tiles canvas")).texts.map((q) => q.text);
    await world.play(async () => { for (let k = 0; k < 3; k++) await one.say(1500, 900, 1); });
    await pass(6);
    const { jobs, began } = stage.server, job = jobs[1]!, during = said.filter((s) => s.t >= began + job.from && s.t <= began + job.to), of = (sensor: string) => during.map((s) => s.is.get(sensor)!);
    expect(during.length).toBeGreaterThan(3);
    /* the first one is at the bottom */
    page.point(page.$$(".requests tr.row").at(-2)!, "pointerover", 5, 5);
    await pass(0.3);
    const told = written(), load = of(LOAD);
    expect(told).toEqual([expect.stringMatching(/^avg \d+%$/), expect.stringMatching(/^avg \d+ W$/), "max 28.7 GB", expect.stringMatching(/^max \d+°C$/)]);
    expect(Math.abs(parseInt(told[0]!.slice(4)) - load.reduce((a, b) => a + b, 0) / load.length)).toBeLessThan(4);
    expect(Math.abs(parseInt(told[3]!.slice(4)) - Math.max(...of(HOT)))).toBeLessThanOrEqual(1);
    /* and the present stands beside the names all the while */
    expect(number(value("GPU load").textContent)).toBeLessThan(10);
    page.point(".requests tbody", "pointerleave", 0, 0);
    await pass(0.3);
    expect(written()).toEqual([]);
  });

  it("open as a large chart, each its own", async () => {
    const { world, pass, page, row, range, chat } = await open(), figure = (name: string) => number(/[\d,.]+/.exec(page.$$(".large .figure").find((n) => n.querySelector(".label")!.textContent === name)!.querySelector("b")!.textContent)![0]);
    await world.play(() => chat().say(1500, 0, 3));
    for (const [name, title] of [["CPU temperature", "CPU temperature"], ["GPU power", "GPU power"], ["PCIe", "PCIe traffic"]] as const) {
      page.click(row(name).querySelector("button")!);
      await pass(1.2);
      const pick = page.$(".large select.title") as HTMLSelectElement;
      expect([pick.options[pick.selectedIndex]!.textContent, figure("Highest")]).toEqual([title, number(range(name).match(/[\d,.]*\d/g)![1]!)]);
      page.press("Escape");
      await pass(0.2);
    }
  });

  it("are neither asked nor shown without an address", async () => {
    const world = new World(), stage = new Stage(world), said = listenTo(stage), hosts = new Set<string>(), all = fetch;
    world.server = stage;
    vi.stubGlobal("fetch", (url: string, o?: RequestInit) => { hosts.add(new URL(url).host); return all(url, o); });
    const page = await show(world, { search: "?server=http://server" });
    await world.play(() => new Chat(stage.server, "one", words(5000)).say(2000));
    await passing(world)(5);
    expect([[...hosts], said]).toEqual([["server"], []]);
    expect(page.$$(".rail, .divider, .sensor-tile, .strip")).toEqual([]);
    expect(document.body.textContent).not.toMatch(/GPU load|GPU power|GPU temp|°C|\bWh\b/);
  });
});

describe("the line between the columns", () => {
  /** The width that the column of the sensors has been given in a window of 1700 pixels; null = as it is at first. */
  const width = (page: Shown): number | null => { const share = /([\d.]+)%, /.exec(page.$("main").style.getPropertyValue("--rail")); return share && Math.round(Number(share[1]) / 100 * 1700); };
  /** In place of what the browser would lay out: the column is as wide as the page has set it, 460 at first. */
  async function line(address: Address = {}) {
    const at = await open(address), { page } = at;
    Object.defineProperty(page.$("main"), "clientWidth", { get: () => 1700 });
    Object.defineProperty(page.$(".rail"), "offsetWidth", { get: () => width(page) ?? 460 });
    return { ...at, width: () => width(page), drag: (from: number, ...to: number[]) => { page.point(".divider", "pointerdown", from, 300); for (const x of to) page.point(".divider", "pointermove", x, 300); page.point(".divider", "pointerup", to.at(-1) ?? from, 300); } };
  }
  it("goes with the mouse, leaves room for both columns, and stays where it was put", async () => {
    const { world, page, width, drag } = await line();
    page.point(".divider", "pointerdown", 1240, 300, { button: 2 });
    page.point(".divider", "pointermove", 1000, 300);
    expect(width()).toBe(null);
    drag(1240, 1200, 1140);
    expect(width()).toBe(560);
    /* it was let go: the mouse goes on alone */
    page.point(".divider", "pointermove", 600, 300);
    expect(width()).toBe(560);
    drag(1140, 20);
    expect(width()).toBe(1700 - 560);
    drag(560, 1690);
    expect(width()).toBe(250);
    drag(1450, 1300);
    expect(width()).toBe(400);
    expect((await line({ store: Object.fromEntries(world.local) })).width()).toBe(400);
  });
  it("goes with the keys, which move nothing else then, and back with a double click", async () => {
    const { page, width, drag, world } = await line();
    drag(1240, 1200);
    page.$(".divider").focus();
    page.press("ArrowLeft");
    page.press("ArrowLeft");
    expect(width()).toBe(500 + 32);
    page.press("ArrowRight");
    expect([width(), page.hud.hover.t]).toEqual([500 + 16, null]);
    page.$(".divider").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(width()).toBe(null);
    expect((await line({ store: Object.fromEntries(world.local) })).width()).toBe(null);
  });
});

/* ── the small window ── */
/** A window as the browser gives it for this, with a document of its own. */
class Floating extends EventTarget {
  readonly document = document.implementation.createHTMLDocument("");
  readonly devicePixelRatio = 2;
  close(): void { this.dispatchEvent(new Event("pagehide")); }
}
/** A server that is always equally fast, as `tools/llama.ts` says: 7,000 tokens a second are read and 200 written. */
const steady = (context: number) => (stage: Stage): void => { stage.server = new Server(stage.clock, { context }); };

describe("the small window", () => {
  async function float(address: Address = {}, give: () => Promise<Floating> = async () => new Floating()) {
    const windows: Floating[] = [];
    vi.stubGlobal("documentPictureInPicture", { requestWindow: async () => { const w = await give(); windows.push(w); return w; } });
    const at = await open(address, steady(80_000)), { page } = at, tool = () => page.$$(".tool").find((n) => /small window/i.test(n.title))!, $ = (selector: string) => windows.at(-1)!.document.querySelector<HTMLElement>(selector)!;
    page.click(tool());
    await at.pass(1);
    return { ...at, windows, tool, $, state: () => $("#s b").textContent, reads: () => $(".rd").textContent,
      /** Its large figure, and whether it is one of now or, in grey, that of the last answer. */
      speed: (): [number, boolean] => [number($(".n span").textContent), !$(".n span").style.color],
      /** Tokens in the context, and how much of its bar they take. */
      context: (): [tokens: number, percent: number] => { const [, n = "", k] = /^([\d.]+)(k?) of 80k$/.exec($(".c > :last-child").textContent)!; return [Number(n) * (k ? 1000 : 1), parseFloat($(".bar i").style.width)]; } };
  }

  it("tells what the server does, how fast it is, how full the context is, and how the graphics card is", async () => {
    const { pass, stage, $, speed, state, reads, context, value, now } = await float(), one = new Chat(stage.server, "one", words(30_000)), full = async (color: string) => {
      await pass(1);
      const [tokens, percent] = context(), held = stage.server.held();
      expect([Math.abs(tokens - held) < 800, Math.abs(percent - held / 800) < 1, $(".bar i").style.background]).toEqual([true, true, color]);
    };
    expect([state(), speed(), reads()]).toEqual(["Idle", [0, false], ""]);
    void one.say(2200, 0, 0);
    await pass(3.5);
    expect([state(), speed()]).toEqual(["Reading", [0, false]]);
    expect(Math.abs(number(reads().replace(" tok/s", "")) / 7000 - 1)).toBeLessThan(0.2);
    await pass(5);
    expect([state(), Math.abs(speed()[0] - 200) < 3, speed()[1], reads(), $(".end").textContent]).toEqual(["Generating", true, true, "", expect.stringMatching(/^\d+ tokens in \ds$/)]);
    await full("");
    /* while one slot writes another one reads */
    void new Chat(stage.server, "two", words(30_000)).say(100, 0, 0);
    await pass(3);
    expect([state(), reads()]).toEqual(["Generating", expect.stringMatching(/^reading [\d,]+ tok\/s$/)]);
    await now();
    expect([...$(".g").children].map((n) => n.textContent)).toEqual(["GPU", ...(["GPU load", "GPU temperature", "GPU power", "GPU memory"] as const).map((name, i) => value(name).textContent + ["%", " °C", " W", " GB"][i])]);
    await pass(8);
    expect([state(), Math.abs(speed()[0] - 200) < 3, speed()[1], reads()]).toEqual(["Idle", true, false, ""]);
    /* 63,000 of 80,000 tokens, and then 75,000 */
    await full(HEAT[0]);
    void one.say(2000, 42_000, 0);
    await pass(12);
    await full(HEAT[2]);
    stage.line = "refused";
    await pass(12);
    expect([state(), $("#s").className, $(".end").textContent]).toEqual(["Server is off", "bad", expect.stringContaining("no answer since")]);
  });

  it("draws the last two minutes, with the present at its right edge", async () => {
    const { page, pass, $, chat } = await float(every(5000)), live = () => page.hud.state.live!, left = async () => {
      const at: number[] = [], note = (x: number) => { at.push(x); };
      Object.assign(drawn($("canvas")).context, { moveTo: note, lineTo: note });
      await pass(6);
      expect(Math.max(...at)).toBe(600);
      return Math.min(...at);
    };
    void chat().say(40_000);
    while (live().gen === null) await pass(1);
    const began = live().now;
    await pass(50);
    /* it is 600 pixels wide: one for a fifth of a second */
    expect(await left()).toBeCloseTo(600 - (live().now - began) / 200, 0);
    await pass(70);
    const first = await left();
    expect([first >= 0, first < 26]).toEqual([true, true]);
  });

  it("is opened and closed with its button, and the button knows when it was closed by itself", async () => {
    const { page, pass, tool, windows, state } = await float(), pressed = () => tool().getAttribute("aria-pressed"), click = async () => { page.click(tool()); await pass(0.1); };
    expect([pressed(), windows.length]).toEqual(["true", 1]);
    windows[0]!.close();
    expect(pressed()).toBe("false");
    await click();
    expect([pressed(), windows.length, state()]).toEqual(["true", 2, "Idle"]);
    await click();
    expect([pressed(), windows.length]).toEqual(["false", 2]);
  });
  it("is not missed where the browser refuses it or has none", async () => {
    const { tool } = await float({}, () => Promise.reject(new Error("not allowed")));
    expect(tool().getAttribute("aria-pressed")).toBe("false");
    vi.unstubAllGlobals();
    expect((await open()).page.$$(".tool").filter((n) => /small window/i.test(n.title))).toEqual([]);
  });
});

/* ── sounds ── */
/** A loudspeaker that writes down what it is told to play. */
class Speaker {
  static all: Speaker[] = [];
  static clock: { now: number };
  readonly tones: { hz: number; from: number; to: number; heard: () => boolean }[] = [];
  readonly destination = {};
  on = true;
  constructor() { Speaker.all.push(this); }
  get currentTime(): number { return Speaker.clock.now / 1000; }
  async resume(): Promise<void> { this.on = true; }
  async suspend(): Promise<void> { this.on = false; }
  private part<T extends object>(own: T) { const node = { ...own, next: null as object | null, connect<N extends object>(to: N): N { node.next = to; return to; } }; return node; }
  createGain() { const above = (v: number) => { if (!(v > 0)) throw new RangeError("a sound cannot fade to nothing"); }; return this.part({ gain: { setValueAtTime: above, exponentialRampToValueAtTime: above } }); }
  createOscillator() {
    /* it is heard if what it is connected to leads to the loudspeaker */
    const { destination } = this, tone = { hz: 0, from: NaN, to: NaN, heard: () => { let at: { next?: object | null } | null | undefined = node; while (at && at !== destination) at = at.next; return !!at; } };
    const node = this.part({ frequency: { set value(hz: number) { tone.hz = hz; } }, start: (t: number) => { tone.from = t; }, stop: (t: number) => { tone.to = t; } });
    this.tones.push(tone);
    return node;
  }
}
describe("sounds", () => {
  async function listen(address: Address = {}) {
    Speaker.all = [];
    vi.stubGlobal("AudioContext", Speaker);
    const at = await open(address, (s) => { steady(200_000)(s); Speaker.clock = s.clock; }), { page } = at;
    let known = 0;
    return { ...at, tool: () => page.$$(".tool").find((n) => n.title.startsWith("Sound"))!,
      /** What was heard since it was asked last: how high each tone was. */
      heard: () => { const all = Speaker.all.flatMap((s) => s.tones), fresh = all.slice(known); known = all.length; expect(fresh.every((t, i) => t.heard() && t.to > t.from && t.from > (fresh[i - 1]?.from ?? 0))).toBe(true); return fresh.map((t) => t.hz); } };
  }

  it("tell with a tune each that the context is nearly full, that long work is over, and that the server is gone", async () => {
    const { world, pass, stage, page, tool, heard, chat } = await listen(every(4000)), one = chat();
    page.click(tool());
    await pass(0.5);
    /* so one hears that it works */
    const done = heard();
    expect(done.length).toBeGreaterThan(1);
    await world.play(async () => { for (const more of [0, 60_000, 60_000]) await one.say(100, more, 1); });
    void one.say(13_000, 55_000, 0);
    await pass(20);
    const notice = heard();
    await pass(70);
    /* more than a minute of work is over since a quarter of a minute */
    expect(heard()).toEqual(done);
    stage.line = "refused";
    await pass(15);
    const alarm = heard();
    expect([notice.length > 1, alarm.length > 1, new Set([done, notice, alarm].map(String)).size]).toEqual([true, true, 3]);
    /* an open audio device can keep a laptop awake */
    expect(Speaker.all.map((s) => s.on)).toEqual([false]);

    page.click(tool());
    stage.line = "open";
    await world.play(() => one.say(300, 0, 1));
    stage.line = "refused";
    await pass(15);
    expect([tool().getAttribute("aria-pressed"), page.hud.state.live!.health.label, heard()]).toEqual(["false", "Server is off", []]);
  });

  it("are remembered, but the browser allows them only after a click on the page", async () => {
    const first = await listen();
    first.page.click(first.tool());
    const { world, pass, stage, page, tool, heard, chat } = await listen({ store: Object.fromEntries(first.world.local) }), alarm = async () => { stage.line = "open"; await world.play(() => chat().say(300, 0, 1)); stage.line = "refused"; await pass(12); };
    expect([tool().getAttribute("aria-pressed"), tool().title]).toEqual(["true", expect.stringContaining("only after a click")]);
    await alarm();
    expect(Speaker.all).toEqual([]);
    page.point(".hud", "pointerdown", 300, 300);
    expect(tool().title).not.toContain("only after a click");
    await alarm();
    expect(heard().length).toBeGreaterThan(1);
  });
});

/* ── scrollbars ── */
describe("scrollbars", () => {
  /** A page with a list of 800 pixels, of which its card shows 160. `bars` = how much room those of the system take. */
  async function scrolling(bars: number) {
    const at = await open(), { page } = at, list = document.createElement("div"), card = document.createElement("div"), { get } = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!;
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return get!.call(this) as number - (this.className === "bar-probe" ? bars : 0); } });
    /* they are looked at anew then: macOS changes them when a mouse is connected */
    window.dispatchEvent(new Event("resize"));
    list.style.overflowX = list.style.overflowY = "auto";
    card.append(list);
    page.$("main").append(card);
    lay(card, 100, 100, 300, 200);
    lay(list, 100, 120, 290, 160, 800);
    const bar = () => page.$$(".bar-thumb.y.on")[0];
    return { ...at, list, bar, place: () => { const { top = "", height = "" } = bar()?.style ?? {}; return [top, height].map(parseFloat); }, scroll: (box: HTMLElement, to: number) => { box.scrollTop = to; (box === document.documentElement ? document : box).dispatchEvent(new Event("scroll")); } };
  }

  it("of our own lie over the list that is moved or pointed at, where those of the system would take room", async () => {
    const { pass, page, list, bar, place, scroll } = await scrolling(15);
    expect(bar()).toBe(undefined);
    page.point(list, "pointerover", 200, 200);
    /* a fifth of 160 pixels, from the upper edge of the list in its card down to the lower one */
    expect([place(), bar()!.parentElement === list.parentElement]).toEqual([[20, 32], true]);
    await pass(5);
    scroll(list, 640);
    expect(place()).toEqual([20 + 160 - 32, 32]);
    page.point("main", "pointerover", 900, 600);
    await pass(1.2);
    expect(bar()).toBe(undefined);
    /* moved with the keys: it is seen for a moment */
    scroll(list, 320);
    expect(place()).toEqual([20 + 64, 32]);
    await pass(1.2);
    expect(bar()).toBe(undefined);
    /* what is too wide has one below, half as long as the list if one sees half of it */
    lay(list, 100, 120, 290, 160, 160, 580);
    list.scrollLeft = 290;
    scroll(list, 0);
    const { left, width } = page.$(".bar-thumb.x.on").style;
    expect([bar()!.hidden, parseFloat(left), parseFloat(width)]).toEqual([true, 145, 145]);
    /* one that is seen goes together with its list */
    scroll(list, 100);
    list.remove();
    await pass(0.3);
    expect(page.$$(".bar-thumb:not(.page)")).toEqual([]);
  });
  it("of our own can be dragged, and the wheel goes through them", async () => {
    const { pass, page, list, bar } = await scrolling(15);
    page.point(list, "pointerover", 200, 200);
    const thumb = bar()!;
    page.point(thumb, "pointerdown", 385, 130);
    page.point(thumb, "pointermove", 385, 130 + 64);
    expect(list.scrollTop).toBe(320);
    /* held it stays, wherever the pointer is */
    page.point("main", "pointerover", 900, 600);
    await pass(3);
    expect(bar()).toBe(thumb);
    page.point(thumb, "pointermove", 385, 130);
    thumb.dispatchEvent(new Event("lostpointercapture"));
    page.point(thumb, "pointermove", 385, 400);
    expect(list.scrollTop).toBe(0);
    thumb.dispatchEvent(new WheelEvent("wheel", { deltaY: 90, bubbles: true, cancelable: true }));
    expect(list.scrollTop).toBe(90);
    await pass(1.5);
    expect(bar()).toBe(undefined);
  });
  it("of the page is at the right edge of the window, down to the status bar", async () => {
    const { page, bar, place, scroll } = await scrolling(15), root = document.documentElement;
    lay(root, 0, 0, 1024, 768, 3072);
    lay(page.$("footer.bar"), 0, 736, 1024, 32);
    page.point("main", "pointermove", 900, 300);
    expect(bar()).toBe(undefined);
    page.point("main", "pointermove", 1015, 300);
    const [top = NaN, height = NaN] = place();
    expect([top, Math.abs(height - 732 / 4) < 1]).toEqual([2, true]);
    scroll(root, 3072 - 768);
    expect(place()[0]! + height).toBeCloseTo(734, 0);
  });
  it("are those of the system where they take no room, as on a Mac", async () => {
    const { pass, page, list, scroll } = await scrolling(0);
    page.point(list, "pointerover", 200, 200);
    scroll(list, 100);
    page.point("main", "pointermove", 1020, 300);
    await pass(2);
    expect([page.$$(".bar-thumb"), document.documentElement.classList.contains("own-bars")]).toEqual([[], false]);
  });
});

/* ── the card of the keys ── */
describe("the card of the keys", () => {
  it("says what the keys do, and they do it", async () => {
    const { world, pass, page, chat } = await open(), { state, view, hover } = page.hud, one = chat(), cards = () => page.$$("dialog.help").length, seconds = () => Math.round((state.frame!.to - state.frame!.from) / 1000), is = (selector: string, name: string) => page.$(selector).classList.contains(name);
    const press = async (key: string, shiftKey = false) => { page.press(key, { shiftKey }); await pass(0.2); }, chart = () => { const pick = page.$(".large select.title") as HTMLSelectElement; return pick.options[pick.selectedIndex]!.textContent; };
    await world.play(async () => { for (let k = 0; k < 2; k++) await one.say(900, 700, 2); });
    /** What somebody expects who has read a line of the card. `key` = presses the first key that it names, or another one. */
    const does: Record<string, (key: (k?: number) => Promise<void>) => Promise<void>> = {
      "the last run": async (key) => { await key(); expect(page.text(".periods [aria-pressed=true]")).toBe("Last run"); },
      "one minute up to two days": async (key) => { const all: number[] = []; for (let k = 0; k < 10; k++) { await key(k); all.push(seconds()); } expect([all[0], all[8], all[9], [...all].sort((a, b) => a - b)]).toEqual([60, 86_400, 2 * 86_400, all]); },
      "step through the chart": async (key) => { await key(); await key(); const t = hover.t!; await key(); expect(hover.t).toBeLessThan(t); await key(1); await key(1); expect(hover.t).toBeGreaterThan(t); },
      "move through time": async (key) => { await key(); const { to } = state.frame!; await key(); expect(state.frame!.to).toBeLessThan(to); await key(1); expect(state.frame!.to).toBe(to); },
      "zoom": async (key) => { await key(); expect(seconds()).toBeLessThan(250); await key(1); await key(1); expect(seconds()).toBeGreaterThan(400); },
      "pin the moment": async (key) => { await press("ArrowLeft"); const t = hover.t!; await key(); page.click(".chip:has(.many):not([hidden])"); expect(page.text(".pop.pins .entry b")).toBe(clock(t)); await press("Escape"); },
      "back to the present": async (key) => { await press("ArrowLeft"); await press("ArrowLeft", true); expect(state.frame!.live).toBe(false); await key(); await key(); expect([hover.t, view.range, state.frame!.live]).toEqual([null, null, true]); },
      "pause": async (key) => { await key(); expect(is(".bar .led", "warn")).toBe(true); await key(); expect(is(".bar .led", "on")).toBe(true); },
      "only the large chart": async (key) => { await key(); expect(is("body", "focus")).toBe(true); await key(); expect(is("body", "focus")).toBe(false); },
      "the next large chart": async (key) => { page.click("[aria-label='Open as a large chart: Context']"); await pass(0.2); const first = chart(); await key(1); expect(chart()).not.toBe(first); await key(); expect(chart()).toBe(first); await press("Escape"); },
      "this card": async (key) => { await key(); expect(cards()).toBe(1); await key(); expect(cards()).toBe(0); },
    }, NAMED: Record<string, string> = { "←": "ArrowLeft", "→": "ArrowRight", "−": "-", Esc: "Escape", Space: " " };
    await press("?");
    const card = page.$$(".help section").filter((s) => /Time|Page/.test(s.firstElementChild!.textContent)).flatMap((s) => [...s.querySelectorAll("dl > div")].map((n) => [...n.children].map((c) => c.textContent)));
    expect(card.map(([, what]) => what)).toEqual(Object.keys(does));
    /* while it is open no other key goes to what lies behind it */
    await press("1");
    expect(seconds()).toBe(300);
    await press("Escape");
    for (const [names = "", what = ""] of card) {
      const keys = names.replace("1 … 9", "1 2 3 4 5 6 7 8 9").split(/[ ,]+/).filter((k) => k !== "Shift").map((k) => NAMED[k] ?? k);
      await press("2");
      await does[what]!((k = 0) => press(keys[k]!, names.startsWith("Shift")));
    }
  });
  it("closes with its cross and with a click beside it, but not with one on it", async () => {
    const { page } = await open(), tool = page.$$(".tool").find((n) => n.title.startsWith("Keys"))!, cards = () => page.$$("dialog.help").length;
    page.click(tool);
    page.point(".help-lists", "pointerdown", 500, 300);
    expect(cards()).toBe(1);
    page.click(".help [aria-label='Close']");
    expect(cards()).toBe(0);
    page.click(tool);
    page.point("dialog.help", "pointerdown", 5, 5);
    expect(cards()).toBe(0);
  });
});

/* ── the note beside the pointer ── */
describe("the note beside the pointer", () => {
  /* it asks for open cards, and only with a page the made-up browser knows what those are */
  beforeEach(async () => { await show(new World()); });
  it.each([["a wide window", 1024, 768, 180, 90], ["a phone", 360, 740, 320, 130]])("is whole and never under the pointer in %s", (_where, w, h, wide, high) => {
    vi.stubGlobal("innerWidth", w);
    vi.stubGlobal("innerHeight", h);
    showTip(0, 0, tipLines("first", []));
    const box = document.querySelector<HTMLElement>(".tip")!, wrong: string[] = [];
    Object.defineProperties(box, { offsetWidth: { configurable: true, value: wide }, offsetHeight: { configurable: true, value: high } });
    for (const over of [false, true]) for (let x = 0; x <= w; x += w / 10) for (let y = 0; y <= h; y += h / 10) {
      showTip(x, y, tipLines(`${w}`, []), over);
      const [left = NaN, top = NaN] = /translate\((-?\d+)px, ?(-?\d+)px\)/.exec(box.style.transform)!.slice(1).map(Number), whole = left >= 0 && top >= 0 && left + wide <= w && top + high <= h, free = x < left || x > left + wide || y < top || y > top + high;
      /* above or below as it was wished, wherever there is room for that */
      const wished = over ? y <= high + 30 || top + high < y : y >= h - high - 30 || top > y;
      if (!whole || !free || !wished) wrong.push(`at ${x}, ${y}${over ? ", rather above" : ""}: ${left}, ${top}`);
    }
    expect(wrong).toEqual([]);
    hideTip();
    expect(box.hidden).toBe(true);
  });
  it("lies in an open dialog, for that covers all that is outside of it", () => {
    const dialog = document.createElement("dialog"), box = () => document.querySelector(".tip")!, content = tipLines("12:30:00", [{ name: "GPU load", value: "93%", color: "#76b900" }, { name: "from – to", value: "90% – 97%", more: "3s" }], "Heat");
    document.body.append(dialog);
    dialog.showModal();
    showTip(100, 100, content);
    expect(box().parentElement).toBe(dialog);
    expect([...box().querySelectorAll(".tip-title, span, b, em, .tip-foot")].map((n) => n.textContent)).toEqual(["12:30:00", "GPU load", "93%", "", "from – to", "90% – 97%", "3s", "Heat"]);
    dialog.close();
    showTip(100, 100, content);
    expect(box().parentElement).toBe(document.body);
    hideTip();
    dialog.remove();
  });
});

/* ── what a model writes ── */
describe("Markdown", () => {
  it("gives its signs their meaning, and leaves those alone that are part of a word or of a sum", () => {
    const look = (text: string) => nodes(text).innerHTML.replace(/ (target|rel)="[^"]*"/g, "").replace(/^<p>(.*)<\/p>$/s, "$1");
    expect(["**bold** and *thin* and _thin_", "**all *of* it**", "~~gone~~ `a * b * c` ``a`b``", "[a **link**](https://a.example/x)", "see https://a.example/x?q=1, or (http://b.example/y)."].map(look)).toEqual([
      "<strong>bold</strong> and <em>thin</em> and <em>thin</em>", "<strong>all <em>of</em> it</strong>", "<s>gone</s> <code>a * b * c</code> <code>a`b</code>", '<a href="https://a.example/x">a <strong>link</strong></a>',
      'see <a href="https://a.example/x?q=1">https://a.example/x?q=1</a>, or (<a href="http://b.example/y">http://b.example/y</a>).',
    ]);
    for (const text of ["2 * 3 * 4 = 24", "a*b*c", "snake_case_name, мой_файл_данных", "**not closed", "`neither"]) expect(look(text)).toBe(text);
    expect(nodes("# One\n\n###### Six\n\n> quoted\n\n3. three\n4. four\n\n---\n\n| a | b |\n|:-:|--:|\n| 1 |").innerHTML).toBe('<h3>One</h3><h6>Six</h6><blockquote><p>quoted</p></blockquote><ol start="3"><li>three</li><li>four</li></ol><hr><div class="scroll-x"><table><thead><tr><th style="text-align:center">a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td style="text-align:center">1</td><td style="text-align:right"></td></tr></tbody></table></div>');
  });

  const BAD = ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "<svg/onload=alert(1)>", "<iframe src=\"https://a.example\"></iframe>", "<a href=\"javascript:alert(1)\">x</a>", "<style>*{display:none}</style>", "&lt;b&gt;", "javascript:alert(1)", "file:///etc/passwd", "[x](javascript:alert(1))", "[x](JaVaScript:alert(1))", "[x](data:text/html,<script>alert(1)</script>)", "[x]( https://a.example)", "[x](https://a.example\"onclick=\"alert(1))", "![x](https://a.example/seen.png)", "https://a.example/\"onclick=\"alert(1)", "[<img src=x onerror=alert(1)>](https://a.example)"];
  it("becomes nothing that runs, nothing that is loaded, and no other element than its own, whatever a model writes and wherever", () => {
    const KNOWN = /^(p|h[3-6]|pre|code|hr|blockquote|[uo]l|li|div|table|thead|tbody|tr|t[hd]|strong|em|s|a)$/, FINE = /^(href=https?:\/\/.*|target=_blank|rel=noopener noreferrer|class=scroll-x|start=\d+|data-lang=.*|style=text-align:(center|right))$/;
    for (const bad of BAD) {
      for (const way of [bad, `**${bad}**`, `*${bad}*`, `\`${bad}\``, `# ${bad}`, `> ${bad}`, `- ${bad}`, `1. ${bad}\n   - ${bad}`, `| ${bad} | b |\n|---|---|\n| ${bad} | ${bad} |`, "```" + bad + "\n" + bad + "\n```", `[${bad}](https://a.example)`, `[x](https://a.example/${bad})`, `~~${bad}~~`]) {
        const all = [...nodes(way).querySelectorAll("*")];
        expect(all.map((n) => n.localName).filter((name) => !KNOWN.test(name)), way).toEqual([]);
        expect(all.flatMap((n) => [...n.attributes].map((a) => `${a.name}=${a.value}`)).filter((a) => !FINE.test(a)), way).toEqual([]);
        /* a page that is opened from here knows nothing of this one */
        expect(all.filter((n) => n.localName === "a" && (n.getAttribute("target") !== "_blank" || n.getAttribute("rel") !== "noopener noreferrer")), way).toEqual([]);
      }
      /* and one can read what was written */
      if (!/^!?\[/.test(bad)) expect(nodes(bad).textContent).toBe(bad);
    }
  });
  it("is made of answers only: what somebody writes himself, and what the model thinks, stays as it is", async () => {
    const world = new World(), { page, say } = await talk(world, () => async (write) => { write(piece({ reasoning_content: "<b>*so*</b>", content: BAD.join("\n\n") })); });
    await say("<b>**me**</b>");
    expect([page.text(".msg.user"), page.text(".thoughts div"), page.$$(".chat-log :is(script, img, iframe, style, svg:not(.icon), b)")]).toEqual(["<b>**me**</b>", "<b>*so*</b>", []]);
  });
});

/* ── figures and colours ── */
describe("figures and colours", () => {
  it("tell amounts as somebody would write them", () => {
    expect([0.532, 45.26, 450.4, 1234, 25_600].map(energy)).toEqual(["0.5 Wh", "45.3 Wh", "450 Wh", "1.23 kWh", "25.6 kWh"]);
    expect([0, 0.00123, 0.126, 1.5, 12.345, 1234.6].map((v) => money(v, "€"))).toEqual(["€0", "€0.0012", "€0.13", "€1.50", "€12.35", "€1,235"]);
    expect([withUnit(230.4, "tok/s", 0), withUnit(41.26, "%", 1), withUnit(99.97, "%", 0), withUnit(3, "", 0), exact(4.567), exact(12_345.67)]).toEqual(["230 tok/s", "41.3%", "99.9%", "3", "4.57", "12,345.7"]);
    expect([whole(null), whole(1234.5), fmtRate(9.96), fmtRate(4.44), fmtRate(41.4)]).toEqual(["—", "1,235", "10", "4.4", "41"]);
  });
  it("tell the day only of what was not today, and every day has a key of its own, wherever it is read", () => {
    const at = (d: number, h: number, m: number, s: number) => new Date(2026, 11, d, h, m, s).getTime(), now = at(30, 23, 59, 59), wrong: string[] = [];
    expect([when(at(30, 0, 0, 1), true, now), when(at(30, 9, 5, 7), false, now), when(at(29, 23, 59, 59), true, now)]).toEqual(["00:00:01", "09:05", "29 Dec 23:59"]);
    /* two years, with all their changes of the clock */
    for (let k = 0; k < 730; k++) { const noon = new Date(2026, 0, 1 + k, 12), key = dayKey(noon.getTime()), first = new Date(keyToTime(key)); if (first.toDateString() !== noon.toDateString() || dayKey(first.getTime() - 1) === key || hourKey(noon.getTime()) !== key + "T12") wrong.push(key); }
    expect(wrong).toEqual([]);
  });
  it("say where a reading gets dangerous: always within its chart, and of a drive where it says so itself", () => {
    const reading = { vramTotal: 24, ramTotal: 64, commitTotal: 80, ssdWarn: 70 } as Reading, hot = (id: string, r: Reading) => SENSORS.find((s) => s.id === id)!.heat!(r);
    for (const s of SENSORS) { const heat = s.heat?.(reading), scale = s.domain?.(reading); if (heat) expect([[...heat].sort((a, b) => a - b), !!scale && heat[0] > scale[0] && heat[3] <= scale[1]], s.id).toEqual([heat, true]); }
    expect([hot("hw_ssd_temp", reading)![3], hot("hw_ssd_temp", { ...reading, ssdWarn: null })![3], hot("hw_gpu_temp", reading)]).toEqual([70, 80, [65, 70, 75, 80]]);
    /* how much is much nobody can say without the whole */
    expect([hot("hw_vram", { ...reading, vramTotal: null }), hot("hw_ram", reading)![0]]).toEqual([null, 0.85 * 64]);
  });
  it("are mixed right, and tell people apart", () => {
    expect([alpha("#58a6ff", 0.2), mix("#ff0000", "#0000ff", 0), mix("#ff0000", "#0000ff", 1), mix("#000000", "#80ff10", 0.5), mix("#102030", "#102030", 0.3)]).toEqual(["rgba(88,166,255,0.2)", "#ff0000", "#0000ff", "#408008", "#102030"]);
    /* four agents at once, their chat and a summary; the fifth agent begins anew */
    expect([new Set([0, 1, 2, 3, 4, -2].map(personColor)).size, personColor(5), personColor(-1)]).toEqual([6, personColor(1), personColor(-2)]);
    expect([64.9, 65, 74, 75, 79.9, 80, null].map((v) => heatColor(v, [65, 70, 75, 80], "calm"))).toEqual(["calm", HEAT[0], HEAT[1], HEAT[2], HEAT[2], HEAT[3], "calm"]);
  });
  it("make the mark in the tab grey, before the page runs and at rest, and blue at work", async () => {
    const ink = (href: string) => !/[#<>"]/.test(href) && [...new DOMParser().parseFromString(decodeURIComponent(href.slice(href.indexOf(",") + 1)), "image/svg+xml").querySelectorAll("path")].map((n) => n.getAttribute("fill")), first = /<link rel="icon" href="([^"]+)"/.exec(readFileSync(join(import.meta.dirname, "../src/index.html"), "utf8"))![1]!;
    const { pass, page, chat } = await open(), now = () => ink((page.$("link[rel=icon]") as HTMLLinkElement).href);
    expect([ink(first), now()]).toEqual([[expect.stringMatching(/^#\w{6}$/)], ink(first)]);
    void chat().say(3000);
    await pass(6);
    expect(now()).toEqual([GEN]);
  });
});
