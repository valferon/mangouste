import { describe, expect, it } from "vitest";
import { fuzzyMatch, rankPaths } from "./fuzzy";

const FILES = [
  "README.md",
  "src/App.tsx",
  "src/lib/persist.ts",
  "src/lib/persist.test.ts",
  "src/lib/quickPrompts.ts",
  "src/panes/FileView.tsx",
  "src/panes/FileBar.tsx",
  "src/panes/ChangesPane.tsx",
  "src-tauri/src/primary.rs",
  "docs/file/view/notes.md",
];
const top = (query: string, open: string[] = []) =>
  rankPaths(FILES, query, 5, new Set(open)).map((hit) => hit.path);

describe("fuzzyMatch", () => {
  it("is null unless every character is there, in order", () => {
    expect(fuzzyMatch("xyz", "src/App.tsx")).toBeNull();
    expect(fuzzyMatch("ppa", "App")).toBeNull();
  });

  it("matches anything on an empty query", () => {
    expect(fuzzyMatch("", "App")).toEqual({ score: 0, ranges: [] });
  });

  it("says which characters matched, joined where they touch", () => {
    expect(fuzzyMatch("app", "src/App.tsx")?.ranges).toEqual([[4, 7]]);
    expect(fuzzyMatch("fv", "src/panes/FileView.tsx")?.ranges).toEqual([
      [10, 11],
      [14, 15],
    ]);
  });

  it("takes words in any order", () => {
    expect(fuzzyMatch("view panes", "src/panes/FileView.tsx")).not.toBeNull();
    expect(fuzzyMatch("view nope", "src/panes/FileView.tsx")).toBeNull();
  });

  it("does not care about case", () => {
    expect(fuzzyMatch("APP", "src/app.tsx")).not.toBeNull();
  });

  it("keeps its place in text whose lower case is longer", () => {
    // "İ".toLowerCase() is two units, which would shift every range after it.
    expect(fuzzyMatch("app", "İ/app")?.ranges).toEqual([[2, 5]]);
  });
});

describe("rankPaths", () => {
  it("puts a file's name before the folders above it", () => {
    expect(top("fileview")[0]).toBe("src/panes/FileView.tsx");
    expect(top("view")[0]).toBe("src/panes/FileView.tsx");
  });

  it("reads capitals and separators as where a word starts", () => {
    expect(top("fv")[0]).toBe("src/panes/FileView.tsx");
    expect(top("qp")[0]).toBe("src/lib/quickPrompts.ts");
  });

  it("puts the shorter name first when both start the same", () => {
    expect(top("persist").slice(0, 2)).toEqual(["src/lib/persist.ts", "src/lib/persist.test.ts"]);
  });

  it("matches across folders when the query has a slash", () => {
    expect(top("lib/per")[0]).toBe("src/lib/persist.ts");
  });

  it("prefers a file that is open, but only between near equals", () => {
    expect(top("file")[0]).toBe("src/panes/FileBar.tsx");
    expect(top("file", ["src/panes/FileView.tsx"])[0]).toBe("src/panes/FileView.tsx");
    expect(top("view", ["docs/file/view/notes.md"])[0]).toBe("src/panes/FileView.tsx");
  });

  it("stops at the limit", () => {
    expect(rankPaths(FILES, "s", 2, new Set())).toHaveLength(2);
  });
});
