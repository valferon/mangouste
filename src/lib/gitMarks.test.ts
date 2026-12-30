import { describe, expect, it } from "vitest";
import { gitMarks, markLetter, NO_MARKS, sameMarks } from "./gitMarks";
import type { FileStatus } from "./types";

const ROOT = "/home/val/repo";

/** A status row, with the flags the Rust side derives from the code. */
const row = (code: string, path: string): FileStatus => ({
  code,
  path,
  originalPath: null,
  staged: code[0] !== " " && code[0] !== "?",
  unstaged: code[1] !== " ",
});

describe("gitMarks", () => {
  it("marks a file by what git says happened to it", () => {
    const marks = gitMarks(ROOT, [
      row(" M", "a.ts"),
      row("??", "b.ts"),
      row("A ", "c.ts"),
      row("R ", "d.ts"),
      row("UU", "e.ts"),
    ]);
    expect(marks.get(`${ROOT}/a.ts`)).toBe("modified");
    expect(marks.get(`${ROOT}/b.ts`)).toBe("untracked");
    expect(marks.get(`${ROOT}/c.ts`)).toBe("added");
    expect(marks.get(`${ROOT}/d.ts`)).toBe("renamed");
    expect(marks.get(`${ROOT}/e.ts`)).toBe("conflict");
  });

  it("calls every unmerged code a conflict", () => {
    for (const code of ["DD", "AU", "UD", "UA", "DU", "AA", "UU"]) {
      expect(gitMarks(ROOT, [row(code, "x")]).get(`${ROOT}/x`)).toBe("conflict");
    }
  });

  it("carries a change up to every folder above it, and not to the root", () => {
    const marks = gitMarks(ROOT, [row(" M", "src/lib/a.ts")]);
    expect(marks.get(`${ROOT}/src/lib`)).toBe("modified");
    expect(marks.get(`${ROOT}/src`)).toBe("modified");
    expect(marks.has(ROOT)).toBe(false);
  });

  it("gives a folder the change that matters most inside it", () => {
    const rows = [row("??", "src/new.ts"), row(" M", "src/old.ts"), row("UU", "src/lib/both.ts")];
    const forwards = gitMarks(ROOT, rows);
    const backwards = gitMarks(ROOT, [...rows].reverse());
    expect(forwards.get(`${ROOT}/src`)).toBe("conflict");
    expect(backwards.get(`${ROOT}/src`)).toBe("conflict");
  });

  it("says a folder with only new files is new", () => {
    expect(gitMarks(ROOT, [row("??", "docs/a.md")]).get(`${ROOT}/docs`)).toBe("untracked");
  });

  it("marks the folders over a deleted file, which has no row of its own", () => {
    const marks = gitMarks(ROOT, [row(" D", "src/gone.ts")]);
    expect(marks.get(`${ROOT}/src`)).toBe("modified");
  });

  it("reads a nested repo's trailing slash as the folder", () => {
    expect(gitMarks(ROOT, [row("??", "vendor/lib/")]).get(`${ROOT}/vendor/lib`)).toBe("untracked");
  });

  it("does not double the slash for a repo at the filesystem root", () => {
    expect(gitMarks("/", [row(" M", "etc/hosts")]).get("/etc/hosts")).toBe("modified");
  });
});

describe("sameMarks", () => {
  it("compares by content, so an unchanged poll is not a re-render", () => {
    const rows = [row(" M", "src/a.ts")];
    expect(sameMarks(gitMarks(ROOT, rows), gitMarks(ROOT, rows))).toBe(true);
    expect(sameMarks(gitMarks(ROOT, rows), NO_MARKS)).toBe(false);
    expect(sameMarks(gitMarks(ROOT, rows), gitMarks(ROOT, [row("??", "src/a.ts")]))).toBe(false);
  });
});

describe("markLetter", () => {
  it("uses the letters the Source Control pane and git use", () => {
    expect(markLetter("modified")).toBe("M");
    expect(markLetter("untracked")).toBe("U");
    expect(markLetter("conflict")).toBe("!");
  });
});
