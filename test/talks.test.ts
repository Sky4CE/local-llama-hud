import { beforeEach, describe, expect, it } from "vitest";
import type { Row } from "../src/engine/types.ts";
import { cached, engine, EVENING, JOBS } from "./morning.ts";

/* Whose is every request? The server does not say it, so it is worked out from the sizes of the prompts. */
/** Sure without any rule: a request goes on from the text of which it has exactly all in the cache. */
function chains(): Map<number, number> {
  const of = new Map<number, number>();
  for (const j of [...JOBS].sort((a, b) => a.at - b.at)) {
    const before = cached(j) > 8 ? JOBS.filter((q) => q !== j && q.done <= j.at + 300 && of.has(q.task) && (Math.abs(q.ctx - cached(j)) <= 1 || Math.abs(q.ctx - Math.max(0, q.gen - 1) - 4 - cached(j)) <= 1)).sort((a, b) => b.done - a.done)[0] : undefined;
    of.set(j.task, before ? of.get(before.task)! : j.task);
  }
  return of;
}

describe.each([["when the page is opened", false], ["while it is open", true]])("whose requests they are, %s", (_name, live) => {
  let e: Awaited<ReturnType<typeof engine>>;
  beforeEach(async () => { e = await engine(live); });

  it("counts every request once", () => { expect(e.rows.length).toBe(145); expect(e.rows.reduce((a, x) => a + x.gen, 0)).toBe(JOBS.reduce((a, j) => a + j.gen, 0)); });
  it("finds the three chats and the team of the second", () => {
    const [last, team, first] = e.tasks.tasks;
    expect(e.tasks.tasks.length).toBe(3);
    expect([first!.n, first!.agents, last!.n, last!.agents]).toEqual([9, 0, 22, 0]);
    expect(team!.n).toBe(110);
    expect(team!.agents).toBe(3);
    expect(team!.team.map((v) => v.who.name.replace(/\d+$/, "n") + " " + v.n).sort()).toEqual(["Agent n 28", "Agent n 31", "Agent n 36", "Main 9", "Summary 6"]);
    expect(e.tasks.short!.n).toBe(4);
  });
  it("never cuts a conversation that goes on from its own text", () => {
    const of = chains(), owners = new Map<number, Set<unknown>>();
    for (const x of e.rows) { const c = of.get(x.task!)!, s = owners.get(c); if (s) s.add(x.conv); else owners.set(c, new Set([x.conv])); }
    for (const [c, s] of owners) expect([c, s.size]).toEqual([c, 1]);
  });
});

describe("an evening with three agents that are summed up again and again", () => {
  /** Whose the page says they are, by whose they were: `of` = the conversation that a summary belongs to. */
  async function told(rows: Row[]): Promise<Map<string, string>> {
    const { stats } = await import("../src/engine/stats.ts"), who = new Map(EVENING.map((j) => [j.task, j.who])), found = new Map<string, Set<string>>();
    for (const x of rows) { const w = who.get(x.task!); if (!w || w === "t") continue; const v = stats.tasks.find((q) => q.id === x.conv); found.set(w, (found.get(w) ?? new Set()).add(x.sum ? "summary of " + v?.of : String(x.conv))); }
    return new Map([...found].map(([w, s]) => [w, [...s].join(" and ")]));
  }
  function right(t: Map<string, string>): void {
    const people = ["M", "A1", "A2", "A3"];
    /* each of them is one conversation, and no two are the same */
    for (const w of people) expect([w, t.get(w)]).toEqual([w, expect.stringMatching(/^\d+$/)]);
    expect(new Set(people.map((w) => t.get(w))).size).toBe(4);
    for (const n of [1, 2, 3]) expect([n, t.get("S" + n)]).toEqual([n, "summary of " + t.get("A" + n)]);
  }
  /* before it the whole morning: among its texts are some that are just as long. The chat comes back after 27 minutes, when its own text is long gone from the cache */
  it.each([["opened after it", false], ["open all the time", true]])("knows whose every request was: %s", async (_how, live) => { right(await told((await engine(live, [...JOBS, ...EVENING])).rows)); });
  it("tells why a text was read again, and does not blame it on the cache when the client had made a summary", async () => {
    const e = await engine(false, [...JOBS, ...EVENING]), who = new Map(EVENING.map((j) => [j.task, j.who])), large = e.rows.filter((x) => who.has(x.task!) && x.lost && x.lost.tok > 10_000).map((x) => [x.task, who.get(x.task!), x.lost!.why]);
    /* the chat came back with another beginning after hours; twice an agent had to wait too long, once its instructions were changed; and the chat after its agents */
    expect(large).toEqual([[302628, "M", "point"], [501715, "M", "point"], [524519, "A1", "gone"], [533933, "A1", "gone"], [550492, "A3", "changed"], [631393, "M", "gone"]]);
  });
  it("sorts anew what an earlier version has stored, also when the log is gone", async () => {
    const e = await engine(false, [...JOBS, ...EVENING]), { stats } = await import("../src/engine/stats.ts"), { GROUPED, regroup } = await import("../src/engine/talks.ts"), who = new Map(EVENING.map((j) => [j.task, j.who])), of = (w: string) => e.rows.find((x) => who.get(x.task!) === w)!.conv!;
    /* its mistakes: one agent went on in the first chat of the morning, summaries were chats, and the chat came back as an agent */
    const first = stats.tasks[0]!.id, a3 = of("A3");
    const morning = new Map(e.rows.filter((x) => !who.has(x.task!)).map((x) => [x, x.conv]));
    let n = 0;
    for (const x of e.rows) {
      const w = who.get(x.task!);
      if (w === "A1" && ++n > 3) { x.conv = first; delete x.boss; }
      if (w === "S2") { x.conv = first; delete x.sum; }
      if (w === "M" && x.t > e.rows.findLast((q) => who.get(q.task!) === "A3")!.t) x.conv = a3;
    }
    stats.chained = GROUPED - 1;
    regroup(new Map(), () => null, () => {});
    right(await told(e.rows));
    /* what was right stays as it was */
    const now = new Map<unknown, Set<unknown>>();
    for (const [x, id] of morning) now.set(id, (now.get(id) ?? new Set()).add(x.conv));
    expect([...now.values()].every((s) => s.size === 1)).toBe(true);
    expect(new Set([...now.values()].flatMap((s) => [...s])).size).toBe(now.size);
  });
});
