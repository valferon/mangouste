import { describe, expect, it } from "vitest";
import { parsePaletteQuery } from "./paletteQuery";

describe("parsePaletteQuery", () => {
  it("opens by default", () => {
    expect(parsePaletteQuery(" app ")).toEqual({ mode: "open", needle: "app", line: null, column: null });
  });

  it("runs commands after a >", () => {
    expect(parsePaletteQuery("> zoom in")).toEqual({ mode: "command", needle: "zoom in" });
  });

  it("goes to a line after a :", () => {
    expect(parsePaletteQuery(":42")).toEqual({ mode: "line", line: 42, column: null });
    expect(parsePaletteQuery(":42:7")).toEqual({ mode: "line", line: 42, column: 7 });
    expect(parsePaletteQuery(":")).toEqual({ mode: "line", line: null, column: null });
    expect(parsePaletteQuery(":x")).toEqual({ mode: "line", line: null, column: null });
  });

  it("takes a line off the end of a file name, as a stack trace prints it", () => {
    expect(parsePaletteQuery("App.tsx:12")).toEqual({ mode: "open", needle: "App.tsx", line: 12, column: null });
    expect(parsePaletteQuery("App.tsx:12:3")).toEqual({ mode: "open", needle: "App.tsx", line: 12, column: 3 });
    expect(parsePaletteQuery("App.tsx:")).toEqual({ mode: "open", needle: "App.tsx", line: null, column: null });
  });
});
