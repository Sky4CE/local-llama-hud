/* A chat to try the model out, also with several requests at once. */
import { digits, fmtRate, whole } from "../shared/format.ts";
import { copy, h, recall, remember, setText, show } from "./dom.ts";
import { icon } from "./icons.ts";
import { markdown, settledUntil } from "./markdown.ts";
import { firstPrompt, params } from "./state.ts";

const OPEN = "local-llama-hud-chat-open", history: { role: "user" | "assistant"; content: string }[] = [], wish = { system: "", temperature: "", most: "", many: 1 };
let busy: AbortController | null = null;
const log = h("div", { class: "chat-log", role: "log", "aria-live": "polite", hidden: true }), input = h("textarea", { rows: "1", placeholder: "Message, Enter to send", title: "Shift+Enter for a new line", "aria-label": "Message" }), send = h("button", { class: "round", title: "Send (Enter)", "aria-label": "Send", onclick: () => void ask() }, icon("send", 14)), stop = h("button", { class: "round stop", hidden: true, title: "Stop", "aria-label": "Stop", onclick: () => busy?.abort() }, icon("stop", 14));

/** An answer while it is being written: finished paragraphs stay as they are, only the last one is made anew. */
class Answer {
  readonly body = h("div", { class: "text" });
  readonly thoughts = h("details", { class: "thoughts", hidden: true }, h("summary", null, "Thinking"), h("div"));
  readonly foot = h("div", { class: "foot" }, h("span", null, "…"));
  readonly node = h("div", { class: "msg assistant" }, this.thoughts, this.body, this.foot);
  text = "";
  thinking = "";
  private done = 0;
  private fixed = 0;
  private timer = 0;
  add(text: string, thought: string): void {
    this.text += text;
    this.thinking += thought;
    if (!this.timer) this.timer = window.setTimeout(() => { this.timer = 0; this.draw(); }, 70);
  }
  draw(): void {
    clearTimeout(this.timer);
    this.timer = 0;
    const low = log.scrollHeight - log.scrollTop - log.clientHeight < 60, end = settledUntil(this.text, this.done);
    while (this.body.childNodes.length > this.fixed) this.body.lastChild!.remove();
    if (end > this.done) { this.body.append(...markdown(this.text.slice(this.done, end))); this.done = end; this.fixed = this.body.childNodes.length; }
    this.body.append(...markdown(this.text.slice(this.done)));
    if (this.thinking) { show(this.thoughts, true); setText(this.thoughts.lastElementChild!, this.thinking); }
    if (low) log.scrollTop = 1e9;
  }
}
async function stream(messages: unknown[], signal: AbortSignal, a: Answer, name: string): Promise<boolean> {
  const began = performance.now(), took = () => (performance.now() - began) / 1000;
  let first = 0, n = 0;
  try {
    const res = await fetch(params.server + "/v1/chat/completions", {
      method: "POST", signal, redirect: "error", headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...(params.key ? { "X-Api-Key": params.key } : {}) },
      body: JSON.stringify({ model: "default", messages, stream: true, stream_options: { include_usage: true }, ...(wish.temperature.trim() ? { temperature: Number(wish.temperature.replace(",", ".")) } : {}), ...(Number(wish.most) > 0 ? { max_tokens: Number(wish.most) } : {}) }),
    });
    if (!res.ok || !res.body) { setText(a.foot.firstElementChild!, `Error ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`); a.foot.classList.add("bad"); return false; }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    const seen: { usage?: { prompt_tokens?: number; completion_tokens?: number } | null | undefined; timings?: { predicted_per_second?: number } | null | undefined } = {};
    let rest = "", told = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const l of lines) {
        const text = l.startsWith("data:") ? l.slice(5).trim() : "";
        if (!text || text === "[DONE]") continue;
        let m: typeof seen & { error?: { message?: string }; choices?: { delta?: { content?: string; reasoning_content?: string } }[] };
        try { m = JSON.parse(text); } catch { continue; }
        /* it gives up in the middle of the answer, and says so there */
        if (m.error) throw new Error(m.error.message ?? "the server has given up");
        seen.usage = m.usage ?? seen.usage;
        seen.timings = m.timings ?? seen.timings;
        const d = m.choices?.[0]?.delta;
        if (!d?.content && !d?.reasoning_content) continue;
        first ||= took();
        n++;
        a.add(d.content ?? "", d.reasoning_content ?? "");
      }
      if (performance.now() - told > 200) { told = performance.now(); setText(a.foot.firstElementChild!, `${name}${digits(took(), 1)}s, ${n} so far`); }
    }
    const { usage, timings } = seen, out = usage?.completion_tokens ?? n;
    setText(a.foot.firstElementChild!, `${name}${usage?.prompt_tokens ? whole(usage.prompt_tokens) + " in, " : ""}${whole(out)} out, first word after ${digits(first, 1)}s, ${fmtRate(timings?.predicted_per_second ?? out / Math.max(0.001, took() - first))} tok/s`);
    return true;
  } catch (e) {
    const stopped = (e as Error).name === "AbortError";
    a.foot.classList.toggle("bad", !stopped);
    setText(a.foot.firstElementChild!, stopped ? "Stopped" : "Error: " + (e as Error).message);
    return !!a.text;
  } finally { a.draw(); }
}
async function ask(): Promise<void> {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  grow();
  show(log, true);
  history.push({ role: "user", content: text });
  /* pairs of question and answer, for some models take nothing else; and not one with every question, for each time all of it would have to be read again */
  if (history.length > 40) history.splice(0, 20);
  const many = Math.max(1, Math.min(8, wish.many)), answers = Array.from({ length: many }, () => new Answer());
  log.append(h("div", { class: "msg user" }, text), ...answers.map((a) => a.node));
  for (const a of answers) a.foot.append(h("button", { class: "plain", title: "Copy the answer", "aria-label": "Copy the answer", onclick: () => void copy(a.text) }, icon("copy", 12)));
  log.scrollTop = 1e9;
  busy = new AbortController();
  show(send, false); show(stop, true);
  /* also after a click on the button, which is hidden now: what is typed next belongs into the box */
  input.focus({ preventScroll: true });
  try {
    const messages = [...(wish.system.trim() ? [{ role: "system", content: wish.system.trim() }] : []), ...history], { signal } = busy, ok = await Promise.all(answers.map((a, i) => stream(messages, signal, a, many > 1 ? `#${i + 1}: ` : "")));
    const best = answers.find((a, i) => ok[i] && a.text);
    if (best) history.push({ role: "assistant", content: best.text }); else history.pop();
  } finally {
    /* whoever has gone on to something else meanwhile keeps the keyboard */
    const here = document.activeElement === input || document.activeElement === stop;
    busy = null;
    show(send, true); show(stop, false);
    if (here) input.focus({ preventScroll: true });
  }
}
function grow(): void { input.style.height = "auto"; input.style.height = Math.min(180, input.scrollHeight) + "px"; }
input.addEventListener("input", grow);
input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void ask(); } });

export function buildChat(): HTMLElement {
  const system = h("textarea", { rows: "2", placeholder: "Optional", oninput: () => { wish.system = system.value; } }), field = (label: string, node: HTMLElement) => h("label", { class: "field" }, h("span", null, label), node);
  const temperature = h("input", { type: "text", inputmode: "decimal", size: "6", placeholder: "server's", oninput: () => { wish.temperature = temperature.value; } }), most = h("input", { type: "text", inputmode: "numeric", size: "6", placeholder: "no limit", oninput: () => { wish.most = most.value; } }), many = h("select", { onchange: () => { wish.many = Number(many.value); } }, [1, 2, 3, 4, 6, 8].map((n) => h("option", { value: n }, String(n))));
  const settings = h("div", { class: "chat-settings", hidden: true }, field("System prompt", system), field("Temperature", temperature), field("Longest answer", most), field("Same request at once", many)), gear = h("button", { class: "plain", title: "Settings of the chat", "aria-label": "Settings of the chat", "aria-expanded": "false", onclick: (e) => { e.preventDefault(); show(settings, !!settings.hidden); gear.setAttribute("aria-expanded", String(!settings.hidden)); box.open = true; } }, icon("gear", 14));
  const clear = h("button", { class: "plain", title: "Clear the conversation", "aria-label": "Clear the conversation", onclick: (e) => { e.preventDefault(); if (busy) return; history.length = 0; log.replaceChildren(); show(log, false); } }, icon("clear", 14));
  const box = h("details", { class: "card chat" }, h("summary", null, h("h2", null, "Chat"), h("span", { class: "grow" }), clear, gear), settings, log, h("div", { class: "chat-input" }, input, send, stop));
  box.open = !!recall(OPEN) || !!firstPrompt;
  box.addEventListener("toggle", () => { remember(OPEN, box.open ? "1" : null); if (box.open) grow(); });
  input.value = firstPrompt;
  return box;
}
