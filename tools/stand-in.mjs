/* A stand-in for llama-server and LibreHardwareMonitor, to look at the page while the real ones are off.
 *   npm run demo             ports 8091 (llama-server) and 8092 (sensors); it prints the address to open
 *   npm run demo -- 9001     9001 and 9002
 * It plays an endless story: a main chat, three agents side by side, the main chat again, a pause of more than
 * two minutes, which makes the next one a new run. Four runs are over when it starts, the fifth has just begun.
 * /slots, /metrics and server.log tell the same story in the words of the real server (build 13806), so every
 * figure on the page can be checked against the log. Moments are seconds since the start of the server, as in
 * its log. No dependencies; it listens on this computer only. */
import { createServer } from "node:http";

const PORT = Number(process.argv[2]) || 8091, SENSORS = PORT + 1, SLOTS = 4, CTX = 409_600, READ_SPEED = 6700;

/* the same story every time */
let seed = 7;
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const between = (a, b) => a + (b - a) * rand();
const around = (mean, spread) => mean + spread * Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

/* ── requests ── */
const lines = [], slots = Array.from({ length: SLOTS }, () => []), sums = { read: 0, readSec: 0, cached: 0, gen: 0, genSec: 0 }, open = new Set();
let nextTask = 100, most = 0;
/** `text` may be a function: for what is known only when the moment has come. */
const say = (at, text) => lines.push([at, text]);
/** With one context for all, the text of a slot that has nothing to do goes to RAM as soon as a request begins in another one. */
const starts = [], emptied = (x, now) => starts.some(([at, slot]) => slot !== x.slot && at > x.end && at <= now);
/** The last [moment, count] of the list up to now. */
function count(list, now) {
  let a = 0, b = list.length;
  while (a < b) { const m = (a + b) >> 1; if (list[m][0] <= now) a = m + 1; else b = m; }
  return a ? list[a - 1][1] : 0;
}
/** parts: [seconds, tokens per second]. Tokens come every 10 ms or so, prompts in batches of 2048. */
function request(slot, start, cached, read, parts) {
  const reads = [], gens = [];
  let t = start, n = 0;
  while (n < read) { const k = Math.min(2048, read - n); t += k / READ_SPEED; n += k; reads.push([t, n]); }
  const first = t;
  let g = 1;
  gens.push([t, 1]);
  for (const [sec, speed] of parts) for (const end = t + sec; t < end;) { const dt = between(0.008, 0.012); t += dt; g += Math.max(0, around(speed * dt, speed * dt * 0.55)); gens.push([t, Math.floor(g)]); }
  const x = { task: nextTask, slot, start, first, end: t, cached, read, gen: Math.floor(g), size: cached + read, reads, gens };
  nextTask += 1 + (x.gen >> 1);
  starts.push([start, slot]);
  if (starts.length > 2000) starts.splice(0, 1000);
  tell(x, slots[slot][slots[slot].length - 1]);
  slots[slot].push(x);
  open.add(x);
  return x;
}
const f = (v, digits, width = 0) => v.toFixed(digits).padStart(width);
/** What the server writes about it. */
function tell(x, before) {
  const id = `id  ${x.slot} | task ${x.task} | `, timing = "I slot print_timing: " + id;
  say(x.start, () => `I slot       select: id  ${x.slot} | task -1 | ` + (x.cached && !(before && emptied(before, x.start - 0.001)) ? `selected slot by LCP similarity, f_sim_best = ${f(x.cached / x.size, 3)} (> 0.100 thold), f_keep = 1.000` : "selected slot by LRU, n_tokens = 0, t_last = -1"));
  say(x.start + 0.0002, "I slot launch_slot_: " + id + "processing task, is_child = 0");
  for (const [at, n] of x.reads) if (at - x.start >= 3) say(at, timing + `prompt processing, n_tokens = ${f(n, 0, 6)}, progress = ${f((x.cached + n) / x.size, 2)}, t = ${f(at - x.start, 2, 6)} s / ${f(n / (at - x.start), 2)} tokens per second`);
  let was = [x.first, 0];
  for (const [at, n] of x.gens) if (n >= 100 && at - was[0] >= 3) { say(at, timing + `n_gen = ${f(n, 0, 6)}, tg = ${f(n / (at - x.first), 2, 6)} t/s, tg_3s = ${f((n - was[1]) / (at - was[0]), 2, 6)} t/s`); was = [at, n]; }
  const readMs = (x.first - x.start) * 1000, genMs = (x.end - x.first) * 1000, kept = Math.round(x.gen * 0.565), guessed = Math.round(x.gen * 0.87);
  say(x.end, timing + `prompt eval time = ${f(readMs, 2, 10)} ms / ${f(x.read, 0, 5)} tokens (${f(readMs / x.read, 2, 8)} ms per token, ${f(x.read / readMs * 1000, 2, 8)} tokens per second)`);
  say(x.end, timing + `       eval time = ${f(genMs, 2, 10)} ms / ${f(x.gen, 0, 5)} tokens (${f(genMs / x.gen, 2, 8)} ms per token, ${f(x.gen / genMs * 1000, 2, 8)} tokens per second)`);
  say(x.end, timing + `      total time = ${f(readMs + genMs, 2, 10)} ms / ${f(x.read + x.gen, 0, 5)} tokens`);
  say(x.end, timing + `draft acceptance = ${f(kept / guessed, 5)} ( ${f(kept, 0, 5)} accepted / ${f(guessed, 0, 5)} generated), mean len = ${f(2.3, 2, 5)}`);
  say(x.end + 0.001, "I slot      release: " + id + `stop processing: n_tokens = ${x.size + x.gen - 1}, truncated = 0`);
}

/* ── the story ── */
say(0, "I srv  llama_server: initializing ...");
say(0.0013, "I cmn  common_param: common_params_print_info: verbosity = 3");
say(0.0025, "I srv    load_model: loading model 'models\\stand-in.gguf'");
say(9, `I srv    load_model: initializing, n_slots = ${SLOTS}, n_ctx_slot = ${CTX}, kv_unified = 'true'`);
say(9.1, "I srv  server_on_li: listening on http://0.0.0.0:8080");
let told = 12, chat = 0;
/** One run: the main chat thinks, three agents work, the main chat reads what they found and answers. */
function run() {
  if (chat > 200_000) chat = 0;                                  /* a new conversation */
  const next = (at, read, sec) => { const x = request(0, at, chat, read, [[sec, between(215, 245)]]); chat = x.size + x.gen; return x.end; };
  let t = next(told, chat ? between(300, 900) | 0 : 31_000, 6);
  t = next(t + 1.5, 900, 5) + 1;
  const ends = [9000, 10_500, 9800].map((size, i) => {
    let at = t + i * 0.4, had = 0, read = size;
    for (let k = 0, n = 8 + Math.floor(rand() * 6); k < n; k++) {
      const x = request(i + 1, at, had, read, [[between(2, 5), between(110, 190)], [between(1, 4), between(130, 160)]]);
      had = x.size + x.gen;
      at = x.end + between(0.6, 2.1);
      read = between(600, 3100) | 0;
    }
    return at;
  });
  t = next(Math.max(...ends) + 1, between(2500, 6000) | 0, between(6, 10));
  told = t + between(130, 150);
}
for (let i = 0; i < 4; i++) run();
const clock = () => Date.now() / 1000, started = clock() - told - 15;

/* ── what it tells at a moment ── */
let text = Buffer.alloc(0);
/** Everything is worked out a little ahead; what has happened by now goes into the log and the sums. */
function turn() {
  const now = clock() - started;
  while (told < now + 60) run();
  const due = [];
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i][0] <= now - 0.002) { due.push(lines[i]); lines[i] = lines[lines.length - 1]; lines.pop(); }
  if (due.length) text = Buffer.concat([text, Buffer.from(due.sort((a, b) => a[0] - b[0]).map(([at, s]) => stamp(at) + " " + (typeof s === "function" ? s() : s) + "\r\n").join(""))]);
  for (const x of open) {
    if (!x.counted && x.first <= now) { x.counted = true; sums.read += x.read; sums.readSec += x.first - x.start; sums.cached += x.cached; }
    if (x.end <= now) { open.delete(x); sums.gen += x.gen; sums.genSec += x.end - x.first; most = Math.max(most, x.size + x.gen); x.reads = x.gens = null; }
  }
  for (const list of slots) while (list.length > 1 && list[1].start <= now) list.shift();
  return now;
}
function stamp(sec) {
  const us = Math.round(sec * 1e6), part = (v, width) => String(v).padStart(width, "0");
  return `${Math.floor(us / 6e7)}.${part(Math.floor(us / 1e6) % 60, 2)}.${part(Math.floor(us / 1000) % 1000, 3)}.${part(us % 1000, 3)}`;
}
const working = (now) => [...open].filter((x) => x.start <= now && now < x.end);
/** The real one answers about its slots and counters only between two batches of a prompt: up to 0.3 s later. */
const untilBatch = (now) => { const ends = working(now).filter((x) => now < x.first).map((x) => x.reads.find(([at]) => at > now)[0]); return ends.length ? (Math.max(...ends) - now) * 1000 + 1 : 0; };
const slotsNow = (now) => slots.map(([x], id) => {
  const s = { id, n_ctx: CTX, speculative: true, is_processing: false };
  if (!x || x.start > now) return s;
  const on = now < x.end, gen = on ? count(x.gens, now) : x.gen, read = on ? count(x.reads, now) : x.read;
  return { ...s, is_processing: on, id_task: x.task, n_prompt_tokens: !on && emptied(x, now) ? 0 : x.cached + read + Math.max(0, gen - (on ? 0 : 1)), n_prompt_tokens_processed: read, n_prompt_tokens_cache: x.cached,
    params: { temperature: 0.6, top_p: 0.95, top_k: 20, min_p: 0, max_tokens: -1, n_predict: -1, "speculative.types": "draft-mtp" }, next_token: [{ has_next_token: on, has_new_line: true, n_remain: -1, n_decoded: gen }] };
});
function metrics(now) {
  const steps = Math.round(sums.gen / 2.3), m = {
    prompt_tokens_total: sums.read, prompt_seconds_total: sums.readSec, tokens_predicted_total: sums.gen, tokens_predicted_seconds_total: sums.genSec, prompt_tokens_cached_total: sums.cached,
    n_decode_total: Math.round(now * 100), n_tokens_max: most, n_busy_slots_per_decode: 1, requests_processing: working(now).length, requests_deferred: 0, kv_preemptions_total: 0, kv_preempted_tokens_total: 0,
    spec_decode_num_drafts_total: steps, spec_decode_num_draft_tokens_total: steps * 2, spec_decode_num_accepted_tokens_total: Math.round(steps * 1.3),
    'spec_decode_num_accepted_tokens_per_pos_total{position="0"}': Math.round(steps * 0.75), 'spec_decode_num_accepted_tokens_per_pos_total{position="1"}': Math.round(steps * 0.55),
  };
  return Object.entries(m).map(([k, v]) => `llamacpp:${k} ${+v.toFixed(3)}\n`).join("");
}
const START = ["@echo off", `set "CTX=${CTX}"`, "llama-server.exe ^", '  -m "models\\stand-in.gguf" ^', `  -c %CTX% -np ${SLOTS} --kv-unified ^`, "  -b 2048 -ub 512 -fa on ^", "  --spec-type draft-mtp --spec-draft-n-max 2 ^", '  --metrics --path "log" --log-file "log\\server.log"', ""].join("\r\n");

/* ── llama-server ── */
const OPEN = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Expose-Headers": "*" };
function send(q, r, code, body, kind = "application/json", more = {}) {
  let out = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const part = code === 200 && more["Accept-Ranges"] && q.method === "GET" && /^bytes=(\d+)-(\d*)$/.exec(q.headers.range ?? "");
  if (part) { const a = Number(part[1]), b = part[2] ? Math.min(Number(part[2]), out.length - 1) : out.length - 1; more = { ...more, "Content-Range": `bytes ${a}-${b}/${out.length}` }; out = out.subarray(a, b + 1); code = 206; }
  r.writeHead(code, { ...OPEN, "Content-Type": kind, "Content-Length": out.length, ...more });
  r.end(q.method === "HEAD" ? undefined : out);
}
const ANSWER = "This is the **stand-in**, not a model.\n\n1. It says the same thing every time\n2. in small pieces\n3. at about 100 tokens per second\n\n```js\nconst answer = 6 * 7;\n```\n\nThat is all it can do.";
function answer(r) {
  r.writeHead(200, { ...OPEN, "Content-Type": "text/event-stream" });
  const words = ANSWER.match(/\s*\S+/g), event = (o) => r.write("data: " + JSON.stringify(o) + "\n\n");
  let i = 0;
  const timer = setInterval(() => {
    if (i < words.length) { event({ choices: [{ delta: { content: words[i++] } }] }); return; }
    clearInterval(timer);
    event({ choices: [], usage: { prompt_tokens: 24, completion_tokens: words.length }, timings: { predicted_per_second: 100 } });
    r.end("data: [DONE]\n\n");
  }, 10);
  r.on("close", () => clearInterval(timer));
}
const file = (at) => ({ "Last-Modified": new Date((started + at) * 1000).toUTCString(), "Accept-Ranges": "bytes" });
const server = createServer((q, r) => {
  const path = q.url.split("?")[0], now = turn();
  if (q.method === "OPTIONS") return send(q, r, 200, "");
  if (q.method === "POST" && path === "/v1/chat/completions") { q.resume(); return answer(r); }
  switch (path) {
    case "/health": return send(q, r, 200, { status: "ok" });
    case "/slots": return void setTimeout(() => send(q, r, 200, slotsNow(turn())), untilBatch(now));
    case "/metrics": return void setTimeout(() => send(q, r, 200, metrics(turn()), "text/plain"), untilBatch(now));
    case "/props": return send(q, r, 200, { total_slots: SLOTS, model_path: "models\\stand-in.gguf", build_info: "b13806-stand-in", default_generation_settings: { n_ctx: CTX, params: {} }, chat_template: "", modalities: { vision: false } });
    case "/v1/models": return send(q, r, 200, { data: [{ id: "stand-in.gguf", meta: { n_ctx_train: 1_048_576, n_params: 35e9, size: 2.1e10 } }] });
    case "/lora-adapters": return send(q, r, 200, []);
    case "/server.log": return send(q, r, 200, text, "text/plain", file(now));
    case "/start.txt": return send(q, r, 200, START, "text/plain", file(-0.5));
    default: return send(q, r, 404, { error: { code: 404, message: "File Not Found" } });
  }
});

/* ── LibreHardwareMonitor ── */
const UNITS = { Clock: "MHz", Load: "%", Temperature: "°C", Power: "W", Control: "%", Data: "GB", Fan: "RPM", Voltage: "V", Throughput: "B/s" };
let heat = 45, load = 3, lookedAt = clock() - started;
function sensors() {
  const now = turn(), work = working(now), dt = now - lookedAt, want = !work.length ? between(1, 5) : work.some((x) => now < x.first) ? between(97, 100) : between(88, 98);
  lookedAt = now;
  load += (want - load) * (1 - Math.exp(-dt / 0.4));
  heat += (38 + load * 0.33 - heat) * (1 - Math.exp(-dt / 25));
  let id = 0;
  const node = (Text, Children, more = {}) => ({ id: id++, Text, Min: "", Value: "", Max: "", ...more, Children });
  const device = (hid, name, groups) => node(name, groups.map(([type, list]) => node(type, list.map(([sid, kind, text, v]) => node(text, [], { SensorId: hid + "/" + sid, Type: kind, RawValue: v, Value: v.toFixed(kind === "Voltage" ? 3 : 1) + " " + UNITS[kind] })))), { HardwareId: hid });
  const GB = 2 ** 30, MB = 2 ** 20;
  return node("Sensor", [node("STAND-IN", [
    device("/amdcpu/0", "AMD Ryzen 7 9800X3D", [["Clocks", [["clock/1", "Clock", "Cores (Average)", 5224.6]]], ["Temperatures", [["temperature/2", "Temperature", "Core (Tctl/Tdie)", 52 + load / 9]]], ["Load", [["load/0", "Load", "CPU Total", 6 + load / 12], ["load/1", "Load", "CPU Core Max", 30 + load / 2]]], ["Powers", [["power/0", "Power", "Package", 48 + load / 4]]]]),
    device("/ram", "Total Memory", [["Load", [["load/0", "Load", "Memory", 51]]], ["Data", [["data/0", "Data", "Memory Used", 32.4 * GB], ["data/1", "Data", "Memory Available", 30.8 * GB]]]]),
    device("/nvme/0", "Samsung SSD 990 PRO 2TB", [["Temperatures", [["temperature/0", "Temperature", "Composite Temperature", 47]]], ["Load", [["load/53", "Load", "Total Activity", 1.2]]], ["Throughput", [["throughput/54", "Throughput", "Read Rate", 4e5], ["throughput/55", "Throughput", "Write Rate", 2e5]]]]),
    device("/nic/%7BA%7D", "Ethernet", [["Throughput", [["throughput/7", "Throughput", "Upload Speed", 9e4], ["throughput/8", "Throughput", "Download Speed", 2e4]]]]),
    device("/gpu-nvidia/0", "NVIDIA GeForce RTX 5090", [["Clocks", [["clock/0", "Clock", "GPU Core", work.length ? 2610 : 450], ["clock/4", "Clock", "GPU Memory", 1750.2]]], ["Temperatures", [["temperature/0", "Temperature", "GPU Core", heat], ["temperature/3", "Temperature", "GPU Memory Junction", heat + 8]]],
      ["Load", [["load/0", "Load", "GPU Core", load], ["load/1", "Load", "GPU Memory Controller", load * 0.8], ["load/3", "Load", "GPU Memory", 90]]], ["Controls", [["control/1", "Control", "GPU Fan 1", 30 + heat / 4]]], ["Powers", [["power/0", "Power", "GPU Package", 40 + load * 4.4]]], ["Voltages", [["voltage/0", "Voltage", "GPU Core Voltage", 0.88 + load / 900]]],
      ["Fans", [["fan/1", "Fan", "GPU Fan 1", 900 + heat * 8], ["fan/2", "Fan", "GPU Fan 2", 890 + heat * 8]]], ["Throughput", [["throughput/0", "Throughput", "GPU PCIe Rx", load * 4e6], ["throughput/1", "Throughput", "GPU PCIe Tx", load * 3e5]]],
      ["Data", [["smalldata/1", "Data", "GPU Memory Used", 29_400 * MB], ["smalldata/2", "Data", "GPU Memory Total", 32_607 * MB], ["smalldata/4", "Data", "D3D Shared Memory Used", 412 * MB]]]]),
  ])]);
}
const monitor = createServer((q, r) => (q.url === "/data.json" ? send(q, r, 200, sensors()) : send(q, r, 404, {})));

const failed = (e) => { console.error(e.code === "EADDRINUSE" ? `Port ${e.port} is taken. Give another one: npm run demo -- 9001` : e.message); process.exit(1); };
server.on("error", failed).listen(PORT, "127.0.0.1", () => monitor.on("error", failed).listen(SENSORS, "127.0.0.1", () => {
  console.log(`Open  ${new URL("../dist/index.html", import.meta.url)}?server=http://127.0.0.1:${PORT}&monitor=http://127.0.0.1:${SENSORS}\nStop  Ctrl+C`);
}));
