import { describe, expect, it } from "vitest";

import {
  clearEditorFacts,
  currentEditorFacts,
  describeCaret,
  describeIndent,
  detectEol,
  detectIndent,
  languageName,
  publishEditorFacts,
  subscribeEditorFacts,
  toDiskText,
  type EditorFacts,
} from "./editorFacts";
import { asFieldText } from "./matchTarget";

describe("detectEol", () => {
  it("reads the first line ending in the file", () => {
    expect(detectEol("a\nb")).toBe("LF");
    expect(detectEol("a\r\nb")).toBe("CRLF");
  });

  it("is LF when there is no line ending to read", () => {
    expect(detectEol("")).toBe("LF");
    expect(detectEol("one line")).toBe("LF");
  });

  it("takes the first when a file is mixed", () => {
    expect(detectEol("a\r\nb\nc")).toBe("CRLF");
    expect(detectEol("a\nb\r\nc")).toBe("LF");
  });
});

describe("toDiskText", () => {
  it("puts a CRLF file's line endings back", () => {
    const raw = "one\r\ntwo\r\n\r\nthree";
    expect(toDiskText(asFieldText(raw), detectEol(raw))).toBe(raw);
  });

  it("does not touch LF text", () => {
    const raw = "one\ntwo\n";
    expect(toDiskText(asFieldText(raw), detectEol(raw))).toBe(raw);
  });
});

describe("detectIndent", () => {
  it("reports tabs when a leading run has one", () => {
    expect(detectIndent("if x:\n\tpass\n")).toEqual({ kind: "tabs", size: 4 });
  });

  it("is not thrown by a block comment's continuation lines", () => {
    expect(detectIndent("/**\n * a\n * b\n * c\n */\nf() {\n    x;\n}\n")).toEqual({
      kind: "spaces",
      size: 4,
    });
    const css = "/* one\n   two */\n.a {\n    b: c;\n    d: e;\n}\n";
    expect(detectIndent(css)).toEqual({ kind: "spaces", size: 4 });
  });

  it("measures a nested line from the one around it", () => {
    expect(detectIndent("a\n    b\n        c\n            d\n")).toEqual({
      kind: "spaces",
      size: 4,
    });
  });

  it("takes the smallest indent, not the first one seen", () => {
    // The first indented line is six deep; the file indents by two.
    const text = "a\n      deep()\n  shallow()\n";
    expect(detectIndent(text)).toEqual({ kind: "spaces", size: 2 });
  });

  it("ignores a line that is only whitespace", () => {
    // A stray "   " line says nothing about how the code is indented.
    expect(detectIndent("a\n   \n    b\n")).toEqual({ kind: "spaces", size: 4 });
  });

  it("falls back to two spaces when nothing is indented", () => {
    expect(detectIndent("a\nb\n")).toEqual({ kind: "spaces", size: 2 });
    expect(detectIndent("")).toEqual({ kind: "spaces", size: 2 });
  });
});

describe("describeIndent", () => {
  it("labels them the way VSCode does", () => {
    expect(describeIndent({ kind: "spaces", size: 2 })).toBe("Spaces: 2");
    expect(describeIndent({ kind: "tabs", size: 4 })).toBe("Tab Size: 4");
  });
});

describe("languageName", () => {
  it("uses the display name where the id is not just uncapitalised", () => {
    expect(languageName("a.ts")).toBe("TypeScript");
    expect(languageName("a.md")).toBe("Markdown");
    expect(languageName("a.json")).toBe("JSON");
  });

  it("says Plain Text when nothing claims the file", () => {
    expect(languageName("LICENSE")).toBe("Plain Text");
  });
});

describe("describeCaret", () => {
  const at = { line: 12, column: 4, selected: 0, carets: 1 };

  it("gives the position, and what is selected", () => {
    expect(describeCaret(at)).toBe("Ln 12, Col 4");
    expect(describeCaret({ ...at, selected: 7 })).toBe("Ln 12, Col 4 (7 selected)");
  });

  it("counts carets once there are several", () => {
    expect(describeCaret({ ...at, carets: 3 })).toBe("3 selections");
    expect(describeCaret({ ...at, carets: 3, selected: 9 })).toBe("3 selections (9 selected)");
  });
});

const factsOf = (path: string): EditorFacts => ({
  path,
  line: 1,
  column: 2,
  eol: "LF",
  indent: { kind: "spaces", size: 2 },
  language: "TypeScript",
  selected: 0,
  carets: 1,
});

describe("the store", () => {
  it("notifies subscribers and hands back what was published", () => {
    let calls = 0;
    const stop = subscribeEditorFacts(() => (calls += 1));
    const facts = factsOf("/r/a.ts");
    publishEditorFacts(facts);
    expect(calls).toBe(1);
    expect(currentEditorFacts()).toEqual(facts);
    stop();
  });

  it("says nothing when nothing it shows has changed", () => {
    // The editor reports on every selection event, and most move nothing.
    let calls = 0;
    publishEditorFacts(factsOf("/r/same.ts"));
    const stop = subscribeEditorFacts(() => (calls += 1));
    publishEditorFacts(factsOf("/r/same.ts"));
    expect(calls).toBe(0);
    publishEditorFacts({ ...factsOf("/r/same.ts"), line: 2 });
    expect(calls).toBe(1);
    stop();
    clearEditorFacts("/r/same.ts");
  });

  it("clears only the file it was asked about", () => {
    // Two editors change places and both fire; a clear from the one going
    // hidden must not blank the row for the one now in front.
    publishEditorFacts(factsOf("/r/front.ts"));
    clearEditorFacts("/r/hidden.ts");
    expect(currentEditorFacts()?.path).toBe("/r/front.ts");
    clearEditorFacts("/r/front.ts");
    expect(currentEditorFacts()).toBeNull();
  });

  it("stops notifying once unsubscribed", () => {
    let calls = 0;
    const stop = subscribeEditorFacts(() => (calls += 1));
    stop();
    publishEditorFacts(factsOf("/r/a.ts"));
    expect(calls).toBe(0);
    clearEditorFacts("/r/a.ts");
  });
});
