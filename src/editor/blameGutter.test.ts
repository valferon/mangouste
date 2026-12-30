import { ChangeSet, RangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { GutterMarker } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { textEdits } from "../lib/externalEdit";
import { carryNames } from "./blameGutter";

class Name extends GutterMarker {
  constructor(readonly text: string) {
    super();
  }
}

const text = (value: string) => Text.of(value.split("\n"));

/** Each line of the result with the name beside it, every line named after itself to begin with. */
function after(before: string, changes: ChangeSpec): string[] {
  const doc = text(before);
  const names = RangeSet.of(
    Array.from({ length: doc.lines }, (_, i) => new Name(doc.line(i + 1).text).range(doc.line(i + 1).from)),
  );
  const edit = ChangeSet.of(changes, doc.length);
  const next = edit.apply(doc);
  const carried = carryNames(names, doc, edit, next);
  return Array.from({ length: next.lines }, (_, i) => {
    const line = next.line(i + 1);
    const found: string[] = [];
    carried.between(line.from, line.to, (at, _to, name) => {
      if (at === line.from) found.push(name.text);
    });
    return `${line.text}:${found.join("+")}`;
  });
}

describe("carryNames", () => {
  it("moves names down past lines put in above them, which have none", () => {
    expect(after("a\nb", { from: 0, insert: "x\ny\n" })).toEqual(["x:", "y:", "a:a", "b:b"]);
    expect(after("a\nb", { from: 2, insert: "x\n" })).toEqual(["a:a", "x:", "b:b"]);
    expect(after("a\nb", { from: 1, insert: "\nx" })).toEqual(["a:a", "x:", "b:b"]);
  });

  it("keeps a line's name through typing at its start, its end and all of it", () => {
    expect(after("a\nb", { from: 2, insert: "x" })).toEqual(["a:a", "xb:b"]);
    expect(after("a\nb", { from: 3, insert: "x" })).toEqual(["a:a", "bx:b"]);
    expect(after("a\nb", { from: 2, to: 3, insert: "x" })).toEqual(["a:a", "x:b"]);
  });

  it("takes a line's name away with the line", () => {
    expect(after("a\nb\nc", { from: 2, to: 4 })).toEqual(["a:a", "c:c"]);
    expect(after("a\nb\nc", { from: 1, to: 3 })).toEqual(["a:a", "c:c"]);
    expect(after("a\nb\nc", { from: 3, to: 5 })).toEqual(["a:a", "b:b"]);
  });

  it("gives two lines made one the name of the first", () => {
    expect(after("a\nb\nc", { from: 1, to: 2 })).toEqual(["ab:a", "c:c"]);
  });

  it("names the lines blame counted when the buffer has others by then", () => {
    const saved = "a\nb\nc\nd";
    const buffer = "new\na\nb!\nd";
    expect(after(saved, textEdits(saved, buffer))).toEqual(["new:", "a:a", "b!:b", "d:d"]);
  });
});
