import { EditorState, Text, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  changeMarks,
  changesOf,
  chunkAt,
  kindOf,
  nextChange,
  previousChange,
  revertOpen,
  showChangesFrom,
} from "./changeMarks";
import { changesBetween } from "./lineChanges";

const text = (value: string) => Text.of(value.split("\n"));

/** What the gutter draws, one letter a line, for a before and an after. */
function gutterOf(before: string, after: string): string {
  const doc = text(after);
  const chunks = changesBetween(text(before), doc);
  let out = "";
  for (let line = 0; line < doc.lines; line += 1) {
    const at = chunkAt(chunks, line, doc.lines);
    out += at < 0 ? "." : kindOf(chunks[at])[0];
  }
  return out;
}

/** As much of a view as these commands use: a state, and a way to change it. */
function viewOf(doc: string, base: string): EditorView {
  const view = {
    state: EditorState.create({ doc, extensions: [changeMarks] }),
    dispatch(spec: TransactionSpec) {
      view.state = view.state.update(spec).state;
    },
    focus: () => {},
  };
  const shown = view as unknown as EditorView;
  showChangesFrom(shown, base);
  return shown;
}

describe("the change gutter", () => {
  it("marks nothing on an unchanged file", () => {
    expect(gutterOf("a\nb\nc", "a\nb\nc")).toBe("...");
  });

  it("marks inserted lines and no others", () => {
    expect(gutterOf("a\nd", "a\nb\nc\nd")).toBe(".aa.");
  });

  it("marks an edited line", () => {
    expect(gutterOf("one\ntwo\nthree", "one\n2\nthree")).toBe(".e.");
  });

  it("marks a removal on the line that closed over it", () => {
    expect(gutterOf("a\nb\nc\nd", "a\nd")).toBe(".r");
  });

  it("keeps changes far apart separate", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 2\n", "line two\n").replace("line 17\n", "line 17\nnew\n");
    expect(gutterOf(before, after)).toBe("..e...............a..");
  });

  it("marks the end going on the line that is last now", () => {
    expect(gutterOf("a\nb\nc", "a\nb")).toBe(".r");
  });

  it("marks only what changed in a long file", () => {
    // Compared by character this was one mark from the first edit to the last.
    const before = Array.from({ length: 4000 }, (_, i) => `  const value${i} = compute(${i});`);
    const after = before.map((line, i) => (i % 100 === 50 ? line.replace("compute", "derive") : line));
    const marks = gutterOf(before.join("\n"), after.join("\n"));
    expect([...marks].filter((mark) => mark === "e")).toHaveLength(40);
  });
});

describe("reverting a change", () => {
  const base = Array.from({ length: 12 }, (_, i) => `l${i + 1}`).join("\n") + "\n";

  it("puts back the second one after the first has moved it", () => {
    const view = viewOf(`N1\nN2\nN3\n${base.replace("l10", "EDITED")}`, base);
    nextChange(view);
    revertOpen(view);
    expect(changesOf(view.state)).toHaveLength(1);
    nextChange(view);
    revertOpen(view);
    expect(view.state.doc.toString()).toBe(base);
    expect(changesOf(view.state)).toEqual([]);
  });

  it.each([
    ["lines gone from the end", "a\nb\nc", "a"],
    ["lines new at the end", "a", "a\nb\nc"],
    ["a line break gone from the end", "a\nb\n", "a\nb"],
    ["a line break new at the end", "a\nb", "a\nb\n"],
    ["a blank line gone", "a\n\nb", "a\nb"],
    ["everything gone", "a\nb", ""],
    ["everything new", "", "a\nb"],
    ["an edit on the last line", "a\nb", "a\nc"],
  ])("leaves the old text after %s", (_, before, after) => {
    const view = viewOf(after, before);
    for (let left = changesOf(view.state).length; left > 0; left -= 1) {
      previousChange(view);
      revertOpen(view);
    }
    expect(view.state.doc.toString()).toBe(before);
  });
});
