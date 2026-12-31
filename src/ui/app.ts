/* The page is put together here. */
import { allHours, buildActivity, zoomHours } from "./activity.ts";
import { buildAdvice } from "./advice.ts";
import { buildBar } from "./bar.ts";
import { buildChat } from "./chat.ts";
import { $, h, setText, show } from "./dom.ts";
import { growing } from "./full.ts";
import { buildDays, buildSettings } from "./history.ts";
import { listenKeys } from "./keys.ts";
import { buildKpis } from "./kpis.ts";
import { buildLandscape } from "./landscape.ts";
import { buildAbout, buildLog } from "./logbook.ts";
import { buildNotes } from "./notes.ts";
import { dialog } from "./pop.ts";
import { buildRail } from "./rail.ts";
import { ownScrollbars } from "./scroll.ts";
import { buildSlots } from "./slots.ts";
import { buildStage } from "./stage.ts";
import { badMonitor, badServer, connect, hover, nearer, on, params, state, strangeLog, turned, view } from "./state.ts";
import { watchTab } from "./tab.ts";
import { buildRequests, buildTasks } from "./work.ts";

/* ── what stands in the way ── */
const banners = h("div", { class: "banners" });
function banner(id: string, text: string, action?: HTMLElement, warn = false): void {
  let node = banners.querySelector<HTMLElement>(`[data-id="${id}"]`);
  if (!text) { node?.remove(); return; }
  if (!node) banners.append(node = h("div", { "data-id": id, role: "alert" }, h("span"), action));
  node.className = warn ? "banner warn" : "banner";
  setText(node.firstElementChild!, text);
}
function askKey(): void {
  const input = h("input", { type: "password", autocomplete: "off", "aria-label": "API key" });
  dialog("API key of llama-server", [input, h("p", { class: "note" }, "It stays in the address of this page, behind the #. A browser never sends that part to anyone.")], "Use it", () => { const k = input.value.trim(); if (k) { location.hash = "key=" + encodeURIComponent(k); location.reload(); } });
}
function troubles(): void {
  const l = state.live;
  banner("key", l?.wrongKey ? (params.key ? "llama-server does not accept the API key in the address of this page." : "llama-server asks for an API key.") : "", h("button", { onclick: askKey }, "Enter the key"));
  banner("health", l?.health.more ?? "", undefined, l?.health.level !== "bad");
  banner("metrics", l?.noMetrics ? "llama-server gives no figures. Start it with --metrics." : "");
}

ownScrollbars();
const main = h("main"), hud = h("div", { class: "hud" }, buildStage(), buildKpis(), h("div", { class: "quad" }, buildTasks(), growing(buildActivity(), "Tokens by hour", { wheel: (e) => { e.preventDefault(); zoomHours(nearer(e)); }, zoom: zoomHours, back: allHours }), buildRequests(), growing(buildLandscape(), "Speed by context", { periods: true, wheel: (e, width) => turned(e, 1, width, true) })), h("div", { class: "pair" }, buildDays(), buildSettings()), buildLog(), buildAbout()), rail = buildRail(main), slots = buildSlots(), last = [buildAdvice(), buildChat()];
if (rail) { rail.append(...slots, ...last); main.classList.add("with-rail"); main.prepend(hud, rail); } else { hud.append(h("div", { class: "pair" }, slots), ...last); main.prepend(hud); }
document.body.append(banners, main, buildNotes(), buildBar());
listenKeys();
watchTab();
/* for tests and for a look with the developer tools */
Object.assign(globalThis, { hud: { state, view, hover } });
on.live.on(troubles);
on.failed.on((text) => banner("failed", text));
if (badServer) banner("server", "The address after ?server= cannot be read. It should look like http://192.168.1.10:8080");
if (badMonitor) banner("monitor", "The address after &monitor= cannot be read. It should look like http://192.168.1.10:8085");
if (strangeLog) banner("log", "The log after &log= is not read: it has to be on llama-server itself, for example &log=/logs/server.log");
/* another key behind the #: the browser does not load the page again for that */
window.addEventListener("hashchange", () => location.reload());
if (params.server) void connect($("#engine").textContent); else { show(main, false); banner("none", "Add the address of llama-server to the address of this page: ?server=http://192.168.1.10:8080"); }
