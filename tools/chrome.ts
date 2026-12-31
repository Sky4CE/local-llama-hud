import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* A Chrome of its own, without a window and with a profile that is thrown away afterwards. It is spoken to in the language of its developer tools, so nothing
 * has to be installed for it: pages are opened, clicked and looked at as somebody would do it, and what goes wrong in them, or in their worker, is heard. */
const PLACES = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
type Json = Record<string, unknown>;
interface Heard { id?: number; method?: string; params?: Json; sessionId?: string; result?: Json; error?: { message: string } }
interface Trouble { exceptionDetails: { text: string; exception?: { description?: string } } }
interface Said { type: string; args: { value?: unknown; description?: string }[] }
interface Profile { nodes: { id: number; callFrame: { functionName: string } }[]; samples: number[]; timeDeltas: number[] }
export const rest = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

export class Chrome {
  private readonly ws: WebSocket;
  private readonly end: () => Promise<void>;
  private readonly waiting = new Map<number, { ok: (r: Json) => void; no: (e: Error) => void }>();
  private readonly hears = new Set<(m: Heard) => void>();
  private asked = 0;
  private constructor(ws: WebSocket, end: () => Promise<void>) {
    this.ws = ws;
    this.end = end;
    ws.addEventListener("message", ({ data }) => {
      const m = JSON.parse(String(data)) as Heard, w = m.id === undefined ? undefined : this.waiting.get(m.id);
      if (m.id === undefined) { for (const f of this.hears) f(m); return; }
      this.waiting.delete(m.id);
      if (m.error) w?.no(new Error(m.error.message)); else w?.ok(m.result ?? {});
    });
  }
  static find(): string | undefined { return process.env["CHROME"] ?? PLACES.find((p) => existsSync(p)); }
  static async start(): Promise<Chrome> {
    const exe = Chrome.find();
    if (!exe) throw new Error("No Chrome was found. Say where it is: CHROME=/path/to/chrome npm run look");
    const profile = mkdtempSync(join(tmpdir(), "local-llama-hud-"));
    /* the machines of GitHub allow no sandbox; the only page that is opened there is our own */
    const p = spawn(exe, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "--hide-scrollbars", ...(process.env["CI"] ? ["--no-sandbox"] : []), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
    const url = await new Promise<string>((ok, no) => { let said = ""; p.stderr.on("data", (part) => { const at = /DevTools listening on (ws:\S+)/.exec(said += String(part)); if (at) ok(at[1]!); }); p.on("exit", () => no(new Error("Chrome has ended: " + said))); });
    const ws = new WebSocket(url), over = new Promise<void>((ok) => { p.on("exit", () => ok()); });
    await new Promise<void>((ok, no) => { ws.addEventListener("open", () => ok()); ws.addEventListener("error", () => no(new Error("Chrome does not answer"))); });
    return new Chrome(ws, async () => {
      await Promise.race([over, rest(3000)]);
      p.kill("SIGKILL");
      ws.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    });
  }
  send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    return new Promise((ok, no) => { this.waiting.set(++this.asked, { ok, no }); this.ws.send(JSON.stringify({ id: this.asked, method, params, ...(sessionId ? { sessionId } : {}) })); });
  }
  on(hear: (m: Heard) => void): void { this.hears.add(hear); }
  async close(): Promise<void> { void this.send("Browser.close").catch(() => {}); await this.end(); }

  /** `store` = what is remembered in the browser already, `before` = a piece of script that runs before those of the page. */
  async open(url: string, { w = 1724, h = 994, dpr = 1, touch = false, store = {}, before = "" }: { w?: number; h?: number; dpr?: number; touch?: boolean; store?: Record<string, string>; before?: string } = {}): Promise<Page> {
    const { targetId } = /* a window for each: a tab that is behind another one is not drawn */ await this.send("Target.createTarget", { url: "about:blank", newWindow: true }), { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true }), page = new Page(this, String(targetId), String(sessionId));
    await page.ready({ w, h, dpr, touch, store, before });
    await page.send("Page.navigate", { url });
    return page;
  }
}

export class Page {
  /** What went wrong: exceptions, and all that was written to the console as an error or a warning. */
  readonly trouble: string[] = [];
  private readonly chrome: Chrome;
  private readonly target: string;
  private readonly session: string;
  private worker = "";
  constructor(chrome: Chrome, target: string, session: string) {
    this.chrome = chrome;
    this.target = target;
    this.session = session;
    chrome.on((m) => {
      if (m.method === "Target.attachedToTarget" && m.sessionId === session) {
        this.worker = String(m.params!["sessionId"]);
        for (const method of ["Runtime.enable", "Runtime.runIfWaitingForDebugger"]) void chrome.send(method, {}, this.worker);
      }
      if (!m.params || (m.sessionId !== session && m.sessionId !== this.worker)) return;
      const where = m.sessionId === session ? "page" : "engine";
      /* what the browser itself has to say, such as that the policy of the page forbids something. That a server is not there is part of the play */
      if (m.method === "Log.entryAdded") { const { entry } = m.params as unknown as { entry: { source: string; level: string; text: string } }; if (entry.level === "error" && entry.source !== "network") this.trouble.push(`${where}: ${entry.text}`); }
      if (m.method === "Runtime.exceptionThrown") { const { exceptionDetails: d } = m.params as unknown as Trouble; this.trouble.push(`${where}: ${d.exception?.description ?? d.text}`); }
      if (m.method === "Runtime.consoleAPICalled") { const { type, args } = m.params as unknown as Said; if (/error|warning|assert/.test(type)) this.trouble.push(`${where}: ${args.map((a) => String(a.value ?? a.description)).join(" ")}`); }
    });
  }
  send(method: string, params: Json = {}): Promise<Json> { return this.chrome.send(method, params, this.session); }
  async ready({ w, h, dpr, touch, store, before }: { w: number; h: number; dpr: number; touch: boolean; store: Record<string, string>; before: string }): Promise<void> {
    await Promise.all([this.send("Runtime.enable"), this.send("Log.enable"), this.send("Page.enable"), this.send("Performance.enable"), this.send("Emulation.setFocusEmulationEnabled", { enabled: true })]);
    await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await this.size(w, h, dpr);
    if (touch) await this.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source: `for (const [k, v] of Object.entries(${JSON.stringify(store)})) localStorage.setItem(k, v);${before}` });
  }
  size(width: number, height: number, deviceScaleFactor = 1): Promise<Json> { return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile: false }); }
  private async run<T>(expression: string, session: string): Promise<T> {
    const r = await this.chrome.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, session) as unknown as { result: { value: T } } & Partial<Trouble>;
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  /** What the page says to a piece of script, such as "hud.state.live.gen". */
  ask<T>(expression: string): Promise<T> { return this.run<T>(expression, this.session); }
  /** The same of the engine in its worker, such as "engine.rows.length". */
  engine<T>(expression: string): Promise<T> { return this.run<T>(expression, this.worker); }
  async until(expression: string, ms = 20_000): Promise<void> {
    for (const end = Date.now() + ms; !(await this.ask<boolean>(`!!(${expression})`).catch(() => false)); await rest(50)) if (Date.now() > end) throw new Error("It never came to: " + expression);
  }
  async mouse(type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel", x: number, y: number, more: Json = {}): Promise<void> { await this.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" || type === "mouseWheel" ? "none" : "left", clickCount: 1, ...more }); }
  async click(x: number, y: number): Promise<void> { await this.mouse("mouseMoved", x, y); await this.mouse("mousePressed", x, y); await this.mouse("mouseReleased", x, y); }
  async twice(x: number, y: number): Promise<void> { await this.click(x, y); await this.mouse("mousePressed", x, y, { clickCount: 2 }); await this.mouse("mouseReleased", x, y, { clickCount: 2 }); }
  /** `down` = how much lower it ends. `modifiers` = the keys that are held meanwhile: 1 = Alt. */
  async drag(x: number, y: number, to: number, down = 0, modifiers = 0): Promise<void> {
    await this.mouse("mouseMoved", x, y, { modifiers });
    await this.mouse("mousePressed", x, y, { modifiers });
    for (let k = 1; k <= 6; k++) await this.mouse("mouseMoved", x + (to - x) * k / 6, y + down * k / 6, { buttons: 1, button: "left", modifiers });
    await this.mouse("mouseReleased", to, y + down, { modifiers });
  }
  /** One key, by the name that an event of the keyboard gives it. */
  async press(key: string, modifiers = 0): Promise<void> {
    const text = key.length === 1 ? { text: key } : key === "Enter" ? { text: "\r" } : {}, code: Record<string, number> = { Escape: 27, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Tab: 9 };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key, modifiers, windowsVirtualKeyCode: code[key] ?? key.toUpperCase().charCodeAt(0), ...text });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers });
  }
  async picture(file: string): Promise<void> { const { data } = await this.send("Page.captureScreenshot", { format: "png" }); writeFileSync(file, Buffer.from(String(data), "base64")); }

  /* ── what it costs ── */
  private async count(): Promise<Record<string, number>> { const { metrics } = await this.send("Performance.getMetrics") as unknown as { metrics: { name: string; value: number }[] }; return Object.fromEntries(metrics.map((m) => [m.name, m.value])); }
  /** ms of work in every second: of the page as a whole and of the engine, and what both hold in memory (MB) after the garbage is gone. */
  async cost(seconds: number): Promise<{ page: number; engine: number; layouts: number; pageMB: number; engineMB: number }> {
    const of = (method: string, params: Json = {}) => this.chrome.send(method, params, this.worker);
    /* the memory first: what is measured below lies in it too */
    const heap = async (send: (method: string) => Promise<Json>): Promise<number> => { await send("HeapProfiler.enable"); await send("HeapProfiler.collectGarbage"); const h = await send("Runtime.getHeapUsage"); return (Number(h["usedSize"]) + Number(h["backingStorageSize"] ?? 0)) / 2 ** 20; };
    const pageMB = await heap((m) => this.send(m)), engineMB = await heap((m) => of(m)), before = await this.count(), began = performance.now();
    await of("Profiler.enable");
    await of("Profiler.start");
    await rest(seconds * 1000);
    const { profile } = await of("Profiler.stop") as unknown as { profile: Profile }, after = await this.count(), s = (performance.now() - began) / 1000, idle = new Set(profile.nodes.filter((n) => n.callFrame.functionName === "(idle)").map((n) => n.id));
    const busy = profile.samples.reduce((ms, id, i) => ms + (idle.has(id) ? 0 : (profile.timeDeltas[i + 1] ?? 0) / 1000), 0);
    return { page: (after["TaskDuration"]! - before["TaskDuration"]!) * 1000 / s, engine: busy / s, layouts: (after["LayoutCount"]! - before["LayoutCount"]!) / s, pageMB, engineMB };
  }
  close(): Promise<Json> { return this.chrome.send("Target.closeTarget", { targetId: this.target }); }
}
