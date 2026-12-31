import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lowerBound, median, together } from "../src/shared/base.ts";
import { age, between, duration, fromTo, percent, share, short } from "../src/shared/format.ts";
import { parseMetrics } from "../src/engine/prometheus.ts";
import { readOptions } from "../src/engine/options.ts";
import { decimate, Points, summary, Table } from "../src/engine/table.ts";
import { axisText, valueTicks } from "../src/ui/ticks.ts";
import { valueAt } from "../src/ui/values.ts";

describe("numbers as text", () => {
  it("shortens", () => { expect([0, 7, 999, 1000, 12_345, 409_600, 999_700, 1_234_567, 18_512_221].map((v) => short(v))).toEqual(["0", "7", "999", "1k", "12.3k", "410k", "1M", "1.23M", "18.5M"]); });
  it("never says 100% too early", () => { expect(share(99.97)).toBe("99.9%"); expect(share(100)).toBe("100%"); expect(percent(1, 0)).toBe("—"); });
  it("tells durations", () => { expect([0.42, 9.4, 59.7, 61, 3725].map(duration)).toEqual(["0.4s", "9.4s", "1m 00s", "1m 01s", "1h 02m"]); expect(age(50 * 3_600_000)).toBe("2d 2h"); });
  it("tells both days of a stretch that ends on another one", () => {
    const at = (day: number, h: number, m: number, s = 0) => new Date(2026, 11, day, h, m, s).getTime(), told = (a: number, b: number, seconds: boolean) => fromTo(a, b, seconds, at(30, 12, 0));
    expect([told(at(30, 9, 5), at(30, 9, 6, 30), true), told(at(24, 13, 5), at(24, 14, 0), false)]).toEqual(["09:05:00 – 09:06:30", "24 Dec 13:05 – 14:00"]);
    expect([told(at(24, 0, 0), at(25, 0, 0), false), told(at(29, 23, 50), at(30, 0, 10), true)]).toEqual(["24 Dec 00:00 – 25 Dec 00:00", "29 Dec 23:50 – 30 Dec 00:10"]);
  });
});
describe("the numbers of a chart", () => {
  it("never tells equal steps as unequal ones", () => {
    expect(valueTicks(0, 20, 8).map(axisText)).toEqual(["0", "2.5", "5", "7.5", "10", "12.5", "15", "17.5", "20"]);
    expect(valueTicks(0, 1.5, 6).map(axisText)).toEqual(["0", "0.25", "0.5", "0.75", "1", "1.25", "1.5"]);
    expect(valueTicks(0, 15_000, 3).map(axisText)).toEqual(["0", "5,000", "10k", "15k"]);
  });
  it("calls what a column stands for by its name", () => {
    const at = (d: number, h = 0, m = 0, s = 0) => new Date(2025, 11, d, h, m, s).getTime();
    expect(between(at(29), at(30))).toBe("Mon 29 Dec");
    expect(between(at(20), at(22))).toBe("20 Dec – 21 Dec");
    expect(between(at(29, 18), at(30))).toBe("29 Dec 18:00 – 00:00");
    expect(between(at(29, 13, 14, 5), at(30))).toBe("29 Dec 13:14 – 00:00");
    expect(between(at(29, 13, 14, 2), at(29, 13, 14, 4))).toBe("29 Dec 13:14:02 – 13:14:04");
  });
});
describe("sums over time", () => {
  it("counts what lies over each other once", () => { expect(together([[0, 10], [5, 15], [20, 25]])).toEqual({ union: 20, sum: 25, most: 2 }); });
  it("finds places and middles", () => { expect(lowerBound([{ t: 1 }, { t: 3 }, { t: 5 }], 3)).toBe(1); expect(median([3, null, 1, 2])).toBe(2); });
});
describe("what the server tells", () => {
  it("reads the metrics", () => { expect(parseMetrics("# HELP x\nllamacpp:tokens_predicted_total 12\nllamacpp:kept_per_pos_total{position=\"2\"} 5\n")).toEqual({ "llamacpp:tokens_predicted_total": 12, "llamacpp:kept_per_pos_total#2": 5 }); });
  it("finds the options in a start file", () => { const o = readOptions('@echo off\r\nllama-server.exe ^\r\n  -m "C:\\llm\\model.gguf" ^\r\n  -c 409600 -np 4 --metrics\r\n'); expect(o && Object.values(o).join(" ")).toContain("409600"); });
  it("reads the example that comes with the project, but not its key", () => {
    const o = readOptions(readFileSync(new URL("../examples/start-server.bat", import.meta.url), "utf8"))!;
    expect(o).toMatchObject({ "ctx-size": "131072", parallel: "4", "kv-unified": "on", "cache-ram": "8192", "hf-repo": "unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS" });
    expect(JSON.stringify(o)).not.toMatch(/change-me|log/);
  });
  it.each(["--api-key s3cr3t", "--api_key s3cr3t", "--api-key -s3cr3t", '--api-key "-s3 cr3t"', "--hf_token s3cr3t", "-hft s3cr3t"])("keeps a key to itself, however it is written: %s", (way) => {
    expect(readOptions(`llama-server -c 1000 ${way} --metrics --flash_attn on -np 4`)).toEqual({ "ctx-size": "1000", "flash-attn": "on", parallel: "4" });
  });
  it("has an example that Windows can read: every line ends as it does there", () => { expect(readFileSync(new URL("../examples/start-server.bat", import.meta.url), "utf8").split("\n").slice(0, -1).filter((line) => !line.endsWith("\r"))).toEqual([]); });
});
describe("readings in columns", () => {
  const t = new Table(1, 8);
  for (let i = 0; i < 10_000; i++) t.push(i * 100, [i === 5000 ? 900 : 100 + (i % 2)]);
  it("keeps the peaks when it thins out", () => {
    const p = decimate(t, 0, 0, 1_000_000, 200, 5000, new Points());
    let most = 0;
    for (let i = 0; i < p.n; i++) most = Math.max(most, p.v[i]!);
    expect(p.n).toBeLessThan(1000);
    expect(most).toBe(900);
  });
  it("sums them up", () => { const s = summary(t, 0, 0, 1_000_000, 5000)!; expect(s.hi).toBe(900); expect(s.lo).toBe(100); expect(s.avg).toBeGreaterThan(100); expect(s.avg).toBeLessThan(101); });
});
describe("the value under the pointer", () => {
  const c = { t: [0, 10, 20, 30], v: [1, 3, NaN, 5] };
  it("lies between two readings", () => { expect(valueAt(c, 5)).toBe(2); });
  it("is nothing where the line has a gap", () => { expect(valueAt(c, 20)).toBe(null); expect(valueAt(c, 12, 5)).toBe(3); });
});
