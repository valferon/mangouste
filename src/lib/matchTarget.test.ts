import { describe, expect, it } from "vitest";
import { asFieldText, locateMatch } from "./matchTarget";

describe("locateMatch", () => {
  const text = "alpha\n    Feature(\"AI\", True),\nomega";

  it("selects the match itself, not the rest of the line", () => {
    const span = locateMatch(text, { line: 2, column: 14, endColumn: 16, text: "AI" });
    expect(text.slice(span.start, span.end)).toBe("AI");
  });

  it("finds the text on a nearby line when the buffer has moved on from disk", () => {
    // Disk said line 3; the draft has one line fewer above it.
    const draft = "    Feature(\n    Feature(\"AI\", True),\n    (\"AI\", True),";
    const span = locateMatch(draft, { line: 3, column: 14, endColumn: 16, text: "AI" });
    expect(span.start).toBe(draft.lastIndexOf("AI"));

    const near = locateMatch(draft, { line: 2, column: 1, endColumn: 3, text: "AI" });
    expect(near.start).toBe(draft.indexOf("AI"));
  });

  it("falls back to the position when the text is gone", () => {
    const span = locateMatch(text, { line: 2, column: 5, endColumn: 12, text: "missing" });
    expect(text.slice(span.start, span.end)).toBe("Feature");
  });

  it("trusts the position when the snippet was cut short", () => {
    const span = locateMatch(text, { line: 1, column: 2, endColumn: 4, text: null });
    expect(text.slice(span.start, span.end)).toBe("lp");
  });

  it("clamps a line past the end, and a column past the line", () => {
    const span = locateMatch(text, { line: 99, column: 50, endColumn: 60, text: null });
    expect(span).toEqual({ start: text.length, end: text.length });
  });

  it("counts columns in characters, not UTF-16 units", () => {
    const astral = "😀 x";
    const span = locateMatch(astral, { line: 1, column: 3, endColumn: 4, text: "x" });
    expect(astral.slice(span.start, span.end)).toBe("x");
  });

  it("ignores a CRLF's carriage return", () => {
    const crlf = "ab\r\ncd";
    const span = locateMatch(crlf, { line: 1, column: 1, endColumn: 9, text: null });
    expect(crlf.slice(span.start, span.end)).toBe("ab");
  });
});

describe("asFieldText", () => {
  it("turns every line break into the \\n a textarea holds", () => {
    expect(asFieldText("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });
});
