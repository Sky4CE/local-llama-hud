/* The sensors that have a chart. One place for what the engine reads and the page shows. */

export type Part = "gpu" | "cpu" | "memory" | "disk" | "net";
/** What LibreHardwareMonitor tells, in MHz, %, °C, W, V, RPM, GB and MB/s; null = not known. */
export interface Reading {
  gpuLoad: number | null; gpuPower: number | null; vram: number | null; shared: number | null; gpuTemp: number | null; gpuMemTemp: number | null;
  gpuClock: number | null; gpuMemClock: number | null; gpuBus: number | null; pcie: number | null; rpm: number | null; gpuVolt: number | null;
  cpuLoad: number | null; cpuCore: number | null; cpuTemp: number | null; cpuPower: number | null; ram: number | null; commit: number | null;
  diskRead: number | null; diskWrite: number | null; diskBusy: number | null; ssdTemp: number | null; net: number | null;
  /* only the present value */
  vramTotal: number | null; ramTotal: number | null; commitTotal: number | null; gpuHot: number | null; gpuFan: number | null; cpuClock: number | null;
  rx: number | null; tx: number | null; netDown: number | null; netUp: number | null; diskName: string | null; ssdName: string | null; ssdWarn: number | null; ssdLife: number | null; gpuName: string | null;
}
export interface SensorDef {
  /** The name under which it is stored. */
  id: string; key: keyof Reading; part: Part; unit: string;
  title: string;
  /** The same under the heading of its part. */
  name: string;
   digits?: number; hint?: string;
  /** The scale of its chart, if it does not follow the readings. */
  domain?: (r: Reading) => [number, number] | null;
  /** Where it starts to get dangerous, yellow, orange, red. Only for readings where high is bad. */
  heat?: (r: Reading) => [number, number, number, number] | null;
}
const parts = (total: number | null, a: number, b: number, c: number, d: number): [number, number, number, number] | null => (total ? [total * a, total * b, total * c, total * d] : null);

export const SENSORS: readonly SensorDef[] = [
  { id: "hw_gpu_load", key: "gpuLoad", part: "gpu", title: "GPU load", name: "GPU load", unit: "%", domain: () => [0, 100] },
  { id: "hw_gpu_power", key: "gpuPower", part: "gpu", title: "GPU power", name: "GPU power", unit: "W" },
  { id: "hw_vram", key: "vram", part: "gpu", title: "GPU memory", name: "GPU memory", unit: "GB", digits: 1, domain: (r) => (r.vramTotal ? [0, r.vramTotal] : null), heat: (r) => parts(r.vramTotal, 0.94, 0.96, 0.98, 0.995) },
  { id: "hw_gpu_shared", key: "shared", part: "gpu", title: "GPU shared memory", name: "Shared memory", unit: "GB", digits: 1, hint: "GPU data kept in ordinary RAM. Some is normal; when it grows, the model no longer fits into GPU memory and slows down" },
  { id: "hw_gpu_temp", key: "gpuTemp", part: "gpu", title: "GPU temperature", name: "GPU temperature", unit: "°C", domain: () => [30, 85], heat: () => [65, 70, 75, 80] },
  { id: "hw_gpu_mtemp", key: "gpuMemTemp", part: "gpu", title: "GPU memory temperature", name: "Memory temperature", unit: "°C", domain: () => [30, 105], heat: () => [80, 87, 93, 100] },
  { id: "hw_gpu_clock", key: "gpuClock", part: "gpu", title: "GPU clock", name: "Clock", unit: "MHz" },
  { id: "hw_gpu_mclk", key: "gpuMemClock", part: "gpu", title: "GPU memory clock", name: "Memory clock", unit: "MHz" },
  { id: "hw_gpu_bus", key: "gpuBus", part: "gpu", title: "GPU memory bus", name: "Memory bus", unit: "%", domain: () => [0, 100], hint: "How busy the GPU memory is. Text generation is usually limited by it" },
  { id: "hw_pcie", key: "pcie", part: "gpu", title: "PCIe traffic", name: "PCIe traffic", unit: "MB/s", hint: "Data between RAM and the GPU: ↓ to the GPU, ↑ back" },
  { id: "hw_gpu_fan", key: "rpm", part: "gpu", title: "GPU fan", name: "Fan", unit: "RPM" },
  { id: "hw_gpu_volt", key: "gpuVolt", part: "gpu", title: "GPU voltage", name: "Voltage", unit: "V", digits: 2, domain: () => [0.6, 1.1] },
  { id: "hw_cpu_load", key: "cpuLoad", part: "cpu", title: "CPU load", name: "Load", unit: "%", domain: () => [0, 100] },
  { id: "hw_cpu_core", key: "cpuCore", part: "cpu", title: "CPU busiest core", name: "Busiest core", unit: "%", domain: () => [0, 100], hint: "The most loaded core: it can be the limit while the total load looks low" },
  { id: "hw_cpu_temp", key: "cpuTemp", part: "cpu", title: "CPU temperature", name: "Temperature", unit: "°C", domain: () => [30, 95], heat: () => [75, 82, 88, 94] },
  { id: "hw_cpu_power", key: "cpuPower", part: "cpu", title: "CPU power", name: "Power", unit: "W" },
  { id: "hw_ram", key: "ram", part: "memory", title: "RAM", name: "RAM", unit: "GB", digits: 1, domain: (r) => (r.ramTotal ? [0, r.ramTotal] : null), heat: (r) => parts(r.ramTotal, 0.85, 0.9, 0.94, 0.98) },
  { id: "hw_commit", key: "commit", part: "memory", title: "Virtual memory", name: "Virtual memory", unit: "GB", digits: 1, domain: (r) => (r.commitTotal ? [0, r.commitTotal] : null), heat: (r) => parts(r.commitTotal, 0.85, 0.9, 0.94, 0.98), hint: "RAM plus page file promised to programs" },
  { id: "hw_disk_read", key: "diskRead", part: "disk", title: "Disk read", name: "Read", unit: "MB/s", digits: 1 },
  { id: "hw_disk_write", key: "diskWrite", part: "disk", title: "Disk write", name: "Write", unit: "MB/s", digits: 1 },
  { id: "hw_disk_busy", key: "diskBusy", part: "disk", title: "Disk activity", name: "Activity", unit: "%", hint: "Share of time the busiest drive was working" },
  /* red where the drive itself says it is too hot */
  { id: "hw_ssd_temp", key: "ssdTemp", part: "disk", title: "SSD temperature", name: "SSD temperature", unit: "°C", domain: (r) => [20, (r.ssdWarn ?? 80) + 5], heat: (r) => { const w = r.ssdWarn ?? 80; return [w - 18, w - 12, w - 6, w]; }, hint: "The hottest SSD" },
  { id: "hw_net", key: "net", part: "net", title: "Network", name: "Traffic", unit: "MB/s", digits: 1 },
];
export const SENSOR_COUNT = SENSORS.length;
export const sensorIndex: ReadonlyMap<string, number> = new Map(SENSORS.map((s, i) => [s.id, i]));
