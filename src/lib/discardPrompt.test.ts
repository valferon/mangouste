import { describe, expect, it } from "vitest";

import { discardPrompt } from "./discardPrompt";

const row = (path: string, code = " M") => ({ path, code });

describe("discardPrompt", () => {
  it("names the one file, and warns that it is final", () => {
    expect(discardPrompt([row("src/a.ts")])).toBe(
      "Discard changes in src/a.ts? This cannot be undone.",
    );
  });

  it("counts the untracked files it will delete", () => {
    expect(discardPrompt([row("a"), row("b", "??")])).toBe(
      "Discard changes in 2 files? This cannot be undone.\n\n1 untracked file will be deleted.",
    );
    expect(discardPrompt([row("a", "??"), row("b", "??")])).toContain(
      "2 untracked files will be deleted.",
    );
  });

  it("does not call a folder a file", () => {
    // What git still reports as one row: a repo nested in this one.
    const text = discardPrompt([row("vendor/nest/", "??")]);
    expect(text).toContain("The folder vendor/nest/ will be deleted with everything in it.");
    expect(text).not.toMatch(/\d+ untracked file/);
  });

  it("counts files and names folders when there are both", () => {
    const text = discardPrompt([row("a", "??"), row("x/", "??"), row("y/", "??")]);
    expect(text).toContain("Discard changes in 3 items?");
    expect(text).toContain("1 untracked file will be deleted.");
    expect(text).toContain("2 folders will be deleted with everything in them: x/, y/");
  });

  it("does not list folders without end", () => {
    const text = discardPrompt(Array.from({ length: 9 }, (_, i) => row(`d${i}/`, "??")));
    expect(text).toContain("9 folders will be deleted with everything in them: d0/, d1/, d2/, d3/, d4/ and 4 more");
  });
});
