/* Advice from the collected statistics: looks at the last seven days once a minute. */
import { DAY, HOUR, median, MINUTE, sumOf } from "../shared/base.ts";
import { duration, share, short, whole } from "../shared/format.ts";
import { sensorIndex } from "../shared/sensors.ts";
import { recordColumn, records } from "./archive.ts";
import { bump, hasMonitor, KEYS, keep, recall } from "./env.ts";
import { events } from "./events.ts";
import { hw } from "./hardware.ts";
import { watch } from "./live.ts";
import { alone, rowsIn, stepRate } from "./rows.ts";
import { fitSteps } from "./slow.ts";
import { currentRunId, currentSettings } from "./stats.ts";
import { server } from "./settings.ts";
import type { Row } from "./types.ts";

export interface Advice { id: string; level: "warn" | "info"; value: string; title: string; text: string; todo: string; /** The tile it belongs to. */ tile: string }
export const advice = { at: 0, list: [] as Advice[], waitingSince: 0 };
const REST = 30 * DAY;
export function hideAdvice(id: string): void {
  keep(KEYS.tips, { ...recall<Record<string, number>>(KEYS.tips), [id]: Date.now() + REST });
  advice.at = 0;
  refreshAdvice(Date.now());
}
export function refreshAdvice(now: number): void {
  if (now - advice.at < MINUTE) return;
  advice.at = now;
  const hidden = recall<Record<string, number>>(KEYS.tips) ?? {}, was = JSON.stringify(advice.list);
  advice.list = adviceFor(now).filter((r) => !(hidden[r.id]! > now));
  if (JSON.stringify(advice.list) !== was) bump("advice");
}

/** How often the 1st, 2nd, 3rd… token guessed ahead was kept, in percent of all steps. */
export function keptByPosition(list: Row[]): { kept: number[]; steps: number } {
  const own = list.filter((x) => x.steps && x.pos?.length), steps = sumOf(own, (x) => x.steps!);
  if (!steps) return { kept: [], steps: 0 };
  const kept = Array.from({ length: Math.max(...own.map((x) => x.pos!.length)) }, (_, i) => sumOf(own, (x) => x.pos![i] ?? 0) / steps * 100);
  while (kept.length > 1 && kept[kept.length - 1]! < 0.5) kept.pop();
  return { kept, steps };
}

/** The same by the counters of the server, since it was started. */
export function keptSoFar(): number[] {
  const m = watch.metrics ?? {}, steps = m["llamacpp:spec_decode_num_drafts_total"] ?? 0, kept: number[] = [];
  for (let i = 0, v; steps > 0 && i < 12 && (v = m["llamacpp:spec_decode_num_accepted_tokens_per_pos_total#" + i]) !== undefined; i++) kept.push(v / steps * 100);
  while (kept.length > 1 && kept[kept.length - 1]! < 0.5) kept.pop();
  return kept;
}

function adviceFor(now: number): Advice[] {
  const week = rowsIn(now - 7 * DAY, now), out: Advice[] = [], run = currentRunId(), cfg = currentSettings()?.cfg, own = week.filter((x) => x.run === run), m = watch.metrics ?? {};
  const tip = (id: string, tile: string, value: string, title: string, text: string, todo: string, level: Advice["level"] = "info") => out.push({ id, tile, value, title, text, todo, level });

  /* right now */
  advice.waitingSince = watch.waiting > 0 ? advice.waitingSince || now : 0;
  if (advice.waitingSince && now - advice.waitingSince >= 2 * MINUTE) tip("deferred", "stage", whole(watch.waiting) + " waiting", "Requests wait for a free slot", "The client sends more requests at once than the server has slots.",
    `Raise --parallel to ${watch.count + 1} (now ${watch.count}) together with --kv-unified: then all slots share one context and need little more memory. Or let the client send fewer at once.`, "warn");
  if (server.props?.is_sleeping) tip("sleeping", "stage", "asleep", "The model is asleep", "It was unloaded after a time without requests. The next request loads it again, which takes a while.", "If that is too slow, raise --sleep-idle-seconds or remove it.");

  /* Several slots in one context: when it is full, a request pauses and is read again. The counters start with
   * the server, so the advice goes away once the setting is changed. */
  const pauses = m["llamacpp:kv_preemptions_total"] ?? 0, again = m["llamacpp:kv_preempted_tokens_total"] ?? 0, lost = own.filter((x) => x.lost && !x.paused), lostSec = sumOf(lost, (x) => x.lost!.sec), lostTok = short(sumOf(lost, (x) => x.lost!.tok));
  if (pauses >= 3 || again >= 50_000) {
    const big = own.reduce((a, x) => (now - x.t < HOUR ? Math.max(a, x.ctx ?? 0) : a), 0);
    tip("context_shared", "cache", `${pauses === 1 ? "once" : pauses + " times"} since the server start`, "The slots do not fit into the shared context",
      `The ${watch.count} slots share ${short(watch.nCtx)} tokens${big > watch.nCtx / 3 ? `, the largest conversation alone holds ${short(big)}` : ""}. That was not enough for all of them: a request had to pause and ${short(again)} tokens were read again. Until it is back, no new request starts, even with a free slot.`,
      "Compact the largest conversation or let the main agent wait for its subagents. Otherwise use one slot less (-np), or raise -c if the GPU has memory left.");
  } else if (lost.length >= 3 && lostSec >= 120) {
    /* conversations that had to be read again: did another one run in between? */
    const seen = new Map<unknown, number>();
    let others = 0;
    own.forEach((x, i) => { if (x.lost && !x.paused && seen.has(x.conv) && i - seen.get(x.conv)! > 1) others++; seen.set(x.conv, i); });
    const mostly = (k: string) => lost.filter((x) => x.lost!.why === k).length >= lost.length * 0.6, places = lost.filter((x) => x.lost!.at).map((x) => x.lost!.at!), told = lost.some((x) => x.lost!.why);
    const value = duration(lostSec) + " in 7 days", cost = `With the present server settings ${lost.length} requests had to read ${lostTok} tokens again: ${duration(lostSec)} of waiting.`;
    if (mostly("answer")) { /* nothing on the server helps against a client that changes its own answers */ }
    else if (mostly("gone") || (!told && others >= lost.length * 0.6)) tip("cache_others", "cache", value, "Conversations push each other out of the cache", cost + " Mostly another conversation had run in between.", "Give the prompt cache more ordinary RAM: a higher --cache-ram than now. The default is 8192 MiB, and a long conversation takes several GB.");
    else if (mostly("changed")) tip("cache_changed", "cache", value, "The client changes what it has already sent", `${cost} The prompt was the same conversation, but with other text in the middle${places.length ? `, mostly after about ${short(median(places)!)} tokens` : ""}, and everything after that has to be read again.`, "Look at that place in the client's prompt for a date, a time, a file list or notes that it keeps up to date, and move them to the end or switch them off.");
    else if (mostly("point")) tip("cache_point", "cache", value, "The server cannot go back to the right place", cost + " The text was known, but this model can only go on from a saved point, and there was none close enough.", "Let the server save more points: --ctx-checkpoints 64 (the default is 32).");
    else tip("cache_prefix", "cache", value, "Conversations are read again from the start", cost + " Either the client changes earlier parts of its prompt, or the model can only go back to a saved point.", "Look for a date, a time or a file list near the start of the client's prompt. If there is none, try more saved points: --ctx-checkpoints 64 (the default is 32).");
  }

  /* drafts that end too early or go on too long */
  const { kept, steps } = keptByPosition(own);
  if (steps >= 3000) {
    /* One more guess makes every step longer, about a fifth on a mixture of experts. It must bring clearly more
     * tokens than that, and each guess fits less often than the one before. */
    const upTo = (i: number) => 100 + sumOf(kept.slice(0, i), (v) => v), next = (i: number) => kept[i]! * (kept[i]! / (i ? kept[i - 1]! : 100)) ** 1.5;
    const end = kept.findIndex((v, i) => i < 8 && (i === kept.length - 1 || kept[i + 1]! < v * 0.2) && next(i) / upTo(i + 1) >= 0.25), last = kept.length - 1, good = kept.reduce((a, v, i) => (v / upTo(i) >= 0.12 ? i : a), 0);
    const value = (k: number) => `token ${k + 1} kept in ${share(kept[k]!)}`, look = (n: number) => `Try --spec-draft-n-max ${n} and look at the speed under "Server settings compared".`;
    if (end >= 0) tip("draft_longer", "draft", value(end), "Longer drafts may be faster", `Guessed token number ${end + 1} is still kept in ${Math.round(kept[end]!)}% of the steps, and there the guesses end.`, look(end + 2));
    else if (last >= 1 && last < 8 && good < last && !/ngram|lookup/i.test(cfg?.spec ?? "")) tip("draft_shorter", "draft", value(last), "Shorter drafts may be faster", `Guessed token number ${last + 1} is kept in only ${Math.round(kept[last]!)}% of the steps, so guessing it mostly costs time.`, look(good + 1));
  }

  const full = events.filter((e) => (e.kind === "full" || e.kind === "cut") && now - e.t < 7 * DAY).length;
  if (full) tip("ctx_full", "context", full + "× in 7 days", "The context ran full", `${full === 1 ? "Once" : full + " times"} in 7 days a conversation reached the end of the context (${whole(cfg?.ctx)} tokens), and the client had to stop.`, "Let the client compact the conversation by itself at 80–90%, or raise --ctx-size if the memory allows it.");

  /* the days before tell how long a step takes, the last day is compared with them */
  const paced = own.filter((x) => alone(x) && x.ctx && x.gen >= 50 && stepRate(x)), fit = fitSteps(paced.filter((x) => x.t < now - DAY)), late = paced.filter((x) => x.t >= now - DAY);
  if (fit && fit.noise < 0.05 && late.length >= 15) {
    const ratio = median(late.map((x) => 1 / stepRate(x)! / fit.at(x.ctx!)))!, p = Math.round((1 - 1 / ratio) * 100);
    if (ratio > 1.05) tip("slower", "draft", "−" + p + "%", "The model runs slower than in the days before", `${p}% fewer steps per second in the last 24 hours, at the same context size and with the same settings. The text has no influence on this number.`, "Something else may use the graphics card, or it runs hotter than before: compare its clock and temperature with last week.");
  }

  if (hasMonitor()) {
    const count = (text: string) => week.filter((x) => x.slow?.why.includes(text)).length, other = count("another program"), heat = count("slowed down by heat"), spill = count("spilled into RAM");
    if (other >= 5) tip("slow_other", "hw_gpu_load", other + " requests", "Another program slows the model down", `During ${other} slow requests of the last 7 days something else was using the GPU.`, "Close what draws video or 3D while the model works: browsers, game launchers, overlays.");
    if (heat >= 3) tip("slow_heat", "hw_gpu_temp", heat + " requests", "The GPU slows down by heat", `During ${heat} slow requests of the last 7 days its clock was lowered above 80 °C.`, "Raise the fan curve or lower the power limit: writing text mostly waits for the GPU's memory, so a lower limit usually costs little speed.");
    if (spill >= 3) tip("vram_spill", "hw_gpu_shared", spill + " requests", "GPU memory spills into RAM", `During ${spill} slow requests of the last 7 days part of the model's data had moved to ordinary RAM.`, "Lower --ctx-size or --ubatch-size, or close programs that take GPU memory.");
    const total = hw.last?.vramTotal, c = recordColumn("hw_vram"), a = records.at(now - 7 * DAY);
    if (total && sensorIndex.has("hw_vram") && records.end - a > 600 && records.t[a]! < now - DAY) {
      const mean = Array.from(records.cols[c]!.subarray(a, records.end)).filter((v) => !Number.isNaN(v)), top = records.cols[c + 1]!.subarray(a, records.end).reduce((p, v) => (v > p ? v : p), 0), free = total - top;
      if ((median(mean) ?? 0) > total * 0.5 && free >= 2.5) tip("vram_free", "hw_vram", free.toFixed(1) + " GB", "GPU memory is left over", `At least ${free.toFixed(1)} GB of GPU memory stayed free during the last 7 days.`, "There is room for a larger --ctx-size or a finer quantization of the model.");
    }
  }
  return out;
}
