import { describe, expect, it } from "vitest";

import {
  FIND_CAP,
  asFieldText,
  findAll,
  linePitch,
  linePosition,
  locateMatch,
  nearestFrom,
  revealOffset,
} from "./findInFile";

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

describe("findAll", () => {
  const plain = { caseSensitive: false, regex: false };

  it("finds every literal match, ignoring case by default", () => {
    const result = findAll("Ab ab AB", "ab", plain);
    expect(result.spans.map((s) => s.start)).toEqual([0, 3, 6]);
  });

  it("respects case when asked", () => {
    const result = findAll("Ab ab AB", "ab", { ...plain, caseSensitive: true });
    expect(result.spans).toEqual([{ start: 3, end: 5 }]);
  });

  it("treats regex characters literally unless regex is on", () => {
    expect(findAll("a.c abc", "a.c", plain).spans).toHaveLength(1);
    expect(findAll("a.c abc", "a.c", { ...plain, regex: true }).spans).toHaveLength(2);
  });

  it("reports a bad regex instead of throwing", () => {
    const result = findAll("text", "(", { ...plain, regex: true });
    expect(result.error).not.toBeNull();
    expect(result.spans).toEqual([]);
  });

  it("anchors ^ and $ to lines, as the repo search does", () => {
    const text = "foo\nbar foo\nfoo";
    const result = findAll(text, "^foo$", { ...plain, regex: true });
    expect(result.spans.map((s) => s.start)).toEqual([0, 12]);
  });

  it("accepts escaped punctuation that unicode mode refuses", () => {
    const result = findAll('say "hi"', '\\"hi\\"', { ...plain, regex: true });
    expect(result.error).toBeNull();
    expect(result.spans).toEqual([{ start: 4, end: 8 }]);
  });

  it("skips empty matches", () => {
    expect(findAll("bbb", "a*", { ...plain, regex: true }).spans).toEqual([]);
  });

  it("stops at the cap", () => {
    const result = findAll("x".repeat(FIND_CAP + 5), "x", plain);
    expect(result.spans).toHaveLength(FIND_CAP);
    expect(result.capped).toBe(true);
  });

  it("finds nothing for an empty query", () => {
    expect(findAll("text", "", plain).spans).toEqual([]);
  });
});

describe("asFieldText", () => {
  it("turns every line break into the \\n a textarea holds", () => {
    expect(asFieldText("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });
});

describe("nearestFrom", () => {
  const spans = [
    { start: 2, end: 3 },
    { start: 10, end: 11 },
  ];

  it("picks the first match at or after the caret", () => {
    expect(nearestFrom(spans, 0)).toBe(0);
    expect(nearestFrom(spans, 5)).toBe(1);
    expect(nearestFrom(spans, 10)).toBe(1);
  });

  it("wraps to the first when the caret is past the last", () => {
    expect(nearestFrom(spans, 50)).toBe(0);
  });

  it("is -1 with nothing to land on", () => {
    expect(nearestFrom([], 0)).toBe(-1);
  });
});

describe("linePosition", () => {
  const text = "one\ntwo\n\nfour";

  it("names the line an offset is on and where that line starts", () => {
    expect(linePosition(text, 5)).toEqual({ line: 1, lineStart: 4, lineCount: 4 });
    expect(linePosition(text, text.length)).toEqual({ line: 3, lineStart: 9, lineCount: 4 });
  });

  it("keeps a line break on the line it ends", () => {
    expect(linePosition(text, 3)).toEqual({ line: 0, lineStart: 0, lineCount: 4 });
    expect(linePosition(text, 8)).toEqual({ line: 2, lineStart: 8, lineCount: 4 });
  });

  it("counts the empty line a trailing newline opens, as a textarea shows it", () => {
    expect(linePosition("a\n", 2)).toEqual({ line: 1, lineStart: 2, lineCount: 2 });
  });

  it("starts the first line at 0 even when the text opens with a newline", () => {
    expect(linePosition("\nab", 0)).toEqual({ line: 0, lineStart: 0, lineCount: 2 });
  });
});

describe("linePitch", () => {
  // Measured in WebKitGTK 2.52 on a 1721-line buffer with 10px of padding
  // above and below: the same 18px line at a webview zoom of 1 and of 1.1.
  const lines = 1721;
  const atZoom1 = { scrollHeight: 30998, clientHeight: 536 };
  const atZoom110 = { scrollHeight: 29747, clientHeight: 482 };

  it("is the declared height when the engine laid it out as asked", () => {
    expect(linePitch(atZoom1, 20, lines, 18)).toBe(18);
  });

  it("is what the lines came to when the engine snapped them to device pixels", () => {
    // 18px at 1.1 is 19.8 device pixels, laid out as 19.
    expect(linePitch(atZoom110, 20, lines, 18)).toBeCloseTo(19 / 1.1, 2);
  });

  it("puts a line far down the file where it really is", () => {
    const pitch = linePitch(atZoom110, 20, lines, 18);
    const lineTop = 10 + 1078 * pitch;
    // Where line 1079 sat in that buffer, to the pixel; 18px a line said 19414.
    expect(Math.round(lineTop)).toBe(18630);
  });

  it("falls back to the declared height in a field its text does not fill", () => {
    // `scrollHeight` is then the field's own height, not the three lines'.
    expect(linePitch({ scrollHeight: 536, clientHeight: 536 }, 20, 3, 18)).toBe(18);
  });
});

describe("revealOffset", () => {
  it("stays put when the span already shows", () => {
    expect(revealOffset(120, 138, 100, 300)).toBe(100);
    expect(revealOffset(100, 118, 100, 300)).toBe(100);
    expect(revealOffset(382, 400, 100, 300)).toBe(100);
  });

  it("puts a span that is off either edge a third of the way in", () => {
    expect(revealOffset(900, 918, 100, 300)).toBe(800);
    expect(revealOffset(390, 408, 100, 300)).toBe(290);
    expect(revealOffset(450, 468, 1000, 300)).toBe(350);
  });

  it("moves a span that shows too, when told to", () => {
    expect(revealOffset(120, 138, 100, 300, true)).toBe(20);
  });

  it("never asks for a scroll before the start", () => {
    expect(revealOffset(40, 58, 500, 300)).toBe(0);
  });
});
