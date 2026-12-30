import { describe, expect, it } from "vitest";
import { hangFor } from "./wrapIndent";

describe("hangFor", () => {
  it("is the line's own indent, in columns", () => {
    expect(hangFor("    const a = 1;", 4)).toBe(4);
    expect(hangFor("\t\tconst a = 1;", 4)).toBe(8);
  });

  it("is nothing for a line at the edge, or one with only space on it", () => {
    expect(hangFor("const a = 1;", 4)).toBe(0);
    expect(hangFor("        ", 4)).toBe(0);
  });

  it("stops growing before it takes the room the text needs", () => {
    expect(hangFor(" ".repeat(90) + "x", 4)).toBe(40);
  });
});
