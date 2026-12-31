import { describe, expect, it } from "vitest";
import { blocks, settledUntil, type Block } from "../src/ui/markdown.ts";
const of = (text: string): Block[] => blocks(text.split("\n")), text = (t: string): Block => ({ is: "text", text: t });
describe("blocks", () => {
  it("tells paragraphs apart", () => { expect(of("one\ntwo\n\nthree")).toEqual([text("one\ntwo"), text("three")]); expect(of("")).toEqual([]); });
  it("keeps the # of a name in a title, and drops the closing ones", () => {
    expect(of("## Example in C#")).toEqual([{ is: "title", level: 2, text: "Example in C#" }]);
    expect(of("### C# and F#")).toEqual([{ is: "title", level: 3, text: "C# and F#" }]);
    expect(of("## Closed ##")).toEqual([{ is: "title", level: 2, text: "Closed" }]);
    expect(of("#hashtag")).toEqual([text("#hashtag")]);
    expect(of("####### seven")).toEqual([text("####### seven")]);
  });
  it("leaves code as it is", () => {
    expect(of("```ts\nconst a = 1;\n\n  # no title\n- no item\n```\nafter")).toEqual([{ is: "code", lang: "ts", text: "const a = 1;\n\n  # no title\n- no item" }, text("after")]);
    expect(of("````md\n```\ninside\n```\n````")).toEqual([{ is: "code", lang: "md", text: "```\ninside\n```" }]);
    expect(of("```\nnot closed yet")).toEqual([{ is: "code", lang: "", text: "not closed yet" }]);
  });
  it("knows a line across from an item", () => {
    expect(of("---")).toEqual([{ is: "break" }]); expect(of("* * *")).toEqual([{ is: "break" }]);
    expect(of("- a")).toEqual([{ is: "list", from: null, items: [[text("a")]] }]); expect(of("-a")).toEqual([text("-a")]);
    expect(of("**bold** words")).toEqual([text("**bold** words")]);
  });
  it("puts a list into the item it belongs to", () => {
    expect(of("1. one\n   - deep\n   - deeper\n2. two")).toEqual([{ is: "list", from: 1, items: [[text("one"), { is: "list", from: null, items: [[text("deep")], [text("deeper")]] }], [text("two")]] }]);
    expect(of("- a\n  - b\n    - c\n- d")).toEqual([{ is: "list", from: null, items: [[text("a"), { is: "list", from: null, items: [[text("b"), { is: "list", from: null, items: [[text("c")]] }]] }], [text("d")]] }]);
  });
  it("lets an item have more than one line, and code", () => {
    expect(of("- one\nstill one\n- two")).toEqual([{ is: "list", from: null, items: [[text("one\nstill one")], [text("two")]] }]);
    expect(of("3. run\n\n   ```sh\n   ls -l\n     x\n   ```\n\n4. done\n\nend")).toEqual([{ is: "list", from: 3, items: [[text("run"), { is: "code", lang: "sh", text: "ls -l\n  x" }], [text("done")]] }, text("end")]);
  });
  it("ends a list where numbers follow points", () => { expect(of("- a\n1. b").map((b) => b.is)).toEqual(["list", "list"]); });
  it("reads a table, also right after a sentence", () => {
    expect(of("See:\n| a | b \\| c |\n|:-:|--:|\n| 1 | 2 |\n| 3 |\nend")).toEqual([text("See:"), { is: "table", side: ["center", "right"], rows: [["a", "b | c"], ["1", "2"], ["3"]] }, text("end")]);
    expect(of("a | b\n---")).toEqual([text("a | b"), { is: "break" }]);
  });
  it("reads what is quoted", () => { expect(of("> # T\n> - x\n\nend")).toEqual([{ is: "quote", own: [{ is: "title", level: 1, text: "T" }, { is: "list", from: null, items: [[text("x")]] }] }, text("end")]); });
});
describe("a model that repeats one sign without end", () => {
  it.each([">", "> ", "1. ", "+ "])("'%s'", (sign) => { expect(JSON.stringify(blocks([sign.repeat(6000) + "end"]))).toContain("end"); });
});
describe("settledUntil", () => {
  it("ends after the last finished paragraph", () => { expect(settledUntil("one\n\ntwo", 0)).toBe(5); expect(settledUntil("one", 0)).toBe(0); });
  it("does not end inside a code block", () => { expect(settledUntil("a\n\n```\nx\n\ny\n", 0)).toBe(3); expect(settledUntil("a\n\n```\nx\n\ny\n```\n\nb", 0)).toBe(17); });
  it("waits for the next item of a list", () => { expect(settledUntil("- a\n\n- b\n\nc", 0)).toBe(10); });
});
