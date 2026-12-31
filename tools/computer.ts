/* A made-up LibreHardwareMonitor: what the sensors of the server's computer say while the model is at work, and when something is wrong with it. */
const UNITS = { Clock: "MHz", Load: "%", Temperature: "°C", Power: "W", Control: "%", Data: "GB", Fan: "RPM", Voltage: "V", Throughput: "B/s", Level: "%" };
type Kind = keyof typeof UNITS;
interface Node { id: number; Text: string; Min: string; Value: string; Max: string; Children: Node[]; [more: string]: unknown }
type Sensor = [id: string, kind: Kind, name: string, value: number];

export class Computer {
  /** Another program uses the graphics card too: how much of it, in percent. */
  other = 0;
  /** It does not get rid of its heat. */
  hot = false;
  /** So many GB of the model have no room on the card. */
  spill = 0;
  /** The monitor was started without the rights of an administrator: of the processor it knows next to nothing. */
  guest = false;
  /** The monitor is an older one: it tells only texts, as they are written in the language of the computer. */
  old = false;
  /** It answers. */
  on = true;
  private heat = 45;
  private load = 3;
  private at = 0;

  /** How fast the model is with all that, 1 = as usual. */
  get drag(): number { return (this.other >= 25 ? 0.5 : 1) * (this.hot && this.heat >= 80 ? 0.62 : 1) * (this.spill > 0.5 ? 0.45 : 1); }
  /** Time goes on; `reads` and `writes` = what the server does. */
  private goOn(now: number, reads: number, writes: number): void {
    const dt = Math.min(600, Math.max(0, (now - this.at) / 1000)), want = Math.min(100, (reads ? 98.5 : writes ? 93 : 3) + this.other * (reads || writes ? 0.05 : 1)) + 2 * Math.sin(now / 700) * Math.sin(now / 1900);
    this.at = now;
    this.load += (Math.min(100, Math.max(0, want)) - this.load) * (1 - Math.exp(-dt / 0.4));
    this.heat += (38 + this.load * 0.33 + (this.hot ? 15 : 0) - this.heat) * (1 - Math.exp(-dt / (this.hot ? 9 : 25)));
  }
  /** Its answer to /data.json. */
  look(now: number, { reads, writes, loaded = 1 }: { reads: number; writes: number; /** How much of the model lies on the card. */ loaded?: number }): Node {
    this.goOn(now, reads, writes);
    const { load, heat, spill, guest, old } = this, vram = 1900 + ((spill ? 32_300 : 29_400) - 1900) * loaded, busy = reads + writes > 0, slow = this.hot && heat >= 80, GB = 2 ** 30, MB = 2 ** 20, own = (v: number) => (guest ? 0 : v);
    let id = 0;
    const node = (Text: string, Children: Node[], more: object = {}): Node => ({ id: id++, Text, Min: "", Value: "", Max: "", ...more, Children });
    /* "31,5 GB", "0,4 MB/s": the older one knows no other numbers, and does not say which device is which */
    const said = (v: number, kind: Kind): string => { const x = kind === "Data" ? v / GB : kind === "Throughput" ? v / MB : v; return x.toFixed(kind === "Voltage" ? 3 : 1).replace(".", ",") + " " + (kind === "Throughput" ? "MB/s" : UNITS[kind]); };
    const device = (hid: string, name: string, groups: [string, Sensor[]][]) => node(name, groups.map(([type, list]) => node(type, list.map(([sid, kind, text, v]) => node(text, [], { SensorId: hid + "/" + sid, Type: kind, Value: said(v, kind), ...(old ? {} : { RawValue: v }) })))), old ? {} : { HardwareId: hid });
    return node("Sensor", [node("MADE-UP", [
      device("/amdcpu/0", "AMD Ryzen 7 9800X3D", [["Clocks", [["clock/1", "Clock", "Cores (Average)", own(5224.6)]]], ["Temperatures", [["temperature/2", "Temperature", "Core (Tctl/Tdie)", own(52 + load / 9)]]], ["Load", [["load/0", "Load", "CPU Total", 6 + load / 12], ["load/1", "Load", "CPU Core Max", 30 + load / 2]]], ["Powers", [["power/0", "Power", "Package", own(48 + load / 4)]]]]),
      device("/ram", "Total Memory", [["Load", [["load/0", "Load", "Memory", 51]]], ["Data", [["data/0", "Data", "Memory Used", (32.4 + spill) * GB], ["data/1", "Data", "Memory Available", (30.8 - spill) * GB]]]]),
      device("/vram", "Virtual Memory", [["Load", [["load/1", "Load", "Memory", 44]]], ["Data", [["data/2", "Data", "Memory Used", (49.6 + spill) * GB], ["data/3", "Data", "Memory Available", (64.1 - spill) * GB]]]]),
      device("/nvme/0", "Samsung SSD 990 PRO 2TB", [["Temperatures", [["temperature/0", "Temperature", "Composite Temperature", 47], ["temperature/8", "Temperature", "Warning Temperature", 82], ["temperature/9", "Temperature", "Critical Temperature", 85]]], ["Load", [["load/53", "Load", "Total Activity", 1.2]]], ["Levels", [["level/0", "Level", "Life", 98]]], ["Throughput", [["throughput/54", "Throughput", "Read Rate", 4e5], ["throughput/55", "Throughput", "Write Rate", 2e5]]]]),
      device("/nic/%7BA%7D", "Ethernet", [["Throughput", [["throughput/7", "Throughput", "Upload Speed", 9e4], ["throughput/8", "Throughput", "Download Speed", 2e4]]]]),
      device("/gpu-nvidia/0", "NVIDIA GeForce RTX 5090", [["Clocks", [["clock/0", "Clock", "GPU Core", slow ? 2070 : busy || this.other > 10 ? 2610 : 450], ["clock/4", "Clock", "GPU Memory", 1750.2]]], ["Temperatures", [["temperature/0", "Temperature", "GPU Core", heat], ["temperature/2", "Temperature", "GPU Hot Spot", heat + 11], ["temperature/3", "Temperature", "GPU Memory Junction", heat + 8]]],
        ["Load", [["load/0", "Load", "GPU Core", load], ["load/1", "Load", "GPU Memory Controller", load * 0.8], ["load/3", "Load", "GPU Memory", vram / 326.07]]], ["Controls", [["control/1", "Control", "GPU Fan 1", 30 + heat / 4]]], ["Powers", [["power/0", "Power", "GPU Package", 40 + load * (slow ? 3.4 : 4.4)]]], ["Voltages", [["voltage/0", "Voltage", "GPU Core Voltage", 0.88 + load / 900]]],
        ["Fans", [["fan/1", "Fan", "GPU Fan 1", 900 + heat * 8], ["fan/2", "Fan", "GPU Fan 2", 890 + heat * 8]]], ["Throughput", [["throughput/0", "Throughput", "GPU PCIe Rx", load * 4e6 * (1 + spill)], ["throughput/1", "Throughput", "GPU PCIe Tx", load * 3e5]]],
        ["Data", [["smalldata/1", "Data", "GPU Memory Used", vram * MB], ["smalldata/2", "Data", "GPU Memory Total", 32_607 * MB], ["smalldata/4", "Data", "D3D Shared Memory Used", 412 * MB + spill * GB]]]]),
    ])]);
  }
}
