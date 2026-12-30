import { describe, expect, it } from "vitest";
import {
  GRACE_MS,
  RETIRE_AFTER_MS,
  retirableTabs,
  sessionsById,
  type RetireSnapshot,
} from "./tabRetire";
import type { ProjectGroup, SessionMeta, SessionStatus } from "./types";
import type { Tab } from "./tabs";

const NOW = Date.parse("2026-09-09T12:00:00Z");
const HOUR = 60 * 60 * 1000;

/** Neither flag set, which is the state of almost every session. */
const none = () => false;
/** Every session read, which is what a tab you have finished with looks like. */
const all = () => true;
/** The overlay predicate for exactly one flagged session. */
const only =
  (flagged: string) =>
  (id: string): boolean =>
    id === flagged;

function session(id: string, agoMs: number, status: SessionStatus = "idle"): SessionMeta {
  return {
    id,
    file: `/p/${id}.jsonl`,
    projectDir: "/p",
    cwd: "/repo",
    gitBranch: null,
    title: id,
    lastPrompt: null,
    model: null,
    version: null,
    modifiedMs: NOW - agoMs,
    lastActivityMs: NOW - agoMs,
    sizeBytes: 0,
    status,
    messageCount: 1,
    messageCountExact: true,
    runningAgents: [],
    runningWorkflows: [],
    backgroundTasks: [],
  };
}

function chat(id: string, sessionId: string | null): Tab {
  return { kind: "chat", id, cwd: "/repo", sessionId, resumeFile: null, surface: "chat" };
}

function groupOf(...sessions: SessionMeta[]): ProjectGroup[] {
  return [{ dirName: "p", cwd: "/repo", label: "repo", sessions }];
}

/** One tab holding one session, which is all most of these cases need. */
function one(overrides: Partial<RetireSnapshot> = {}): RetireSnapshot {
  return {
    tabs: [chat("t", "s")],
    sessions: sessionsById(groupOf(session("s", 72 * HOUR))),
    activeTab: "",
    isPinned: none,
    isArchived: none,
    isSeen: all,
    now: NOW,
    ...overrides,
  };
}

/** The common case: one stale tab, one fresh, and a stale one in front. */
function snapshot(overrides: Partial<RetireSnapshot> = {}): RetireSnapshot {
  return {
    tabs: [chat("t-old", "s-old"), chat("t-new", "s-new"), chat("t-front", "s-front")],
    sessions: sessionsById(
      groupOf(
        session("s-old", 72 * HOUR),
        session("s-new", 2 * HOUR),
        session("s-front", 72 * HOUR),
      ),
    ),
    activeTab: "t-front",
    isPinned: none,
    isArchived: none,
    isSeen: all,
    now: NOW,
    ...overrides,
  };
}

describe("retirableTabs", () => {
  /**
   * The pair shows two tabs and only one of them is the active one. Exempting
   * the active tab alone closed the session on screen beside it, killing its
   * process and dropping whatever was typed into its composer.
   */
  it("keeps a tab that is on screen beside the active one", () => {
    const stale = snapshot({ activeTab: "t-front", onScreen: ["t-front", "t-old"] });
    expect(retirableTabs(stale)).toEqual([]);
    // Archiving does not override it either: you are still looking at it.
    expect(retirableTabs({ ...stale, isArchived: only("s-old") })).toEqual([]);
    // Off screen again, it ages out like any other tab.
    expect(retirableTabs(snapshot({ activeTab: "t-front", onScreen: ["t-front"] }))).toEqual([
      "t-old",
    ]);
  });

  it("retires a tab whose session has been quiet past the cutoff", () => {
    expect(retirableTabs(snapshot())).toEqual(["t-old"]);
  });

  it("leaves a session that was active within the cutoff", () => {
    expect(retirableTabs(snapshot({ now: NOW - 48 * HOUR }))).toEqual([]);
  });

  it("treats the cutoff as exclusive, so a tab exactly at it survives", () => {
    const sessions = sessionsById(groupOf(session("s", RETIRE_AFTER_MS)));
    expect(retirableTabs(one({ sessions }))).toEqual([]);
  });

  it("never retires the tab in front, however old it is", () => {
    // `s-front` is as stale as `s-old`; only the one nobody is looking at goes.
    expect(retirableTabs(snapshot())).not.toContain("t-front");
  });

  it("never retires a pinned session", () => {
    expect(retirableTabs(snapshot({ isPinned: only("s-old") }))).toEqual([]);
  });

  it.each<SessionStatus>(["active", "awaiting"])(
    "keeps a %s session even when its watermark is old",
    (status) => {
      const sessions = sessionsById(groupOf(session("s", 72 * HOUR, status)));
      expect(retirableTabs(one({ sessions }))).toEqual([]);
    },
  );

  it.each<SessionStatus>(["idle", "finished", "interrupted"])(
    "retires a %s session past the cutoff",
    (status) => {
      const sessions = sessionsById(groupOf(session("s", 72 * HOUR, status)));
      expect(retirableTabs(one({ sessions }))).toEqual(["t"]);
    },
  );

  /**
   * The scan never says `pendingReview`: a session that finished two days ago
   * comes back as plain `idle`, read or not. Only the overlay knows which, and
   * going by the raw status closed the tab that was holding the reminder.
   */
  it("keeps a session you have not read, however it scans", () => {
    expect(retirableTabs(one({ isSeen: none }))).toEqual([]);
    expect(retirableTabs(one({ isSeen: all }))).toEqual(["t"]);
  });

  /**
   * A resumed session scans as old until `claude` writes its first new record,
   * so the sweep killed the process between the prompt being handed over and
   * the turn starting.
   */
  describe("grace", () => {
    const at = (ago: number) => new Map([["t", NOW - ago]]);

    it("keeps a stale session handed a turn a moment ago", () => {
      expect(retirableTabs(one({ handedAt: at(1000) }))).toEqual([]);
    });

    it("keeps an archived one too", () => {
      expect(retirableTabs(one({ handedAt: at(1000), isArchived: only("s") }))).toEqual([]);
    });

    it("stops holding an archived one once the turn is in the transcript", () => {
      // Handed over a minute ago, answered since: archiving it now is about a
      // session that is done, and closes the tab on the spot as it always has.
      const sessions = sessionsById(groupOf(session("s", 30_000)));
      expect(
        retirableTabs(one({ sessions, handedAt: at(60_000), isArchived: only("s") })),
      ).toEqual(["t"]);
    });

    it("keeps a stale session you were just looking at", () => {
      expect(retirableTabs(one({ leftAt: at(1000) }))).toEqual([]);
    });

    it("still closes a tab you archive right after leaving it", () => {
      expect(retirableTabs(one({ leftAt: at(1000), isArchived: only("s") }))).toEqual(["t"]);
    });

    it("expires", () => {
      expect(retirableTabs(one({ handedAt: at(GRACE_MS) }))).toEqual([]);
      expect(retirableTabs(one({ handedAt: at(GRACE_MS + 1) }))).toEqual(["t"]);
      expect(retirableTabs(one({ leftAt: at(GRACE_MS + 1) }))).toEqual(["t"]);
    });
  });

  it("keeps a tab with something typed in its composer", () => {
    expect(retirableTabs(one({ hasDraft: only("t") }))).toEqual([]);
    expect(retirableTabs(one({ hasDraft: only("t"), isArchived: only("s") }))).toEqual([]);
    expect(retirableTabs(one({ hasDraft: only("other") }))).toEqual(["t"]);
  });

  it("leaves an unstarted 'New session' tab alone", () => {
    expect(retirableTabs(one({ tabs: [chat("t", null)] }))).toEqual([]);
  });

  it("leaves a tab whose session the scan did not find", () => {
    // The whole strip before the first scan lands: absence must not read as old.
    expect(retirableTabs(snapshot({ sessions: new Map() }))).toEqual([]);
  });

  it("ignores tabs that are not chats", () => {
    const tabs: Tab[] = [
      { kind: "file", id: "file:/repo/a.ts", cwd: "/repo", path: "/repo/a.ts", label: "a.ts" },
      { kind: "history", id: "history:/repo", cwd: "/repo", label: "History" },
      { kind: "dashboard", id: "dashboard", label: "Dashboard" },
    ];
    expect(retirableTabs(one({ tabs, sessions: new Map() }))).toEqual([]);
  });

  it("orders the result oldest watermark first", () => {
    const tabs = [chat("t-a", "s-a"), chat("t-b", "s-b"), chat("t-c", "s-c")];
    const sessions = sessionsById(
      groupOf(session("s-a", 60 * HOUR), session("s-b", 200 * HOUR), session("s-c", 90 * HOUR)),
    );
    expect(retirableTabs(one({ tabs, sessions }))).toEqual(["t-b", "t-c", "t-a"]);
  });

  describe("archived", () => {
    it("retires an archived session without waiting for the cutoff", () => {
      const sessions = sessionsById(groupOf(session("s", 1 * HOUR)));
      expect(retirableTabs(one({ sessions, isArchived: only("s") }))).toEqual(["t"]);
    });

    it("does not wait to be read: archiving is the answer to unread", () => {
      const sessions = sessionsById(groupOf(session("s", 1 * HOUR)));
      expect(
        retirableTabs(one({ sessions, isArchived: only("s"), isSeen: none })),
      ).toEqual(["t"]);
    });

    it("still leaves the tab in front alone", () => {
      const sessions = sessionsById(groupOf(session("s", 1 * HOUR)));
      expect(retirableTabs(one({ sessions, activeTab: "t", isArchived: only("s") }))).toEqual([]);
    });

    it("lets a pin outrank the archive, as the sessions pane does", () => {
      const sessions = sessionsById(groupOf(session("s", 1 * HOUR)));
      expect(
        retirableTabs(one({ sessions, isArchived: only("s"), isPinned: only("s") })),
      ).toEqual([]);
    });

    it.each<SessionStatus>(["active", "awaiting"])(
      "waits for a %s turn to settle before retiring an archived session",
      (status) => {
        const sessions = sessionsById(groupOf(session("s", 1 * HOUR, status)));
        expect(retirableTabs(one({ sessions, isArchived: only("s") }))).toEqual([]);
      },
    );
  });
});

describe("sessionsById", () => {
  it("flattens every group into one lookup", () => {
    const groups: ProjectGroup[] = [
      { dirName: "a", cwd: "/a", label: "a", sessions: [session("s1", 0)] },
      { dirName: "b", cwd: "/b", label: "b", sessions: [session("s2", 0), session("s3", 0)] },
    ];
    expect([...sessionsById(groups).keys()]).toEqual(["s1", "s2", "s3"]);
  });
});
