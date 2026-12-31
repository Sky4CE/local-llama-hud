/* A stand-in for llama-server and LibreHardwareMonitor, to look at the page while the real ones are off, and at what one hopes never to see.
 *   npm run demo                       a good day; it prints the address to open
 *   npm run demo -- crowd              one of the scenes: npm run demo -- help lists them
 *   npm run demo -- --days 30          with a history of so many days, for the long periods
 *   npm run demo -- 9001               ports 9001 and 9002 instead of 8091 and 8092
 *   npm run demo -- --seed 3           the same with other numbers
 * /slots, /metrics and server.log tell the same story in the words of the real server, so every figure on the page can be checked against the
 * log. The chat of the page gets an answer too, and is seen at work. No dependencies; it listens on this computer only. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import { Clock } from "./clock.ts";
import { type Reply, reply, type Text, type Who } from "./llama.ts";
import { days, type Scene, SCENES, some, Stage } from "./scenes.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { days: { type: "string" }, seed: { type: "string" }, slots: { type: "string" }, context: { type: "string" }, help: { type: "boolean", short: "h" } } });
const PORT = Number(positionals.find((p) => /^\d+$/.test(p)) ?? 8091), SENSORS = PORT + 1, name = positionals.find((p) => !/^\d+$/.test(p)) ?? "work", scene = SCENES[name];
if (values.help || !scene) {
  const wide = Math.max(...Object.keys(SCENES).map((k) => k.length));
  console.log(`${name === "help" || values.help ? "" : `There is no scene "${name}". `}Scenes:\n${Object.entries(SCENES).map(([k, s]) => `  ${k.padEnd(wide)}  ${s.about}`).join("\n")}\n\nAlso: --days 30, --seed 3, --slots 8, --context 65536, and a port`);
  process.exit(name === "help" || values.help ? 0 : 1);
}

/* ── the story ── */
const MINUTE = 60_000, history = Number(values.days) || 0;
const set = (clock: Clock): Stage => new Stage(clock, { ...scene.server, ...(values.slots ? { slots: Number(values.slots) } : {}), ...(values.context ? { context: Number(values.context) } : {}) }, Number(values.seed) || 7);
const before = (stage: Stage, { before: act = some }: Scene, until: number): Promise<void> => (history ? days(stage, until) : act(stage));
/** What has happened before now has to end now. How long it takes one knows only afterwards, so it is played twice: the second time it begins at the right moment. */
async function open(): Promise<Stage> {
  const lead = (scene!.lead ?? 2) * 1000, now = Date.now(), long = 400 * 86_400_000;
  if (history) { const stage = set(new Clock(now - history * 86_400_000)); await stage.clock.play(() => before(stage, scene!, now), long); return stage; }
  const first = set(new Clock(0));
  await first.clock.play(() => before(first, scene!, 0), long);
  const stage = set(new Clock(Date.now() - first.clock.now - lead));
  await stage.clock.play(() => before(stage, scene!, 0), long);
  return stage;
}
const stage = await open(), { clock } = stage;
stage.onTell = (text) => { if (clock.now > Date.now() - MINUTE) console.log(new Date().toTimeString().slice(0, 8), text); };
void (async () => { for (;;) await scene.play(stage); })();
/** The story goes on to this moment. Whoever asks meanwhile waits for it. */
let going: Promise<void> = Promise.resolve();
const goOn = (): Promise<void> => (going = going.then(() => clock.until(Date.now())));

/* ── the network ── */
const OPEN = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Expose-Headers": "*" };
function send(r: ServerResponse, { status, body, headers }: Reply): void { r.writeHead(status, { ...OPEN, "Content-Length": Buffer.byteLength(body), ...headers }); r.end(body); }
const rest = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
async function serve(q: IncomingMessage, r: ServerResponse): Promise<void> {
  const path = (q.url ?? "/").split("?")[0]!, { method = "GET" } = q, key = String(q.headers["x-api-key"] ?? "");
  if (method === "OPTIONS") { send(r, reply("")); return; }
  await goOn();
  if (method === "POST" && path === "/v1/chat/completions" && stage.line === "open") {
    /* without the key, or while the model is loaded, there is no answer here either */
    const no = stage.answer(path, method, undefined, key);
    if (no && no !== "silent" && no.status !== 404) send(r, no); else await speak(q, r);
    return;
  }
  /** The real one answers about its slots and counters only between two batches of a prompt. */
  if (path === "/slots" || path === "/metrics") { const ms = stage.server.untilBatch(); if (ms > 0) { await rest(ms + 1); await goOn(); } }
  const a = stage.answer(path, method, q.headers.range, key);
  if (a === null) q.socket.destroy(); else if (a !== "silent") send(r, a);
}

/* ── the chat of the page ── */
const ANSWER = "This is the **stand-in**, not a model.\n\n1. It says the same thing every time\n2. in small pieces\n3. as fast as the server on the page writes\n\n```js\nconst answer = 6 * 7;\n```\n\n| what | how much |\n|---|--:|\n| slots | taken |\n| sense | none |\n\nThat is all it can do.";
interface Message { role: string; content: string }
async function speak(q: IncomingMessage, r: ServerResponse): Promise<void> {
  let body = "";
  for await (const part of q) body += String(part);
  const { messages } = JSON.parse(body) as { messages: Message[] }, text: Text = [["you", 40], ...messages.map((m): [string, number] => [m.role + m.content, 4 + Math.ceil(m.content.length / 4)])], words = ANSWER.match(/\s*\S+/g)!, you: Who = { name: "you " + clock.now };
  let gone = false, over = false, said = 0;
  r.on("close", () => { gone = true; });
  r.writeHead(200, { ...OPEN, "Content-Type": "text/event-stream" });
  const event = (o: object) => r.write("data: " + JSON.stringify(o) + "\n\n"), began = Date.now();
  void stage.server.ask(you, text, words.length * 6, { name: "assistant" + ANSWER }).then(() => { over = true; });
  while (!gone && said < words.length) {
    await rest(40);
    await goOn();
    for (const until = Math.ceil(words.length * (over ? 1 : stage.server.shareOf(you))); said < until; said++) event({ choices: [{ delta: { content: words[said] } }] });
  }
  if (gone) { const job = stage.server.jobs.findLast((j) => j.who === you); if (job && job.to === Infinity) stage.server.stop(job); return; }
  event({ choices: [], usage: { prompt_tokens: text.reduce((n, [, t]) => n + t, 0), completion_tokens: words.length * 6 }, timings: { predicted_per_second: words.length * 6 / Math.max(0.001, (Date.now() - began) / 1000) } });
  r.end("data: [DONE]\n\n");
}

const failed = (e: NodeJS.ErrnoException & { port?: number }): void => { console.error(e.code === "EADDRINUSE" ? `Port ${e.port} is taken. Give another one: npm run demo -- 9001` : e.message); process.exit(1); };
const listen = (port: number): Promise<void> => new Promise((ok) => { createServer((q, r) => { serve(q, r).catch((e: unknown) => { console.error(e); r.destroy(); }); }).on("error", failed).listen(port, "127.0.0.1", ok); });
await Promise.all([listen(PORT), listen(SENSORS)]);
console.log(`Open   ${new URL("../dist/index.html", import.meta.url).href}?server=http://127.0.0.1:${PORT}&monitor=http://127.0.0.1:${SENSORS}\nOr     the same without &monitor=…, for the page without sensors\nScene  ${name}: ${scene.about}\nStop   Ctrl+C`);
