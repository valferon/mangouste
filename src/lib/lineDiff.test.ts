import { describe, expect, it } from "vitest";
import { lineDiff, type LineChange } from "./lineDiff";

const lines = (value: string) => value.split("\n");

/** What `changes` make of `before`, taking the new lines from `after`. */
function applyLines(before: string[], after: string[], changes: readonly LineChange[]): string[] {
  const out: string[] = [];
  let at = 0;
  for (const { fromA, toA, fromB, toB } of changes) {
    out.push(...before.slice(at, fromA), ...after.slice(fromB, toB));
    at = toA;
  }
  return [...out, ...before.slice(at)];
}

/** Repeatable noise, so a failure can be run again. */
function randoms(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe("lineDiff", () => {
  it("finds nothing between two equal texts", () => {
    expect(lineDiff(lines("a\nb"), lines("a\nb"))).toEqual([]);
  });

  it("names whole lines, by number", () => {
    expect(lineDiff(lines("a\nd"), lines("a\nb\nc\nd"))).toEqual([{ fromA: 1, toA: 1, fromB: 1, toB: 3 }]);
    expect(lineDiff(lines("a\nb\nc"), lines("a\nc"))).toEqual([{ fromA: 1, toA: 2, fromB: 1, toB: 1 }]);
    expect(lineDiff(lines("a\nb\nc"), lines("a\nB\nc"))).toEqual([{ fromA: 1, toA: 2, fromB: 1, toB: 2 }]);
  });

  it("does not take two lines that are both new to it for the same one", () => {
    // Lines on one side only share a code inside, and must never match.
    expect(lineDiff(lines("x\ny"), lines("p\nq"))).toEqual([{ fromA: 0, toA: 2, fromB: 0, toB: 2 }]);
  });

  it("always leaves the new text, and an unchanged line between two changes", () => {
    const random = randoms(7);
    for (let round = 0; round < 400; round += 1) {
      const pick = () => ["", "}", "a", "b", "c", "return"][Math.floor(random() * 6)];
      const before = Array.from({ length: 1 + Math.floor(random() * 14) }, pick);
      const after = before
        .filter(() => random() > 0.15)
        .flatMap((line) => (random() < 0.2 ? [pick(), line] : [random() < 0.1 ? pick() : line]));
      const changes = lineDiff(before, after);
      expect(applyLines(before, after, changes)).toEqual(after);
      changes.forEach((change, index) => {
        const next = changes[index + 1];
        if (next) expect(next.fromB).toBeGreaterThan(change.toB);
      });
    }
  });

  it("puts a block that moved in one place only", () => {
    const before = lines("a\nb\nc\nd\ne");
    const after = lines("d\ne\na\nb\nc");
    expect(applyLines(before, after, lineDiff(before, after))).toEqual(after);
  });

  it.each([
    ["one line in ten", 10],
    ["one line in four", 4],
    ["every other line", 2],
  ])("keeps the edits in a long file apart with %s changed", (_, every) => {
    const before = Array.from({ length: 9000 }, (_, i) => `  const value${i} = compute(${i});`);
    const after = before.map((line, i) => (i % every === 1 ? line.replace("compute", "derive") : line));
    const startedAt = performance.now();
    const changes = lineDiff(before, after);
    expect(performance.now() - startedAt).toBeLessThan(1000);
    expect(changes).toHaveLength(9000 / every);
    expect(changes.every(({ fromB, toB }) => toB - fromB === 1)).toBe(true);
  });

  it("answers in time for a file that was reindented throughout", () => {
    // Its blank lines and its closing braces are all the two sides share.
    const before = Array.from({ length: 9000 }, (_, i) => (i % 5 === 0 ? "" : i % 5 === 4 ? "}" : `  a${i}`));
    const after = before.map((line) => line.replace(/^ {2}/, "    "));
    const startedAt = performance.now();
    expect(applyLines(before, after, lineDiff(before, after))).toEqual(after);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});
