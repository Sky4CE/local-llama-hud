/* Looks at the page in a real Chrome, by itself, with the stand-in for the server: build first.
 *   npm run look                    everything that a change may break: the figures against the log, all sizes of window, all that can be opened
 *   npm run look -- crowd slow      scenes of the demo, each after half a minute
 *   npm run look -- cost            how much of the computer the page takes, at rest and at work
 * The pictures are in dist/look: no test sees what somebody sees who looks at them. It ends with an error if something was wrong. */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { Chrome, type Page, rest } from "./chrome.ts";
import { SCENES } from "./scenes.ts";

const at = (path: string): string => fileURLToPath(new URL("../" + path, import.meta.url)), FILE = at("dist/index.html"), OUT = at("dist/look/");
if (!existsSync(FILE)) { console.error("There is no dist/index.html yet: npm run build"); process.exit(1); }
mkdirSync(OUT, { recursive: true });
const wrong: string[] = [], servers: ChildProcess[] = [], chrome = await Chrome.start();
/** Something that has to be so. */
function must(is: boolean, what: string): void { if (!is) wrong.push(what); console.log(`${is ? "  ok " : "WRONG"} ${what}`); }

/* ── the stand-in ── */
const free = (port: number): Promise<boolean> => new Promise((ok) => { const s = createServer().once("error", () => ok(false)).listen(port, "127.0.0.1", () => s.close(() => ok(true))); });
let next = 20_000 + process.pid % 9000;
async function serve(...args: string[]): Promise<number> {
  /* several may be started at once: each takes its number before it waits for anything */
  let port: number;
  do port = next += 2; while (!(await free(port)) || !(await free(port + 1)));
  const p = spawn(process.execPath, [at("tools/stand-in.ts"), String(port), ...args], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(p);
  await new Promise<void>((ok, no) => { p.stdout.on("data", (said) => { if (String(said).includes("Open")) ok(); }); p.on("exit", () => no(new Error("The stand-in has ended"))); });
  return port;
}
const address = (port: number, more = ""): string => `${new URL("file://" + FILE).href}?server=http://127.0.0.1:${port}&monitor=http://127.0.0.1:${port + 1}${more}`;
/** Opened, and there is something to be seen. */
async function open(port: number, o: Parameters<Chrome["open"]>[1] = {}, more = ""): Promise<Page> { const page = await chrome.open(address(port, more), o); await page.until("globalThis.hud?.state.frame && hud.state.requests && hud.state.slots"); return page; }

/** While one thing turns into another one nothing hears the mouse, and a slow computer takes its time for that. */
const still = (page: Page): Promise<void> => page.until("!document.documentElement.matches(':active-view-transition')");
/** The large chart in 3D, or flat. How it is when a page opens nobody can know: all pages of a run remember in one place what was chosen, and they are opened at the same time. */
async function solid(page: Page, on: boolean): Promise<void> {
  if (await page.ask<string>("document.querySelector('.cube').getAttribute('aria-pressed')") !== String(on)) await page.ask("document.querySelector('.cube').click()");
  await page.until(`!!document.querySelector('.stage .lane-key.solid') === ${on}`); await rest(700);
}

/* ── what has to be so ── */
/** The sums of the requests that the page has, against the lines of the log about the very same ones. */
async function figures(page: Page, port: number): Promise<void> {
  await page.until("hud.state.live.log");
  await rest(1500);
  const rows = await page.engine<[task: number, gen: number, read: number][]>("engine.rows.filter((x) => x.log && !x.stopped).map((x) => [x.task, x.gen, x.read])"), log = await (await fetch(`http://127.0.0.1:${port}/server.log`)).text();
  const told = (find: RegExp): Map<number, number> => new Map([...log.matchAll(find)].map(([, task, tokens]) => [Number(task), Number(tokens)])), gen = told(/\| task (\d+) \|\s+eval time =.*? (\d+) tokens/g), read = told(/\| task (\d+) \| prompt eval time =.*? (\d+) tokens/g);
  const other = rows.filter(([task, g, r]) => gen.get(task) !== g || read.get(task) !== r), sum = (list: Iterable<number>) => [...list].reduce((a, b) => a + b, 0);
  must(rows.length > 20 && other.length === 0, `${rows.length} requests have the figures of the log: ${sum(rows.map(([, g]) => g))} tokens written, ${sum(rows.map(([, , r]) => r))} read`);
  must(Math.abs(rows.length - gen.size) <= 2, `none of the ${gen.size} requests in the log is missing`);
}
/** The page is never wider than its window, and the chart stays where it is, however many marks its key has. */
async function sizes(port: number): Promise<void> {
  await Promise.all([[1724, 994], [1280, 720], [1000, 800], [420, 900], [390, 844], [360, 740]].map(async ([w = 0, h = 0]) => {
    const page = await open(port, { w, h, dpr: w < 500 ? 3 : 1, touch: w < 500 });
    await rest(800);
    /* with the large chart in 3D, as it is at first, and then flat */
    for (const look of ["", "-flat"]) {
      await solid(page, !look);
      const [wide, down] = await page.ask<[wide: number, down: number]>("(() => { const key = document.querySelector('.lane-key'), chart = document.querySelector('.stage-body'), was = chart.offsetTop, more = [...key.children, ...key.children].map((n) => key.appendChild(n.cloneNode(true))), down = chart.offsetTop - was; for (const n of more) n.remove(); return [document.documentElement.scrollWidth, down]; })()");
      must(wide <= w && down === 0, `${w} × ${h}${look && ", flat"}: the page is ${wide} wide${down ? `, and with more marks the key pushes the chart ${down} down` : ""}`);
      await page.picture(`${OUT}${w}${look}.png`);
    }
    must(page.trouble.length === 0, `${w} × ${h}: nothing in the console${page.trouble.map((t) => "\n      " + t).join("")}`);
    await page.close();
  }));
}
/** Everything that can be opened is opened, and nothing stays behind. */
async function doors(port: number): Promise<void> {
  const page = await open(port, { store: { "local-llama-hud-effects": "on" } }), closed = "!document.querySelector('dialog[open], .pop:popover-open')", /* but for the rows of the tables: they come with the requests, the longer this takes the more of them */ nodes = () => page.ask<number>("document.querySelectorAll(':not(tbody *)').length");
  await rest(300); await solid(page, false);
  const before = await nodes();
  await page.press("?"); await page.until("document.querySelector('dialog.help[open]')"); await page.press("Escape"); await page.until(closed);
  await page.press("f"); await page.until("document.body.classList.contains('focus')"); await rest(300); await page.picture(OUT + "focus.png"); await page.press("f");
  /* one large chart after the other, and back */
  await page.ask("document.querySelector('.stage .strip-end button.plain').click()"); await page.until("document.querySelector('dialog.large[open]')");
  const charts = await page.ask<string[]>("[...document.querySelector('select.title').options].map((o) => o.value)"), empty: string[] = [];
  for (const id of charts) { await page.until(`hud.view.big?.id === ${JSON.stringify(id)} && hud.state.frame.big?.id === hud.view.big.id`).catch(() => empty.push(id)); await page.press("]"); }
  must(charts.length > 30 && empty.length === 0, `${charts.length} large charts have come${empty.length ? ", but not " + empty.join(", ") : ""}`);
  await page.picture(OUT + "large.png"); await page.press("Escape"); await page.until(closed);
  /* the two cards that can be as large as the window */
  for (const card of ["landscape", "activity"]) { await page.ask(`document.querySelector('.${card} > header > button.plain').click()`); await page.until("document.querySelector('dialog.full[open]')"); await rest(500); await page.picture(`${OUT}${card}.png`); await page.press("Escape"); await page.until(closed + ` && document.querySelector('main .${card}')`); }
  /* a stretch of time that is drawn with the mouse, and back: not before the card is in its place again, for until then nothing hears the mouse */
  await rest(600); await still(page);
  const box = await page.ask<{ x: number; y: number; w: number }>("(({ left: x, top: y, width: w }) => ({ x, y, w }))(document.querySelector('.stage-window').getBoundingClientRect())");
  await page.drag(box.x + box.w * 0.5, box.y + 60, box.x + box.w * 0.7); await page.until("hud.view.range"); await page.press("Escape"); await page.press("Escape"); await page.until("!hud.view.range");
  /* the large chart in 3D: who is at work stands up, is turned and turned back, stands alone in the window too, and lies down again. Only the turn moves the wall behind them */
  const wall = () => page.ask<string>("document.querySelector('.stage .scale span').style.top"), walls = [await wall()], x = box.x + box.w * 0.6, y = box.y + 60;
  await solid(page, true); await page.picture(OUT + "stage-3d.png"); walls.push(await wall());
  await page.drag(x, y, x + 40, 40, 1); await rest(300); await page.picture(OUT + "stage-3d-turned.png"); walls.push(await wall());
  await page.twice(x, y); await rest(500); await page.until(closed); walls.push(await wall());
  await page.press("f"); await page.until("document.body.classList.contains('focus')"); await rest(300); await page.picture(OUT + "focus-3d.png"); await page.press("f"); await page.until("!document.body.classList.contains('focus')");
  await solid(page, false); walls.push(await wall());
  must(walls.every((q, i) => (q === walls[0]) === (i !== 2)) && await page.ask("!hud.view.range"), "the large chart stands up in 3D, is turned and turned back, and lies down again");
  for (const key of ["1", "2", "9", "r", "2"]) { await page.press(key); await page.until("hud.state.frame.view === [hud.view.period, null, null].join()"); }
  await page.press(" "); await page.until("hud.state.paused"); await page.press(" "); await page.until("!hud.state.paused");
  /* what unfolds below a row */
  for (const table of ["requests", "slots"]) { await page.ask(`document.querySelector('.${table} tr.row').click()`); await page.until(`document.querySelector('.${table} tr.detail')`); await page.ask(`document.querySelector('.${table} tr.row').click()`); await page.until(`!document.querySelector('.${table} tr.detail')`); }
  await page.mouse("mouseMoved", 3, 3); await rest(700);
  must(await page.ask("document.querySelector('.tip').hidden && !document.querySelector('.tip:not([hidden])')"), "no note stays behind");
  const after = await nodes();
  must(after < before * 1.15 + 150, `nothing is left of what was opened: ${before} elements before, ${after} after`);
  must(page.trouble.length === 0, `nothing in the console after all that${page.trouble.map((t) => "\n      " + t).join("")}`);
  await page.close();
}
/** What was clicked with the mouse does not keep the keys, also where the click has made it anew: only a real browser knows how somebody has got there. */
async function mouse(port: number): Promise<void> {
  const page = await open(port), stuck: string[] = [];
  await page.until("document.querySelector('.tasks tr.team') && document.querySelector('.lane-name')");
  await page.ask("document.querySelector('.note-card')?.remove()");
  const click = async (find: string) => {
    const node = `document.querySelector(${JSON.stringify(find)})`;
    await page.ask(`${node}.scrollIntoView({ block: "center" })`); await rest(300); await still(page);
    const [x, y] = await page.ask<[number, number]>(`(({ left, top, width, height }) => [left + Math.min(20, width / 2), top + height / 2])(${node}.getBoundingClientRect())`);
    await page.click(x, y); await rest(500);
  };
  for (const find of [".tasks tr.team", ".periods [data-period='900']", ".requests th button", ".lane-name"]) {
    await click(find); await page.press(" "); await rest(150);
    if (await page.ask("hud.state.paused")) { await page.press(" "); await rest(150); } else stuck.push(find);
    await page.press("Escape"); await rest(150);
  }
  /* the same in a large chart: there the click has made the periods anew before the page hears of it */
  await page.ask("document.querySelector('.stage .strip-end button.plain').click()"); await page.until("document.querySelector('dialog.large[open]')"); await rest(500);
  await click("dialog.large .periods-too button:nth-child(3)"); await page.press(" "); await rest(150);
  if (await page.ask("hud.state.paused")) await page.press(" "); else stuck.push("a period in the large chart");
  await page.press("Escape"); await page.until("!document.querySelector('dialog[open]')");
  must(stuck.length === 0, `the space bar is the pause after every click${stuck.length ? ", but not after " + stuck.join(", ") : ""}`);
  /* and in the chat one writes on after a click on Send */
  await page.ask("document.querySelector('details.chat').open = true");
  await click(".chat-input textarea"); for (const key of "one") await page.press(key);
  await click(".chat-input button.round"); await page.until("document.querySelector('.msg.assistant')"); for (const key of "for") await page.press(key);
  must(await page.ask("document.querySelector('.chat-input textarea').value === 'for'"), "what is typed after a click on Send stands in the box");
  await page.close();
}
/** A browser that allows no worker, and a page into which something has got that does not belong there. */
async function strict(port: number): Promise<void> {
  const page = await open(port, { before: "delete globalThis.Worker;" });
  await page.until("engine.rows.length > 20");
  must(page.trouble.length === 0, `works without a worker${page.trouble.map((t) => "\n      " + t).join("")}`);
  const ran = await page.ask<string[]>(`(async () => {
    window.ran = [];
    const box = document.createElement("div"), script = document.createElement("script");
    box.innerHTML = '<img src="x" onerror="ran.push(\\'a handler\\')"><a href="javascript:void ran.push(\\'a link\\')">x</a><iframe srcdoc="<script>parent.ran.push(\\'a frame\\')<\\/script>"></iframe>';
    script.textContent = "ran.push('a script')";
    document.body.append(box, script);
    box.querySelector("a").click();
    await new Promise((ok) => setTimeout(ok, 500));
    return window.ran;
  })()`);
  must(ran.length === 0, `nothing runs that has got into the page by mistake${ran.length ? ", but " + ran.join(", ") : ""}`);
  await page.close();
}
/** With several tabs one of them counts, and another one goes on when that is closed. */
async function tabs(): Promise<void> {
  const port = await serve(), all = [await open(port), await open(port), await open(port)], who = async (list: Page[]): Promise<number[]> => (await Promise.all(list.map((p) => p.engine<boolean>("engine.env.writer")))).flatMap((on, i) => (on ? [i] : []));
  await rest(2500);
  const first = await who(all);
  must(first.join() === "0", `one of three tabs counts: ${first.join() || "none"}`);
  await all.shift()!.close();
  await rest(4000);
  const next = await who(all);
  must(next.length === 1, `another one goes on when it is closed: ${next.join() || "none"}`);
  /* the browser needs some ms to give the lock: without a log all that has ended in a pause would be lost if the tab did not count at once */
  const alone = all[next[0] ?? 0]!, counts = (): Promise<boolean> => alone.engine<boolean>("engine.env.writer");
  await Promise.all(all.filter((p) => p !== alone).map((p) => p.close()));
  await alone.press(" "); await rest(2200);
  const paused = await counts();
  await alone.press(" ");
  /* less than the two seconds after which it would ask once more */
  let again = false;
  for (const end = Date.now() + 1200; !again && Date.now() < end; await rest(20)) again = await counts();
  must(!paused && again, "a paused tab leaves the counting to others, and counts again as soon as it goes on");
  await alone.close();
}
async function scene(name: string): Promise<void> {
  const page = await open(await serve(name));
  await rest(30_000);
  await page.picture(`${OUT}${name}.png`);
  must(page.trouble.length === 0, `${name}: nothing in the console${page.trouble.map((t) => "\n      " + t).join("")}`);
  await page.close();
}
async function cost(): Promise<void> {
  const port = await serve(), page = await open(port), f = (v: number) => v.toFixed(1);
  await rest(4000);
  const c = await page.cost(20);
  console.log(`At work: page ${f(c.page)} ms in every second, engine ${f(c.engine)} ms, ${f(c.layouts)} layouts; memory: page ${f(c.pageMB)} MB, engine ${f(c.engineMB)} MB`);
  const old = await open(await serve("--days", "60"));
  await old.engine("new Promise((ok) => { const look = () => engine.archive.ready ? ok(true) : setTimeout(look, 50); look(); })");
  await rest(3000);
  const n = await old.engine<number>("engine.rows.length"), ms = await old.engine<number>("(() => { const v = engine.view(); v.period = 60 * 86400; engine.buildFrame(); const began = performance.now(); for (let k = 0; k < 10; k++) { engine.bump('rows'); engine.buildFrame(); } return (performance.now() - began) / 10; })()"), m = await old.cost(5);
  console.log(`With ${n} requests of 60 days: a picture of all of it takes the engine ${f(ms)} ms; memory: page ${f(m.pageMB)} MB, engine ${f(m.engineMB)} MB`);
}

/* whatever hangs: it is said, and does not hang for ever */
const late = setTimeout(() => { console.error("It takes longer than three minutes: something hangs"); for (const p of servers) p.kill(); void chrome.close().finally(() => process.exit(1)); }, 180_000);
try {
  const wanted = process.argv.slice(2);
  if (wanted[0] === "cost") await cost();
  else if (wanted.length) await Promise.all(wanted.map((name) => { if (!SCENES[name]) throw new Error("There is no scene " + name); return scene(name); }));
  else { const port = await serve(), page = await open(port); await Promise.all([figures(page, port), sizes(port), doors(port), mouse(port), strict(port), tabs()]); }
} catch (e) { must(false, e instanceof Error ? e.message : String(e)); } finally {
  clearTimeout(late);
  for (const p of servers) p.removeAllListeners("exit").kill();
  await chrome.close();
}
console.log(wrong.length ? `\n${wrong.length} wrong` : "\nAll is well");
process.exit(wrong.length ? 1 : 0);
