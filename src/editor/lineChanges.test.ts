import { ChangeSet, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { LineChange } from "../lib/lineDiff";
import { changesBetween, replaceLines, updateChanges } from "./lineChanges";

const text = (value: string) => Text.of(value.split("\n"));

/** Whether everything outside `changes` really is the same on both sides. */
function holds(base: Text, doc: Text, changes: readonly LineChange[]): boolean {
  const kept = (side: Text, from: "fromA" | "fromB", to: "toA" | "toB") => {
    const out: string[] = [];
    let at = 0;
    for (const change of changes) {
      for (let line = at; line < change[from]; line += 1) out.push(side.line(line + 1).text);
      out.push("|");
      at = change[to];
    }
    for (let line = at; line < side.lines; line += 1) out.push(side.line(line + 1).text);
    return out.join("\n");
  };
  return kept(base, "fromA", "toA") === kept(doc, "fromB", "toB");
}

function randoms(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * below);
  };
}

describe("updateChanges", () => {
  it("moves the changes below an edit by the lines it added", () => {
    const base = text(Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n"));
    const before = base.replace(base.line(31).from, base.line(31).to, text("edited"));
    const edit = ChangeSet.of({ from: 0, insert: "new\nlines\n" }, before.length);
    const after = edit.apply(before);
    expect(updateChanges(changesBetween(base, before), base, before, after, edit)).toEqual([
      { fromA: 0, toA: 0, fromB: 0, toB: 2 },
      { fromA: 30, toA: 31, fromB: 32, toB: 33 },
    ]);
  });

  it("drops a change that was typed back to what it was", () => {
    const base = text("a\nb\nc");
    const before = text("a\nX\nc");
    const edit = ChangeSet.of({ from: 2, to: 3, insert: "b" }, before.length);
    expect(updateChanges(changesBetween(base, before), base, before, edit.apply(before), edit)).toEqual([]);
  });

  it("stays true to both texts through any run of edits", () => {
    const random = randoms(11);
    const words = ["", "}", "a", "b", "return"];
    for (let round = 0; round < 60; round += 1) {
      const base = text(Array.from({ length: 1 + random(40) }, () => words[random(5)]).join("\n"));
      let doc = base;
      let changes: LineChange[] = [];
      for (let step = 0; step < 25; step += 1) {
        // Two places at a time now and then, as with two carets.
        const places = random(4) === 0 ? 2 : 1;
        const size = Math.floor(doc.length / places);
        const specs = Array.from({ length: places }, (_, index) => {
          const from = index * size + random(size + 1);
          const to = Math.min((index + 1) * size, from + random(12));
          return { from, to, insert: Array.from({ length: random(3) }, () => words[random(5)]).join("\n") };
        });
        const edit = ChangeSet.of(specs, doc.length);
        const next = edit.apply(doc);
        changes = updateChanges(changes, base, doc, next, edit);
        doc = next;
        expect(holds(base, doc, changes)).toBe(true);
      }
      // And putting each one back, last first, is the way to where it began.
      for (const change of [...changes].reverse()) {
        const old =
          change.fromA === change.toA
            ? null
            : base.sliceString(base.line(change.fromA + 1).from, base.line(change.toA).to);
        doc = ChangeSet.of(replaceLines(doc, change.fromB, change.toB, old), doc.length).apply(doc);
      }
      expect(doc.toString()).toBe(base.toString());
    }
  });
});
