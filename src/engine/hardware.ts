/* GPU, CPU, memory and disk of the server, from LibreHardwareMonitor running there with its web server turned
 * on (Options → Remote Web Server). Its address is given in the page's own address: &monitor=http://<server>:8085.
 * Without it nothing is asked and nothing is shown. The API key of llama-server is never sent there. */
import { HOUR, maxOf, median, MINUTE } from "../shared/base.ts";
import { SENSOR_COUNT, SENSORS, sensorIndex, type Reading } from "../shared/sensors.ts";
import { env, pollEvery } from "./env.ts";
import { summary, Table } from "./table.ts";
import type { Sensors } from "./types.ts";

export interface Sensor { hw: string; device: string; text: string; type: string; name: string; value: number }
/** Several readings a second for a quarter of an hour, then one a second; all of it for six hours. */
const FINE_MS = 15 * MINUTE;
export const hwTable = new Table(SENSOR_COUNT, 4096);
export const hw = {
  now: null as Reading | null, last: null as Reading | null, all: [] as Sensor[],
  seenAt: 0, retryAt: 0, failed: false, fails: 0, keptAt: 0, thinnedAt: 0,
};
let kept: (number | null)[] = [];
/** How far apart they were when it was asked less often, and until when there are still some of those. */
const slower = { ms: 0, until: 0 };
/** To be called before it is asked in another interval, and when the readings of an earlier visit are there. */
export function noteSpacing(now: number): void {
  const { t, head, end } = hwTable, usual = median(Array.from({ length: Math.min(50, Math.max(0, end - head - 1)) }, (_, i) => t[end - 1 - i]! - t[end - 2 - i]!)) ?? 0;
  if (usual > slower.ms || now > slower.until) Object.assign(slower, { ms: usual, until: now + 6 * HOUR });
}
/** Longer silence than this is a hole in the data. */
export const sensorGap = (): number => Math.max(6000, pollEvery() * 3, Date.now() < slower.until ? slower.ms * 3 : 0);

interface Node_ { HardwareId?: string; SensorId?: string; Text?: string; Type?: string; Value?: string; RawValue?: unknown; Children?: Node_[] }
/** Releases send text ("31,5 GB"), newer builds numbers (memory in bytes). */
export function flatten(root: Node_): Sensor[] {
  const out: Sensor[] = [];
  /* an older one does not say which node is a device: there it is the one above the group of the sensor */
  const walk = (node: Node_, id: string, device: string, above: readonly string[]) => {
    if (node.HardwareId) { id = node.HardwareId; device = node.Text ?? ""; }
    if (node.SensorId) {
      const value = valueOf(node);
      if (value !== null) out.push({ hw: id || node.SensorId.split("/").slice(0, -2).join("/"), device: device || (above.at(-2) ?? ""), text: node.Value ?? "", type: node.Type ?? "", name: node.Text ?? "", value });
    }
    for (const c of node.Children ?? []) walk(c, id, device, [...above, node.Text ?? ""]);
  };
  walk(root, "", "", []);
  return out;
}
const SCALE: Record<string, number> = { MB: 1 / 1024, "B/s": 1 / 1024 ** 2, "KB/s": 1 / 1024, "GB/s": 1024 };
function valueOf(node: Node_): number | null {
  if (typeof node.RawValue === "number") return node.Type === "Data" ? node.RawValue / 1024 ** 3 : node.Type === "Throughput" ? node.RawValue / 1024 ** 2 : node.RawValue;
  const m = String(node.RawValue || node.Value || "").match(/(-?\d+(?:[.,]\d+)?)\s*(\S*)/);
  if (!m) return null;
  const v = parseFloat(m[1]!.replace(",", "."));
  return m[2] === "°F" ? (v - 32) / 1.8 : v * (SCALE[m[2]!] ?? 1);
}
const plus = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
const top = <T>(list: T[], f: (x: T) => number): T | undefined => list.reduce<T | undefined>((a, x) => (a === undefined || f(x) > f(a) ? x : a), undefined);

export function understand(all: Sensor[]): Reading {
  const by = Map.groupBy(all, (s) => s.hw), ids = [...by.keys()];
  const first = (...prefixes: string[]) => { for (const p of prefixes) { const id = ids.find((k) => k.startsWith(p)); if (id) return id; } return ""; };
  /* the discrete card first: a Ryzen also reports its small built-in GPU */
  const cpu = first("/amdcpu", "/intelcpu", "/cpu");
  const get = (id: string, type: string, ...names: string[]): number | null => {
    for (const n of names) {
      const s = by.get(id)?.find((x) => type.includes(x.type) && x.name === n);
      /* without its driver LibreHardwareMonitor reports temperature, power and clock of the CPU as 0: unknown */
      if (s) return s.value <= 0 && /Temperature|Power|Clock|Voltage/.test(s.type) ? null : s.value;
    }
    return null;
  };
  /* of several the one with the most memory of its own: a processor also reports its small built-in graphics, often before the card */
  const DATA = "Data SmallData", gpu = top(["/gpu-nvidia", "/gpu-amd", "/gpu-intel", "/gpu"].flatMap((p) => ids.filter((k) => k.startsWith(p))), (id) => get(id, DATA, "GPU Memory Total") ?? 0) ?? "", DISK = /^\/(nvme|ssd|hdd)/, disks = all.filter((s) => DISK.test(s.hw)), card = by.get(gpu) ?? [];
  const rate = (name: string) => { const v = disks.filter((s) => s.type === "Throughput" && s.name === name); return v.length ? v.reduce((a, s) => a + s.value, 0) : null; };
  const rpm = card.filter((s) => s.type === "Fan").map((s) => s.value), fan = card.find((s) => s.type === "Control");
  /* one adapter, the busiest: virtual adapters repeat the traffic of the real one */
  const net = top(ids.filter((id) => id.startsWith("/nic/")).map((id) => ({ down: get(id, "Throughput", "Download Speed") ?? 0, up: get(id, "Throughput", "Upload Speed") ?? 0 })), (n) => n.down + n.up);
  const busiest = top(disks.filter((s) => s.name === "Total Activity"), (s) => s.value);
  /* the hottest drive; its own limits (Warning, Critical) have other names */
  const hottest = top(disks.filter((s) => s.type === "Temperature" && s.value > 0 && !s.hw.startsWith("/hdd") && (s.name === "Composite Temperature" || s.name === "Temperature")), (s) => s.value);
  const rx = get(gpu, "Throughput", "GPU PCIe Rx"), tx = get(gpu, "Throughput", "GPU PCIe Tx");
  const ram = get("/ram", DATA, "Memory Used"), ramFree = get("/ram", DATA, "Memory Available");
  const commit = plus(get("/vram", DATA, "Memory Used"), get("/ram", DATA, "Virtual Memory Used")), commitFree = plus(get("/vram", DATA, "Memory Available"), get("/ram", DATA, "Virtual Memory Available"));
  return {
    gpuLoad: get(gpu, "Load", "GPU Core"), gpuPower: get(gpu, "Power", "GPU Package"), vram: get(gpu, DATA, "GPU Memory Used"), shared: get(gpu, DATA, "D3D Shared Memory Used"),
    gpuTemp: get(gpu, "Temperature", "GPU Core"), gpuMemTemp: get(gpu, "Temperature", "GPU Memory Junction", "GPU Memory"), gpuClock: get(gpu, "Clock", "GPU Core"), gpuMemClock: get(gpu, "Clock", "GPU Memory"),
    gpuBus: get(gpu, "Load", "GPU Memory Controller"), pcie: plus(rx, tx), rpm: rpm.length ? Math.max(...rpm) : null, gpuVolt: get(gpu, "Voltage", "GPU Core Voltage", "GPU Core"),
    cpuLoad: get(cpu, "Load", "CPU Total"), cpuCore: get(cpu, "Load", "CPU Core Max"), cpuTemp: get(cpu, "Temperature", "Core (Tctl/Tdie)", "Core (Tctl)", "Core (Tdie)", "CPU Package"), cpuPower: get(cpu, "Power", "Package", "CPU Package"),
    ram, commit, diskRead: rate("Read Rate"), diskWrite: rate("Write Rate"), diskBusy: busiest?.value ?? null, ssdTemp: hottest?.value ?? null, net: net ? net.down + net.up : null,
    vramTotal: get(gpu, DATA, "GPU Memory Total"), ramTotal: ram !== null && ramFree !== null ? ram + ramFree : null, commitTotal: commit !== null && commitFree !== null ? commit + commitFree : null,
    gpuHot: get(gpu, "Temperature", "GPU Hot Spot"), gpuFan: fan?.value ?? null, cpuClock: get(cpu, "Clock", "Cores (Average)", "Core #1", "CPU Core #1"), rx, tx, netDown: net?.down ?? null, netUp: net?.up ?? null,
    diskName: busiest?.device ?? null, ssdName: hottest?.device ?? null, ssdWarn: hottest ? get(hottest.hw, "Temperature", "Warning Temperature") : null, ssdLife: hottest ? get(hottest.hw, "Level", "Life") : null,
    gpuName: card[0]?.device ?? null,
  };
}
export const valuesOf = (r: Reading): (number | null)[] => SENSORS.map((s) => r[s.key] as number | null);

/** True when there was an answer. One that does not come is asked for again soon, and only slowly less often. */
export async function pollHardware(): Promise<boolean> {
  const now = Date.now();
  if (!env.params.monitor || now < hw.retryAt) return false;
  try {
    const res = await fetch(env.params.monitor + "/data.json", { cache: "no-store", signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    hw.all = flatten(await res.json() as Node_);
    hw.now = hw.last = understand(hw.all);
    hw.seenAt = Date.now();
    hw.failed = false;
    hw.fails = 0;
    keepReading(hw.seenAt, valuesOf(hw.now));
    return true;
  } catch {
    hw.fails++;
    hw.retryAt = Date.now() + (hw.fails <= 12 ? 900 : Math.min(30_000, 1000 * 1.5 ** Math.min(hw.fails - 12, 9)));
    /* one answer that got lost is no news */
    if (Date.now() - hw.seenAt > 8000) { hw.now = null; hw.failed = true; }
    return false;
  }
}
/** The monitor refreshes its values about once a second: repetitions are not kept. */
export function keepReading(time: number, values: (number | null)[]): void {
  if (time - hw.keptAt < 950 && values.every((v, i) => v === kept[i])) return;
  hw.keptAt = time;
  kept = values;
  hwTable.push(time, values);
  if (time - hw.thinnedAt > MINUTE) { hw.thinnedAt = time; hwTable.thin(time - FINE_MS, "max"); hwTable.drop(time - 6 * 60 * MINUTE - MINUTE); }
}

/* ── questions about a stretch of time ── */
export const column = (id: string): number => sensorIndex.get(id)!;
export function sensorStats(id: string, from: number, to: number) { return summary(hwTable, column(id), from, to, sensorGap()); }
export function valuesIn(id: string, from: number, to: number): number[] {
  const c = hwTable.cols[column(id)]!, out: number[] = [];
  for (let i = hwTable.at(from), b = hwTable.at(to + 1); i < b; i++) if (!Number.isNaN(c[i]!)) out.push(c[i]!);
  return out;
}
/** Average over the last moments; null when the sensors are silent. */
export function recentAverage(id: string, ms: number, now: number): number | null {
  if (now - hwTable.last > Math.max(7000, pollEvery() * 2.5)) return null;
  const v = valuesIn(id, now - ms, now);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
/** Sensors lag a little behind: a shorter request is not measured. */
export const ENERGY_MIN_S = 4;
const middle = (v: number[]): number | null => (v.length ? v.sort((a, b) => a - b)[v.length >> 1]! : null);
export function hardwareDuring(from: number, to: number): Sensors | null {
  if (to - from < ENERGY_MIN_S * 1000) return null;
  const avg = (id: string) => { const v = valuesIn(id, from, to); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const most = (id: string) => { const v = valuesIn(id, from, to); return v.length ? maxOf(v, (q) => q) : null; };
  if (Math.max(valuesIn("hw_gpu_power", from, to).length, valuesIn("hw_gpu_load", from, to).length) < 2) return null;
  const round = (v: number | null, d: number) => (v === null ? null : +v.toFixed(d)), power = avg("hw_gpu_power");
  return { load: round(avg("hw_gpu_load"), 0), power: round(power, 0), temp: round(most("hw_gpu_temp"), 0), vram: round(most("hw_vram"), 1), shared: round(avg("hw_gpu_shared"), 2),
    clock: round(middle(valuesIn("hw_gpu_clock", from, to)), 0), wh: power === null ? null : +(power * (to - from) / 3_600_000).toFixed(4) };
}
/** Watt-hours: power over time, holes in the data left out. */
export function energyIn(from: number, to: number): number {
  const c = hwTable.cols[column("hw_gpu_power")]!, { t } = hwTable, gap = sensorGap(), b = hwTable.at(to + 1);
  let ws = 0;
  for (let i = hwTable.at(from) + 1; i < b; i++) { const ms = t[i]! - t[i - 1]!; if (ms <= gap && !Number.isNaN(c[i - 1]!)) ws += c[i - 1]! * ms / 1000; }
  return ws / 3600;
}
