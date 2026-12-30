/**
 * What the centre pane can hold.
 *
 * Lifted out of `App.tsx` so the menu module can describe a tab's right-click
 * without importing the component that owns the tab list.
 */

import type { SessionSurface } from "./sessionSurface";
import type { LogRange } from "./types";

/**
 * A chat tab is one `claude` process.
 *
 * Sessions in the same repo are separate tabs rather than one swapping pane, so
 * switching between them does not tear down a turn that is still streaming.
 */
export interface ChatTab {
  kind: "chat";
  /** Unique tab id, and the chat id the backend routes events by. */
  id: string;
  cwd: string;
  /**
   * Resume target.
   *
   * `null` until the CLI reports the uuid, for a chat-surface tab. A terminal
   * one is minted with its id already set: `claude` in a pty tells this app
   * nothing, so the session is named up front with `--session-id` or the tab
   * could never be labelled, renamed or resumed.
   */
  sessionId: string | null;
  /** Transcript path backing `sessionId`, for rendering history on open. */
  resumeFile: string | null;
  /**
   * Which program the tab holds: this app's chat pane, or `claude` in a pty.
   *
   * Fixed when the tab is opened, not read live off the preference. Switching
   * the setting decides where the *next* session goes; re-pointing a tab that
   * is already holding a live process at a different renderer would orphan it.
   */
  surface: SessionSurface;
  /**
   * Text the composer opens with, for a session started to continue a thread.
   * Never persisted: a restored tab is resuming, not starting over.
   */
  draft?: string;
  /**
   * The session this tab is a fork of, until the fork reports its own id.
   * Never persisted: a tab is only stored once it has a session of its own.
   */
  forkFrom?: string;
  /**
   * The permission mode this tab's process starts in, when it is not the
   * app-wide one. Set for sessions another session started (see
   * `controlSpawnMode`), and kept across a restore so a resume does not hand
   * them the looser global mode after all.
   */
  permissionMode?: string;
}

/**
 * Every tab but the dashboard belongs to exactly one repo.
 *
 * A file tab carries the repo it was opened from rather than deriving one from
 * its path: the path alone cannot say which repo is showing it — a file opened
 * from a chat can sit outside the worktree entirely — and deriving would need
 * an async `gitRoot` call on a code path (the strip's filter, the restore
 * initialiser) that has to be synchronous. The dashboard is the one exception,
 * and deliberately: it is a cross-repo watch surface, and clicking a row on it
 * *switches repo*, so a dashboard owned by a repo would hide itself the moment
 * it was used.
 */
export type Tab =
  | ChatTab
  | { id: string; kind: "file"; label: string; path: string; cwd: string }
  | { id: string; kind: "diff"; label: string; patch: string; cwd: string }
  /**
   * The repo's history, or one range of it.
   *
   * `range` is what a pull opens: the same pane, walking `before..after`
   * instead of every ref, so the commits that just arrived are read with the
   * graph, the messages and the per-file patches the history view already has.
   */
  | {
      id: string;
      kind: "history";
      label: string;
      cwd: string;
      range?: LogRange;
    }
  /**
   * A live diff of one session's work.
   *
   * Keyed by session rather than by repo, unlike the history and dashboard
   * tabs: two sessions in one repo are two different answers to "what has this
   * changed", and watching one while the other runs is the case the whole pane
   * exists for. Carries the transcript path because that is what the write-set
   * is folded from — the session id alone would mean a scan of the projects
   * directory to find the file again.
   */
  | {
      id: string;
      kind: "changes";
      label: string;
      cwd: string;
      file: string;
      sessionId: string;
    }
  | { id: string; kind: "dashboard"; label: string };

/** The repo a tab belongs to, or null for the window-level dashboard. */
export function tabRepo(tab: Tab): string | null {
  return tab.kind === "dashboard" ? null : tab.cwd;
}

/**
 * Whether the strip for `repo` shows this tab.
 *
 * The single answer to that question: App filters the same way in five places —
 * the strip, `visibleTabs`, the restore fallback, the close-and-refocus path
 * and the repo seed — and any two of them disagreeing means a tab that can be
 * focused but not seen, or seen but not closable.
 */
export function tabInRepo(tab: Tab, repo: string): boolean {
  const owner = tabRepo(tab);
  return owner === null || owner === repo;
}

/**
 * Which of the two strips a tab sits on.
 *
 * Sessions get a row to themselves, and every other tab (files, diffs, history,
 * changes, the dashboard) goes on the row under it. They are different kinds
 * of thing: a session is a process you come back to, a view is something you
 * open, read and throw away. In one strip the handful of sessions you steer
 * between were buried under the files they had you open.
 */
export type TabRow = "session" | "view";

export function tabRow(tab: Tab): TabRow {
  return tab.kind === "chat" ? "session" : "view";
}

/**
 * What a tab looks like in `localStorage`, for restoring the strip on launch.
 *
 * Deliberately narrower than `Tab`. Two members of the union never come back:
 * diff tabs, whose patch is derived output — storing it would put a whole diff
 * in localStorage, and it would be stale against the worktree by the next run —
 * and chat tabs whose `sessionId` is still null ("New session" tabs), which
 * have no session to resume and no transcript to render, so restoring one
 * would be a blank pane pretending to be history. Labels are not stored either:
 * they are re-derived in `restoreTab` so a rename of the derivation cannot
 * leave stale labels frozen in the store.
 */
export type StoredTab =
  | {
      kind: "chat";
      cwd: string;
      sessionId: string;
      resumeFile: string | null;
      /** Absent in entries written before sessions could run in a terminal. */
      surface?: SessionSurface;
      /** Absent for a tab that runs in the app-wide mode. */
      permissionMode?: string;
    }
  | { kind: "file"; cwd: string; path: string }
  /** A history tab is its repo and nothing else: everything it shows is read
   *  back from git on open, so there is no derived state to go stale. */
  | { kind: "history"; cwd: string }
  /** A changes tab restores: git and the transcript both outlive the window,
   *  so nothing it shows is derived state that could come back stale. */
  | { kind: "changes"; cwd: string; sessionId: string; file: string }
  | { kind: "dashboard" };

/** The storable projection of a live tab, or null for what must not come back. */
export function toStoredTab(tab: Tab): StoredTab | null {
  switch (tab.kind) {
    case "chat":
      if (tab.sessionId === null) return null;
      // A terminal tab knows its id from the moment it is minted, so the id
      // alone does not mean there is a session: the transcript does. Restoring
      // one without it would relaunch as `--resume` against something `claude`
      // never wrote, which is an error message where a conversation should be.
      if (tab.surface === "terminal" && tab.resumeFile === null) return null;
      return {
        kind: "chat",
        cwd: tab.cwd,
        sessionId: tab.sessionId,
        resumeFile: tab.resumeFile,
        surface: tab.surface,
        ...(tab.permissionMode ? { permissionMode: tab.permissionMode } : {}),
      };
    case "file":
      return { kind: "file", cwd: tab.cwd, path: tab.path };
    case "history":
      // A range tab is a review of one pull, the same way a diff tab is a
      // patch: derived, and stale the moment the branch moves on. It also
      // shares its repo's id, so restoring one would collide with the plain
      // history tab it was opened alongside.
      return tab.range ? null : { kind: "history", cwd: tab.cwd };
    case "changes":
      return { kind: "changes", cwd: tab.cwd, sessionId: tab.sessionId, file: tab.file };
    case "dashboard":
      return { kind: "dashboard" };
    case "diff":
      return null;
  }
}

/**
 * What a changes tab is called in the strip.
 *
 * The session id rather than its title, and for the same reason the labels here
 * are re-derived rather than stored: a title is renamed by the CLI mid-session,
 * and two sessions in one repo both reading "Changes" is a strip you cannot aim
 * at. Six characters is what the rail already shows of an untitled session.
 */
export function changesTabLabel(sessionId: string): string {
  return `Changes ${sessionId.slice(0, 6)}`;
}

/** Arrays and null both pass `typeof === "object"`; neither can hold a tab. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Shape check for one stored entry, strict enough that `restoreTab` never
 * builds a tab App's own open paths could not have. `resumeFile` must be
 * present: an absent field would come back as `undefined`, and the cold-start
 * path in ChatPane distinguishes "no transcript" (null) from a path to read —
 * `undefined` would thread through as neither.
 */
export function isStoredTab(value: unknown): value is StoredTab {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "chat":
      return (
        typeof value.cwd === "string" &&
        typeof value.sessionId === "string" &&
        (value.resumeFile === null || typeof value.resumeFile === "string") &&
        // Absent is the old shape, which was always a chat pane. A value that
        // is present and is not a surface is corrupt, and drops the entry
        // rather than restoring a tab with no renderer.
        (value.surface === undefined ||
          value.surface === "chat" ||
          value.surface === "terminal") &&
        (value.permissionMode === undefined || typeof value.permissionMode === "string")
      );
    case "file":
      // A file entry written before tabs were repo-owned has no cwd, so it
      // fails here and is dropped rather than restored into a strip that has
      // no repo to show it under. One relaunch, one strip of file tabs.
      return typeof value.cwd === "string" && typeof value.path === "string";
    case "history":
      return typeof value.cwd === "string";
    case "changes":
      // The transcript path is required, not optional: without it the pane has
      // nothing to fold a write-set from, and would restore as a tab that can
      // only ever say "no changes".
      return (
        typeof value.cwd === "string" &&
        typeof value.sessionId === "string" &&
        typeof value.file === "string"
      );
    case "dashboard":
      return true;
    default:
      return false;
  }
}

/**
 * Per-entry validation, the same principle as `cleanMarks` in sessionStore.ts:
 * one corrupt entry must not cost every other tab its restore. A non-array —
 * a hand-edited value, a half-written entry from a crash — yields [].
 */
export function cleanStoredTabs(value: unknown): StoredTab[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isStoredTab);
}

/**
 * MUST reproduce the ids App mints: `openSessionTab` and `openFile` in
 * App.tsx, and `DASHBOARD_TAB`. Those paths dedupe by id
 * before opening, so an id that does not match means a restored tab silently
 * duplicates the moment you open the same session or file again.
 */
export function storedTabId(stored: StoredTab): string {
  switch (stored.kind) {
    case "chat":
      return `chat|${stored.cwd}|${stored.sessionId}`;
    case "file":
      return `file:${stored.path}`;
    case "history":
      return `history|${stored.cwd}`;
    case "changes":
      return `changes|${stored.cwd}|${stored.sessionId}`;
    case "dashboard":
      return "dashboard";
  }
}

/**
 * The full Tab a stored entry comes back as. The file label matches what
 * `openFile` in App.tsx would mint, so a restored tab and a freshly opened
 * one are indistinguishable in the strip.
 */
export function restoreTab(stored: StoredTab): Tab {
  switch (stored.kind) {
    case "chat":
      return {
        kind: "chat",
        id: storedTabId(stored),
        cwd: stored.cwd,
        sessionId: stored.sessionId,
        resumeFile: stored.resumeFile,
        surface: stored.surface ?? "chat",
        ...(stored.permissionMode ? { permissionMode: stored.permissionMode } : {}),
      };
    case "file":
      return {
        kind: "file",
        id: storedTabId(stored),
        label: stored.path.split("/").pop() ?? stored.path,
        path: stored.path,
        cwd: stored.cwd,
      };
    case "history":
      return {
        kind: "history",
        id: storedTabId(stored),
        label: "History",
        cwd: stored.cwd,
      };
    case "changes":
      return {
        kind: "changes",
        id: storedTabId(stored),
        label: changesTabLabel(stored.sessionId),
        cwd: stored.cwd,
        file: stored.file,
        sessionId: stored.sessionId,
      };
    case "dashboard":
      return { kind: "dashboard", id: storedTabId(stored), label: "Dashboard" };
  }
}

/**
 * The tab that takes focus when the one in front is closed.
 *
 * `selectable` is the strip's own list *after* the removal — a tab from another
 * repo is not in it, because focusing one leaves the centre pane blank. `mru`
 * is every tab id in the order it was last in front, newest first, and is the
 * whole point: closing a tab should land on the one you were reading before it,
 * not on whatever happens to sit leftmost. Ids in `mru` that are no longer open
 * are skipped rather than pruned, so the caller can keep an append-only list.
 *
 * The fallback — first chat, else first tab — is what runs when nothing in the
 * strip has been in front this run: a freshly seeded session tab after the
 * repo's last chat closed, or a restored strip whose remembered tab is the one
 * being closed. Preferring a chat there keeps a repo from landing on a file
 * viewer with no live session behind it.
 */
export function successorTab(
  selectable: Tab[],
  mru: readonly string[],
): Tab | null {
  for (const id of mru) {
    const seen = selectable.find((tab) => tab.id === id);
    if (seen) return seen;
  }
  return selectable.find((tab) => tab.kind === "chat") ?? selectable[0] ?? null;
}

/**
 * The tab in front once `repo` is the repo being shown, or "" when it has none.
 *
 * What is in front stays there if the strip for `repo` shows it: a file tab
 * restored at launch, the session just opened, the dashboard. Otherwise it is
 * whichever of the repo's tabs was in front last, by `mru` (newest first), and
 * the leftmost chat when none has been this run. Picking the leftmost every
 * time started a `claude` for a chat nobody had asked for.
 *
 * The dashboard only ever stays. It belongs to no repo, so having looked at it
 * earlier says nothing about where you were in this one.
 */
export function pickFrontTab(
  tabs: readonly Tab[],
  active: string,
  mru: readonly string[],
  repo: string,
): string {
  if (tabs.some((tab) => tab.id === active && tabInRepo(tab, repo))) return active;
  const mine = tabs.filter((tab) => tabRepo(tab) === repo);
  return (
    mru.find((id) => mine.some((tab) => tab.id === id)) ??
    mine.find((tab) => tab.kind === "chat")?.id ??
    ""
  );
}

/**
 * `tabs` in the order to close them when several go at once: the one in front
 * last.
 *
 * Closing a tab picks its successor only when it is the tab in front, and
 * "in front" is read from before the batch began. Closed first, the active tab
 * hands focus to a neighbour the same batch then removes, and nothing picks
 * again: Close All Tabs left an empty strip, a blank pane and no fresh session.
 * Closed last, its successor is chosen from what is actually left.
 */
export function closingOrder<T extends { id: string }>(tabs: readonly T[], active: string): T[] {
  return [...tabs.filter((tab) => tab.id !== active), ...tabs.filter((tab) => tab.id === active)];
}
