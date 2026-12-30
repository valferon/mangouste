import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  askSessions,
  listSessions,
  onSessionsChanged,
  renameSession,
  retitleSession,
  revealPath,
  searchSessions,
  sessionRecap,
} from "../lib/ipc";

import {
  ArchiveIcon,
  BranchIcon,
  ChevronRightIcon,
  ClearIcon,
  CommitIcon,
  DeepSearchIcon,
  MarkAllReadIcon,
  PencilIcon,
  BackgroundTaskGlyph,
  PinIcon,
  ReadToggleIcon,
  RefreshIcon,
  RetitleIcon,
  RepoIcon,
  SearchIcon,
  StatusGlyph,
  SubagentGlyph,
  UnarchiveIcon,
  UnpinIcon,
  UnreadToggleIcon,
  WorkflowGlyph,
} from "../lib/icons";
import { copyText } from "../lib/editing";
import { CHORD } from "../lib/keybindings";
import { markTerms } from "../lib/marks";
import { useMenu, type MenuEntry } from "../lib/menu";
import { recapFileLabel, recapHeadline } from "../lib/recap";
import { useFlags } from "../lib/sessionFlagsContext";
import {
  threadAsMarkdown,
  threadPath,
  threadsOf,
  withNote,
  withStatus,
  withTitle,
  type Thread,
} from "../lib/threads";
import { useThreads } from "../lib/threadsContext";
import { KEYS, readEnum, writeString } from "../lib/persist";
import {
  SESSION_SORTS,
  SESSION_VIEWS,
  sortSessions,
  type SessionSort,
  type SessionView,
} from "../lib/sessionOrder";
import { workspaceGroups, workspacePath } from "../lib/repoRoot";
import { nextScan, type Scan } from "../lib/sessionScan";
import { pinnedFirst } from "../lib/sessionStore";
import {
  mergeVisits,
  useVisitedRepos,
  visitedPlaceholders,
  withPlaceholders,
} from "../lib/visitedRepos";
import { windowLabel, windowName, windowTint } from "../lib/windowScope";
import { OutputFollow } from "./OutputFollow";
import { SessionTitleInput } from "./SessionTitleInput";
import { ThreadHeader, ThreadNote } from "./ThreadGroup";
import type {
  AskAnswer,
  BackgroundTask,
  ProjectGroup,
  RunningAgent,
  SessionHit,
  SessionMeta,
  SessionRecap,
  SessionStatus,
} from "../lib/types";

interface SessionsPaneProps {
  /** Session currently attached to the chat pane, highlighted in the list. */
  activeSessionId: string | null;
  /**
   * Open a session. `anchor` is a byte offset into its transcript, from a search
   * hit: the pane it opens hydrates the conversation around that record instead
   * of the tail, which is the difference between finding a match and reading it.
   */
  onResume: (session: SessionMeta, anchor?: number) => void;
  /**
   * Which window is running each live session, by session id.
   *
   * Only the rows another window owns are marked: this window's own work needs
   * no explanation, and a dot on every live row would be noise.
   */
  sessionOwners: Map<string, string>;
  onNewSession: (cwd: string) => void;
  /** Clicking a group label switches the sidebars to that repo. */
  onSelectRepo: (cwd: string) => void;
  /** Repo currently shown in the other panes, highlighted in the list. */
  activeCwd: string | null;
  /** Open a live diff of what this session has changed. */
  onWatchChanges: (session: SessionMeta) => void;
  /** Open a new session primed to pick a thread back up. */
  onContinueThread: (thread: Thread, metaById: Map<string, SessionMeta>) => void;
  /** Lifts the scanned groups so the quick-open palette can reuse them. */
  onGroups: (groups: ProjectGroup[]) => void;
  /** Open a file a recap lists, so "what was done" is one click from the work. */
  onOpenFile: (path: string) => void;
}

/**
 * Recency ramp for the badge column, in minutes.
 *
 * A size ramp rather than a colour one, and in the badge slot rather than the
 * glyph slot: the glyph already carries status, and only the recent handful of
 * rows should carry a square at all.
 */
const HEAT_CUTOFF_MINUTES = [20, 120, 480];
const HEAT_BADGES = ["■", "▪", "▫"];
const HEAT_TOOLTIPS = ["Worked in just now", "Worked in recently", "Worked in earlier today"];

function shortAge(ms: number): string {
  const seconds = Math.max(0, (Date.now() - ms) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

/**
 * Heat step for a session, or -1 for the cold tail that gets no badge.
 *
 * Keyed on the conversational watermark like the age label: opening a session
 * rewrites its log without adding conversation, and that must not re-light it.
 */
function heatLevel(session: SessionMeta): number {
  const ageMinutes = (Date.now() - session.lastActivityMs) / 60_000;
  const step = HEAT_CUTOFF_MINUTES.findIndex((cutoff) => ageMinutes < cutoff);
  return step;
}

/* ---------- search ---------- */
//
// Three rungs, cheapest first, because they answer different questions:
//
//   1. Filter the scanned metadata — instant, and enough whenever you remember
//      roughly what the session was called. This is what typing does.
//   2. Grep inside the transcripts — the "transcripts" button, because it
//      sweeps the whole corpus. This is the rung that finds the words you
//      actually said.
//   3. Ask — Enter. The line stops being words to match and becomes a
//      question: Haiku ranks the sessions that answer it, best first, with a
//      line on why (`src-tauri/src/ask.rs`). For when you remember the problem,
//      the outcome or the week, but not the wording.
//
// Nothing escalates silently except rung 2 when rung 1 found nothing for a
// short query: the point of a filter box is that typing in it stays free.

/** What the transcript search found, and what question it answers. */
interface DeepSearch {
  /** Trimmed query these hits belong to; stale results are ignored, not shown. */
  query: string;
  hits: Map<string, SessionHit>;
}

/** What Enter asked, and Haiku's answer to it. */
interface Asked {
  /** Trimmed question; an answer only shows while the box still says this. */
  query: string;
  answer: AskAnswer;
}

/** Below this a query is too short for the corpus sweep to mean anything. */
const AUTO_DEEP_MIN_CHARS = 3;

/**
 * Past this many words the box holds a question being written, which Enter
 * will ask, so the literal sweep stops firing at every pause in the typing:
 * a sentence's words, ANDed, are in no transcript anyway.
 */
const AUTO_DEEP_MAX_TERMS = 3;

/** Settle time before an empty metadata filter escalates on its own. */
const AUTO_DEEP_DELAY_MS = 450;

/** Cap on rows returned by a transcript sweep. */
const DEEP_SEARCH_LIMIT = 300;

/**
 * Split a query into lowercase terms, keeping `"quoted phrases"` whole.
 *
 * Mirrors `search_terms` in `src-tauri/src/sessions.rs` so the same query means
 * the same thing on both rungs — a phrase that narrows the local filter must not
 * widen the transcript sweep.
 */
function queryTerms(query: string): string[] {
  const terms: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of query) {
    if (char === '"') {
      quoted = !quoted;
      if (!quoted && current) {
        terms.push(current);
        current = "";
      }
    } else if (!quoted && /\s/.test(char)) {
      if (current) {
        terms.push(current);
        current = "";
      }
    } else {
      current += char;
    }
  }
  if (current) terms.push(current);
  return terms.map((term) => term.toLowerCase());
}

/**
 * Everything about a session the local filter can see.
 *
 * The repo label and cwd are in here on purpose: "flux auth" should find the
 * auth session in the flux repo, which is how you remember it, even though the
 * repo is a property of the row's parent rather than of the row.
 */
function sessionHaystack(session: SessionMeta, group: ProjectGroup): string {
  const parts: (string | null)[] = [
    session.title,
    session.lastPrompt,
    session.id,
    session.gitBranch,
    session.model,
    session.status,
    group.label,
    group.cwd,
  ];
  for (const agent of session.runningAgents ?? []) {
    parts.push(agent.description, agent.agentType);
  }
  for (const task of session.backgroundTasks ?? []) {
    parts.push(task.label, task.id);
  }
  for (const workflow of session.runningWorkflows ?? []) {
    parts.push(workflow.name, workflow.phase);
    for (const agent of workflow.agents) parts.push(agent.description, agent.agentType);
  }
  return parts.filter(Boolean).join(" ").toLowerCase();
}

/** AND across terms: a longer query must narrow the list, never widen it. */
function matchesTerms(haystack: string, terms: string[]): boolean {
  return terms.every((term) => haystack.includes(term));
}

/**
 * Group header summary: total, then only the states worth naming.
 *
 * `active`, `pendingReview` and `awaiting` are the three answers to "is anything
 * happening here and does it want me"; the rest is carried by the row glyphs.
 */
function groupSummary(statuses: SessionStatus[]): string {
  const count = (status: SessionStatus) => statuses.filter((s) => s === status).length;
  const parts = [String(statuses.length)];
  const live = count("active");
  const needsYou = count("awaiting");
  const review = count("pendingReview");
  if (live > 0) parts.push(`${live} live`);
  if (needsYou > 0) parts.push(`${needsYou} asking`);
  if (review > 0) parts.push(`${review} review`);
  return parts.join(" · ");
}

/* ---------- recap ---------- */

/**
 * One session's recap, as the pane holds it.
 *
 * `recap` and `loading` are independent on purpose: re-opening a row re-reads
 * the transcript, and showing the last answer while the new one is fetched beats
 * blanking a panel that is about to say almost the same thing.
 */
interface RecapState {
  recap: SessionRecap | null;
  loading: boolean;
  error: string | null;
}

/**
 * What a session did, under its row.
 *
 * Every line here is mined from tool calls rather than from prose, which is the
 * whole point: an assistant saying "I've updated the rail" is a claim, and
 * `Edit src/rail.tsx` twice followed by `[main 9f3c1aa]` is the record. Ordered
 * by how much each line settles "is this the session I am looking for" —
 * commits, then the ask, then the files.
 */
const RecapBlock = memo(function RecapBlock({
  state,
  cwd,
  onOpenFile,
}: {
  state: RecapState | undefined;
  /** The session's own repo, so paths inside it can be written relatively. */
  cwd: string | null;
  onOpenFile: (path: string) => void;
}) {
  const recap = state?.recap ?? null;
  if (!recap) {
    return (
      <div className="recap">
        <div className="recap-note">
          {state?.error ? `could not read the transcript: ${state.error}` : "reading it…"}
        </div>
      </div>
    );
  }
  const commitLabel =
    recap.commitCount > recap.commits.length
      ? `last ${recap.commits.length} of ${recap.commitCount} commits`
      : recap.commitCount === 1
        ? "commit"
        : "commits";
  const fileLabel =
    recap.fileCount > recap.files.length
      ? `top ${recap.files.length} of ${recap.fileCount} files`
      : recap.fileCount === 1
        ? "file changed"
        : "files changed";
  return (
    <div className="recap">
      <div className="recap-head">
        <span className="recap-headline">{recapHeadline(recap)}</span>
        {state?.loading && <span className="recap-note">re-reading…</span>}
        {recap.truncated && (
          <span
            className="recap-note"
            title="The transcript is longer than the scan cap, so this covers the start of it."
          >
            partial
          </span>
        )}
      </div>

      {recap.firstPrompt && (
        <div className="recap-line" title={recap.firstPrompt}>
          <span className="recap-label">asked</span>
          <span className="recap-value">{recap.firstPrompt}</span>
        </div>
      )}
      {/* Only when it differs: a one-turn session would otherwise print the same
          sentence twice under two different labels. */}
      {recap.lastPrompt && recap.lastPrompt !== recap.firstPrompt && (
        <div className="recap-line" title={recap.lastPrompt}>
          <span className="recap-label">then</span>
          <span className="recap-value">{recap.lastPrompt}</span>
        </div>
      )}
      {recap.branches.length > 0 && (
        <div className="recap-line" title={recap.branches.join("\n")}>
          <span className="recap-label">
            <BranchIcon />
          </span>
          <span className="recap-value">{recap.branches.join(", ")}</span>
        </div>
      )}

      {recap.commits.length > 0 && (
        <>
          <div className="recap-section">{commitLabel}</div>
          {recap.commits.map((commit) => (
            <div
              key={commit.sha}
              className="recap-row"
              title={`${commit.sha} on ${commit.branch}\n${commit.subject}\n\nClick to copy the sha.`}
              onClick={() => void copyText(commit.sha)}
            >
              <CommitIcon className="recap-glyph" />
              <span className="recap-sha">{commit.sha.slice(0, 7)}</span>
              <span className="recap-value">{commit.subject}</span>
            </div>
          ))}
        </>
      )}

      {recap.files.length > 0 && (
        <>
          <div className="recap-section">{fileLabel}</div>
          {recap.files.map((file) => (
            <div
              key={file.path}
              className="recap-row"
              data-written={file.written || undefined}
              title={[
                file.path,
                `${file.changes} change${file.changes === 1 ? "" : "s"}`,
                file.written ? "written whole at least once" : null,
                "Click to open it.",
              ]
                .filter(Boolean)
                .join("\n")}
              onClick={() => onOpenFile(file.path)}
            >
              <PencilIcon className="recap-glyph" />
              <span className="recap-value">{recapFileLabel(file.path, cwd)}</span>
              <span className="recap-count">×{file.changes}</span>
            </div>
          ))}
        </>
      )}

      {recap.agents.length > 0 && (
        <>
          <div className="recap-section">
            {recap.agentCount === 1 ? "fan-out" : `${recap.agentCount} fan-outs`}
          </div>
          {recap.agents.map((agent) => (
            <div
              key={agent.agentType}
              className="recap-row"
              title={[agent.agentType, agent.description].filter(Boolean).join("\n")}
            >
              <SubagentGlyph running={false} className="recap-glyph" />
              <span className="recap-value">
                {agent.agentType}
                {agent.description && <span className="dim">: {agent.description}</span>}
              </span>
              <span className="recap-count">×{agent.count}</span>
            </div>
          ))}
        </>
      )}

      {recap.tools.length > 0 && (
        <div
          className="recap-line"
          title={recap.tools.map((tool) => `${tool.name} ${tool.count}`).join("\n")}
        >
          <span className="recap-label">tools</span>
          <span className="recap-value">
            {recap.tools.map((tool) => `${tool.name} ${tool.count}`).join(" · ")}
          </span>
        </div>
      )}
    </div>
  );
});

/**
 * Every Claude Code session on the machine, grouped by repo.
 *
 * This is the pane that removes the one-window-per-repo problem: the list is
 * global, so a session running in another repo stays visible while you work here.
 * The Rust watcher pushes `sessions://changed`, and a slow interval covers the
 * status field, which ages out on a timer rather than on a file event.
 *
 * Rows are one line each, with live subagent and workflow fan-outs nested under
 * their session. Read, archive and pin state is an overlay in `sessionStore`,
 * not a fact about the transcript.
 */
export const SessionsPane = memo(function SessionsPane({
  activeSessionId,
  sessionOwners,
  onResume,
  onNewSession,
  onSelectRepo,
  activeCwd,
  onGroups,
  onOpenFile,
  onWatchChanges,
  onContinueThread,
}: SessionsPaneProps) {
  const menu = useMenu();
  const threadsApi = useThreads();
  const [groups, setGroups] = useState<ProjectGroup[]>([]);
  /** Only holds groups the user collapsed by hand; everything starts open. */
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  /** Idle is >24h stale and dominates the list, so it is collapsed away by default. */
  const [showIdle, setShowIdle] = useState(false);
  /**
   * Under their repos, or one feed of every session newest first. The feed
   * answers "which one was I just in" when you don't know which repo to look
   * under; remembered, like the order, because it is how you read the rail.
   */
  const [view, setView] = useState<SessionView>(() =>
    readEnum(KEYS.prefs.sessionView, SESSION_VIEWS, "projects"),
  );
  const chooseView = useCallback((next: SessionView) => {
    setView(next);
    writeString(KEYS.prefs.sessionView, next);
  }, []);
  /**
   * Status-and-name, or newest first. Remembered, unlike the filters above:
   * those narrow what is shown and are a question about right now, this is how
   * you read the list and is the same tomorrow.
   */
  const [sort, setSort] = useState<SessionSort>(() =>
    readEnum(KEYS.prefs.sessionSort, SESSION_SORTS, "status"),
  );
  const toggleSort = useCallback(() => {
    setSort((current) => {
      const next: SessionSort = current === "status" ? "recent" : "status";
      writeString(KEYS.prefs.sessionSort, next);
      return next;
    });
  }, []);
  const [showArchived, setShowArchived] = useState(false);
  /** Closed threads, whose sessions otherwise go back under their repos. */
  const [showClosedThreads, setShowClosedThreads] = useState(false);
  /** Thread whose header is an input, from the menu's "Rename". */
  const [renamingThread, setRenamingThread] = useState<string | null>(null);
  /** Session whose title is an input, from the menu's "Rename". */
  const [renamingSession, setRenamingSession] = useState<string | null>(null);
  /** Names written from here, shown until a scan reports them back. */
  const [titleOverrides, setTitleOverrides] = useState<Map<string, string>>(new Map());
  /** Sessions Haiku is naming: `null` while it runs, the error if it failed. */
  const [retitling, setRetitling] = useState<Map<string, string | null>>(new Map());
  /**
   * Per-session override for the fan-out list.
   *
   * The default is "open whenever anything is running under it", which is what
   * you want without asking; this only holds sessions where you disagreed.
   */
  const [fanoutOverride, setFanoutOverride] = useState<Map<string, boolean>>(new Map());
  /** Free-text filter. Empty means the standing toggles alone decide the rows. */
  const [query, setQuery] = useState("");
  const [deep, setDeep] = useState<DeepSearch | null>(null);
  /** Which rung is running, so the note line can name it. */
  const [deepBusy, setDeepBusy] = useState<"literal" | "ask" | null>(null);
  const [deepError, setDeepError] = useState<string | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  /** Sessions whose recap is open, and what has been read for each. */
  const [recapOpen, setRecapOpen] = useState<Set<string>>(new Set());
  const [recaps, setRecaps] = useState<Map<string, RecapState>>(new Map());
  /** Backgrounded commands whose output is open under their row. */
  const [followedTasks, setFollowedTasks] = useState<Set<string>>(new Set());
  const toggleFollowedTask = useCallback((id: string) => {
    setFollowedTasks((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const flags = useFlags();
  const visited = useVisitedRepos();

  /**
   * Stamp the repo the workbench is showing as visited.
   *
   * Keyed on `activeCwd`, so every way into a tree counts the same: the picker,
   * quick-open, a session resume that switched repos, and the launch that
   * restored the last one. A launch re-stamping the remembered repo is the
   * point — the window is showing it, and the row that takes you back to it
   * should not have aged out while the app was closed.
   */
  useEffect(() => {
    visited.recordVisit(activeCwd ?? "");
  }, [activeCwd, visited.recordVisit]);

  /** Guards against overlapping scans when watcher events arrive in bursts. */
  const inFlight = useRef(false);
  /** The scan on show, so one that found nothing new can be dropped. */
  const shownScan = useRef<Scan | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** Latest query, so a sweep that lands late can tell it has been superseded. */
  const queryRef = useRef("");
  /** Query the auto-escalation already fired for; it fires once per query. */
  const autoRan = useRef<string | null>(null);
  /**
   * Bumped per sweep. The result is already checked against `queryRef`; this
   * is for the busy flag and the error, which an older sweep finishing late
   * would otherwise clear or set on behalf of the newer one still running.
   */
  const deepSweep = useRef(0);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const scan = nextScan(shownScan.current, workspaceGroups(await listSessions()), Date.now());
      if (scan === shownScan.current) return;
      shownScan.current = scan;
      setGroups(scan.groups);
      onGroups(scan.groups);
    } catch {
      // Kept, not cleared: one failed scan (a transcript mid-rotation, a slow
      // disk) used to empty the whole sidebar until the next poll. What was
      // listed a moment ago is a better answer than nothing.
    } finally {
      inFlight.current = false;
    }
  }, [onGroups]);

  // Drop overrides the scan has caught up with, so a later rename from
  // elsewhere (CLI `/rename`, a chat tab) is not shadowed by a stale one.
  useEffect(() => {
    setTitleOverrides((current) => {
      if (current.size === 0) return current;
      const next = new Map(current);
      for (const group of groups) {
        for (const session of group.sessions) {
          if (next.get(session.id) === session.title) next.delete(session.id);
        }
      }
      return next.size === current.size ? current : next;
    });
    // On the overrides too: one set after the scan that already carries its
    // title has no new `groups` coming to be checked against.
  }, [groups, titleOverrides]);

  const showTitle = useCallback((sessionId: string, title: string) => {
    setTitleOverrides((current) => new Map(current).set(sessionId, title));
    void refresh();
  }, [refresh]);

  const commitSessionRename = useCallback(
    (session: SessionMeta, value: string | null) => {
      setRenamingSession(null);
      const title = value?.trim();
      if (!title || title === (titleOverrides.get(session.id) ?? session.title)) return;
      renameSession(session.id, title).then(
        () => showTitle(session.id, title),
        (error) => setRetitling((current) => new Map(current).set(session.id, String(error))),
      );
    },
    [showTitle, titleOverrides],
  );

  /** Have Haiku name the session again from everything typed in it so far. */
  const retitle = useCallback(
    (session: SessionMeta) => {
      if (retitling.get(session.id) === null) return;
      setRetitling((current) => new Map(current).set(session.id, null));
      retitleSession(session.id).then(
        (title) => {
          setRetitling((current) => {
            const next = new Map(current);
            next.delete(session.id);
            return next;
          });
          showTitle(session.id, title);
        },
        (error) => setRetitling((current) => new Map(current).set(session.id, String(error))),
      );
    },
    [retitling, showTitle],
  );

  useEffect(() => {
    void refresh();
    const unlisten = onSessionsChanged(() => void refresh());
    // Status decays with wall-clock time, so poll independently of file events.
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => {
      void unlisten.then((fn) => fn());
      window.clearInterval(timer);
    };
  }, [refresh]);

  // Opening a session marks it read. Marked passive: "its pane is open" is
  // weaker evidence than a deliberate open, so it must not clear an explicit
  // "mark unread".
  //
  // Only the open counts. New activity on a session that was already open stays
  // unread until you click its row: being the open pane is not proof you saw a
  // turn end, and jumping to the next finished session used to lose it for good.
  const watched = useMemo(() => {
    if (!activeSessionId) return null;
    for (const group of groups) {
      const open = group.sessions.find((session) => session.id === activeSessionId);
      if (open) return open;
    }
    return null;
  }, [activeSessionId, groups]);
  const watchedRef = useRef(watched);
  watchedRef.current = watched;
  const flagsRef = useRef(flags);
  flagsRef.current = flags;
  const openId = watched?.id ?? null;
  useEffect(() => {
    const session = watchedRef.current;
    if (session?.id === openId && session) flagsRef.current.markSeen(session, { passive: true });
  }, [openId]);

  const terms = useMemo(() => queryTerms(query), [query]);
  const searching = terms.length > 0;

  /** One searchable string per session, rebuilt only when a scan lands. */
  const haystacks = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of groups) {
      for (const session of group.sessions) {
        map.set(session.id, sessionHaystack(session, group));
      }
    }
    return map;
  }, [groups]);

  /**
   * How many sessions the scan found per repo, filters ignored.
   *
   * A visited repo whose sessions are all hidden still gets a header row, and
   * the row has to say which of the two things it is: a tree with nothing in it
   * yet, or one whose sessions the toggles are holding back.
   */
  const scannedCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of groups) counts.set(group.cwd, group.sessions.length);
    return counts;
  }, [groups]);

  /**
   * Transcript hits, but only while they still answer the query in the box.
   *
   * Gated rather than cleared, so editing a query back to what it was reuses the
   * sweep instead of paying for it twice.
   */
  const activeHits = useMemo(
    () => (deep && deep.query === query.trim() ? deep.hits : null),
    [deep, query],
  );

  /**
   * Haiku's answer, while the box still holds the question it answered. Typing
   * one more character drops back to the filter; deleting it brings the answer
   * back without asking again.
   */
  const activeAnswer = useMemo(
    () => (asked && asked.query === query.trim() ? asked.answer : null),
    [asked, query],
  );

  /** Why each answered session is in the list, keyed by session id. */
  const askReasons = useMemo(
    () => (activeAnswer ? new Map(activeAnswer.hits.map((hit) => [hit.id, hit.reason])) : null),
    [activeAnswer],
  );

  /** Sessions the metadata filter alone matched — rung one, and what decides
      whether rung two escalates on its own. */
  const localCount = useMemo(() => {
    if (!searching) return 0;
    let count = 0;
    for (const [, haystack] of haystacks) {
      if (matchesTerms(haystack, terms)) count += 1;
    }
    return count;
  }, [haystacks, terms, searching]);

  const metaById = useMemo(() => {
    const map = new Map<string, SessionMeta>();
    for (const group of groups) for (const session of group.sessions) map.set(session.id, session);
    return map;
  }, [groups]);

  /**
   * Threads shown as groups of their own, above the repos. A session in one of
   * these is listed under the thread and not under its repo: one row per
   * session, wherever it is most useful. Closed threads let their sessions go
   * back to their repos, and age out with them, unless asked to show.
   */
  const shownThreads = useMemo(
    () => threadsApi.threads.filter((t) => t.status !== "done" || showClosedThreads),
    [threadsApi.threads, showClosedThreads],
  );

  const threadedIds = useMemo(
    () => new Set(shownThreads.flatMap((t) => t.sessions.map((s) => s.id))),
    [shownThreads],
  );

  /**
   * Each shown thread with its sessions resolved to scanned rows, newest first.
   * The standing toggles do not apply: a thread is your statement that this
   * work matters, which outranks "it has been quiet for a day". A query does.
   */
  const threadGroups = useMemo(() => {
    return shownThreads
      .map((thread) => {
        const members = thread.sessions
          .map((s) => metaById.get(s.id))
          .filter((m): m is SessionMeta => m !== undefined)
          .filter(
            (m) =>
              !searching ||
              matchesTerms(haystacks.get(m.id) ?? "", terms) ||
              activeHits?.has(m.id) === true,
          )
          .sort((a, b) => b.lastActivityMs - a.lastActivityMs);
        return { thread, members };
      })
      .filter(
        ({ thread, members }) =>
          !searching ||
          members.length > 0 ||
          matchesTerms(`${thread.title} ${thread.note}`.toLowerCase(), terms),
      );
  }, [shownThreads, metaById, searching, haystacks, terms, activeHits]);

  // Visits in workspace form. Keyed on `groups` too: the aliases arrive with repo
  // discovery, after the first scan, and the next rescan is what picks them up.
  const visits = useMemo(
    () => mergeVisits(visited.visits, workspacePath),
    [visited.visits, groups],
  );

  const visible = useMemo(() => {
    const keep = (session: SessionMeta) => {
      if (threadedIds.has(session.id)) return false;
      // A query overrides the standing toggles, archived and idle included: the
      // row hidden because it is old is exactly the row a search is for.
      if (searching) {
        return (
          matchesTerms(haystacks.get(session.id) ?? "", terms) ||
          activeHits?.has(session.id) === true
        );
      }
      // A pin is the standing answer to every one of these questions: it is
      // what you say about the session you want to find without remembering it.
      if (flags.isPinned(session.id)) return true;
      if (flags.isArchived(session.id) && !showArchived) return false;
      return showIdle || flags.effectiveStatus(session) !== "idle";
    };
    const scanned = groups
      .map((group) => ({
        ...group,
        sessions: pinnedFirst(
          sortSessions(group.sessions.filter(keep), flags.effectiveStatus, sort),
          flags.isPinned,
        ),
      }))
      .filter((group) => group.sessions.length > 0);
    // Repos you were in that the scan cannot account for — no session there, or
    // none that survived the filters.
    const placeholders = visitedPlaceholders(
      visits,
      scanned.map((group) => group.cwd),
      { now: Date.now(), includeIdle: showIdle || searching },
    ).filter(
      (group) => !searching || matchesTerms(`${group.label} ${group.cwd}`.toLowerCase(), terms),
    );
    return withPlaceholders(scanned, placeholders);
  }, [
    groups,
    showIdle,
    showArchived,
    sort,
    flags,
    searching,
    terms,
    haystacks,
    activeHits,
    visits,
    threadedIds,
  ]);

  /**
   * The recent view: every session in one list, newest watermark first, each
   * with the repo it belongs to. Threads and pins do not reorder it and idle
   * rows stay in, because the whole point is "what did I touch last" — the
   * age stamp already says how stale the bottom of the list is. Archived rows
   * are still held back unless asked for, and a query narrows it the same way.
   */
  const feed = useMemo(() => {
    if (view !== "recent") return [];
    const rows: { session: SessionMeta; group: ProjectGroup }[] = [];
    for (const group of groups) {
      for (const session of group.sessions) {
        const keep = searching
          ? matchesTerms(haystacks.get(session.id) ?? "", terms) ||
            activeHits?.has(session.id) === true
          : flags.isPinned(session.id) || !flags.isArchived(session.id) || showArchived;
        if (keep) rows.push({ session, group });
      }
    }
    return rows.sort(
      (a, b) =>
        b.session.lastActivityMs - a.session.lastActivityMs ||
        a.session.id.localeCompare(b.session.id),
    );
  }, [view, groups, searching, haystacks, terms, activeHits, flags, showArchived]);

  /**
   * The answered sessions as rows, in Haiku's order. One flat list in either
   * view: the order is the answer, and spreading it across repo groups would
   * throw that away. An id the scan does not know (a transcript gone since the
   * index read it) is dropped.
   */
  const answered = useMemo(() => {
    if (!activeAnswer) return null;
    const rowOf = new Map<string, { session: SessionMeta; group: ProjectGroup }>();
    for (const group of groups) {
      for (const session of group.sessions) rowOf.set(session.id, { session, group });
    }
    return activeAnswer.hits.flatMap((hit) => {
      const row = rowOf.get(hit.id);
      return row ? [row] : [];
    });
  }, [activeAnswer, groups]);

  /** Rows the query actually produced, for the header count. */
  const matchedCount = useMemo(
    () =>
      answered
        ? answered.length
        : view === "recent"
          ? feed.length
          : visible.reduce((total, group) => total + group.sessions.length, 0),
    [answered, view, feed, visible],
  );

  /** Every scanned session, archived included — `tally.total` excludes those,
      and a search that matches an archived row must not read as 5/3. */
  const totalSessions = useMemo(
    () => groups.reduce((total, group) => total + group.sessions.length, 0),
    [groups],
  );

  /** Run a transcript sweep for the words in the box, as typed. */
  const runDeep = useCallback(async () => {
    const raw = query.trim();
    if (!raw) return;
    const sweep = ++deepSweep.current;
    const current = () => sweep === deepSweep.current;
    setDeepBusy("literal");
    setDeepError(null);
    try {
      const hits = await searchSessions(raw, false, DEEP_SEARCH_LIMIT);
      // The box may have moved on while the corpus was being swept; a result
      // set for a query nobody is asking any more is dropped, not shown.
      if (queryRef.current.trim() !== raw) return;
      setDeep({ query: raw, hits: new Map(hits.map((hit) => [hit.id, hit])) });
    } catch (error) {
      if (current()) setDeepError(String(error));
    } finally {
      if (current()) setDeepBusy(null);
    }
  }, [query]);

  /**
   * Ask the box's line as a question. Shares the sweep counter with `runDeep`,
   * and unlike a sweep's hits an answer only lands while it is still the
   * newest request: asking for the transcripts instead, mid-answer, means the
   * ranked list is no longer what you want to see.
   */
  const runAsk = useCallback(async () => {
    const raw = query.trim();
    if (!raw) return;
    const sweep = ++deepSweep.current;
    const current = () => sweep === deepSweep.current;
    setDeepBusy("ask");
    setDeepError(null);
    try {
      const answer = await askSessions(raw);
      if (!current() || queryRef.current.trim() !== raw) return;
      setAsked({ query: raw, answer });
    } catch (error) {
      if (current()) setDeepError(String(error));
    } finally {
      if (current()) setDeepBusy(null);
    }
  }, [query]);

  /** The transcripts button: the filter's view, with the sweep's hits in it. */
  const showTranscripts = useCallback(() => {
    setAsked(null);
    if (deep?.query !== query.trim()) void runDeep();
  }, [deep, query, runDeep]);

  // A new line retires whatever was running for the old one: its result was
  // going to be dropped anyway, and leaving its busy flag up would say "asking"
  // over a query nobody asked, and hold back the controls and the auto-sweep
  // for the one you did type until the old call came back.
  useEffect(() => {
    queryRef.current = query;
    deepSweep.current += 1;
    setDeepBusy(null);
    setDeepError(null);
  }, [query]);

  // Escalate on the pane's behalf only when rung one found literally nothing:
  // typing in a filter box has to stay free, but a filter box that shows an
  // empty list while the words are sitting in a transcript is just wrong.
  useEffect(() => {
    const raw = query.trim();
    if (raw.length < AUTO_DEEP_MIN_CHARS || terms.length > AUTO_DEEP_MAX_TERMS) return;
    if (localCount > 0 || deepBusy || autoRan.current === raw) return;
    // Already answered: the ranked list is showing, and a sweep under it would
    // be work nobody sees.
    if (deep?.query === raw || asked?.query === raw) return;
    const timer = window.setTimeout(() => {
      autoRan.current = raw;
      void runDeep();
    }, AUTO_DEEP_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query, terms, localCount, deep, asked, deepBusy, runDeep]);

  /**
   * Header tallies, counted over unarchived sessions only.
   *
   * Archiving a row is a statement that it should stop asking for attention, so
   * it would be perverse for it to keep contributing to the counts.
   */
  const tally = useMemo(() => {
    let live = 0;
    let needsYou = 0;
    let review = 0;
    let total = 0;
    for (const group of groups) {
      for (const session of group.sessions) {
        if (flags.isArchived(session.id)) continue;
        total += 1;
        const status = flags.effectiveStatus(session);
        if (status === "active" || status === "awaiting") live += 1;
        if (status === "awaiting") needsYou += 1;
        if (status === "pendingReview") review += 1;
      }
    }
    return { live, needsYou, review, total };
  }, [groups, flags]);

  /** The session last scrolled into view, so a rescan does not do it again. */
  const revealed = useRef<string | null>(null);

  // Keep the attached session visible when it changes out from under the scroll.
  // Once per session: rescans land every few seconds, and re-revealing on each
  // one dragged the list back to the attached row while you scrolled away from
  // it, which a search full of rows above it made impossible to escape.
  useEffect(() => {
    if (!activeSessionId || revealed.current === activeSessionId) return;
    // Qualified: the repo row above carries `data-selected` too and comes first
    // in document order, so the bare selector scrolled the group header into
    // view and left the session row wherever it already was.
    const row = bodyRef.current?.querySelector('.session-row[data-selected="true"]');
    if (!row) return; // not scanned yet; a later scan retries
    row.scrollIntoView({ block: "nearest" });
    revealed.current = activeSessionId;
  }, [activeSessionId, groups]);

  const toggleGroup = (dirName: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(dirName)) next.delete(dirName);
      else next.add(dirName);
      return next;
    });

  const toggleFanout = (id: string, openByDefault: boolean) =>
    setFanoutOverride((current) => {
      const next = new Map(current);
      next.set(id, !(current.get(id) ?? openByDefault));
      return next;
    });

  const openSession = useCallback(
    (session: SessionMeta, anchor?: number) => {
      flags.markSeen(session);
      onResume(session, anchor);
    },
    [flags, onResume],
  );

  /**
   * The words the sweep actually looked for, which is what a snippet paints.
   *
   * Not `terms`: a sweep is sent the raw query as one string and splits it in
   * Rust, and the hits it returned belong to `deep.query`, which is not always
   * what the box says now. `queryTerms` is the same split Rust performs, which
   * is what makes the marks land on exactly what matched.
   */
  const hitTerms = useMemo(() => (deep ? queryTerms(deep.query) : terms), [deep, terms]);

  const loadRecap = useCallback(async (session: SessionMeta) => {
    setRecaps((current) => {
      const next = new Map(current);
      next.set(session.id, {
        recap: current.get(session.id)?.recap ?? null,
        loading: true,
        error: null,
      });
      return next;
    });
    try {
      const recap = await sessionRecap(session.file);
      setRecaps((current) => new Map(current).set(session.id, { recap, loading: false, error: null }));
    } catch (error) {
      setRecaps((current) => {
        const next = new Map(current);
        next.set(session.id, {
          recap: current.get(session.id)?.recap ?? null,
          loading: false,
          error: String(error),
        });
        return next;
      });
    }
  }, []);

  const toggleRecap = useCallback(
    (session: SessionMeta) => {
      const open = recapOpen.has(session.id);
      setRecapOpen((current) => {
        const next = new Set(current);
        if (open) next.delete(session.id);
        else next.add(session.id);
        return next;
      });
      // Re-read on every open rather than once: the Rust scan resumes from a
      // byte offset, so a session that has said more since costs only its new
      // bytes and one that has not costs nothing at all.
      if (!open) void loadRecap(session);
    },
    [recapOpen, loadRecap],
  );

  /** The pane's own toggles, ending every menu in here. */
  const paneEntries = useCallback(
    (): MenuEntry[] => [
      { label: "Refresh", run: () => void refresh() },
      "separator",
      { label: "Include Idle", checked: showIdle, run: () => setShowIdle((v) => !v) },
      {
        label: `Include Archived (${flags.archivedCount})`,
        checked: showArchived,
        run: () => setShowArchived((v) => !v),
      },
      "separator",
      {
        label: "Show Closed Threads",
        checked: showClosedThreads,
        run: () => setShowClosedThreads((v) => !v),
      },
      "separator",
      { label: "Order by Time", checked: sort === "recent", run: toggleSort },
      "separator",
      {
        label: "Mark All as Read",
        run: () => flags.markAllSeen(groups.flatMap((group) => group.sessions)),
      },
    ],
    [
      refresh,
      showIdle,
      showArchived,
      showClosedThreads,
      sort,
      toggleSort,
      flags,
      groups,
    ],
  );

  /**
   * Thread membership, from the row: the one place a session is picked up into
   * the long-lived work it belongs to. Closed threads are not offered as
   * targets; reopening one is a decision made on the thread itself.
   */
  const threadEntries = useCallback(
    (session: SessionMeta): MenuEntry[] => {
      const { threads, startFromSession, addSession, removeSession } = threadsApi;
      const member = threadsOf(threads, session.id);
      const targets = threads.filter(
        (t) => t.status !== "done" && !member.some((m) => m.id === t.id),
      );
      return [
        { label: "Start Thread from Session", run: () => void startFromSession(session) },
        targets.length > 0 && {
          label: "Add to Thread",
          items: targets.map((t) => ({
            label: t.title,
            run: () => void addSession(t.id, session),
          })),
        },
        ...member.map((t) => ({
          label: `Remove from “${t.title}”`,
          run: () => void removeSession(t.id, session.id),
        })),
      ];
    },
    [threadsApi],
  );

  const sessionMenu = useCallback(
    (session: SessionMeta): MenuEntry[] => {
      const archived = flags.isArchived(session.id);
      const pinned = flags.isPinned(session.id);
      const unread = flags.isMarkedUnread(session.id);
      const cwd = session.cwd ?? "";
      return [
        { header: titleOverrides.get(session.id) ?? session.title ?? session.id },
        { label: "Open Session", run: () => openSession(session) },
        { label: "Rename", run: () => setRenamingSession(session.id) },
        { label: "Rename with Haiku", run: () => retitle(session) },
        cwd && { label: "Switch to this Repo", run: () => onSelectRepo(cwd) },
        cwd && {
          label: "New Session in this Repo",
          accelerator: CHORD.newSession,
          run: () => onNewSession(cwd),
        },
        "separator",
        {
          label: unread ? "Mark as Read" : "Mark as Unread",
          run: () => (unread ? flags.markSeen(session) : flags.markUnread(session.id)),
        },
        {
          label: pinned ? "Unpin" : "Pin to Top",
          run: () => flags.setPinned(session.id, !pinned),
        },
        {
          label: archived ? "Unarchive" : "Archive",
          run: () => flags.setArchived(session.id, !archived),
        },
        "separator",
        ...threadEntries(session),
        "separator",
        {
          label: recapOpen.has(session.id) ? "Hide What Was Done" : "What Was Done",
          run: () => toggleRecap(session),
        },
        // Separate from the recap on purpose: that reads the transcript and
        // says what the session *did*, this reads git and shows what the code
        // says now — including the edits no tool call names.
        cwd && { label: "Watch Changes", run: () => onWatchChanges(session) },
        { label: "Copy Session Id", run: () => void copyText(session.id) },
        session.title && { label: "Copy Title", run: () => void copyText(session.title ?? "") },
        cwd && { label: "Copy Working Directory", run: () => void copyText(cwd) },
        session.file && {
          label: "Reveal Transcript",
          run: () => void revealPath(session.file),
        },
        "separator",
        ...paneEntries(),
      ];
    },
    [
      flags,
      openSession,
      onSelectRepo,
      onNewSession,
      onWatchChanges,
      paneEntries,
      recapOpen,
      retitle,
      titleOverrides,
      toggleRecap,
      threadEntries,
    ],
  );

  const repoMenu = useCallback(
    (group: ProjectGroup): MenuEntry[] => [
      { header: group.cwd },
      { label: "Switch to this Repo", run: () => onSelectRepo(group.cwd) },
      {
        label: "New Session in this Repo",
        accelerator: CHORD.newSession,
        run: () => onNewSession(group.cwd),
      },
      {
        label: collapsed.has(group.dirName) ? "Expand" : "Collapse",
        run: () => toggleGroup(group.dirName),
      },
      // Only a visited-repo row can be dismissed, and only because nothing on
      // disk backs it. A group with sessions is there because the transcripts
      // are, and forgetting the visit would not remove it.
      group.sessions.length === 0 && {
        label: "Forget this Repo",
        // Every key that names this tree, physical form included, or the row
        // comes straight back from the one left behind.
        run: () => {
          for (const path of Object.keys(visited.visits)) {
            if (workspacePath(path) === group.cwd) visited.forget(path);
          }
        },
      },
      "separator",
      { label: "Copy Path", run: () => void copyText(group.cwd) },
      { label: "Reveal in File Manager", run: () => void revealPath(group.cwd) },
      "separator",
      ...paneEntries(),
    ],
    [onSelectRepo, onNewSession, collapsed, paneEntries, visited.forget, visited.visits],
  );

  const agentRow = (agent: RunningAgent, session: SessionMeta, nested: boolean) => (
    <div
      key={agent.id}
      className="subagent-row"
      data-nested={nested}
      onClick={() => openSession(session)}
      title={[
        agent.description || "(no description)",
        `type: ${agent.agentType}`,
        `last write ${shortAge(agent.mtimeMs)} ago`,
        agent.filePath,
      ].join("\n")}
    >
      <SubagentGlyph running />
      <span className="title">{agent.description || agent.agentType}</span>
      {agent.description && <span className="agent-type">{agent.agentType}</span>}
    </div>
  );

  /**
   * A command the session backgrounded and has not been told finished. Sits
   * beside the agent rows because it answers the same question — what is this
   * session still doing — from the other direction: the task's own output
   * file rather than a sidechain log.
   */
  const taskRow = (task: BackgroundTask, session: SessionMeta) => (
    <Fragment key={task.id}>
      <div
        className="task-row"
        onClick={() => openSession(session)}
        title={[
          task.label || task.id,
          "backgrounded command, still running",
          `output last written ${shortAge(task.mtimeMs)} ago`,
          task.outputPath,
        ].join("\n")}
      >
        <BackgroundTaskGlyph />
        <span className="title">{task.label || task.id}</span>
        <span className="agent-type">{task.id}</span>
        <button
          type="button"
          className="task-follow"
          aria-pressed={followedTasks.has(task.id)}
          title={followedTasks.has(task.id) ? "Stop following" : "Follow output"}
          onClick={(event) => {
            event.stopPropagation();
            toggleFollowedTask(task.id);
          }}
        >
          {followedTasks.has(task.id) ? "▾" : "▸"}
        </button>
      </div>
      {followedTasks.has(task.id) && (
        <div className="task-follow-view">
          <OutputFollow
            path={task.outputPath}
            label={task.label || task.id}
            onClose={() => toggleFollowedTask(task.id)}
          />
        </div>
      )}
    </Fragment>
  );

  /** One session's row and everything that hangs off it: hits, recap, fan-out. */
  const renderSession = (
    session: SessionMeta,
    groupCwd: string,
    repoLabel?: string,
    askRank?: number,
  ) => {
    const status = flags.effectiveStatus(session);
    const hit = activeHits?.get(session.id) ?? null;
    const askReason = askReasons?.get(session.id) ?? null;
    const showRecap = recapOpen.has(session.id);
    const markedUnread = flags.isMarkedUnread(session.id);
    const archived = flags.isArchived(session.id);
    const pinned = flags.isPinned(session.id);
    const agents = session.runningAgents ?? [];
    const workflows = session.runningWorkflows ?? [];
    const tasks = session.backgroundTasks ?? [];
    const workflowAgents = workflows.reduce((n, w) => n + w.agents.length, 0);
    const fanout = agents.length + workflowAgents;
    // Agents and backgrounded commands expand from the same
    // twisty: both answer what the session is still doing.
    const working = fanout + tasks.length;
    const workingLabel = [
      fanout > 0 ? `${fanout} agent${fanout === 1 ? "" : "s"} writing now` : null,
      tasks.length > 0
        ? `${tasks.length} backgrounded command${tasks.length === 1 ? "" : "s"} running`
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const showFanout = working > 0 && (fanoutOverride.get(session.id) ?? true);
    const heat = heatLevel(session);
    // Owned elsewhere: the row still opens, it just opens over
    // there. Marked in that window's own colour, which is the
    // colour of its status bar — the mark and the place it sends
    // you are the same thing.
    const owner = sessionOwners.get(session.id);
    const elsewhere = owner && owner !== windowLabel() ? owner : null;
    const title = titleOverrides.get(session.id) ?? session.title;
    const naming = retitling.has(session.id) && retitling.get(session.id) === null;
    const namingError = retitling.get(session.id) ?? null;
    return (
      <Fragment key={session.id}>
        <div
          className="session-row"
          data-status={status}
          data-selected={activeSessionId === session.id}
          data-warm={status === "finished" && flags.isRecentlyChecked(session.id)}
          data-unread={markedUnread || status === "pendingReview"}
          data-archived={archived}
          data-pinned={pinned}
          onClick={() => openSession(session)}
          onContextMenu={(event) =>
            menu.openContextMenu(event, sessionMenu(session))
          }
          title={[
            title ?? session.id,
            session.lastPrompt,
            hit ? `${hit.matchCount} transcript match${hit.matchCount === 1 ? "" : "es"}` : null,
            `${status} · ${shortAge(session.lastActivityMs)} ago`,
            workingLabel || null,
            elsewhere ? `running in ${windowName(elsewhere)}. Click to raise it` : null,
            pinned ? "pinned, kept through every filter" : null,
            ...threadsOf(threadsApi.threads, session.id).map(
              (t) => `thread: ${t.title}`,
            ),
            markedUnread ? "marked unread" : null,
            session.gitBranch,
            `${session.messageCount}${session.messageCountExact ? "" : "+"} msg`,
            session.id,
          ]
            .filter(Boolean)
            .join("\n")}
        >
          {working > 0 ? (
            <span
              className="twisty"
              onClick={(event) => {
                event.stopPropagation();
                toggleFanout(session.id, true);
              }}
              title={workingLabel}
            >
              {showFanout ? "▾" : "▸"}
            </span>
          ) : (
            <span className="twisty" />
          )}
          <StatusGlyph status={status} />
          {/* Named by title only, never the last prompt: the
              title pipeline (derived at start, Haiku upgrade,
              manual rename) is the single source of names. */}
          {renamingSession === session.id ? (
            <SessionTitleInput
              title={title ?? ""}
              onDone={(value) => commitSessionRename(session, value)}
            />
          ) : (
            <span className="title" data-naming={naming}>
              {title ?? session.id.slice(0, 8)}
            </span>
          )}
          {working > 0 && !showFanout && (
            <span className="agent-count" title={workingLabel}>
              {fanout > 0 && `${fanout}⚙`}
              {tasks.length > 0 && `${tasks.length}❯`}
            </span>
          )}
          {/* Wrapped rather than titled directly: a `title`
              attribute on an <svg> is not a tooltip. */}
          {pinned && (
            <span className="pin-marker" title="Pinned to the top of this repo">
              <PinIcon />
            </span>
          )}
          {(markedUnread || status === "pendingReview") && (
            <span
              className="unread-dot"
              title={markedUnread ? "Marked unread" : "Unseen since it finished"}
            />
          )}
          {heat >= 0 && (
            <span className="heat-badge" title={HEAT_TOOLTIPS[heat]}>
              {HEAT_BADGES[heat]}
            </span>
          )}
          {elsewhere && (
            <span
              className="window-dot"
              style={{ background: windowTint(elsewhere) }}
              title={`Running in ${windowName(elsewhere)}. Click to raise it`}
            />
          )}
          {repoLabel && (
            <span className="repo-tag" title={session.cwd ?? groupCwd}>
              {repoLabel}
            </span>
          )}
          <span className="age">{shortAge(session.lastActivityMs)}</span>
          <span className="row-actions">
            <button
              className="toggle-button icon-button"
              data-active={naming}
              data-error={namingError !== null}
              disabled={naming}
              onClick={(event) => {
                event.stopPropagation();
                retitle(session);
              }}
              title={
                namingError
                  ? `Naming failed: ${namingError}. Click to ask Haiku again`
                  : naming
                    ? "Haiku is naming this session…"
                    : "Rename with Haiku, from everything asked in it so far"
              }
            >
              <RetitleIcon />
            </button>
            <button
              className="toggle-button icon-button"
              data-active={pinned}
              onClick={(event) => {
                event.stopPropagation();
                flags.setPinned(session.id, !pinned);
              }}
              title={pinned ? "Unpin" : "Pin to the top, through every filter"}
            >
              {pinned ? <UnpinIcon /> : <PinIcon />}
            </button>
            <button
              className="toggle-button icon-button"
              onClick={(event) => {
                event.stopPropagation();
                if (markedUnread) flags.markSeen(session);
                else flags.markUnread(session.id);
              }}
              title={markedUnread ? "Mark read" : "Mark unread"}
            >
              {markedUnread ? <ReadToggleIcon /> : <UnreadToggleIcon />}
            </button>
            <button
              className="toggle-button icon-button"
              onClick={(event) => {
                event.stopPropagation();
                flags.setArchived(session.id, !archived);
              }}
              title={archived ? "Unarchive" : "Archive"}
            >
              {archived ? <UnarchiveIcon /> : <ArchiveIcon />}
            </button>
          </span>
        </div>
        {/* Why Haiku picked this row as an answer: a reason
            rather than a quote, so it is not a click into the
            transcript. The row above opens the session. */}
        {askReason && (
          <div className="match-row ask-reason" title={askReason}>
            <span className="match-count">{askRank}</span>
            <span className="match-text">{askReason}</span>
          </div>
        )}
        {/* Why this row is here, and where in the session to
            find it: one row per matching turn, each one a click
            away from the conversation around it. Listing them all
            rather than only the first is what makes a result
            scannable — the first match is rarely the one that
            tells you this is the session you meant. */}
        {hit?.snippets.map((snippet, index) => (
          <div
            key={`${snippet.offset}-${index}`}
            className="match-row"
            data-role={snippet.role}
            onClick={(event) => {
              event.stopPropagation();
              openSession(session, snippet.offset);
            }}
            title={[
              snippet.text,
              snippet.role === "user" ? "you said this" : "claude said this",
              "Click to open the session at this turn.",
              index === 0 && hit.matchCount > hit.snippets.length
                ? `${hit.matchCount} matching turns in all`
                : null,
            ]
              .filter(Boolean)
              .join("\n\n")}
          >
            {/* The count sits on the first row only, but the
                column is held on all of them so the snippets
                stay aligned under each other. */}
            <span className="match-count">
              {index === 0 ? `${hit.matchCount}×` : ""}
            </span>
            <span className="match-text">
              {markTerms(snippet.text, hitTerms).map((segment, at) =>
                segment.hit ? (
                  <mark key={at} className="search-hit">
                    {segment.text}
                  </mark>
                ) : (
                  <span key={at}>{segment.text}</span>
                ),
              )}
            </span>
          </div>
        ))}
        {showRecap && (
          <RecapBlock
            state={recaps.get(session.id)}
            cwd={session.cwd ?? groupCwd}
            onOpenFile={onOpenFile}
          />
        )}
        {showFanout && (
          <>
            {tasks.map((task) => taskRow(task, session))}
            {agents.map((agent) => agentRow(agent, session, false))}
            {workflows.map((workflow) => (
              <Fragment key={workflow.runId}>
                <div
                  className="workflow-row"
                  onClick={() => openSession(session)}
                  title={[
                    `workflow ${workflow.name ?? workflow.runId}`,
                    workflow.phase ? `phase: ${workflow.phase}` : null,
                    `${workflow.agents.length} writing now`,
                    workflow.agentCount
                      ? `${workflow.agentCount} spawned over the run`
                      : null,
                    workflow.jsonPath,
                  ]
                    .filter(Boolean)
                    .join("\n")}
                >
                  <WorkflowGlyph />
                  <span className="title">{workflow.name ?? workflow.runId}</span>
                  <span className="agent-type">
                    {workflow.agents.length}⚡
                    {workflow.phase ? ` ${workflow.phase}` : ""}
                  </span>
                </div>
                {workflow.agents.map((agent) => agentRow(agent, session, true))}
              </Fragment>
            ))}
          </>
        )}
      </Fragment>
    );
  };

  const saveThread = threadsApi.save;

  const threadMenu = (thread: Thread): MenuEntry[] => [
    { header: thread.title },
    { label: "Continue in a New Session", run: () => onContinueThread(thread, metaById) },
    { label: "Rename", run: () => setRenamingThread(thread.id) },
    {
      label: collapsed.has(`thread:${thread.id}`) ? "Expand" : "Collapse",
      run: () => toggleGroup(`thread:${thread.id}`),
    },
    "separator",
    thread.status !== "open" && {
      label: "Reopen",
      run: () => void saveThread(withStatus(thread, "open")),
    },
    thread.status === "open" && {
      label: "Mark Blocked",
      run: () => void saveThread(withStatus(thread, "blocked")),
    },
    thread.status !== "done" && {
      label: "Close Thread",
      run: () => void saveThread(withStatus(thread, "done")),
    },
    "separator",
    { label: "Copy as Markdown", run: () => void copyText(threadAsMarkdown(thread)) },
    {
      label: "Reveal Thread File",
      run: () => void threadPath(thread.id).then((path) => revealPath(path)),
    },
    "separator",
    ...paneEntries(),
  ];

  const renderThread = ({ thread, members }: { thread: Thread; members: SessionMeta[] }) => {
    const key = `thread:${thread.id}`;
    const isCollapsed = collapsed.has(key) && !searching;
    return (
      <div key={key}>
        <ThreadHeader
          thread={thread}
          collapsed={isCollapsed}
          badge={groupSummary(members.map((m) => flags.effectiveStatus(m)))}
          onToggle={() => toggleGroup(key)}
          onContinue={() => onContinueThread(thread, metaById)}
          onContextMenu={(event) => menu.openContextMenu(event, threadMenu(thread))}
          renaming={renamingThread === thread.id}
          onRename={(title) => {
            setRenamingThread(null);
            if (title !== null) {
              const edited = withTitle(thread, title);
              if (edited !== thread) void saveThread(edited);
            }
          }}
        />
        {!isCollapsed && (
          <>
            <ThreadNote
              note={thread.note}
              onSave={(note) => saveThread(withNote(thread, note))}
            />
            {members.map((session) => renderSession(session, session.cwd ?? ""))}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="sidebar-section" style={{ flex: 1 }}>
      <div
        className="pane-header"
        onContextMenu={(event) => menu.openContextMenu(event, paneEntries())}
      >
        <span>Sessions</span>
        <span
          className="count"
          title={
            searching
              ? `${matchedCount} of ${totalSessions} sessions match`
              : `${tally.needsYou} asking · ${tally.review} to review · ${tally.live} live · ${tally.total} total`
          }
        >
          {searching ? (
            `${matchedCount} of ${totalSessions}`
          ) : (
            // The panel above has the breakdown; this is how long the list is.
            tally.total
          )}
        </span>
        <div className="actions">
          {/* How the rows read, not which rows there are: by project is the
              default, recent is the one feed for "which was I just in". */}
          <span className="view-tabs" role="tablist">
            <button
              className="toggle-button"
              role="tab"
              aria-selected={view === "projects"}
              data-active={view === "projects"}
              onClick={() => chooseView("projects")}
              title="Sessions under their projects"
            >
              Projects
            </button>
            <button
              className="toggle-button"
              role="tab"
              aria-selected={view === "recent"}
              data-active={view === "recent"}
              onClick={() => chooseView("recent")}
              title="Every session in one list, last activity first"
            >
              Recent
            </button>
          </span>
          <button
            className="toggle-button icon-button"
            data-active={showArchived}
            onClick={() => setShowArchived((v) => !v)}
            title={`Include archived sessions (${flags.archivedCount})`}
          >
            <ArchiveIcon />
          </button>
          <button
            className="toggle-button icon-button"
            onClick={() => flags.markAllSeen(groups.flatMap((group) => group.sessions))}
            title="Mark all as read"
          >
            <MarkAllReadIcon />
          </button>
          <button
            className="toggle-button icon-button"
            onClick={() => void refresh()}
            title="Refresh"
          >
            <RefreshIcon />
          </button>
        </div>
      </div>
      <div className="pane-search">
        <SearchIcon className="pane-search-icon" />
        <input
          value={query}
          placeholder="Filter sessions"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setQuery("");
            } else if (event.key === "Enter") {
              event.preventDefault();
              // Each ask is two model calls that cannot be cancelled once
              // started: a held key or a second press must not queue more.
              if (event.repeat || deepBusy === "ask") return;
              void runAsk();
            }
          }}
          title={
            'Words match titles, prompts, branches, repos and ids. Quote a "phrase" to keep it whole. ' +
            "Enter asks instead: the whole line is read as a question, and Haiku ranks the sessions that answer it " +
            "(it is sent excerpts of the likeliest few dozen)."
          }
        />
        {query && (
          <button
            className="toggle-button icon-button"
            onClick={() => setQuery("")}
            title="Clear the filter (Esc)"
          >
            <ClearIcon />
          </button>
        )}
      </div>
      {searching && (
        <div className="pane-search-note">
          {deepBusy === "literal" && <span>searching transcripts…</span>}
          {deepBusy === "ask" && <span>asking Haiku…</span>}
          {!deepBusy && activeAnswer && answered && (
            <span
              title={[
                `Haiku read ${activeAnswer.considered} of ${activeAnswer.indexed} sessions, picked by their words`,
                activeAnswer.expanded.length > 0
                  ? `and by these: ${activeAnswer.expanded.join(", ")}`
                  : null,
                "Edit the line to filter again.",
              ]
                .filter(Boolean)
                .join("\n")}
            >
              {/* Counted off the rows shown, not Haiku's list: a session the
                  scan has not caught up with is in one and not the other. */}
              {answered.length > 0
                ? `${answered.length} answer${answered.length === 1 ? "" : "s"} · haiku`
                : "no session answers that"}
            </span>
          )}
          {!deepBusy && !activeAnswer && activeHits && (
            <span title={`Transcript matches for "${deep?.query}"`}>
              {activeHits.size > 0
                ? `${activeHits.size} in transcripts`
                : "nothing in transcripts"}
            </span>
          )}
          {!deepBusy && (activeAnswer || !activeHits) && (
            <button
              className="toggle-button"
              onClick={showTranscripts}
              title={
                activeAnswer
                  ? "Back to the filter, with every transcript searched for these words"
                  : "Search inside every transcript on the machine"
              }
            >
              <DeepSearchIcon /> transcripts
            </button>
          )}
          {!deepBusy && !activeAnswer && (
            <button
              className="toggle-button"
              onClick={() => void runAsk()}
              data-active={matchedCount === 0}
              title="Read the line as a question and have Haiku rank the sessions that answer it (Enter)"
            >
              ask
            </button>
          )}
          {deepError && (
            <span className="search-error" title={deepError}>
              search failed
            </span>
          )}
        </div>
      )}
      <div className="pane-body" ref={bodyRef}>
        {threadsApi.error && <div className="empty-note thread-error">{threadsApi.error}</div>}
        {answered && (
          <div className="session-feed">
            {answered.length === 0 && (
              <div className="empty-note">
                No session answers that. Edit the line to filter again.
              </div>
            )}
            {answered.map(({ session, group }, index) =>
              renderSession(session, group.cwd, group.label, index + 1),
            )}
          </div>
        )}
        {!answered && view === "recent" && (
          <div className="session-feed">
            {feed.length === 0 && (
              <div className="empty-note">
                {searching ? "No session matches that." : "No sessions found."}
              </div>
            )}
            {feed.map(({ session, group }) => renderSession(session, group.cwd, group.label))}
          </div>
        )}
        {!answered && view === "projects" && threadGroups.map(renderThread)}
        {!answered && view === "projects" && visible.length === 0 && threadGroups.length === 0 && (
          <div className="empty-note">
            {searching ? "No session matches that." : "No sessions found."}
          </div>
        )}
        {!answered && view === "projects" && visible.map((group) => {
          // A collapsed group would hide its own matches, so a query opens
          // every group without touching what the user collapsed by hand.
          const isCollapsed = collapsed.has(group.dirName) && !searching;
          const isActiveRepo = activeCwd === group.cwd;
          // A group the scan produced always has sessions, so an empty one is a
          // repo you were in with nothing to list under it.
          const visitedMs = group.sessions.length === 0 ? visits[group.cwd] : undefined;
          const isVisitOnly = visitedMs !== undefined;
          /** Sessions the scan found here that the toggles are holding back. */
          const scannedHere = groups.find((g) => g.cwd === group.cwd)?.sessions ?? [];
          /** Listed under a thread above rather than here, so not "hidden". */
          const threadedCount = isVisitOnly
            ? scannedHere.filter((s) => threadedIds.has(s.id)).length
            : 0;
          const hiddenCount = isVisitOnly
            ? (scannedCounts.get(group.cwd) ?? 0) - threadedCount
            : 0;
          return (
            <div key={group.dirName}>
              <div
                className="repo-row"
                data-selected={isActiveRepo}
                data-empty={isVisitOnly}
                onClick={() => onSelectRepo(group.cwd)}
                onContextMenu={(event) => menu.openContextMenu(event, repoMenu(group))}
                title={
                  isVisitOnly
                    ? `${group.cwd}\nno sessions · opened ${shortAge(visitedMs)} ago`
                    : group.cwd
                }
              >
                <span
                  className="twisty"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleGroup(group.dirName);
                  }}
                >
                  {isCollapsed ? "▸" : "▾"}
                </span>
                <RepoIcon />
                <span className="label">{group.label}</span>
                <span className="badge">
                  {isVisitOnly
                    ? shortAge(visitedMs)
                    : groupSummary(group.sessions.map((s) => flags.effectiveStatus(s)))}
                </span>
                <button
                  className="toggle-button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onNewSession(group.cwd);
                  }}
                  title="Start a new session in this repo"
                >
                  +
                </button>
                {isActiveRepo && <ChevronRightIcon className="repo-active-marker" />}
              </div>
              {!isCollapsed && isVisitOnly && hiddenCount === 0 && threadedCount > 0 && (
                <div
                  className="repo-empty-row"
                  onClick={() => onNewSession(group.cwd)}
                  title="This repo's sessions are listed under their threads. Click to start a new one here"
                >
                  {threadedCount} session{threadedCount === 1 ? "" : "s"} under threads above
                </div>
              )}
              {!isCollapsed && isVisitOnly && hiddenCount === 0 && threadedCount === 0 && (
                <div
                  className="repo-empty-row"
                  onClick={() => onNewSession(group.cwd)}
                  title="Start a session in this repo"
                >
                  No sessions yet. Start one
                </div>
              )}
              {!isCollapsed && isVisitOnly && hiddenCount > 0 && (
                <div
                  className="repo-empty-row"
                  onClick={() => setShowIdle(true)}
                  title="These are hidden by the standing filters. Click to include idle sessions"
                >
                  {hiddenCount} session{hiddenCount === 1 ? "" : "s"} hidden by the filters
                </div>
              )}
              {!isCollapsed && group.sessions.map((session) => renderSession(session, group.cwd))}
            </div>
          );
        })}
      </div>
    </div>
  );
});
