import { afterEach, describe, expect, it, vi } from "vitest";
import { flatten, hwTable, keepReading, sensorStats, understand } from "../src/engine/hardware.ts";
import { decimate, Points, Table } from "../src/engine/table.ts";
import type { Bucket } from "../src/engine/types.ts";
import { DAY, MINUTE } from "../src/shared/base.ts";
import type { HardwareNow, RequestDetail, TaskDetail } from "../src/shared/protocol.ts";
import { type Reading, SENSORS } from "../src/shared/sensors.ts";
import { Chance } from "../tools/clock.ts";
import { Chat, type Reply, reply, Server, words } from "../tools/llama.ts";
import { type Answering, type Tab, World } from "./world.ts";

/* The hardware of the server's computer: what LibreHardwareMonitor says about all kinds of computers, what becomes of its readings over hours and days,
 * and what happens when it is away. */

const trouble = vi.spyOn(console, "error");
afterEach(() => {
  vi.unstubAllGlobals();
  expect(trouble.mock.calls.splice(0)).toEqual([]);
});

/* ── computers, and how they are told ── */
/** What a device is like in truth, in GB, MB/s, %, °C, W, V, MHz and RPM. */
type Device = [id: string, name: string, ...sensors: [kind: string, name: string, value: number][]];
const UNITS: Record<string, string> = { Load: "%", Control: "%", Level: "%", Temperature: "°C", Power: "W", Voltage: "V", Clock: "MHz", Fan: "RPM" };
/** As it stands in the window of the program; NaN = it has nothing to say. */
function textOf(kind: string, v: number): string {
  if (Number.isNaN(v)) return "-";
  if (kind === "SmallData") return (v * 1024).toFixed(1) + " MB";
  if (kind === "Data") return v.toFixed(1) + " GB";
  if (kind === "Throughput") return v < 1 ? (v * 1024).toFixed(1) + " KB/s" : v.toFixed(1) + " MB/s";
  return v.toFixed(kind === "Voltage" ? 3 : 1) + " " + UNITS[kind];
}
/** The ways in which its releases have told a sensor: `ids` = the devices have a name of their own. */
const RELEASES: Record<string, { ids: boolean; sensor: (kind: string, v: number) => object }> = {
  "texts with a decimal comma": { ids: false, sensor: (kind, v) => ({ Type: kind, Value: textOf(kind, v).replace(".", ",") }) },
  "texts in Fahrenheit": { ids: false, sensor: (kind, v) => ({ Type: kind, Value: kind === "Temperature" ? (v * 1.8 + 32).toFixed(1) + " °F" : textOf(kind, v) }) },
  "raw values that are texts too": { ids: true, sensor: (kind, v) => ({ Type: kind, Value: textOf(kind, v), RawValue: textOf(kind, v).replace(".", ",") }) },
  "numbers, memory and traffic in bytes": { ids: true, sensor: (kind, v) => ({ Type: kind.replace("Small", ""), Value: textOf(kind, v), RawValue: Number.isNaN(v) ? null : /Data/.test(kind) ? v * 1024 ** 3 : kind === "Throughput" ? v * 1024 ** 2 : v }) },
};
/** The answer to /data.json: the computer, its devices, a node for every kind of sensor, and in it the sensors. */
function tree(devices: readonly Device[], release = "numbers, memory and traffic in bytes"): object {
  const { ids, sensor } = RELEASES[release]!;
  return { id: 0, Text: "Sensor", Min: "Min", Value: "Value", Max: "Max", Children: [{ id: 1, Text: "DESKTOP", Value: "", Children: devices.map(([id, name, ...sensors]) => ({
    Text: name, Value: "", ...(ids ? { HardwareId: id } : {}),
    Children: [...Map.groupBy(sensors, ([kind]) => kind)].map(([kind, own]) => ({ Text: kind + "s", Value: "", Children: own.map(([, text, v], i) => ({ Text: text, SensorId: `${id}/${kind.toLowerCase()}/${i}`, ...sensor(kind, v), Children: [] })) })),
  })) }] };
}
const told = (devices: readonly Device[], release?: string): Reading => understand(flatten(tree(devices, release)));
/** Up to what a text leaves out. */
const near = (r: Partial<Reading>): object => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? +v.toPrecision(4) : v]));

/** What a processor has beside its cores. It often stands before the real card, and must not be taken for it. */
const RYZEN_GRAPHICS: Device = ["/gpu-amd/0", "AMD Radeon(TM) Graphics", ["Load", "GPU Core", 2], ["Temperature", "GPU Core", 44], ["Power", "GPU Package", 31], ["Clock", "GPU Core", 600], ["SmallData", "GPU Memory Used", 0.3], ["SmallData", "GPU Memory Total", 0.5], ["SmallData", "D3D Shared Memory Used", 0.1]];
const INTEL_GRAPHICS: Device = ["/gpu-intel-integrated/0", "Intel(R) UHD Graphics 770", ["Load", "D3D 3D", 3], ["Power", "GPU Power", 0.5], ["SmallData", "D3D Shared Memory Used", 0.2]];
const DESKTOP: readonly Device[] = [
  ["/lpc/nct6687d/0", "Nuvoton NCT6687D", ["Temperature", "CPU", 71], ["Fan", "CPU Fan", 1150], ["Voltage", "+12V", 12.1]],
  ["/amdcpu/0", "AMD Ryzen 9 9950X3D", ["Load", "CPU Total", 14.2], ["Load", "CPU Core Max", 71.9], ["Temperature", "Core (Tctl/Tdie)", 63.5], ["Temperature", "CCD1 (Tdie)", 58], ["Temperature", "CCD2 (Tdie)", NaN], ["Power", "Package", 96.4], ["Clock", "Core #1", 5225], ["Clock", "Cores (Average)", 5110]],
  ["/ram", "Total Memory", ["Load", "Memory", 49.7], ["Data", "Memory Used", 31.5], ["Data", "Memory Available", 31.9]],
  ["/vram", "Virtual Memory", ["Load", "Memory", 59.3], ["Data", "Memory Used", 44.2], ["Data", "Memory Available", 30.3]],
  RYZEN_GRAPHICS,
  ["/gpu-nvidia/0", "NVIDIA GeForce RTX 5090", ["Load", "GPU Core", 97.3], ["Load", "GPU Memory Controller", 62.5], ["Load", "GPU Memory", 90.2], ["Temperature", "GPU Core", 61], ["Temperature", "GPU Hot Spot", 72.5], ["Temperature", "GPU Memory Junction", 78], ["Clock", "GPU Core", 2610], ["Clock", "GPU Memory", 1750],
    ["Power", "GPU Package", 412.3], ["Voltage", "GPU Core Voltage", 1.045], ["Fan", "GPU Fan 1", 1480], ["Fan", "GPU Fan 2", 1510], ["Control", "GPU Fan 1", 46], ["Throughput", "GPU PCIe Rx", 120.5], ["Throughput", "GPU PCIe Tx", 14.2],
    ["SmallData", "GPU Memory Used", 28.7], ["SmallData", "GPU Memory Free", 3.1], ["SmallData", "GPU Memory Total", 31.8], ["SmallData", "D3D Shared Memory Used", 0.4]],
  /* a hard disk is the hottest and the busiest of them, and is no SSD */
  ["/hdd/0", "Seagate Exos X18", ["Temperature", "Temperature", 69], ["Load", "Total Activity", 88.6], ["Throughput", "Read Rate", 150.2], ["Throughput", "Write Rate", 0]],
  ["/nvme/1", "Samsung SSD 990 PRO", ["Temperature", "Composite Temperature", 47], ["Temperature", "Warning Temperature", 82], ["Temperature", "Critical Temperature", 85], ["Level", "Life", 98], ["Load", "Total Activity", 3.4], ["Throughput", "Read Rate", 2.4], ["Throughput", "Write Rate", 0.0625]],
  ["/nvme/2", "WD_BLACK SN850X", ["Temperature", "Composite Temperature", 66.5], ["Temperature", "Warning Temperature", 90], ["Temperature", "Critical Temperature", 94], ["Level", "Life", 91], ["Load", "Total Activity", 41], ["Throughput", "Read Rate", 1210.5], ["Throughput", "Write Rate", 3.1]],
  /* what goes through the real adapter goes through a virtual one once more */
  ["/nic/%7BA%7D", "vEthernet (WSL)", ["Throughput", "Upload Speed", 1], ["Throughput", "Download Speed", 10.9]],
  ["/nic/%7BB%7D", "Ethernet", ["Throughput", "Upload Speed", 1.1], ["Throughput", "Download Speed", 11.2]],
  ["/nic/%7BC%7D", "Wi-Fi", ["Throughput", "Upload Speed", 0], ["Throughput", "Download Speed", 0]],
];
const TRUTH: Reading = {
  gpuName: "NVIDIA GeForce RTX 5090", gpuLoad: 97.3, gpuBus: 62.5, gpuTemp: 61, gpuHot: 72.5, gpuMemTemp: 78, gpuClock: 2610, gpuMemClock: 1750, gpuPower: 412.3, gpuVolt: 1.045, rpm: 1510, gpuFan: 46, rx: 120.5, tx: 14.2, pcie: 120.5 + 14.2,
  vram: 28.7, vramTotal: 31.8, shared: 0.4, cpuLoad: 14.2, cpuCore: 71.9, cpuTemp: 63.5, cpuPower: 96.4, cpuClock: 5110, ram: 31.5, ramTotal: 31.5 + 31.9, commit: 44.2, commitTotal: 44.2 + 30.3,
  diskRead: 150.2 + 2.4 + 1210.5, diskWrite: 0.0625 + 3.1, diskBusy: 88.6, diskName: "Seagate Exos X18", ssdTemp: 66.5, ssdName: "WD_BLACK SN850X", ssdWarn: 90, ssdLife: 91, net: 11.2 + 1.1, netDown: 11.2, netUp: 1.1,
};

describe("what LibreHardwareMonitor says about a computer", () => {
  it.each(Object.keys(RELEASES))("is understood in %s", (release) => {
    const { gpuName, diskName, ssdName, ...figures } = told(DESKTOP, release), { gpuName: gpu, diskName: disk, ssdName: ssd, ...truth } = TRUTH;
    expect(near(figures)).toEqual(near(truth));
    /* some of them say only which sensor it is, not the name of its device */
    if (RELEASES[release]!.ids) expect([gpuName, diskName, ssdName]).toEqual([gpu, disk, ssd]);
  });

  it("takes the card, not the graphics of the processor, and what there is if there is no card", () => {
    const radeon: Device = ["/gpu-amd/0", "AMD Radeon RX 7900 XTX", ["Load", "GPU Core", 99], ["Temperature", "GPU Core", 66], ["Temperature", "GPU Hot Spot", 87], ["Temperature", "GPU Memory Junction", NaN], ["Temperature", "GPU Memory", 84], ["Power", "GPU Package", 338], ["Voltage", "GPU Core", 0.95], ["Fan", "GPU Fan", 1630], ["SmallData", "GPU Memory Used", 21.5], ["SmallData", "GPU Memory Total", 24]];
    const arc: Device = ["/gpu-intel/0", "Intel(R) Arc(TM) B580", ["Load", "GPU Core", 95], ["Temperature", "GPU Core", 63], ["Temperature", "GPU Memory", 70], ["Power", "GPU Package", 172], ["SmallData", "GPU Memory Used", 10.5], ["SmallData", "GPU Memory Total", 12]];
    const card = (...devices: Device[]) => { const { gpuName, gpuLoad, gpuTemp, gpuMemTemp, gpuPower, vram, vramTotal } = told(devices); return [gpuName, gpuLoad, gpuTemp, gpuMemTemp, gpuPower, vram, vramTotal]; };
    expect(card(INTEL_GRAPHICS, radeon)).toEqual(["AMD Radeon RX 7900 XTX", 99, 66, 84, 338, 21.5, 24]);
    expect(card(RYZEN_GRAPHICS, DESKTOP[5]!)).toEqual(["NVIDIA GeForce RTX 5090", 97.3, 61, 78, 412.3, 28.7, 31.8]);
    expect(card(arc)).toEqual(["Intel(R) Arc(TM) B580", 95, 63, 70, 172, 10.5, 12]);
    expect(card(RYZEN_GRAPHICS)).toEqual(["AMD Radeon(TM) Graphics", 2, 44, null, 31, 0.3, 0.5]);
    /* and what only a Radeon calls so */
    expect(told([radeon])).toMatchObject({ gpuVolt: 0.95, gpuHot: 87, rpm: 1630, gpuMemClock: null, gpuBus: null, pcie: null });
  });

  it("knows nothing about what is not there, instead of calling it zero", () => {
    /* a server without a card, without a disk that can be asked, and with two processors */
    const r = told([["/intelcpu/0", "Intel Xeon E5-2690", ["Load", "CPU Total", 41], ["Temperature", "CPU Package", 58], ["Power", "CPU Package", 88], ["Clock", "CPU Core #1", 3300]], ["/intelcpu/1", "Intel Xeon E5-2690", ["Load", "CPU Total", 3]], ["/ram", "Generic Memory", ["Data", "Memory Used", 20], ["Data", "Virtual Memory Used", 22], ["Data", "Virtual Memory Available", 10]]]);
    const known = Object.entries(r).filter(([, v]) => v !== null);
    expect(Object.fromEntries(known)).toEqual({ cpuLoad: 41, cpuTemp: 58, cpuPower: 88, cpuClock: 3300, ram: 20, commit: 22, commitTotal: 32 });
    expect(Object.values(understand([])).every((v) => v === null)).toBe(true);
  });
  it("does not take the zeros of a program without rights for readings", () => {
    const blind = DESKTOP.map(([id, name, ...sensors]): Device => [id, name, ...sensors.map(([kind, text, v]): [string, string, number] => [kind, text, id === "/amdcpu/0" && kind !== "Load" ? 0 : v])]);
    expect(near(told(blind))).toEqual({ ...near(TRUTH), cpuTemp: null, cpuPower: null, cpuClock: null });
  });
});

/* ── a computer that somebody watches ── */
/** What is asked for, by whom and when; the readings are set by hand, and a server may run there too. */
class Computer implements Answering {
  load = 40; power = 240; temp = 55; used = 20;
  /** Whether the monitor answers, and how many of its answers get lost on the way. */
  on = true; lose = 0;
  readonly asked: { path: string; at: number; key: string | undefined }[] = [];
  /** When the monitor has answered. */
  readonly told: number[] = [];
  constructor(readonly world: World, readonly server: Server | null = null) { world.server = this; }
  answer(path: string, method: string, range?: string, key?: string): Reply | "silent" | null {
    this.asked.push({ path, at: this.world.now, key });
    if (path !== "/data.json") return this.server?.answer(path, method, range, key) ?? null;
    if (!this.on || this.lose-- > 0) return null;
    this.told.push(this.world.now);
    return reply(JSON.stringify(tree([["/gpu-nvidia/0", "NVIDIA GeForce RTX 5090", ["Load", "GPU Core", this.load], ["Power", "GPU Package", this.power], ["Temperature", "GPU Core", this.temp], ["SmallData", "GPU Memory Used", this.used], ["SmallData", "GPU Memory Total", 32]]])));
  }
  /** How often something was asked for within the last seconds. */
  times(path: string, seconds: number): number { return this.asked.filter((q) => q.path === path && q.at > this.world.now - seconds * 1000).length; }
}
const place = (id: string): number => SENSORS.findIndex((s) => s.id === id);
/** What stands beside a sensor for the stretch that is shown. */
const facts = (page: Tab, id: string) => page.frame.sensors![place(id)]!.facts!;
/** The computer is off for some days. What the browser has stored is still there, all else is gone. */
function daysLater(world: World, days: number): World {
  const next = new World();
  next.now = world.now + days * DAY;
  for (const [k, v] of world.local) next.local.set(k, v);
  for (const [k, v] of world.stores) next.stores.set(k, new Map(v));
  return next;
}

describe("a monitor that is asked all the time", () => {
  it("takes one lost answer for no news, but says so when it stays away, asks less often and finds it again", async () => {
    const world = new World(), pc = new Computer(world), page = await world.open({ monitor: true }), heard: HardwareNow[] = [], holes = () => [...page.look({ period: 60 }).sensors![0]!.curve.v].filter(Number.isNaN).length;
    page.onHear = (m) => { if (m.type === "hardware") heard.push(m); };
    await world.pass(20);
    pc.lose = 1;
    await world.pass(12);
    expect(heard.length).toBeGreaterThan(25);
    expect(heard.filter((m) => m.failed || m.reading?.gpuLoad !== 40)).toEqual([]);
    expect(holes()).toBe(0);
    pc.on = false;
    await world.pass(12);
    expect(heard.at(-1)).toMatchObject({ failed: true, reading: null });
    await world.pass(5 * 60);
    expect(pc.times("/data.json", 60)).toBeLessThanOrEqual(3);
    pc.on = true;
    await world.pass(31);
    expect(heard.at(-1)).toMatchObject({ failed: false, reading: { gpuLoad: 40, gpuPower: 240 } });
    /* where nothing is known there is no line */
    await world.pass(15);
    page.look({ period: 900 });
    expect([...page.frame.sensors![0]!.curve.v].filter(Number.isNaN).length).toBe(1);
  });

  it("asks for the sensors as often as for the server, and does not show them its key", async () => {
    const world = new World(), pc = new Computer(world, new Server(world, { key: "secret" }));
    await world.open({ monitor: true, poll: 500, key: "secret" });
    await world.pass(20);
    expect(pc.times("/data.json", 10)).toBeGreaterThanOrEqual(19);
    expect(Math.abs(pc.times("/data.json", 10) - pc.times("/slots", 10))).toBeLessThanOrEqual(1);
    const keys = (sensors: boolean) => [...new Set(pc.asked.filter((q) => (q.path === "/data.json") === sensors).map((q) => q.key))];
    expect([keys(true), keys(false)]).toEqual([[undefined], ["secret"]]);
  });

  it("lists every sensor as the program shows it as soon as somebody opens the list, and only then", async () => {
    const world = new World(), pc = new Computer(world), page = await world.open({ monitor: true }), heard: HardwareNow[] = [];
    page.onHear = (m) => { if (m.type === "hardware") heard.push(m); };
    await world.pass(5);
    expect(heard.at(-1)!.all).toBeNull();
    page.look({ sensors: true });
    const card = "NVIDIA GeForce RTX 5090";
    expect(heard.at(-1)!.all).toEqual([[card, "GPU Core", "Load", "40.0 %"], [card, "GPU Package", "Power", "240.0 W"], [card, "GPU Core", "Temperature", "55.0 °C"], [card, "GPU Memory Used", "Data", "20480.0 MB"], [card, "GPU Memory Total", "Data", "32768.0 MB"]].map(([device, name, type, text]) => ({ device, name, type, text, silent: false })));
    pc.load = 71;
    await world.pass(2);
    expect(heard.at(-1)!.all![0]!.text).toBe("71.0 %");
  });

  it("keeps a peak that was over in a moment for hours, though of a second only one reading is left then", () => {
    const began = 1_900_000_000_000, hours = (n: number) => began + n * 60 * MINUTE, readings = (power: number, temp: number) => SENSORS.map((s) => (s.id === "hw_gpu_power" ? power : s.id === "hw_gpu_temp" ? temp : null));
    /* four times a second for seven hours; two peaks within one second, but not at the same moment */
    for (let t = began, i = 0; t < hours(7); t += 250, i++) keepReading(t, readings(t === hours(3) + 250 ? 590 : 300 + (i % 2) * 10, t === hours(3) + 750 ? 83 : 61));
    expect([sensorStats("hw_gpu_power", hours(2.9), hours(3.1))!.hi, sensorStats("hw_gpu_temp", hours(2.9), hours(3.1))!.hi]).toEqual([590, 83]);
    expect(sensorStats("hw_gpu_power", hours(3.1), hours(7))!.hi).toBe(310);
    /* a quarter of an hour in full, of the time before that one a second, and nothing that is older than six hours */
    expect(hours(7) - hwTable.first).toBeLessThan(6.1 * 60 * MINUTE);
    expect(hwTable.size).toBeLessThan(6.1 * 3600 + 17 * 60 * 4);
    /* a monitor that says the same until its next second begins: once is enough */
    for (let t = hours(7); t < hours(7) + MINUTE; t += 250) keepReading(t, readings(Math.floor(t / 1000) % 100, 61));
    expect(sensorStats("hw_gpu_power", hours(7), hours(7) + MINUTE)!.n).toBe(60);
  });

  it("tells of what stays in the red, with its peak, and not of what only touches it", async () => {
    const world = new World(), pc = new Computer(world, new Server(world)), page = await world.open({ monitor: true }), warm = async (temp: number, seconds: number) => { pc.temp = temp; await world.pass(seconds); };
    await warm(74, 30);
    await warm(84, 5);
    await warm(74, 30);
    expect(page.tables.events!.events).toEqual([]);
    const from = world.now;
    await warm(81, 12);
    await warm(86.4, 4);
    /* for a moment it is a little below, and that is still the same */
    await warm(79.2, 3);
    await warm(82, 10);
    const to = world.now;
    await warm(70, 60);
    /* the card is full to the last */
    pc.used = 31.9;
    await world.pass(20);
    const { events } = page.tables.events!;
    expect(events.map((e) => [e.label, e.level, e.text])).toEqual([["GPU memory", "warn", "up to 31.9 GB"], ["GPU temperature", "bad", "up to 86 °C"]]);
    expect(Math.abs(events[1]!.t - from)).toBeLessThan(2500);
    expect(Math.abs(events[1]!.end - to)).toBeLessThan(2500);
  });
});

describe("the energy", () => {
  it("is power over time, without the time in which nobody knows, and every request has its part of it", async () => {
    const world = new World(), server = new Server(world), pc = new Computer(world, server), page = await world.open({ monitor: true, poll: 2000 });
    await world.pass(270);
    pc.on = false;
    await world.pass(90);
    pc.on = true;
    await world.pass(30);
    /* one alone, then two at the same time */
    await world.play(async () => {
      await new Chat(server, "one", words(7000)).say(4000);
      await Promise.all(["two", "three"].map((name) => new Chat(server, name, words(6500)).say(4000)));
    });
    await world.pass(25);
    const { kpis } = page.look(), hole = Math.max(...pc.told.map((t, i) => t - (pc.told[i - 1] ?? t))), [one, two] = server.jobs, busy = one!.to - one!.from + two!.to - two!.from, wh = (ms: number) => pc.power * ms / 3_600_000;
    expect(hole).toBeGreaterThan(90_000);
    expect(kpis.energy.whPeriod! / wh(5 * MINUTE - hole)).toBeCloseTo(1, 1);
    expect(kpis.energy.wh! / wh(busy)).toBeCloseTo(1, 2);
    /* 12,000 tokens came of it, and the two that ran beside each other have half of it each */
    expect(kpis.energy.per1k! / (wh(busy) / 12)).toBeCloseTo(1, 2);
    expect(page.engine.rows.map((x) => x.hw!.wh! / wh(one!.to - one!.from))).toEqual([1, 0.5, 0.5].map((part) => expect.closeTo(part, 2)));
    /* the day has all of it, also what was used at rest */
    expect(page.tables.days!.days[0]!.wh / wh(world.now - server.began - hole)).toBeCloseTo(1, 1);
  });
});

describe("the energy, whoever changes how often is asked", () => {
  it.each(["in the bar", "with the address, when it is opened anew"])("of the time before stays what it was: %s", async (how) => {
    const world = new World(), pc = new Computer(world);
    let page = await world.open({ monitor: true, poll: 10_000 });
    pc.power = 360;
    await world.pass(6 * 60);
    const before = page.look().kpis.energy.whPeriod!, range = { from: world.now - 5 * MINUTE, to: world.now };
    expect(before / 30).toBeCloseTo(1, 1);
    if (how === "in the bar") page.tell({ type: "set", poll: 1000 }); else { await world.close(page); page = await world.open({ monitor: true, poll: 1000 }); }
    await world.pass(10);
    expect(page.look({ range }).kpis.energy.whPeriod! / 30).toBeCloseTo(1, 1);
  });
});

describe("the hardware of the days before", () => {
  /** Ten minutes from a full five minutes on: at rest, then at work, with a moment that is less and one that is more than all others. */
  async function past() {
    const world = new World(), pc = new Computer(world), from = Math.ceil(world.now / (5 * MINUTE)) * 5 * MINUTE;
    pc.load = 10; pc.power = 60;
    await world.until(from - 500);
    const page = await world.open({ monitor: true, poll: 2000 }), moment = async (power: number, then: number) => { pc.power = power; await world.pass(3); pc.power = then; };
    await world.until(from + 3.5 * MINUTE);
    await moment(25, 60);
    await world.until(from + 6 * MINUTE);
    pc.load = 90; pc.power = 360;
    await world.pass(100);
    await moment(575, 360);
    /* the last minute is written down some seconds after its end */
    await world.until(from + 10 * MINUTE + 12_000);
    return { world, page, range: { from, to: from + 10 * MINUTE - 1 } };
  }
  /** Six minutes at 60 W, four at 360 W. */
  const WH = (6 * 60 + 4 * 360) / 60;

  it.each([["a day", 1], ["three days", 3]])("is the same after %s: highest, lowest, average and energy", async (_when, days) => {
    const { world, page, range } = await past();
    page.look({ range });
    const fresh = facts(page, "hw_gpu_power");
    expect([fresh.hi, fresh.lo]).toEqual([575, 25]);
    expect(page.frame.kpis.energy.whPeriod! / WH).toBeCloseTo(1, 1);
    await world.close(page);
    const next = daysLater(world, days);
    new Computer(next);
    const later = await next.open({ monitor: true });
    await next.pass(5);
    later.look({ range });
    const old = facts(later, "hw_gpu_power");
    expect([old.hi, old.lo]).toEqual([575, 25]);
    expect(old.avg / fresh.avg).toBeCloseTo(1, 1);
    expect(later.frame.kpis.energy.whPeriod! / WH).toBeCloseTo(1, 1);
    expect(facts(later, "hw_gpu_load")).toMatchObject({ hi: 90, lo: 10 });
    /* what is older than two days has one record for five minutes, no more one for every minute */
    const records = [...next.stores.get("buckets")!.values()].filter((x) => { const { t } = x.value as Bucket; return t >= range.from && t < range.to; });
    expect(records.length).toBe(days > 2 ? 2 : 10);
    /* and so it is in a week, of which this is a small part */
    later.look({ range: null, period: 7 * 86_400 });
    expect(facts(later, "hw_gpu_power")).toMatchObject({ hi: 575 });
  });

  it("is not shown at all where the address names no monitor, nor what follows from it", async () => {
    const world = new World(), server = new Server(world), pc = new Computer(world, server), page = await world.open({ monitor: true });
    pc.temp = 84;
    await world.pass(20);
    await world.play(() => new Chat(server, "one", words(7000)).work(3, 1500, 500));
    await world.pass(70);
    const said = (p: Tab) => {
      const { t } = p.tables.requests!.rows[0]!, { id } = p.tables.tasks!.tasks[0]!, items = [p.ask<RequestDetail>({ about: "request", t }), p.ask<TaskDetail>({ about: "task", id, width: 500 })].flatMap((d) => d.items.map(([label]) => label));
      return { items: items.filter((label) => /GPU|Energy/.test(label)), events: p.tables.events!.events.map((e) => e.label) };
    };
    expect(said(page)).toEqual({ items: ["GPU", "Energy", "Energy"], events: ["GPU temperature"] });
    await world.close(page);
    /* the same browser, the same history, but no monitor= */
    const without = await world.open();
    await world.pass(5);
    expect(said(without)).toEqual({ items: [], events: [] });
    for (const period of [900, 86_400]) {
      const f = without.look({ period, big: { id: "hw_gpu_temp", width: 500 } });
      expect([f.sensors, f.big!.facts, f.kpis.energy.whPeriod, f.minis!.map((m) => m.id).includes("energy")]).toEqual([[], null, null, false]);
    }
    expect(pc.times("/data.json", 4)).toBe(0);
  });

  it("is there again in a new tab after a crash, up to the last seconds", async () => {
    const { world, page, range } = await past();
    page.look({ range });
    const before = facts(page, "hw_gpu_power");
    /* the browser is gone: nobody has told the page to write down the rest */
    page.tell({ type: "set", paused: true, writer: false });
    const again = await world.open({ monitor: true });
    await world.pass(3);
    again.look({ range });
    const after = facts(again, "hw_gpu_power");
    expect([after.hi, after.lo, after.n]).toEqual([before.hi, before.lo, before.n]);
    expect(again.frame.kpis.energy.whPeriod).toBeCloseTo(page.frame.kpis.energy.whPeriod!, 3);
  });
});

describe("readings in columns", () => {
  it("lose nothing when the oldest go and new ones come, and take no more room than they need", () => {
    const table = new Table(2, 64), kept: [number, number][] = [];
    for (let i = 0; i < 5000; i++) {
      table.push(i * 10, [i, null]);
      kept.push([i * 10, i]);
      if (i % 50 === 0) { table.drop((i - 200) * 10); while (kept[0]![0] < (i - 200) * 10) kept.shift(); }
    }
    expect(Array.from({ length: table.size }, (_, i) => [table.t[table.head + i], table.cols[0]![table.head + i]])).toEqual(kept);
    expect([table.first, table.last]).toEqual([kept[0]![0], 49_990]);
    expect(table.t.length).toBeLessThanOrEqual(1024);
    /* what is not known stays so */
    expect(table.cols[1]![table.head]).toBeNaN();
    table.clear();
    expect([table.size, table.first, table.last]).toEqual([0, Infinity, -Infinity]);
    table.push(7, [1, 2]);
    expect([table.first, table.at(7), table.at(8)]).toEqual([7, 0, 1]);
  });

  it("keep the highest and the lowest of every second when they are thinned out, in the order in which they were", () => {
    const chance = new Chance(3), table = new Table(2, 16), all: [t: number, v: number][] = [];
    /* the second column speaks where the first one is silent: a prompt is read, then the answer is written */
    for (let t = 0; t < 60_000; t += chance.whole(120, 400)) { const v = chance.whole(50, 250); all.push([t, v]); table.push(t, t % 20_000 < 6000 ? [null, v] : [v, null]); }
    table.thin(40_000, "extremes");
    const left = Array.from({ length: table.end }, (_, i): [number, number] => [table.t[i]!, Number.isNaN(table.cols[0]![i]!) ? table.cols[1]![i]! : table.cols[0]![i]!]), bySecond = (list: typeof all) => Map.groupBy(list, ([t]) => Math.floor(t / 1000)), ends = (l: typeof all) => [Math.max(...l.map(([, v]) => v)), Math.min(...l.map(([, v]) => v))];
    const before = bySecond(all), after = bySecond(left);
    expect(left.length).toBeLessThan(all.length * 0.75);
    expect([...after].filter(([second, l]) => second < 40 && l.length > 2)).toEqual([]);
    for (const [second, l] of before) expect(ends(after.get(second)!), `second ${second}`).toEqual(ends(l));
    expect(left.filter(([t]) => t >= 40_000)).toEqual(all.filter(([t]) => t >= 40_000));
    expect(left.map(([t]) => t)).toEqual(left.map(([t]) => t).sort((a, b) => a - b));
  });

  it("are drawn as if every single one of them were, with a break where there were none", () => {
    const chance = new Chance(5), table = new Table(1, 1024), width = 90, to = 900_000, column = (t: number) => Math.floor(t / (to / width));
    for (let t = -5000; t < to + 5000; t += chance.whole(100, 700)) if (t < 300_000 || t > 420_000) table.push(t, [chance.next() < 0.03 ? null : chance.around(100, 30)]);
    const points = decimate(table, 0, 0, to, width, 5000, new Points()), drawn: [number, number][] = Array.from({ length: points.n }, (_, i) => [points.t[i]!, points.v[i]!]), all: [number, number][] = Array.from({ length: table.end }, (_, i): [number, number] => [table.t[i]!, table.cols[0]![i]!]).filter(([, v]) => !Number.isNaN(v));
    /* what a line covers on one column of pixels: where it comes in, how far up and down it goes, and where it leaves */
    const cover = (list: [number, number][]) => [...Map.groupBy(list.filter(([t, v]) => t >= 0 && t < to && !Number.isNaN(v)), ([t]) => column(t))].map(([k, l]) => { const v = l.map((p) => p[1]); return [k, v[0], Math.max(...v), Math.min(...v), v.at(-1)]; });
    expect(cover(drawn)).toEqual(cover(all));
    expect(points.n).toBeLessThan(all.length * 0.6);
    /* one reading before the left edge and one after the right, so that the line runs up to both */
    expect([drawn[0]![0] < 0, drawn.at(-1)![0] > to]).toEqual([true, true]);
    const breaks = drawn.filter(([, v]) => Number.isNaN(v));
    expect(breaks.length).toBe(1);
    expect(breaks[0]![0]).toBeLessThanOrEqual(300_000);
  });
});
