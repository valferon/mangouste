import { beforeEach, describe, expect, it, vi } from "vitest";
import { SHOWN_KEEP, hasBeenSeen, noteShown, readShown, type SeenFacts } from "./lastShown";
import { KEYS } from "./persist";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

const facts = (over: Partial<SeenFacts> = {}): SeenFacts => ({
  lastActivityMs: 1_000,
  reviewed: false,
  markedUnread: false,
  seenAt: 0,
  shownAt: undefined,
  ...over,
});

describe("hasBeenSeen", () => {
  it("counts a turn that landed while the session was on screen", () => {
    // Opened at 500, worked in until 1000, left at 1200: the read mark says 500.
    expect(hasBeenSeen(facts({ seenAt: 500, shownAt: 1_200 }))).toBe(true);
  });

  it("does not count one that landed after you left", () => {
    expect(hasBeenSeen(facts({ seenAt: 500, shownAt: 900 }))).toBe(false);
  });

  it("does not count a session that was never opened", () => {
    expect(hasBeenSeen(facts())).toBe(false);
  });

  it("counts one opened before times on screen were kept", () => {
    expect(hasBeenSeen(facts({ seenAt: 500 }))).toBe(true);
  });

  it("lets mark unread win over everything", () => {
    expect(hasBeenSeen(facts({ markedUnread: true, reviewed: true, shownAt: 2_000 }))).toBe(false);
  });
});

describe("noteShown", () => {
  it("keeps the newest time per session and leaves the others", () => {
    noteShown(["a", "b"], 10);
    noteShown(["a"], 20);
    expect(readShown()).toEqual({ a: 20, b: 10 });
  });

  it("drops what is not a time, and the oldest past the cap", () => {
    store.set(KEYS.overlay.sessionsShown, JSON.stringify({ bad: "x", old: 1 }));
    noteShown(
      Array.from({ length: SHOWN_KEEP }, (_, i) => `s${i}`),
      5,
    );
    const shown = readShown();
    expect(Object.keys(shown)).toHaveLength(SHOWN_KEEP);
    expect(shown).not.toHaveProperty("old");
    expect(shown).not.toHaveProperty("bad");
  });
});
