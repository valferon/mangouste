import { describe, expect, it, vi } from "vitest";
import { createLinkActions, type LinkOpeners } from "./linkActions";

describe("createLinkActions", () => {
  it("resolves against the session's folder and the home folder", () => {
    const actions = createLinkActions("/repo", "/home/u", { current: { openAbsolute: vi.fn() } });
    expect(actions.resolve("src/a.ts")).toBe("/repo/src/a.ts");
    expect(actions.resolve("~/notes.md")).toBe("/home/u/notes.md");
  });

  /**
   * App rebuilds its openers on every repo switch. Actions rebuilt with them
   * re-rendered every message in every mounted pane.
   */
  it("one actions object calls the newest opener after they change", () => {
    const openers = () => ({
      openAbsolute: vi.fn<(path: string) => void>(),
      openFileAt: vi.fn<(path: string, line: number | null, column: number | null) => void>(),
      revealDir: vi.fn<(path: string) => void>(),
    });
    const first = openers();
    const second = openers();
    const latest: { current: LinkOpeners } = { current: first };
    const actions = createLinkActions("/repo", "/home/u", latest);
    latest.current = second;
    actions.openFile("/repo/a.ts", 4, 2);
    actions.revealDir("/repo/src");
    expect(second.openFileAt).toHaveBeenCalledWith("/repo/a.ts", 4, 2);
    expect(second.revealDir).toHaveBeenCalledWith("/repo/src");
    expect(first.openFileAt).not.toHaveBeenCalled();
    expect(first.revealDir).not.toHaveBeenCalled();
  });

  it("falls back to the plain opener when there is none that takes a line", () => {
    const openAbsolute = vi.fn<(path: string) => void>();
    const actions = createLinkActions("/repo", "/home/u", { current: { openAbsolute } });
    actions.openFile("/repo/a.ts", 4, null);
    actions.revealDir("/repo/src");
    expect(openAbsolute.mock.calls).toEqual([["/repo/a.ts"]]);
  });
});
