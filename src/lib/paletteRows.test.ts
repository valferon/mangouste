import { describe, expect, it } from "vitest";
import { categoryOf, paletteRows, type PaletteSource } from "./paletteRows";
import type { RepoEntry } from "./repoEntries";

const repo = (label: string): RepoEntry => ({
  path: `/ws/${label}`,
  label,
  live: 0,
  total: 0,
  lastActivityMs: 0,
});
const command = (id: string, label: string, disabled = false) => ({ id, label, disabled, run: () => {} });

const source: PaletteSource = {
  repos: [repo("mangouste"), repo("payments"), repo("mapper")],
  files: ["src/App.tsx", "src/mapper.ts", "README.md"],
  openFiles: new Set(),
  repoName: "mangouste",
  commands: [
    command("file.newSession", "New Session"),
    command("view.zoomIn", "Zoom In"),
    command("view.theme.dark", "Dark Modern"),
    command("file.save", "Save", true),
  ],
  recentCommands: ["view.zoomIn"],
  hasActiveFile: true,
};
const keys = (text: string, over: Partial<PaletteSource> = {}) =>
  paletteRows({ ...source, ...over }, text).map((row) => row.key);

describe("paletteRows, opening", () => {
  it("lists the repos, as given, when nothing is typed", () => {
    expect(keys("")).toEqual(["repo:/ws/mangouste", "repo:/ws/payments", "repo:/ws/mapper"]);
  });

  it("puts a repo of that name first, then files, then the looser repos", () => {
    expect(keys("map")).toEqual(["repo:/ws/mapper", "file:src/mapper.ts"]);
    expect(keys("app")).toEqual(["repo:/ws/mapper", "file:src/App.tsx", "file:src/mapper.ts"]);
  });

  it("puts files first when the query is written like one", () => {
    expect(keys("mapper.t")[0]).toBe("file:src/mapper.ts");
    expect(keys("app:12")[0]).toBe("file:src/App.tsx");
  });

  it("carries the line to every file it might be on", () => {
    expect(paletteRows(source, "App.tsx:12:3")[0]).toMatchObject({ line: 12, column: 3 });
  });

  it("names the repo its files are in", () => {
    expect(paletteRows(source, "readme")[0].section).toBe("Files in mangouste");
  });
});

describe("paletteRows, commands", () => {
  it("lists what can run, the last used first", () => {
    expect(keys(">")).toEqual(["view.zoomIn", "file.newSession", "view.theme.dark"]);
  });

  it("matches on the menu as well as the label", () => {
    expect(keys(">theme dark")).toEqual(["view.theme.dark"]);
    expect(keys(">save")).toEqual([]);
  });
});

describe("paletteRows, lines", () => {
  it("is one row, and none until there is a number and a file", () => {
    expect(keys(":")).toEqual([]);
    expect(keys(":4")).toEqual(["line"]);
    expect(keys(":4", { hasActiveFile: false })).toEqual([]);
  });
});

describe("categoryOf", () => {
  it("reads the menu off the id", () => {
    expect(categoryOf("terminal.split")).toBe("Terminal");
    expect(categoryOf("view.theme.nord")).toBe("Color Theme");
    expect(categoryOf("else")).toBe("");
  });
});
