import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { guidesFor, indentColumns } from "./indentGuides";

const doc = (text: string) => Text.of(text.split("\n"));

describe("indentColumns", () => {
  it("counts spaces, and tabs to the next stop", () => {
    expect(indentColumns("    x", 4)).toBe(4);
    expect(indentColumns("\tx", 4)).toBe(4);
    expect(indentColumns("  \tx", 4)).toBe(4);
  });

  it("says nothing about a blank line", () => {
    expect(indentColumns("", 2)).toBeNull();
    expect(indentColumns("   ", 2)).toBeNull();
  });
});

describe("guidesFor", () => {
  const code = doc("a {\n  b {\n    c\n\n    d\n  }\n\n}\n");

  it("draws one per level, the outermost at the edge", () => {
    expect(guidesFor(code, 1, 2, 2)).toBe(0);
    expect(guidesFor(code, 2, 2, 2)).toBe(1);
    expect(guidesFor(code, 3, 2, 2)).toBe(2);
  });

  it("runs through a gap inside a block", () => {
    expect(guidesFor(code, 4, 2, 2)).toBe(2);
  });

  it("stops at the gap after a block", () => {
    expect(guidesFor(code, 7, 2, 2)).toBe(0);
  });
});
