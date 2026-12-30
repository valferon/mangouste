import { describe, expect, it } from "vitest";

import { AGE_REFRESH_MS, nextScan, type Scan } from "./sessionScan";
import type { ProjectGroup } from "./types";

const groups = (title: string): ProjectGroup[] => [
  {
    dirName: "-w-repo",
    cwd: "/w/repo",
    label: "repo",
    sessions: [{ id: "s", title } as ProjectGroup["sessions"][number]],
  },
];

/** What the rail does with a run of scans: tell the app only about a new one. */
function announced(scans: [ProjectGroup[], number][]): ProjectGroup[][] {
  const told: ProjectGroup[][] = [];
  let shown: Scan | null = null;
  for (const [scanned, now] of scans) {
    const next = nextScan(shown, scanned, now);
    if (next === shown) continue;
    shown = next;
    told.push(next.groups);
  }
  return told;
}

describe("nextScan", () => {
  it("announces two equal scans once", () => {
    expect(announced([[groups("a"), 0], [groups("a"), 1500]])).toHaveLength(1);
  });

  it("announces a change at once", () => {
    const told = announced([[groups("a"), 0], [groups("b"), 400]]);
    expect(told.map((g) => g[0].sessions[0].title)).toEqual(["a", "b"]);
  });

  it("lets an unchanged scan through once the ages on screen are due", () => {
    // Nothing on disk moved, but "5m" has to become "6m".
    const again = groups("a");
    const told = announced([
      [groups("a"), 0],
      [groups("a"), AGE_REFRESH_MS - 1],
      [again, AGE_REFRESH_MS],
      [groups("a"), AGE_REFRESH_MS + 1],
    ]);
    expect(told).toHaveLength(2);
    expect(told[1]).toBe(again);
  });
});
