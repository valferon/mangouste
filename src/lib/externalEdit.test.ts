import { describe, expect, it } from "vitest";
import { textEdits, type TextEdit } from "./externalEdit";

/** Applies edits given in `before`'s coordinates, the way an editor does. */
function apply(before: string, edits: TextEdit[]): string {
  let at = 0;
  let out = "";
  for (const { from, to, insert } of edits) {
    out += before.slice(at, from) + insert;
    at = to;
  }
  return out + before.slice(at);
}

describe("textEdits", () => {
  it("is empty when nothing changed", () => {
    expect(textEdits("a\nb\n", "a\nb\n")).toEqual([]);
  });

  it.each([
    ["an insertion", "one\ntwo\n", "one\nand a half\ntwo\n"],
    ["a deletion", "one\ntwo\nthree\n", "one\nthree\n"],
    ["edits far apart", "a = 1\nb = 2\nc = 3\nd = 4\n", "a = 9\nb = 2\nc = 3\nd = 8\n"],
    ["emptying the file", "text", ""],
    ["filling an empty file", "", "text"],
    ["astral characters", "x 😀 y", "x 😁 y"],
    ["the last lines going", "a\nb\nc", "a"],
    ["new last lines", "a", "a\nb\nc"],
    ["a last line break going", "a\n", "a"],
    ["a new last line break", "a", "a\n"],
    ["only line breaks", "\n\n\n", "\n"],
  ])("reproduces the new text after %s", (_, before, after) => {
    expect(apply(before, textEdits(before, after))).toBe(after);
  });

  it("leaves the lines between two edits out of either", () => {
    const before = "a = 1\nkeep this line exactly\nb = 2\n";
    const after = "a = 9\nkeep this line exactly\nb = 8\n";
    const kept = before.indexOf("keep this line exactly");
    for (const { from, to } of textEdits(before, after)) {
      expect(to <= kept || from >= kept + "keep this line exactly".length).toBe(true);
    }
  });

  it("answers for a large reformat without stalling", () => {
    const before = Array.from({ length: 6000 }, (_, i) => `  key${i}: ${i},`).join("\n");
    const after = before.replace(/^ {2}/gm, "    ");
    const started = performance.now();
    expect(apply(before, textEdits(before, after))).toBe(after);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("leaves alone what is between scattered edits in a long file", () => {
    // Compared by character, forty edits over 170 KB came back as one that
    // replaced nearly all of it, with the caret, the folds and the blame.
    const lines = Array.from({ length: 4000 }, (_, i) => `  const value${i} = compute(${i}, "row");`);
    const before = lines.join("\n");
    const after = lines.map((line, i) => (i % 100 === 50 ? line.replace("compute", "derive") : line)).join("\n");
    const edits = textEdits(before, after);
    expect(apply(before, edits)).toBe(after);
    expect(edits.reduce((sum, { from, to }) => sum + to - from, 0)).toBeLessThan(40 * 10);
  });

  it("gets there from any text to any other", () => {
    let state = 5;
    const random = (below: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return Math.floor((state / 2147483648) * below);
    };
    const some = () => Array.from({ length: random(9) }, () => "ab\n\n "[random(6)]).join("");
    for (let round = 0; round < 3000; round += 1) {
      const [before, after] = [some(), some()];
      const edits = textEdits(before, after);
      expect(apply(before, edits)).toBe(after);
      edits.forEach((edit, index) => {
        expect(edit.from).toBeGreaterThanOrEqual(index === 0 ? 0 : edits[index - 1].to);
        expect(edit.to).toBeLessThanOrEqual(before.length);
      });
    }
  });
});
